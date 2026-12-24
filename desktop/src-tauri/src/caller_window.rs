//! 命令参数：调用方所在的窗口。
//!
//! 内嵌浏览器会往主窗口里加子 webview。`tauri::WebviewWindow` 参数只接受仅含
//! 一个 webview 的窗口，此时会在进入命令之前直接拒绝，表现为无关功能突然失效。
//! 供主窗口调用的命令用 `CallerWindow`：窗口里可以有其他网页，但只有窗口自己的
//! 页面能调用，内嵌网页不会因为身处主窗口而获得权限。

use std::ops::Deref;
use tauri::{
    ipc::{CommandArg, CommandItem, InvokeError},
    Runtime, Webview, Window, Wry,
};

pub struct CallerWindow<R: Runtime = Wry>(Window<R>);

impl<R: Runtime> Deref for CallerWindow<R> {
    type Target = Window<R>;

    fn deref(&self) -> &Window<R> {
        &self.0
    }
}

impl<'de, R: Runtime> CommandArg<'de, R> for CallerWindow<R> {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        let webview = Webview::from_command(command)?;
        let window = webview.window();
        if webview.label() != window.label() {
            return Err("内嵌网页不能调用此命令".into());
        }
        Ok(Self(window))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::{
        test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY},
        webview::{InvokeRequest, WebviewBuilder},
        LogicalPosition, LogicalSize, WebviewUrl, WebviewWindow,
    };

    #[tauri::command]
    fn caller<R: Runtime>(window: CallerWindow<R>) -> String {
        window.label().into()
    }

    #[tauri::command]
    fn single_page<R: Runtime>(window: WebviewWindow<R>) -> String {
        window.label().into()
    }

    struct Page(Webview<MockRuntime>);

    impl AsRef<Webview<MockRuntime>> for Page {
        fn as_ref(&self) -> &Webview<MockRuntime> {
            &self.0
        }
    }

    fn call(page: &Page, cmd: &str) -> Result<String, String> {
        get_ipc_response(
            page,
            InvokeRequest {
                cmd: cmd.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }
                    .parse()
                    .unwrap(),
                body: Default::default(),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .map(|body| body.deserialize().unwrap())
        .map_err(|error| error.as_str().unwrap_or_default().to_owned())
    }

    #[test]
    fn main_page_keeps_working_while_an_embedded_browser_is_open() {
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![caller, single_page])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::window::WindowBuilder::new(&app, "main").build().unwrap();
        let add = |label: &str| {
            let view = window.add_child(
                WebviewBuilder::new(label, WebviewUrl::default()),
                LogicalPosition::new(0, 0),
                LogicalSize::new(100, 100),
            );
            Page(view.unwrap())
        };
        let main = add("main");
        assert_eq!(call(&main, "caller"), Ok("main".into()));
        assert_eq!(call(&main, "single_page"), Ok("main".into()));

        let embedded = add("embedded-browser");
        assert_eq!(call(&main, "caller"), Ok("main".into()));
        // 记录 Tauri 的既有行为：同一窗口有其他网页时，WebviewWindow 参数会被拒绝。
        assert!(call(&main, "single_page").is_err());
        assert_eq!(call(&embedded, "caller"), Err("内嵌网页不能调用此命令".into()));
    }
}
