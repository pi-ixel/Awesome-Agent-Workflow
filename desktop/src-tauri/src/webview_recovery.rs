//! 主页面退出后无法再接收前端事件。恢复入口和确认框都必须由原生窗口提供。
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        ICoreWebView2ProcessFailedEventArgs, ICoreWebView2ProcessFailedEventArgs2,
    },
    NavigationCompletedEventHandler, ProcessFailedEventHandler,
};
use windows_core::{BOOL, Interface};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    Renderer,
    Browser,
}

fn classify(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> Option<Failure> {
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => Some(Failure::Renderer),
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => Some(Failure::Browser),
        // 子框架、GPU、工具进程退出或暂时无响应均不代表整个页面已经退出。
        _ => None,
    }
}

pub(crate) fn failure(args: Option<&ICoreWebView2ProcessFailedEventArgs>) -> Option<Failure> {
    let mut kind = Default::default();
    unsafe { args?.ProcessFailedKind(&mut kind) }.ok()?;
    classify(kind)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Action {
    Reload,
    Restart,
    Quit,
}

#[derive(Debug, PartialEq, Eq)]
enum Decision {
    Cancel,
    AskAgain,
    Proceed,
}

#[derive(Default)]
struct Recovery {
    failed: Option<Failure>,
    is_prompting: bool,
    is_reloading: bool,
}

impl Recovery {
    fn record(&mut self, failure: Failure) -> bool {
        let is_new = self.failed.is_none() || self.is_reloading;
        if self.is_reloading || failure == Failure::Browser {
            self.failed = Some(Failure::Browser);
        } else if self.failed.is_none() {
            self.failed = Some(failure);
        }
        self.is_reloading = false;
        is_new
    }

    fn begin(&mut self, is_quit: bool) -> Option<Action> {
        let failure = self.failed?;
        if self.is_prompting {
            return None;
        }
        self.is_prompting = true;
        Some(if is_quit {
            Action::Quit
        } else if failure == Failure::Browser || self.is_reloading {
            Action::Restart
        } else {
            Action::Reload
        })
    }

    fn navigation_completed(&mut self, success: bool) {
        if success && self.failed == Some(Failure::Renderer) {
            self.failed = None;
            self.is_reloading = false;
        }
    }

    fn decide(&mut self, action: Action, approved: bool) -> Decision {
        self.is_prompting = false;
        if !approved || self.failed.is_none() {
            return Decision::Cancel;
        }
        if action == Action::Reload && self.failed == Some(Failure::Browser) {
            // 确认加载期间浏览器进程也退出了。加载许可不能代替重启许可。
            return Decision::AskAgain;
        }
        self.is_reloading = action == Action::Reload;
        self.is_prompting = !self.is_reloading;
        Decision::Proceed
    }
}

pub(crate) fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    app.manage(Mutex::new(Recovery::default()));
    window.with_webview(move |platform| {
        // Wry 的 Finished 也会在导航失败时发出。只有成功加载才能解除恢复状态。
        let handle = app.clone();
        let completed = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let mut success = BOOL::default();
            if let Some(args) = args
                && unsafe { args.IsSuccess(&mut success) }.is_ok()
                && let Ok(mut state) = handle.state::<Mutex<Recovery>>().lock()
            {
                state.navigation_completed(success.as_bool());
            }
            Ok(())
        }));
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(failure) = failure(args.as_ref()) else {
                return Ok(());
            };
            let reason = args.and_then(|args| {
                let mut reason = Default::default();
                let details = args.cast::<ICoreWebView2ProcessFailedEventArgs2>().ok()?;
                unsafe { details.Reason(&mut reason) }.ok()?;
                Some(reason.0)
            });
            crate::diagnostics::log(
                "error",
                "webview2",
                "工作台显示进程退出",
                serde_json::json!({"process": format!("{failure:?}"), "reason": reason}),
            );
            report(&app, failure);
            Ok(())
        }));
        if let Err(error) = unsafe {
            platform.controller().CoreWebView2().and_then(|core| {
                core.add_ProcessFailed(&handler, &mut 0)?;
                core.add_NavigationCompleted(&completed, &mut 0)
            })
        } {
            eprintln!("工作台进程监听失败: {error}");
        }
    })
}

fn report(app: &AppHandle, failure: Failure) {
    let state = app.state::<Mutex<Recovery>>();
    let is_new = state.lock().is_ok_and(|mut state| state.record(failure));
    if is_new {
        // 先退出 WebView2 回调，再让系统显示确认框，避免嵌套消息循环。
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            offer(&app, false);
        });
    }
}

/// 返回 true 表示主页面已经退出，不能再把关闭请求转发给前端。
pub(crate) fn offer(app: &AppHandle, is_quit: bool) -> bool {
    let Some(state) = app.try_state::<Mutex<Recovery>>() else {
        return false;
    };
    let Ok(mut state) = state.lock() else {
        return false;
    };
    if state.failed.is_none() {
        return false;
    }
    if app.state::<crate::desktop_update::Updates>().installing() {
        return true;
    }
    let Some(window) = app.get_window("main") else {
        return true;
    };
    let Some(action) = state.begin(is_quit) else {
        return true;
    };
    drop(state);
    let label = match action {
        Action::Reload => "重新加载工作台",
        Action::Restart => "重启 AAW Desktop",
        Action::Quit => "完全退出",
    };
    let handle = app.clone();
    app.dialog()
        .message(format!(
            "工作台显示进程意外退出。{label}会中断正在运行的任务和终端，未保存的更改可能丢失。\n\n如果系统内存不足，请先释放内存。选择“稍后处理”后，可从系统托盘重新打开 AAW Desktop 进行恢复。"
        ))
        .title("AAW Desktop · 工作台不可用")
        .kind(MessageDialogKind::Error)
        .parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom(label.into(), "稍后处理".into()))
        .show(move |approved| resolve(&handle, action, approved));
    true
}

fn resolve(app: &AppHandle, action: Action, approved: bool) {
    let state = app.state::<Mutex<Recovery>>();
    let can_proceed = approved && !app.state::<crate::desktop_update::Updates>().installing();
    let decision = state
        .lock()
        .map(|mut state| state.decide(action, can_proceed));
    match decision {
        Err(_) | Ok(Decision::Cancel) => return,
        Ok(Decision::AskAgain) => {
            offer(app, false);
            return;
        }
        Ok(Decision::Proceed) => {}
    }
    if action == Action::Reload {
        reload(app);
        return;
    }
    if crate::tools::guide::defer_exit_for_editor(app) {
        if let Ok(mut state) = app.state::<Mutex<Recovery>>().lock() {
            state.is_prompting = false;
        }
        return;
    }
    if action == Action::Restart
        && let Err(error) = crate::notification_links::spawn_recovery()
    {
        if let Ok(mut state) = state.lock() {
            state.is_prompting = false;
        }
        app.dialog()
            .message(format!(
                "启动新工作台失败。当前实例仍在运行，可从托盘重试。\n\n{error}"
            ))
            .title("AAW Desktop · 重启失败")
            .kind(MessageDialogKind::Error)
            .show(|_| {});
        return;
    }
    // 与正常退出保持一致，先由 RunEvent::Exit 收尾，再由系统释放实例锁。
    app.exit(0);
}

fn reload(app: &AppHandle) {
    let handle = app.clone();
    // 挂了网页子视图后 get_webview_window("main") 会返回空。直接检查 COM 调用结果，
    // 普通 Webview::reload 只能判断消息是否投递成功。
    let queued = app.get_webview("main").is_some_and(|main| {
        main.with_webview(move |platform| {
            if unsafe {
                platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.Reload())
            }
            .is_err()
            {
                report(&handle, Failure::Browser);
            }
        })
        .is_ok()
    });
    if !queued {
        report(app, Failure::Browser);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
    };

    #[test]
    fn only_top_level_process_exits_need_intervention() {
        for kind in [
            COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
            COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
        ] {
            assert_eq!(classify(kind), None);
        }
        assert_eq!(
            classify(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED),
            Some(Failure::Renderer)
        );
        assert_eq!(
            classify(COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED),
            Some(Failure::Browser)
        );
        assert_eq!(failure(None), None);
    }

    #[test]
    fn renderer_reloads_only_after_confirmation_and_releases_the_exit_guard() {
        let mut state = Recovery::default();
        assert_eq!(state.begin(true), None);
        assert!(state.record(Failure::Renderer));
        assert_eq!(state.begin(false), Some(Action::Reload));
        assert_eq!(state.begin(true), None);
        assert_eq!(state.decide(Action::Reload, false), Decision::Cancel);
        assert!(!state.record(Failure::Renderer));
        assert_eq!(state.begin(false), Some(Action::Reload));
        assert_eq!(state.decide(Action::Reload, true), Decision::Proceed);
        state.navigation_completed(false);
        assert_eq!(state.failed, Some(Failure::Renderer));
        state.navigation_completed(true);
        assert_eq!(state.begin(true), None);
        assert_eq!(state.begin(false), None);
    }

    #[test]
    fn browser_exit_overrides_renderer_but_requires_separate_restart_consent() {
        let mut state = Recovery::default();
        assert!(state.record(Failure::Renderer));
        assert_eq!(state.begin(false), Some(Action::Reload));
        assert!(!state.record(Failure::Browser));
        assert!(!state.record(Failure::Renderer));
        assert_eq!(state.decide(Action::Reload, true), Decision::AskAgain);
        assert_eq!(state.begin(false), Some(Action::Restart));
        assert_eq!(state.decide(Action::Restart, false), Decision::Cancel);
        assert_eq!(state.begin(true), Some(Action::Quit));
        assert_eq!(state.decide(Action::Quit, true), Decision::Proceed);
        assert_eq!(state.begin(true), None);
    }

    #[test]
    fn failed_reload_never_retries_or_restarts_automatically() {
        let mut state = Recovery::default();
        assert!(state.record(Failure::Renderer));
        assert_eq!(state.begin(false), Some(Action::Reload));
        assert_eq!(state.decide(Action::Reload, true), Decision::Proceed);
        assert!(state.record(Failure::Renderer));
        state.navigation_completed(true);
        assert_eq!(state.begin(false), Some(Action::Restart));
        assert!(!state.record(Failure::Browser));
        assert_eq!(state.decide(Action::Restart, true), Decision::Proceed);
        assert_eq!(state.begin(false), None);
    }
}
