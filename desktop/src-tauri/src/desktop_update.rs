//! Native-owned update state. Signed bytes are the trust boundary; URLs never come from uploads.
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{UnparsedPublicKey, ED25519};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[cfg(windows)]
mod recovery;
#[cfg(windows)]
pub(crate) use recovery::recover_interrupted;
mod incremental;
pub(crate) mod resources;
const REPO: &str = "https://github.com/pi-ixel/Awesome-Agent-Workflow";
const MAX_PACKAGE: u64 = 512 * 1024 * 1024;
const MAX_METADATA: usize = 96 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Manifest {
    schema: u32,
    pub version: String,
    platform: String,
    kind: String,
    file_name: String,
    size: u64,
    #[serde(default)]
    installed_size: u64,
    sha256: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub published_at: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    pub auto_check: bool,
    pub check_interval_minutes: u32,
    pub auto_download: bool,
    pub auto_install: bool,
    pub server: String,
    pub acceleration: bool,
    pub contribute: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            auto_check: true,
            check_interval_minutes: 30,
            auto_download: true,
            auto_install: true,
            server: option_env!("AAW_DESKTOP_UPDATE_SERVER")
                .filter(|s| !s.is_empty())
                .unwrap_or("http://39.108.107.148:18081")
                .into(),
            acceleration: true,
            contribute: true,
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transfer {
    version: String,
    route: String,
    full_size: u64,
    size: u64,
    received: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    phase: String,
    current_version: String,
    ready: Option<Manifest>,
    available: Option<Manifest>,
    voice_updates: Vec<String>,
    transfer: Option<Transfer>,
    progress: u8,
    downloaded_bytes: u64,
    bytes_per_second: u64,
    error: Option<String>,
    upload_error: Option<String>,
    source_messages: Vec<String>,
    installed: bool,
    preferences: Preferences,
}
pub struct Updates {
    snapshot: Mutex<Snapshot>,
    ready_envelope: Mutex<Option<incremental::Ready>>,
    check: tokio::sync::Mutex<()>,
    upload: tokio::sync::Mutex<()>,
    frozen: Mutex<bool>,
    preferences_lock: tokio::sync::Mutex<()>,
    paused: tokio::sync::watch::Sender<bool>,
    schedule_changed: tokio::sync::Notify,
}
impl Updates {
    pub fn new(product_name: &str) -> Self {
        Self {
            snapshot: Mutex::new(Snapshot {
                phase: "idle".into(),
                current_version: crate::desktop_version().into(),
                ready: None,
                available: None,
                voice_updates: vec![],
                transfer: None,
                progress: 0,
                downloaded_bytes: 0,
                bytes_per_second: 0,
                error: None,
                upload_error: None,
                source_messages: Vec::new(),
                installed: installed_location(product_name).is_some(),
                preferences: Preferences::default(),
            }),
            ready_envelope: Mutex::new(None),
            check: tokio::sync::Mutex::new(()),
            upload: tokio::sync::Mutex::new(()),
            frozen: Mutex::new(false),
            preferences_lock: tokio::sync::Mutex::new(()),
            paused: tokio::sync::watch::channel(false).0,
            schedule_changed: tokio::sync::Notify::new(),
        }
    }

    pub fn pause(&self) {
        self.paused.send_replace(true);
    }
    pub fn resume(&self) {
        self.paused.send_replace(false);
    }
    pub fn paused(&self) -> bool {
        *self.paused.borrow()
    }
    async fn interruptible(
        &self,
        task: impl Future<Output = Result<(), String>>,
    ) -> Result<(), String> {
        let mut paused = self.paused.subscribe();
        tokio::select! {
            biased;
            _=paused.wait_for(|v|*v)=>Err("下载已暂停".into()),
            result=task=>result,
        }
    }
    pub fn installing(&self) -> bool {
        *self.frozen.lock().unwrap()
    }

    fn automatic_check_settings(&self) -> (bool, Duration) {
        let snapshot = self.snapshot.lock().unwrap();
        (
            snapshot.preferences.auto_check,
            Duration::from_secs(u64::from(snapshot.preferences.check_interval_minutes) * 60),
        )
    }
}
fn public_key() -> &'static str {
    option_env!("AAW_DESKTOP_UPDATE_PUBLIC_KEY")
        .filter(|key| !key.trim().is_empty())
        .unwrap_or(include_str!("../../update-public-key.txt"))
        .trim()
}
fn verified_bytes(envelope: &Envelope, key: &str) -> Result<Vec<u8>, String> {
    if key.is_empty() {
        return Err("此构建未配置更新验证公钥，请安装正式发布版本".into());
    }
    let decoded = STANDARD.decode(key).map_err(|_| "更新公钥无效")?;
    if decoded.len() != 32 {
        return Err("更新公钥长度无效".into());
    }
    let key = UnparsedPublicKey::new(&ED25519, decoded);
    if envelope.payload.len() > 64000 {
        return Err("更新清单过大".into());
    }
    let bytes = STANDARD
        .decode(&envelope.payload)
        .map_err(|e| e.to_string())?;
    let signature = STANDARD
        .decode(&envelope.signature)
        .map_err(|e| e.to_string())?;
    key.verify(&bytes, &signature)
        .map_err(|_| "更新签名验证失败")?;
    Ok(bytes)
}
fn verify(envelope: &Envelope, key: &str) -> Result<Manifest, String> {
    let bytes = verified_bytes(envelope, key)?;
    let data: Manifest = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let version = Version::parse(&data.version).map_err(|e| e.to_string())?;
    if version.to_string() != data.version
        || !version.pre.is_empty()
        || !version.build.is_empty()
        || data.schema != 1
        || data.platform != "windows-x86_64"
        || data.kind != "nsis"
        || data.file_name != format!("AAW-Desktop-{}-windows-x64-setup.exe", data.version)
        || data.size == 0
        || data.size > MAX_PACKAGE
        || data.sha256.len() != 64
        || !data
            .sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("更新清单字段无效".into());
    }
    Ok(data)
}
pub(super) fn shell_path(path: &Path) -> PathBuf {
    crate::storage_location::strip_verbatim_prefix(path)
}

fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    let path = shell_path(&crate::storage_location::updates_dir(app)?);
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}
fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("AAW-Desktop/{}", crate::desktop_version()))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(600))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| e.to_string())
}
fn change(app: &AppHandle, update: impl FnOnce(&mut Snapshot)) {
    let state = app.state::<Updates>();
    let mut snapshot = state.snapshot.lock().unwrap();
    let previous = snapshot.phase.clone();
    update(&mut snapshot);
    if snapshot.phase != previous {
        crate::diagnostics::log(
            if snapshot.phase == "error" {
                "error"
            } else {
                "info"
            },
            "desktop-update",
            "更新状态变更",
            serde_json::json!({"from": previous, "phase": snapshot.phase, "error": snapshot.error, "sources": snapshot.source_messages}),
        );
    }
    let _ = app.emit("desktop-update", snapshot.clone());
}
#[derive(Debug)]
enum MetadataError {
    Network,
    Http(u16),
    Invalid(String),
}
impl std::fmt::Display for MetadataError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Network => write!(f, "网络连接失败或超时，请检查网络后重试"),
            Self::Http(404) => write!(f, "更新资源不存在（HTTP 404）"),
            Self::Http(403 | 429) => write!(f, "请求被拒绝或触发限流，请稍后重试"),
            Self::Http(status) => write!(f, "更新服务响应异常（HTTP {status}）"),
            Self::Invalid(reason) => write!(f, "更新响应无效：{reason}"),
        }
    }
}
fn server_metadata_error(error: MetadataError) -> String {
    match error {
        MetadataError::Http(404) => "更新接口未部署或服务器地址不正确（HTTP 404）".into(),
        other => other.to_string(),
    }
}
async fn metadata(
    http: &reqwest::Client,
    url: &str,
    limit: usize,
) -> Result<Vec<u8>, MetadataError> {
    let mut request = http.get(url);
    if url.starts_with("https://api.github.com/repos/pi-ixel/Awesome-Agent-Workflow/releases?") {
        request = request.header(reqwest::header::ACCEPT_ENCODING, "gzip");
    }
    let response = request
        .header(
            reqwest::header::ACCEPT,
            if url.starts_with(
                "https://api.github.com/repos/pi-ixel/Awesome-Agent-Workflow/releases/assets/",
            ) {
                "application/octet-stream"
            } else {
                "application/json"
            },
        )
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| MetadataError::Network)?;
    if !response.status().is_success() {
        return Err(MetadataError::Http(response.status().as_u16()));
    }
    let compressed = response
        .headers()
        .get(reqwest::header::CONTENT_ENCODING)
        .is_some_and(|v| v == "gzip");
    let bytes = response_bytes(response, limit)
        .await
        .map_err(MetadataError::Invalid)?;
    if !compressed {
        return Ok(bytes);
    }
    use std::io::Read;
    let mut decoded = Vec::new();
    flate2::read::GzDecoder::new(bytes.as_slice())
        .take(limit as u64 + 1)
        .read_to_end(&mut decoded)
        .map_err(|_| MetadataError::Invalid("更新响应压缩格式错误".into()))?;
    if decoded.len() > limit {
        return Err(MetadataError::Invalid("更新响应过大".into()));
    }
    Ok(decoded)
}
async fn response_bytes(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > limit {
            return Err("更新响应过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
fn release_asset_id(release: &serde_json::Value, name: &str) -> Option<u64> {
    release["assets"]
        .as_array()?
        .iter()
        .find(|asset| asset["name"] == name)?["id"]
        .as_u64()
}
fn asset_url(id: u64) -> String {
    format!("https://api.github.com/repos/pi-ixel/Awesome-Agent-Workflow/releases/assets/{id}")
}
async fn github(http: &reqwest::Client) -> Result<Option<(Envelope, String)>, String> {
    // Desktop releases deliberately are not GitHub's global `latest` (CLI shares this repo).
    let bytes = metadata(
        http,
        "https://api.github.com/repos/pi-ixel/Awesome-Agent-Workflow/releases?per_page=100",
        4 * 1024 * 1024,
    )
    .await
    .map_err(|e| e.to_string())?;
    let releases: Vec<serde_json::Value> =
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    resources::observe(&releases);
    let mut candidates = Vec::new();
    for release in releases {
        if release["draft"].as_bool() != Some(false)
            || release["prerelease"].as_bool() != Some(false)
        {
            continue;
        }
        let Some(tag) = release["tag_name"].as_str() else {
            continue;
        };
        let Some(version) = tag
            .strip_prefix("desktop-v")
            .and_then(|s| Version::parse(s).ok())
        else {
            continue;
        };
        if !version.pre.is_empty() || !version.build.is_empty() {
            continue;
        }
        if let (Some(manifest_id), Some(installer_id)) = (
            release_asset_id(&release, "desktop-update.json"),
            release_asset_id(
                &release,
                &format!("AAW-Desktop-{version}-windows-x64-setup.exe"),
            ),
        ) {
            candidates.push((version, manifest_id, installer_id));
        }
    }
    let Some((version, manifest_id, installer_id)) =
        candidates.into_iter().max_by(|a, b| a.0.cmp(&b.0))
    else {
        return Ok(None);
    };
    let bytes = metadata(http, &asset_url(manifest_id), MAX_METADATA)
        .await
        .map_err(|e| e.to_string())?;
    let envelope: Envelope =
        serde_json::from_slice(&bytes).map_err(|_| "签名清单格式无效".to_string())?;
    if verify(&envelope, public_key())?.version != version.to_string() {
        return Err("发布标签与签名版本不一致".into());
    }
    Ok(Some((envelope, asset_url(installer_id))))
}
async fn cached_server(
    http: &reqwest::Client,
    settings: &Preferences,
) -> Result<Option<Envelope>, String> {
    if !settings.acceleration || settings.server.is_empty() {
        return Ok(None);
    }
    let bytes = metadata(
        http,
        &format!("{}/api/v1/desktop/latest", settings.server),
        MAX_METADATA,
    )
    .await
    .map_err(server_metadata_error)?;
    serde_json::from_slice(&bytes).map_err(|_| "签名清单格式无效".into())
}
async fn verify_file(path: &Path, data: &Manifest) -> Result<(), String> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| e.to_string())?;
    if file.metadata().await.map_err(|e| e.to_string())?.len() != data.size {
        return Err("安装包大小不匹配".into());
    }
    let mut digest = Sha256::new();
    // This buffer lives across awaits. Keeping it inline inflates every enclosing
    // update future and the Tauri IPC dispatch stack frame on Windows. The release
    // binary can exhaust its 1 MiB UI-thread stack before update_install is polled.
    let mut buffer = vec![0u8; 65536];
    loop {
        let n = file.read(&mut buffer).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        digest.update(&buffer[..n]);
    }
    if format!("{:x}", digest.finalize()) != data.sha256 {
        return Err("安装包哈希验证失败".into());
    }
    Ok(())
}
async fn download_file(
    http: &reqwest::Client,
    url: &str,
    data: &Manifest,
    path: &Path,
    report: impl Fn((u8, u64, u64)),
) -> Result<(), String> {
    // 断点文件按签名摘要隔离。服务端忽略 Range 时从零覆盖，避免拼接两个版本。
    let offset = tokio::fs::metadata(path)
        .await
        .ok()
        .map(|m| m.len())
        .filter(|&n| n < data.size)
        .unwrap_or(0);
    let mut request = http
        .get(url)
        .header(reqwest::header::ACCEPT, "application/octet-stream");
    if offset > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={offset}-"));
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && offset > 0 {
        let _ = tokio::fs::remove_file(path).await;
    }
    let mut response = response.error_for_status().map_err(|e| e.to_string())?;
    let partial = response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    let range = format!("bytes {offset}-{}/{}", data.size - 1, data.size);
    if partial
        && (offset == 0
            || response
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|h| h.to_str().ok())
                != Some(range.as_str()))
    {
        let _ = tokio::fs::remove_file(path).await;
        return Err("更新断点范围无效".into());
    }
    let mut count = if partial { offset } else { 0 };
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .append(partial)
        .truncate(!partial)
        .open(path)
        .await
        .map_err(|e| e.to_string())?;
    let mut sample = std::time::Instant::now();
    // 失败、暂停或流提前结束时也要计入最近一次界面刷新后的流量。
    struct LastSample<T: Fn((u8, u64, u64))> {
        report: T,
        bytes: u64,
        reported: u64,
        total: u64,
    }
    impl<T: Fn((u8, u64, u64))> Drop for LastSample<T> {
        fn drop(&mut self) {
            if self.bytes > self.reported {
                (self.report)((
                    (self.bytes * 100 / self.total).min(100) as u8,
                    self.bytes,
                    0,
                ));
            }
        }
    }
    let mut tail = LastSample {
        report,
        bytes: count,
        reported: count,
        total: data.size,
    };
    let mut sampled_bytes = count;
    (tail.report)(((count * 100 / data.size) as u8, count, 0));
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        count += chunk.len() as u64;
        tail.bytes = count;
        if count > data.size {
            return Err("安装包超过签名大小".into());
        }
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        let next = (count * 100 / data.size) as u8;
        let elapsed = sample.elapsed();
        if elapsed >= Duration::from_millis(250) || count == data.size {
            let rate = ((count - sampled_bytes) as f64 / elapsed.as_secs_f64().max(0.001)) as u64;
            (tail.report)((next, count, rate));
            sample = std::time::Instant::now();
            sampled_bytes = count;
            tail.reported = count;
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    verify_file(path, data).await
}
async fn download(
    app: &AppHandle,
    http: &reqwest::Client,
    url: &str,
    data: &Manifest,
    path: &Path,
) -> Result<(), String> {
    let previous = std::cell::Cell::new(None::<u64>);
    download_file(http, url, data, path, move |(progress, bytes, rate)| {
        change(app, |s| {
            if let (Some(info), Some(last)) = (&mut s.transfer, previous.replace(Some(bytes))) {
                info.received = info.received.saturating_add(bytes.saturating_sub(last));
            }
            s.progress = progress;
            s.downloaded_bytes = bytes;
            s.bytes_per_second = rate;
        })
    })
    .await
}
async fn acquire(
    app: &AppHandle,
    http: &reqwest::Client,
    dir: &Path,
    url: &str,
    data: &Manifest,
) -> Result<(), String> {
    let path = dir.join(format!("{}.exe", data.sha256));
    if verify_file(&path, data).await.is_ok() {
        return Ok(());
    }
    let tmp = dir.join(format!("{}.part", data.sha256));
    let offset = tokio::fs::metadata(&tmp).await.map_or(0, |m| m.len());
    if let Err(message) =
        incremental::installation_space(app, data, data.size.saturating_sub(offset)).await
    {
        app.state::<Updates>().pause();
        let _ = std::fs::write(dir.join("paused"), b"1");
        change(app, |s| s.error = Some(message.clone()));
        return Err(message);
    }
    for attempt in 0..=2 {
        let service = app.state::<Updates>();
        if let Err(e) = service
            .interruptible(download(app, http, url, data, &tmp))
            .await
        {
            if service.paused() {
                return Err(e);
            }
            if attempt == 2 {
                return Err(e);
            }
            tokio::time::sleep(Duration::from_millis(300 * (attempt + 1))).await;
            continue;
        }
        for retry in 0..=5 {
            match tokio::fs::rename(&tmp, &path).await {
                Ok(()) => return Ok(()),
                Err(e) if retry == 5 => return Err(e.to_string()),
                Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
            }
        }
    }
    Err("无法保存更新".into())
}
async fn contribute(app: AppHandle, envelope: Envelope, path: PathBuf) {
    let service = app.state::<Updates>();
    let Ok(_lock) = service.upload.try_lock() else {
        return;
    };
    let settings = service.snapshot.lock().unwrap().preferences.clone();
    if !settings.acceleration || !settings.contribute || settings.server.is_empty() {
        return;
    }
    let result: Result<(), String> = async {
        let data = verify(&envelope, public_key())?;
        verify_file(&path, &data).await?;
        let http = client()?;
        let response = http
            .post(format!("{}/api/v1/desktop/uploads", settings.server))
            .json(&envelope)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let claim: serde_json::Value =
            serde_json::from_slice(&response_bytes(response, MAX_METADATA).await?)
                .map_err(|e| e.to_string())?;
        match claim["status"].as_str() {
            Some("ready" | "busy") => return Ok(()),
            Some("upload") => {}
            _ => return Err("上传资格响应无效".into()),
        }
        let token = claim["token"].as_str().ok_or("上传资格响应无效")?;
        let file = tokio::fs::File::open(&path)
            .await
            .map_err(|e| e.to_string())?;
        http.put(format!(
            "{}/api/v1/desktop/uploads/{}",
            settings.server, data.sha256
        ))
        .bearer_auth(token)
        .header(reqwest::header::CONTENT_LENGTH, data.size)
        .body(reqwest::Body::wrap_stream(
            tokio_util::io::ReaderStream::new(file),
        ))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
        Ok(())
    }
    .await;
    change(&app, |s| s.upload_error = result.err());
}
async fn check(app: &AppHandle, download_requested: bool) -> Result<(), String> {
    let service = app.state::<Updates>();
    let Ok(_lock) = service.check.try_lock() else {
        return Ok(());
    };
    if *service.frozen.lock().unwrap() {
        return Ok(());
    }
    if service.paused() && !download_requested {
        return Ok(());
    }
    if public_key().is_empty() {
        return Err("此构建未配置更新验证公钥，请安装正式发布版本".into());
    }
    if !cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        return Err("首期更新仅支持 Windows x64".into());
    }
    let _plan = incremental::reserve(&folder(app)?, 0)?;
    change(app, |s| {
        s.phase = "checking".into();
        s.error = None;
        s.source_messages.clear();
    });
    let settings = service.snapshot.lock().unwrap().preferences.clone();
    let http = client()?;
    let (gh, server) = tokio::join!(github(&http), cached_server(&http, &settings));
    let (gh, github_download_url) = match gh {
        Ok(Some((envelope, url))) => (Ok(Some(envelope)), Some(url)),
        Ok(None) => (Ok(None), None),
        Err(error) => (Err(error), None),
    };
    let mut candidates = Vec::new();
    let mut messages = Vec::new();
    let mut failures = Vec::new();
    for (source, envelope) in [(false, gh), (true, server)] {
        let name = if source { "加速服务器" } else { "GitHub" };
        match envelope {
            Ok(Some(envelope)) => match verify(&envelope, public_key()) {
                Ok(data) => {
                    messages.push(format!("{name}：已验证版本 {}", data.version));
                    candidates.push((data, envelope, source));
                }
                Err(error) => {
                    let message = format!("{name}：{error}，已拒绝此更新");
                    messages.push(message.clone());
                    failures.push(message);
                }
            },
            Ok(None) => messages.push(format!(
                "{name}：{}",
                if !source {
                    "尚未发布带签名的 Desktop 版本"
                } else if !settings.acceleration || settings.server.is_empty() {
                    "未启用"
                } else {
                    "尚无已缓存的安装包"
                }
            )),
            Err(error) => {
                let message = format!("{name}：{error}");
                messages.push(message.clone());
                failures.push(message);
            }
        }
    }
    change(app, |s| s.source_messages = messages);
    let Some((data, envelope, _source)) = candidates
        .iter()
        .max_by_key(|(m, _, _)| Version::parse(&m.version).unwrap())
        .cloned()
    else {
        if !failures.is_empty() {
            return Err(failures.join("；"));
        }
        change(app, |s| {
            s.phase = if s.ready.is_some() {
                "ready"
            } else {
                "no-release"
            }
            .into()
        });
        return Ok(());
    };
    if candidates
        .iter()
        .any(|(m, _, _)| m.version == data.version && m.sha256 != data.sha256)
    {
        return Err("相同版本的签名安装包不一致，已停止更新".into());
    }
    let ready = service.snapshot.lock().unwrap().ready.clone();
    if Version::parse(&data.version).unwrap() <= Version::parse(crate::desktop_version()).unwrap()
        || ready.as_ref().is_some_and(|m| {
            Version::parse(&m.version).unwrap() >= Version::parse(&data.version).unwrap()
        })
    {
        change(app, |s| {
            s.available = None;
            s.phase = if s.ready.is_some() {
                "ready"
            } else {
                "up-to-date"
            }
            .into()
        });
        return Ok(());
    }
    if !service.snapshot.lock().unwrap().installed {
        change(app, |s| {
            s.available = None;
            s.ready = Some(data);
            s.phase = "manual".into();
        });
        return Ok(());
    }
    // Read the live preference after metadata I/O, so disabling auto-download takes effect.
    let auto_download = service.snapshot.lock().unwrap().preferences.auto_download;
    let server_has = candidates
        .iter()
        .any(|(m, _, server)| *server && m.sha256 == data.sha256);
    let mut record = incremental::Ready {
        full: envelope,
        delta: None,
    };
    let mut selected = data.clone();
    let dir = folder(app)?;
    if !download_requested
        && std::fs::read_to_string(dir.join("failed-version"))
            .ok()
            .as_deref()
            == Some(&data.version)
    {
        change(app, |s| {
            s.phase = "available".into();
            s.available = Some(data);
            s.error = Some("上次安装失败，已恢复旧版，可手动重试下载".into())
        });
        return Ok(());
    }
    let mut complete = dir.join(format!("{}.exe", data.sha256)).is_file();
    if complete {
        complete = verify_file(&dir.join(format!("{}.exe", data.sha256)), &data)
            .await
            .is_ok();
    }
    if !server_has && !complete && github_download_url.is_some() {
        record.delta = incremental::discover(&http, &data).await;
        if record.delta.is_some() {
            match record
                .inspect(
                    &incremental::root(app)?,
                    public_key(),
                    should_download(auto_download, download_requested),
                )
                .await
            {
                Ok(package) => selected = package,
                Err(_) => record.delta = None,
            }
        }
    }
    change(app, |s| {
        let received = s
            .transfer
            .as_ref()
            .filter(|t| t.version == data.version)
            .map_or(0, |t| t.received);
        s.transfer = Some(Transfer {
            version: data.version.clone(),
            route: if server_has {
                "server"
            } else if record.delta.is_some() {
                "delta"
            } else {
                "full"
            }
            .into(),
            full_size: data.size,
            size: selected.size,
            received,
        });
        s.available = Some(selected.clone());
    });
    if !should_download(auto_download, download_requested) {
        change(app, |s| {
            s.phase = if s.ready.is_some() {
                "ready"
            } else {
                "available"
            }
            .into()
        });
        return Ok(());
    }
    change(app, |s| {
        s.phase = "downloading".into();
        s.progress = 0;
        s.downloaded_bytes = 0;
        s.bytes_per_second = 0;
    });
    if !complete && server_has {
        let url = format!(
            "{}/api/v1/desktop/packages/{}",
            settings.server, data.sha256
        );
        complete = acquire(app, &http, &dir, &url, &data).await.is_ok();
    }
    if service.paused() {
        return Err("下载已暂停".into());
    }
    if !complete && github_download_url.is_some() {
        if server_has {
            record.delta = incremental::discover(&http, &data).await;
        }
        if record.delta.is_some() {
            let package = if server_has {
                record.resolve(&incremental::root(app)?, public_key()).await
            } else {
                Ok(selected.clone())
            };
            if let Ok(package) = package {
                change(app, |s| {
                    s.available = Some(package.clone());
                    if let Some(t) = &mut s.transfer {
                        t.route = "delta".into();
                        t.size = package.size;
                    }
                });
                let url = format!(
                    "{REPO}/releases/download/desktop-delta-v{}/{}",
                    data.version, package.file_name
                );
                if acquire(app, &http, &dir, &url, &package).await.is_ok() {
                    complete = true;
                    selected = package;
                }
            }
            if service.paused() {
                return Err("下载已暂停".into());
            }
            if !complete {
                selected = data.clone();
                record.delta = None;
                change(app, |s| {
                    s.available = Some(data.clone());
                    s.source_messages
                        .push("增量更新未完成，已切换至完整安装包".into());
                });
            }
        }
    }
    if !complete {
        change(app, |s| {
            if let Some(t) = &mut s.transfer {
                t.route = "full".into();
                t.size = data.size;
            }
        });
        let url = github_download_url
            .filter(|_| {
                candidates
                    .iter()
                    .any(|(m, _, srv)| !srv && m.sha256 == data.sha256)
            })
            .unwrap_or_else(|| {
                format!(
                    "{REPO}/releases/download/desktop-v{}/{}",
                    data.version, data.file_name
                )
            });
        acquire(app, &http, &dir, &url, &data).await?;
    }
    persist_transfer(app);
    let _ = tokio::fs::remove_file(dir.join("failed-version")).await;
    let data = selected;
    let envelope = record;
    // Only swap the ready target after the replacement is fully verified.
    let encoded = serde_json::to_vec(&envelope).map_err(|e| e.to_string())?;
    tokio::fs::write(dir.join("ready.json.tmp"), encoded)
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::rename(dir.join("ready.json.tmp"), dir.join("ready.json"))
        .await
        .map_err(|e| e.to_string())?;
    *service.ready_envelope.lock().unwrap() = Some(envelope.clone());
    change(app, |s| {
        s.ready = Some(data.clone());
        s.available = None;
        s.phase = "ready".into();
        s.progress = 100;
    });
    Ok(())
}
fn should_download(auto_download: bool, download_requested: bool) -> bool {
    auto_download || download_requested
}
fn persist_transfer(app: &AppHandle) {
    let transfer = app
        .state::<Updates>()
        .snapshot
        .lock()
        .unwrap()
        .transfer
        .clone();
    if let (Ok(dir), Some(t)) = (folder(app), transfer) {
        if let Ok(bytes) = serde_json::to_vec(&t) {
            let _ = std::fs::write(dir.join("transfer.json"), bytes);
        }
    }
}
async fn run_check(app: &AppHandle, download_requested: bool) {
    if let Err(error) = check(app, download_requested).await {
        persist_transfer(app);
        if app.state::<Updates>().paused() {
            change(app, |s| {
                s.phase = "paused".into();
                s.bytes_per_second = 0;
            });
            return;
        }
        change(app, |s| {
            s.error = Some(error);
            s.phase = if s.phase == "downloading" {
                "download-error"
            } else if s.ready.is_some() {
                "ready"
            } else {
                "error"
            }
            .into();
        });
    }
    resources::sync(app, download_requested).await;
    // A previous upload failure is retried even when both metadata sources are offline.
    let envelope = app
        .state::<Updates>()
        .ready_envelope
        .lock()
        .unwrap()
        .clone();
    if let Some(incremental::Ready {
        full: envelope,
        delta: None,
    }) = envelope
    {
        if let (Ok(data), Ok(dir)) = (verify(&envelope, public_key()), folder(app)) {
            tauri::async_runtime::spawn(contribute(
                app.clone(),
                envelope,
                dir.join(format!("{}.exe", data.sha256)),
            ));
        }
    }
}

async fn run_automatic_checks<Fut>(service: &Updates, mut check: impl FnMut() -> Fut)
where
    Fut: Future<Output = ()>,
{
    let mut previous = service.automatic_check_settings();
    let mut deadline = tokio::time::Instant::now();
    loop {
        let settings @ (enabled, interval) = service.automatic_check_settings();
        if settings != previous {
            let now = tokio::time::Instant::now();
            deadline = if enabled && !previous.0 {
                now
            } else {
                now + interval
            };
            previous = settings;
        }
        tokio::select! {
            biased;
            _ = service.schedule_changed.notified() => {}
            _ = tokio::time::sleep_until(deadline), if enabled => {
                if service.automatic_check_settings() == settings {
                    check().await;
                    deadline = tokio::time::Instant::now() + interval;
                }
            }
        }
    }
}

// Only committed transactions are disposable. Never follow a junction or touch a pending backup.
fn reap_committed(dir: &Path) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        let Some(id) = path.file_stem().and_then(|n| n.to_str()) else {
            continue;
        };
        if path.extension().and_then(|n| n.to_str()) != Some("committed")
            || id.len() != 32
            || !id.bytes().all(|b| b.is_ascii_hexdigit())
            || path.with_extension("pending").exists()
        {
            continue;
        }
        let record = std::fs::read_to_string(&path)?;
        let backup = dir.join(id);
        if backup.exists() {
            resources::safe(&backup, dir).map_err(std::io::Error::other)?;
            for line in record.lines().skip(4) {
                let Some((_, name)) = line.split_once(' ') else {
                    continue;
                };
                if name == "@shell" {
                    continue;
                }
                if !Path::new(name)
                    .components()
                    .all(|part| matches!(part, std::path::Component::Normal(_)))
                {
                    continue;
                }
                let file = backup.join(name);
                resources::safe(&file, &backup).map_err(std::io::Error::other)?;
                if file.is_file() {
                    std::fs::remove_file(&file)?;
                }
                for parent in file.ancestors().skip(1).take_while(|p| *p != backup) {
                    let _ = std::fs::remove_dir(parent);
                }
            }
            std::fs::remove_dir(backup)?;
        }
        for suffix in ["ok", "launched", "setup", "shell", "ready", "committed"] {
            let marker = path.with_extension(suffix);
            if marker.is_file() {
                std::fs::remove_file(marker)?;
            }
        }
    }
    Ok(())
}

#[test]
fn cleanup_requires_commit_and_preserves_pending() {
    let tmp = tempfile::tempdir().unwrap();
    let id = "1".repeat(32);
    let backup = tmp.path().join(id);
    std::fs::create_dir(&backup).unwrap();
    let file = backup.join("desktop.exe");
    std::fs::write(&file, "old").unwrap();
    std::fs::write(
        backup.with_extension("committed"),
        "path\nversion\nhash\n0\nhash desktop.exe",
    )
    .unwrap();
    std::fs::write(backup.with_extension("pending"), "unfinished").unwrap();
    reap_committed(tmp.path()).unwrap();
    assert!(file.exists());
    std::fs::remove_file(backup.with_extension("pending")).unwrap();
    reap_committed(tmp.path()).unwrap();
    assert!(!backup.exists());
}

pub fn start(app: AppHandle) {
    resources::initialize(&app);
    tauri::async_runtime::spawn(async move {
        let service = app.state::<Updates>();
        let initialization = service.check.lock().await;
        if let Ok(dir) = folder(&app) {
            let cache = dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Ok(_lease) = std::fs::File::options()
                    .read(true)
                    .write(true)
                    .create(true)
                    .truncate(false)
                    .open(cache.join("install.lock"))
                {
                    let _ = reap_committed(&cache);
                }
            });
            if let Ok(bytes) = tokio::fs::read(dir.join("preferences.json")).await {
                if let Ok(settings) = serde_json::from_slice::<Preferences>(&bytes) {
                    if validate_preferences(&settings).is_ok() {
                        change(&app, |s| s.preferences = settings);
                    }
                }
            }
            if let Ok(bytes) = tokio::fs::read(dir.join("transfer.json")).await {
                if let Ok(info) = serde_json::from_slice::<Transfer>(&bytes) {
                    change(&app, |s| s.transfer = Some(info));
                }
            }
            if dir.join("paused").is_file() {
                service.pause();
                change(&app, |s| s.phase = "paused".into());
            }
            if let Ok(bytes) = tokio::fs::read(dir.join("ready.json")).await {
                if let Ok(envelope) = serde_json::from_slice::<incremental::Ready>(&bytes) {
                    if let Ok(data) = envelope.target(public_key()) {
                        if std::fs::read_to_string(dir.join("failed-version"))
                            .ok()
                            .as_deref()
                            != Some(&data.version)
                            && Version::parse(&data.version).unwrap()
                                > Version::parse(crate::desktop_version()).unwrap()
                            && verify_file(&dir.join(format!("{}.exe", data.sha256)), &data)
                                .await
                                .is_ok()
                        {
                            *app.state::<Updates>().ready_envelope.lock().unwrap() = Some(envelope);
                            change(&app, |s| {
                                s.ready = Some(data);
                                if !service.paused() {
                                    s.phase = "ready".into();
                                }
                            });
                        }
                    }
                }
            }
        }
        drop(initialization);
        // Startup check is independent of UI/preload. Network waits never block the window.
        run_automatic_checks(&service, || run_check(&app, false)).await;
    });
}

fn update_cache_file(name: &str) -> bool {
    matches!(name, "download.part" | "ready.json" | "ready.json.tmp")
        || name
            .strip_suffix(".exe")
            .or_else(|| name.strip_suffix(".part"))
            .is_some_and(|stem| {
                stem.len() == 64 && stem.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
}

fn cache_revision(metadata: &std::fs::Metadata) -> Result<String, String> {
    let modified = metadata
        .modified()
        .map_err(|e| e.to_string())?
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    Ok(format!("{}:{}", metadata.len(), modified.as_nanos()))
}

fn cache_protected(service: &Updates, name: &str) -> bool {
    service.installing()
        || service
            .snapshot
            .lock()
            .unwrap()
            .ready
            .as_ref()
            .is_some_and(|manifest| {
                name == "ready.json" || name == format!("{}.exe", manifest.sha256)
            })
}

#[tauri::command]
pub async fn update_cache_list(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
    let service = app.state::<Updates>();
    let mut items = Vec::new();
    for entry in std::fs::read_dir(folder(&app)?).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let Some(name) = entry.file_name().into_string().ok() else {
            continue;
        };
        if !update_cache_file(&name) || !entry.file_type().map_err(|e| e.to_string())?.is_file() {
            continue;
        }
        let metadata = entry.metadata().map_err(|e| e.to_string())?;
        let protected = cache_protected(&service, &name);
        items.push(serde_json::json!({
            "key": name, "bytes": metadata.len(), "revision": cache_revision(&metadata)?,
            "protected": protected, "protectedReason": "更新正在使用此文件",
        }));
    }
    Ok(items)
}

#[tauri::command]
pub async fn update_cache_remove(
    app: AppHandle,
    key: String,
    revision: String,
) -> Result<bool, String> {
    if !update_cache_file(&key) {
        return Ok(false);
    }
    let service = app.state::<Updates>();
    let Ok(_check) = service.check.try_lock() else {
        return Ok(false);
    };
    let Ok(_upload) = service.upload.try_lock() else {
        return Ok(false);
    };
    if cache_protected(&service, &key) {
        return Ok(false);
    }
    let path = folder(&app)?.join(key);
    let metadata = match std::fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.to_string()),
    };
    if !metadata.is_file() || cache_revision(&metadata)? != revision {
        return Ok(false);
    }
    std::fs::remove_file(path).map_err(|e| e.to_string())?;
    Ok(true)
}
fn valid_server(value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Ok(());
    }
    let url = reqwest::Url::parse(value).map_err(|_| "服务器地址必须是完整 URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("服务器地址无效".into());
    }
    Ok(())
}
#[tauri::command]
pub fn update_started(window: crate::caller_window::CallerWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Ok(());
    }
    let Ok(id) = std::env::var("AAW_UPDATE_TRANSACTION") else {
        return Ok(());
    };
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(());
    }
    let app = window.app_handle();
    let dir = folder(app)?;
    if dir.join(format!("{id}.pending")).is_file() {
        // A mounted UI alone is insufficient if the storage service cannot be reached.
        std::fs::read_dir(crate::storage_location::data_dir(app)?).map_err(|e| e.to_string())?;
        drop(
            app.state::<Updates>()
                .snapshot
                .lock()
                .map_err(|_| "更新服务不可用")?,
        );
        let tmp = dir.join(format!("{id}.tmp"));
        std::fs::write(
            &tmp,
            format!("{}/{}", crate::desktop_version(), std::process::id()),
        )
        .map_err(|e| e.to_string())?;
        std::fs::rename(tmp, dir.join(format!("{id}.ok"))).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn update_status(state: State<'_, Updates>) -> Snapshot {
    state.snapshot.lock().unwrap().clone()
}
#[tauri::command]
pub async fn update_check(app: AppHandle) {
    run_check(&app, false).await;
}
#[tauri::command]
pub fn update_pause(app: AppHandle) -> Result<(), String> {
    let service = app.state::<Updates>();
    if service.snapshot.lock().unwrap().phase == "downloading" {
        std::fs::write(folder(&app)?.join("paused"), b"1").map_err(|e| e.to_string())?;
        service.pause();
    }
    Ok(())
}
#[tauri::command]
pub async fn update_download(app: AppHandle) {
    if let Ok(dir) = folder(&app) {
        let _ = std::fs::remove_file(dir.join("paused"));
    }
    app.state::<Updates>().resume();
    let only_voice = {
        let state = app.state::<Updates>();
        let snapshot = state.snapshot.lock().unwrap();
        snapshot.phase != "paused"
            && snapshot.available.is_none()
            && !snapshot.voice_updates.is_empty()
    };
    if only_voice {
        resources::sync(&app, true).await;
    } else {
        run_check(&app, true).await;
    }
}
fn validate_preferences(preferences: &Preferences) -> Result<(), String> {
    valid_server(&preferences.server)?;
    if !(1..=1440).contains(&preferences.check_interval_minutes) {
        return Err("检查间隔必须为 1–1440 分钟".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn update_preferences(
    app: AppHandle,
    mut preferences: Preferences,
) -> Result<(), String> {
    preferences.server = preferences.server.trim().trim_end_matches('/').into();
    validate_preferences(&preferences)?;
    let service = app.state::<Updates>();
    let _lock = service.preferences_lock.lock().await;
    let dir = folder(&app)?;
    tokio::fs::write(
        dir.join("preferences.json.tmp"),
        serde_json::to_vec(&preferences).unwrap(),
    )
    .await
    .map_err(|e| e.to_string())?;
    tokio::fs::rename(
        dir.join("preferences.json.tmp"),
        dir.join("preferences.json"),
    )
    .await
    .map_err(|e| e.to_string())?;
    change(&app, |s| s.preferences = preferences);
    service.schedule_changed.notify_one();
    Ok(())
}
#[tauri::command]
pub async fn update_prepare(app: AppHandle, version: String) -> Result<(), String> {
    let service = app.state::<Updates>();
    let _lock = service.check.lock().await;
    if installed_location(&app.package_info().name).is_none() {
        return Err("便携版请手动下载并替换".into());
    }
    let env = service
        .ready_envelope
        .lock()
        .unwrap()
        .clone()
        .ok_or("没有可安装的更新")?;
    let data = env.target(public_key())?;
    crate::voice_input::check_update_idle()?;
    if env.delta.is_some()
        && env
            .resolve(&incremental::root(&app)?, public_key())
            .await
            .is_err()
    {
        *service.ready_envelope.lock().unwrap() = None;
        let _ = tokio::fs::remove_file(folder(&app)?.join("ready.json")).await;
        let full = verify(&env.full, public_key())?;
        change(&app, |s| {
            s.ready = None;
            s.available = Some(full);
            s.phase = "available".into();
        });
        return Err("语音资源发生变化，请重新下载更新".into());
    }
    if data.version != version {
        return Err("更新版本已变化，请重新确认".into());
    }
    verify_file(&folder(&app)?.join(format!("{}.exe", data.sha256)), &data).await?;
    incremental::installation_space(&app, &data, 0).await?;
    *service.frozen.lock().unwrap() = true;
    change(&app, |s| s.phase = "installing".into());
    Ok(())
}
#[tauri::command]
pub fn update_cancel(app: AppHandle) {
    *app.state::<Updates>().frozen.lock().unwrap() = false;
    change(&app, |s| s.phase = "ready".into());
}
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    if app
        .state::<crate::browser::host::BrowserHost>()
        .has_active_operations()
    {
        return Err("仍有浏览器操作执行中，请等待完成或取消后再安装更新".into());
    }
    let service = app.state::<Updates>();
    if !*service.frozen.lock().unwrap() {
        return Err("请先确认更新版本".into());
    }
    let env = service
        .ready_envelope
        .lock()
        .unwrap()
        .clone()
        .ok_or("没有可安装的更新")?;
    crate::voice_input::check_update_idle()?;
    let data = env.resolve(&incremental::root(&app)?, public_key()).await?;
    let path = folder(&app)?.join(format!("{}.exe", data.sha256));
    verify_file(&path, &data).await?;
    let location =
        installed_location(&app.package_info().name).ok_or("无法确认安装位置，请手动更新")?;
    #[cfg(windows)]
    {
        // An independent helper waits for this process to fully exit, observes NSIS,
        // and owns restart. Do not exit until it acknowledges the handoff on disk.
        let _ = nsis_destination(&location)?;
        incremental::installation_space(&app, &data, 0).await?;
        let dir = shell_path(&folder(&app)?);
        let helper = dir.join("update-handoff.ps1");
        let ready = dir.join(format!("handoff-{}.ready", std::process::id()));
        let log = dir.join("last-install.log");
        let _ = tokio::fs::remove_file(&ready).await;
        // Windows PowerShell 5.1 needs a UTF-8 BOM for the Chinese failure UI.
        tokio::fs::write(
            &helper,
            format!(
                "\u{feff}{}",
                include_str!("update_handoff.ps1").trim_start_matches('\u{feff}')
            ),
        )
        .await
        .map_err(|e| format!("写入更新助手失败：{e}"))?;
        let powershell = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .ok_or("无法定位 Windows 系统目录")?
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut child = handoff_command(
            &powershell,
            &dir,
            &path,
            &location,
            &ready,
            &log,
            &data.sha256,
            &data.version,
            env.delta.is_some(),
        )?
        .spawn()
        .map_err(|e| format!("启动更新助手失败：{e}"))?;
        let mut acknowledged = false;
        for _ in 0..100 {
            if child.try_wait().map_err(|e| e.to_string())?.is_some() {
                return Err(format!("更新助手提前退出，请查看 {}", log.display()));
            }
            if ready.is_file() {
                acknowledged = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if !acknowledged {
            let _ = child.kill();
            return Err("更新助手未就绪，已保留当前应用，请重试".into());
        }
        crate::diagnostics::log(
            "info",
            "desktop-update",
            "更新助手已接手，退出以安装",
            serde_json::json!({"helperPid": child.id(), "version": data.version, "log": log}),
        );
        app.exit(0);
    }
    #[cfg(not(windows))]
    {
        let _ = location;
        return Err("仅支持 Windows 安装版".into());
    }
    #[allow(unreachable_code)]
    Ok(())
}
#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn handoff_command(
    powershell: &Path,
    dir: &Path,
    installer: &Path,
    location: &Path,
    ready: &Path,
    log: &Path,
    sha256: &str,
    version: &str,
    delta: bool,
) -> Result<std::process::Command, String> {
    use std::os::windows::process::CommandExt;
    let dir = shell_path(dir);
    let helper = dir.join("update-handoff.ps1");
    let installer = shell_path(installer);
    let destination = nsis_destination(location)?;
    let executable = shell_path(&location.join("desktop.exe"));
    let ready = shell_path(ready);
    let log = shell_path(log);
    for (label, candidate) in [
        ("更新目录", &dir),
        ("更新脚本", &helper),
        ("安装包", &installer),
        ("应用路径", &executable),
        ("就绪标记", &ready),
        ("更新日志", &log),
    ] {
        if candidate.to_string_lossy().starts_with(r"\\?\") {
            return Err(format!("{label}包含 Windows 扩展路径前缀，无法启动更新助手"));
        }
    }
    let mut command = std::process::Command::new(powershell);
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&helper)
        .arg("-ParentPid")
        .arg(std::process::id().to_string())
        .arg("-Installer")
        .arg(&installer)
        .arg("-Destination")
        .arg(&destination[3..])
        .arg("-Executable")
        .arg(&executable)
        .arg("-Ready")
        .arg(&ready)
        .arg("-Log")
        .arg(&log)
        .arg("-ExpectedSha256")
        .arg(sha256)
        .arg("-TargetVersion")
        .arg(version)
        .arg("-InstalledShell")
        .args(delta.then_some("-Delta"))
        .current_dir(&dir)
        .creation_flags(0x0800_0000); // CREATE_NO_WINDOW; independent of the parent console.
    Ok(command)
}

#[tauri::command]
pub fn update_open_folder(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(shell_path(&folder(&app)?))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn installed_location(_product_name: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use winreg::{enums::*, RegKey};
        let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
        let parent = exe.parent()?;
        let uninstall_key =
            format!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{_product_name}");
        for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            for flags in [KEY_READ | KEY_WOW64_64KEY, KEY_READ | KEY_WOW64_32KEY] {
                let Ok(key) = RegKey::predef(hive).open_subkey_with_flags(&uninstall_key, flags)
                else {
                    continue;
                };
                let Ok(location) = key.get_value::<String, _>("InstallLocation") else {
                    continue;
                };
                let location = PathBuf::from(location.trim_matches('"'));
                let Ok(canonical) = location.canonicalize() else {
                    continue;
                };
                if canonical == parent && location.is_absolute() {
                    return Some(location);
                }
            }
        }
    }
    None
}

fn nsis_destination(location: &Path) -> Result<String, String> {
    let value = location.to_str().ok_or("安装路径编码无效")?;
    if !location.is_absolute() || value.contains(['"', '\r', '\n']) {
        return Err("安装路径无效".into());
    }
    let value = value.strip_prefix(r"\\?\").unwrap_or(value);
    let value = value
        .strip_prefix("UNC\\")
        .map(|p| format!(r"\\{p}"))
        .unwrap_or_else(|| value.into());
    Ok(format!("/D={value}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    #[test]
    fn update_command_futures_stay_small_for_windows_ipc_stack() {
        fn future_size<A, F, Fut>(_: F) -> usize
        where
            F: FnOnce(A) -> Fut,
        {
            std::mem::size_of::<Fut>()
        }
        let install = future_size(update_install);
        let prepare = future_size(|(app, version)| update_prepare(app, version));
        println!("Update command future bytes: install={install}, prepare={prepare}");
        // Tauri constructs/moves these futures on Windows' 1 MiB UI thread stack.
        // A hashing buffer retained inline across awaits must not inflate the IPC frame.
        assert!(
            install < 16 * 1024,
            "update_install future too large: {install}"
        );
        assert!(
            prepare < 16 * 1024,
            "update_prepare future too large: {prepare}"
        );
    }
    #[test]
    fn github_assets_use_numeric_ids_on_the_official_api() {
        let release = serde_json::json!({"assets":[
            {"name":"desktop-update.json","id":123,"url":"https://untrusted.invalid"},
            {"name":"bad.exe","id":"not-a-number"}
        ]});
        assert_eq!(release_asset_id(&release, "desktop-update.json"), Some(123));
        assert_eq!(release_asset_id(&release, "missing.exe"), None);
        assert_eq!(release_asset_id(&release, "bad.exe"), None);
        assert_eq!(
            asset_url(123),
            "https://api.github.com/repos/pi-ixel/Awesome-Agent-Workflow/releases/assets/123"
        );
    }
    #[tokio::test]
    #[ignore = "Manual end-to-end check against the published signed GitHub release"]
    async fn signed_github_release_smoke() {
        let http = client().unwrap();
        let (envelope, url) = github(&http)
            .await
            .unwrap()
            .expect("published signed release");
        let data = verify(&envelope, public_key()).unwrap();
        let path =
            std::env::temp_dir().join(format!("aaw-release-smoke-{}.exe", std::process::id()));
        let result = download_file(&http, &url, &data, &path, |_| {}).await;
        let _ = tokio::fs::remove_file(path).await;
        result.unwrap();
        println!(
            "Verified official GitHub release {} and installer SHA256",
            data.version
        );
    }
    #[test]
    fn source_errors_distinguish_missing_api_network_and_invalid_signature() {
        assert!(server_metadata_error(MetadataError::Http(404)).contains("接口未部署"));
        assert!(MetadataError::Network.to_string().contains("网络连接失败"));
        assert!(MetadataError::Http(429).to_string().contains("限流"));
        assert!(MetadataError::Http(503).to_string().contains("HTTP 503"));
    }
    #[tokio::test]
    async fn empty_server_cache_and_disabled_acceleration_are_not_errors() {
        let http = client().unwrap();
        let settings = Preferences {
            server: serve(b"null").await,
            ..Preferences::default()
        };
        assert!(cached_server(&http, &settings).await.unwrap().is_none());
        let settings = Preferences {
            server: "http://127.0.0.1:1".into(),
            acceleration: false,
            ..Preferences::default()
        };
        assert!(cached_server(&http, &settings).await.unwrap().is_none());
    }
    #[test]
    fn local_build_includes_the_release_verification_key() {
        assert_eq!(STANDARD.decode(public_key()).unwrap().len(), 32);
    }
    #[test]
    fn preferences_migrate_and_roundtrip_with_validated_interval() {
        let mut settings: Preferences = serde_json::from_str(
            r#"{"server":"http://localhost:8000","acceleration":false,"contribute":false}"#,
        )
        .unwrap();
        assert!(settings.auto_check && settings.auto_download && settings.auto_install);
        assert_eq!(settings.check_interval_minutes, 30);
        assert!(!settings.acceleration);
        settings.auto_check = false;
        settings.auto_download = false;
        settings.auto_install = false;
        settings.check_interval_minutes = 60;
        let restored: Preferences =
            serde_json::from_slice(&serde_json::to_vec(&settings).unwrap()).unwrap();
        assert!(!restored.auto_check && !restored.auto_download && !restored.auto_install);
        assert_eq!(restored.check_interval_minutes, 60);
        assert!(validate_preferences(&restored).is_ok());
        for invalid in [0, 1441, u32::MAX] {
            settings.check_interval_minutes = invalid;
            assert!(validate_preferences(&settings).is_err());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn automatic_checks_follow_only_check_settings() {
        use tokio::time::{advance, sleep_until, timeout, Instant};

        let updates = std::sync::Arc::new(Updates::new("update scheduling test"));
        let edit = |patch: fn(&mut Preferences)| {
            patch(&mut updates.snapshot.lock().unwrap().preferences);
            updates.schedule_changed.notify_one();
        };
        edit(|preferences| {
            preferences.auto_check = false;
            preferences.auto_download = false;
            preferences.check_interval_minutes = 1;
        });
        let (ticks, mut checks) = tokio::sync::mpsc::unbounded_channel();
        let service = updates.clone();
        let task = tokio::spawn(async move {
            run_automatic_checks(&service, || {
                ticks.send(Instant::now()).unwrap();
                std::future::ready(())
            })
            .await;
        });

        advance(Duration::from_secs(60)).await;
        assert!(checks.try_recv().is_err());

        edit(|preferences| preferences.auto_check = true);
        let first = timeout(Duration::from_secs(1), checks.recv())
            .await
            .expect("enabling automatic checks should check immediately")
            .unwrap();

        advance(Duration::from_secs(10)).await;
        edit(|preferences| preferences.auto_download = true);
        sleep_until(first + Duration::from_secs(59)).await;
        assert!(checks.try_recv().is_err());
        timeout(Duration::from_secs(2), checks.recv())
            .await
            .expect("saving auto-download should preserve the next check deadline")
            .unwrap();

        edit(|preferences| preferences.check_interval_minutes = 2);
        let edited_at = Instant::now();
        sleep_until(edited_at + Duration::from_secs(119)).await;
        assert!(checks.try_recv().is_err());
        timeout(Duration::from_secs(2), checks.recv())
            .await
            .expect("the next check should use the updated interval")
            .unwrap();

        edit(|preferences| preferences.auto_check = false);
        advance(Duration::from_secs(180)).await;
        assert!(checks.try_recv().is_err());
        task.abort();
    }

    #[test]
    fn manual_download_overrides_preference_but_check_does_not() {
        assert!(!should_download(false, false));
        assert!(should_download(false, true));
        assert!(should_download(true, false));
    }
    #[cfg(windows)]
    #[test]
    fn nsis_keeps_spaces_without_quotes_or_extended_prefix() {
        assert_eq!(
            nsis_destination(Path::new(r"\\?\C:\Program Files\AAW Desktop")).unwrap(),
            r"/D=C:\Program Files\AAW Desktop"
        );
        assert!(nsis_destination(Path::new("relative")).is_err());
        assert!(nsis_destination(Path::new("C:\\bad\"path")).is_err());
    }
    #[cfg(windows)]
    #[test]
    fn handoff_command_strips_verbatim_paths_and_runs_in_windows_powershell() {
        let verbatim_dir = Path::new(r"\\?\D:\Custom Data\com.aaw.desktop\updates");
        let command = handoff_command(
            Path::new(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"),
            verbatim_dir,
            &verbatim_dir.join("abc.exe"),
            Path::new(r"\\?\C:\Program Files\AAW Desktop"),
            &verbatim_dir.join("handoff-1.ready"),
            &verbatim_dir.join("last-install.log"),
            &"a".repeat(64),
            "0.1.140",
            false,
        )
        .unwrap();
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(
            args.iter().all(|arg| !arg.starts_with(r"\\?\")),
            "PowerShell args leaked verbatim prefix: {args:?}"
        );
        assert_eq!(
            command.get_current_dir(),
            Some(Path::new(r"D:\Custom Data\com.aaw.desktop\updates"))
        );

        let device_dir = Path::new(r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\updates");
        assert!(handoff_command(
            Path::new(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"),
            device_dir,
            &device_dir.join("abc.exe"),
            Path::new(r"C:\Program Files\AAW Desktop"),
            &device_dir.join("handoff-1.ready"),
            &device_dir.join("last-install.log"),
            &"a".repeat(64),
            "0.1.140",
            false,
        )
        .is_err());

        // 端到端验证：输入经 canonicalize() 得到的真实 \\?\ 路径，Windows PowerShell 5.1 -File 必须能正常启动并落盘。
        let tmp = tempfile::tempdir().unwrap();
        let canonical_dir = tmp.path().canonicalize().unwrap();
        assert!(
            canonical_dir.to_string_lossy().starts_with(r"\\?\"),
            "expected canonicalize() to return verbatim path on Windows: {}",
            canonical_dir.display()
        );
        let ready = canonical_dir.join("handoff.ready");
        let log = canonical_dir.join("last-install.log");
        std::fs::write(
            canonical_dir.join("update-handoff.ps1"),
            "param([int]$ParentPid,[string]$Installer,[string]$Destination,[string]$Executable,[string]$Ready,[string]$Log,[string]$ExpectedSha256,[string]$TargetVersion,[switch]$InstalledShell,[switch]$Delta)\r\n[IO.File]::WriteAllText($Ready, 'ok')\r\n",
        )
        .unwrap();
        let powershell = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let output = handoff_command(
            &powershell,
            &canonical_dir,
            &canonical_dir.join("setup.exe"),
            &canonical_dir,
            &ready,
            &log,
            &"a".repeat(64),
            "0.1.140",
            false,
        )
        .unwrap()
        .output()
        .unwrap();
        assert!(
            output.status.success(),
            "PowerShell 5.1 failed: stdout={} stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr),
        );
        assert_eq!(std::fs::read_to_string(&ready).unwrap(), "ok");
    }
    #[test]
    fn offline_voice_pack_checks_content_before_activation() {
        let key = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        let public = STANDARD.encode(key.public_key().as_ref());
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("test.aawresource");
        let body = br#"[{"from":"test","to":"Rust"}]"#;
        let bytes=serde_json::to_vec(&serde_json::json!({"schema":1,"kind":"dictionary","version":"1.1.0","engine":"sensevoice-1","files":[{"name":"dictionary.json","size":body.len(),"sha256":format!("{:x}",Sha256::digest(body))}]})).unwrap();
        let env = Envelope {
            payload: STANDARD.encode(&bytes),
            signature: STANDARD.encode(key.sign(&bytes).as_ref()),
        };
        let header = serde_json::to_vec(&[env]).unwrap();
        let mut pack = [
            b"AAWR1".as_slice(),
            &(header.len() as u32).to_le_bytes(),
            &header,
            body,
        ]
        .concat();
        std::fs::write(&file, &pack).unwrap();
        let store = dir.path().join("store");
        resources::import(&file, &store, &public, false).unwrap();
        assert!(!store.join("pending.json").exists());
        *pack.last_mut().unwrap() ^= 1;
        std::fs::write(&file, &pack).unwrap();
        assert!(resources::import(&file, &store, &public, true).is_err());
        assert!(!store.join("pending.json").exists());
        *pack.last_mut().unwrap() ^= 1;
        std::fs::write(&file, &pack).unwrap();
        resources::import(&file, &store, &public, true).unwrap();
        assert!(store.join("pending.json").is_file());
        assert!(!store.join("current.json").exists());
        let output = dir.path().join("copy.aawresource");
        assert!(resources::export(&output, &store, &public, "dictionary").is_err());
        std::fs::rename(store.join("pending.json"), store.join("current.json")).unwrap();
        // 旧客户端留下的已签名模型不能阻断独立词典的导出与修复。
        let old = serde_json::to_vec(&serde_json::json!({
            "schema":1,"kind":"model","engine":"sensevoice-1","version":"1.2.0",
            "files":(["senseready/model.int8.onnx","senseready/tokens.txt"].map(|name|
                serde_json::json!({"name":name,"size":1,"sha256":"a".repeat(64)})))
        }))
        .unwrap();
        let mut previous: Vec<Envelope> = serde_json::from_slice(&header).unwrap();
        previous.push(Envelope {
            payload: STANDARD.encode(&old),
            signature: STANDARD.encode(key.sign(&old).as_ref()),
        });
        std::fs::write(
            store.join("current.json"),
            serde_json::to_vec(&previous).unwrap(),
        )
        .unwrap();
        resources::export(&output, &store, &public, "dictionary").unwrap();
        assert_eq!(std::fs::read(output).unwrap(), pack);
        resources::import(&file, &store, &public, true).unwrap();
        assert!(!store.join("pending.json").exists(), "重复导入不应重新激活");
        let path = store
            .join("dictionaries")
            .join(format!("{:x}", Sha256::digest(body)))
            .join("dictionary.json");
        std::fs::write(path, b"broken").unwrap();
        assert_eq!(resources::repair_plan(&store, &public).unwrap().len(), 1);
        resources::import(&file, &store, &public, true).unwrap();
        let repaired = dir.path().join("repaired.aawresource");
        resources::export(&repaired, &store, &public, "dictionary").unwrap();
        assert_eq!(std::fs::read(repaired).unwrap(), pack);
        assert!(resources::repair_plan(&store, &public).unwrap().is_empty());
    }
    #[test]
    fn plans_exclude_other_writers_and_refuse_insufficient_disk() {
        let dir = tempfile::tempdir().unwrap();
        let owner = incremental::reserve(dir.path(), 1).unwrap();
        assert!(incremental::reserve(dir.path(), 1).is_err());
        drop(owner);
        assert!(incremental::reserve(dir.path(), 1).is_ok());
        #[cfg(windows)]
        assert!(incremental::reserve(dir.path(), u64::MAX).is_err());
    }
    #[test]
    fn resource_channel_uses_only_bound_pairs() {
        let releases = serde_json::json!([
            {"draft":false,"tag_name":"desktop-v9.0.0","assets":[{"name":"dictionary.json.sig","id":7},{"name":"dictionary.aawresource","id":8}]},
            {"draft":false,"tag_name":"desktop-resources-dictionary-v1.1.0","assets":[{"name":"dictionary.json.sig","id":1},{"name":"dictionary.aawresource","id":2}]},
            {"draft":false,"tag_name":"desktop-resources-dictionary-v1.2.0","assets":[{"name":"dictionary.aawresource","id":3}]}
        ]);
        assert_eq!(
            resources::latest(releases.as_array().unwrap(), "dictionary"),
            Some((Version::new(1, 1, 0), 1, 2))
        );
        assert_eq!(
            resources::latest(releases.as_array().unwrap(), "model"),
            None
        );
    }
    #[test]
    fn migration_reuses_files_without_mutating_old_snapshot() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("voice-input");
        let store = tmp.path().join("resources");
        std::fs::create_dir_all(app.join("tinyasr")).unwrap();
        let files = ["tinyasr/zh.tzf", "tinyasr/silero_vad.onnx"];
        let mut digests = std::collections::BTreeMap::new();
        for file in files {
            std::fs::write(app.join(file), file).unwrap();
            digests.insert(file, format!("{:x}", Sha256::digest(file.as_bytes())));
        }
        let paths = resources::migrate(&app, &store, &digests).unwrap();
        assert_eq!(paths.len(), 2);
        for (src, dest) in files.iter().zip(&paths) {
            assert_eq!(std::fs::read_to_string(dest).unwrap(), *src);
            #[cfg(windows)]
            assert!(std::process::Command::new("fsutil")
                .args(["hardlink", "list"])
                .arg(app.join(src))
                .output()
                .is_ok_and(|o| o.status.success()
                    && String::from_utf8_lossy(&o.stdout).lines().count() >= 2));
        }
        std::fs::remove_file(app.join(files[0])).unwrap();
        std::fs::write(app.join(files[0]), b"bad").unwrap();
        assert!(resources::migrate(&app, &store, &digests).is_err());
        assert_eq!(std::fs::read_to_string(&paths[0]).unwrap(), files[0]);
    }
    fn signed() -> (Envelope, String) {
        let key = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        let payload = serde_json::json!({"schema":1,"version":"0.2.0","platform":"windows-x86_64",
            "kind":"nsis","file_name":"AAW-Desktop-0.2.0-windows-x64-setup.exe","size":3,
            "sha256":format!("{:x}",Sha256::digest(b"abc")),"notes":"hello"});
        let bytes = serde_json::to_vec(&payload).unwrap();
        (
            Envelope {
                payload: STANDARD.encode(&bytes),
                signature: STANDARD.encode(key.sign(&bytes).as_ref()),
            },
            STANDARD.encode(key.public_key().as_ref()),
        )
    }
    #[test]
    fn delta_requires_exact_signed_target_and_resource_set() {
        let (full, public) = signed();
        let target = verify(&full, &public).unwrap();
        let key = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        let resources: Vec<_> = ["zh.tzf", "silero_vad.onnx"]
            .into_iter()
            .map(|name| serde_json::json!({"file_name":name,"size":3,"sha256":target.sha256}))
            .collect();
        let mut payload = serde_json::json!({"schema":2,"platform":"windows-x86_64","kind":"nsis-delta","version":"0.2.0","file_name":"AAW-Desktop-0.2.0-windows-x64-delta.exe","size":2,"sha256":"a".repeat(64),"full_sha256":target.sha256,"resources":resources});
        let sign_delta = |p: &serde_json::Value| {
            let bytes = serde_json::to_vec(p).unwrap();
            Envelope {
                payload: STANDARD.encode(&bytes),
                signature: STANDARD.encode(key.sign(&bytes).as_ref()),
            }
        };
        let delta = sign_delta(&payload);
        assert!(verify(&delta, &public).is_err());
        assert_eq!(
            incremental::plan(&target, &delta, &public)
                .unwrap()
                .package
                .size,
            2
        );
        payload["full_sha256"] = "b".repeat(64).into();
        assert!(incremental::plan(&target, &sign_delta(&payload), &public).is_err());
        payload["full_sha256"] = target.sha256.clone().into();
        payload["resources"][0]["file_name"] = "../other.dll".into();
        assert!(incremental::plan(&target, &sign_delta(&payload), &public).is_err());
    }
    #[tokio::test]
    async fn ready_update_reopens_delta_only_with_both_valid_local_files() {
        let (full, public) = signed();
        let target = verify(&full, &public).unwrap();
        let root = std::env::temp_dir().join(format!("aaw-010-{}", std::process::id()));
        std::fs::create_dir_all(root.join("tinyasr")).unwrap();
        let mut resources = vec![];
        for file in ["tinyasr/zh.tzf", "tinyasr/silero_vad.onnx"] {
            std::fs::write(root.join(file), b"abc").unwrap();
            resources.push(serde_json::json!({"file_name":file.split('/').next_back().unwrap(),"size":3,"sha256":target.sha256}));
        }
        let bytes=serde_json::to_vec(&serde_json::json!({"schema":2,"platform":"windows-x86_64","kind":"nsis-delta","version":"0.2.0","file_name":"AAW-Desktop-0.2.0-windows-x64-delta.exe","size":2,"sha256":"a".repeat(64),"full_sha256":target.sha256,"resources":resources})).unwrap();
        let delta = Envelope {
            payload: STANDARD.encode(&bytes),
            signature: STANDARD.encode(
                Ed25519KeyPair::from_seed_unchecked(&[7; 32])
                    .unwrap()
                    .sign(&bytes)
                    .as_ref(),
            ),
        };
        let record = incremental::Ready {
            full,
            delta: Some(delta),
        };
        assert_eq!(record.resolve(&root, &public).await.unwrap().size, 2);
        std::fs::write(root.join("tinyasr/silero_vad.onnx"), b"bad").unwrap();
        assert!(record.resolve(&root, &public).await.is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn signed_manifest_is_bound_to_version_and_platform() {
        let (mut envelope, key) = signed();
        assert_eq!(verify(&envelope, &key).unwrap().version, "0.2.0");
        assert!(verify(&envelope, &key).unwrap().published_at.is_none());
        assert!(verify(&envelope, "").is_err());
        envelope.payload = STANDARD.encode(b"{}");
        assert!(verify(&envelope, &key).is_err());
    }
    #[test]
    fn publication_date_roundtrips_and_is_signed() {
        let (mut envelope, public) = signed();
        let mut payload: serde_json::Value =
            serde_json::from_slice(&STANDARD.decode(&envelope.payload).unwrap()).unwrap();
        payload["published_at"] = "2026-11-03".into();
        let bytes = serde_json::to_vec(&payload).unwrap();
        envelope.payload = STANDARD.encode(&bytes);
        assert!(verify(&envelope, &public).is_err());
        let key = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        envelope.signature = STANDARD.encode(key.sign(&bytes).as_ref());
        let manifest = verify(&envelope, &public).unwrap();
        assert_eq!(manifest.published_at.as_deref(), Some("2026-11-03"));
        assert_eq!(
            serde_json::to_value(manifest).unwrap()["published_at"],
            "2026-11-03"
        );
    }
    #[test]
    fn server_settings_reject_credentials_and_non_http_schemes() {
        for value in [
            "file:///tmp",
            "https://user:pass@example.com",
            "https://example.com?q=secret",
            "invalid",
        ] {
            assert!(valid_server(value).is_err());
        }
        assert!(valid_server("http://127.0.0.1:8000").is_ok());
        assert!(valid_server("https://example.com/telemetry").is_ok());
    }
    #[tokio::test]
    async fn cached_package_is_reverified_not_trusted_by_filename() {
        let (env, key) = signed();
        let manifest = verify(&env, &key).unwrap();
        let path = std::env::temp_dir().join(format!("aaw-update-test-{}", std::process::id()));
        tokio::fs::write(&path, b"abc").await.unwrap();
        assert!(verify_file(&path, &manifest).await.is_ok());
        tokio::fs::write(&path, b"bad").await.unwrap();
        assert!(verify_file(&path, &manifest).await.is_err());
        tokio::fs::remove_file(path).await.unwrap();
    }
    async fn serve(body: &'static [u8]) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = [0; 4096];
            let _ = stream.read(&mut buffer).await;
            stream
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            stream.write_all(body).await.unwrap();
        });
        url
    }
    #[tokio::test]
    async fn paused_transfer_does_not_fall_back_or_restart_on_timer() {
        let service = Updates::new("test");
        service.pause();
        assert!(service.paused());
        let result = service
            .interruptible(std::future::pending::<Result<(), String>>())
            .await;
        assert_eq!(result.unwrap_err(), "下载已暂停");
        service.resume();
        assert!(!service.paused());
    }
    #[tokio::test]
    async fn invalid_range_invalidates_the_partial_for_a_clean_retry() {
        let (env, key) = signed();
        let data = verify(&env, &key).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0; 4096];
            stream.read(&mut buf).await.unwrap();
            stream.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-1/3\r\nContent-Length: 2\r\nConnection: close\r\n\r\nab").await.unwrap();
        });
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.part");
        tokio::fs::write(&path, b"a").await.unwrap();
        assert!(
            download_file(&client().unwrap(), &url, &data, &path, |_| {})
                .await
                .is_err()
        );
        assert!(!path.exists());
    }
    #[tokio::test]
    async fn short_download_accounts_for_the_received_tail() {
        let (env, key) = signed();
        let data = verify(&env, &key).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let last = std::cell::Cell::new(0);
        assert!(download_file(
            &client().unwrap(),
            &serve(b"ab").await,
            &data,
            &dir.path().join("partial"),
            |(_, bytes, _)| last.set(bytes)
        )
        .await
        .is_err());
        assert_eq!(last.get(), 2);
    }
    #[tokio::test]
    async fn resumes_verified_download_from_partial_file() {
        let (env, key) = signed();
        let data = verify(&env, &key).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0; 4096];
            let n = stream.read(&mut buf).await.unwrap();
            stream.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 1-2/3\r\nContent-Length: 2\r\nConnection: close\r\n\r\nbc").await.unwrap();
            String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase()
        });
        let path = std::env::temp_dir().join(format!("resume-{}.part", std::process::id()));
        tokio::fs::write(&path, b"a").await.unwrap();
        let result = download_file(&client().unwrap(), &url, &data, &path, |_| {}).await;
        assert!(server.await.unwrap().contains("range: bytes=1-"));
        result.unwrap();
        assert_eq!(tokio::fs::read(&path).await.unwrap(), b"abc");
        tokio::fs::remove_file(path).await.unwrap();
    }
    #[tokio::test]
    async fn downloads_enforce_signed_size_hash_and_metadata_limits() {
        let (env, key) = signed();
        let data = verify(&env, &key).unwrap();
        let http = client().unwrap();
        let path = std::env::temp_dir().join(format!("aaw-download-test-{}", std::process::id()));
        let samples = Mutex::new(Vec::new());
        let report = |sample| samples.lock().unwrap().push(sample);
        assert!(
            download_file(&http, &serve(b"bad").await, &data, &path, report)
                .await
                .is_err()
        );
        assert!(
            download_file(&http, &serve(b"abc").await, &data, &path, report)
                .await
                .is_ok()
        );
        let samples = samples.into_inner().unwrap();
        assert_eq!(samples.iter().filter(|&&s| s == (0, 0, 0)).count(), 2);
        let &(percent, bytes, rate) = samples.last().unwrap();
        assert_eq!((percent, bytes), (100, 3));
        assert!(rate > 0);
        assert!(
            download_file(&http, &serve(b"tampered").await, &data, &path, |_| {})
                .await
                .is_err()
        );
        assert!(
            download_file(&http, &serve(b"bad").await, &data, &path, |_| {})
                .await
                .is_err()
        );
        assert!(metadata(&http, &serve(b"oversized").await, 2)
            .await
            .is_err());
        tokio::fs::remove_file(path).await.unwrap();
    }
}
