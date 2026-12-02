use super::{Entry, Failure, Kind, Page, Result};
use reqwest::{Client, Response, header, redirect};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{sync::OnceLock, time::Duration};
#[cfg(windows)]
use tauri::Manager;

pub(super) const ORIGIN: &str = "https://agent.huawei.com";
pub(super) const PAGE_SIZE: u32 = 10;
const LIST_LIMIT: usize = 2 * 1024 * 1024;
const DETAIL_LIMIT: usize = 5 * 1024 * 1024;
const ZIP_LIMIT: usize = 50 * 1024 * 1024;

pub(super) struct Account {
    pub key: [u8; 32],
    header: header::HeaderValue,
    is_codeagent: bool,
}

impl Account {
    pub(super) async fn load(webview: &tauri::Webview) -> Result<Self> {
        if let Some(account) =
            Self::explicit_account(std::env::var("AAW_AGENTCENTER_ACCESS_TOKEN"), || {
                crate::mcp_management::marketplace_credential().map_err(|_| Failure::login())
            })?
        {
            return Ok(account);
        }
        #[cfg(windows)]
        {
            let home = webview
                .app_handle()
                .path()
                .home_dir()
                .map_err(|_| Failure::codeagent_unreadable())?;
            let header = super::credentials::read(&home).await?;
            Ok(Self::new(header, true))
        }
        #[cfg(not(windows))]
        {
            let _ = webview;
            Err(Failure::login())
        }
    }

    fn explicit_account(
        environment: std::result::Result<String, std::env::VarError>,
        windows: impl FnOnce() -> Result<Option<String>>,
    ) -> Result<Option<Self>> {
        match environment {
            Ok(value) => Self::explicit(&value).map(Some),
            Err(std::env::VarError::NotPresent) => {
                windows()?.as_deref().map(Self::explicit).transpose()
            }
            Err(std::env::VarError::NotUnicode(_)) => Err(Failure::login()),
        }
    }

    fn explicit(value: &str) -> Result<Self> {
        let value = value.trim();
        if value.is_empty() || value.len() > 16 * 1024 {
            return Err(Failure::login());
        }
        let header = header::HeaderValue::from_str(value).map_err(|_| Failure::login())?;
        Ok(Self::new(header, false))
    }

    fn new(mut header: header::HeaderValue, is_codeagent: bool) -> Self {
        header.set_sensitive(true);
        Self {
            key: Sha256::digest(header.as_bytes()).into(),
            header,
            is_codeagent,
        }
    }

    fn login_failure(&self) -> Failure {
        if self.is_codeagent {
            Failure::codeagent_login()
        } else {
            Failure::login()
        }
    }

    fn payload(&self, raw: &[u8]) -> Result<Value> {
        payload(raw).map_err(|error| {
            if error.code == "login" {
                self.login_failure()
            } else {
                error
            }
        })
    }
}

enum Operation<'a> {
    List(Kind, &'a str, u32),
    Detail(Kind, &'a str, &'a str),
    Download(&'a str, &'a str),
}

fn client_builder() -> reqwest::ClientBuilder {
    Client::builder()
        .no_proxy()
        .https_only(true)
        .redirect(redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
}

fn client() -> Result<&'static Client> {
    static CLIENT: OnceLock<std::result::Result<Client, reqwest::Error>> = OnceLock::new();
    CLIENT
        .get_or_init(|| client_builder().build())
        .as_ref()
        .map_err(|_| Failure::unavailable())
}

fn list_body(kind: Kind, keyword: &str, page: u32) -> Value {
    let mut body = json!({ "pageNum": page, "pageSize": PAGE_SIZE });
    body[match kind {
        Kind::Skill => "keyword",
        Kind::Mcp => "keyWord",
    }] = json!(keyword);
    body
}

async fn request(account: &Account, operation: Operation<'_>) -> Result<Response> {
    let client = client()?;
    let req = match operation {
        Operation::List(kind, keyword, page) => {
            let path = match kind {
                Kind::Skill => "/mcpService/external/skills/v1/query",
                Kind::Mcp => "/mcpService/external/v2/mcps/query",
            };
            client
                .post(format!("{ORIGIN}{path}"))
                .json(&list_body(kind, keyword, page))
        }
        Operation::Detail(Kind::Skill, id, _) => client
            .get(format!("{ORIGIN}/mcpService/external/skills/v1/get"))
            .query(&[("skillId", id)]),
        Operation::Detail(Kind::Mcp, id, version) => client
            .get(format!("{ORIGIN}/mcpService/external/mcp/details/v1/get"))
            .query(&[("mcpId", id), ("version", version)]),
        Operation::Download(id, version) => client
            .post(format!("{ORIGIN}/mcpService/external/skills/v1/download"))
            .json(&json!({ "skillId": id, "version": version })),
    };
    let response = req
        .header("X-Auth-Token", account.header.clone())
        .send()
        .await
        .map_err(|_| Failure::unavailable())?;
    match response.status().as_u16() {
        401 => Err(account.login_failure()),
        403 => Err(Failure::new("forbidden", "当前身份无权访问该市场内容")),
        429 => Err(Failure::new("limited", "请求过于频繁，请稍后重试")),
        200 => Ok(response),
        _ => Err(Failure::unavailable()),
    }
}

async fn bytes(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(Failure::new("invalid", "市场响应超过大小限制"));
    }
    let mut result = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Failure::unavailable())? {
        if result.len() + chunk.len() > limit {
            return Err(Failure::new("invalid", "市场响应超过大小限制"));
        }
        result.extend_from_slice(&chunk);
    }
    Ok(result)
}

pub(super) fn payload(raw: &[u8]) -> Result<Value> {
    let mut result: Value = serde_json::from_slice(raw).map_err(|_| Failure::invalid())?;
    let code = result["code"]
        .as_u64()
        .or_else(|| result["code"].as_str()?.parse().ok());
    match code {
        Some(200) if !result["data"].is_null() => Ok(result["data"].take()),
        Some(401) => Err(Failure::login()),
        Some(403) => Err(Failure::new("forbidden", "当前身份无权访问该市场内容")),
        Some(429) => Err(Failure::new("limited", "请求过于频繁，请稍后重试")),
        _ => Err(Failure::invalid()),
    }
}

pub(super) fn string(value: &Value, keys: &[&str], maximum: usize) -> String {
    keys.iter()
        .find_map(|key| {
            value[*key]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .map(|s| s.chars().take(maximum).collect())
        .unwrap_or_default()
}

fn identifier(value: &Value, key: &str) -> String {
    let value = &value[key];
    value
        .as_str()
        .filter(|s| super::valid_key(s))
        .map(str::to_owned)
        .or_else(|| value.as_u64().map(|n| n.to_string()))
        .unwrap_or_default()
}

fn labels(value: &Value, keys: &[&str]) -> Vec<String> {
    let mut names = Vec::new();
    for label in value.as_array().into_iter().flatten() {
        let name = label
            .as_str()
            .map(|name| name.trim().chars().take(80).collect::<String>())
            .unwrap_or_else(|| string(label, keys, 80));
        if !name.is_empty() && !names.contains(&name) {
            names.push(name);
            if names.len() == 32 {
                break;
            }
        }
    }
    names
}

pub(super) fn entry(kind: Kind, value: &Value) -> Result<Entry> {
    let id = identifier(
        value,
        match kind {
            Kind::Skill => "skillId",
            Kind::Mcp => "mcpId",
        },
    );
    let name = string(value, &["aliasName", "name"], 160);
    let version = string(value, &["latestVersion", "version"], 128);
    if id.is_empty() || name.is_empty() {
        return Err(Failure::invalid());
    }
    let publisher = string(value, &["publisher", "publisherName"], 160);
    let downloads = &value[match kind {
        Kind::Skill => "downloadCount",
        Kind::Mcp => "downloadNum",
    }];
    let rating = &value["usefulRating"];
    Ok(Entry {
        id,
        name,
        version,
        publisher,
        description: string(value, &["latestDescription", "description"], 1024),
        tags: labels(
            &value[match kind {
                Kind::Skill => "tags",
                Kind::Mcp => "tagList",
            }],
            &["name", "tagName"],
        ),
        categories: labels(&value["categoryList"], &["name", "categoryName"]),
        downloads: downloads
            .as_u64()
            .or_else(|| downloads.as_str()?.parse().ok()),
        rating: rating
            .as_f64()
            .or_else(|| rating.as_str()?.parse().ok())
            .filter(|score| score.is_finite() && *score >= 0.0),
    })
}

fn parse_page(kind: Kind, data: Value, page: u32) -> Result<Page> {
    let rows = data
        .as_array()
        .or_else(|| {
            [
                "records",
                "list",
                "items",
                "rows",
                "data",
                "skillList",
                "mcpList",
            ]
            .iter()
            .find_map(|key| data[*key].as_array())
        })
        .ok_or_else(Failure::invalid)?;
    if rows.len() > 100 {
        return Err(Failure::invalid());
    }
    let total = data["total"].as_u64();
    let more = !rows.is_empty()
        && total.map_or(rows.len() >= PAGE_SIZE as usize, |total| {
            total > u64::from(page) * u64::from(PAGE_SIZE)
        });
    let entries = rows
        .iter()
        .map(|row| entry(kind, row))
        .collect::<Result<_>>()?;
    Ok(Page {
        entries,
        more,
        total,
        page_size: PAGE_SIZE,
    })
}

pub(super) async fn list(account: &Account, kind: Kind, keyword: &str, page: u32) -> Result<Page> {
    let response = request(account, Operation::List(kind, keyword, page)).await?;
    parse_page(
        kind,
        account.payload(&bytes(response, LIST_LIMIT).await?)?,
        page,
    )
}

pub(super) async fn detail(
    account: &Account,
    kind: Kind,
    id: &str,
    version: &str,
) -> Result<Value> {
    let response = request(account, Operation::Detail(kind, id, version)).await?;
    account.payload(&bytes(response, DETAIL_LIMIT).await?)
}

pub(super) async fn download(account: &Account, id: &str, version: &str) -> Result<Vec<u8>> {
    let response = request(account, Operation::Download(id, version)).await?;
    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    match content_type.split(';').next().unwrap_or_default().trim() {
        "application/zip" | "application/octet-stream" => bytes(response, ZIP_LIMIT).await,
        "application/json" => {
            account.payload(&bytes(response, LIST_LIMIT).await?)?;
            Err(Failure::invalid())
        }
        _ => Err(Failure::invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sends_the_keyword_and_page_in_the_fields_each_catalog_accepts() {
        assert_eq!(
            list_body(Kind::Mcp, "日志", 3),
            json!({"keyWord":"日志","pageNum":3,"pageSize":10})
        );
        assert_eq!(
            list_body(Kind::Skill, "report", 2),
            json!({"keyword":"report","pageNum":2,"pageSize":10})
        );
    }

    #[test]
    fn preserves_market_metadata_and_missing_values_for_both_catalogs() {
        let mcp = parse_page(
            Kind::Mcp,
            json!({
                "total": 41,
                "list": [{
                    "mcpId": 42, "name": "read-docs",
                    "tagList": ["检索", {"tagName":"文档"}, "检索"],
                    "categoryList": [{"categoryName":"知识库"}],
                    "downloadNum": 0, "usefulRating": "4.8"
                }]
            }),
            2,
        )
        .unwrap();
        assert_eq!(mcp.total, Some(41));
        assert_eq!(mcp.page_size, 10);
        assert!(mcp.more);
        assert_eq!(mcp.entries[0].tags, ["检索", "文档"]);
        assert_eq!(mcp.entries[0].categories, ["知识库"]);
        assert_eq!(mcp.entries[0].downloads, Some(0));
        assert_eq!(mcp.entries[0].rating, Some(4.8));
        let skill = entry(
            Kind::Skill,
            &json!({
                "skillId": "report", "name": "报告",
                "tags": [{"tagId": 1,"name": "分析"}], "downloadCount": 16
            }),
        )
        .unwrap();
        assert_eq!(skill.tags, ["分析"]);
        assert_eq!(skill.downloads, Some(16));
        assert!(skill.categories.is_empty());
        assert_eq!(skill.rating, None);
    }

    #[tokio::test]
    async fn marketplace_client_connects_directly_with_system_proxy_enabled() {
        use tokio::{io::AsyncReadExt, net::TcpListener};

        const CHILD: &str = "AAW_TEST_MARKETPLACE_PROXY_CHILD";
        const TEST: &str = "marketplace::http::tests::marketplace_client_connects_directly_with_system_proxy_enabled";
        if let Some(address) = std::env::var_os(CHILD) {
            let address: std::net::SocketAddr = address.into_string().unwrap().parse().unwrap();
            let client = client_builder()
                .resolve("marketplace.test", address)
                .build()
                .unwrap();
            let _ = client
                .get(format!("https://marketplace.test:{}/", address.port()))
                .send()
                .await;
            return;
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let proxy = format!("http://{address}");
        // 代理只配置在子进程，监听器在读到首字节后关闭。
        let mut child = tokio::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST])
            .env(CHILD, address.to_string())
            .env("https_proxy", &proxy)
            .env("HTTPS_PROXY", &proxy)
            .env_remove("no_proxy")
            .env_remove("NO_PROXY")
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let first_byte = tokio::time::timeout(Duration::from_secs(8), async {
            let (mut socket, _) = listener.accept().await.unwrap();
            socket.read_u8().await.unwrap()
        })
        .await
        .expect("企业市场客户端没有连接到本地监听器");
        assert!(child.wait().await.unwrap().success());
        assert_eq!(first_byte, 0x16, "直连应先发送 TLS 握手，而非代理 CONNECT");
    }

    #[test]
    fn uses_explicit_sources_in_order_and_only_falls_back_if_both_are_missing() {
        let unset = std::env::VarError::NotPresent;
        let environment = Account::explicit_account(Ok("environment".into()), || {
            panic!("环境变量已配置时不应读取 Windows 凭据")
        })
        .unwrap()
        .unwrap();
        assert_eq!(environment.header, "environment");
        let windows = Account::explicit_account(Err(unset.clone()), || Ok(Some("windows".into())))
            .unwrap()
            .unwrap();
        assert_eq!(windows.header, "windows");
        assert!(
            Account::explicit_account(Err(unset.clone()), || Ok(None))
                .unwrap()
                .is_none()
        );
        assert!(Account::explicit_account(Ok(" ".into()), || Ok(None)).is_err());
        assert!(Account::explicit_account(Err(unset), || Ok(Some(" ".into()))).is_err());
    }

    #[test]
    fn reports_unauthorized_codeagent_credentials_without_upstream_message() {
        let account = Account::new(header::HeaderValue::from_static("test"), true);
        let error = account
            .payload(br#"{"code":401,"message":"private"}"#)
            .unwrap_err();
        assert_eq!(error.code, "codeagent_login");
        assert_eq!(error.message, "请先登录 CodeAgent，然后重试");
    }

    #[test]
    fn distinguishes_empty_list_from_rate_limit_and_invalid_payload() {
        let response = payload(br#"{"code":200,"data":{"list":[],"total":0}}"#).unwrap();
        assert!(
            parse_page(Kind::Skill, response, 1)
                .unwrap()
                .entries
                .is_empty()
        );
        assert_eq!(
            payload(br#"{"code":403,"message":"private"}"#)
                .unwrap_err()
                .code,
            "forbidden"
        );
        assert!(parse_page(Kind::Mcp, json!({"items":"not a list"}), 1).is_err());
    }
}
