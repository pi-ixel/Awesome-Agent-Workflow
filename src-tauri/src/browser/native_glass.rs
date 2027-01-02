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
    let width = (224.0 * scale).min((bounds.width - 16.0 * scale).max(1.0));
    let height = (52.0 * scale).min((bounds.height - 16.0 * scale).max(1.0));
    NativeBounds {
        x: bounds.x + (bounds.width - width) / 2.0,
        y: bounds.y + (bounds.height - height - 24.0 * scale).max(0.0),
        width,
        height,
    }
}

pub fn visible_capsule_layout(
    bounds: NativeBounds,
    parent: NativeBounds,
    dpi: u32,
) -> NativeBounds {
    let mut layout = capsule_layout(bounds, dpi);
    let scale = f64::from(dpi.max(1)) / 96.0;
    let margin = 16.0 * scale;
    let parent_w = parent.width.max(1.0);
    let parent_h = parent.height.max(1.0);
    layout.width = layout.width.min(parent_w);
    layout.height = layout.height.min(parent_h);
    let min_x = parent.x + margin;
    let max_x = parent.x + parent_w - layout.width - margin;
    let hard_max_x = (parent.x + parent_w - layout.width).max(parent.x);
    let max_y = parent.y + parent_h - layout.height - 24.0 * scale;
    let hard_max_y = (parent.y + parent_h - layout.height).max(parent.y);
    layout.x = if max_x >= min_x {
        layout.x.clamp(min_x, max_x)
    } else {
        layout.x.clamp(parent.x, hard_max_x)
    };
    layout.y = layout.y.clamp(parent.y, max_y.clamp(parent.y, hard_max_y));
    layout
}

/// 仅当主窗口可见且未最小化、宿主视口与主窗口有有效交集时才展示原生接管胶囊，
/// 防止窗口最小化、隐藏托盘或视口折叠后胶囊残留在应用之外。
pub fn should_show_capsule(
    bounds: NativeBounds,
    parent: NativeBounds,
    visible: bool,
    page_visible: bool,
    parent_visible: bool,
    parent_minimized: bool,
) -> bool {
    if !visible || !page_visible || !parent_visible || parent_minimized {
        return false;
    }
    if parent.width <= 0.0 || parent.height <= 0.0 || bounds.width <= 0.0 || bounds.height <= 0.0 {
        return false;
    }
    bounds.x < parent.x + parent.width
        && bounds.x + bounds.width > parent.x
        && bounds.y < parent.y + parent.height
        && bounds.y + bounds.height > parent.y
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
    use super::{
        NativeBounds, NativeGlassBackend, should_show_capsule, synchronize_native_glass,
        visible_capsule_layout,
    };
    use crate::browser::host::{BrowserHost, find_webview};
    use std::collections::BTreeMap;
    use std::ffi::c_void;
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Emitter, Manager, Webview};
    use windows::Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::{
            BeginPaint, CLEARTYPE_QUALITY, ClientToScreen, CreateFontW, CreatePen,
            CreateSolidBrush, DT_END_ELLIPSIS, DT_SINGLELINE, DT_VCENTER, DeleteObject, DrawTextW,
            EndPaint, FillRect, HDC, HGDIOBJ, PAINTSTRUCT, PS_SOLID, RoundRect, SelectObject,
            SetBkMode, SetTextColor, TRANSPARENT,
        },
        UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook},
        UI::HiDpi::GetDpiForWindow,
        UI::Input::KeyboardAndMouse::EnableWindow,
        UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DestroyWindow, EVENT_OBJECT_HIDE,
            EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_SHOW, EVENT_SYSTEM_MINIMIZEEND,
            EVENT_SYSTEM_MINIMIZESTART, GA_ROOT, GWLP_USERDATA, GetAncestor, GetClientRect,
            GetWindowLongPtrW, HWND_TOP, IsIconic, IsWindow, IsWindowVisible, LWA_ALPHA,
            LWA_COLORKEY, MoveWindow, RegisterClassW, SW_HIDE, SW_SHOW, SWP_NOACTIVATE,
            SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SetLayeredWindowAttributes, SetWindowLongPtrW,
            SetWindowPos, ShowWindow, WINEVENT_OUTOFCONTEXT, WM_LBUTTONDOWN, WM_NCDESTROY,
            WM_PAINT, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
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
            let dpi = unsafe { GetDpiForWindow(page) };
            let parent = unsafe { GetAncestor(page, GA_ROOT) };
            let mut parent_client = RECT::default();
            unsafe {
                let _ = GetClientRect(parent, &mut parent_client);
            }
            let parent_bounds = NativeBounds {
                x: 0.0,
                y: 0.0,
                width: (parent_client.right - parent_client.left) as f64,
                height: (parent_client.bottom - parent_client.top) as f64,
            };
            let should_show = should_show_capsule(
                self.entry.bounds,
                parent_bounds,
                self.visible,
                unsafe { IsWindowVisible(page) }.as_bool(),
                unsafe { IsWindowVisible(parent) }.as_bool(),
                unsafe { IsIconic(parent) }.as_bool(),
            );
            if !should_show {
                unsafe {
                    let _ = ShowWindow(capsule, SW_HIDE);
                }
                return Ok(());
            }
            let layout = visible_capsule_layout(self.entry.bounds, parent_bounds, dpi);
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
                // 胶囊以主窗为 owner（WS_POPUP），使用 HWND_TOP 而非 HWND_TOPMOST，
                // 既能压在主窗及内嵌 WebView2 之上，又绝不会逃逸悬浮到其他应用程序之上。
                SetWindowPos(
                    capsule,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW | SWP_NOACTIVATE,
                )
                .map_err(|_| "NATIVE_GLASS_UNAVAILABLE".to_owned())?;
                let _ = ShowWindow(capsule, SW_SHOW);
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

    static LOCATION_HOOK: OnceLock<(usize, usize)> = OnceLock::new();

    fn ensure_location_hook() -> Result<(), String> {
        let handles = LOCATION_HOOK.get_or_init(|| {
            let object_hook = unsafe {
                SetWinEventHook(
                    EVENT_OBJECT_SHOW,
                    EVENT_OBJECT_LOCATIONCHANGE,
                    None,
                    Some(location_hook),
                    std::process::id(),
                    0,
                    WINEVENT_OUTOFCONTEXT,
                )
            };
            let minimize_hook = unsafe {
                SetWinEventHook(
                    EVENT_SYSTEM_MINIMIZESTART,
                    EVENT_SYSTEM_MINIMIZEEND,
                    None,
                    Some(location_hook),
                    std::process::id(),
                    0,
                    WINEVENT_OUTOFCONTEXT,
                )
            };
            (
                if object_hook.is_invalid() {
                    0
                } else {
                    object_hook.0 as usize
                },
                if minimize_hook.is_invalid() {
                    0
                } else {
                    minimize_hook.0 as usize
                },
            )
        });
        if handles.0 == 0 {
            Err("NATIVE_GLASS_UNAVAILABLE".into())
        } else {
            Ok(())
        }
    }

    unsafe extern "system" fn location_hook(
        _hook: HWINEVENTHOOK,
        event: u32,
        window: HWND,
        _object_id: i32,
        _child_id: i32,
        _event_thread: u32,
        _event_time: u32,
    ) {
        if !matches!(
            event,
            EVENT_OBJECT_LOCATIONCHANGE
                | EVENT_OBJECT_HIDE
                | EVENT_OBJECT_SHOW
                | EVENT_SYSTEM_MINIMIZESTART
                | EVENT_SYSTEM_MINIMIZEEND
        ) {
            return;
        }
        let Ok(registry) = registry().lock() else {
            return;
        };
        for entry in registry.values() {
            if entry.page == 0 || entry.capsule == 0 || window == hwnd(entry.capsule) {
                continue;
            }
            let page = hwnd(entry.page);
            let parent = unsafe { GetAncestor(page, GA_ROOT) };
            if parent != window && page != window {
                continue;
            }
            reposition_capsule(entry);
        }
    }

    fn reposition_capsule(entry: &NativeGlassEntry) {
        let page = hwnd(entry.page);
        let capsule = hwnd(entry.capsule);
        let parent = unsafe { GetAncestor(page, GA_ROOT) };
        let mut parent_client = RECT::default();
        unsafe {
            let _ = GetClientRect(parent, &mut parent_client);
        }
        let parent_bounds = NativeBounds {
            x: 0.0,
            y: 0.0,
            width: (parent_client.right - parent_client.left) as f64,
            height: (parent_client.bottom - parent_client.top) as f64,
        };
        let show = should_show_capsule(
            entry.bounds,
            parent_bounds,
            entry.visible,
            unsafe { IsWindowVisible(page) }.as_bool(),
            unsafe { IsWindowVisible(parent) }.as_bool(),
            unsafe { IsIconic(parent) }.as_bool(),
        );
        if !show {
            unsafe {
                let _ = ShowWindow(capsule, SW_HIDE);
            }
            return;
        }
        let layout = visible_capsule_layout(
            entry.bounds,
            parent_bounds,
            unsafe { GetDpiForWindow(page) },
        );
        let mut origin = POINT {
            x: layout.x.round() as i32,
            y: layout.y.round() as i32,
        };
        unsafe {
            let _ = ClientToScreen(parent, &mut origin);
            let _ = MoveWindow(
                capsule,
                origin.x,
                origin.y,
                layout.width.round() as i32,
                layout.height.round() as i32,
                true,
            );
            let _ = SetWindowPos(
                capsule,
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW | SWP_NOACTIVATE,
            );
        }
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
        });
        let context = Box::into_raw(context);
        let created = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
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
        if unsafe {
            SetLayeredWindowAttributes(created, COLORREF(0), 230, LWA_COLORKEY | LWA_ALPHA)
        }
        .is_err()
        {
            let _ = unsafe { DestroyWindow(created) };
            return Err("NATIVE_GLASS_UNAVAILABLE".into());
        }
        if ensure_location_hook().is_err() {
            let _ = unsafe { DestroyWindow(created) };
            return Err("NATIVE_GLASS_UNAVAILABLE".into());
        }
        Ok(created.0 as isize)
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
        let margin = (12.0 * scale).round() as i32;
        let width = (78.0 * scale).round() as i32;
        let vertical = (10.0 * scale).round() as i32;
        RECT {
            left: client.right - margin - width,
            top: vertical,
            right: client.right - margin,
            bottom: client.bottom - vertical,
        }
    }

    fn in_takeover_button(capsule: HWND, x: i32, y: i32) -> bool {
        let button = button_rect(capsule);
        x >= button.left && x < button.right && y >= button.top && y < button.bottom
    }

    fn paint_round_rect(dc: HDC, rect: &RECT, fill: COLORREF, border: COLORREF, radius: i32) {
        unsafe {
            let brush = CreateSolidBrush(fill);
            let pen = CreatePen(PS_SOLID, (radius / 6).max(1), border);
            let previous_brush = SelectObject(dc, HGDIOBJ(brush.0));
            let previous_pen = SelectObject(dc, HGDIOBJ(pen.0));
            let _ = RoundRect(
                dc,
                rect.left,
                rect.top,
                rect.right,
                rect.bottom,
                radius,
                radius,
            );
            SelectObject(dc, previous_brush);
            SelectObject(dc, previous_pen);
            let _ = DeleteObject(HGDIOBJ(brush.0));
            let _ = DeleteObject(HGDIOBJ(pen.0));
        }
    }

    fn paint_text(
        dc: HDC,
        text: &str,
        mut rect: RECT,
        color: COLORREF,
        scale: f32,
        centered: bool,
    ) {
        unsafe {
            let font = CreateFontW(
                -(13.0 * scale).round() as i32,
                0,
                0,
                0,
                500,
                0,
                0,
                0,
                Default::default(),
                Default::default(),
                Default::default(),
                CLEARTYPE_QUALITY,
                0,
                w!("Microsoft YaHei UI"),
            );
            let previous_font = SelectObject(dc, HGDIOBJ(font.0));
            SetBkMode(dc, TRANSPARENT);
            SetTextColor(dc, color);
            let mut wide = text.encode_utf16().collect::<Vec<_>>();
            let format = if centered {
                windows::Win32::Graphics::Gdi::DT_CENTER | DT_SINGLELINE | DT_VCENTER
            } else {
                DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS
            };
            DrawTextW(dc, &mut wide, &mut rect, format);
            SelectObject(dc, previous_font);
            let _ = DeleteObject(HGDIOBJ(font.0));
        }
    }

    fn paint_capsule(capsule: HWND, dc: HDC) {
        let mut client = RECT::default();
        unsafe {
            let _ = GetClientRect(capsule, &mut client);
        }
        let scale = unsafe { GetDpiForWindow(capsule) } as f32 / 96.0;
        let panel = COLORREF(0x002a_170f);
        let background = unsafe { CreateSolidBrush(COLORREF(0)) };
        unsafe {
            FillRect(dc, &client, background);
            let _ = DeleteObject(HGDIOBJ(background.0));
        }
        paint_round_rect(dc, &client, panel, panel, (12.0 * scale).round() as i32);
        let button = button_rect(capsule);
        paint_round_rect(
            dc,
            &button,
            COLORREF(0x00eb_6325),
            COLORREF(0x00f7_a36d),
            (6.0 * scale).round() as i32,
        );
        let left_margin = (16.0 * scale).round() as i32;
        let gap = (16.0 * scale).round() as i32;
        let label = RECT {
            left: client.left + left_margin,
            top: client.top,
            right: (button.left - gap).max(client.left + left_margin + 1),
            bottom: client.bottom,
        };
        paint_text(
            dc,
            "Agent 正在操作",
            label,
            COLORREF(0x00fc_faf8),
            scale,
            false,
        );
        paint_text(dc, "我来接管", button, COLORREF(0x00ff_ffff), scale, true);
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
