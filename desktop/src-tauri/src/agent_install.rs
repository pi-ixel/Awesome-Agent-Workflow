//! 替用户安装命令行 Agent：从厂商官方地址下载，核对官方校验值，解包后能运行才登记。
//!
//! 每个 Agent 一个目录 `<数据目录>/agent-cli/<agent>/<版本>/`。新版本先放进
//! `.staging-*`，全部通过后整目录改名为版本号，因此有版本目录就是装好的。
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256, Sha512};
use std::{
    collections::HashMap,
    io,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

const CODEX_RELEASES: &str = "https://github.com/openai/codex/releases";
const ANTIGRAVITY_MANIFESTS: &str =
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const ANTIGRAVITY_FILES: &str =
    "https://storage.googleapis.com/antigravity-public/antigravity-cli/";
const MAX_METADATA: usize = 256 * 1024;
const MAX_DOWNLOAD: u64 = 1024 * 1024 * 1024;
const CANCELLED: &str = "cancelled";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Agent {
    Codex,
    Antigravity,
}

impl Agent {
    fn parse(id: &str) -> Result<Self, String> {
        match id {
            "codex" => Ok(Self::Codex),
            "antigravity" => Ok(Self::Antigravity),
            _ => Err("这个 Agent 不支持代为安装".into()),
        }
    }
    fn id(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
        }
    }
    /// 版本目录里的可执行文件。
    fn program(self) -> &'static str {
        match self {
            Self::Codex => "bin/codex.exe",
            Self::Antigravity => "agy.exe",
        }
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
enum Checksum {
    Sha256(String),
    Sha512(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Release {
    version: String,
    url: String,
    checksum: Checksum,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Installed {
    path: String,
    version: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    agent: &'a str,
    /// downloading / unpacking / verifying
    phase: &'a str,
    downloaded: u64,
    total: Option<u64>,
}

/// 进行中的安装，每个 Agent 同时只有一个。
#[derive(Default)]
pub struct AgentInstalls(Mutex<HashMap<&'static str, CancellationToken>>);

struct Running<'a> {
    owner: &'a AgentInstalls,
    agent: Agent,
    cancelled: CancellationToken,
}

impl AgentInstalls {
    fn begin(&self, agent: Agent) -> Result<Running<'_>, String> {
        let mut running = self.0.lock().unwrap();
        if running.contains_key(agent.id()) {
            return Err("正在安装，请等待完成".into());
        }
        let cancelled = CancellationToken::new();
        running.insert(agent.id(), cancelled.clone());
        Ok(Running {
            owner: self,
            agent,
            cancelled,
        })
    }
    fn cancel(&self, agent: Agent) {
        if let Some(token) = self.0.lock().unwrap().get(agent.id()) {
            token.cancel();
        }
    }
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.owner.0.lock().unwrap().remove(self.agent.id());
    }
}

/// 暂存目录随作用域清掉；成功时它已改名，删除落空。
struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn root(app: &AppHandle, agent: Agent) -> Result<PathBuf, String> {
    Ok(crate::storage_location::data_dir(app)?
        .join("agent-cli")
        .join(agent.id()))
}

/// 版本号会用作目录名，只接受纯数字三段。
fn parse_version(value: &str) -> Option<semver::Version> {
    semver::Version::parse(value)
        .ok()
        .filter(|version| version.pre.is_empty() && version.build.is_empty())
}

/// 装好的版本，新的在前。
fn versions(root: &Path, agent: Agent) -> Vec<(semver::Version, PathBuf)> {
    let mut found: Vec<_> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let version = parse_version(entry.file_name().to_str()?)?;
            entry
                .path()
                .join(agent.program())
                .is_file()
                .then(|| (version, entry.path()))
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found
}

fn installed(root: &Path, agent: Agent) -> Option<Installed> {
    let (version, directory) = versions(root, agent).into_iter().next()?;
    Some(Installed {
        path: agent
            .program()
            .split('/')
            .fold(directory, |path, part| path.join(part))
            .to_string_lossy()
            .into_owned(),
        version: version.to_string(),
    })
}

fn client() -> Result<reqwest::Client, String> {
    // 安装包有几百 MB，不设总时限；连续 60 秒收不到数据才算断开。
    reqwest::Client::builder()
        .user_agent(format!("AAW-Desktop/{}", crate::desktop_version()))
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| e.to_string())
}

fn network_error(error: &reqwest::Error) -> String {
    let host = error
        .url()
        .and_then(|url| url.host_str())
        .unwrap_or("下载地址");
    match error.status() {
        Some(status) => format!("{host} 响应异常（HTTP {}）", status.as_u16()),
        None => format!("连不上 {host}，请检查网络或代理后重试"),
    }
}

async fn text(http: &reqwest::Client, url: &str) -> Result<String, String> {
    let mut response = http
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| network_error(&e))?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| network_error(&e))? {
        if bytes.len() + chunk.len() > MAX_METADATA {
            return Err("官方版本信息过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "官方版本信息无法识别".into())
}

fn is_hex(value: &str, length: usize) -> bool {
    value.len() == length && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 从发布页最终地址取版本：`…/releases/tag/rust-v0.179.0`。
fn codex_version(url: &str) -> Option<String> {
    let version = url
        .strip_prefix(CODEX_RELEASES)?
        .strip_prefix("/tag/rust-v")?;
    parse_version(version).map(|version| version.to_string())
}

fn codex_release(version: &str, checksums: &str, arch: &str) -> Option<Release> {
    let file = format!("codex-package-{arch}-pc-windows-msvc.tar.gz");
    let sha256 = checksums.lines().find_map(|line| {
        let (hash, name) = line.trim().split_once(char::is_whitespace)?;
        (name.trim().trim_start_matches('*') == file && is_hex(hash, 64))
            .then(|| hash.to_ascii_lowercase())
    })?;
    Some(Release {
        version: version.into(),
        url: format!("{CODEX_RELEASES}/download/rust-v{version}/{file}"),
        checksum: Checksum::Sha256(sha256),
    })
}

#[derive(Deserialize)]
struct AntigravityManifest {
    version: String,
    url: String,
    sha512: String,
}

fn antigravity_release(manifest: &str) -> Option<Release> {
    let manifest: AntigravityManifest = serde_json::from_str(manifest).ok()?;
    let version = parse_version(&manifest.version)?.to_string();
    // 清单里的地址必须落在 Google 的发布目录、对应这个版本，并且是单个 exe。
    let file = manifest
        .url
        .strip_prefix(ANTIGRAVITY_FILES)?
        .strip_prefix(&format!("{version}-"))?;
    if !file.ends_with(".exe") || file.contains("..") || !is_hex(&manifest.sha512, 128) {
        return None;
    }
    Some(Release {
        version,
        checksum: Checksum::Sha512(manifest.sha512.to_ascii_lowercase()),
        url: manifest.url,
    })
}

async fn latest(http: &reqwest::Client, agent: Agent) -> Result<Release, String> {
    if !cfg!(windows) {
        return Err("目前只支持在 Windows 上代为安装".into());
    }
    let unknown = || "没有识别出官方最新版本，请稍后重试".to_string();
    match agent {
        Agent::Codex => {
            let page = http
                .get(format!("{CODEX_RELEASES}/latest"))
                .send()
                .await
                .and_then(reqwest::Response::error_for_status)
                .map_err(|e| network_error(&e))?;
            let version = codex_version(page.url().as_str()).ok_or_else(unknown)?;
            let checksums = text(
                http,
                &format!("{CODEX_RELEASES}/download/rust-v{version}/codex-package_SHA256SUMS"),
            )
            .await?;
            codex_release(&version, &checksums, std::env::consts::ARCH).ok_or_else(unknown)
        }
        Agent::Antigravity => {
            let arch = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "amd64"
            };
            let manifest = text(
                http,
                &format!("{ANTIGRAVITY_MANIFESTS}/windows_{arch}.json"),
            )
            .await?;
            antigravity_release(&manifest).ok_or_else(unknown)
        }
    }
}

enum Hasher {
    Sha256(Sha256),
    Sha512(Sha512),
}
impl Hasher {
    fn new(checksum: &Checksum) -> Self {
        match checksum {
            Checksum::Sha256(_) => Self::Sha256(Sha256::new()),
            Checksum::Sha512(_) => Self::Sha512(Sha512::new()),
        }
    }
    fn update(&mut self, bytes: &[u8]) {
        match self {
            Self::Sha256(hash) => hash.update(bytes),
            Self::Sha512(hash) => hash.update(bytes),
        }
    }
    fn finish(self) -> Checksum {
        match self {
            Self::Sha256(hash) => Checksum::Sha256(format!("{:x}", hash.finalize())),
            Self::Sha512(hash) => Checksum::Sha512(format!("{:x}", hash.finalize())),
        }
    }
}

async fn download(
    http: &reqwest::Client,
    release: &Release,
    target: &Path,
    report: impl Fn(u64, Option<u64>),
) -> Result<(), String> {
    let mut response = http
        .get(&release.url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| network_error(&e))?;
    let total = response.content_length();
    let mut file = tokio::fs::File::create(target)
        .await
        .map_err(|e| e.to_string())?;
    let mut hasher = Hasher::new(&release.checksum);
    let mut count = 0;
    let mut sample = Instant::now();
    report(0, total);
    while let Some(chunk) = response.chunk().await.map_err(|e| network_error(&e))? {
        count += chunk.len() as u64;
        if count > MAX_DOWNLOAD {
            return Err("安装包大小异常，已停止下载".into());
        }
        hasher.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("写入安装包失败：{e}"))?;
        if sample.elapsed() >= Duration::from_millis(200) {
            report(count, total);
            sample = Instant::now();
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    report(count, total);
    if hasher.finish() != release.checksum {
        return Err("安装包与官方校验值不一致，已丢弃".into());
    }
    Ok(())
}

/// 解开 tar.gz。`unpack` 自带越界保护，链接一律不要。
fn unpack(archive: &Path, target: &Path) -> io::Result<()> {
    let file = io::BufReader::new(std::fs::File::open(archive)?);
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(file));
    for entry in archive.entries()? {
        let mut entry = entry?;
        let kind = entry.header().entry_type();
        if kind.is_file() || kind.is_dir() {
            entry.unpack_in(target)?;
        }
    }
    Ok(())
}

async fn runs(program: &Path) -> Result<(), String> {
    let result = crate::commands::run_command(
        program.to_string_lossy().into_owned(),
        vec!["--version".into()],
        None,
        Some(60_000),
    )
    .await?;
    if result.ok {
        Ok(())
    } else {
        Err(format!("装好的程序无法运行：{}", result.stderr.trim()))
    }
}

async fn install(app: &AppHandle, agent: Agent) -> Result<Installed, String> {
    let report = |phase: &str, downloaded: u64, total: Option<u64>| {
        let _ = app.emit(
            "agent-install",
            Progress {
                agent: agent.id(),
                phase,
                downloaded,
                total,
            },
        );
    };
    report("downloading", 0, None);
    let root = root(app, agent)?;
    let http = client()?;
    let release = latest(&http, agent).await?;
    if let Some(current) = installed(&root, agent).filter(|item| item.version == release.version) {
        return Ok(current);
    }
    // 上次中断时没清干净的暂存目录（同一 Agent 只有一个安装在进行）。
    for entry in std::fs::read_dir(&root).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(".staging-") {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
    let staging = Staging(root.join(format!(".staging-{}", uuid::Uuid::new_v4())));
    let content = staging.0.join("content");
    std::fs::create_dir_all(&content).map_err(|e| format!("无法创建安装目录：{e}"))?;
    let program = content.join(agent.program());
    let progress = |count, total| report("downloading", count, total);
    match agent {
        Agent::Antigravity => download(&http, &release, &program, progress).await?,
        Agent::Codex => {
            let archive = staging.0.join("package.tar.gz");
            download(&http, &release, &archive, progress).await?;
            report("unpacking", 0, None);
            let target = content.clone();
            tokio::task::spawn_blocking(move || unpack(&archive, &target))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| format!("解包失败：{e}"))?;
        }
    }
    report("verifying", 0, None);
    runs(&program).await?;
    let target = root.join(&release.version);
    // 同版本目录存在但不完整（上面没认出来）时，换成这次装好的。
    if target.exists() {
        std::fs::remove_dir_all(&target).map_err(|e| format!("无法替换旧文件：{e}"))?;
    }
    std::fs::rename(&content, &target).map_err(|e| format!("无法完成安装：{e}"))?;
    // 旧版本可能还开着会话，删不掉就留到下次安装再清。
    for (version, directory) in versions(&root, agent) {
        if version.to_string() != release.version {
            let _ = discard(&directory, agent);
        }
    }
    installed(&root, agent).ok_or_else(|| "安装后没有找到程序".into())
}

/// 先删可执行文件：Windows 不允许删正在运行的程序，这一步失败时目录仍然完整可用。
fn discard(directory: &Path, agent: Agent) -> io::Result<()> {
    std::fs::remove_file(directory.join(agent.program()))?;
    std::fs::remove_dir_all(directory)
}

#[tauri::command]
pub fn agent_install_read(app: AppHandle, agent: String) -> Result<Option<Installed>, String> {
    let agent = Agent::parse(&agent)?;
    Ok(installed(&root(&app, agent)?, agent))
}

#[tauri::command]
pub async fn agent_install_start(
    app: AppHandle,
    state: State<'_, AgentInstalls>,
    agent: String,
) -> Result<Installed, String> {
    let agent = Agent::parse(&agent)?;
    let running = state.begin(agent)?;
    // 取消时直接丢掉整个安装过程，连接卡住也能立刻停；暂存目录随之清掉。
    let result = tokio::select! {
        result = install(&app, agent) => result,
        () = running.cancelled.cancelled() => Err(CANCELLED.into()),
    };
    crate::diagnostics::log(
        match &result {
            Err(error) if error != CANCELLED => "error",
            _ => "info",
        },
        "agent-install",
        "安装命令行 Agent",
        serde_json::json!({
            "agent": agent.id(),
            "version": result.as_ref().ok().map(|item| &item.version),
            "error": result.as_ref().err(),
        }),
    );
    result
}

#[tauri::command]
pub fn agent_install_cancel(state: State<'_, AgentInstalls>, agent: String) -> Result<(), String> {
    state.cancel(Agent::parse(&agent)?);
    Ok(())
}

#[tauri::command]
pub async fn agent_install_remove(
    app: AppHandle,
    state: State<'_, AgentInstalls>,
    agent: String,
) -> Result<(), String> {
    let agent = Agent::parse(&agent)?;
    let _running = state.begin(agent)?;
    for (_, directory) in versions(&root(&app, agent)?, agent) {
        discard(&directory, agent)
            .map_err(|e| format!("删除失败，程序可能正在使用，请先切换到别的 Agent：{e}"))?;
    }
    Ok(())
}

/// 打开一个终端窗口运行厂商自己的登录流程，窗口关闭后返回。凭据只由厂商程序保存。
#[tauri::command]
pub async fn agent_login(program: String, args: Vec<String>) -> Result<(), String> {
    let mut command = tokio::process::Command::new(&program);
    command.args(args);
    if let Some(home) = dirs::home_dir() {
        command.current_dir(home);
    }
    #[cfg(windows)]
    {
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        command.creation_flags(CREATE_NEW_CONSOLE);
    }
    command
        .spawn()
        .map_err(|e| format!("无法打开登录窗口：{e}"))?
        .wait()
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: &str = "8de841b1c6a3615a95f573ea20825d8b1f7f3c545a8dc6ebc5c1e0fcb0c1cf16";

    #[test]
    fn codex_release_comes_from_the_tag_and_official_checksums() {
        let version =
            codex_version("https://github.com/openai/codex/releases/tag/rust-v0.179.0").unwrap();
        let sums = format!(
            "{}  codex-package-aarch64-pc-windows-msvc.tar.gz\n{HASH}  codex-package-x86_64-pc-windows-msvc.tar.gz\n",
            "0".repeat(64)
        );
        let release = codex_release(&version, &sums, "x86_64").unwrap();
        assert_eq!(release.checksum, Checksum::Sha256(HASH.into()));
        assert_eq!(
            release.url,
            "https://github.com/openai/codex/releases/download/rust-v0.179.0/codex-package-x86_64-pc-windows-msvc.tar.gz"
        );
        assert!(codex_release(&version, &sums, "riscv64").is_none());
        for url in [
            "https://github.com/openai/codex/releases/tag/rust-v0.180.0-alpha.1",
            "https://github.com/openai/codex/releases/tag/rust-v../../x",
            "https://example.com/openai/codex/releases/tag/rust-v0.179.0",
        ] {
            assert!(codex_version(url).is_none(), "{url}");
        }
    }

    #[test]
    fn antigravity_manifest_must_point_at_the_official_file_of_that_version() {
        let manifest = |version: &str, url: &str, hash: &str| {
            serde_json::json!({"version": version, "url": url, "sha512": hash}).to_string()
        };
        let url = format!("{ANTIGRAVITY_FILES}1.6.1-58/windows-x64/cli_windows_x64.exe");
        let hash = "A".repeat(128);
        let release = antigravity_release(&manifest("1.6.1", &url, &hash)).unwrap();
        assert_eq!(release.checksum, Checksum::Sha512("a".repeat(128)));
        for (version, url, hash) in [
            ("1.6.2", url.as_str(), hash.as_str()),
            ("1.6.1", "https://example.com/1.6.1-58/a.exe", &hash),
            ("1.6.1", &url, "abcd"),
            ("..", &url, &hash),
        ] {
            assert!(antigravity_release(&manifest(version, url, hash)).is_none());
        }
    }

    fn place(root: &Path, version: &str, agent: Agent) -> PathBuf {
        let program = root.join(version).join(agent.program());
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, version).unwrap();
        program
    }

    #[test]
    fn newest_complete_version_is_used() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(installed(root, Agent::Codex), None);
        place(root, "0.99.0", Agent::Codex);
        let newest = place(root, "0.179.0", Agent::Codex);
        // 只有目录没有程序、暂存目录都不算装好。
        std::fs::create_dir_all(root.join("0.200.0")).unwrap();
        place(root, ".staging-1", Agent::Codex);
        let found = installed(root, Agent::Codex).unwrap();
        assert_eq!(found.version, "0.179.0");
        assert_eq!(Path::new(&found.path), newest);
    }

    #[cfg(windows)]
    #[test]
    fn a_version_in_use_stays_complete_when_it_cannot_be_removed() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = place(dir.path(), "1.0.0", Agent::Antigravity);
        let other = dir.path().join("1.0.0/readme.txt");
        std::fs::write(&other, "x").unwrap();
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&program)
            .unwrap();
        assert!(discard(&dir.path().join("1.0.0"), Agent::Antigravity).is_err());
        assert!(program.exists() && other.exists());
        drop(held);
        discard(&dir.path().join("1.0.0"), Agent::Antigravity).unwrap();
        assert!(!dir.path().join("1.0.0").exists());
    }

    #[test]
    fn one_install_per_agent_and_cancel_reaches_it() {
        let installs = AgentInstalls::default();
        let running = installs.begin(Agent::Codex).unwrap();
        assert!(installs.begin(Agent::Codex).is_err());
        assert!(installs.begin(Agent::Antigravity).is_ok());
        assert!(!running.cancelled.is_cancelled());
        installs.cancel(Agent::Codex);
        assert!(running.cancelled.is_cancelled());
        drop(running);
        assert!(!installs
            .begin(Agent::Codex)
            .unwrap()
            .cancelled
            .is_cancelled());
    }

    #[test]
    fn package_unpacks_files_only() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("a.tar.gz");
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(
            std::fs::File::create(&archive).unwrap(),
            flate2::Compression::fast(),
        ));
        let mut header = tar::Header::new_gnu();
        header.set_size(2);
        header.set_mode(0o755);
        builder
            .append_data(&mut header, "bin/codex.exe", &b"ok"[..])
            .unwrap();
        let mut link = tar::Header::new_gnu();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_size(0);
        builder.append_link(&mut link, "escape", "../..").unwrap();
        builder.into_inner().unwrap().finish().unwrap();
        let target = dir.path().join("out");
        std::fs::create_dir(&target).unwrap();
        unpack(&archive, &target).unwrap();
        assert_eq!(std::fs::read(target.join("bin/codex.exe")).unwrap(), b"ok");
        assert!(!target.join("escape").exists());
    }
}
