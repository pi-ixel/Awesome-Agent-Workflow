//! 独立工具窗口的标题栏与工具正文使用各自的 WebView。

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewBuilder, WebviewUrl,
    Window,
};
#[cfg(not(windows))]
use tauri::{PhysicalPosition, PhysicalSize, Rect, WindowBuilder, WindowEvent};

#[cfg(not(windows))]
const TITLEBAR_HEIGHT: f64 = 36.0;
const TITLEBAR_PATH: &str = "tool-titlebar/index.html";

pub(super) fn chrome_label(label: &str) -> String {
    format!("aaw-titlebar-{label}")
}

fn is_titlebar_url(app: &AppHandle, url: &Url) -> bool {
    if url.path() != format!("/{TITLEBAR_PATH}") {
        return false;
    }
    matches!(
        (url.scheme(), url.host_str()),
        ("http" | "https", Some("tauri.localhost")) | ("tauri", Some("localhost"))
    ) || (tauri::is_dev()
        && app
            .config()
            .build
            .dev_url
            .as_ref()
            .is_some_and(|dev_url| dev_url.origin() == url.origin()))
}

#[cfg(not(windows))]
pub(super) fn create(
    app: &AppHandle,
    label: &str,
    title: &str,
    url: Url,
    script: &str,
) -> tauri::Result<Window> {
    let window = WindowBuilder::new(app, label)
        .title(title)
        .inner_size(880.0, 640.0 + TITLEBAR_HEIGHT)
        .min_inner_size(420.0, 320.0 + TITLEBAR_HEIGHT)
        .decorations(false)
        .visible(false)
        .build()?;
    if let Err(error) = attach_views(&window, title, url, script) {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(window)
}

pub(super) fn mount(window: &Window, title: &str, height: f64) -> tauri::Result<Webview> {
    let title = serde_json::Value::String(title.to_owned());
    let app = window.app_handle().clone();
    window.add_child(
        WebviewBuilder::new(
            chrome_label(window.label()),
            WebviewUrl::App(TITLEBAR_PATH.into()),
        )
        .initialization_script(format!("window.__aawToolTitle = {title};"))
        .on_navigation(move |url| is_titlebar_url(&app, url))
        .focused(false),
        LogicalPosition::new(0, 0),
        LogicalSize::new(880.0, height),
    )
}

#[cfg(not(windows))]
fn attach_views(window: &Window, title: &str, url: Url, script: &str) -> tauri::Result<()> {
    let titlebar = mount(window, title, TITLEBAR_HEIGHT)?;
    let body = window.add_child(
        WebviewBuilder::new(window.label(), WebviewUrl::CustomProtocol(url))
            .initialization_script(script)
            .devtools(cfg!(debug_assertions)),
        LogicalPosition::new(0.0, TITLEBAR_HEIGHT),
        LogicalSize::new(880.0, 640.0),
    )?;

    let layout = move |size: PhysicalSize<u32>, scale: f64| {
        let height = (TITLEBAR_HEIGHT * scale).round() as u32;
        titlebar.set_size(PhysicalSize::new(size.width, height))?;
        body.set_bounds(Rect {
            position: PhysicalPosition::new(0, height as i32).into(),
            size: PhysicalSize::new(size.width, size.height.saturating_sub(height)).into(),
        })
    };
    layout(window.inner_size()?, window.scale_factor()?)?;
    let owner = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(size) => {
            if let Ok(scale) = owner.scale_factor() {
                let _ = layout(*size, scale);
            }
        }
        WindowEvent::ScaleFactorChanged {
            scale_factor,
            new_inner_size,
            ..
        } => {
            let _ = layout(*new_inner_size, *scale_factor);
        }
        _ => {}
    });
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum CaptionAction {
    Read,
    TogglePin,
    Minimize,
    ToggleMaximize,
    Close,
    Drag,
    #[cfg(windows)]
    Activate,
    #[cfg(windows)]
    CloseTab,
    #[cfg(windows)]
    CancelClose,
    #[cfg(windows)]
    ConfirmClose,
}

#[derive(Serialize)]
pub(crate) struct CaptionState {
    pinned: bool,
    maximized: bool,
    #[cfg(windows)]
    tabs: super::window_workspace::Tabs,
}

#[tauri::command]
pub(crate) fn tools_window_caption(
    webview: Webview,
    action: CaptionAction,
    tool_id: Option<String>,
) -> Result<Option<CaptionState>, String> {
    let window = webview.window();
    #[cfg(windows)]
    let is_tool_window = window.label() == super::window_workspace::LABEL;
    #[cfg(not(windows))]
    let is_tool_window = window.label().starts_with("tool-");
    if !is_tool_window
        || webview.label() != chrome_label(window.label())
        || !webview
            .url()
            .is_ok_and(|url| is_titlebar_url(window.app_handle(), &url))
    {
        return Err("只有工具窗口标题栏可以控制当前窗口。".into());
    }
    apply_caption_action(&window, action, tool_id.as_deref())
}

fn apply_caption_action(
    window: &Window,
    action: CaptionAction,
    tool_id: Option<&str>,
) -> Result<Option<CaptionState>, String> {
    let native = |error: tauri::Error| error.to_string();
    #[cfg(windows)]
    use super::window_workspace as workspace;
    #[cfg(not(windows))]
    let _ = tool_id;
    match action {
        CaptionAction::Read => {}
        CaptionAction::TogglePin => window
            .set_always_on_top(!window.is_always_on_top().map_err(native)?)
            .map_err(native)?,
        CaptionAction::Minimize => window.minimize().map_err(native)?,
        CaptionAction::ToggleMaximize if window.is_maximized().map_err(native)? => {
            window.unmaximize().map_err(native)?
        }
        CaptionAction::ToggleMaximize => window.maximize().map_err(native)?,
        #[cfg(windows)]
        CaptionAction::Close => workspace::request_close(window.app_handle())?,
        #[cfg(not(windows))]
        CaptionAction::Close => {
            window.close().map_err(native)?;
            return Ok(None);
        }
        #[cfg(windows)]
        CaptionAction::Activate => {
            workspace::activate(window.app_handle(), tool_id.ok_or("缺少工具 ID。")?)?
        }
        #[cfg(windows)]
        CaptionAction::CloseTab => {
            workspace::close_tab(window.app_handle(), tool_id.ok_or("缺少工具 ID。")?)?
        }
        #[cfg(windows)]
        CaptionAction::CancelClose => workspace::resolve_close(window.app_handle(), false)?,
        #[cfg(windows)]
        CaptionAction::ConfirmClose => workspace::resolve_close(window.app_handle(), true)?,
        CaptionAction::Drag => {
            window.start_dragging().map_err(native)?;
            return Ok(None);
        }
    }
    Ok(Some(CaptionState {
        pinned: window.is_always_on_top().map_err(native)?,
        maximized: window.is_maximized().map_err(native)?,
        #[cfg(windows)]
        tabs: workspace::snapshot(window.app_handle())?,
    }))
}
