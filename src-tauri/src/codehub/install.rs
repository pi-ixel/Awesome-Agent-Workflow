//! CodeHub 仅在打开审查时按需安装。安装命令与只读查询分开，前端不能传包名、路径或参数。
mod diagnostics;

use self::diagnostics::{Failure, InstallLog, ProbeFailure, npm_issue};
use super::{cli_cache, is_mock, program_command};
use serde::Serialize;
use serde_json::json;
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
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
        let log = InstallLog::new(&crate::diagnostics::log);
        let report = |progress: Progress| {
            let _ = app.emit("aaw://codehub-install", progress);
        };
        let cache = cli_cache(&app);
        let tools = Tools::local();
        install(&tools, cache.as_deref(), is_mock(), &report, &log).await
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

    async fn probe(&self, program: Option<&Path>, args: &[&str]) -> Result<String, ProbeFailure> {
        let child = self
            .command(program.ok_or(ProbeFailure::NotFound)?, args)
            .ok_or(ProbeFailure::InvalidCommand)?
            .spawn()
            .map_err(|e| ProbeFailure::Spawn {
                os_code: e.raw_os_error(),
            })?;
        #[cfg(windows)]
        let _job = child
            .id()
            .and_then(crate::acp_process::assign_kill_on_close_job)
            .map(super::Job);
        let output = timeout(PROBE_TIMEOUT, child.wait_with_output())
            .await
            .map_err(|_| ProbeFailure::Timeout)?
            .map_err(|_| ProbeFailure::Read)?;
        if !output.status.success() {
            return Err(ProbeFailure::Exit {
                exit_code: output.status.code(),
            });
        }
        let value = String::from_utf8(output.stdout).map_err(|_| ProbeFailure::InvalidOutput)?;
        let value = value.trim();
        if value.is_empty() || value.contains('\0') {
            return Err(ProbeFailure::InvalidOutput);
        }
        Ok(value.to_owned())
    }

    async fn probe_line(
        &self,
        program: Option<&Path>,
        args: &[&str],
    ) -> Result<String, ProbeFailure> {
        let line = self.probe(program, args).await?;
        if line.contains(['\n', '\r']) {
            return Err(ProbeFailure::InvalidOutput);
        }
        Ok(line)
    }

    async fn probe_cli(&self, program: &Path) -> Result<InstallResult, ProbeFailure> {
        let output = self.probe(Some(program), &["--version"]).await?;
        parse_cli_version(&output).ok_or(ProbeFailure::InvalidOutput)
    }

    async fn detect_node(&self, log: &InstallLog<'_>) -> Vec<&'static str> {
        let (node, npm) = tokio::join!(
            self.probe_line(self.tools.node.as_deref(), &["--version"]),
            self.probe_line(self.tools.npm.as_deref(), &["--version"]),
        );
        let mut missing = Vec::new();
        if node.is_err() {
            missing.push("node");
        }
        if npm.is_err() {
            missing.push("npm");
        }
        log.record(
            "info",
            "environment",
            "CodeHub CLI 运行环境检测完成",
            json!({
                "nodeVersion": node.as_deref().ok().and_then(numeric_version),
                "npmVersion": npm.as_deref().ok().and_then(numeric_version),
                "nodeError": node.err(), "npmError": npm.err(),
                "probeTimeoutMs": PROBE_TIMEOUT.as_millis(),
            }),
        );
        missing
    }

    async fn global_cli(&self) -> Result<PathBuf, ProbeFailure> {
        let prefix = self
            .probe_line(self.tools.npm.as_deref(), &["prefix", "-g"])
            .await?;
        let prefix = PathBuf::from(prefix);
        if !crate::codeagent_config::is_local(&prefix) {
            return Err(ProbeFailure::InvalidPrefix);
        }
        #[cfg(not(windows))]
        let prefix = prefix.join("bin");
        Ok(prefix.join(SHIM))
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

async fn drain(
    stream: impl AsyncRead + Unpin,
    report: &impl Fn(Progress),
    issue: &mut Option<(String, &'static str)>,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let mut line = Vec::new();
    while reader.read_until(b'\n', &mut line).await? != 0 {
        let text = String::from_utf8_lossy(&line);
        if issue.is_none() {
            *issue = npm_issue(&text);
        }
        if let Some(output) = npm_summary(&text) {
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
) -> Result<(), Failure> {
    let npm = setup
        .tools
        .npm
        .as_deref()
        .ok_or_else(|| Failure::new("install", "npm-not-found"))?;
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
        .ok_or_else(|| Failure::new("install", "invalid-command"))?
        .spawn()
        .map_err(|e| Failure::io("install", "spawn", e))?;
    #[cfg(windows)]
    let _job = child
        .id()
        .and_then(crate::acp_process::assign_kill_on_close_job)
        .map(super::Job);
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| Failure::new("install", "pipe"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| Failure::new("install", "pipe"))?;
    let (mut out_issue, mut err_issue) = (None, None);
    let result = timeout(limit, async {
        tokio::try_join!(
            child.wait(),
            drain(stdout, report, &mut out_issue),
            drain(stderr, report, &mut err_issue)
        )
    })
    .await;
    let mut failure = match result {
        Ok(Ok((status, _, _))) if status.success() => return Ok(()),
        Ok(Ok((status, _, _))) => Failure {
            kind: "install",
            fields: json!({"reason":"exit", "exitCode":status.code()}),
        },
        Ok(Err(error)) => Failure::io("install", "io", error),
        Err(_) => Failure::new("timeout", "install-timeout"),
    };
    // npm 通常在标准错误流报告失败，避免脚本的标准输出抢先覆盖错误码。
    if let Some((code, category)) = err_issue.or(out_issue) {
        failure.fields["npmCode"] = json!(code);
        failure.fields["category"] = json!(category);
    }
    Err(failure)
}

fn numeric_version(value: &str) -> Option<String> {
    let version = semver::Version::parse(value.trim_start_matches('v')).ok()?;
    Some(format!(
        "{}.{}.{}",
        version.major, version.minor, version.patch
    ))
}

fn parse_cli_version(output: &str) -> Option<InstallResult> {
    // CLI 可能在版本行后追加 commit 和 built，只从首行提取版本号。
    let mut lines = output.lines();
    let header = lines.next()?.trim();
    let version = header.split_whitespace().find_map(numeric_version);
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

async fn install_new(
    setup: &Setup<'_>,
    report: &impl Fn(Progress),
    log: &InstallLog<'_>,
) -> Result<PathBuf, Failure> {
    log.record(
        "info",
        "install",
        "正在通过 npm 安装 CodeHub CLI",
        json!({"strictSsl": false, "timeoutMs": INSTALL_TIMEOUT.as_millis()}),
    );
    report(installing());
    let started = Instant::now();
    npm_install(setup, report, INSTALL_TIMEOUT)
        .await
        .map_err(|mut failure| {
            failure.fields["npmDurationMs"] = json!(started.elapsed().as_millis());
            failure
        })?;
    log.record(
        "info",
        "verify",
        "npm 安装完成，正在验证 CodeHub CLI",
        json!({"source": "npm", "exitCode": 0, "npmDurationMs": started.elapsed().as_millis()}),
    );
    report(Progress::new("verifying", "正在验证 CodeHub CLI…"));
    setup.global_cli().await.map_err(|error| Failure {
        kind: "verify",
        fields: json!({"reason": "prefix", "probe": error}),
    })
}

async fn ensure(
    tools: &Tools,
    cache: Option<&Path>,
    report: &impl Fn(Progress),
    log: &InstallLog<'_>,
) -> Result<InstallResult, Failure> {
    let setup = Setup {
        tools,
        dir: tempfile::tempdir().map_err(|e| Failure::io("install", "temp-dir", e))?,
    };
    let cached = cache.and_then(read_cli).map(PathBuf::from);
    let known = cached.as_deref().or(tools.cli.as_deref());
    let launch_error = if let Some(path) = known {
        log.record(
            "info",
            "verify",
            "正在验证现有 CodeHub CLI",
            json!({
                "source": if cached.is_some() { "cache" } else { "local" },
            }),
        );
        match setup.probe_cli(path).await {
            Ok(result) => return Ok(result),
            Err(error) => Some(error),
        }
    } else {
        None
    };
    let missing = setup.detect_node(log).await;
    if !missing.is_empty() {
        if let Some(error) = launch_error {
            log.record("warn", "verify", "现有 CodeHub CLI 启动失败", json!(error));
        }
        return Ok(InstallResult {
            missing,
            ..Default::default()
        });
    }
    // 不用安装来覆盖已存在但启动失败的程序。
    if let Some(error) = launch_error {
        return Err(Failure {
            kind: "launch",
            fields: json!(error),
        });
    }
    let cache = cache.ok_or_else(|| Failure::new("persist", "cache-unavailable"))?;
    let cli = match setup.global_cli().await {
        Ok(path) if path.is_file() => {
            log.record(
                "info",
                "verify",
                "正在验证 npm 全局目录中的 CodeHub CLI",
                json!({"source": "global"}),
            );
            report(Progress::new("verifying", "正在验证现有 CodeHub CLI…"));
            path
        }
        lookup => {
            if let Err(error) = lookup {
                log.record(
                    "warn",
                    "prefix",
                    "无法确定 npm 全局目录，将尝试安装 CodeHub CLI",
                    json!(error),
                );
            }
            install_new(&setup, report, log).await?
        }
    };
    if !cli.is_file() {
        return Err(Failure::new("verify", "cli-not-found"));
    }
    let result = setup.probe_cli(&cli).await.map_err(|error| Failure {
        kind: "verify",
        fields: json!({"reason": "cli-version", "probe": error}),
    })?;
    remember(cache, &cli).map_err(|e| Failure::io("persist", "cache-write", e))?;
    Ok(result)
}

async fn install(
    tools: &Tools,
    cache: Option<&Path>,
    mock: bool,
    report: &impl Fn(Progress),
    log: &InstallLog<'_>,
) -> InstallResult {
    log.record(
        "info",
        "checking",
        "开始检测 CodeHub CLI 和运行环境",
        json!({
            "desktopVersion": crate::desktop_version(), "os": env::consts::OS, "arch": env::consts::ARCH,
            "nodeFound": tools.node.is_some(), "npmFound": tools.npm.is_some(), "mock": mock,
        }),
    );
    report(Progress::new(
        "checking",
        "正在检测 CodeHub CLI 和运行环境…",
    ));
    let result = if mock {
        Err(Failure::new("launch", "mock"))
    } else {
        ensure(tools, cache, report, log).await
    };
    match result {
        Ok(result) => {
            let progress = if result.installed {
                Progress::new("done", "CodeHub CLI 已就绪")
            } else {
                Progress::new(
                    "missing-prerequisite",
                    "未检测到 Node.js/npm，请先安装后重新检测",
                )
            };
            log.record(
                if result.installed { "info" } else { "warn" },
                progress.stage,
                progress.message,
                json!({"cliVersion": result.version, "missing": result.missing, "installed": result.installed}),
            );
            report(progress);
            result
        }
        Err(failure) => {
            let message = match failure.kind {
                "launch" => "无法启动 CodeHub CLI",
                "verify" => "安装后未找到可用的 CodeHub CLI",
                "persist" => "无法保存 CodeHub CLI 路径",
                "timeout" => "CodeHub CLI 安装超时",
                _ => "CodeHub CLI 安装失败",
            };
            let detail = match (
                failure.fields["npmCode"].as_str(),
                failure.fields["category"].as_str(),
            ) {
                (Some(code), Some(category)) => format!("{message} · {category}（{code}）"),
                _ => message.to_owned(),
            };
            log.record("error", failure.kind, &detail, failure.fields);
            report(Progress::new("failed", message));
            InstallResult {
                failure: Some(failure.kind),
                ..Default::default()
            }
        }
    }
}

#[cfg(test)]
mod tests;
