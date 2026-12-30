//! 工具会话的展示适配。独立窗口和工作台标签共用同一个工具 WebView 契约。

use serde::Deserialize;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, Window};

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
    ) -> Result<Window, String> {
        let title = format!("{name} · 工具");
        let created = match self {
            Self::Window => {
                #[cfg(windows)]
                {
                    return super::window_workspace::create_tool(app, label, &title, url, script);
                }
                #[cfg(not(windows))]
                super::window_chrome::create(app, label, &title, url, script)
            }
            Self::Tab(_) => {
                #[cfg(windows)]
                {
                    let parent = app.get_window("main").ok_or("主窗口已关闭。")?;
                    // 子 HWND 归工作台定位，Tauri 仍为工具保留独立的 window/webview
                    // 身份；主窗口的命令来源、权限和现有 WebView 不受改变。
                    let tool_origin = label.strip_prefix("tool-").unwrap_or(label).to_owned();
                    WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url))
                        .title(title)
                        .visible(false)
                        .initialization_script(script)
                        .devtools(cfg!(debug_assertions))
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
                        .build()
                        .map(|view| view.as_ref().window())
                }
                #[cfg(not(windows))]
                return Err("当前环境无法在工作台标签中运行工具。".into());
            }
        };
        created.map_err(|error| format!("创建工具界面失败：{error}"))
    }

    pub(super) fn reveal(&self, window: &Window) -> Result<(), String> {
        if matches!(self, Self::Tab(_)) {
            // 由可见标签提供实际边界；在收到边界前保持隐藏。
            return Ok(());
        }
        #[cfg(windows)]
        return super::window_workspace::reveal(window);
        #[cfg(not(windows))]
        {
            window
                .show()
                .map_err(|error| format!("显示工具失败：{error}"))?;
            window.unminimize().ok();
            window.set_focus().ok();
            Ok(())
        }
    }

    pub(super) fn conceal(&self, window: &Window) -> Result<(), String> {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
            let hwnd = window.hwnd().map_err(|error| error.to_string())?;
            unsafe { ShowWindow(hwnd.0 as _, SW_HIDE) };
            if matches!(self, Self::Window) {
                if let Some(id) = window.label().strip_prefix("tool-") {
                    super::window_workspace::remove_tab(window.app_handle(), id);
                }
            }
            return Ok(());
        }
        #[cfg(not(windows))]
        window.hide().map_err(|error| error.to_string())
    }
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
    pub(super) fn show(self, window: &Window) -> Result<(), String> {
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
    pub(super) fn show(self, _window: &Window) -> Result<(), String> {
        Err("当前环境无法在工作台标签中运行工具。".into())
    }
}
