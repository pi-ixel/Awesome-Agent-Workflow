//! CodeHub 仅在打开审查时按需安装。安装命令与只读查询分开，前端不能传包名、路径或参数。
use super::{cli_cache, is_mock, program_command};
use serde::Serialize;
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, BufReader},
    process::Command,
    sync::OnceCell,
    time::timeout,
};

const REGISTRY: &str = "https://cmc.centralrepo.rnd.huawei.com/artifactory/api/npm/product_npm/";
const INSTALL_TIMEOUT: Duration = Duration::from_secs(300);
const PROBE_TIMEOUT: Duration = Duration::from_secs(12);
#[cfg(windows)]
const SHIM: &str = "codehub-cli.cmd";
#[cfg(not(windows))]
const SHIM: &str = "codehub-cli";

#[derive(Clone, Serialize, Default)]
pub struct InstallResult {
    installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    missing: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<&'static str>,
}

#[derive(Clone, Serialize)]
struct Progress {
    stage: &'static str,
    message: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    output: Option<String>,
}

impl Progress {
    fn new(stage: &'static str, message: &'static str) -> Self {
        Self {
            stage,
            message,
            output: None,
        }
    }
}

// 所有窗口共享进行中的探测和安装，包括失败结果。最后一个调用结束后可重新检测。
#[derive(Default)]
struct Installs(Mutex<Weak<OnceCell<InstallResult>>>);

impl Installs {
    fn current(&self) -> Arc<OnceCell<InstallResult>> {
        let mut active = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(task) = active.upgrade() {
            return task;
        }
        let task = Arc::new(OnceCell::new());
        *active = Arc::downgrade(&task);
        task
    }
}

pub(super) async fn run(app: AppHandle) -> InstallResult {
    static INSTALLS: Installs = Installs(Mutex::new(Weak::new()));
    let task = INSTALLS.current();
    task.get_or_init(|| async {
        let report = |progress: Progress| {
            let _ = app.emit("aaw://codehub-install", progress);
        };
        let cache = cli_cache(&app);
        let tools = Tools::local();
        install(&tools, cache.as_deref(), is_mock(), &report).await
    })
    .await
    .clone()
}

pub(super) fn read_cli(cache: &Path) -> Option<String> {
    let raw = std::fs::read(cache).ok()?;
    let file: String = serde_json::from_slice(&raw).ok()?;
    let path = Path::new(&file);
    (crate::codeagent_config::is_local(path) && path.file_name()? == SHIM && path.is_file())
        .then_some(file)
}

fn remember(cache: &Path, cli: &Path) -> std::io::Result<()> {
    let dir = cache.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(file.as_file_mut(), cli)?;
    file.persist(cache)?;
    Ok(())
}

struct Tools {
    cli: Option<PathBuf>,
    node: Option<PathBuf>,
    npm: Option<PathBuf>,
}

// 已运行的安装版不会自动拿到后来安装的 Node.js 所更新的 PATH。
#[cfg(windows)]
fn locate(name: &str) -> Option<PathBuf> {
    use crate::acp_process::{SpawnTarget, resolve_windows_program, resolve_windows_program_in};
    let path_of = |target| {
        let path = PathBuf::from(match target {
            SpawnTarget::Direct(path) => path,
            SpawnTarget::CmdScript { script, .. } => script,
        });
        (path.is_absolute() && path.is_file()).then_some(path)
    };
    path_of(resolve_windows_program(name)).or_else(|| {
        let paths = [
            env::var_os("ProgramFiles").map(|dir| PathBuf::from(dir).join("nodejs")),
            env::var_os("LOCALAPPDATA").map(|dir| PathBuf::from(dir).join("Programs/nodejs")),
        ];
        let extra = env::join_paths(paths.into_iter().flatten()).ok()?;
        path_of(resolve_windows_program_in(name, Some(&extra)))
    })
}

#[cfg(not(windows))]
fn locate(name: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    env::split_paths(&path)
        .chain([
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
        ])
        .map(|dir| dir.join(name))
        .find(|p| p.is_absolute() && p.is_file())
}

impl Tools {
    fn local() -> Self {
        Self {
            cli: locate("codehub-cli"),
            node: locate("node"),
            npm: locate("npm"),
        }
    }
}

fn prepend_node(cmd: &mut Command, node: Option<&Path>) {
    if let Some(dir) = node.and_then(Path::parent) {
        let base = env::var_os("PATH").unwrap_or_default();
        if let Ok(paths) =
            env::join_paths(std::iter::once(dir.to_owned()).chain(env::split_paths(&base)))
        {
            cmd.env("PATH", paths);
        }
    }
}

// 查询与安装探测使用相同的搜索范围，含从桌面图标启动时 PATH 里缺失的常用目录。
pub(super) fn query(cache: Option<&Path>, args: &[String]) -> Result<Command, String> {
    let program = cache
        .and_then(read_cli)
        .or_else(|| locate("codehub-cli")?.into_os_string().into_string().ok());
    let mut cmd = program_command(program.as_deref().unwrap_or("codehub-cli"), args)?;
    prepend_node(&mut cmd, locate("node").as_deref());
    Ok(cmd)
}

struct Setup<'a> {
    tools: &'a Tools,
    dir: tempfile::TempDir,
}

impl Setup<'_> {
    fn command(&self, program: &Path, args: &[&str]) -> Option<Command> {
        let args: Vec<_> = args.iter().map(|s| s.to_string()).collect();
        let mut cmd = program_command(program.to_str()?, &args).ok()?;
        prepend_node(&mut cmd, self.tools.node.as_deref());
        // 隔离项目和用户 npm 配置，尤其是可能优先于 --registry 的 scope 配置。
        // 临时目录内两个配置路径均不存在；不更改用户的 .npmrc 或全局配置。
        let dir = self.dir.path();
        for (name, _) in env::vars_os() {
            if name
                .to_string_lossy()
                .to_ascii_lowercase()
                .starts_with("npm_config_")
            {
                cmd.env_remove(name);
            }
        }
        cmd.current_dir(dir)
            .env_remove("CODEHUB_X_AUTH_TOKEN")
            .env_remove("CODEAGENT3_X_AUTH_TOKEN")
            .env_remove("NPM_TOKEN")
            .env_remove("NODE_AUTH_TOKEN")
            .env_remove("NODE_OPTIONS")
            .env("NPM_CONFIG_USERCONFIG", dir.join("user-config"))
            .env("NPM_CONFIG_GLOBALCONFIG", dir.join("global-config"))
            .env("NPM_CONFIG_LOGS_MAX", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        Some(cmd)
    }

    async fn probe(&self, program: Option<&Path>, args: &[&str]) -> Option<String> {
        let child = self.command(program?, args)?.spawn().ok()?;
        #[cfg(windows)]
        let _job = child
            .id()
            .and_then(crate::acp_process::assign_kill_on_close_job)
            .map(super::Job);
        let output = timeout(PROBE_TIMEOUT, child.wait_with_output())
            .await
            .ok()?
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let value = String::from_utf8(output.stdout).ok()?.trim().to_owned();
        (!value.is_empty() && !value.contains('\0')).then_some(value)
    }

    async fn probe_line(&self, program: Option<&Path>, args: &[&str]) -> Option<String> {
        self.probe(program, args)
            .await
            .filter(|value| !value.contains(['\n', '\r']))
    }

    async fn probe_cli(&self, program: &Path) -> Option<InstallResult> {
        let output = self.probe(Some(program), &["--version"]).await?;
        parse_cli_version(&output)
    }

    async fn detect_node(&self) -> Vec<&'static str> {
        let (node, npm) = tokio::join!(
            self.probe_line(self.tools.node.as_deref(), &["--version"]),
            self.probe_line(self.tools.npm.as_deref(), &["--version"]),
        );
        let mut missing = Vec::new();
        if node.is_none() {
            missing.push("node");
        }
        if npm.is_none() {
            missing.push("npm");
        }
        missing
    }

    async fn global_cli(&self) -> Option<PathBuf> {
        let prefix = self
            .probe_line(self.tools.npm.as_deref(), &["prefix", "-g"])
            .await?;
        let prefix = PathBuf::from(prefix);
        if !crate::codeagent_config::is_local(&prefix) {
            return None;
        }
        #[cfg(not(windows))]
        let prefix = prefix.join("bin");
        Some(prefix.join(SHIM))
    }
}

// 只传递 npm 摘要中的动作和包数。警告、URL、脚本输出和错误正文都可能带有凭据。
fn npm_summary(line: &str) -> Option<String> {
    let mut fields = line.split_whitespace();
    let action = match fields.next()? {
        "added" => "新增",
        "removed" => "移除",
        "changed" => "更新",
        _ => return None,
    };
    let count = fields.next()?.parse::<u32>().ok()?;
    match fields.next()?.trim_end_matches(',') {
        "package" | "packages" => Some(format!("npm 已{action} {count} 个包")),
        _ => None,
    }
}

async fn drain(stream: impl AsyncRead + Unpin, report: &impl Fn(Progress)) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let mut line = Vec::new();
    while reader.read_until(b'\n', &mut line).await? != 0 {
        if let Some(output) = npm_summary(&String::from_utf8_lossy(&line)) {
            report(Progress {
                output: Some(output),
                ..installing()
            });
        }
        line.clear();
    }
    Ok(())
}

fn installing() -> Progress {
    Progress::new("installing", "正在安装 CodeHub CLI…")
}

async fn npm_install(
    setup: &Setup<'_>,
    report: &impl Fn(Progress),
    limit: Duration,
) -> Result<(), &'static str> {
    let npm = setup.tools.npm.as_deref().ok_or("install")?;
    let args = [
        "install",
        "-g",
        "@codehub/codehub-cli",
        &format!("--registry={REGISTRY}"),
        // 内网源的证书可能不受本机信任，仅对本次安装关闭证书校验。
        "--strict-ssl=false",
        "--no-audit",
        "--no-fund",
    ];
    let mut child = setup
        .command(npm, &args)
        .ok_or("install")?
        .spawn()
        .map_err(|_| "install")?;
    #[cfg(windows)]
    let _job = child
        .id()
        .and_then(crate::acp_process::assign_kill_on_close_job)
        .map(super::Job);
    let stdout = child.stdout.take().ok_or("install")?;
    let stderr = child.stderr.take().ok_or("install")?;
    let (status, _, _) = timeout(limit, async {
        tokio::try_join!(child.wait(), drain(stdout, report), drain(stderr, report))
    })
    .await
    .map_err(|_| "timeout")?
    .map_err(|_| "install")?;
    status.success().then_some(()).ok_or("install")
}

fn parse_cli_version(output: &str) -> Option<InstallResult> {
    // CLI 可能在版本行后追加 commit 和 built，只从首行提取版本号。
    let mut lines = output.lines();
    let header = lines.next()?.trim();
    let version = header.split_whitespace().find_map(|part| {
        let value = part.trim_start_matches('v');
        let version = semver::Version::parse(value).ok()?;
        Some(format!(
            "{}.{}.{}",
            version.major, version.minor, version.patch
        ))
    });
    // 内部构建的版本标签可能不符合语义化版本格式，识别到 CLI 标头仍视为可用。
    if lines.next().is_some() && version.is_none() && !header.starts_with("codehub-cli version ") {
        return None;
    }
    Some(InstallResult {
        installed: true,
        version,
        ..Default::default()
    })
}

async fn ensure(
    tools: &Tools,
    cache: Option<&Path>,
    report: &impl Fn(Progress),
) -> Result<InstallResult, &'static str> {
    let setup = Setup {
        tools,
        dir: tempfile::tempdir().map_err(|_| "install")?,
    };
    let cached = cache.and_then(read_cli).map(PathBuf::from);
    let known = cached.as_deref().or(tools.cli.as_deref());
    if let Some(path) = known
        && let Some(result) = setup.probe_cli(path).await
    {
        return Ok(result);
    }
    let missing = setup.detect_node().await;
    if !missing.is_empty() {
        return Ok(InstallResult {
            missing,
            ..Default::default()
        });
    }
    // 不用安装来覆盖已存在但启动失败的程序。
    if known.is_some() {
        return Err("launch");
    }
    let cache = cache.ok_or("persist")?;
    let cli = match setup.global_cli().await {
        Some(path) if path.is_file() => {
            report(Progress::new("verifying", "正在验证现有 CodeHub CLI…"));
            path
        }
        _ => {
            report(installing());
            npm_install(&setup, report, INSTALL_TIMEOUT).await?;
            report(Progress::new("verifying", "正在验证 CodeHub CLI…"));
            setup.global_cli().await.ok_or("verify")?
        }
    };
    if !cli.is_file() {
        return Err("verify");
    }
    let result = setup.probe_cli(&cli).await.ok_or("verify")?;
    remember(cache, &cli).map_err(|_| "persist")?;
    Ok(result)
}

async fn install(
    tools: &Tools,
    cache: Option<&Path>,
    mock: bool,
    report: &impl Fn(Progress),
) -> InstallResult {
    report(Progress::new(
        "checking",
        "正在检测 CodeHub CLI 和运行环境…",
    ));
    let result = if mock {
        Err("launch")
    } else {
        ensure(tools, cache, report).await
    };
    match result {
        Ok(result) => {
            report(if result.installed {
                Progress::new("done", "CodeHub CLI 已就绪")
            } else {
                Progress::new(
                    "missing-prerequisite",
                    "未检测到 Node.js/npm，请先安装后重新检测",
                )
            });
            result
        }
        Err(failure) => {
            let message = match failure {
                "launch" => "无法启动 CodeHub CLI",
                "verify" => "安装后未找到可用的 CodeHub CLI",
                "persist" => "无法保存 CodeHub CLI 路径",
                "timeout" => "CodeHub CLI 安装超时",
                _ => "CodeHub CLI 安装失败",
            };
            report(Progress::new("failed", message));
            InstallResult {
                failure: Some(failure),
                ..Default::default()
            }
        }
    }
}

#[cfg(test)]
mod tests;
