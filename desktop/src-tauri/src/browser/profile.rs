//! 工作台网页和 W3 共用站点配置；主窗口继续使用 Tauri 默认配置。
use super::evidence::call_cdp;
use serde_json::json;
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager, Webview};

// 发布后保持标识不变，WebView2 用它的十六进制形式保存站点数据。
pub(crate) const ID: uuid::Uuid = uuid::uuid!("fb576a4a-4cd2-4ea2-a20e-c5a9d15367c2");

static CDP_PORT: OnceLock<u16> = OnceLock::new();

/// 为共用 `sites-v1` 的内嵌浏览器 WebView2 进程组分配唯一的本地 CDP 调试端口。
/// 仅作用于内嵌浏览器目录，不暴露 AAW 主窗口。
pub(crate) fn cdp_port() -> u16 {
    *CDP_PORT.get_or_init(|| {
        if let Ok(raw) = std::env::var("AAW_BROWSER_CDP_PORT")
            && let Ok(port) = raw.trim().parse::<u16>()
            && port > 0
        {
            return port;
        }
        TcpListener::bind("127.0.0.1:0")
            .and_then(|listener| listener.local_addr())
            .map(|addr| addr.port())
            .unwrap_or(0)
    })
}

/// 同一 WebView2 `UserDataFolder` 下的所有窗口必须传入完全一致的 `additional_browser_args`，
/// 同时保留 wry 默认禁用的特性，避免初始化参数冲突。
pub(crate) fn browser_args() -> String {
    let port = cdp_port();
    if port > 0 {
        format!(
            "--remote-debugging-port={port} --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"
        )
    } else {
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection".to_owned()
    }
}

pub(super) fn name() -> String {
    ID.simple().to_string()
}

pub(crate) fn directory(app: &AppHandle) -> Result<PathBuf, String> {
    // WebView2 的环境变量优先于 builder；开发实例也使用独立的命名 Profile。
    if let Some(folder) = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER") {
        let folder = PathBuf::from(folder);
        if !folder.is_absolute() { return Err("WEBVIEW2_PROFILE_DIRECTORY_INVALID".into()); }
        return Ok(folder);
    }
    Ok(super::data::partition_root(app)?.join("sites-v1"))
}

pub(super) fn tab_directory(app: &AppHandle, _session: &str) -> Result<PathBuf, String> {
    #[cfg(feature = "webview2-profile-ci")]
    if super::bench::use_legacy_fixture() {
        return Ok(super::data::partition_root(app)?.join(super::host::session_partition(_session)));
    }
    directory(app)
}

pub(crate) async fn verify(app: &AppHandle, view: &Webview) -> Result<(), String> {
    super::webview2::verify_profile(view, name(), directory(app)?).await
}

// 串行完成一次迁移。关闭会话或清理网站数据后不能重新导入旧凭证。
static MIGRATION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) async fn initialize(app: &AppHandle, view: &Webview) -> Result<(), String> {
    let _guard = MIGRATION.lock().await;
    let marker = directory(app)?.join(".w3-imported");
    if marker.try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    #[cfg(feature = "webview2-profile-ci")]
    if super::bench::browser_root().is_some() {
        return Ok(());
    }
    let old = app.get_webview("main").ok_or("WINDOW_NOT_FOUND")?;
    migrate_login_cookies(&old, view, "https://login.huawei.com/login1").await?;
    std::fs::write(marker, []).map_err(|e| e.to_string())
}

// 使用浏览器返回的原始 domain，保留域 Cookie 的前导点以及 host-only Cookie 的边界。
pub(super) async fn migrate_login_cookies(
    old: &Webview,
    view: &Webview,
    login: &str,
) -> Result<(), String> {
    let result = call_cdp(old, "Network.getCookies", json!({"urls": [login]})).await?;
    let cookies = result["cookies"]
        .as_array()
        .ok_or("W3_COOKIE_READ_FAILED")?;
    let mut imported = Vec::new();
    for cookie in cookies {
        if let Some(entry) = cookie_for_url(cookie, login) {
            imported.push(entry);
        }
    }
    if !imported.is_empty() {
        call_cdp(view, "Network.setCookies", json!({"cookies": imported}))
            .await
            .map_err(|_| "W3_COOKIE_IMPORT_FAILED")?;
    }
    Ok(())
}

pub(super) fn cookie_for_url(
    cookie: &serde_json::Value,
    url: &str,
) -> Option<serde_json::Value> {
    if cookie["partitionKeyOpaque"] == true {
        return None;
    }
    let mut entry = json!({"url": url});
    for key in [
        "name",
        "value",
        "domain",
        "path",
        "secure",
        "httpOnly",
        "sameSite",
        "priority",
        "partitionKey",
    ] {
        if key == "domain" && !cookie["domain"].as_str().is_some_and(|d| d.starts_with('.')) {
            continue;
        }
        if let Some(value) = cookie.get(key) {
            entry[key] = value.clone();
        }
    }
    if cookie["session"] == false {
        entry["expires"] = cookie["expires"].clone();
    }
    Some(entry)
}

pub(super) async fn clear_login_cookies(view: &Webview, urls: Vec<String>) -> Result<(), String> {
    if urls.is_empty() {
        return Ok(());
    }
    let result = call_cdp(view, "Network.getCookies", json!({"urls": urls})).await?;
    for cookie in result["cookies"]
        .as_array()
        .ok_or("W3_COOKIE_READ_FAILED")?
    {
        let mut key =
            json!({"name": cookie["name"], "domain": cookie["domain"], "path": cookie["path"]});
        if let Some(partition) = cookie.get("partitionKey") {
            key["partitionKey"] = partition.clone();
        }
        call_cdp(view, "Network.deleteCookies", key).await?;
    }
    Ok(())
}
