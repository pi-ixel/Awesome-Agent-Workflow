//! 企业认证网关的单次请求代理策略。
use reqwest::ClientBuilder;

#[derive(Default)]
struct GatewayProxy {
    explicit_proxy: bool,
    no_proxy: String,
    windows_exceptions: String,
}

impl GatewayProxy {
    fn configure(&self, builder: ClientBuilder, host: &str) -> (ClientBuilder, serde_json::Value) {
        let matches = self.windows_exceptions.split(';').any(|item| {
            let rule = item.trim();
            let rule = rule.strip_suffix(":443").unwrap_or(rule);
            rule.eq_ignore_ascii_case(host)
                || rule.strip_prefix("*.").is_some_and(|suffix| {
                    host.to_ascii_lowercase()
                        .ends_with(&format!(".{}", suffix.to_ascii_lowercase()))
                })
        });
        let direct = !self.explicit_proxy && !self.no_proxy.is_empty() && matches;
        let report = serde_json::json!({
            "explicitProxy": self.explicit_proxy,
            "noProxyPresent": !self.no_proxy.is_empty(),
            "windowsException": matches,
            "policy": if direct { "windows_exception" } else { "reqwest_default" },
        });
        (if direct { builder.no_proxy() } else { builder }, report)
    }
}

/// 只有 Windows 内置 HTTPS 网关可以补用系统例外。显式代理及其他端点
/// 仍由 reqwest 处理，不修改进程变量，也不在请求失败后换路重发。
#[cfg(windows)]
pub(super) fn client_for_gateway(
    builder: ClientBuilder,
    endpoint: &str,
) -> (ClientBuilder, serde_json::Value) {
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};
    if endpoint != crate::browser::w3_session::VALIDATE {
        return (builder, serde_json::json!({"policy":"reqwest_default"}));
    }
    let uri = endpoint
        .parse::<hyper::Uri>()
        .expect("内置认证网关地址无效");
    let host = uri.host().expect("内置认证网关缺少主机名");
    let settings = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok();
    let manual = settings
        .as_ref()
        .is_some_and(|key| key.get_value::<u32, _>("ProxyEnable").unwrap_or_default() != 0);
    let windows_exceptions = settings
        .as_ref()
        .filter(|_| manual)
        .and_then(|key| key.get_value::<String, _>("ProxyOverride").ok())
        .unwrap_or_default();
    let proxy = GatewayProxy {
        explicit_proxy: ["HTTPS_PROXY", "ALL_PROXY"]
            .iter()
            .any(|key| std::env::var_os(key).is_some_and(|v| !v.is_empty())),
        no_proxy: std::env::var("NO_PROXY").unwrap_or_default(),
        windows_exceptions,
    };
    let (builder, mut report) = proxy.configure(builder, host);
    report["manualEnabled"] = manual.into();
    report["settingsReadable"] = settings.is_some().into();
    // 与 reqwest 使用同一匹配器。记录配置推算，不声称观测到了实际连接。
    let default_proxy = hyper_util::client::proxy::matcher::Matcher::from_system()
        .intercept(&uri)
        .is_some();
    report["defaultWouldProxy"] = default_proxy.into();
    (builder, report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn serve(status: u16) -> std::net::SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0; 2048];
            stream.read(&mut buf).await.unwrap();
            let response =
                format!("HTTP/1.1 {status} Test\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            stream.write_all(response.as_bytes()).await.unwrap();
        });
        addr
    }

    // 真实 HTTP 传输到回环网关或代理，二者用不同状态码标明请求落点。
    async fn observed_status(policy: GatewayProxy) -> u16 {
        let gateway = serve(200).await;
        let proxy = serve(407).await;
        let builder = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .resolve("gateway.corp.test", gateway)
            .proxy(reqwest::Proxy::all(format!("http://{proxy}")).unwrap());
        policy
            .configure(builder, "gateway.corp.test")
            .0
            .build()
            .unwrap()
            .get(format!(
                "http://gateway.corp.test:{}/validate",
                gateway.port()
            ))
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
    }

    #[tokio::test]
    async fn unrelated_no_proxy_does_not_mask_windows_exception() {
        let status = observed_status(GatewayProxy {
            no_proxy: "localhost,127.0.0.1".into(),
            windows_exceptions: "<local>;*.CORP.test".into(),
            ..Default::default()
        })
        .await;
        assert_eq!(status, 200);
    }

    #[tokio::test]
    async fn explicit_environment_proxy_keeps_precedence() {
        let status = observed_status(GatewayProxy {
            no_proxy: "localhost".into(),
            windows_exceptions: "*.corp.test".into(),
            explicit_proxy: true,
        })
        .await;
        assert_eq!(status, 407);
    }

    #[test]
    fn route_log_explains_the_conflict_without_exposing_rules() {
        let policy = GatewayProxy {
            no_proxy: "private.local".into(),
            windows_exceptions: "*.corp.test;other.private".into(),
            explicit_proxy: false,
        };
        let (_, report) = policy.configure(reqwest::Client::builder(), "gateway.corp.test");
        assert_eq!(
            report,
            serde_json::json!({
                "explicitProxy": false, "noProxyPresent": true, "windowsException": true,
                "policy": "windows_exception"
            })
        );
    }

    #[tokio::test]
    async fn https_exception_is_scoped_to_the_gateway_port_and_domain_boundary() {
        for (rule, expected) in [
            ("gateway.corp.test:443", 200),
            ("*.corp.test:443", 200),
            ("gateway.corp.test:8443", 407),
            ("*.orp.test", 407),
            ("gateway.corp.test.other", 407),
            ("corp.test", 407),
            ("<local>", 407),
        ] {
            let status = observed_status(GatewayProxy {
                no_proxy: "localhost".into(),
                windows_exceptions: rule.into(),
                ..Default::default()
            })
            .await;
            assert_eq!(status, expected, "{rule}");
        }
    }
}
