use super::host::NativeBounds;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NativeGlassCall {
    DisablePage,
    EnablePage,
    ShowCapsule,
    HideCapsule,
}

pub trait NativeGlassBackend {
    fn disable_page(&mut self) -> Result<(), String>;
    fn enable_page(&mut self) -> Result<(), String>;
    fn show_capsule(&mut self) -> Result<(), String>;
    fn hide_capsule(&mut self) -> Result<(), String>;
}

pub fn capsule_layout(bounds: NativeBounds, dpi: u32) -> NativeBounds {
    let scale = f64::from(dpi.max(1)) / 96.0;
    let width = (280.0 * scale).min((bounds.width - 16.0 * scale).max(1.0));
    let height = (56.0 * scale).min((bounds.height - 16.0 * scale).max(1.0));
    NativeBounds {
        x: bounds.x + (bounds.width - width) / 2.0,
        y: bounds.y + (bounds.height - height - 24.0 * scale).max(0.0),
        width,
        height,
    }
}

pub fn synchronize_native_glass<B: NativeGlassBackend>(
    backend: &mut B,
    agent_active: bool,
) -> Result<(), String> {
    if !agent_active {
        backend.enable_page()?;
        backend.hide_capsule()?;
        return Ok(());
    }
    backend.disable_page()?;
    if backend.show_capsule().is_err() {
        let _ = backend.enable_page();
        let _ = backend.hide_capsule();
        return Err("NATIVE_GLASS_UNAVAILABLE".into());
    }
    Ok(())
}

#[cfg(windows)]
mod platform {
    use super::{NativeBounds, NativeGlassBackend, capsule_layout, synchronize_native_glass};
    use crate::browser::host::{BrowserHost, find_webview};
    use std::collections::BTreeMap;
    use std::ffi::c_void;
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Emitter, Manager, Webview};
    use windows::Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::{
            BeginPaint, ClientToScreen, CreateSolidBrush, DeleteObject, EndPaint, FillRect,
            HGDIOBJ, PAINTSTRUCT,
        },
        UI::HiDpi::GetDpiForWindow,
        UI::Input::KeyboardAndMouse::EnableWindow,
        UI::WindowsAndMessaging::{
            BN_CLICKED, BS_FLAT, BS_PUSHBUTTON, BringWindowToTop, CreateWindowExW, DefWindowProcW,
            DestroyWindow, GA_ROOT, GWLP_USERDATA, GetAncestor, GetClientRect, GetWindowLongPtrW,
            HWND_TOPMOST, IsWindow, MoveWindow, RegisterClassW, SW_HIDE, SW_SHOW, SWP_NOACTIVATE,
            SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowLongPtrW, SetWindowPos, ShowWindow,
            WM_COMMAND, WM_LBUTTONDOWN, WM_NCDESTROY, WM_PAINT, WNDCLASSW, WS_CHILD,
            WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP, WS_VISIBLE,
        },
    };
    use windows_core::w;

    #[derive(Default)]
    struct NativeGlassEntry {
        page: isize,
        capsule: isize,
        bounds: NativeBounds,
        visible: bool,
    }

    static REGISTRY: OnceLock<Mutex<BTreeMap<String, NativeGlassEntry>>> = OnceLock::new();

    fn registry() -> &'static Mutex<BTreeMap<String, NativeGlassEntry>> {
        REGISTRY.get_or_init(|| Mutex::new(BTreeMap::new()))
    }

    impl Default for NativeBounds {
        fn default() -> Self {
            Self {
                x: 0.0,
                y: 0.0,
                width: 0.0,
                height: 0.0,
            }
        }
    }

    struct CapsuleContext {
        app: AppHandle,
        session_id: String,
        tab_id: String,
        control_generation: u64,
        label: HWND,
        button: HWND,
    }

    struct Win32Backend<'a> {
        entry: &'a mut NativeGlassEntry,
        app: AppHandle,
        session_id: String,
        tab_id: String,
        generation: u64,
        visible: bool,
    }

    impl NativeGlassBackend for Win32Backend<'_> {
        fn disable_page(&mut self) -> Result<(), String> {
            let page = hwnd(self.entry.page);
            if !is_window(page) {
                return Err("NATIVE_PAGE_NOT_FOUND".into());
            }
            unsafe {
                let _ = EnableWindow(page, false);
            };
            Ok(())
        }

        fn enable_page(&mut self) -> Result<(), String> {
            let page = hwnd(self.entry.page);
            if self.entry.page != 0 && is_window(page) {
                unsafe {
                    let _ = EnableWindow(page, true);
                };
            }
            Ok(())
        }

        fn show_capsule(&mut self) -> Result<(), String> {
            let page = hwnd(self.entry.page);
            if self.entry.capsule == 0 || !is_window(hwnd(self.entry.capsule)) {
                self.entry.capsule = create_capsule(
                    self.app.clone(),
                    page,
                    &self.session_id,
                    &self.tab_id,
                    self.generation,
                )?;
            } else {
                update_capsule_context(
                    hwnd(self.entry.capsule),
                    self.app.clone(),
                    &self.session_id,
                    &self.tab_id,
                    self.generation,
                );
            }
            let capsule = hwnd(self.entry.capsule);
            let layout = capsule_layout(self.entry.bounds, unsafe { GetDpiForWindow(page) });
            let flags = if self.visible {
                SWP_SHOWWINDOW | SWP_NOACTIVATE
            } else {
                SWP_NOACTIVATE
            };
            let parent = unsafe { GetAncestor(page, GA_ROOT) };
            let mut origin = POINT {
                x: layout.x.round() as i32,
                y: layout.y.round() as i32,
            };
            unsafe {
                let _ = ClientToScreen(parent, &mut origin);
                MoveWindow(
                    capsule,
                    origin.x,
                    origin.y,
                    layout.width.round() as i32,
                    layout.height.round() as i32,
                    true,
                )
                .map_err(|_| "NATIVE_GLASS_UNAVAILABLE".to_owned())?;
                layout_controls(capsule);
                SetWindowPos(
                    capsule,
                    Some(HWND_TOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | flags,
                )
                .map_err(|_| "NATIVE_GLASS_UNAVAILABLE".to_owned())?;
                if self.visible {
                    let _ = BringWindowToTop(capsule);
                    let _ = ShowWindow(capsule, SW_SHOW);
                } else {
                    let _ = ShowWindow(capsule, SW_HIDE);
                }
            }
            Ok(())
        }

        fn hide_capsule(&mut self) -> Result<(), String> {
            if self.entry.capsule != 0 && is_window(hwnd(self.entry.capsule)) {
                unsafe {
                    let _ = ShowWindow(hwnd(self.entry.capsule), SW_HIDE);
                };
            }
            Ok(())
        }
    }

    fn hwnd(raw: isize) -> HWND {
        HWND(raw as *mut c_void)
    }

    fn is_window(handle: HWND) -> bool {
        unsafe { IsWindow(Some(handle)) }.as_bool()
    }

    fn create_capsule(
        app: AppHandle,
        page: HWND,
        session_id: &str,
        tab_id: &str,
        generation: u64,
    ) -> Result<isize, String> {
        ensure_class();
        let parent = unsafe { GetAncestor(page, GA_ROOT) };
        if parent.0.is_null() {
            return Err("NATIVE_GLASS_UNAVAILABLE".into());
        }
        let context = Box::new(CapsuleContext {
            app,
            session_id: session_id.to_owned(),
            tab_id: tab_id.to_owned(),
            control_generation: generation,
            label: HWND::default(),
            button: HWND::default(),
        });
        let context = Box::into_raw(context);
        let created = unsafe {
            CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
                w!("AAWBrowserAgentGlass"),
                w!("Agent 正在操作"),
                WS_POPUP,
                0,
                0,
                1,
                1,
                Some(parent),
                None,
                None,
                Some(context.cast()),
            )
        }
        .map_err(|_| "NATIVE_GLASS_UNAVAILABLE".to_owned())?;
        if created.0.is_null() {
            let _ = unsafe { Box::from_raw(context) };
            return Err("NATIVE_GLASS_UNAVAILABLE".into());
        }
        unsafe { SetWindowLongPtrW(created, GWLP_USERDATA, context as isize) };
        let label = create_control(
            created,
            w!("STATIC"),
            w!("Agent 正在操作"),
            WS_CHILD | WS_VISIBLE,
        )?;
        let button = create_control(
            created,
            w!("BUTTON"),
            w!("我来接管"),
            windows::Win32::UI::WindowsAndMessaging::WINDOW_STYLE(
                (WS_CHILD | WS_VISIBLE).0 | BS_FLAT as u32 | BS_PUSHBUTTON as u32,
            ),
        )?;
        unsafe {
            (*context).label = label;
            (*context).button = button;
        }
        Ok(created.0 as isize)
    }

    fn create_control(
        parent: HWND,
        class_name: windows_core::PCWSTR,
        title: windows_core::PCWSTR,
        style: windows::Win32::UI::WindowsAndMessaging::WINDOW_STYLE,
    ) -> Result<HWND, String> {
        let created = unsafe {
            CreateWindowExW(
                Default::default(),
                class_name,
                title,
                style,
                0,
                0,
                1,
                1,
                Some(parent),
                None,
                None,
                None,
            )
        }
        .map_err(|_| "NATIVE_GLASS_UNAVAILABLE".to_owned())?;
        if created.0.is_null() {
            return Err("NATIVE_GLASS_UNAVAILABLE".into());
        }
        Ok(created)
    }

    fn update_capsule_context(
        capsule: HWND,
        app: AppHandle,
        session_id: &str,
        tab_id: &str,
        generation: u64,
    ) {
        let raw = unsafe { GetWindowLongPtrW(capsule, GWLP_USERDATA) } as *mut CapsuleContext;
        if let Some(context) = unsafe { raw.as_mut() } {
            context.app = app;
            context.session_id = session_id.to_owned();
            context.tab_id = tab_id.to_owned();
            context.control_generation = generation;
        }
    }

    fn ensure_class() {
        static CLASS: OnceLock<()> = OnceLock::new();
        CLASS.get_or_init(|| {
            let class = WNDCLASSW {
                lpfnWndProc: Some(capsule_proc),
                lpszClassName: w!("AAWBrowserAgentGlass"),
                ..Default::default()
            };
            unsafe {
                let _ = RegisterClassW(&class);
            }
        });
    }

    unsafe extern "system" fn capsule_proc(
        capsule: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match message {
            WM_PAINT => {
                let mut paint = PAINTSTRUCT::default();
                let dc = unsafe { BeginPaint(capsule, &mut paint) };
                paint_capsule(capsule, dc);
                let _ = unsafe { EndPaint(capsule, &paint) };
                LRESULT(0)
            }
            WM_COMMAND => {
                if wparam.0 & 0xffff == BN_CLICKED as usize {
                    takeover(capsule);
                }
                LRESULT(0)
            }
            WM_LBUTTONDOWN => {
                let x = (lparam.0 & 0xffff) as i16 as i32;
                let y = ((lparam.0 >> 16) & 0xffff) as i16 as i32;
                if in_takeover_button(capsule, x, y) {
                    takeover(capsule);
                }
                LRESULT(0)
            }
            WM_NCDESTROY => {
                let raw =
                    unsafe { GetWindowLongPtrW(capsule, GWLP_USERDATA) } as *mut CapsuleContext;
                if !raw.is_null() {
                    let _ = unsafe { Box::from_raw(raw) };
                    unsafe { SetWindowLongPtrW(capsule, GWLP_USERDATA, 0) };
                }
                unsafe { DefWindowProcW(capsule, message, wparam, lparam) }
            }
            _ => unsafe { DefWindowProcW(capsule, message, wparam, lparam) },
        }
    }

    fn button_rect(capsule: HWND) -> RECT {
        let mut client = RECT::default();
        unsafe {
            let _ = GetClientRect(capsule, &mut client);
        }
        let scale = unsafe { GetDpiForWindow(capsule) } as f32 / 96.0;
        let margin = (16.0 * scale).round() as i32;
        let width = (96.0 * scale).round() as i32;
        let vertical = (12.0 * scale).round() as i32;
        RECT {
            left: client.right - margin - width,
            top: vertical,
            right: client.right - margin,
            bottom: client.bottom - vertical,
        }
    }

    fn layout_controls(capsule: HWND) {
        let raw = unsafe { GetWindowLongPtrW(capsule, GWLP_USERDATA) } as *mut CapsuleContext;
        let Some(context) = (unsafe { raw.as_mut() }) else {
            return;
        };
        let button = button_rect(capsule);
        let mut client = RECT::default();
        unsafe {
            let _ = GetClientRect(capsule, &mut client);
        }
        let scale = unsafe { GetDpiForWindow(capsule) } as f32 / 96.0;
        let margin = (16.0 * scale).round() as i32;
        unsafe {
            let _ = MoveWindow(
                context.label,
                margin,
                0,
                (button.left - 2 * margin).max(1),
                client.bottom,
                true,
            );
            let _ = MoveWindow(
                context.button,
                button.left,
                button.top,
                button.right - button.left,
                button.bottom - button.top,
                true,
            );
        }
    }

    fn in_takeover_button(capsule: HWND, x: i32, y: i32) -> bool {
        let button = button_rect(capsule);
        x >= button.left && x < button.right && y >= button.top && y < button.bottom
    }

    fn paint_capsule(capsule: HWND, dc: windows::Win32::Graphics::Gdi::HDC) {
        let mut client = RECT::default();
        unsafe {
            let _ = GetClientRect(capsule, &mut client);
        }
        let dark = unsafe { CreateSolidBrush(COLORREF(0x0026_170f)) };
        unsafe {
            FillRect(dc, &client, dark);
            let _ = DeleteObject(HGDIOBJ(dark.0));
        }
    }

    fn release_session_now(app: &AppHandle, session_id: &str) {
        let Ok(mut registry) = registry().lock() else {
            return;
        };
        let prefix = format!("{session_id}::");
        for (key, entry) in registry
            .iter_mut()
            .filter(|(key, _)| key.starts_with(&prefix))
        {
            let Some((_, tab_id)) = key.split_once("::") else {
                continue;
            };
            let mut backend = Win32Backend {
                entry,
                app: app.clone(),
                session_id: session_id.to_owned(),
                tab_id: tab_id.to_owned(),
                generation: 0,
                visible: false,
            };
            let _ = synchronize_native_glass(&mut backend, false);
        }
    }

    fn takeover(capsule: HWND) {
        let raw = unsafe { GetWindowLongPtrW(capsule, GWLP_USERDATA) } as *mut CapsuleContext;
        let Some(context) = (unsafe { raw.as_mut() }) else {
            return;
        };
        let app = context.app.clone();
        let host = app.state::<BrowserHost>();
        if let Ok(snapshot) = host.takeover_active_agent(
            &context.session_id,
            &context.tab_id,
            context.control_generation,
        ) {
            release_session_now(&app, &context.session_id);
            let _ = super::super::host::publish_activity(&app, &host, &snapshot);
            let _ = app.emit(
                "aaw://browser-user-takeover",
                serde_json::json!({
                    "sessionId": context.session_id,
                    "tabId": context.tab_id,
                    "controlGeneration": context.control_generation,
                }),
            );
        }
    }

    fn synchronize_on_ui(
        app: AppHandle,
        page_controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
        session_id: String,
        tab_id: String,
        agent_active: bool,
        generation: u64,
        bounds: Option<NativeBounds>,
        visible: bool,
    ) -> Result<(), String> {
        let mut page = HWND::default();
        unsafe { page_controller.ParentWindow(&mut page) }.map_err(|error| error.to_string())?;
        let window_id = {
            let host = app.state::<BrowserHost>();
            let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            runtime
                .spaces
                .get(&session_id)
                .map(|space| space.window_id.clone())
                .ok_or("SESSION_NOT_FOUND")?
        };
        let main_window = app.get_window(&window_id).ok_or("WINDOW_NOT_FOUND")?;
        let main_hwnd = main_window.hwnd().map_err(|error| error.to_string())?;
        if page == main_hwnd {
            return Err("NATIVE_GLASS_INVALID_HOST".into());
        }
        let mut registry = registry().lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let entry = registry
            .entry(format!("{session_id}::{tab_id}"))
            .or_insert_with(|| NativeGlassEntry {
                page: page.0 as isize,
                ..Default::default()
            });
        entry.page = page.0 as isize;
        entry.visible = visible;
        if let Some(bounds) = bounds {
            entry.bounds = bounds;
        }
        let mut backend = Win32Backend {
            entry,
            app,
            session_id,
            tab_id,
            generation,
            visible,
        };
        synchronize_native_glass(&mut backend, agent_active)
    }

    pub fn synchronize_view(
        app: &AppHandle,
        view: &Webview,
        session_id: &str,
        tab_id: &str,
        agent_active: bool,
        generation: u64,
        bounds: Option<NativeBounds>,
        visible: bool,
    ) -> Result<(), String> {
        let app = app.clone();
        let session_id = session_id.to_owned();
        let tab_id = tab_id.to_owned();
        view.with_webview(move |platform| {
            let app = app.clone();
            let session_id = session_id.clone();
            let tab_id = tab_id.clone();
            if let Err(error) = synchronize_on_ui(
                app,
                &platform.controller(),
                session_id,
                tab_id,
                agent_active,
                generation,
                bounds,
                visible,
            ) {
                eprintln!("原生玻璃同步失败: {error}");
            }
        })
        .map_err(|error| error.to_string())
    }

    pub async fn synchronize_view_wait(
        app: &AppHandle,
        view: &Webview,
        session_id: &str,
        tab_id: &str,
        agent_active: bool,
        generation: u64,
        bounds: Option<NativeBounds>,
        visible: bool,
    ) -> Result<(), String> {
        let (send, receive) = tokio::sync::oneshot::channel();
        let app = app.clone();
        let session_id = session_id.to_owned();
        let tab_id = tab_id.to_owned();
        view.with_webview(move |platform| {
            let result = synchronize_on_ui(
                app.clone(),
                &platform.controller(),
                session_id.clone(),
                tab_id.clone(),
                agent_active,
                generation,
                bounds,
                visible,
            );
            let _ = send.send(result);
        })
        .map_err(|error| error.to_string())?;
        tokio::time::timeout(std::time::Duration::from_secs(5), receive)
            .await
            .map_err(|_| String::from("NATIVE_GLASS_UNAVAILABLE"))?
            .map_err(|_| String::from("NATIVE_GLASS_UNAVAILABLE"))?
    }

    pub fn visible_for(session_id: &str, tab_id: &str) -> bool {
        registry()
            .lock()
            .ok()
            .and_then(|registry| {
                registry
                    .get(&format!("{session_id}::{tab_id}"))
                    .map(|entry| entry.visible)
            })
            .unwrap_or(false)
    }

    pub fn synchronize_session(
        app: &AppHandle,
        host: &BrowserHost,
        session_id: &str,
    ) -> Result<(), String> {
        let (agent_active, tabs) = {
            let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
            (
                space.agent_active && !space.manual_takeover,
                space
                    .tabs
                    .values()
                    .filter(|tab| tab.lifecycle == crate::browser::model::TabLifecycle::Ready)
                    .map(|tab| (tab.tab_id.clone(), tab.control.generation))
                    .collect::<Vec<_>>(),
            )
        };
        for (tab_id, generation) in tabs {
            let Ok(view) = find_webview(app, host, session_id, &tab_id) else {
                continue;
            };
            let visible = visible_for(session_id, &tab_id);
            let _ = synchronize_view(
                app,
                &view,
                session_id,
                &tab_id,
                agent_active,
                generation,
                None,
                visible,
            );
        }
        Ok(())
    }

    pub async fn synchronize_session_wait(
        app: &AppHandle,
        host: &BrowserHost,
        session_id: &str,
    ) -> Result<(), String> {
        let (agent_active, tabs) = {
            let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
            (
                space.agent_active && !space.manual_takeover,
                space
                    .tabs
                    .values()
                    .filter(|tab| tab.lifecycle == crate::browser::model::TabLifecycle::Ready)
                    .map(|tab| (tab.tab_id.clone(), tab.control.generation))
                    .collect::<Vec<_>>(),
            )
        };
        for (tab_id, generation) in tabs {
            let Ok(view) = find_webview(app, host, session_id, &tab_id) else {
                continue;
            };
            let visible = visible_for(session_id, &tab_id);
            synchronize_view_wait(
                app,
                &view,
                session_id,
                &tab_id,
                agent_active,
                generation,
                None,
                visible,
            )
            .await?;
        }
        Ok(())
    }

    pub fn release_tab(app: &AppHandle, session_id: &str, tab_id: &str) {
        let app = app.clone();
        let key = format!("{session_id}::{tab_id}");
        let _ = app.run_on_main_thread(move || {
            if let Some(entry) = registry()
                .lock()
                .ok()
                .and_then(|mut registry| registry.remove(&key))
            {
                if entry.page != 0 && is_window(hwnd(entry.page)) {
                    unsafe {
                        let _ = EnableWindow(hwnd(entry.page), true);
                    };
                }
                if entry.capsule != 0 && is_window(hwnd(entry.capsule)) {
                    let _ = unsafe { DestroyWindow(hwnd(entry.capsule)) };
                }
            }
        });
    }

    pub fn release_session(app: &AppHandle, session_id: &str) {
        let app = app.clone();
        let prefix = format!("{session_id}::");
        let _ = app.run_on_main_thread(move || {
            let entries = registry()
                .lock()
                .map(|mut registry| {
                    let keys = registry
                        .keys()
                        .filter(|key| key.starts_with(&prefix))
                        .cloned()
                        .collect::<Vec<_>>();
                    keys.into_iter()
                        .filter_map(|key| registry.remove(&key))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            for entry in entries {
                if entry.page != 0 && is_window(hwnd(entry.page)) {
                    unsafe {
                        let _ = EnableWindow(hwnd(entry.page), true);
                    };
                }
                if entry.capsule != 0 && is_window(hwnd(entry.capsule)) {
                    let _ = unsafe { DestroyWindow(hwnd(entry.capsule)) };
                }
            }
        });
    }
}

#[cfg(windows)]
pub use platform::{
    release_session, release_tab, synchronize_session, synchronize_session_wait, synchronize_view,
    synchronize_view_wait, visible_for,
};

#[cfg(not(windows))]
pub fn visible_for(_session_id: &str, _tab_id: &str) -> bool {
    false
}

#[cfg(not(windows))]
pub fn synchronize_session(
    _app: &tauri::AppHandle,
    _host: &super::host::BrowserHost,
    _session_id: &str,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub async fn synchronize_session_wait(
    _app: &tauri::AppHandle,
    _host: &super::host::BrowserHost,
    _session_id: &str,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub fn synchronize_view(
    _app: &tauri::AppHandle,
    _view: &tauri::Webview,
    _session_id: &str,
    _tab_id: &str,
    _agent_active: bool,
    _generation: u64,
    _bounds: Option<NativeBounds>,
    _visible: bool,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub async fn synchronize_view_wait(
    _app: &tauri::AppHandle,
    _view: &tauri::Webview,
    _session_id: &str,
    _tab_id: &str,
    _agent_active: bool,
    _generation: u64,
    _bounds: Option<NativeBounds>,
    _visible: bool,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub fn release_tab(_app: &tauri::AppHandle, _session_id: &str, _tab_id: &str) {}

#[cfg(not(windows))]
pub fn release_session(_app: &tauri::AppHandle, _session_id: &str) {}
