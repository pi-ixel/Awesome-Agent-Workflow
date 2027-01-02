use super::host::{BrowserHost, update_page};
use super::model::{RequestStatus, TabLifecycle};
use super::preview::LocalPreview;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{cell::Cell, rc::Rc};
use tauri::{AppHandle, Manager, Webview};
use webview2_com::{
    CoTaskMemPWSTR, ContentLoadingEventHandler, DocumentTitleChangedEventHandler,
    FaviconChangedEventHandler, GetFaviconCompletedHandler, HistoryChangedEventHandler,
    NavigationCompletedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, ICoreWebView2, ICoreWebView2_13, ICoreWebView2_15,
        ICoreWebView2_19, ICoreWebView2Controller,
    },
    SourceChangedEventHandler,
};
use windows_core::{BOOL, Interface, PWSTR};

/// 只在新建原生视图前查询系统低内存信号。没有信号或查询不可用时允许继续。
pub(super) fn check_memory_before_open() -> Result<(), String> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Memory::{
            CreateMemoryResourceNotification, LowMemoryResourceNotification,
            QueryMemoryResourceNotification,
        },
    };
    let mut low = 0;
    let signal = unsafe {
        let handle = CreateMemoryResourceNotification(LowMemoryResourceNotification);
        if handle.is_null() {
            None
        } else {
            let queried = QueryMemoryResourceNotification(handle, &mut low);
            CloseHandle(handle);
            (queried != 0).then_some(low != 0)
        }
    };
    check_memory_signal(signal)
}

fn check_memory_signal(is_low: Option<bool>) -> Result<(), String> {
    if is_low == Some(true) {
        return Err("Windows 报告可用内存不足，暂时无法打开新网页。请释放内存后重试。".into());
    }
    Ok(())
}

async fn with_controller<T: Send + 'static>(
    webview: &Webview,
    operation: impl FnOnce(ICoreWebView2Controller) -> windows_core::Result<T> + Send + 'static,
) -> Result<T, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    webview
        .with_webview(move |platform| {
            let result = operation(platform.controller());
            let _ = send.send(result.map_err(|error| error.to_string()));
        })
        .map_err(|error| error.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(5), receive)
        .await
        .map_err(|_| "WEBVIEW_DISPATCH_TIMEOUT")?
        .map_err(|_| "WEBVIEW_DISPATCH_FAILED")?
}

// Wry 同时隐藏子 HWND 和控制器。只唤醒控制器投递 CDP 输入，绝不显示子窗口。
pub(super) struct BackgroundInput(Webview);
impl Drop for BackgroundInput {
    fn drop(&mut self) {
        let _ = self.0.with_webview(|platform| unsafe {
            let controller = platform.controller();
            if hidden_child(&controller).unwrap_or(false) {
                let _ = controller.SetIsVisible(false);
            }
        });
    }
}
fn hidden_child(controller: &ICoreWebView2Controller) -> windows_core::Result<bool> {
    use windows::Win32::UI::WindowsAndMessaging::{GWL_STYLE, GetWindowLongW, WS_VISIBLE};
    let mut hwnd = windows::Win32::Foundation::HWND::default();
    unsafe {
        controller.ParentWindow(&mut hwnd)?;
        Ok(GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_VISIBLE.0 == 0)
    }
}
pub(super) async fn background_input(view: Webview) -> Result<Option<BackgroundInput>, String> {
    let child = view.clone();
    with_controller(&view, move |controller| unsafe {
        let mut visible = BOOL::default();
        controller.IsVisible(&mut visible)?;
        if !visible.as_bool() && hidden_child(&controller)? {
            controller.SetIsVisible(true)?;
            return Ok(Some(BackgroundInput(child)));
        }
        Ok(None)
    })
    .await
}

async fn with_core(
    webview: &Webview,
    operation: impl FnOnce(ICoreWebView2) -> windows_core::Result<()> + Send + 'static,
) -> Result<(), String> {
    with_controller(webview, move |controller| {
        unsafe { controller.CoreWebView2() }.and_then(operation)
    })
    .await
}

pub(super) async fn browser_process_id(webview: &Webview) -> Result<u32, String> {
    with_controller(webview, |controller| unsafe {
        let mut pid = 0;
        controller.CoreWebView2()?.BrowserProcessId(&mut pid)?;
        Ok(pid)
    })
    .await
}

pub(super) async fn observe_w3_cookies(app: &AppHandle, view: &Webview) -> Result<(), String> {
    use super::w3_session;
    use std::{collections::BTreeSet, sync::{Arc, Mutex}};
    use webview2_com::WebResourceResponseReceivedEventHandler;
    use windows_core::w;
    let (send, mut receive) = tokio::sync::mpsc::channel(1);
    let pending = Arc::new(Mutex::new(None::<(u64, u64, BTreeSet<w3_session::CookieKey>)>));
    let signals = pending.clone();
    with_core(view, move |core| unsafe {
        let handler = WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut uri = PWSTR::null();
                args.Request()?.Uri(&mut uri)?;
                let raw = CoTaskMemPWSTR::from(uri).to_string();
                if let Ok(url) = tauri::Url::parse(&raw)
                    && w3_session::trusted(&url)
                {
                    let response = args.Response()?;
                    let headers = response.Headers()?;
                    let mut changed = BOOL(0);
                    headers.Contains(w!("Set-Cookie"), &mut changed)?;
                    if changed.as_bool() {
                        let epoch = w3_session::generation();
                        let revision = w3_session::revision();
                        let mut expired = BTreeSet::new();
                        if let Ok(values) = headers.GetHeaders(w!("Set-Cookie")) {
                            let mut current = BOOL(0);
                            values.HasCurrentHeader(&mut current)?;
                            while current.as_bool() {
                                let (mut name, mut value) = (PWSTR::null(), PWSTR::null());
                                values.GetCurrentHeader(&mut name, &mut value)?;
                                let _ = CoTaskMemPWSTR::from(name);
                                let value = CoTaskMemPWSTR::from(value);
                                if let Some(key) = w3_session::expired_auth_cookie(&url, &value.to_string()) {
                                    expired.insert(key);
                                }
                                values.MoveNext(&mut current)?;
                            }
                        }
                        if let Ok(mut pending) = signals.lock() {
                            let item = pending.get_or_insert_with(|| (epoch, revision, BTreeSet::new()));
                            if item.0 != epoch || item.1 != revision {
                                *item = (epoch, revision, BTreeSet::new());
                            }
                            // 合并信号，避免普通 Cookie 更新占满队列后丢失注销。
                            item.2.extend(expired.into_iter().take(32usize.saturating_sub(item.2.len())));
                        }
                        let _ = send.try_send(());
                    }
                }
            }
            Ok(())
        }));
        core.cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2>()?
            .add_WebResourceResponseReceived(&handler, &mut 0)
    }).await?;
    let app = app.clone();
    let view = view.clone();
    tauri::async_runtime::spawn(async move {
        while receive.recv().await.is_some() {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            let signal = pending.lock().ok().and_then(|mut signal| signal.take());
            if let Some((epoch, revision, expired)) = signal {
                let _ = w3_session::observe(&app, &view, epoch, revision, expired).await;
            }
        }
    });
    Ok(())
}

pub(super) async fn set_zoom(webview: &Webview, zoom: f64) -> Result<f64, String> {
    with_controller(webview, move |controller| unsafe {
        controller.SetZoomFactor(zoom)?;
        let mut applied = 0.0;
        controller.ZoomFactor(&mut applied)?;
        Ok(applied)
    })
    .await
}

pub(super) async fn guard_local_files(
    webview: &Webview,
    preview: LocalPreview,
) -> Result<(), String> {
    use webview2_com::{
        WebResourceRequestedEventHandler,
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            ICoreWebView2_2, ICoreWebView2_22,
        },
    };
    use windows_core::w;

    with_core(webview, move |core| unsafe {
        core.cast::<ICoreWebView2_22>()?.AddWebResourceRequestedFilterWithRequestSourceKinds(
            w!("file:*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
        )?;
        let denied = core.cast::<ICoreWebView2_2>()?.Environment()?
            .CreateWebResourceResponse(None, 403, w!("Forbidden"), w!(""))?;
        let handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let allowed = (|| {
                    let mut uri = PWSTR::null();
                    args.Request().ok()?.Uri(&mut uri).ok()?;
                    let url = tauri::Url::parse(&CoTaskMemPWSTR::from(uri).to_string()).ok()?;
                    Some(preview.allows(&url))
                })().unwrap_or(false);
                if !allowed {
                    args.SetResponse(&denied)?;
                }
            }
            Ok(())
        }));
        core.add_WebResourceRequested(&handler, &mut 0)
    }).await
}

pub(super) async fn verify_profile(
    webview: &Webview,
    expected: String,
    directory: std::path::PathBuf,
) -> Result<(), String> {
    with_core(webview, move |core| {
        let profile = unsafe { core.cast::<ICoreWebView2_13>()?.Profile()? };
        let mut name = PWSTR::null();
        unsafe { profile.ProfileName(&mut name)? };
        let name = CoTaskMemPWSTR::from(name).to_string();
        let mut path = PWSTR::null();
        unsafe { profile.ProfilePath(&mut path)? };
        let path = std::path::PathBuf::from(CoTaskMemPWSTR::from(path).to_string());
        let mut private = BOOL(0);
        unsafe { profile.IsInPrivateModeEnabled(&mut private)? };
        let matches_directory = path
            .canonicalize()
            .ok()
            .zip(directory.canonicalize().ok())
            .is_some_and(|(path, root)| path != root && path.starts_with(root));
        if (name.eq_ignore_ascii_case(&expected) || (name.is_empty() && expected == "Default")) && !private.as_bool() && matches_directory {
            Ok(())
        } else {
            Err(windows_core::Error::new(
                windows_core::HRESULT(0x80004005u32 as i32),
                "WEBVIEW2_PROFILE_MISMATCH",
            ))
        }
    })
    .await
}

pub(super) async fn reset_site_permissions(webview: &Webview, origin: &str) -> Result<(), String> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
            COREWEBVIEW2_PERMISSION_STATE_DEFAULT, ICoreWebView2Profile4,
        },
        SetPermissionStateCompletedHandler,
    };
    for kind in [
        COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
    ] {
        let origin: Vec<u16> = origin.encode_utf16().chain([0]).collect();
        let (send, receive) = tokio::sync::oneshot::channel();
        with_core(webview, move |core| {
            let profile = unsafe { core.cast::<ICoreWebView2_13>()?.Profile()? };
            let profile = profile.cast::<ICoreWebView2Profile4>()?;
            let mut send = Some(send);
            let callback = SetPermissionStateCompletedHandler::create(Box::new(move |result| {
                if let Some(send) = send.take() {
                    let _ = send.send(result.map_err(|error| error.to_string()));
                }
                Ok(())
            }));
            unsafe {
                profile.SetPermissionState(
                    kind,
                    windows_core::PCWSTR(origin.as_ptr()),
                    COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
                    &callback,
                )
            }
        })
        .await?;
        tokio::time::timeout(std::time::Duration::from_secs(5), receive)
            .await
            .map_err(|_| "WEBVIEW_PERMISSION_TIMEOUT")?
            .map_err(|_| "WEBVIEW_PERMISSION_FAILED")??;
    }
    Ok(())
}

use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Deferral, ICoreWebView2NewWindowRequestedEventArgs,
};
type DeferredWindow = (
    ICoreWebView2NewWindowRequestedEventArgs,
    ICoreWebView2Deferral,
);
thread_local! {
    // COM 对象只在 WebView2 所属 UI 线程上访问。
    static WINDOWS:std::cell::RefCell<std::collections::BTreeMap<String,DeferredWindow>>=const{std::cell::RefCell::new(std::collections::BTreeMap::new())};
}
pub(super) async fn attach_window(
    view: &Webview,
    id: String,
    deadline: tokio::time::Instant,
) -> Result<(), String> {
    with_core(view, move |core| unsafe {
        let (args, deferral) = WINDOWS
            .with_borrow_mut(|m| m.remove(&id))
            .ok_or_else(windows_core::Error::empty)?;
        if tokio::time::Instant::now() >= deadline {
            let _ = args.SetHandled(true);
            deferral.Complete()?;
            return Err(windows_core::Error::empty());
        }
        let result = args.SetNewWindow(&core).and_then(|_| args.SetHandled(true));
        deferral.Complete()?;
        result
    })
    .await
}
pub(super) fn abandon_window(app: &AppHandle, id: String) {
    let _ = app.run_on_main_thread(move || {
        if let Some((args, deferral)) = WINDOWS.with_borrow_mut(|m| m.remove(&id)) {
            unsafe {
                let _ = args.SetHandled(true);
                let _ = deferral.Complete();
            }
        }
    });
}
pub(super) async fn observe_popups(
    view: &Webview,
    app: &AppHandle,
    session: &str,
    tab: &str,
    generation: u64,
) -> Result<(), String> {
    let app = app.clone();
    let session = session.to_owned();
    let tab = tab.to_owned();
    with_core(view, move |core| unsafe {
        let mut token = 0;
        core.add_NewWindowRequested(
            &webview2_com::NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut initiated = BOOL::default();
                    let mut uri = PWSTR::null();
                    args.IsUserInitiated(&mut initiated)?;
                    args.Uri(&mut uri)?;
                    let url = CoTaskMemPWSTR::from(uri).to_string();
                    let host = app.state::<BrowserHost>();
                    let request = host.runtime.lock().ok().and_then(|mut rt| {
                        super::popup::receive(
                            &mut rt,
                            &session,
                            &tab,
                            generation,
                            initiated.as_bool(),
                            url,
                        )
                    });
                    if let Some(request) = request {
                        let deferral = args.GetDeferral()?;
                        WINDOWS.with_borrow_mut(|m| m.insert(request.id.clone(), (args, deferral)));
                        request.start(app.clone());
                    } else if host
                        .runtime
                        .lock()
                        .is_ok_and(|rt| rt.spaces.get(&session).is_some_and(|s| s.agent_active))
                    {
                        update_page(&app, &session, &tab, generation, "PopupBlocked", |_| {});
                    }
                }
                Ok(())
            })),
            &mut token,
        )
    })
    .await
}

pub(super) async fn register_navigation(
    webview: &Webview,
    app: &AppHandle,
    session_id: &str,
    tab_id: &str,
    generation: u64,
) -> Result<(), String> {
    let app = app.clone();
    let session_id = session_id.to_owned();
    let tab_id = tab_id.to_owned();
    with_core(webview, move |core| {
        register_tab_presentation(&core, &app, &session_id, &tab_id, generation)?;
        let project = move |core: &ICoreWebView2| -> windows_core::Result<()> {
            let mut back = BOOL(0);
            let mut forward = BOOL(0);
            let mut source = PWSTR::null();
            unsafe {
                core.CanGoBack(&mut back)?;
                core.CanGoForward(&mut forward)?;
                core.Source(&mut source)?;
            }
            let source = CoTaskMemPWSTR::from(source).to_string();
            update_page(
                &app,
                &session_id,
                &tab_id,
                generation,
                "HistoryChanged",
                |tab| {
                    tab.navigation.can_go_back = back.as_bool();
                    tab.navigation.can_go_forward = forward.as_bool();
                    if !source.is_empty() {
                        tab.committed_url = Some(source);
                    }
                },
            );
            Ok(())
        };
        project(&core)?;
        let on_history = project.clone();
        let history = HistoryChangedEventHandler::create(Box::new(move |sender, _| {
            sender.as_ref().map_or(Ok(()), &on_history)
        }));
        let source = SourceChangedEventHandler::create(Box::new(move |sender, _| {
            sender.as_ref().map_or(Ok(()), &project)
        }));
        unsafe {
            core.add_HistoryChanged(&history, &mut 0)?;
            core.add_SourceChanged(&source, &mut 0)?;
        }
        Ok(())
    })
    .await
}

fn register_tab_presentation(
    core: &ICoreWebView2,
    app: &AppHandle,
    session_id: &str,
    tab_id: &str,
    generation: u64,
) -> windows_core::Result<()> {
    let (app, session_id, tab_id) = (app.clone(), session_id.to_owned(), tab_id.to_owned());
    let publish = move |update: Box<dyn FnOnce(&mut super::model::TabPresentation)>| {
        update_page(&app, &session_id, &tab_id, generation, "PresentationChanged", |tab| {
            update(&mut tab.presentation);
        });
    };
    let publish_title = publish.clone();
    let update_title = move |core: &ICoreWebView2| {
        let mut title = PWSTR::null();
        unsafe { core.DocumentTitle(&mut title)? };
        let title = CoTaskMemPWSTR::from(title).to_string();
        let title: String = title.trim().chars().take(512).collect();
        publish_title(Box::new(move |view| view.title = (!title.is_empty()).then_some(title)));
        Ok(())
    };
    let title_changed = update_title.clone();
    let title = DocumentTitleChangedEventHandler::create(Box::new(move |sender, _| {
        sender.as_ref().map_or(Ok(()), &title_changed)
    }));
    unsafe { core.add_DocumentTitleChanged(&title, &mut 0)? };

    let revision = Rc::new(Cell::new(0_u64));
    let invalidate = revision.clone();
    let content = ContentLoadingEventHandler::create(Box::new(move |_, _| {
        invalidate.set(invalidate.get().wrapping_add(1));
        Ok(())
    }));
    unsafe { core.add_ContentLoading(&content, &mut 0)? };
    let update_icon = move |core: &ICoreWebView2| {
        let Ok(core) = core.cast::<ICoreWebView2_15>() else { return Ok(()) };
        let current = revision.get().wrapping_add(1);
        revision.set(current);
        let revision = revision.clone();
        let publish = publish.clone();
        let callback = GetFaviconCompletedHandler::create(Box::new(move |status, stream| {
            if current != revision.get() {
                return Ok(());
            }
            // 图标直接取自 WebView 已加载的内容，限制其在桌面 IPC 快照中的体积。
            let favicon = status.ok().and(stream).and_then(|stream| {
                const MAX_BYTES: usize = 16 * 1024;
                let mut bytes = vec![0_u8; MAX_BYTES + 1];
                let mut count = 0;
                if unsafe { stream.Read(bytes.as_mut_ptr().cast(), bytes.len() as u32, Some(&mut count)) }.is_err() {
                    return None;
                }
                let bytes = bytes.get(..count as usize)?;
                (count as usize <= MAX_BYTES && bytes.starts_with(b"\x89PNG\r\n\x1a\n"))
                    .then(|| format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
            });
            publish(Box::new(move |view| view.favicon = favicon));
            Ok(())
        }));
        let _ = unsafe { core.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &callback) };
        Ok(())
    };
    if let Ok(core) = core.cast::<ICoreWebView2_15>() {
        let update_icon = update_icon.clone();
        let favicon = FaviconChangedEventHandler::create(Box::new(move |sender, _| {
            sender.as_ref().map_or(Ok(()), &update_icon)
        }));
        unsafe { core.add_FaviconChanged(&favicon, &mut 0)? };
    }
    let completed = NavigationCompletedEventHandler::create(Box::new(move |sender, _| {
        if let Some(core) = sender {
            update_title(&core)?;
            update_icon(&core)?;
        }
        Ok(())
    }));
    unsafe { core.add_NavigationCompleted(&completed, &mut 0) }
}

pub(super) async fn stop(webview: &Webview) -> Result<(), String> {
    with_core(webview, |core| unsafe { core.Stop() }).await
}

pub(super) async fn go(webview: &Webview, back: bool) -> Result<(), String> {
    with_core(webview, move |core| unsafe {
        if back {
            core.GoBack()
        } else {
            core.GoForward()
        }
    })
    .await
}

pub(super) fn refresh_memory(webview: Webview, app: AppHandle, session_id: String, tab_id: String) {
    let context = serde_json::json!({"sessionId": session_id, "tabId": tab_id});
    let mut decision = context.clone();
    if let Err(error) = webview.with_webview(move |platform| {
        let result = (|| -> windows_core::Result<()> {
            let controller = platform.controller();
            let mut visible = BOOL(1);
            unsafe { controller.IsVisible(&mut visible)? };
            let blocker = if visible.as_bool() {
                Some("visible")
            } else {
                memory_blocker(&app.state::<BrowserHost>(), &session_id, &tab_id)
            };
            let (target, mode) = if blocker.is_none() {
                (COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, "low")
            } else {
                (COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, "normal")
            };
            decision["target"] = mode.into();
            decision["blocker"] = serde_json::json!(blocker);
            let memory = unsafe { controller.CoreWebView2()? }.cast::<ICoreWebView2_19>()?;
            let mut current = Default::default();
            unsafe { memory.MemoryUsageTargetLevel(&mut current)? };
            if current != target {
                // Low 保留脚本、网络连接和 MCP 页面引用。
                unsafe { memory.SetMemoryUsageTargetLevel(target)? };
                crate::diagnostics::log("debug", "browser", "已设置标签内存模式", decision.clone());
            }
            Ok(())
        })();
        if let Err(error) = result {
            decision["reason"] = error.to_string().into();
            crate::diagnostics::log("warn", "browser", "读取或设置标签内存模式失败", decision);
        }
    }) {
        crate::diagnostics::log(
            "warn",
            "browser",
            "无法调度标签内存评估",
            serde_json::json!({"tab": context, "reason": error.to_string()}),
        );
    }
}

fn memory_blocker(host: &BrowserHost, session_id: &str, tab_id: &str) -> Option<&'static str> {
    let Ok(runtime) = host.runtime.lock() else {
        return Some("state_unavailable");
    };
    let Some(space) = runtime.spaces.get(session_id) else {
        return Some("session_unavailable");
    };
    let Some(tab) = space.tabs.get(tab_id) else {
        return Some("tab_unavailable");
    };
    if runtime.active_turns.contains(session_id) || space.agent_active {
        return Some("active_turn");
    }
    if tab.lifecycle != TabLifecycle::Ready || tab.navigation.is_loading {
        return Some("loading_or_unavailable");
    }
    if runtime.requests.values().any(|request| {
        request.session_id == session_id
            && request.tab_id == tab_id
            && request.status == RequestStatus::Pending
    }) {
        return Some("pending_request");
    }
    drop(runtime);
    let has_download = host.downloads.lock().map_or(true, |downloads| {
        downloads.records.values().any(|item| {
            item.session_id == session_id
                && item.tab_id == tab_id
                && matches!(item.status.as_str(), "pending" | "approved" | "in_progress")
        })
    });
    let has_dialog = host.dialogs.lock().map_or(true, |dialogs| {
        dialogs.records.values().any(|item| {
            item.session_id == session_id && item.tab_id == tab_id && item.status == "pending"
        })
    });
    let has_approval = host.approvals.lock().map_or(true, |approvals| {
        approvals.records.values().any(|item| {
            item.session_id == session_id
                && item.tab_id == tab_id
                && matches!(item.status.as_str(), "pending" | "approved")
        })
    });
    if has_download {
        Some("download")
    } else if has_dialog {
        Some("dialog")
    } else if has_approval {
        Some("approval")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webview_recovery_blocks_only_a_confirmed_low_memory_signal() {
        assert!(check_memory_signal(None).is_ok());
        assert!(check_memory_signal(Some(false)).is_ok());
        assert!(check_memory_signal(Some(true)).unwrap_err().contains("重试"));
        assert!(check_memory_signal(Some(false)).is_ok());
    }

    #[test]
    fn memory_policy_protects_the_turn_even_before_browser_control_is_requested() {
        let host = BrowserHost::default();
        host.begin_turn_work("session").unwrap();
        let tab_id = {
            let mut runtime = host.runtime.lock().unwrap();
            runtime
                .create_space("main", "workspace", "session")
                .unwrap();
            runtime
                .create_tab("session", "https://example.com")
                .unwrap()
                .tab_id
        };

        assert_eq!(
            memory_blocker(&host, "session", &tab_id),
            Some("active_turn")
        );
        host.cancel_turn_work("session").unwrap();
        assert_eq!(memory_blocker(&host, "session", &tab_id), None);

        let mut runtime = host.runtime.lock().unwrap();
        runtime
            .spaces
            .get_mut("session")
            .unwrap()
            .tabs
            .get_mut(&tab_id)
            .unwrap()
            .navigation
            .is_loading = true;
        drop(runtime);
        assert_eq!(
            memory_blocker(&host, "session", &tab_id),
            Some("loading_or_unavailable")
        );
    }

    #[test]
    fn resolved_approval_no_longer_blocks_idle_tab_memory_policy() {
        let host = BrowserHost::default();
        let tab_id = {
            let mut runtime = host.runtime.lock().unwrap();
            runtime
                .create_space("main", "workspace", "session")
                .unwrap();
            runtime
                .create_tab("session", "https://example.com")
                .unwrap()
                .tab_id
        };
        let approval = super::super::security::require_approval(
            &mut host.approvals.lock().unwrap(),
            "session",
            &tab_id,
            "download",
            1,
        )
        .unwrap();
        assert_eq!(memory_blocker(&host, "session", &tab_id), Some("approval"));
        super::super::security::decide_approval(
            &mut host.approvals.lock().unwrap(),
            &approval.approval_id,
            false,
        )
        .unwrap();
        assert_eq!(memory_blocker(&host, "session", &tab_id), None);
    }
}
