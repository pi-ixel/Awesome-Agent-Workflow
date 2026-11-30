//! 工具会话的展示适配。独立窗口和工作台标签共用同一个工具 WebView 契约。

use super::{catalog, ToolsHost};
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const WORKSHOP_SETTINGS: &str = "aaw-desktop.tools-workshop.v1";

fn wants_topmost(preferences: &Value) -> bool {
    let owner =
        catalog::owner_of(preferences).map_or_else(|| "guest".into(), |id| format!("user:{id}"));
    catalog::decode(preferences.get(WORKSHOP_SETTINGS))
        .and_then(|settings| {
            settings
                .get("topmostToolWindows")?
                .get(owner.as_str())?
                .as_bool()
        })
        .unwrap_or(false)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) enum Target {
    #[default]
    Window,
    Tab(String),
}

impl Target {
    pub(super) fn from_view_key(key: Option<String>) -> Result<Self, String> {
        match key {
            None => Ok(Self::Window),
            Some(key) if cfg!(windows) && !key.is_empty() && key.len() <= 8192 => {
                Ok(Self::Tab(key))
            }
            Some(_) => Err("当前环境无法在工作台标签中运行工具。".into()),
        }
    }

    pub(super) fn is_tab(&self, key: &str) -> bool {
        matches!(self, Self::Tab(current) if current == key)
    }

    pub(super) fn create(
        &self,
        app: &AppHandle,
        label: &str,
        name: &str,
        url: Url,
        script: &str,
    ) -> Result<WebviewWindow, String> {
        let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url))
            .title(format!("{name} · 工具"))
            .visible(false)
            .initialization_script(script)
            .devtools(cfg!(debug_assertions));
        let builder = match self {
            Self::Window => builder
                .inner_size(880.0, 640.0)
                .min_inner_size(420.0, 320.0)
                .always_on_top(topmost(app)),
            Self::Tab(_) => {
                #[cfg(windows)]
                {
                    let parent = app.get_window("main").ok_or("主窗口已关闭。")?;
                    // 子 HWND 归工作台定位，Tauri 仍为工具保留独立的 window/webview
                    // 身份；主窗口的命令来源、权限和现有 WebView 不受改变。
                    let tool_origin = label.strip_prefix("tool-").unwrap_or(label).to_owned();
                    builder
                        .parent_raw(parent.hwnd().map_err(|error| error.to_string())?)
                        .on_navigation(move |url| {
                            url.as_str()
                                .parse()
                                .ok()
                                .and_then(|uri| super::protocol::split_request(&uri))
                                .is_some_and(|(id, _)| id == tool_origin)
                        })
                        .decorations(false)
                        .shadow(false)
                        .skip_taskbar(true)
                        .focused(false)
                        .inner_size(1.0, 1.0)
                }
                #[cfg(not(windows))]
                return Err("当前环境无法在工作台标签中运行工具。".into());
            }
        };
        builder
            .build()
            .map_err(|error| format!("创建工具界面失败：{error}"))
    }

    pub(super) fn reveal(&self, window: &WebviewWindow) -> Result<(), String> {
        if matches!(self, Self::Tab(_)) {
            // 由可见标签提供实际边界；在收到边界前保持隐藏。
            return Ok(());
        }
        // 置顶是可选显示策略，系统不接受时仍允许使用普通窗口。
        window.set_always_on_top(topmost(window.app_handle())).ok();
        window
            .show()
            .map_err(|error| format!("显示工具失败：{error}"))?;
        window.set_focus().ok();
        Ok(())
    }

    pub(super) fn conceal(&self, window: &WebviewWindow) -> Result<(), String> {
        #[cfg(windows)]
        if matches!(self, Self::Tab(_)) {
            use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
            let hwnd = window.hwnd().map_err(|error| error.to_string())?;
            // 标签由 SetWindowPos 直接显示，也用 Win32 隐藏，避免与宿主的可见状态缓存不一致。
            unsafe { ShowWindow(hwnd.0 as _, SW_HIDE) };
            return Ok(());
        }
        window.hide().map_err(|error| error.to_string())
    }
}

fn topmost(app: &AppHandle) -> bool {
    app.state::<ToolsHost>()
        .store()
        .and_then(|store| store.preferences())
        .as_ref()
        .is_ok_and(wants_topmost)
}

#[derive(Debug, Deserialize)]
pub(crate) struct Bounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    cutout: Option<Cutout>,
}

#[derive(Debug, Deserialize)]
struct Cutout {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl Bounds {
    #[cfg(windows)]
    pub(super) fn show(self, window: &WebviewWindow) -> Result<(), String> {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_SHOWWINDOW,
        };
        if self.x < 0
            || self.y < 0
            || !(1..=32768).contains(&self.width)
            || !(1..=32768).contains(&self.height)
        {
            return Err("工具面板的位置或大小无效。".into());
        }
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        self.set_cutout(windows::Win32::Foundation::HWND(hwnd.0))?;
        let visible = unsafe {
            SetWindowPos(
                hwnd.0 as _,
                HWND_TOP,
                self.x,
                self.y,
                self.width,
                self.height,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
        };
        if visible == 0 {
            return Err(format!(
                "无法显示工具面板：{}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    #[cfg(windows)]
    fn set_cutout(&self, hwnd: windows::Win32::Foundation::HWND) -> Result<(), String> {
        use windows::Win32::Graphics::Gdi::{
            CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_DIFF,
        };
        let error = || "无法设置工具面板的浮窗遮挡区域。".to_owned();
        // GDI 区域使用相对于无边框子窗口的物理像素。设置成功后由系统释放。
        unsafe {
            let Some(cutout) = &self.cutout else {
                return (SetWindowRgn(hwnd, None, true) != 0)
                    .then_some(())
                    .ok_or_else(error);
            };
            if cutout.left < 0
                || cutout.top < 0
                || cutout.right > self.width
                || cutout.bottom > self.height
                || cutout.left >= cutout.right
                || cutout.top >= cutout.bottom
            {
                return Err(error());
            }
            let region = CreateRectRgn(0, 0, self.width, self.height);
            if region.is_invalid() {
                return Err(error());
            }
            let excluded = CreateRectRgn(cutout.left, cutout.top, cutout.right, cutout.bottom);
            let combined = if excluded.is_invalid() {
                false
            } else {
                let result = CombineRgn(Some(region), Some(region), Some(excluded), RGN_DIFF);
                let _ = DeleteObject(excluded.into());
                result.0 != 0
            };
            if !combined || SetWindowRgn(hwnd, Some(region), true) == 0 {
                let _ = DeleteObject(region.into());
                return Err(error());
            }
            Ok(())
        }
    }

    #[cfg(not(windows))]
    pub(super) fn show(self, _window: &WebviewWindow) -> Result<(), String> {
        Err("当前环境无法在工作台标签中运行工具。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn uses_only_the_current_accounts_window_preference() {
        let mut preferences = json!({
            (WORKSHOP_SETTINGS): json!({"topmostToolWindows":{"user:alice":true,"guest":false}}).to_string()
        });
        assert!(!wants_topmost(&preferences));
        preferences["aaw-desktop.auth.v1"] = json!({"user":{"id":"alice"}});
        assert!(wants_topmost(&preferences));
        preferences["aaw-desktop.auth.v1"] = json!({"user":{"id":"bob"}});
        assert!(!wants_topmost(&preferences));
    }
}
