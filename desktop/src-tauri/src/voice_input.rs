use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use tauri::{ipc::Channel, Manager, WebviewWindow};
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
pub fn close(label: Option<&str>) {
    let mut slot = WORKER.lock().unwrap();
    if slot
        .as_ref()
        .is_some_and(|w| label.is_none_or(|l| w.owner == l))
    {
        slot.take();
    }
}
fn command(window: &WebviewWindow) -> Result<Command, String> {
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
#[tauri::command]
pub async fn voice_devices(window: WebviewWindow) -> Result<Value, String> {
    let mut cmd = command(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = cmd.arg("--devices").output().map_err(|_| "resource")?;
        serde_json::from_slice(&out.stdout).map_err(|_| "resource".to_string())
    })
    .await
    .map_err(|_| "device")?
}
#[tauri::command]
pub fn voice_control(window: WebviewWindow, op: String, task: String) -> Result<(), String> {
    let mut slot = WORKER.lock().unwrap();
    if op == "idle" {
        return if slot.as_ref().is_some_and(|w| !w.task.is_empty()) {
            Err("occupied".into())
        } else {
            Ok(())
        };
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
pub fn voice_start(
    window: WebviewWindow,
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
    if slot.as_ref().is_some_and(|w| !w.task.is_empty()) {
        return Err("occupied".into());
    }
    if slot
        .as_mut()
        .is_some_and(|w| !matches!(w.child.try_wait(), Ok(None)))
    {
        slot.take();
    }
    if slot.is_none() {
        let child = command(&window)?
            .arg("--serve")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|_| "resource")?;
        *slot = Some(Worker {
            child,
            owner: String::new(),
            task: String::new(),
            epoch: 0,
        });
    }
    let w = slot.as_mut().unwrap();
    let mut out = w.child.stdout.take().ok_or("occupied")?;
    if writeln!(w.child.stdin.as_mut().unwrap(), "{options}").is_err() {
        slot.take();
        return Err("crash".into());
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
                let _ = voice_control(watcher, "stop".into(), watched_task);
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
                if idle == 0 || v["kind"] == "error" {
                    slot.take();
                }
                drop(slot);
                let _ = events.send(v);
                if idle > 0 {
                    std::thread::sleep(Duration::from_secs(idle.min(300) as u64));
                    let mut slot = WORKER.lock().unwrap();
                    if slot.as_ref().is_some_and(|w| {
                        w.child.id() == pid && w.epoch == epoch && w.task.is_empty()
                    }) {
                        slot.take();
                    }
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
            slot.take();
            let _ = events.send(json!({"task":task,"draft":draft,"kind":"error","code":"crash"}));
        }
    });
    Ok(())
}
