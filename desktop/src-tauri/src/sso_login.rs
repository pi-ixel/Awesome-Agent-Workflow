//! 内网 W3 SSO 登录（sso_login.rs）：WebView2 里完成企业登录，从 WebView
//! cookie 存储读取会话 cookie，转发给认证网关换取用户身份。
//!
//! 背景（Issue #247 实测）：内网网关只认 W3 会话 Cookie（`Authorization`
//! 等一律 401），而 W3 cookie 由 `login.huawei.com` 下发、`Domain=.huawei.com`
//! 且 SameSite=Lax——前端 JS 跨站 fetch 带不上，必须由宿主进程读 cookie 后
//! 转发。链路：登录窗口加载登录页 → cookie 落进 WebView
//! cookie 存储 → 轮询命令按网关 URL 读 cookie → 带 `Cookie` 头调网关。
//!
//! 分层纪律：本模块只做 **窗口生命周期 + cookie 提取 + HTTP 传输**，响应
//! 原文（status + body）带回前端，身份契约解析统一在 `src/core/auth.ts`。
//! 窗口交互协议（隐藏探测 → 唤起 → 关窗）由前端 `authStore.loginWithSso`
//! 编排，本模块保持无状态、可幂等调用。
//!
//! 线程纪律：`cookies_for_url` 在 Windows 上于同步命令 / 事件回调里调用
//! 会死锁（WebView2 回调依赖主线程泵消息，tauri 文档明示），本模块全部
//! 命令都是 async——在 worker 线程上等主线程回传，安全。

#[cfg(windows)]
mod gateway;

use serde::Serialize;
use std::time::Duration;
use tauri::Manager;

pub const SSO_LOGIN_WINDOW_PREFIX: &str = "sso-";

fn window_label(attempt_id: &str) -> String {
    format!("{SSO_LOGIN_WINDOW_PREFIX}{attempt_id}")
}

/// 一次网关请求的传输结果（响应原文；契约解析在前端）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SsoFetchResult {
    /// HTTP 状态码（含非 2xx——原文带回，由前端裁决成败并展示错误体）。
    pub status: u16,
    /// 响应 body 原文（通常为 JSON，前端 JSON.parse 后按契约解析）。
    pub body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_subject: Option<String>,
}

/// 单次登录轮询的传输结果（wire 原文；契约解析在前端 core/auth.ts）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SsoLoginPollResult {
    /// 登录窗口已不存在（用户关闭 = 放弃）→ 前端按静默取消处理。
    pub window_closed: bool,
    /// 已带 cookie 调过网关时的响应原文（非 2xx 不是传输错误，由前端裁决）。
    pub fetched: Option<SsoFetchResult>,
}

/// 端点必须显式带协议：手填配置漏掉 scheme 时给出可读懂的错误，
/// 而不是让 reqwest 抛 relative URL 解析失败。
fn validate_endpoint(endpoint: &str) -> Result<(), String> {
    let trimmed = endpoint.trim();
    if trimmed.is_empty() {
        return Err("SSO 认证接口地址为空".to_owned());
    }
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err(format!(
            "SSO 认证接口地址必须以 http:// 或 https:// 开头：{trimmed}"
        ));
    }
    Ok(())
}

/// 打开（或唤起）SSO 登录窗口。
///
/// - 幂等：窗口已存在时 show/unminimize/set_focus（静默探测到 cookie
///   未就绪后，前端再次调用即「唤起」同一个窗口）；
/// - 首次创建时 **隐藏**（`visible(false)`）：给持久 cookie 的静默探测留
///   窗口期——已有有效登录态时一次轮询即成功，全程无窗口闪烁；
/// - `login_url` 必须显式带 http/https 协议。
#[tauri::command]
pub async fn sso_open_login(
    app: tauri::AppHandle,
    login_url: String,
    attempt_id: String,
    profile_only: Option<bool>,
) -> Result<(), String> {
    validate_endpoint(&login_url)?;
    let label = window_label(&attempt_id);
    let profile_only = profile_only.unwrap_or(false);
    if let Some(window) = app.get_webview_window(&label) {
        if profile_only {
            return Ok(());
        }
        window.show().map_err(|e| e.to_string())?;
        window.unminimize().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let url = tauri::Url::parse(login_url.trim())
        .map_err(|error| format!("SSO 登录页地址不合法：{error}"))?;
    #[cfg(windows)]
    let initial = tauri::Url::parse("about:blank").map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    let initial = if profile_only {
        tauri::Url::parse("about:blank").map_err(|e| e.to_string())?
    } else {
        url.clone()
    };
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        label,
        tauri::WebviewUrl::External(initial),
    );
    #[cfg(windows)]
    let builder = builder
        .data_directory(crate::browser::profile::directory(&app)?)
        .profile_identifier(*crate::browser::profile::ID.as_bytes())
        .additional_browser_args(&crate::browser::profile::browser_args());
    let _window = builder
    .title("企业身份登录")
    .inner_size(520.0, 680.0)
    .min_inner_size(420.0, 560.0)
    // 隐藏期间不占任务栏位；唤起后作为普通登录窗使用
    .skip_taskbar(true)
    .visible(false)
    .build()
    .map_err(|error| format!("SSO 登录窗口创建失败：{error}"))?;
    #[cfg(windows)]
    {
        let initialized = async {
            crate::browser::profile::verify(&app, _window.as_ref()).await?;
            crate::browser::profile::initialize(&app, _window.as_ref()).await?;
            if login_url.trim() == crate::browser::w3_session::endpoints()[0] {
                crate::browser::w3_session::restore_for_navigation(&app, _window.as_ref()).await;
            }
            if !profile_only {
                _window.navigate(url).map_err(|e| e.to_string())?;
            }
            Ok::<(), String>(())
        }.await;
        if initialized.is_err() { let _ = _window.destroy(); }
        initialized?;
    }
    Ok(())
}

/// 轮询一次登录状态：读 cookie → 有则带 `Cookie` 头调网关。
///
/// - 窗口不存在 → `{ windowClosed: true }`（前端静默取消）；
/// - cookie 为空（还没登录）→ `{ fetched: null }`，前端继续轮询或唤起窗口；
/// - cookie 非空 → 按 **网关 URL** 查询（`Domain=.huawei.com` 的 W3 cookie
///   天然匹配网关域名，无需识别 cookie 名），全部拼进 `Cookie` 头转发；
/// - 日志只记录阶段、数量、状态和耗时，不记录 Cookie、URL 或响应原文。
#[tauri::command]
pub async fn sso_poll_login(
    app: tauri::AppHandle,
    endpoint: String,
    attempt_id: String,
    timeout_secs: Option<u64>,
) -> Result<SsoLoginPollResult, String> {
    validate_endpoint(&endpoint)?;
    let Some(window) = app.get_webview_window(&window_label(&attempt_id)) else {
        return Ok(SsoLoginPollResult {
            window_closed: true,
            fetched: None,
        });
    };
    let url = tauri::Url::parse(endpoint.trim())
        .map_err(|error| format!("SSO 网关地址不合法：{error}"))?;
    #[cfg(windows)]
    use crate::browser::w3_session as w3;
    #[cfg(windows)]
    let (epoch, version, deadline) = (
        w3::generation(),
        w3::revision(),
        tokio::time::Instant::now() + Duration::from_secs(18),
    );
    let start = std::time::Instant::now();
    let native = window.cookies_for_url(url);
    let read_ms = start.elapsed().as_millis();
    let mut details = serde_json::json!({
        "attemptId": attempt_id,
        "readMs": read_ms,
        "count": native.as_ref().ok().map(Vec::len),
        "persistent": native.as_ref().ok().map(|items| items.iter()
            .filter(|item| item.expires_datetime().is_some()).count()),
    });
    // 两个来源都只转发网关范围的 Cookie。首次读取为空时也允许 W3 快照完成校验。
    #[cfg(windows)]
    let candidate = if endpoint.trim() == w3::endpoints()[1] {
        let result = tokio::time::timeout(Duration::from_secs(1), w3::snapshot(window.as_ref())).await;
        details["snapshot"] = match &result {
            Err(_) => "timeout",
            Ok(Err(_)) => "failed",
            Ok(Ok(snapshot)) => {
                let (any, gateway) = snapshot.auth_presence();
                details["profileHasAuth"] = any.into();
                details["gatewayHasAuth"] = gateway.into();
                "ready"
            }
        }.into();
        result.ok().and_then(Result::ok)
    } else {
        None
    };
    #[cfg(windows)]
    let snapshot_header = candidate.as_ref().map(w3::Cookies::header);
    #[cfg(not(windows))]
    let snapshot_header: Option<String> = None;
    details["snapshotHasHeader"] = serde_json::json!(
        snapshot_header.as_deref().is_some_and(|header| !header.is_empty())
    );
    let native_header = native.as_ref().map(|items| join_cookie_header(items));
    let (source, cookie_header) = select_gateway_header(
        native_header.as_deref().ok(), snapshot_header.as_deref(),
    );
    details["source"] = source.into();
    details["prepareMs"] = serde_json::json!(start.elapsed().as_millis());
    crate::diagnostics::log("info", "sso-native", "SSO 网关 Cookie 读取结果", details);
    let Some(cookie_header) = cookie_header else {
        native.map_err(|error| format!("读取 SSO 登录 cookie 失败：{error}"))?;
        return Ok(SsoLoginPollResult {
            window_closed: false,
            fetched: None,
        });
    };
    // 只有实际用于校验的快照可以保存。
    #[cfg(windows)]
    let candidate = candidate.filter(|_| source == "snapshot");
    let fetched = fetch_with_cookie(
        endpoint.trim(),
        cookie_header,
        timeout_secs.unwrap_or(15).max(1),
        GatewayCheck::Poll(&attempt_id),
    )
    .await
    .map_err(|error| format!("SSO 网关请求失败：{}", error.without_url()))?;
    #[cfg(windows)]
    let fetched = {
        let mut fetched = fetched;
        if endpoint.trim() == w3::endpoints()[1] && (200..300).contains(&fetched.status) {
            fetched.verified_subject = w3::verified_subject(fetched.status, &fetched.body);
            let result = match (fetched.verified_subject.as_ref(), candidate) {
                (Some(subject), Some(candidate)) => {
                    tokio::time::timeout_at(
                        deadline,
                        w3::login_verified(&app, window.as_ref(), subject.clone(), candidate, epoch, version),
                    )
                    .await
                    .unwrap_or_else(|_| Err("W3_SAVE_BUDGET_EXHAUSTED".into()))
                }
                (None, _) => Err("W3_SAVE_SUBJECT_UNVERIFIED".into()),
                (_, None) => Err("W3_SAVE_SNAPSHOT_UNAVAILABLE".into()),
            };
            if let Err(reason) = result {
                crate::diagnostics::log("warn", "w3-session", "W3 登录态未保存", serde_json::json!({
                    "reason": reason, "attemptId": attempt_id,
                    "httpStatus": fetched.status,
                }));
            }
        }
        fetched
    };
    #[cfg(windows)]
    if crate::browser::w3_session::generation() != epoch {
        return Ok(SsoLoginPollResult {
            window_closed: true,
            fetched: None,
        });
    }
    Ok(SsoLoginPollResult {
        window_closed: false,
        fetched: Some(fetched),
    })
}

/// 关闭登录窗口（取消 / 成功 / 失败的统一收尾）。窗口不存在视为成功。
#[tauri::command]
pub async fn sso_close_login(app: tauri::AppHandle, attempt_id: String) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(&window_label(&attempt_id)) {
        window.destroy().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// 把 cookie 列表拼成 `Cookie:` 请求头（`name=value; ...`）。
pub(crate) fn join_cookie_header(cookies: &[tauri::webview::Cookie<'static>]) -> String {
    cookies
        .iter()
        .map(|cookie| format!("{}={}", cookie.name(), cookie.value()))
        .collect::<Vec<_>>()
        .join("; ")
}

fn select_gateway_header<'a>(
    native: Option<&'a str>,
    snapshot: Option<&'a str>,
) -> (&'static str, Option<&'a str>) {
    if let Some(header) = snapshot.filter(|value| !value.is_empty()) {
        ("snapshot", Some(header))
    } else if let Some(header) = native.filter(|value| !value.is_empty()) {
        ("native", Some(header))
    } else if native.is_none() {
        ("read_failed", None)
    } else {
        ("none", None)
    }
}

fn gateway_failure(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else if error.is_connect() {
        "connect"
    } else if error.is_builder() {
        "build"
    } else if error.is_body() || error.is_decode() {
        "read"
    } else {
        "request"
    }
}

pub(crate) enum GatewayCheck<'a> {
    Poll(&'a str),
    #[cfg(windows)]
    Save,
    #[cfg(windows)]
    Observe,
    #[cfg(windows)]
    Renew,
}

/// 登录、资料刷新和后台 W3 校验共用此传输入口。只记录结构化分类，
/// 不记录地址、请求头、异常原文或响应正文。
pub(crate) async fn fetch_with_cookie(
    endpoint: &str,
    cookie_header: &str,
    timeout_secs: u64,
    check: GatewayCheck<'_>,
) -> Result<SsoFetchResult, reqwest::Error> {
    let (phase, attempt) = match check {
        GatewayCheck::Poll(id) => ("poll", Some(id)),
        #[cfg(windows)]
        GatewayCheck::Save => ("save", None),
        #[cfg(windows)]
        GatewayCheck::Observe => ("observe", None),
        #[cfg(windows)]
        GatewayCheck::Renew => ("renew", None),
    };
    let start = std::time::Instant::now();
    let builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none());
    #[cfg(windows)]
    let (builder, route) = gateway::client_for_gateway(builder, endpoint);
    #[cfg(not(windows))]
    let route = serde_json::json!({"policy":"reqwest_default"});
    let mut status = None;
    let mut headers_ms = None;
    let result: Result<_, reqwest::Error> = async {
        let response = builder.build()?
            .get(endpoint)
            .header("accept", "application/json")
            .header("cookie", cookie_header)
            .send()
            .await?;
        let code = response.status().as_u16();
        status = Some(code);
        headers_ms = Some(start.elapsed().as_millis());
        let body = response.text().await?;
        Ok(SsoFetchResult { status: code, body, verified_subject: None })
    }.await;
    crate::diagnostics::log(
        if result.is_err() { "warn" } else { "info" },
        "sso-native",
        "SSO 网关校验结果",
        serde_json::json!({
            "phase": phase, "attemptId": attempt, "route": route,
            "httpStatus": status, "headersMs": headers_ms,
            "requestMs": start.elapsed().as_millis(),
            "failure": result.as_ref().err().map(gateway_failure),
        }),
    );
    result
}

#[cfg(test)]
mod tests {
    use super::{GatewayCheck, fetch_with_cookie, join_cookie_header, validate_endpoint};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn empty_native_read_does_not_hide_a_gateway_snapshot() {
        use super::select_gateway_header as select;
        for first in [None, Some(""), Some("old=1")] {
            assert_eq!(select(first, Some("new=1")), ("snapshot", Some("new=1")));
        }
        for second in [None, Some("")] {
            assert_eq!(select(Some("a=1"), second), ("native", Some("a=1")));
            assert_eq!(select(Some(""), second), ("none", None));
            assert_eq!(select(None, second), ("read_failed", None));
        }
    }

    /// 端点校验：必须带 http/https 协议，空值 / 纯空白报可读错误。
    #[test]
    fn endpoint_validation_requires_scheme_and_rejects_empty() {
        assert!(validate_endpoint("https://sso.internal/aaw/auth").is_ok());
        assert!(validate_endpoint("http://127.0.0.1:8080/login").is_ok());
        assert!(validate_endpoint("").is_err());
        assert!(validate_endpoint("   ").is_err());
        assert!(validate_endpoint("sso.internal/auth").is_err());
    }

    /// 拼 `Cookie:` 头：name=value 以 `; ` 连接，顺序保持查询结果顺序。
    #[test]
    fn joins_cookie_header_in_order() {
        let cookies = vec![
            tauri::webview::Cookie::build(("hwsession", "ticket-1")).build(),
            tauri::webview::Cookie::build(("lang", "zh")).build(),
        ];
        assert_eq!(
            join_cookie_header(&cookies),
            "hwsession=ticket-1; lang=zh"
        );
        assert_eq!(join_cookie_header(&[]), "");
    }

    /// 本地回环起一次性 HTTP 服务，断言 cookie 头被携带、status + body
    /// 原样回传——覆盖网关 200 与 401（空响应体）两种实测形态。
    #[tokio::test]
    async fn forwards_cookie_header_and_relays_status_body() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let payload = r#"{"uid":"a00012345","givenName":"张三"}"#;
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let read = sock.read(&mut buf).await.unwrap();
            let request_text = String::from_utf8_lossy(&buf[..read]).to_lowercase();
            assert!(
                request_text.contains("cookie: hwsession=ticket-1; lang=zh"),
                "请求头缺少转发的 cookie：{request_text}"
            );
            let response = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                payload.len(),
                payload
            );
            sock.write_all(response.as_bytes()).await.unwrap();
        });

        let result = fetch_with_cookie(
            &format!("http://{addr}/validate"),
            "hwsession=ticket-1; lang=zh",
            5,
            GatewayCheck::Poll("test"),
        )
        .await
        .unwrap();
        server.await.unwrap();
        assert_eq!(result.status, 200);
        assert_eq!(result.body, payload);
    }

    #[tokio::test]
    async fn stalled_gateway_is_classified_without_logging_the_error() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let error = fetch_with_cookie(&format!("http://{addr}/validate"), "fixture=1", 1, GatewayCheck::Poll("test"))
            .await
            .unwrap_err();
        assert_eq!(super::gateway_failure(&error), "timeout");
    }

    /// 网关无有效 cookie 态的实测形态：401 + 空响应体——不是 Err，原文带回。
    #[tokio::test]
    async fn relays_unauthorized_with_empty_body() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = sock.read(&mut buf).await.unwrap();
            sock.write_all(
                b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        });

        let result = fetch_with_cookie(&format!("http://{addr}/validate"), "stale=1", 5, GatewayCheck::Poll("test"))
            .await
            .unwrap();
        server.await.unwrap();
        assert_eq!(result.status, 401);
        assert_eq!(result.body, "");
    }
}
