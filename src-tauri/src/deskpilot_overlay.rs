use tauri::{
    AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const OVERLAY_PAGE: &str = "deskpilot-overlay.html";
const OVERLAY_WINDOW_PREFIX: &str = "deskpilot-overlay-";
const HOTKEY_ID: i32 = 0xD551;
const WM_QUIT: u32 = 0x0012;
const WM_HOTKEY: u32 = 0x0312;
const MOD_NOREPEAT: u32 = 0x4000;

fn encode_component(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

pub fn overlay_url(session_id: &str, paused: bool, x: i32, y: i32) -> String {
    format!(
        "{OVERLAY_PAGE}?session={}&paused={}&x={x}&y={y}",
        encode_component(session_id),
        if paused { "true" } else { "false" }
    )
}

pub fn is_escape_key(virtual_key: u32) -> bool {
    virtual_key == 0x1b
}

pub fn is_overlay_window(label: &str) -> bool {
    label.starts_with(OVERLAY_WINDOW_PREFIX)
}

#[cfg(windows)]
pub fn cursor_position() -> Result<(i32, i32), String> {
    let mut point = windows_sys::Win32::Foundation::POINT::default();
    let succeeded =
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut point) };
    if succeeded == 0 {
        return Err("无法读取鼠标位置".into());
    }
    Ok((point.x, point.y))
}

#[cfg(not(windows))]
pub fn cursor_position() -> Result<(i32, i32), String> {
    Err("鼠标位置读取仅支持 Windows".into())
}

#[tauri::command]
pub fn deskpilot_cursor_position() -> Result<(i32, i32), String> {
    cursor_position()
}

#[derive(Clone)]
pub struct OverlayMonitor {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

struct EscapeThread {
    id: u32,
    handle: std::thread::JoinHandle<()>,
}

impl EscapeThread {
    fn stop(self) {
        #[cfg(windows)]
        unsafe {
            let _ = windows_sys::Win32::UI::WindowsAndMessaging::PostThreadMessageW(
                self.id, WM_QUIT, 0, 0,
            );
        }
        let _ = self.handle.join();
    }
}

#[cfg(windows)]
fn start_escape_listener<R: Runtime>(
    app: &AppHandle<R>,
    session_id: &str,
) -> Result<EscapeThread, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let app = app.clone();
    let session_id = session_id.to_string();
    let handle = std::thread::spawn(move || {
        let thread_id = unsafe { windows_sys::Win32::System::Threading::GetCurrentThreadId() };
        let registered = unsafe {
            windows::Win32::UI::Input::KeyboardAndMouse::RegisterHotKey(
                None,
                HOTKEY_ID,
                windows::Win32::UI::Input::KeyboardAndMouse::HOT_KEY_MODIFIERS(MOD_NOREPEAT),
                0x1b,
            )
        };
        if registered.is_err() {
            let _ = sender.send((false, thread_id));
            return;
        }
        let _ = sender.send((true, thread_id));
        let mut message = windows_sys::Win32::UI::WindowsAndMessaging::MSG::default();
        loop {
            let result = unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::GetMessageW(
                    &mut message,
                    std::ptr::null_mut(),
                    0,
                    0,
                )
            };
            if result <= 0 {
                break;
            }
            if message.message == WM_HOTKEY {
                let _ = app.emit("deskpilot://escape", session_id.clone());
            }
        }
        unsafe {
            let _ = windows::Win32::UI::Input::KeyboardAndMouse::UnregisterHotKey(None, HOTKEY_ID);
        }
    });
    let (registered, id) = receiver
        .recv()
        .map_err(|_| "Esc 注册线程退出".to_string())?;
    if !registered {
        let _ = handle.join();
        return Err("Esc 全局热键注册失败，可能被其他程序占用".into());
    }
    Ok(EscapeThread { id, handle })
}

#[cfg(windows)]
struct SystemCursorGuard<R: Runtime> {
    previous: isize,
    #[cfg_attr(not(test), allow(dead_code))]
    current: isize,
    stop: isize,
    child: std::process::Child,
    app: AppHandle<R>,
}

#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
const STANDARD_CURSOR_IDS: &[u32] = &[
    32512, 32513, 32514, 32515, 32516, 32640, 32641, 32642, 32643, 32644, 32645, 32646, 32648,
    32649, 32650, 32651,
];

#[cfg(windows)]
fn restore_cursor_configuration() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        LoadCursorW, SetCursor, SystemParametersInfoW,
    };
    unsafe {
        SystemParametersInfoW(0x57, 0, std::ptr::null_mut(), 0);
        SetCursor(LoadCursorW(std::ptr::null_mut(), 32512 as *const u16));
    }
}

#[cfg(windows)]
fn cursor_guardian_exe<R: Runtime>(app: &AppHandle<R>) -> std::path::PathBuf {
    if let Some(path) = std::env::var_os("AAW_DESKPILOT_CURSOR_GUARDIAN_EXE") {
        return path.into();
    }
    #[cfg(test)]
    {
        let bundled = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../services/deskpilot/deskpilot.exe");
        if bundled.is_file() {
            return bundled;
        }
    }
    crate::deskpilot::sidecar_exe(app)
}

#[cfg(windows)]
fn wide_event_name(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
impl<R: Runtime> SystemCursorGuard<R> {
    #[cfg(test)]
    fn hide(app: &AppHandle<R>) -> Result<Self, String> {
        if std::env::var_os("AAW_DESKPILOT_ALLOW_CURSOR_TEST").is_some() {
            return Self::hide_real(app);
        }
        let previous = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursor() } as isize;
        let child = std::process::Command::new("cmd")
            .args(["/c", "exit"])
            .spawn()
            .map_err(|error| format!("创建光标测试桩失败: {error}"))?;
        Ok(Self {
            previous,
            current: previous,
            stop: 0,
            child,
            app: app.clone(),
        })
    }

    #[cfg(not(test))]
    fn hide(app: &AppHandle<R>) -> Result<Self, String> {
        Self::hide_real(app)
    }

    fn hide_real(app: &AppHandle<R>) -> Result<Self, String> {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows_sys::Win32::System::Threading::{
            CreateEventW, OpenProcess, PROCESS_SYNCHRONIZE, WaitForMultipleObjects,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::GetCursor;

        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let ready_name = format!("Local\\AAWDeskPilotCursorReady-{suffix}");
        let stop_name = format!("Local\\AAWDeskPilotCursorStop-{suffix}");
        let ready_wide = wide_event_name(&ready_name);
        let stop_wide = wide_event_name(&stop_name);
        let (ready, stop) = unsafe {
            (
                CreateEventW(std::ptr::null(), 1, 0, ready_wide.as_ptr()),
                CreateEventW(std::ptr::null(), 1, 0, stop_wide.as_ptr()),
            )
        };
        if ready.is_null() || stop.is_null() {
            unsafe {
                if !ready.is_null() {
                    CloseHandle(ready);
                }
                if !stop.is_null() {
                    CloseHandle(stop);
                }
            }
            return Err("创建光标守护事件失败".into());
        }
        let previous = unsafe { GetCursor() } as isize;
        let mut child = match Command::new(cursor_guardian_exe(app))
            .arg("--cursor-guardian")
            .arg(std::process::id().to_string())
            .arg(&ready_name)
            .arg(&stop_name)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x00000008)
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                unsafe {
                    CloseHandle(ready);
                    CloseHandle(stop);
                }
                return Err(format!("启动独立光标守护失败: {error}"));
            }
        };
        let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, child.id()) };
        if process.is_null() {
            let _ = child.kill();
            let _ = child.wait();
            unsafe {
                CloseHandle(ready);
                CloseHandle(stop);
            }
            return Err("打开光标守护进程句柄失败".into());
        }
        let handles = [ready, process];
        let wait = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, 3000) };
        unsafe {
            CloseHandle(ready);
            CloseHandle(process);
        }
        if wait != WAIT_OBJECT_0 {
            let _ = child.kill();
            let _ = child.wait();
            unsafe { CloseHandle(stop) };
            restore_cursor_configuration();
            return if wait == WAIT_OBJECT_0 + 1 {
                Err("光标守护在就绪前退出，可能是不支持守护命令的旧 sidecar".into())
            } else {
                Err("等待光标守护就绪超时".into())
            };
        }
        let current = unsafe { GetCursor() } as isize;
        Ok(Self {
            previous,
            current,
            stop: stop as isize,
            child,
            app: app.clone(),
        })
    }
}

#[cfg(windows)]
impl<R: Runtime> Drop for SystemCursorGuard<R> {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0, WAIT_TIMEOUT};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SYNCHRONIZE, SetEvent, WaitForSingleObject,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::SetCursor;

        let mut restored = false;
        unsafe {
            if SetEvent(self.stop as _) != 0 {
                let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, self.child.id());
                if !process.is_null() {
                    let wait = WaitForSingleObject(process, 3000);
                    CloseHandle(process);
                    if wait == WAIT_OBJECT_0 {
                        restored = self
                            .child
                            .try_wait()
                            .ok()
                            .flatten()
                            .is_some_and(|status| status.success());
                    } else if wait == WAIT_TIMEOUT {
                        let _ = self.child.kill();
                    }
                }
            }
            if !restored && self.child.try_wait().ok().flatten().is_none() {
                let _ = self.child.kill();
            }
            let _ = self.child.wait();
            CloseHandle(self.stop as _);
            if !restored {
                restore_cursor_configuration();
            }
        }
        let previous = self.previous;
        let _ = self.app.run_on_main_thread(move || unsafe {
            if restored {
                SetCursor(previous as _);
            }
        });
    }
}

#[cfg(not(windows))]
struct SystemCursorGuard<R: Runtime> {
    _marker: std::marker::PhantomData<fn() -> R>,
}

#[cfg(not(windows))]
impl<R: Runtime> SystemCursorGuard<R> {
    fn hide(_app: &AppHandle<R>) -> Result<Self, String> {
        Ok(Self {
            _marker: std::marker::PhantomData,
        })
    }
}

#[cfg(not(windows))]
impl<R: Runtime> Drop for SystemCursorGuard<R> {
    fn drop(&mut self) {}
}

pub struct OverlayWindows<R: Runtime> {
    windows: Vec<WebviewWindow<R>>,
    escape: Option<EscapeThread>,
    generation: u64,
    mode: crate::deskpilot::ControlMode,
    system_cursor: Option<SystemCursorGuard<R>>,
}

impl<R: Runtime> Default for OverlayWindows<R> {
    fn default() -> Self {
        Self {
            windows: Vec::new(),
            escape: None,
            generation: 0,
            mode: crate::deskpilot::ControlMode::Structured,
            system_cursor: None,
        }
    }
}

#[cfg(all(windows, not(test)))]
fn exclude_from_capture<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let succeeded = unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::SetWindowDisplayAffinity(
            hwnd.0 as _,
            windows_sys::Win32::UI::WindowsAndMessaging::WDA_EXCLUDEFROMCAPTURE,
        )
    };
    if succeeded == 0 {
        return Err(format!(
            "设置提示窗截图排除失败: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(any(not(windows), test))]
fn exclude_from_capture<R: Runtime>(_window: &WebviewWindow<R>) -> Result<(), String> {
    Ok(())
}

impl<R: Runtime> OverlayWindows<R> {
    pub fn show(
        &mut self,
        app: &AppHandle<R>,
        session_id: &str,
        paused: bool,
    ) -> Result<(), String> {
        self.show_mode(
            app,
            session_id,
            paused,
            crate::deskpilot::ControlMode::Physical,
        )
    }

    pub fn show_mode(
        &mut self,
        app: &AppHandle<R>,
        session_id: &str,
        paused: bool,
        mode: crate::deskpilot::ControlMode,
    ) -> Result<(), String> {
        if paused {
            self.hide();
            return Ok(());
        }
        if self.mode == mode && !self.windows.is_empty() {
            return Ok(());
        }
        self.hide();
        #[cfg(not(test))]
        let monitors = app
            .available_monitors()
            .map_err(|error| format!("读取显示器失败: {error}"))?
            .into_iter()
            .map(|monitor| {
                let position = monitor.position();
                let size = monitor.size();
                OverlayMonitor {
                    x: position.x,
                    y: position.y,
                    width: size.width,
                    height: size.height,
                }
            })
            .collect();
        #[cfg(test)]
        let monitors = vec![OverlayMonitor {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        self.show_with_mode_and_monitors(app, session_id, paused, mode, monitors)?;
        self.mode = mode;
        #[cfg(windows)]
        match start_escape_listener(app, session_id) {
            Ok(escape) => {
                #[cfg(test)]
                if mode == crate::deskpilot::ControlMode::Structured {
                    escape.stop();
                    return Ok(());
                }
                self.escape = Some(escape);
            }
            Err(error) => {
                self.hide();
                return Err(error);
            }
        }
        Ok(())
    }

    pub fn show_with_monitors(
        &mut self,
        app: &AppHandle<R>,
        session_id: &str,
        paused: bool,
        monitors: Vec<OverlayMonitor>,
    ) -> Result<(), String> {
        self.show_with_mode_and_monitors(
            app,
            session_id,
            paused,
            crate::deskpilot::ControlMode::Physical,
            monitors,
        )
    }

    fn show_with_mode_and_monitors(
        &mut self,
        app: &AppHandle<R>,
        session_id: &str,
        paused: bool,
        mode: crate::deskpilot::ControlMode,
        monitors: Vec<OverlayMonitor>,
    ) -> Result<(), String> {
        if paused {
            self.hide();
            return Ok(());
        }
        if monitors.is_empty() {
            self.hide();
            return Err("没有可用显示器，拒绝物理接管".into());
        }
        self.hide();
        if mode == crate::deskpilot::ControlMode::Physical {
            self.system_cursor = Some(SystemCursorGuard::hide(app)?);
        }
        self.generation = self.generation.wrapping_add(1);
        let generation = self.generation;
        for (index, monitor) in monitors.into_iter().enumerate() {
            if !paused {
                let frame = WebviewWindowBuilder::new(
                    app,
                    format!("deskpilot-overlay-{generation}-frame-{index}"),
                    WebviewUrl::App(
                        format!(
                            "{}&part=frame&mode={mode:?}",
                            overlay_url(session_id, false, monitor.x, monitor.y)
                        )
                        .into(),
                    ),
                )
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .focused(false)
                .resizable(false)
                .shadow(false)
                .position(monitor.x as f64, monitor.y as f64)
                .inner_size(monitor.width as f64, monitor.height as f64)
                .build();
                match frame {
                    Ok(window) => {
                        if let Err(error) = window.set_ignore_cursor_events(true) {
                            self.hide();
                            return Err(format!("设置全屏鼠标穿透失败: {error}"));
                        }
                        if let Err(error) = exclude_from_capture(&window) {
                            self.hide();
                            return Err(error);
                        }
                        self.windows.push(window);
                    }
                    Err(error) => {
                        self.hide();
                        return Err(format!("创建全屏渐变窗口失败: {error}"));
                    }
                }
            }
            let banner_width = monitor.width.min(760);
            let banner = WebviewWindowBuilder::new(
                app,
                format!("deskpilot-overlay-{generation}-banner-{index}"),
                WebviewUrl::App(
                    format!(
                        "{}&part=banner&mode={mode:?}",
                        overlay_url(session_id, paused, monitor.x, monitor.y)
                    )
                    .into(),
                ),
            )
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .resizable(false)
            .shadow(false)
            .position(
                monitor.x as f64 + ((monitor.width - banner_width) / 2) as f64,
                monitor.y as f64 + 16.0,
            )
            .inner_size(banner_width as f64, 64.0)
            .build();
            match banner {
                Ok(window) => {
                    if let Err(error) = exclude_from_capture(&window) {
                        self.hide();
                        return Err(error);
                    }
                    self.windows.push(window);
                }
                Err(error) => {
                    self.hide();
                    return Err(format!("创建接管提示窗口失败: {error}"));
                }
            }
        }
        Ok(())
    }

    pub fn hide(&mut self) {
        if let Some(escape) = self.escape.take() {
            escape.stop();
        }
        for window in self.windows.drain(..) {
            if let Some(webview) = window.app_handle().get_webview(window.label()) {
                let _ = webview.close();
            }
            let _ = window.destroy();
        }
        self.system_cursor.take();
        self.mode = crate::deskpilot::ControlMode::Structured;
    }

    pub fn window_count(&self) -> usize {
        self.windows.len()
    }
}

impl<R: Runtime> Drop for OverlayWindows<R> {
    fn drop(&mut self) {
        self.hide();
    }
}

#[cfg(all(test, windows))]
pub(crate) struct RestoreSystemCursorsOnDrop;

#[cfg(all(test, windows))]
impl Drop for RestoreSystemCursorsOnDrop {
    fn drop(&mut self) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            LoadCursorW, SetCursor, SystemParametersInfoW,
        };
        unsafe {
            SystemParametersInfoW(0x57, 0, std::ptr::null_mut(), 0);
            SetCursor(LoadCursorW(std::ptr::null_mut(), 32512 as *const u16));
        }
    }
}

#[cfg(all(test, windows))]
pub(crate) static CURSOR_ENVIRONMENT: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    fn overlay_labels<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
        let mut labels: Vec<String> = app
            .webview_windows()
            .into_keys()
            .filter(|label| label.starts_with("deskpilot-overlay-"))
            .collect();
        labels.sort();
        labels
    }

    #[test]
    fn overlay_url_carries_session_pause_and_monitor_coordinates() {
        let url = overlay_url("session-a", true, 1920, -1);
        assert!(url.contains("session=session-a"), "{url}");
        assert!(url.contains("paused=true"), "{url}");
        assert!(url.contains("x=1920"), "{url}");
        assert!(url.contains("y=-1"), "{url}");
    }

    #[test]
    fn overlay_document_has_deep_edges_and_no_blur() {
        let document = include_str!("../../public/deskpilot-overlay.html");
        assert!(document.contains("radial-gradient"));
        assert!(document.contains("rgba(0, 16, 85, 0.62)"));
        assert!(document.contains("pointer-events: none"));
        assert!(document.contains("我来接管"));
        assert!(document.contains("交还 Agent"));
        assert!(document.contains("id=\"cursor\""));
        assert!(document.contains("feGaussianBlur"));
        assert!(!document.contains("<circle"));
        assert!(!document.contains("backdrop-filter"));
        assert!(!document.contains("filter: blur"));
    }

    #[test]
    fn active_creates_gradient_and_banner_per_monitor() {
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let monitors = vec![
            OverlayMonitor {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            OverlayMonitor {
                x: 1920,
                y: -1,
                width: 1920,
                height: 1080,
            },
        ];
        let mut overlays = OverlayWindows::default();
        overlays
            .show_with_monitors(app.handle(), "session-a", false, monitors)
            .unwrap();
        assert_eq!(overlays.window_count(), 4);
        overlays.hide();
        assert_eq!(overlays.window_count(), 0);
    }

    #[test]
    fn takeover_hides_all_windows() {
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let monitors = vec![OverlayMonitor {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        let mut overlays = OverlayWindows::default();
        overlays
            .show_with_monitors(app.handle(), "session-a", false, monitors.clone())
            .unwrap();
        assert_eq!(overlays.window_count(), 2);
        overlays
            .show_with_monitors(app.handle(), "session-a", true, monitors)
            .unwrap();
        assert_eq!(overlays.window_count(), 0);
        assert!(overlay_labels(app.handle()).is_empty());
    }

    #[test]
    fn reopening_uses_fresh_window_labels() {
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let monitors = vec![OverlayMonitor {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        let mut overlays = OverlayWindows::default();
        overlays
            .show_with_monitors(app.handle(), "session-a", false, monitors.clone())
            .unwrap();
        let first = overlay_labels(app.handle());
        overlays.hide();
        overlays
            .show_with_monitors(app.handle(), "session-a", false, monitors)
            .unwrap();
        let second = overlay_labels(app.handle());

        assert_eq!(first.len(), 2);
        assert_eq!(second.len(), 2);
        assert!(
            first.iter().all(|label| !second.contains(label)),
            "两轮窗口标签必须不同：first={first:?}, second={second:?}"
        );
    }

    #[test]
    fn paused_without_monitor_hides_existing_windows() {
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let mut overlays = OverlayWindows::default();
        overlays
            .show_with_monitors(
                app.handle(),
                "session-a",
                false,
                vec![OverlayMonitor {
                    x: 0,
                    y: 0,
                    width: 1920,
                    height: 1080,
                }],
            )
            .unwrap();

        let result = overlays.show_with_monitors(app.handle(), "session-a", true, Vec::new());

        assert!(result.is_ok(), "{result:?}");
        assert!(overlay_labels(app.handle()).is_empty());
    }

    #[test]
    fn active_without_monitor_cleans_existing_windows() {
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let mut overlays = OverlayWindows::default();
        overlays
            .show_with_monitors(
                app.handle(),
                "session-a",
                false,
                vec![OverlayMonitor {
                    x: 0,
                    y: 0,
                    width: 1920,
                    height: 1080,
                }],
            )
            .unwrap();

        let error = overlays
            .show_with_monitors(app.handle(), "session-a", false, Vec::new())
            .unwrap_err();

        assert!(error.contains("显示器"), "{error}");
        assert!(overlay_labels(app.handle()).is_empty());
    }

    #[test]
    fn partial_window_failure_cleans_only_owned_windows() {
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        WebviewWindowBuilder::new(
            &app,
            "deskpilot-overlay-1-banner-0",
            WebviewUrl::App(OVERLAY_PAGE.into()),
        )
        .build()
        .unwrap();
        let mut overlays = OverlayWindows::default();

        let error = overlays
            .show_with_monitors(
                app.handle(),
                "session-a",
                false,
                vec![OverlayMonitor {
                    x: 0,
                    y: 0,
                    width: 1920,
                    height: 1080,
                }],
            )
            .unwrap_err();

        assert!(error.contains("创建接管提示窗口失败"), "{error}");
        assert!(
            app.get_webview_window("deskpilot-overlay-1-frame-0")
                .is_none()
        );
        assert!(
            app.get_webview_window("deskpilot-overlay-frame-0")
                .is_none()
        );
        assert!(
            app.get_webview_window("deskpilot-overlay-1-banner-0")
                .is_some(),
            "不得销毁非本轮创建的窗口"
        );
    }

    #[test]
    fn no_monitor_fails_closed() {
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let mut overlays = OverlayWindows::default();
        let error = overlays
            .show_with_monitors(app.handle(), "session-a", false, Vec::new())
            .unwrap_err();
        assert!(error.contains("显示器"), "{error}");
        assert_eq!(overlays.window_count(), 0);
    }

    #[test]
    fn escape_key_is_specific() {
        assert!(is_escape_key(0x1b));
        assert!(!is_escape_key(0x41));
    }

    #[cfg(windows)]
    fn cursor_bitmap(cursor: windows_sys::Win32::UI::WindowsAndMessaging::HCURSOR) -> Vec<u8> {
        use windows_sys::Win32::Graphics::Gdi::GetBitmapBits;
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetIconInfo, ICONINFO};
        unsafe {
            let mut info = ICONINFO::default();
            assert_ne!(
                GetIconInfo(cursor, &mut info),
                0,
                "读取指针 {cursor:p} 失败，错误码 {}",
                windows_sys::Win32::Foundation::GetLastError()
            );
            let mut bits = vec![0u8; 256];
            if !info.hbmMask.is_null() {
                GetBitmapBits(info.hbmMask, bits.len() as i32, bits.as_mut_ptr() as *mut _);
            }
            if !info.hbmColor.is_null() {
                let mut color = vec![0u8; 256];
                GetBitmapBits(
                    info.hbmColor,
                    color.len() as i32,
                    color.as_mut_ptr() as *mut _,
                );
                bits.extend_from_slice(&color);
            }
            bits
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "需要独立真实光标验收"]
    fn system_cursor_is_hidden_and_restored() {
        let _recovery = RestoreSystemCursorsOnDrop;
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let original = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursor() };
        let original_bits = cursor_bitmap(original);
        let guard = SystemCursorGuard::hide(app.handle()).unwrap();
        let hidden_bits = cursor_bitmap(guard.current as _);
        assert!(
            hidden_bits[..128].iter().all(|value| *value == 0xFF),
            "接管期间必须隐藏真实指针"
        );
        assert!(
            hidden_bits[128..256].iter().all(|value| *value == 0),
            "透明指针不得重新绘制"
        );
        drop(guard);
        let restored = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursor() };
        assert_eq!(
            cursor_bitmap(restored),
            original_bits,
            "退出后必须恢复原指针图像"
        );
    }

    #[cfg(windows)]
    use super::RestoreSystemCursorsOnDrop;

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "需要独立真实光标验收"]
    async fn cursor_guard_drop_on_future_cancellation_restores_cursor() {
        let _recovery = RestoreSystemCursorsOnDrop;
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let original = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursor() };
        let original_bits = cursor_bitmap(original);
        let guard = SystemCursorGuard::hide(app.handle()).unwrap();
        let timed_out = tokio::time::timeout(
            std::time::Duration::from_millis(10),
            std::future::pending::<()>(),
        )
        .await
        .is_err();
        drop(guard);
        assert!(timed_out, "测试 future 未按预算取消");
        let restored = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursor() };
        assert_eq!(cursor_bitmap(restored), original_bits);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "需要独立真实光标验收"]
    fn standard_cursors_restore_original_bitmaps_across_two_cycles() {
        use windows_sys::Win32::UI::WindowsAndMessaging::LoadCursorW;
        let _recovery = RestoreSystemCursorsOnDrop;
        #[cfg(windows)]
        let _environment = CURSOR_ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let app = tauri::test::mock_app();
        let originals: Vec<(u32, Vec<u8>)> = STANDARD_CURSOR_IDS
            .iter()
            .filter_map(|id| unsafe {
                let cursor = LoadCursorW(std::ptr::null_mut(), *id as *const u16);
                if cursor.is_null() {
                    None
                } else {
                    Some((*id, cursor_bitmap(cursor)))
                }
            })
            .collect();
        assert!(!originals.is_empty());

        for round in 1..=2 {
            let guard = SystemCursorGuard::hide(app.handle()).unwrap();
            for (id, _) in &originals {
                let hidden = unsafe { LoadCursorW(std::ptr::null_mut(), *id as *const u16) };
                assert!(
                    !hidden.is_null(),
                    "第 {round} 轮接管后标准光标 {id} 的共享句柄已失效"
                );
                let bits = cursor_bitmap(hidden);
                assert!(
                    bits[..128].iter().all(|value| *value == 0xFF),
                    "第 {round} 轮接管后标准光标 {id} 未透明"
                );
            }
            drop(guard);
            for (id, original) in &originals {
                let restored = unsafe { LoadCursorW(std::ptr::null_mut(), *id as *const u16) };
                assert!(
                    !restored.is_null(),
                    "第 {round} 轮退出后标准光标 {id} 的共享句柄已失效"
                );
                assert_eq!(
                    &cursor_bitmap(restored),
                    original,
                    "第 {round} 轮退出后标准光标 {id} 未恢复原始位图"
                );
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn cursor_position_matches_win32() {
        let (x, y) = cursor_position().unwrap();
        let mut point = windows_sys::Win32::Foundation::POINT::default();
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut point) };
        assert_eq!((x, y), (point.x, point.y));
    }
}
