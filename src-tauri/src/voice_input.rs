use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use crate::caller_window::CallerWindow;
use tauri::{ipc::Channel, Manager, Window};
// A secure desktop (including the lock screen) is inaccessible to this process.
#[cfg(windows)]
fn input_available() -> bool {
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS,
    };
    // SAFETY: no borrowed pointers; each acquired desktop is closed exactly once.
    unsafe {
        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desktop.is_null() {
            return false;
        }
        CloseDesktop(desktop);
        true
    }
}
#[cfg(not(windows))]
fn input_available() -> bool {
    true
}

struct Worker {
    model_dir: std::path::PathBuf,
    child: Child,
    owner: String,
    task: String,
    epoch: u64,
}
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
static WORKER: Mutex<Option<Worker>> = Mutex::new(None);
pub(crate) fn check_update_idle() -> Result<(), String> {
    require_idle(&mut WORKER.lock().unwrap())
        .map_err(|_| "正在使用语音，请结束听写后再安装".to_string())
}

pub fn close(label: Option<&str>) {
    let mut slot = WORKER.lock().unwrap();
    if slot
        .as_ref()
        .is_some_and(|w| label.is_none_or(|l| w.owner == l))
    {
        slot.take();
    }
}
fn command(window: &Window) -> Result<Command, String> {
    if !cfg!(all(
        windows,
        target_arch = "x86_64",
        feature = "full-offline"
    )) {
        return Err("unsupported".into());
    }
    let root = window
        .path()
        .resource_dir()
        .map_err(|_| "resource")?
        .join("voice-input");
    let mut cmd = Command::new(root.join("aaw-voice.exe"));
    cmd.current_dir(root)
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    Ok(cmd)
}
fn spawn_error(stage: &str, e: std::io::Error) -> String {
    let kind = match e.kind() {
        std::io::ErrorKind::NotFound => "resource",
        std::io::ErrorKind::PermissionDenied => "denied",
        _ => "process",
    };
    format!("{kind}:{stage}:{}", e.raw_os_error().unwrap_or(0))
}

fn spawn_worker(window: &Window) -> Result<Worker, String> {
    let mut cmd = command(window)?;
    if crate::desktop_update::resources::prepare(&mut cmd).is_err() {
        cmd = command(window)?;
        cmd.env_remove("AAW_DICTIONARY");
    }
    let child = cmd
        .arg("--serve")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| spawn_error("start_spawn", e))?;
    Ok(Worker {
        model_dir: cmd.get_current_dir().ok_or("resource")?.to_owned(),
        child,
        owner: window.label().into(),
        task: String::new(),
        epoch: 0,
    })
}

fn require_idle(slot: &mut Option<Worker>) -> Result<(), String> {
    if let Some(w) = slot {
        // An active reader owns the terminal event, even if its child just exited.
        if !w.task.is_empty() {
            return Err("occupied".into());
        }
        if !matches!(w.child.try_wait(), Ok(None)) {
            slot.take();
        }
    }
    Ok(())
}

fn expire(pid: u32, epoch: u64, seconds: u64) {
    std::thread::sleep(Duration::from_secs(seconds));
    let mut slot = WORKER.lock().unwrap();
    if slot
        .as_ref()
        .is_some_and(|w| w.child.id() == pid && w.epoch == epoch && w.task.is_empty())
    {
        slot.take();
    }
}

#[tauri::command]
pub async fn voice_devices(window: CallerWindow) -> Result<Value, String> {
    let mut cmd = command(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = cmd
            .arg("--devices")
            .output()
            .map_err(|e| spawn_error("devices_spawn", e))?;
        if !out.status.success() {
            return Err(format!(
                "process:devices_exit:{}",
                out.status.code().unwrap_or(-1) as u32
            ));
        }
        serde_json::from_slice::<Value>(&out.stdout)
            .ok()
            .filter(|v| {
                v.as_array().is_some_and(|a| {
                    a.iter()
                        .all(|d| d["id"].is_number() && d["name"].is_string())
                })
            })
            .ok_or_else(|| "communication:devices_decode".to_string())
    })
    .await
    .map_err(|_| "device")?
}
#[tauri::command]
pub async fn voice_control(window: CallerWindow, op: String, task: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || control_worker(window.clone(), op, task))
        .await
        .map_err(|_| "process")?
}
fn control_worker(window: Window, op: String, task: String) -> Result<(), String> {
    let mut slot = WORKER.lock().unwrap();
    if op == "idle" || op == "restart" {
        require_idle(&mut slot)?;
        if op == "restart" {
            slot.take();
            let worker = spawn_worker(&window)?;
            let pid = worker.child.id();
            *slot = Some(worker);
            // The new worker waits on stdin without opening the microphone.
            std::thread::spawn(move || expire(pid, 0, 60));
        }
        return Ok(());
    }
    #[cfg(windows)]
    if op == "permission" {
        return Command::new("explorer.exe")
            .arg("ms-settings:privacy-microphone")
            .spawn()
            .map(|_| ())
            .map_err(|_| "permission".into());
    }
    let w = slot.as_mut().ok_or("inactive")?;
    if op == "shutdown" && w.task.is_empty() {
        slot.take();
        return Ok(());
    }
    if w.owner != window.label() || w.task != task {
        return Err("inactive".into());
    }
    if op == "cancel" || op == "shutdown" {
        slot.take();
        return Ok(());
    }
    if op != "stop" {
        return Err("invalid".into());
    }
    writeln!(
        w.child.stdin.as_mut().ok_or("closed")?,
        "{}",
        json!({"op":"stop"})
    )
    .map_err(|_| "closed".into())
}
#[tauri::command]
pub async fn voice_start(
    window: CallerWindow,
    options: Value,
    events: Channel<Value>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || start_worker(window.clone(), options, events))
        .await
        .map_err(|_| "process")?
}
fn start_worker(
    window: Window,
    mut options: Value,
    events: Channel<Value>,
) -> Result<(), String> {
    let task = options["task"]
        .as_str()
        .filter(|t| !t.is_empty())
        .ok_or("invalid")?
        .to_owned();
    let draft = options["draft"].clone();
    let idle = options["idle"].as_i64().unwrap_or(60);
    if !options.is_object() || options.to_string().len() > 524288 {
        return Err("invalid".into());
    }
    if !input_available() {
        return Err("locked".into());
    }
    options["op"] = json!("start");
    let mut slot = WORKER.lock().unwrap();
    require_idle(&mut slot)?;
    if slot.is_none() {
        *slot = Some(spawn_worker(&window)?);
    }
    let w = slot.as_mut().unwrap();
    let mut out = w.child.stdout.take().ok_or("occupied")?;
    if let Err(e) = writeln!(w.child.stdin.as_mut().unwrap(), "{options}") {
        slot.take();
        return Err(format!(
            "communication:start_write:{}",
            e.raw_os_error().unwrap_or(0)
        ));
    }
    w.task = task.clone();
    w.owner = window.label().into();
    w.epoch += 1;
    let epoch = w.epoch;
    let pid = w.child.id();
    std::thread::spawn(move || {
        // Check privacy independently of audio delivery, including cold start.
        let watcher = window.clone();
        let watched_task = task.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(250));
            if !WORKER
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|w| w.task == watched_task && w.child.id() == pid && w.epoch == epoch)
            {
                break;
            }
            if !input_available()
                || !watcher.is_visible().unwrap_or(false)
                || watcher.is_minimized().unwrap_or(true)
            {
                let _ = control_worker(watcher, "stop".into(), watched_task);
                break;
            }
        });
        let mut reader = BufReader::new(&mut out);
        loop {
            let mut line = String::new();
            if !matches!(reader.read_line(&mut line),Ok(n) if n>0) {
                break;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                break;
            };
            if v["task"] != task {
                continue;
            }
            if v["kind"] == "done" || v["kind"] == "error" {
                let mut slot = WORKER.lock().unwrap();
                let Some(w) = slot
                    .as_mut()
                    .filter(|w| w.task == task && w.child.id() == pid)
                else {
                    return;
                };
                w.task.clear();
                w.child.stdout = Some(out);
                let slot_is_reusable = idle != 0 && v["kind"] == "done";
                if !slot_is_reusable {
                    slot.take();
                }
                drop(slot);
                let _ = events.send(v);
                if idle > 0 && slot_is_reusable {
                    expire(pid, epoch, idle.min(300) as u64);
                }
                return;
            }
            if events.send(v).is_err() {
                break;
            }
        }
        let mut slot = WORKER.lock().unwrap();
        if slot
            .as_ref()
            .is_some_and(|w| w.child.id() == pid && w.task == task)
        {
            let model_dir = slot.as_ref().unwrap().model_dir.clone();
            let code = slot
                .take()
                .and_then(|mut w| w.child.try_wait().ok().flatten())
                .and_then(|status| status.code())
                .map(|n| format!("crash:worker_exit:{}", n as u32))
                .unwrap_or_else(|| "communication:worker_read".into());
            drop(slot);
            if code.starts_with("crash:") {
                crate::desktop_update::resources::worker_failed(&model_dir);
            }
            let _ = events.send(json!({"task":task,"draft":draft,"kind":"error","code":code}));
        }
    });
    Ok(())
}
#[cfg(test)]
mod recovery_tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn distinguishes_spawn_failures_without_paths() {
        for (code, kind) in [(2, "resource"), (5, "denied"), (1450, "process")] {
            assert_eq!(
                spawn_error("start_spawn", std::io::Error::from_raw_os_error(code)),
                format!("{kind}:start_spawn:{code}")
            );
        }
    }
}
