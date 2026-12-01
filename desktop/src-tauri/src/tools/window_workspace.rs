//! Windows 独立工具窗口。工具正文沿用独立子窗口，切换只改变可见性。

use super::{close_tool_at, window_chrome, CloseTarget, ToolsHost};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, Window, WindowBuilder, WindowEvent,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    SetWindowPos, ShowWindow, HWND_TOP, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE,
};

pub(super) const LABEL: &str = "aaw-tools-workspace";
const TAB_HEIGHT: f64 = 40.0;
const CONFIRM_HEIGHT: f64 = 44.0;

#[derive(Clone, Serialize)]
pub(super) struct Tab {
    id: String,
    name: String,
}

#[derive(Clone, Default, Serialize)]
pub(super) struct Tabs {
    entries: Vec<Tab>,
    active: Option<String>,
    confirm: bool,
    revision: u64,
}

impl Tabs {
    fn open(&mut self, id: &str, name: &str) {
        if !self.contains(id) {
            self.entries.push(Tab {
                id: id.into(),
                name: name.into(),
            });
            self.confirm = false;
        }
        self.active = Some(id.into());
        self.revision += 1;
    }

    fn contains(&self, id: &str) -> bool {
        self.entries.iter().any(|tab| tab.id == id)
    }

    fn remove(&mut self, id: &str) -> bool {
        let Some(index) = self.entries.iter().position(|tab| tab.id == id) else {
            return false;
        };
        self.entries.remove(index);
        self.confirm = false;
        self.revision += 1;
        if self.active.as_deref() == Some(id) {
            self.active = self
                .entries
                .get(index)
                .or_else(|| self.entries.last())
                .map(|tab| tab.id.clone());
        }
        true
    }

    fn close_request(&mut self) -> Vec<String> {
        self.confirm = self.entries.len() > 1;
        if self.confirm {
            Vec::new()
        } else {
            self.ids()
        }
    }

    fn resolve_close(&mut self, confirmed: bool) -> Vec<String> {
        if std::mem::take(&mut self.confirm) && confirmed {
            self.ids()
        } else {
            Vec::new()
        }
    }

    fn ids(&self) -> Vec<String> {
        self.entries.iter().map(|tab| tab.id.clone()).collect()
    }
}

#[derive(Default)]
pub(super) struct Workspace {
    // 仅创建窗口的后台任务使用。窗口事件只读取 tabs，避免 WebView2 建窗互相等待。
    build: Mutex<()>,
    tabs: Mutex<Tabs>,
}

pub(super) fn snapshot(app: &AppHandle) -> Result<Tabs, String> {
    app.state::<ToolsHost>()
        .window_workspace
        .tabs
        .lock()
        .map(|tabs| tabs.clone())
        .map_err(|error| error.to_string())
}

fn ensure_window(app: &AppHandle) -> Result<Window, String> {
    let host = app.state::<ToolsHost>();
    let _building = host
        .window_workspace
        .build
        .lock()
        .map_err(|error| error.to_string())?;
    if let Some(window) = app.get_window(LABEL) {
        return Ok(window);
    }
    let window = WindowBuilder::new(app, LABEL)
        .title("工具 · AAW")
        .inner_size(880.0, 640.0 + TAB_HEIGHT)
        .min_inner_size(420.0, 320.0 + TAB_HEIGHT)
        .decorations(false)
        .visible(false)
        .build()
        .map_err(|error| error.to_string())?;
    if let Err(error) = window_chrome::mount(&window, "工具", TAB_HEIGHT) {
        let _ = window.destroy();
        return Err(error.to_string());
    }
    let owner = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = request_close(&owner);
        }
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => refresh(&owner, false),
        _ => {}
    });
    Ok(window)
}

pub(super) fn create_tool(
    app: &AppHandle,
    label: &str,
    title: &str,
    url: Url,
    script: &str,
) -> Result<Window, String> {
    let parent = ensure_window(app)?;
    WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url))
        .title(title)
        .parent_raw(parent.hwnd().map_err(|error| error.to_string())?)
        .initialization_script(script)
        .devtools(cfg!(debug_assertions))
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .inner_size(1.0, 1.0)
        .build()
        .map(|view| view.as_ref().window())
        .map_err(|error| format!("创建工具界面失败：{error}"))
}

pub(super) fn reveal(window: &Window) -> Result<(), String> {
    let app = window.app_handle();
    let host = app.state::<ToolsHost>();
    let session = host.session(window.label())?;
    host.window_workspace
        .tabs
        .lock()
        .map_err(|error| error.to_string())?
        .open(&session.tool_id, &session.name);
    refresh(app, true);
    Ok(())
}

pub(super) fn remove_tab(app: &AppHandle, id: &str) {
    let host = app.state::<ToolsHost>();
    let removed = host
        .window_workspace
        .tabs
        .lock()
        .is_ok_and(|mut tabs| tabs.remove(id));
    if removed {
        refresh(app, false);
    }
}

fn refresh(app: &AppHandle, focus: bool) {
    let owner = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let (Some(window), Ok(tabs)) = (owner.get_window(LABEL), snapshot(&owner)) {
            let _ = paint(&window, &tabs, focus);
        }
    });
}

fn paint(window: &Window, tabs: &Tabs, focus: bool) -> tauri::Result<()> {
    if tabs.entries.is_empty() {
        window.hide()?;
        window.set_always_on_top(false)?;
    }
    let show_window = focus && !tabs.entries.is_empty();
    if show_window {
        window.unminimize()?;
    }
    let scale = window.scale_factor()?;
    let size = window.inner_size()?;
    if size.width == 0 || size.height == 0 {
        return Ok(());
    }
    let bar_height = if tabs.confirm {
        TAB_HEIGHT + CONFIRM_HEIGHT
    } else {
        TAB_HEIGHT
    };
    let top = (bar_height * scale).round() as u32;
    let app = window.app_handle();
    if let Some(bar) = app.get_webview(&window_chrome::chrome_label(LABEL)) {
        bar.set_size(tauri::PhysicalSize::new(size.width, top))?;
        bar.eval(format!(
            "window.renderToolCaption?.({})",
            serde_json::json!({
                "tabs": tabs,
                "pinned": window.is_always_on_top()?,
                "maximized": window.is_maximized()?,
            })
        ))?;
    }
    for tab in &tabs.entries {
        let Some(body) = app.get_window(&format!("tool-{}", tab.id)) else {
            continue;
        };
        let handle = body.hwnd()?.0;
        unsafe {
            if tabs.active.as_deref() == Some(&tab.id) {
                SetWindowPos(
                    handle,
                    HWND_TOP,
                    0,
                    top as i32,
                    size.width as i32,
                    size.height.saturating_sub(top) as i32,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            } else {
                ShowWindow(handle, SW_HIDE);
            }
        }
    }
    if show_window {
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}

fn edit_tabs<T>(app: &AppHandle, edit: impl FnOnce(&mut Tabs) -> T) -> Result<T, String> {
    let host = app.state::<ToolsHost>();
    let mut tabs = host
        .window_workspace
        .tabs
        .lock()
        .map_err(|error| error.to_string())?;
    let result = edit(&mut tabs);
    tabs.revision += 1;
    Ok(result)
}

pub(super) fn activate(app: &AppHandle, id: &str) -> Result<(), String> {
    edit_tabs(app, |tabs| {
        if tabs.contains(id) {
            tabs.active = Some(id.into());
        }
    })?;
    refresh(app, false);
    Ok(())
}

pub(super) fn close_tab(app: &AppHandle, id: &str) -> Result<(), String> {
    if snapshot(app)?.contains(id) {
        close_ids(app, [id.to_owned()]);
    }
    Ok(())
}

pub(super) fn request_close(app: &AppHandle) -> Result<(), String> {
    let (ids, confirm) = edit_tabs(app, |tabs| {
        let ids = tabs.close_request();
        (ids, tabs.confirm)
    })?;
    refresh(app, false);
    if confirm {
        if let Some(bar) = app.get_webview(&window_chrome::chrome_label(LABEL)) {
            let _ = bar.set_focus();
        }
    }
    close_ids(app, ids);
    Ok(())
}

pub(super) fn resolve_close(app: &AppHandle, confirmed: bool) -> Result<(), String> {
    let ids = edit_tabs(app, |tabs| tabs.resolve_close(confirmed))?;
    refresh(app, false);
    close_ids(app, ids);
    Ok(())
}

fn close_ids(app: &AppHandle, ids: impl IntoIterator<Item = String>) {
    let host = app.state::<ToolsHost>();
    let sessions: Vec<_> = ids
        .into_iter()
        .filter_map(|id| {
            host.session(&format!("tool-{id}"))
                .ok()
                .map(|session| (id, session))
        })
        .collect();
    if sessions.is_empty() {
        return;
    }
    let owner = app.clone();
    tauri::async_runtime::spawn(async move {
        for (id, session) in sessions {
            if let Err(error) = close_tool_at(&owner, &id, CloseTarget::Workspace(session)).await {
                eprintln!("[aaw-tools] 关闭工具标签失败：{error}");
                if let Some(bar) = owner.get_webview(&window_chrome::chrome_label(LABEL)) {
                    let _ = bar.eval("window.showToolCaptionError?.()");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::Tabs;

    #[test]
    fn focuses_the_existing_tab_and_uses_a_neighbor_when_it_closes() {
        let mut tabs = Tabs::default();
        tabs.open("a", "甲");
        tabs.open("b", "乙");
        tabs.open("c", "丙");
        tabs.open("b", "乙");
        assert_eq!(tabs.ids(), ["a", "b", "c"]);
        tabs.remove("b");
        assert_eq!(tabs.active.as_deref(), Some("c"));
        tabs.remove("a");
        assert_eq!(tabs.active.as_deref(), Some("c"));
        tabs.remove("c");
        assert_eq!(tabs.active, None);
    }

    #[test]
    fn requires_current_confirmation_before_closing_multiple_tabs() {
        let mut tabs = Tabs::default();
        tabs.open("a", "甲");
        assert_eq!(tabs.close_request(), ["a"]);
        tabs.open("b", "乙");
        assert!(tabs.close_request().is_empty());
        assert!(tabs.resolve_close(false).is_empty());
        assert!(tabs.resolve_close(true).is_empty());
        tabs.close_request();
        tabs.open("c", "丙");
        assert!(tabs.resolve_close(true).is_empty());
        tabs.close_request();
        assert_eq!(tabs.resolve_close(true), ["a", "b", "c"]);
        assert!(tabs.resolve_close(true).is_empty());
    }
}
