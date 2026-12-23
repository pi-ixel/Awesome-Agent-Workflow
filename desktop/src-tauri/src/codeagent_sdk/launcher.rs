//! SDK 默认直接启动 CodeAgent serve。兼容运维显式配置的外部服务和文件发现方式。
use serde::Deserialize;
use std::{
    io::{self, BufRead, BufReader, Read},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};

use super::{
    CONNECT, Result,
    discovery::{self, Discovery},
    install, invalid,
};

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Launch {
    binary_path: String,
    args: Vec<String>,
    config_dir: String,
    #[serde(skip)]
    pub(super) native: bool,
}

pub(super) enum Source {
    External(Discovery),
    Launch(Launch),
}

pub(super) fn configured(binary: String, config: Option<String>) -> Result<Source> {
    if let Some(path) = std::env::var_os("AAW_CODEAGENT_DISCOVERY") {
        return discovery::load(Path::new(&path), &binary, config.as_deref()).map(Source::External);
    }
    if let Some(plan) = std::env::var_os("AAW_CODEAGENT_LAUNCH") {
        let plan = plan
            .to_str()
            .ok_or_else(|| invalid("受管 CodeAgent 启动配置编码无效"))?;
        return Launch::parse(plan, &binary, config.as_deref()).map(Source::Launch);
    }
    Launch::automatic(&binary, config.as_deref()).map(Source::Launch)
}

// 与 codeagent.bat 一致，只调整受管 SDK 子进程，不能改变 Desktop 或 ACP 的环境。
pub(super) fn configure_child(command: &mut Command, executable: &Path) {
    for name in ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"] {
        command.env_remove(name);
    }
    // serve 使用 --config-dir，不能再继承父进程指定的其他目录。
    command.env_remove("CODEAGENT_CONFIG_DIR");
    // 命令行 aaw 看到它就拒绝触发，避免 Agent 把自己循环启动起来。
    command.env("AAW_AGENT", "1");
    let Some(mut root) = executable.parent() else {
        return;
    };
    if root
        .file_name()
        .is_some_and(|s| s.eq_ignore_ascii_case("bin"))
    {
        let Some(parent) = root.parent() else { return };
        root = parent;
        if let Some(versions) = parent.parent()
            && versions
                .file_name()
                .is_some_and(|s| s.eq_ignore_ascii_case("versions"))
            && let Some(install) = versions.parent()
        {
            root = install;
        }
    }
    let cert = root.join("custom/cert.pem");
    if cert.is_file() {
        command
            .env("NODE_EXTRA_CA_CERTS", &cert)
            .env("SSL_CERT_FILE", &cert);
    }
}

impl Launch {
    pub(super) fn automatic(binary: &str, config: Option<&str>) -> Result<Self> {
        let (exe, dir) = install::resolve(binary, config)?;
        Ok(Self {
            binary_path: crate::panel_files::display_path(&exe),
            config_dir: crate::panel_files::display_path(&dir),
            args: vec![],
            native: true,
        })
    }

    pub fn parse(plan: &str, binary: &str, config: Option<&str>) -> Result<Self> {
        let spec: Self = serde_json::from_str(plan)
            .map_err(|_| invalid("AAW_CODEAGENT_LAUNCH 需要 binaryPath、configDir 和 args 数组"))?;
        let executable = Path::new(&spec.binary_path);
        if !executable.is_absolute() || !executable.is_file() {
            return Err(invalid("受管 CodeAgent 必须配置可执行文件的绝对路径"));
        }
        #[cfg(windows)]
        if !executable
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        {
            return Err(invalid("受管 CodeAgent 只支持直接启动可执行文件"));
        }
        let actual = executable
            .canonicalize()
            .map_err(|_| invalid("无法核验受管 CodeAgent 程序"))?;
        discovery::validate_selection(&actual, Path::new(&spec.config_dir), binary, config)?;
        Ok(spec)
    }

    pub fn start(self, gateway: Option<super::gateway::Gateway>) -> Result<(Running, Discovery)> {
        if self.native {
            return self.start_serve(gateway.ok_or_else(|| invalid("缺少共享工具入口"))?);
        }
        let private = tempfile::Builder::new()
            .prefix("aaw-sdk-")
            .tempdir()
            .map_err(|_| invalid("无法创建受管服务的发现目录"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(private.path(), std::fs::Permissions::from_mode(0o700))
                .map_err(|_| invalid("无法保护受管服务的发现目录"))?;
        }
        let manifest = private.path().join("server.json");
        let discovery = manifest
            .to_str()
            .ok_or_else(|| invalid("受管服务发现目录编码无效"))?;
        let mut command = Command::new(&self.binary_path);
        command
            .current_dir(&self.config_dir)
            .args(self.args.iter().map(|arg| {
                arg.replace("{discovery}", discovery)
                    .replace("{configDir}", &self.config_dir)
            }))
            .env_remove("AAW_CODEAGENT_LAUNCH")
            .env("AAW_CODEAGENT_DISCOVERY", &manifest)
            .env("AAW_CODEAGENT_CONFIG_DIR", &self.config_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut running = self.spawn(command, Some(private))?;
        let started = Instant::now();
        loop {
            if !running.alive()? {
                return Err(invalid("受管 CodeAgent 在就绪前已退出"));
            }
            if manifest.exists() {
                let record = discovery::load(
                    &manifest,
                    &running.spec.binary_path,
                    Some(&running.spec.config_dir),
                )?;
                if record.pid != running.child.id() {
                    return Err(invalid("受管服务发现记录与实际子进程不一致"));
                }
                return Ok((running, record));
            }
            if started.elapsed() >= CONNECT {
                return Err(invalid("等待受管 CodeAgent 发现记录超时"));
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
    }

    fn spawn(self, mut command: Command, private: Option<tempfile::TempDir>) -> Result<Running> {
        configure_child(&mut command, Path::new(&self.binary_path));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let child = command
            .spawn()
            .map_err(|_| invalid("无法启动受管 CodeAgent 服务"))?;
        Ok(Running {
            #[cfg(windows)]
            job: crate::acp_process::assign_kill_on_close_job(child.id()),
            child,
            spec: self,
            gateway: None,
            private,
        })
    }

    fn start_serve(self, gateway: super::gateway::Gateway) -> Result<(Running, Discovery)> {
        // 端口和凭据由服务生成，不把密钥放进参数或文件。
        let mut cmd = Command::new(&self.binary_path);
        cmd.current_dir(&self.config_dir)
            .args([
                "serve",
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--config-dir",
                &self.config_dir,
            ])
            .env_remove("AAW_CODEAGENT_DISCOVERY")
            .env_remove("AAW_CODEAGENT_LAUNCH")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        cmd.arg("--plugin-dir").arg(gateway.plugin.path());
        let mut running = self.spawn(cmd, None)?;
        running.gateway = Some(gateway);
        let pid = running.child.id();
        let stdout = running
            .child
            .stdout
            .take()
            .ok_or_else(|| invalid("无法读取 CodeAgent 就绪信息"))?;
        let binary = running.spec.binary_path.clone();
        let config = running.spec.config_dir.clone();
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("codeagent-ready".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let result = await_ready(&mut reader, pid, &binary, &config);
                let ready = result.is_ok();
                if tx.send(result).is_ok() && ready {
                    // 服务运行期间继续排空管道，避免后续日志写满 stdout 阻塞服务。
                    let _ = io::copy(&mut reader, &mut io::sink());
                }
            })
            .map_err(|_| invalid("无法创建 CodeAgent 就绪监听"))?;
        let record = rx
            .recv_timeout(Duration::from_secs(30))
            .map_err(|_| invalid("等待 CodeAgent serve 就绪超时，请检查版本和配置目录"))??;
        Ok((running, record))
    }
}

pub(super) fn await_ready(
    reader: &mut impl BufRead,
    pid: u32,
    binary: &str,
    config: &str,
) -> Result<Discovery> {
    const MAX_LINE: u64 = 64 * 1024;
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = reader
            .take(MAX_LINE + 1)
            .read_until(b'\n', &mut line)
            .map_err(|_| invalid("无法读取 CodeAgent 就绪信息"))?;
        if n == 0 {
            return Err(invalid(
                "CodeAgent 在就绪前退出，请确认已安装的版本支持 serve",
            ));
        }
        if n as u64 > MAX_LINE {
            return Err(invalid("CodeAgent 就绪信息超出长度限制"));
        }
        if let Some(record) = discovery::ready(&line, pid, binary, config)? {
            return Ok(record);
        }
    }
}

pub(super) struct Running {
    child: Child,
    pub spec: Launch,
    pub(super) gateway: Option<super::gateway::Gateway>,
    private: Option<tempfile::TempDir>,
    #[cfg(windows)]
    job: Option<usize>,
}

impl Running {
    pub fn alive(&mut self) -> Result<bool> {
        self.child
            .try_wait()
            .map(|status| status.is_none())
            .map_err(|_| invalid("无法检查受管 CodeAgent 进程"))
    }
    #[cfg(test)]
    pub fn simulate_exit(&mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }
    #[cfg(test)]
    pub fn manifest(&self) -> std::path::PathBuf {
        self.private.as_ref().unwrap().path().join("server.json")
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        // 只终止本次启动保存的子进程句柄，绝不依据发现文件里的 PID 结束进程。
        #[cfg(windows)]
        if let Some(job) = self.job.take() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(job as *mut _);
            }
        }
        if self.child.try_wait().is_ok_and(|s| s.is_none()) {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        // 旧协议中的临时目录由 TempDir 在进程结束后清理。
        drop(self.private.take());
    }
}
