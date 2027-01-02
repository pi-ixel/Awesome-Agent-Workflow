use super::{installed_location, nsis_destination};
use std::{
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    time::Duration,
};

fn pending(dir: &Path, destination: &str) -> Result<Option<String>, String> {
    let mut selected = None;
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.extension().and_then(|v| v.to_str()) != Some("pending") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|v| v.to_str()) else {
            continue;
        };
        if id.len() != 32 || !id.bytes().all(|v| v.is_ascii_hexdigit()) {
            continue;
        }
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > 65536 {
            return Err("更新记录异常".into());
        }
        let record = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        if !record
            .lines()
            .next()
            .is_some_and(|v| v.eq_ignore_ascii_case(destination))
        {
            continue;
        }
        if selected.replace(id.to_owned()).is_some() {
            return Err("存在多个未完成的安装事务，请检查更新日志".into());
        }
    }
    Ok(selected)
}

pub(crate) fn recover_interrupted(app: &tauri::AppHandle) -> Result<(), String> {
    let dir = crate::storage_location::updates_dir(app)?;
    if !dir.is_dir() {
        return Ok(());
    }
    let Some(location) = installed_location(&app.package_info().name) else {
        return Ok(());
    };
    recover_in(&dir, &location)
}

fn recovery_command(
    shell: &Path,
    script: &Path,
    id: &str,
    location: &Path,
    ready: &Path,
    log: &Path,
) -> Result<std::process::Command, String> {
    let dest = nsis_destination(location)?;
    let script = super::shell_path(script);
    let executable = super::shell_path(&location.join("desktop.exe"));
    let ready = super::shell_path(ready);
    let log = super::shell_path(log);
    for (label, candidate) in [
        ("恢复脚本", &script),
        ("应用路径", &executable),
        ("就绪标记", &ready),
        ("更新日志", &log),
    ] {
        if candidate.to_string_lossy().starts_with(r"\\?\") {
            return Err(format!("{label}包含 Windows 扩展路径前缀，无法启动恢复助手"));
        }
    }
    let mut command = std::process::Command::new(shell);
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script)
        .arg("-RecoverId")
        .arg(id)
        .arg("-Destination")
        .arg(&dest[3..])
        .arg("-Executable")
        .arg(&executable)
        .arg("-ParentPid")
        .arg(std::process::id().to_string())
        .arg("-Ready")
        .arg(&ready)
        .arg("-Log")
        .arg(&log)
        .creation_flags(0x0800_0000);
    Ok(command)
}

fn recover_in(dir: &Path, location: &Path) -> Result<(), String> {
    let dir = super::shell_path(dir);
    let location = super::shell_path(location);
    let dest = nsis_destination(&location)?;
    let Some(id) = pending(&dir, &dest[3..])? else {
        return Ok(());
    };
    // Only the helper's own child may boot while installation holds the lease.
    match fs::OpenOptions::new()
        .read(true)
        .open(dir.join("install.lock"))
    {
        Err(e) if e.raw_os_error() == Some(32) => {
            if std::env::var("AAW_UPDATE_TRANSACTION").as_deref() == Ok(id.as_str()) {
                return Ok(());
            }
            return Err("正在安装更新，请稍后再试".into());
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    let file = tempfile::Builder::new()
        .prefix("recover-")
        .suffix(".ps1")
        .tempfile_in(&dir)
        .map_err(|e| e.to_string())?;
    let script = file.into_temp_path();
    fs::write(
        &script,
        format!(
            "\u{feff}{}",
            include_str!("../update_handoff.ps1").trim_start_matches('\u{feff}')
        ),
    )
    .map_err(|e| e.to_string())?;
    let ready = script.with_extension("ready");
    let log = dir.join("last-install.log");
    let shell = PathBuf::from(std::env::var_os("SystemRoot").ok_or("无法定位系统目录")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let mut child = recovery_command(&shell, &script, &id, &location, &ready, &log)?
        .spawn()
        .map_err(|e| e.to_string())?;
    for _ in 0..750 {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            break;
        }
        if ready.is_file() {
            let _ = fs::remove_file(ready);
            drop(script);
            // Release the mapped executable before the helper atomically replaces it.
            std::process::exit(0)
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(format!(
        "更新恢复失败，已保留备份，请查看 {}",
        log.display()
    ))
}

#[test]
fn only_recover_the_current_installation_once() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let id = "a".repeat(32);
    fs::write(dir.join("other.pending"), "C:/App").unwrap();
    fs::write(dir.join(format!("{id}.pending")), "D:/App\r\n1.0.1").unwrap();
    assert_eq!(pending(dir, "C:/App").unwrap(), None);
    assert_eq!(pending(dir, "d:/app").unwrap(), Some(id));
    fs::write(dir.join(format!("{}.pending", "b".repeat(32))), "D:/App").unwrap();
    assert!(pending(dir, "D:/App").is_err());
}

#[test]
fn recovery_command_strips_verbatim_paths() {
    let dir = Path::new(r"\\?\D:\Custom Data\com.aaw.desktop\updates");
    let command = recovery_command(
        Path::new(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"),
        &dir.join("recover-1.ps1"),
        &"a".repeat(32),
        Path::new(r"\\?\C:\Program Files\AAW Desktop"),
        &dir.join("recover-1.ready"),
        &dir.join("last-install.log"),
    )
    .unwrap();
    let args: Vec<String> = command
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert!(
        args.iter().all(|arg| !arg.starts_with(r"\\?\")),
        "recovery PowerShell args leaked verbatim prefix: {args:?}"
    );
    let device = Path::new(r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\updates");
    assert!(recovery_command(
        Path::new(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"),
        &device.join("recover-1.ps1"),
        &"a".repeat(32),
        Path::new(r"C:\Program Files\AAW Desktop"),
        &device.join("recover-1.ready"),
        &device.join("last-install.log"),
    )
    .is_err());
}

#[test]
#[ignore = "Requires the Windows NSIS interrupted-installation fixture"]
fn recover_fixture_on_startup() {
    let dir = std::env::current_dir().unwrap();
    assert!(dir.starts_with(std::env::temp_dir()));
    assert!(dir.join("interrupt.nsi").is_file());
    recover_in(&dir, &dir.join("app")).unwrap();
    panic!("The recovery helper did not take ownership");
}
