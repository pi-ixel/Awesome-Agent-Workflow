//! 企业登录与内嵌网页使用同一个 WebView2 Profile，宿主只备份 W3 会话 Cookie。
use super::{evidence::call_cdp, profile, webview2};
use crate::sso_login::{GatewayCheck, fetch_with_cookie};
use crate::tools::native::{protect, unprotect};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Url, Webview, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::Mutex;

pub(crate) const LOGIN: &str = "https://login.huawei.com/login1";
pub(crate) const VALIDATE: &str =
    "https://longriver.rnd.huawei.com/mateopenapi/rolex/matestoreauthservice/v1/users/validate";
pub(super) const HOME: &str = "https://w3.huawei.com/";
const RENEWAL_VIEW: &str = "aaw-w3-renewal";
const RENEWAL_INTERVAL: Duration = Duration::from_secs(15 * 60);
const MAX_BACKUP_BYTES: u64 = 256 * 1024;
static GENERATION: AtomicU64 = AtomicU64::new(0);
static REVISION: AtomicU64 = AtomicU64::new(0);
static OBSERVATION: Mutex<()> = Mutex::const_new(());
static STATE: Mutex<SessionState> = Mutex::const_new(SessionState {
    loaded: false,
    backup: None,
    restored_process: None,
    restored_views: BTreeSet::new(),
    authenticated_views: BTreeSet::new(),
    validated_gateway: None,
    next_renewal: None,
    retry: Duration::from_secs(60),
});

#[derive(Clone, Deserialize, Serialize, PartialEq)]
struct Backup {
    subject: String,
    cookies: Vec<Value>,
    gateway_keys: Vec<(String, String, String, String)>,
}

struct SessionState {
    loaded: bool,
    backup: Option<Backup>,
    restored_process: Option<u32>,
    restored_views: BTreeSet<String>,
    authenticated_views: BTreeSet<String>,
    validated_gateway: Option<[u8; 32]>,
    next_renewal: Option<Instant>,
    retry: Duration,
}

fn backup_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(profile::directory(app)?.join(".w3-session-v1.dpapi"))
}

fn load(path: &Path) -> Result<Option<Backup>, String> {
    let meta = match path.metadata() {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("W3_BACKUP_READ_FAILED".into()),
    };
    if meta.len() > MAX_BACKUP_BYTES {
        return Err("W3_BACKUP_TOO_LARGE".into());
    }
    let data = std::fs::read(path).map_err(|_| "W3_BACKUP_READ_FAILED")?;
    let plain = unprotect(&data).map_err(|_| "W3_BACKUP_DECRYPT_FAILED")?;
    serde_json::from_slice(&plain)
        .map(Some)
        .map_err(|_| "W3_BACKUP_INVALID".into())
}

fn save(path: &Path, backup: &Backup) -> Result<(), String> {
    let plain = serde_json::to_vec(backup).map_err(|_| "W3_BACKUP_INVALID")?;
    let encrypted = protect(&plain).map_err(|_| "W3_BACKUP_ENCRYPT_FAILED")?;
    if encrypted.len() as u64 > MAX_BACKUP_BYTES {
        return Err("W3_BACKUP_TOO_LARGE".into());
    }
    let parent = path.parent().ok_or("W3_BACKUP_PATH_INVALID")?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| "W3_BACKUP_WRITE_FAILED")?;
    file.write_all(&encrypted)
        .map_err(|_| "W3_BACKUP_WRITE_FAILED")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "W3_BACKUP_WRITE_FAILED")?;
    if load(file.path()).ok().flatten().as_ref() != Some(backup) {
        return Err("W3_BACKUP_VERIFY_FAILED".into());
    }
    file.persist(path).map_err(|_| "W3_BACKUP_WRITE_FAILED")?;
    Ok(())
}

fn diagnostic(message: &str) {
    crate::diagnostics::log("warn", "w3-session", message, json!({}));
}

fn load_once(app: &AppHandle, state: &mut SessionState) {
    if state.loaded {
        return;
    }
    state.loaded = true;
    match backup_path(app).and_then(|path| load(&path)) {
        Ok(Some(backup)) => {
            state.backup = Some(backup);
            state.next_renewal = Some(Instant::now());
        }
        Ok(None) => {}
        Err(_) => diagnostic("读取 W3 登录态备份失败"),
    }
}

pub(crate) fn generation() -> u64 {
    GENERATION.load(Ordering::Acquire)
}

pub(crate) fn revision() -> u64 {
    REVISION.load(Ordering::Acquire)
}

pub(crate) fn endpoints() -> [&'static str; 3] {
    #[cfg(feature = "webview2-profile-ci")]
    {
        static FIXTURE: std::sync::OnceLock<Option<[String; 3]>> = std::sync::OnceLock::new();
        if let Some(urls) = FIXTURE.get_or_init(|| {
            let phase = std::env::var("AAW_WEBVIEW2_BENCH_PHASE").ok()?;
            if super::bench::output_path().is_none() || !phase.starts_with("w3-") {
                return None;
            }
            let port = std::env::var("AAW_WEBVIEW2_BENCH_PORT")
                .ok()?
                .parse::<u16>()
                .ok()?;
            Some(
                ["login", "validate", "home"]
                    .map(|path| format!("http://127.0.0.1:{port}/w3/{path}")),
            )
        }) {
            return [&urls[0], &urls[1], &urls[2]];
        }
    }
    [LOGIN, VALIDATE, HOME]
}

pub(super) fn trusted(url: &Url) -> bool {
    #[cfg(feature = "webview2-profile-ci")]
    if url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && let Ok(login) = Url::parse(endpoints()[0])
        && login.origin() == url.origin()
    {
        return true;
    }
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some("login.huawei.com" | "w3.huawei.com" | "longriver.rnd.huawei.com")
        )
}

async fn cookies_for_url(view: &Webview, url: &str) -> Result<Vec<Value>, String> {
    call_cdp(view, "Network.getCookies", json!({ "urls": [url] }))
        .await
        .map_err(|_| "W3_COOKIE_READ_FAILED")?["cookies"]
        .as_array()
        .cloned()
        .ok_or_else(|| "W3_COOKIE_READ_FAILED".into())
}

pub(super) type CookieKey = (String, String, String, String);

fn cookie_key(cookie: &Value) -> CookieKey {
    let host = cookie["url"]
        .as_str()
        .and_then(|url| Url::parse(url).ok())
        .and_then(|url| url.host_str().map(str::to_owned));
    (
        cookie["name"].as_str().unwrap_or_default().to_owned(),
        cookie["domain"]
            .as_str()
            .map(str::to_owned)
            .or(host)
            .unwrap_or_default(),
        cookie["path"].as_str().unwrap_or_default().to_owned(),
        cookie["partitionKey"].to_string(),
    )
}

fn is_auth_cookie(name: &str) -> bool {
    #[cfg(feature = "webview2-profile-ci")]
    if endpoints()[0] != LOGIN && name == "aaw_w3_fixture" {
        return true;
    }
    matches!(name, "hwssot" | "hwssot3")
}

pub(super) fn expired_auth_cookie(url: &Url, header: &str) -> Option<CookieKey> {
    let cookie = tauri::webview::Cookie::parse(header).ok()?;
    if !trusted(url) || !is_auth_cookie(cookie.name()) || cookie.partitioned() == Some(true) {
        return None;
    }
    let expired = cookie.max_age().map_or_else(
        || {
            cookie.expires_datetime().is_some_and(|expires| {
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .is_ok_and(|now| expires.unix_timestamp() <= now.as_secs() as i64)
            })
        },
        |age| age.whole_seconds() <= 0,
    );
    if !expired {
        return None;
    }
    let host = url.host_str()?;
    if cookie.domain().is_some_and(|domain| {
        let domain = domain.trim_start_matches('.').to_ascii_lowercase();
        host != domain && !host.ends_with(&format!(".{domain}"))
    }) {
        return None;
    }
    let domain = cookie.domain().map_or_else(
        || host.to_owned(),
        |domain| format!(".{}", domain.trim_start_matches('.').to_ascii_lowercase()),
    );
    let default_path =
        url.path().rsplit_once('/').map_or(
            "/",
            |(parent, _)| {
                if parent.is_empty() { "/" } else { parent }
            },
        );
    Some((
        cookie.name().to_owned(),
        domain,
        cookie
            .path()
            .filter(|path| path.starts_with('/'))
            .unwrap_or(default_path)
            .to_owned(),
        "null".into(),
    ))
}

pub(crate) struct Cookies {
    session: Vec<Value>,
    gateway: Vec<Value>,
    keys: BTreeSet<(String, String, String, String)>,
}

pub(crate) async fn snapshot(view: &Webview) -> Result<Cookies, String> {
    let [login, validate, home] = endpoints();
    let gateway = cookies_for_url(view, validate).await?;
    let mut session = std::collections::BTreeMap::new();
    let mut keys = BTreeSet::new();
    for (url, cookies) in [
        (validate, gateway.clone()),
        (login, cookies_for_url(view, login).await?),
        (home, cookies_for_url(view, home).await?),
    ] {
        for cookie in &cookies {
            if let Some(entry) = profile::cookie_for_url(cookie, url) {
                let key = cookie_key(&entry);
                let first = keys.insert(key.clone());
                if first && cookie["session"] == true {
                    session.insert(key, entry);
                }
            }
        }
    }
    Ok(Cookies {
        session: session.into_values().collect(),
        gateway,
        keys,
    })
}

impl Cookies {
    fn matches(&self, other: &Self) -> bool {
        self.session == other.session && self.gateway_signature() == other.gateway_signature()
    }

    /// 仅供诊断，不能作为登录成功的判据。
    pub(crate) fn auth_presence(&self) -> (bool, bool) {
        let any = self.keys.iter().any(|key| is_auth_cookie(&key.0));
        let gateway = self.gateway.iter().any(|entry| {
            entry["name"].as_str().is_some_and(is_auth_cookie)
        });
        (any, gateway)
    }

    pub(crate) fn header(&self) -> String {
        self.gateway
            .iter()
            .filter_map(|cookie| {
                Some(format!(
                    "{}={}",
                    cookie["name"].as_str()?,
                    cookie["value"].as_str()?
                ))
            })
            .collect::<Vec<_>>()
            .join("; ")
    }

    fn gateway_signature(&self) -> [u8; 32] {
        let mut cookies: Vec<_> = self.gateway.iter().collect();
        // 不同名称的顺序可变，同名 Cookie 保留网关实际收到的顺序。
        cookies.sort_by(|left, right| left["name"].as_str().cmp(&right["name"].as_str()));
        Sha256::digest(json!(cookies).to_string().as_bytes()).into()
    }

    fn to_backup(self, subject: String) -> Backup {
        Backup {
            subject,
            cookies: self.session,
            gateway_keys: self
                .gateway
                .iter()
                .map(cookie_key)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect(),
        }
    }
}

pub(crate) fn verified_subject(status: u16, body: &str) -> Option<String> {
    if !(200..300).contains(&status) {
        return None;
    }
    let response: Value = serde_json::from_str(body).ok()?;
    let mut subject = None;
    for envelope in [&response, &response["data"]] {
        let Some(value) = envelope.get("uid") else {
            continue;
        };
        let uid = value.as_str()?.trim();
        if uid.is_empty() || uid.len() > 256 || subject.is_some_and(|previous| previous != uid) {
            return None;
        }
        subject = Some(uid);
    }
    subject.map(str::to_owned)
}

enum Validation {
    Valid(String),
    Rejected,
    Unavailable,
}

async fn validate(cookies: &Cookies, check: GatewayCheck<'_>) -> Validation {
    if cookies.gateway.is_empty() {
        return Validation::Rejected;
    }
    match fetch_with_cookie(endpoints()[1], &cookies.header(), 8, check).await {
        Ok(wire) if wire.status == 401 => Validation::Rejected,
        Ok(wire) => verified_subject(wire.status, &wire.body)
            .map_or(Validation::Unavailable, Validation::Valid),
        Err(_) => Validation::Unavailable,
    }
}

pub(super) async fn restore(app: &AppHandle, view: &Webview) -> Result<(), String> {
    let pid = webview2::browser_process_id(view).await?;
    let backup_cookies = {
        let mut state = STATE.lock().await;
        load_once(app, &mut state);
        if state.backup.is_none() {
            return Ok(());
        }
        if state.restored_process != Some(pid) {
            state.restored_views.clear();
            state.authenticated_views.clear();
        }
        // WebView2 释放最后一个控制器时可能丢掉会话 Cookie，即使进程 ID 未变。
        state
            .restored_views
            .retain(|label| app.get_webview(label).is_some());
        state
            .authenticated_views
            .retain(|label| app.get_webview(label).is_some());
        if !state.restored_views.is_empty() {
            state.restored_views.insert(view.label().to_owned());
            mark_authenticated_view(&mut state, view).await?;
            return Ok(());
        }
        state
            .backup
            .as_ref()
            .map(|backup| backup.cookies.clone())
            .unwrap_or_default()
    };
    // 在锁外执行耗时 CDP Cookie 快照与回写，避免阻塞其他新标签创建。
    let live = snapshot(view).await?;
    let missing: Vec<_> = backup_cookies
        .iter()
        .filter(|cookie| !live.keys.contains(&cookie_key(cookie)))
        .collect();
    if !missing.is_empty() {
        call_cdp(view, "Network.setCookies", json!({ "cookies": missing }))
            .await
            .map_err(|_| "W3_COOKIE_RESTORE_FAILED")?;
    }
    let mut state = STATE.lock().await;
    mark_live_view(&mut state, view, pid);
    mark_authenticated_view(&mut state, view).await?;
    Ok(())
}

pub(crate) async fn restore_for_navigation(app: &AppHandle, view: &Webview) {
    #[cfg(feature = "webview2-profile-ci")]
    if super::bench::browser_root().is_some() && endpoints()[0] == LOGIN {
        return;
    }
    if restore(app, view).await.is_err() {
        diagnostic("恢复 W3 登录态备份失败");
    }
}

fn remember(
    app: &AppHandle,
    state: &mut SessionState,
    subject: String,
    cookies: Cookies,
) -> Result<(), String> {
    let signature = cookies.gateway_signature();
    let backup = cookies.to_backup(subject);
    let changed = state.backup.as_ref() != Some(&backup);
    if changed {
        save(&backup_path(app)?, &backup)?;
        if state
            .backup
            .as_ref()
            .is_some_and(|previous| previous.subject != backup.subject)
        {
            state.authenticated_views.clear();
        }
        state.backup = Some(backup);
    }
    if changed || state.validated_gateway != Some(signature) {
        REVISION.fetch_add(1, Ordering::AcqRel);
    }
    state.validated_gateway = Some(signature);
    state.next_renewal = Some(Instant::now() + RENEWAL_INTERVAL);
    state.retry = Duration::from_secs(60);
    Ok(())
}

pub(crate) async fn login_verified(
    app: &AppHandle,
    view: &Webview,
    subject: String,
    original: Cookies,
    epoch: u64,
    version: u64,
) -> Result<(), String> {
    if generation() != epoch {
        return Err("W3_SAVE_CANCELLED".into());
    }
    let latest = snapshot(view).await?;
    let cookies = if latest.gateway_signature() == original.gateway_signature() {
        original
    } else {
        if generation() != epoch {
            return Err("W3_SAVE_CANCELLED".into());
        }
        match validate(&latest, GatewayCheck::Save).await {
            Validation::Valid(current) if current == subject => latest,
            Validation::Valid(_) => return Err("W3_SAVE_SUBJECT_CHANGED".into()),
            Validation::Rejected => return Err("W3_SAVE_GATEWAY_REJECTED".into()),
            Validation::Unavailable => return Err("W3_SAVE_GATEWAY_UNAVAILABLE".into()),
        }
    };
    let pid = webview2::browser_process_id(view)
        .await
        .map_err(|_| "W3_SAVE_VIEW_UNAVAILABLE")?;
    let mut state = STATE.lock().await;
    if generation() != epoch || app.get_webview(view.label()).is_none() {
        return Err("W3_SAVE_CANCELLED".into());
    }
    if revision() != version {
        return Err("W3_SAVE_SUPERSEDED".into());
    }
    load_once(app, &mut state);
    remember(app, &mut state, subject, cookies)?;
    mark_live_view(&mut state, view, pid);
    state.authenticated_views.insert(view.label().to_owned());
    Ok(())
}

async fn mark_authenticated_view(state: &mut SessionState, view: &Webview) -> Result<(), String> {
    let gateway = cookies_for_url(view, endpoints()[1]).await?;
    if state.backup.as_ref().is_some_and(|backup| {
        gateway.iter().any(|live| {
            is_auth_cookie(&cookie_key(live).0)
                && backup.cookies.iter().any(|saved| {
                    cookie_key(saved) == cookie_key(live) && saved["value"] == live["value"]
                })
        })
    }) {
        state.authenticated_views.insert(view.label().to_owned());
    }
    Ok(())
}

fn mark_live_view(state: &mut SessionState, view: &Webview, pid: u32) {
    if state.restored_process != Some(pid) {
        state.restored_views.clear();
        state.authenticated_views.clear();
    }
    state.restored_process = Some(pid);
    state.restored_views.insert(view.label().to_owned());
}

fn invalidate(app: &AppHandle, state: &mut SessionState) -> Result<Option<String>, String> {
    GENERATION.fetch_add(1, Ordering::AcqRel);
    state.loaded = true;
    state.next_renewal = None;
    state.restored_process = None;
    state.restored_views.clear();
    state.authenticated_views.clear();
    state.validated_gateway = None;
    if let Some(window) = app.get_webview_window(RENEWAL_VIEW) {
        let _ = window.destroy();
    }
    match std::fs::remove_file(backup_path(app)?) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("W3_BACKUP_DELETE_FAILED".into()),
    }
    Ok(state.backup.take().map(|backup| backup.subject))
}

pub(super) async fn clear_with(
    app: &AppHandle,
    clear: impl std::future::Future<Output = Result<(), String>>,
) -> Result<(), String> {
    let mut state = STATE.lock().await;
    invalidate(app, &mut state)?;
    let result = clear.await;
    GENERATION.fetch_add(1, Ordering::AcqRel);
    result
}

// 使用响应信号后重新读取浏览器状态，避免将响应头或失效的异步校验结果落盘。
pub(super) async fn observe(
    app: &AppHandle,
    view: &Webview,
    epoch: u64,
    expiry_revision: u64,
    expired: BTreeSet<CookieKey>,
) -> Result<(), String> {
    let _observation = OBSERVATION.lock().await;
    if generation() != epoch {
        return Ok(());
    }
    let version = revision();
    let current = snapshot(view).await?;
    {
        let mut state = STATE.lock().await;
        load_once(app, &mut state);
        if generation() != epoch
            || state.backup.as_ref().is_some_and(|backup| {
                backup.cookies == current.session
                    && state.validated_gateway == Some(current.gateway_signature())
            })
        {
            return Ok(());
        }
    }
    let validation = validate(&current, GatewayCheck::Observe).await;
    let mut state = STATE.lock().await;
    if generation() != epoch || revision() != version || !snapshot(view).await?.matches(&current) {
        return Ok(());
    }
    match validation {
        Validation::Valid(subject)
            if state
                .backup
                .as_ref()
                .is_none_or(|old| old.subject == subject) =>
        {
            remember(app, &mut state, subject, current)?;
            mark_live_view(&mut state, view, webview2::browser_process_id(view).await?);
            state.authenticated_views.insert(view.label().to_owned());
        }
        Validation::Rejected
            if expiry_revision == version
                && state.authenticated_views.contains(view.label())
                && state.backup.as_ref().is_some_and(|backup| {
                    backup.gateway_keys.iter().any(|key| {
                        expired.contains(key)
                            && !current
                                .gateway
                                .iter()
                                .any(|cookie| cookie_key(cookie) == *key)
                    })
                }) =>
        {
            let subject = invalidate(app, &mut state)?;
            let result =
                profile::clear_login_cookies(view, endpoints().map(str::to_owned).to_vec()).await;
            GENERATION.fetch_add(1, Ordering::AcqRel);
            result?;
            if let Some(subject) = subject {
                let _ = app.emit_to("main", "aaw://w3-signed-out", subject);
            }
        }
        _ => {}
    }
    Ok(())
}

struct Renewal(tauri::WebviewWindow);

impl Drop for Renewal {
    fn drop(&mut self) {
        let _ = self.0.destroy();
    }
}

async fn renew(app: &AppHandle, epoch: u64) -> Result<(), String> {
    {
        let state = STATE.lock().await;
        if generation() != epoch || state.backup.is_none() {
            return Ok(());
        }
    }
    // 在锁外创建隐藏续期窗口，并传入与内嵌浏览器一致的 additional_browser_args 避免环境参数冲突。
    let window = Renewal(
        WebviewWindowBuilder::new(
            app,
            RENEWAL_VIEW,
            WebviewUrl::External(Url::parse("about:blank").map_err(|_| "W3_URL_INVALID")?),
        )
        .data_directory(profile::directory(app)?)
        .profile_identifier(*profile::ID.as_bytes())
        .additional_browser_args(&profile::browser_args())
        .visible(false)
        .skip_taskbar(true)
        .on_navigation(move |url| {
            generation() == epoch && (trusted(url) || url.as_str() == "about:blank")
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .map_err(|_| "W3_RENEW_WINDOW_FAILED")?,
    );
    let view = window.0.as_ref();
    profile::verify(app, view).await?;
    restore(app, view).await?;
    let before = snapshot(view).await?.gateway_signature();
    window
        .0
        .navigate(Url::parse(endpoints()[0]).map_err(|_| "W3_URL_INVALID")?)
        .map_err(|_| "W3_RENEW_NAVIGATION_FAILED")?;
    // 给登录服务完成跳转的时间。交互式登录页留给下次用户主动打开。
    for _ in 0..8 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if generation() != epoch {
            return Ok(());
        }
        let needs_interaction = call_cdp(view, "Runtime.evaluate", json!({
            "expression": "Array.from(document.querySelectorAll('input[type=password],input[autocomplete=one-time-code]')).some(input => input.getClientRects().length > 0)",
            "returnByValue": true,
        })).await.map_err(|_| "W3_RENEW_PROBE_FAILED")?["result"]["value"] == true;
        if needs_interaction {
            let mut state = STATE.lock().await;
            if generation() == epoch {
                state.next_renewal = None;
            }
            return Ok(());
        }
        let latest = snapshot(view).await?;
        if latest.gateway_signature() == before {
            continue;
        }
        let version = revision();
        if let Validation::Valid(subject) = validate(&latest, GatewayCheck::Renew).await {
            let mut state = STATE.lock().await;
            if generation() == epoch
                && revision() == version
                && state
                    .backup
                    .as_ref()
                    .is_some_and(|old| old.subject == subject)
                && snapshot(view).await?.matches(&latest)
            {
                remember(app, &mut state, subject, latest)?;
                return Ok(());
            }
        }
    }
    Ok(())
}

#[cfg(feature = "webview2-profile-ci")]
pub(super) async fn renew_fixture(app: &AppHandle) -> Result<(), String> {
    {
        let mut state = STATE.lock().await;
        load_once(app, &mut state);
    }
    renew(app, generation()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dpapi_backup_contains_no_plaintext_and_round_trips() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join(".w3-session-v1.dpapi");
        let value = "fixture-session-cookie-value";
        let backup = Backup {
            subject: "fixture".into(),
            cookies: vec![json!({"name":"w3", "value":value, "url":LOGIN, "path":"/"})],
            gateway_keys: vec![],
        };
        assert!(load(&path).unwrap().is_none());
        save(&path, &backup).unwrap();
        assert!(
            !std::fs::read(&path)
                .unwrap()
                .windows(value.len())
                .any(|bytes| bytes == value.as_bytes())
        );
        assert!(load(&path).unwrap().as_ref() == Some(&backup));
        std::fs::write(&path, b"corrupted").unwrap();
        assert!(load(&path).is_err());
    }

    #[test]
    fn accepted_subject_requires_success_and_enterprise_identity() {
        assert_eq!(
            verified_subject(200, r#"{"uid":"tester"}"#).as_deref(),
            Some("tester")
        );
        assert_eq!(verified_subject(401, r#"{"uid":"tester"}"#), None);
        assert_eq!(verified_subject(200, r#"{"uid":""}"#), None);
        assert_eq!(
            verified_subject(200, r#"{"data":{"uid":"tester","userId":"unrelated"}}"#).as_deref(),
            Some("tester")
        );
        for response in [
            r#"{"uid":"one","data":{"uid":"two"}}"#,
            r#"{"uid":17}"#,
            r#"{"userId":"tester"}"#,
        ] {
            assert_eq!(verified_subject(200, response), None);
        }
        assert!(!trusted(
            &Url::parse("https://w3.huawei.com.example.test/").unwrap()
        ));
        assert!(!trusted(&Url::parse("https://w3.huawei.com:444/").unwrap()));
    }

    #[test]
    fn auth_presence_distinguishes_profile_from_gateway_scope() {
        let auth = json!({"name":"hwssot", "value":"fixture"});
        let mut snapshot = Cookies {
            session: vec![],
            gateway: vec![json!({"name":"locale","value":"zh"})],
            keys: BTreeSet::new(),
        };
        assert_eq!(snapshot.auth_presence(), (false, false));
        snapshot.keys.insert(cookie_key(&auth));
        assert_eq!(snapshot.auth_presence(), (true, false));
        assert_eq!(snapshot.header(), "locale=zh");
        snapshot.gateway.push(auth);
        assert_eq!(snapshot.auth_presence(), (true, true));
    }

    #[test]
    fn gateway_cookie_order_only_matters_for_duplicate_names() {
        let snapshot = |gateway| Cookies {
            gateway,
            session: vec![],
            keys: BTreeSet::new(),
        };
        let a = json!({"name":"ticket","value":"a","path":"/x"});
        let b = json!({"name":"ticket","value":"b","path":"/"});
        let other = json!({"name":"locale","value":"zh"});
        let original = snapshot(vec![a.clone(), b.clone(), other.clone()]);
        assert!(original.matches(&snapshot(vec![other.clone(), a.clone(), b.clone()])));
        assert!(!original.matches(&snapshot(vec![b, a, other])));
    }

    #[test]
    fn only_explicit_expiry_of_a_scoped_auth_cookie_is_a_logout_signal() {
        let url = Url::parse("https://login.huawei.com/aa/logout").unwrap();
        assert_eq!(
            expired_auth_cookie(&url, "hwssot=; Domain=.huawei.com; Path=/; Max-Age=0"),
            Some((
                "hwssot".into(),
                ".huawei.com".into(),
                "/".into(),
                "null".into()
            ))
        );
        assert_eq!(
            expired_auth_cookie(&url, "hwssot3=; Expires=Sat, 01 Jan 2000 00:00:00 GMT")
                .map(|key| key.2)
                .as_deref(),
            Some("/aa")
        );
        for header in [
            "locale=; Path=/; Max-Age=0",
            "hwssot=rotation; Path=/; Max-Age=3600",
            "hwssot=; Path=/",
            "hwssot=; Path=/; Max-Age=0; Secure; Partitioned",
        ] {
            assert!(expired_auth_cookie(&url, header).is_none());
        }
        let other = Url::parse("https://huawei.com.example.test/logout").unwrap();
        assert!(expired_auth_cookie(&other, "hwssot=; Max-Age=0").is_none());
    }
}

pub(crate) fn start(app: AppHandle) {
    #[cfg(feature = "webview2-profile-ci")]
    if super::bench::browser_root().is_some() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let epoch = {
                let mut state = STATE.lock().await;
                load_once(&app, &mut state);
                if !state
                    .next_renewal
                    .is_some_and(|time| time <= Instant::now())
                {
                    continue;
                }
                state.next_renewal = Some(Instant::now() + state.retry);
                state.retry = (state.retry * 2).min(RENEWAL_INTERVAL);
                generation()
            };
            match tokio::time::timeout(Duration::from_secs(30), renew(&app, epoch)).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => diagnostic("W3 静默续期失败"),
                Err(_) => diagnostic("W3 静默续期超时"),
            }
        }
    });
}
