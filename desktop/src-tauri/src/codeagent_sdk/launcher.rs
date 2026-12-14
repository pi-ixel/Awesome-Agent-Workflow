//! 只有运维环境能声明启动命令。记录路径由宿主生成，自启服务只归本窗口所有。
use serde::Deserialize;
use std::{
    path::Path,
    process::{Child, Command, Stdio},
    time::Instant,
};

use super::{
    CONNECT, Result,
    discovery::{self, Discovery},
    invalid, unsupported,
};

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Launch {
    binary_path: String,
    args: Vec<String>,
    config_dir: String,
}

pub(super) enum Source {
    External(Discovery),
    Launch(Launch),
}

pub(super) fn configured(binary: String, config: Option<String>) -> Result<Source> {
    if let Some(path) = std::env::var_os("AAW_CODEAGENT_DISCOVERY") {
        return discovery::load(Path::new(&path), &binary, config.as_deref()).map(Source::External);
    }
    let plan = std::env::var("AAW_CODEAGENT_LAUNCH").map_err(|_| {
        unsupported(
            "请设置 AAW_CODEAGENT_DISCOVERY 或 AAW_CODEAGENT_LAUNCH 以接入本机 CodeAgent SDK 服务",
        )
    })?;
    Launch::parse(&plan, &binary, config.as_deref()).map(Source::Launch)
}

impl Launch {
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

    pub fn start(self) -> Result<(Running, Discovery)> {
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
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let child = command
            .spawn()
            .map_err(|_| invalid("无法启动受管 CodeAgent 服务"))?;
        let mut running = Running {
            #[cfg(windows)]
            job: crate::acp_process::assign_kill_on_close_job(child.id()),
            child,
            spec: self,
            private,
        };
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
}

pub(super) struct Running {
    child: Child,
    pub spec: Launch,
    private: tempfile::TempDir,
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
    pub fn manifest(&self) -> std::path::PathBuf {
        self.private.path().join("server.json")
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
        let _ = std::fs::remove_file(self.private.path().join("server.json"));
    }
}
