//! Isolated installer shell. No Desktop services, sessions or Agent processes are started.
use serde::Serialize;
use std::{
    borrow::Cow,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{
    Manager,
    utils::assets::{AssetKey, AssetsIter, CspHash},
};

struct InstallerAssets;
impl<R: tauri::Runtime> tauri::Assets<R> for InstallerAssets {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let bytes: &[u8] = match key.as_ref().trim_start_matches('/') {
            "" | "index.html" => include_bytes!("../installer/ui/index.html"),
            "app.js" => include_bytes!("../installer/ui/app.js"),
            "style.css" => include_bytes!("../installer/prototype/style.css"),
            "logo.png" => include_bytes!("../../src/shared/assets/aaw-logo-mark.png"),
            _ => return None,
        };
        Some(Cow::Borrowed(bytes))
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    phase: String,
    stage: String,
    busy: bool,
    error: String,
    destination: String,
    version: String,
    update: bool,
}
struct Installer {
    setup: PathBuf,
    status: Arc<Mutex<Status>>,
    log: PathBuf,
    progress: PathBuf,
}

fn argument(name: &str) -> Option<String> {
    let mut args = std::env::args();
    while let Some(arg) = args.next() {
        if arg == name {
            return args.next();
        }
    }
    None
}
fn valid_destination(value: &str) -> Result<PathBuf, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c == '"') {
        return Err("请选择有效的安装位置".into());
    }
    let raw = crate::storage_location::strip_verbatim_prefix(std::path::Path::new(trimmed));
    if !raw.is_absolute() || raw.parent().is_none() {
        return Err("请选择完整的安装目录，不能直接安装到磁盘根目录".into());
    }
    let mut normalized = PathBuf::new();
    let mut has_normal = false;
    for component in raw.components() {
        match component {
            std::path::Component::ParentDir => {
                return Err("安装路径不能包含上级目录（..）".into());
            }
            std::path::Component::CurDir => continue,
            std::path::Component::Normal(segment) => {
                let text = segment.to_string_lossy();
                if text
                    .chars()
                    .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
                    || text.ends_with(['.', ' '])
                {
                    return Err("安装路径包含无效字符，请检查后重试".into());
                }
                has_normal = true;
                normalized.push(segment);
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    if !has_normal || normalized.parent().is_none() {
        return Err("请选择完整的安装目录，不能直接安装到磁盘根目录".into());
    }
    Ok(normalized)
}

fn validate_destination_filesystem(path: &std::path::Path) -> Result<(), String> {
    let Some(existing) = path.ancestors().find(|candidate| candidate.exists()) else {
        return Err("找不到目标磁盘或根路径，请检查安装位置".into());
    };
    if !existing.is_dir() {
        return Err("安装路径与已有文件冲突，请更换安装目录".into());
    }
    Ok(())
}
fn log_line(path: &std::path::Path, message: &str) {
    use std::io::Write;
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(
            file,
            "{} {message}",
            chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        );
    }
}
#[tauri::command]
fn installer_status(state: tauri::State<'_, Installer>) -> Status {
    state.status.lock().unwrap().clone()
}

#[tauri::command]
fn installer_begin(
    state: tauri::State<'_, Installer>,
    destination: String,
    shortcut: bool,
) -> Result<(), String> {
    let destination = valid_destination(&destination)?;
    validate_destination_filesystem(&destination)?;
    let status = state.status.clone();
    let mut snapshot = status.lock().unwrap();
    if snapshot.busy {
        return Err("安装正在进行".into());
    }
    if snapshot.phase == "success" {
        return Err("安装已完成".into());
    }
    if snapshot.update && destination != PathBuf::from(&snapshot.destination) {
        return Err("更新时不能更改安装位置".into());
    }
    snapshot.busy = true;
    snapshot.phase = "installing".into();
    snapshot.stage = "prepare".into();
    snapshot.error.clear();
    snapshot.destination = destination.to_string_lossy().into_owned();
    let update = snapshot.update;
    drop(snapshot);
    let setup = state.setup.clone();
    let log = state.log.clone();
    let progress = state.progress.clone();
    std::thread::spawn(move || {
        let result = (|| -> Result<(), String> {
            let _ = std::fs::remove_file(&progress);
            log_line(
                &log,
                &format!(
                    "Starting installer; update={update}; destination={}",
                    destination.display()
                ),
            );
            let mut command = std::process::Command::new(&setup);
            command.args(["/S", "/AAW-INNER"]);
            if update {
                command.arg("/UPDATE");
            }
            if !shortcut {
                command.arg("/NS");
            }
            // NSIS requires /D last and unquoted, including paths with spaces.
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.raw_arg(format!("/D={}", destination.display()));
                command.creation_flags(0x0800_0000);
            }
            #[cfg(not(windows))]
            command.arg(format!("/D={}", destination.display()));
            command.env("AAW_INSTALL_PROGRESS", &progress);
            let mut child = command.spawn().map_err(|e| format!("无法启动安装：{e}"))?;
            loop {
                if let Ok(stage) = std::fs::read_to_string(&progress) {
                    let stage = stage.trim();
                    if stage.starts_with("close-failed:")
                        || matches!(
                            stage,
                            "prepare"
                                | "runtime"
                                | "files"
                                | "register"
                                | "shortcuts"
                                | "complete"
                                | "blocked"
                                | "checking-running"
                                | "waiting-close"
                                | "cancelled-running"
                        )
                    {
                        let mut snapshot = status.lock().unwrap();
                        if snapshot.stage != stage {
                            log_line(&log, &format!("Installation stage: {stage}"));
                            snapshot.stage = stage.into();
                        }
                    }
                }
                if let Some(exit) = child.try_wait().map_err(|e| e.to_string())? {
                    log_line(&log, &format!("Installer exit code: {exit}"));
                    if !exit.success() {
                        let stage = std::fs::read_to_string(&progress).unwrap_or_default();
                        log_line(&log, &format!("Failed backend stage: {}", stage.trim()));
                        if let Some(detail) = stage.trim().strip_prefix("file-error:") {
                            let mut fields = detail.splitn(3, ':');
                            if let (Some(action), Some(code), Some(path)) =
                                (fields.next(), fields.next(), fields.next())
                            {
                                return Err(match (action, code) {
                                    ("check", "32" | "33" | "1224") => {
                                        format!("文件 {path} 正被占用。请关闭使用它的程序后重试。")
                                    }
                                    ("check", "5") => format!(
                                        "无法替换 {path}。请关闭相关程序并检查写入权限后重试。"
                                    ),
                                    ("unpack", _) => {
                                        format!("无法解压安装组件 {path}。请检查剩余空间后重试。")
                                    }
                                    ("mkdir", _) => {
                                        format!("无法创建目录 {path}。请检查安装位置和权限后重试。")
                                    }
                                    _ => format!(
                                        "无法写入 {path}。请检查文件占用、权限和剩余空间后重试。"
                                    ),
                                });
                            }
                        }
                        if stage.trim() == "cancelled-running" {
                            return Err(
                                "已取消安装，未替换应用文件。关闭 AAW Desktop 后可重试。".into()
                            );
                        }
                        if stage.starts_with("probe-error:") {
                            return Err("无法检查运行进程，安装已停止。请查看日志后重试。".into());
                        }
                        if stage.starts_with("close-failed:") {
                            return Err("未能关闭 AAW Desktop，请手动退出后重试。".into());
                        }
                        return Err(format!(
                            "安装未完成（退出码 {}），请查看日志后重试。",
                            exit.code().unwrap_or(-1)
                        ));
                    }
                    if !destination.join("desktop.exe").is_file() {
                        return Err("未找到安装后的应用，请重试。".into());
                    }
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        })();
        let _ = std::fs::remove_file(&progress);
        let mut snapshot = status.lock().unwrap();
        snapshot.busy = false;
        match result {
            Ok(()) => {
                snapshot.phase = "success".into();
                snapshot.stage = "complete".into();
            }
            Err(error) => {
                log_line(&log, &error);
                snapshot.phase = "failure".into();
                snapshot.error = error;
            }
        }
    });
    Ok(())
}

#[tauri::command]
fn installer_logs(state: tauri::State<'_, Installer>) -> Result<(), String> {
    std::process::Command::new("notepad.exe")
        .arg(&state.log)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}
#[tauri::command]
async fn installer_pick_directory(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Installer>,
    current: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    {
        let snapshot = state.status.lock().unwrap();
        if snapshot.busy || snapshot.update {
            return Err("当前不能修改安装位置".into());
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let current = PathBuf::from(current.trim());
        let mut picker = app
            .dialog()
            .file()
            .set_title("选择 AAW Desktop 安装位置")
            .set_parent(&window);
        if let Some(directory) = current
            .ancestors()
            .find(|directory| directory.is_absolute() && directory.is_dir())
        {
            picker = picker.set_directory(directory);
        }
        picker
            .blocking_pick_folder()
            .map(|path| {
                let path = path.into_path().map_err(|e| e.to_string())?;
                let destination = valid_destination(&path.to_string_lossy())?;
                Ok(destination.to_string_lossy().into_owned())
            })
            .transpose()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn installer_return_to_options(state: tauri::State<'_, Installer>) -> Result<(), String> {
    let mut snapshot = state.status.lock().unwrap();
    if snapshot.update || snapshot.busy || snapshot.phase != "failure" {
        return Err("当前不能修改安装选项".into());
    }
    snapshot.phase = "ready".into();
    snapshot.stage = "prepare".into();
    snapshot.error.clear();
    Ok(())
}

#[tauri::command]
fn installer_window(window: tauri::WebviewWindow, action: String) -> Result<(), String> {
    match action.as_str() {
        "minimize" => window.minimize().map_err(|e| e.to_string()),
        "drag" => window.start_dragging().map_err(|e| e.to_string()),
        _ => Err("不支持的窗口操作".into()),
    }
}

#[tauri::command]
fn installer_close(
    app: tauri::AppHandle,
    state: tauri::State<'_, Installer>,
    launch: bool,
) -> Result<(), String> {
    let snapshot = state.status.lock().unwrap();
    if snapshot.busy {
        return Err("安装期间不能关闭窗口".into());
    }
    let success = snapshot.phase == "success";
    if launch {
        if !success || snapshot.update {
            return Err("当前不能启动应用".into());
        }
        std::process::Command::new(PathBuf::from(&snapshot.destination).join("desktop.exe"))
            .current_dir(&snapshot.destination)
            .spawn()
            .map_err(|e| format!("启动失败：{e}"))?;
    }
    let code = if success { 0 } else { 1 };
    drop(snapshot);
    app.exit(code);
    Ok(())
}

pub fn run(mut context: tauri::Context<tauri::Wry>) {
    let Some(setup) = argument("--setup")
        .map(PathBuf::from)
        .filter(|p| p.is_file())
    else {
        std::process::exit(1)
    };
    let Some(destination) = argument("--destination").and_then(|p| valid_destination(&p).ok())
    else {
        std::process::exit(1)
    };
    let update = std::env::args().any(|a| a == "--update");
    crate::register_version(&context);
    let identifier = &context.config().identifier;
    let directory = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(identifier)
        .join("updates");
    if std::fs::create_dir_all(&directory).is_err() {
        std::process::exit(1);
    }
    let state = Installer {
        setup,
        log: directory.join("setup-shell.log"),
        progress: directory.join(format!("install-{}.status", std::process::id())),
        status: Arc::new(Mutex::new(Status {
            phase: "ready".into(),
            stage: "prepare".into(),
            busy: false,
            error: String::new(),
            destination: destination.to_string_lossy().into_owned(),
            version: crate::desktop_version().into(),
            update,
        })),
    };
    let installer_identifier = format!("{identifier}.installer");
    context.set_assets(Box::new(InstallerAssets));
    context.config_mut().app.windows.clear();
    context.config_mut().build.dev_url = None;
    context.config_mut().identifier = installer_identifier;
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            installer_status,
            installer_begin,
            installer_logs,
            installer_close,
            installer_pick_directory,
            installer_return_to_options,
            installer_window
        ])
        .setup(|app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "installer",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("AAW Desktop 安装与更新")
            .decorations(false)
            .inner_size(920.0, 470.0)
            .min_inner_size(760.0, 440.0)
            .resizable(false)
            .center()
            .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let state = window.state::<Installer>();
                let snapshot = state.status.lock().unwrap();
                if !snapshot.busy {
                    let code = if snapshot.phase == "success" { 0 } else { 1 };
                    drop(snapshot);
                    window.app_handle().exit(code);
                }
            }
        })
        .run(context)
        .expect("installer UI failed");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn blocked_update_reports_the_file_and_retry_advice_in_status_and_log() {
        let error = run_failed_update(r"file-error:check:32:agent-browser\agent-browser.exe");
        assert!(
            error.contains("agent-browser.exe") && error.contains("占用"),
            "{error}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn unpack_failure_explains_which_component_could_not_be_extracted() {
        let error = run_failed_update("file-error:unpack:2:components.exe");
        assert!(
            error.contains("解压") && error.contains("components.exe"),
            "{error}"
        );
    }

    #[cfg(windows)]
    fn run_failed_update(stage: &str) -> String {
        let dir = tempfile::tempdir().unwrap();
        let setup = dir.path().join("setup.cmd");
        // 模拟内层 NSIS 的进程协议，输入来自安装脚本集成测试。
        std::fs::write(
            &setup,
            format!("@echo off\r\n> \"%AAW_INSTALL_PROGRESS%\" echo {stage}\r\nexit /b 2\r\n"),
        )
        .unwrap();
        let log = dir.path().join("setup-shell.log");
        let destination = dir.path().join("AAW Desktop").display().to_string();
        let app = tauri::test::mock_app();
        app.manage(Installer {
            setup,
            log: log.clone(),
            progress: dir.path().join("install.status"),
            status: Arc::new(Mutex::new(Status {
                phase: "ready".into(),
                stage: "prepare".into(),
                busy: false,
                error: String::new(),
                destination: destination.clone(),
                version: "1.0.0".into(),
                update: true,
            })),
        });

        installer_begin(app.state(), destination, false).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while installer_status(app.state()).busy {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let status = installer_status(app.state());
        assert_eq!(status.phase, "failure");
        assert!(status.error.contains("重试"), "{}", status.error);
        let log = std::fs::read_to_string(log).unwrap();
        assert!(log.contains(stage) && log.contains(&status.error));
        status.error
    }

    #[test]
    fn rejects_destination_argument_injection() {
        for invalid in [
            "",
            "   ",
            "relative",
            "C:\\Apps\" /S",
            "C:\\Apps\n/UPDATE",
            "C:\\Apps\\..\\Evil",
            "C:\\Apps\\bad<name>",
            "C:\\Apps\\bad|name",
            "C:\\Apps\\bad*name",
            "C:\\Apps\\trailing.",
        ] {
            assert!(valid_destination(invalid).is_err(), "should reject {invalid:?}");
        }
        #[cfg(windows)]
        {
            assert_eq!(
                valid_destination("  C:\\Program Files\\AAW Desktop\\  ").unwrap(),
                PathBuf::from(r"C:\Program Files\AAW Desktop")
            );
            assert_eq!(
                valid_destination(r"\\?\D:\Custom\NewSub\AAW Desktop").unwrap(),
                PathBuf::from(r"D:\Custom\NewSub\AAW Desktop")
            );
            assert!(valid_destination("C:\\").is_err());
        }
    }

    #[test]
    fn filesystem_validation_allows_nested_missing_dirs_and_rejects_file_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("new-parent").join("nested").join("AAW Desktop");
        assert!(validate_destination_filesystem(&nested).is_ok());

        let file = dir.path().join("occupied.txt");
        std::fs::write(&file, b"busy").unwrap();
        assert!(validate_destination_filesystem(&file).is_err());
        assert!(validate_destination_filesystem(&file.join("AAW Desktop")).is_err());
    }
}
