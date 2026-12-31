use super::model::{BrowserSpace, PageSource, Tab};
use super::preview::{LocalPreview, PreviewNavigation};
use super::runtime::BrowserRuntime;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, State, WebviewUrl};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct NativeBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub struct BrowserHost {
    pub(crate) runtime: Mutex<BrowserRuntime>,
    pub(crate) labels: Mutex<BTreeMap<String, String>>,
    pub(crate) cdp_targets: Mutex<BTreeMap<String, String>>,
    pub mcp: super::mcp::SharedMcpRegistry,
    pub approvals: Mutex<super::security::ApprovalRegistry>,
    pub permissions: Mutex<super::security::PermissionRegistry>,
    pub dialogs: std::sync::Arc<Mutex<super::dialog::DialogRegistry>>,
    pub downloads: Mutex<super::download::DownloadRegistry>,
    pub cleanup: Mutex<super::data::CleanupCoordinator>,
    pub(super) site_lifecycle: tokio::sync::RwLock<()>,
    pub partition_generations: Mutex<BTreeMap<String, super::data::PartitionGeneration>>,
    pub partitions: Mutex<std::collections::BTreeSet<super::data::PartitionRecord>>,
    #[cfg(windows)]
    pub(super) local_preview_opening: tokio::sync::Mutex<()>,
    agent_control: AtomicBool,
}

impl Default for BrowserHost {
    fn default() -> Self {
        Self {
            runtime: Mutex::new(BrowserRuntime::default()),
            labels: Mutex::new(BTreeMap::new()),
            cdp_targets: Mutex::new(BTreeMap::new()),
            mcp: super::mcp::SharedMcpRegistry::default(),
            approvals: Mutex::new(super::security::ApprovalRegistry::default()),
            permissions: Mutex::new(super::security::PermissionRegistry::default()),
            dialogs: std::sync::Arc::new(Mutex::new(super::dialog::DialogRegistry::default())),
            downloads: Mutex::new(super::download::DownloadRegistry::default()),
            cleanup: Mutex::new(super::data::CleanupCoordinator::default()),
            site_lifecycle: tokio::sync::RwLock::new(()),
            partition_generations: Mutex::new(BTreeMap::new()),
            partitions: Mutex::new(std::collections::BTreeSet::new()),
            #[cfg(windows)]
            local_preview_opening: tokio::sync::Mutex::new(()),
            agent_control: AtomicBool::new(true),
        }
    }
}

impl BrowserHost {
    pub(crate) fn cdp_target_id(&self, session_id: &str, tab_id: &str) -> Option<String> {
        let key = format!("{session_id}::{tab_id}");
        self.cdp_targets.lock().ok()?.get(&key).cloned()
    }

    pub(crate) fn set_cdp_target_id(&self, session_id: &str, tab_id: &str, target_id: String) {
        let key = format!("{session_id}::{tab_id}");
        if let Ok(mut map) = self.cdp_targets.lock() {
            map.insert(key, target_id);
        }
    }

    pub(crate) fn remove_cdp_target_id(&self, session_id: &str, tab_id: &str) {
        let key = format!("{session_id}::{tab_id}");
        if let Ok(mut map) = self.cdp_targets.lock() {
            map.remove(&key);
        }
    }
}

#[derive(Serialize)]
pub struct BrowserSpaceSnapshot {
    #[serde(rename = "activeTabId", skip_serializing_if = "Option::is_none")]
    selected: Option<String>,
    #[serde(rename = "blockedPopups", skip_serializing_if = "Option::is_none")]
    blocked: Option<Vec<serde_json::Value>>,
    #[serde(rename = "browserId")]
    browser_id: String,
    #[serde(rename = "windowId")]
    window_id: String,
    #[serde(rename = "workspaceId")]
    workspace_id: String,
    #[serde(rename = "sessionId")]
    session_id: String,
    generation: u64,
    #[serde(rename = "agentActive")]
    agent_active: bool,
    #[serde(rename = "manualTakeover")]
    manual_takeover: bool,
    #[serde(rename = "agentHandoff")]
    agent_handoff: bool,
    #[serde(serialize_with = "serialize_browser_tabs")]
    tabs: Vec<Tab>,
}

fn serialize_browser_tabs<S: serde::Serializer>(
    tabs: &[Tab],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    struct BrowserTabDisplay<'a> {
        #[serde(flatten)]
        tab: &'a Tab,
        #[serde(flatten)]
        presentation: &'a super::model::TabPresentation,
    }

    serializer.collect_seq(tabs.iter().map(|tab| BrowserTabDisplay {
        tab,
        presentation: &tab.presentation,
    }))
}

impl From<&BrowserSpace> for BrowserSpaceSnapshot {
    fn from(space: &BrowserSpace) -> Self {
        Self {
            selected: None,
            blocked: None,
            browser_id: space.browser_id.clone(),
            window_id: space.window_id.clone(),
            workspace_id: space.workspace_id.clone(),
            session_id: space.session_id.to_owned(),
            generation: space.generation,
            agent_active: space.agent_active,
            manual_takeover: space.manual_takeover,
            agent_handoff: space.agent_handoff,
            tabs: space.tabs.values().cloned().collect(),
        }
    }
}

pub fn control_bridge_script(session_id: &str, tab_id: &str) -> String {
    let session = serde_json::to_string(session_id).unwrap_or_else(|_| "\"\"".into());
    let tab = serde_json::to_string(tab_id).unwrap_or_else(|_| "\"\"".into());
    #[cfg(not(windows))]
    let input_blocking = r#"const block=event=>{
if(!event.isTrusted||!window.__aawAgentActive||window.__aawManualTakeover)return;
if(event.target instanceof Element&&event.target.closest('[data-aaw-user-takeover]'))return;
event.preventDefault();
event.stopImmediatePropagation();
};
for(const type of ['pointerdown','pointerup','mousedown','mouseup','click','dblclick','keydown','keypress','keyup','beforeinput','input','wheel','touchstart','touchmove','touchend','contextmenu','focus','focusin','dragstart','drop','paste','copy','cut'])document.addEventListener(type,block,{capture:true,passive:false});"#;
    #[cfg(windows)]
    let input_blocking = "";
    format!(
        r#"(()=>{{
if(window.__aawControlBridge)return;
window.__aawControlBridge=true;
window.__aawControlContext={{sessionId:{session},tabId:{tab}}};
window.__aawAgentActive=false;
window.__aawManualTakeover=false;
window.__aawControlGeneration=0;
window.__aawSetControlState=state=>{{
window.__aawAgentActive=state.agentActive===true;
window.__aawManualTakeover=state.manualTakeover===true;
window.__aawControlGeneration=state.controlGeneration;
}};
window.__aawDiagnostics=[];
window.addEventListener('error',event=>window.__aawDiagnostics.push({{type:'error',message:String(event.message).slice(0,200)}}));
window.addEventListener('unhandledrejection',event=>window.__aawDiagnostics.push({{type:'rejection',message:String(event.reason).slice(0,200)}}));
{input_blocking}
window.__aawRequestUserTakeover=event=>{{
if(!event.isTrusted||!window.__aawAgentActive||window.__aawManualTakeover)return;
event.preventDefault();
event.stopImmediatePropagation();
window.chrome.webview.postMessage(JSON.stringify({{type:'user-takeover',sessionId:{session},tabId:{tab},controlGeneration:window.__aawControlGeneration}}));
}};
}})()"#
    )
}

fn control_state_script(agent_active: bool, manual_takeover: bool, generation: u64) -> String {
    format!(
        "window.__aawSetControlState?.({{agentActive:{agent_active},manualTakeover:{manual_takeover},controlGeneration:{generation}}});window.__aawSyncAgentGlass?.();"
    )
}

const IPC_LOCKDOWN_SCRIPT: &str = "(()=>{for(const k of ['__TAURI__','__TAURI_INTERNALS__','__TAURI_IPC__'])try{delete window[k];}catch{}})();";

/// 页面内只保留蓝色边缘光晕。Windows 的输入隔离和接管胶囊由原生模块承担，
/// 避免 DOM 命中与事件监听同时阻断 agent-browser 的 CDP 输入。
fn agent_glass_script() -> String {
    super::with_overlay_radii(
        r#"(()=>{
if(window.__aawAgentGlassBridge)return;
window.__aawAgentGlassBridge=true;
const sync=()=>{
const root=document.documentElement;
if(!root)return;
const current=document.getElementById('aaw-agent-glass');
if(window.__aawAgentActive!==true||window.__aawManualTakeover===true){current?.remove();return;}
if(current)return;
const glass=document.createElement('div');
glass.id='aaw-agent-glass';
glass.setAttribute('data-aaw-agent-glass','');
glass.style.cssText='__AAW_RADIUS_DECLARATIONS__';
glass.style.position='fixed';
glass.style.inset='0';
glass.style.zIndex='2147483647';
glass.style.pointerEvents='none';
glass.style.background='radial-gradient(ellipse at center, rgba(59,130,246,0) 0%, rgba(59,130,246,0) 42%, rgba(59,130,246,0.08) 68%, rgba(59,130,246,0.24) 100%)';
root.append(glass);
};
window.__aawSyncAgentGlass=sync;
sync();
document.addEventListener('DOMContentLoaded',sync,{once:true});
})()"#,
    )
}

fn sync_control_bridge(
    webview: &tauri::Webview,
    app: &AppHandle,
    session_id: &str,
    tab_id: &str,
) -> Result<(), String> {
    let (agent_active, manual_takeover, generation) = {
        let host = app.state::<BrowserHost>();
        let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
        let tab = space.tabs.get(tab_id).ok_or("ACCESS_DENIED")?;
        (
            space.agent_active,
            space.manual_takeover,
            tab.control.generation,
        )
    };
    webview
        .eval(control_state_script(
            agent_active,
            manual_takeover,
            generation,
        ))
        .map_err(|error| error.to_string())
}

fn sync_session_control_bridges(
    app: &AppHandle,
    host: &BrowserHost,
    session_id: &str,
) -> Result<(), String> {
    let (agent_active, manual_takeover, tabs) = {
        let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
        (
            space.agent_active,
            space.manual_takeover,
            space
                .tabs
                .values()
                .filter(|tab| tab.lifecycle == super::model::TabLifecycle::Ready)
                .map(|tab| (tab.tab_id.clone(), tab.control.generation))
                .collect::<Vec<_>>(),
        )
    };
    for (tab_id, generation) in tabs {
        let view = match find_webview(app, host, session_id, &tab_id) {
            Ok(view) => view,
            // 窗口仍在创建或已离开原生命令路径时，其他已就绪标签仍可同步。
            Err(error) if matches!(error.as_str(), "TAB_NOT_FOUND" | "NATIVE_PAGE_NOT_FOUND") => {
                continue;
            }
            Err(_) => continue,
        };
        let _ = view.eval(control_state_script(
            agent_active,
            manual_takeover,
            generation,
        ));
    }
    Ok(())
}

pub(crate) fn publish_activity(
    app: &AppHandle,
    host: &BrowserHost,
    snapshot: &BrowserSpaceSnapshot,
) -> Result<(), String> {
    for tab in &snapshot.tabs {
        if let Ok(view) = find_webview(app, host, &snapshot.session_id, &tab.tab_id) {
            refresh_memory(&view, app, &snapshot.session_id, &tab.tab_id);
        }
    }
    sync_session_control_bridges(app, host, &snapshot.session_id)?;
    super::native_glass::synchronize_session(app, host, &snapshot.session_id)?;
    app.emit("aaw://browser-activity", snapshot)
        .map_err(|error| error.to_string())
}

fn sync_native_view(
    app: &AppHandle,
    state: &BrowserHost,
    session_id: &str,
    tab_id: &str,
    view: &tauri::Webview,
    visible: bool,
) -> Result<(), String> {
    let (agent_active, generation) = {
        let runtime = state.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
        let tab = space.tabs.get(tab_id).ok_or("TAB_NOT_FOUND")?;
        (
            space.agent_active && !space.manual_takeover,
            tab.control.generation,
        )
    };
    super::native_glass::synchronize_view(
        app,
        view,
        session_id,
        tab_id,
        agent_active,
        generation,
        None,
        visible,
    )
}

pub(super) fn refresh_tab_memory(app: &AppHandle, session_id: &str, tab_id: &str) {
    #[cfg(windows)]
    if let Ok(view) = find_webview(app, &app.state::<BrowserHost>(), session_id, tab_id) {
        refresh_memory(&view, app, session_id, tab_id);
    }
    #[cfg(not(windows))]
    let _ = (app, session_id, tab_id);
}

fn refresh_memory(view: &tauri::Webview, app: &AppHandle, session_id: &str, tab_id: &str) {
    #[cfg(windows)]
    {
        let view = view.clone();
        let app = app.clone();
        let session_id = session_id.to_owned();
        let tab_id = tab_id.to_owned();
        // Dispatch after the native callback returns to avoid reentering WebView2.
        tauri::async_runtime::spawn(async move {
            super::webview2::refresh_memory(view, app, session_id, tab_id);
        });
    }
    #[cfg(not(windows))]
    let _ = (view, app, session_id, tab_id);
}

pub(super) fn update_page(
    app: &AppHandle,
    session_id: &str,
    tab_id: &str,
    generation: u64,
    event: &str,
    update: impl FnOnce(&mut Tab),
) {
    {
        let host = app.state::<BrowserHost>();
        let Ok(mut runtime) = host.runtime.lock() else {
            return;
        };
        let Some(tab) = runtime
            .spaces
            .get_mut(session_id)
            .and_then(|space| space.tabs.get_mut(tab_id))
        else {
            return;
        };
        if tab.generation != generation || tab.lifecycle != super::model::TabLifecycle::Ready {
            return;
        }
        update(tab);
        runtime.popups.navigation(session_id, tab_id, event);
        if event == "Started" {
            runtime.popups.invalidate(session_id, tab_id);
        }
    }
    let host = app.state::<BrowserHost>();
    let is_registered = host
        .labels
        .lock()
        .is_ok_and(|labels| labels.contains_key(&format!("{session_id}::{tab_id}")));
    if is_registered {
        #[cfg(all(windows,feature="webview2-profile-ci"))]
        if event=="PopupBlocked" && super::bench::DROP_FEEDBACK.swap(false,std::sync::atomic::Ordering::SeqCst){return;}
        let _ = app.emit("aaw://browser-page", serde_json::json!({
            "sessionId": session_id, "tabId": tab_id, "tabGeneration": generation, "event": event,
        }));
    }
}

pub fn validate_navigation_target(target: &str) -> Result<String, String> {
    let url = target
        .trim()
        .parse::<tauri::Url>()
        .map_err(|_| "INVALID_URL")?;
    match url.scheme() {
        "http" | "https" | "about" => Ok(url.to_string()),
        _ => Err("NAVIGATION_DENIED".into()),
    }
}

pub fn validate_native_bounds(width: f64, height: f64) -> Result<(), String> {
    if !width.is_finite()
        || !height.is_finite()
        || width <= 0.0
        || height <= 0.0
        || width > 16384.0
        || height > 16384.0
    {
        return Err("INVALID_BOUNDS".into());
    }
    Ok(())
}

fn safe_segment(value: &str) -> String {
    let sanitized: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect();
    if sanitized.is_empty() {
        "invalid".into()
    } else {
        sanitized
    }
}

pub fn session_partition(session_id: &str) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(session_id.as_bytes());
    digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn label_for(session_id: &str, tab_id: &str) -> String {
    format!(
        "aaw-browser-{}-{}",
        session_partition(session_id),
        safe_segment(tab_id)
    )
}

pub(crate) fn find_webview(
    app: &AppHandle,
    host: &BrowserHost,
    session_id: &str,
    tab_id: &str,
) -> Result<tauri::Webview, String> {
    let key = format!("{session_id}::{tab_id}");
    let label = host
        .labels
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .get(&key)
        .cloned()
        .ok_or("TAB_NOT_FOUND")?;
    app.get_webview(&label)
        .ok_or_else(|| "NATIVE_PAGE_NOT_FOUND".into())
}

#[tauri::command]
pub fn browser_create_space(
    app: AppHandle,
    window_id: String,
    workspace_id: String,
    session_id: String,
    state: State<'_, BrowserHost>,
) -> Result<BrowserSpaceSnapshot, String> {
    let snapshot = {
        let mut runtime = state.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let space = runtime.create_space(&window_id, &workspace_id, &session_id)?;
        let mut snapshot = BrowserSpaceSnapshot::from(&space);
        snapshot.blocked = Some(runtime.popups.summaries(&session_id));
        snapshot
    };
    super::data::register_partition(&app, &state, &workspace_id, &session_id)?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn browser_create_tab(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    url: String,
    bounds: NativeBounds,
) -> Result<Tab, String> {
    create_tab_for(&app, &state, &session_id, &url, bounds, PageSource::User).await
}

pub async fn create_tab_for(
    app: &AppHandle,
    host: &BrowserHost,
    session_id: &str,
    url: &str,
    bounds: NativeBounds,
    source: PageSource,
) -> Result<Tab, String> {
    let url = validate_navigation_target(url)?;
    create_validated_tab(app, host, session_id, &url, bounds, source, None, None).await
}

#[cfg(windows)]
pub(super) async fn create_local_tab(
    app: &AppHandle,
    host: &BrowserHost,
    session_id: &str,
    preview: LocalPreview,
    bounds: NativeBounds,
    source: PageSource,
) -> Result<Tab, String> {
    let url = preview.url.to_string();
    create_validated_tab(
        app,
        host,
        session_id,
        &url,
        bounds,
        source,
        Some(preview),
        None,
    )
    .await
}

pub(super) async fn create_validated_tab(
    app: &AppHandle,
    host: &BrowserHost,
    session_id: &str,
    url: &str,
    bounds: NativeBounds,
    source: PageSource,
    preview: Option<LocalPreview>,
    opener: Option<(&str, tokio::time::Instant)>,
) -> Result<Tab, String> {
    // 弹窗调用方已经持有站点读锁，并在等待结束后重验来源。
    let _creating = if opener.is_none(){Some(host.site_lifecycle.read().await)}else{None};
    super::data::ensure_partition_available(host, session_id)?;
    validate_native_bounds(bounds.width, bounds.height)?;
    #[cfg(windows)]
    super::webview2::check_memory_before_open()?;
    let tab = {
        let mut runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        runtime.assert_session_control(session_id, source)?;
        match preview {
            Some(preview) => runtime.create_tab_with_preview(session_id, url, Some(preview))?,
            None => runtime.create_tab(session_id, url)?,
        }
    };
    match create_native_tab(app, host, tab.clone(), url, bounds, opener).await {
        Ok(tab) => Ok(tab),
        Err(error) => {
            host.runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .close_tab(session_id, &tab.tab_id)?;
            Err(error)
        }
    }
}

async fn create_native_tab(
    app: &AppHandle,
    host: &BrowserHost,
    tab: Tab,
    url: &str,
    bounds: NativeBounds,
    opener: Option<(&str, tokio::time::Instant)>,
) -> Result<Tab, String> {
    let session_id = tab.session_id.as_str();
    let window_id = host
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .spaces
        .get(session_id)
        .map(|space| space.window_id.clone())
        .ok_or("SESSION_NOT_FOUND")?;
    let window = app.get_window(&window_id).ok_or("WINDOW_NOT_FOUND")?;
    let label = format!("{}-g{}", label_for(session_id, &tab.tab_id), tab.generation);
    #[cfg(windows)]
    let directory = super::profile::tab_directory(app, session_id)?;
    #[cfg(windows)]
    let shares_site_profile =
        !cfg!(feature = "webview2-profile-ci") || directory == super::profile::directory(app)?;
    #[cfg(windows)]
    let initial_url = "about:blank";
    #[cfg(not(windows))]
    let initial_url = url;
    let popup_app = app.clone();
    let popup_session = session_id.to_owned();
    let popup_tab = tab.tab_id.clone();
    let popup_generation = tab.generation;
    let open_popup = move |target: &tauri::Url| {
        let host = popup_app.state::<BrowserHost>();
        let can_open = host.runtime.lock().is_ok_and(|runtime| {
            runtime
                .assert_session_control(&popup_session, PageSource::User)
                .is_ok()
                && runtime
                    .spaces
                    .get(&popup_session)
                    .and_then(|space| space.tabs.get(&popup_tab))
                    .is_some_and(|tab| {
                        tab.generation == popup_generation
                            && tab.lifecycle == super::model::TabLifecycle::Ready
                    })
        });
        if !can_open {
            #[cfg(not(windows))]
            {
                if let Ok(mut rt) = host.runtime.lock()
                    && rt
                        .spaces
                        .get(&popup_session)
                        .is_some_and(|s| s.agent_active)
                {
                    rt.popups.unsupported(
                        &popup_session,
                        &popup_tab,
                        popup_generation,
                        target.to_string(),
                    );
                }
                update_page(
                    &popup_app,
                    &popup_session,
                    &popup_tab,
                    popup_generation,
                    "PopupBlocked",
                    |_| {},
                );
            }
            return;
        }
        let _ = popup_app.emit(
            "aaw://browser-popup",
            serde_json::json!({
                "sessionId": popup_session,
                "sourceTabId": popup_tab,
                "url": target.to_string(),
            }),
        );
    };
    let page_app = app.clone();
    let page_session = session_id.to_owned();
    let page_tab = tab.tab_id.clone();
    let page_generation = tab.generation;
    let local = tab.local_preview.clone();
    let is_local_preview = local.is_some();
    let blocked_app = app.clone();
    let blocked_session = session_id.to_owned();
    let blocked_tab = tab.tab_id.clone();
    let report_blocked = move || {
        update_page(
            &blocked_app,
            &blocked_session,
            &blocked_tab,
            page_generation,
            "LocalPreviewNavigationBlocked",
            |_| {},
        );
    };
    let navigation_blocked = report_blocked.clone();
    let builder = WebviewBuilder::new(
        label.clone(),
        WebviewUrl::External(initial_url.parse().map_err(|_| "INVALID_URL")?),
    );
    #[cfg(windows)]
    let builder = {
        let builder = builder
            .data_directory(directory.clone())
            .additional_browser_args(&super::profile::browser_args());
        let builder = if shares_site_profile {
            builder.profile_identifier(*super::profile::ID.as_bytes())
        } else {
            builder
        };
        #[cfg(feature = "webview2-profile-ci")]
        let builder = if super::bench::simulate_bad_profile() {
            builder.profile_identifier([0xff; 16])
        } else {
            builder
        };
        if is_local_preview {
            builder.initialization_script(super::preview::LINK_SCRIPT)
        } else {
            builder
        }
    };
    #[cfg(not(windows))]
    let builder = builder
        .data_directory(super::data::partition_root(app)?.join(session_partition(session_id)));
    let pointer_token = uuid::Uuid::new_v4().to_string();
    let pointer_script = format!(
        r#"(() => {{
      const send = window.chrome?.webview?.postMessage.bind(window.chrome.webview);
      const message = {{type: "native-pointer", token: "{pointer_token}"}};
      if (send) window.addEventListener('pointerdown', event => {{
        if (event.isTrusted) send(message);
      }}, true);
    }})();"#
    );
    let builder = builder
        .initialization_script(IPC_LOCKDOWN_SCRIPT)
        .initialization_script_for_all_frames(pointer_script)
        .initialization_script(control_bridge_script(session_id, &tab.tab_id))
        .initialization_script(agent_glass_script())
        .zoom_hotkeys_enabled(true)
        .on_navigation(move |target| {
            let Some(local) = &local else {
                return validate_navigation_target(target.as_str()).is_ok();
            };
            match local.navigation(target) {
                PreviewNavigation::InPlace => true,
                PreviewNavigation::Web => {
                    navigation_blocked();
                    false
                }
                PreviewNavigation::Deny => false,
            }
        })
        .on_new_window(move |target, _features| {
            if validate_navigation_target(target.as_str()).is_ok() {
                if is_local_preview {
                    report_blocked();
                } else {
                    open_popup(&target);
                }
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |webview, payload| {
            let _ = sync_control_bridge(&webview, &page_app, &page_session, &page_tab);
            let is_loading = matches!(payload.event(), tauri::webview::PageLoadEvent::Started);
            update_page(
                &page_app,
                &page_session,
                &page_tab,
                page_generation,
                if is_loading { "Started" } else { "Finished" },
                |tab| {
                    tab.navigation.is_loading = is_loading;
                    if is_loading {
                        tab.presentation = Default::default();
                    } else {
                        tab.committed_url = Some(payload.url().to_string());
                    }
                },
            );
            refresh_memory(&webview, &page_app, &page_session, &page_tab);
        });
    #[cfg(windows)]
    let builder = if let Some((source, deadline)) = opener {
        let view = find_webview(app, host, session_id, source)?;
        let (send, receive) = tokio::sync::oneshot::channel();
        view.with_webview(move |platform| {
            let _ = send.send(builder.with_environment(platform.environment()));
        })
        .map_err(|e| e.to_string())?;
        tokio::time::timeout_at(deadline, receive)
            .await
            .map_err(|_| "REGISTER_TIMEOUT")?
            .map_err(|_| "OPENER_UNAVAILABLE")?
    } else {
        builder
    };
    let created = window
        .add_child(
            builder,
            PhysicalPosition::new(bounds.x as i32, bounds.y as i32),
            PhysicalSize::new(bounds.width as u32, bounds.height as u32),
        )
        .map_err(|error| error.to_string())?;
    #[cfg(windows)]
    crate::resource_monitor::observe_webview(&created, true);
    let setup = async {
        created.hide().map_err(|error| error.to_string())?;
        #[cfg(windows)]
        {
            if shares_site_profile {
                super::profile::verify(app, &created).await?;
            } else {
                super::webview2::verify_profile(&created, "Default".into(), directory).await?;
            }
            super::profile::initialize(app, &created).await?;
            if shares_site_profile {
                super::w3_session::restore_for_navigation(app, &created).await;
                if super::webview2::observe_w3_cookies(app, &created)
                    .await
                    .is_err()
                {
                    crate::diagnostics::log(
                        "warn",
                        "w3-session",
                        "安装浏览器 W3 更新监听失败",
                        serde_json::json!({}),
                    );
                }
            }
        }
        #[cfg(windows)]
        if let Some(local) = tab.local_preview.clone() {
            super::webview2::guard_local_files(&created, local).await?;
        }
        let (agent_active, manual_takeover) = {
            let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
            (space.agent_active, space.manual_takeover)
        };
        created
            .eval(control_state_script(
                agent_active,
                manual_takeover,
                tab.control.generation,
            ))
            .map_err(|error| error.to_string())?;
        register_user_message_bridge(
            &created,
            app,
            session_id,
            &tab.tab_id,
            page_generation,
            pointer_token,
        )?;
        register_permission_bridge(&created, app, session_id, &tab.tab_id)?;
        register_process_failure_bridge(&created, app, session_id, &tab.tab_id, tab.generation)?;
        register_zoom_bridge(&created, app, session_id, &tab.tab_id, tab.generation)?;
        #[cfg(windows)]
        super::webview2::observe_popups(&created, app, session_id, &tab.tab_id, tab.generation)
            .await?;
        #[cfg(windows)]
        super::webview2::register_navigation(
            &created,
            app,
            session_id,
            &tab.tab_id,
            tab.generation,
        )
        .await?;
        super::download::register_native(app, &created, session_id, &tab.tab_id, tab.generation)?;
        super::evidence::call_cdp(&created, "Page.enable", serde_json::json!({})).await?;
        // SetNewWindow 会替换临时空白 WebView 的 CDP target，首次操作再解析。
        if opener.is_none()
            && let Ok(info) =
                super::evidence::call_cdp(&created, "Target.getTargetInfo", serde_json::json!({}))
                    .await
            && let Some(target_id) = info
                .pointer("/targetInfo/targetId")
                .and_then(serde_json::Value::as_str)
        {
            host.set_cdp_target_id(session_id, &tab.tab_id, target_id.to_owned());
        }
        #[cfg(windows)]
        if opener.is_none() && initial_url != url {
            created
                .navigate(url.parse().map_err(|_| "INVALID_URL")?)
                .map_err(|error| error.to_string())?;
        }
        let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let current = runtime
            .spaces
            .get(session_id)
            .and_then(|space| space.tabs.get(&tab.tab_id))
            .filter(|current| {
                current.generation == tab.generation
                    && current.lifecycle == super::model::TabLifecycle::Ready
            })
            .ok_or("TAB_NOT_FOUND")?;
        host.labels
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .insert(format!("{session_id}::{}", tab.tab_id), label.clone());
        Ok::<Tab, String>(current.clone())
    };
    let finish = async {
        // 创建期间可能开始或结束轮次，此处按登记后的最新控制代次同步。
        let current: Tab = setup.await?;
        sync_control_bridge(&created, app, session_id, &tab.tab_id)?;
        let agent_active = {
            let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
            space.agent_active && !space.manual_takeover
        };
        super::native_glass::synchronize_view_wait(
            app,
            &created,
            session_id,
            &tab.tab_id,
            agent_active,
            current.control.generation,
            Some(bounds),
            false,
        )
        .await?;
        Ok(current)
    };
    let setup: Result<Tab, String> = if let Some((_, deadline)) = opener {
        tokio::time::timeout_at(deadline, finish)
            .await
            .unwrap_or_else(|_| Err("REGISTER_TIMEOUT".into()))
    } else {
        finish.await
    };
    if setup.is_err() {
        if let Ok(mut labels) = host.labels.lock() {
            let key = format!("{session_id}::{}", tab.tab_id);
            if labels.get(&key) == Some(&label) {
                labels.remove(&key);
            }
        }
        super::native_glass::release_tab(app, session_id, &tab.tab_id);
        created.close().map_err(|error| error.to_string())?;
    } else {
        update_page(
            app,
            session_id,
            &tab.tab_id,
            tab.generation,
            "Ready",
            |_| {},
        );
        refresh_memory(&created, app, session_id, &tab.tab_id);
    }
    setup
}

#[tauri::command]
pub async fn browser_recover_tab(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
    bounds: NativeBounds,
) -> Result<Tab, String> {
    recover_tab_for(&app, &state, &session_id, &tab_id, bounds).await
}

pub(super) async fn recover_tab_for(
    app: &AppHandle,
    state: &BrowserHost,
    session_id: &str,
    tab_id: &str,
    bounds: NativeBounds,
) -> Result<Tab, String> {
    validate_native_bounds(bounds.width, bounds.height)?;
    state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .assert_session_control(session_id, PageSource::User)?;
    #[cfg(windows)]
    super::webview2::check_memory_before_open()?;
    let key = format!("{session_id}::{tab_id}");
    if let Some(label) = state
        .labels
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .remove(&key)
        && let Some(webview) = app.get_webview(&label)
    {
        let _ = webview.close();
    }
    let url = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .spaces
        .get(session_id)
        .and_then(|space| space.tabs.get(tab_id))
        .and_then(|tab| tab.committed_url.clone())
        .ok_or("TAB_NOT_FOUND")?;
    let tab = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .recover_tab(session_id, tab_id)?;
    match create_native_tab(app, state, tab, &url, bounds, None).await {
        Ok(tab) => Ok(tab),
        Err(error) => {
            let _ = state
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .crash_tab(session_id, tab_id);
            Err(error)
        }
    }
}

#[tauri::command]
pub fn browser_navigate(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
    url: String,
) -> Result<Tab, String> {
    let url = validate_navigation_target(&url)?
        .parse()
        .map_err(|_| "INVALID_URL")?;
    navigate_user_tab_to(&app, &state, &session_id, &tab_id, url)
}

pub(super) fn navigate_user_tab_to(
    app: &AppHandle,
    state: &BrowserHost,
    session_id: &str,
    tab_id: &str,
    url: tauri::Url,
) -> Result<Tab, String> {
    state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .assert_session_control(session_id, PageSource::User)?;
    let webview = find_webview(app, state, session_id, tab_id)?;
    webview.navigate(url).map_err(|error| error.to_string())?;
    let runtime = state.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
    let tab = runtime
        .spaces
        .get(session_id)
        .and_then(|space| space.tabs.get(tab_id))
        .ok_or("ACCESS_DENIED")?;
    Ok(tab.clone())
}

pub(super) fn close_tab_impl(
    app: &AppHandle,
    state: &BrowserHost,
    session_id: &str,
    tab_id: &str,
) -> Result<(), String> {
    let key = format!("{session_id}::{tab_id}");
    let label = {
        let mut runtime = state.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let labels = state.labels.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let Some(label) = labels.get(&key) else {
            // 初始化中的标签尚未登记原生句柄。先关闭其代次，由初始化回滚销毁句柄。
            runtime.close_tab(session_id, tab_id)?;
            return Ok(());
        };
        label.clone()
    };
    if let Some(webview) = app.get_webview(&label) {
        let _ = webview.close();
    }
    super::native_glass::release_tab(app, session_id, tab_id);
    state
        .labels
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .remove(&key);
    state.remove_cdp_target_id(session_id, tab_id);
    state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .close_tab(session_id, tab_id)?;
    Ok(())
}

#[tauri::command]
pub fn browser_close_tab(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
) -> Result<(), String> {
    state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .assert_session_control(&session_id, PageSource::User)?;
    close_tab_impl(&app, &state, &session_id, &tab_id)
}

#[tauri::command]
pub fn browser_close_session(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
) -> Result<Vec<String>, String> {
    state.cancel_turn_work(&session_id)?;
    super::native_glass::release_session(&app, &session_id);
    let tab_ids = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .spaces
        .get(&session_id)
        .map(|space| {
            space
                .tabs
                .values()
                .filter(|tab| tab.lifecycle != super::model::TabLifecycle::Closed)
                .map(|tab| tab.tab_id.clone())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let mut closed = Vec::new();
    for tab_id in tab_ids {
        close_tab_impl(&app, &state, &session_id, &tab_id)?;
        closed.push(tab_id);
    }
    let app_for_close = app.clone();
    let session_for_close = session_id.clone();
    tauri::async_runtime::spawn(async move {
        super::agent_browser::close_session(Some(&app_for_close), &session_for_close).await;
    });
    Ok(closed)
}

/// 将草稿会话（如 `manual:<project>`）下已经打开的浏览器空间、标签句柄与 CDP target
/// 无缝迁移到正式会话 `to_session_id`，避免“先开网页、再发首条消息”时网页消失。
pub fn adopt_session_impl(
    host: &BrowserHost,
    from_session_id: &str,
    to_session_id: &str,
) -> Result<Option<BrowserSpaceSnapshot>, String> {
    if from_session_id.is_empty() || to_session_id.is_empty() || from_session_id == to_session_id {
        return Ok(None);
    }
    let snapshot = {
        let mut runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let Some(mut from_space) = runtime.spaces.remove(from_session_id) else {
            return Ok(None);
        };
        for tab in from_space.tabs.values_mut() {
            tab.session_id = to_session_id.to_owned();
        }
        if let Some(target_space) = runtime.spaces.get_mut(to_session_id) {
            for (tab_id, tab) in from_space.tabs {
                if tab.lifecycle != super::model::TabLifecycle::Closed {
                    target_space.tabs.entry(tab_id).or_insert(tab);
                }
            }
            BrowserSpaceSnapshot::from(&*target_space)
        } else {
            from_space.session_id = to_session_id.to_owned();
            let snap = BrowserSpaceSnapshot::from(&from_space);
            runtime.spaces.insert(to_session_id.to_owned(), from_space);
            snap
        }
    };

    let prefix = format!("{from_session_id}::");
    if let Ok(mut labels) = host.labels.lock() {
        let moving: Vec<(String, String)> = labels
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        for (old_key, label) in moving {
            labels.remove(&old_key);
            if let Some(tab_id) = old_key.strip_prefix(&prefix) {
                labels.insert(format!("{to_session_id}::{tab_id}"), label);
            }
        }
    }
    if let Ok(mut targets) = host.cdp_targets.lock() {
        let moving: Vec<(String, String)> = targets
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        for (old_key, target_id) in moving {
            targets.remove(&old_key);
            if let Some(tab_id) = old_key.strip_prefix(&prefix) {
                targets.insert(format!("{to_session_id}::{tab_id}"), target_id);
            }
        }
    }
    if let Ok(mut dialogs) = host.dialogs.lock() {
        for record in dialogs.records.values_mut() {
            if record.session_id == from_session_id {
                record.session_id = to_session_id.to_owned();
            }
        }
    }
    if let Ok(mut approvals) = host.approvals.lock() {
        for record in approvals.records.values_mut() {
            if record.session_id == from_session_id {
                record.session_id = to_session_id.to_owned();
            }
        }
    }
    super::agent_browser::invalidate_pin(from_session_id);
    super::agent_browser::invalidate_pin(to_session_id);
    Ok(Some(snapshot))
}

#[tauri::command]
pub fn browser_adopt_session(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    from_session_id: String,
    to_session_id: String,
) -> Result<bool, String> {
    let Some(snapshot) = adopt_session_impl(&state, &from_session_id, &to_session_id)? else {
        return Ok(false);
    };
    super::native_glass::release_session(&app, &from_session_id);
    let _ = publish_activity(&app, &state, &snapshot);
    Ok(true)
}

#[tauri::command]
pub fn browser_set_bounds(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
    bounds: NativeBounds,
) -> Result<(), String> {
    validate_native_bounds(bounds.width, bounds.height)?;
    let view = find_webview(&app, &state, &session_id, &tab_id)?;
    view.set_bounds(Rect {
        position: tauri::Position::Physical(PhysicalPosition::new(
            bounds.x as i32,
            bounds.y as i32,
        )),
        size: tauri::Size::Physical(PhysicalSize::new(bounds.width as u32, bounds.height as u32)),
    })
    .map_err(|error| error.to_string())?;
    let (agent_active, generation) = {
        let runtime = state.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let space = runtime.spaces.get(&session_id).ok_or("SESSION_NOT_FOUND")?;
        let tab = space.tabs.get(&tab_id).ok_or("TAB_NOT_FOUND")?;
        (
            space.agent_active && !space.manual_takeover,
            tab.control.generation,
        )
    };
    super::native_glass::synchronize_view(
        &app,
        &view,
        &session_id,
        &tab_id,
        agent_active,
        generation,
        Some(bounds),
        super::native_glass::visible_for(&session_id, &tab_id),
    )
}

#[tauri::command]
pub fn browser_set_visible(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
    visible: bool,
) -> Result<(), String> {
    let webview = find_webview(&app, &state, &session_id, &tab_id)?;
    if !visible {
        webview.hide().map_err(|error| error.to_string())?;
        refresh_memory(&webview, &app, &session_id, &tab_id);
        sync_native_view(&app, &state, &session_id, &tab_id, &webview, false)?;
        return Ok(());
    }
    let target_window = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .spaces
        .get(&session_id)
        .map(|space| space.window_id.clone())
        .ok_or("SESSION_NOT_FOUND")?;
    let session_windows = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .spaces
        .iter()
        .map(|(owner, space)| (owner.clone(), space.window_id.clone()))
        .collect::<BTreeMap<_, _>>();
    let labels = state
        .labels
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .clone();
    let target_key = format!("{session_id}::{tab_id}");
    for (key, label) in labels {
        if key == target_key {
            continue;
        }
        let Some((owner, other_id)) = key.rsplit_once("::") else {
            continue;
        };
        if session_windows.get(owner) != Some(&target_window) {
            continue;
        }
        if let Some(other) = app.get_webview(&label) {
            let _ = other.hide();
            refresh_memory(&other, &app, owner, other_id);
            sync_native_view(&app, &state, owner, other_id, &other, false)?;
        }
    }
    webview.show().map_err(|error| error.to_string())?;
    state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .popups
        .select(&session_id, &tab_id);
    refresh_memory(&webview, &app, &session_id, &tab_id);
    sync_native_view(&app, &state, &session_id, &tab_id, &webview, true)?;
    Ok(())
}

/// 浮动聊天只避让覆盖的矩形。网页尺寸不变，其余区域继续由原生 WebView 接收输入。
#[tauri::command]
pub async fn browser_set_occlusion(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
    overlays: Vec<NativeBounds>,
) -> Result<(), String> {
    if overlays.len() > 32
        || overlays.iter().any(|rect| {
            ![rect.x, rect.y, rect.width, rect.height]
                .into_iter()
                .all(|value| value.is_finite() && value.abs() <= 65536.0)
                || rect.width <= 0.0
                || rect.height <= 0.0
        })
    {
        return Err("INVALID_OCCLUSION".into());
    }
    let view = find_webview(&app, &state, &session_id, &tab_id)?;
    #[cfg(windows)]
    {
        let (send, receive) = tokio::sync::oneshot::channel();
        view.with_webview(move |platform| {
            let mut hwnd = windows::Win32::Foundation::HWND::default();
            let result = unsafe { platform.controller().ParentWindow(&mut hwnd) }
                .map_err(|error| error.to_string())
                .and_then(|_| apply_occlusion(hwnd, &overlays));
            let _ = send.send(result);
        })
        .map_err(|error| error.to_string())?;
        receive.await.map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (view, overlays);
        Err("OCCLUSION_UNAVAILABLE".into())
    }
}

#[cfg(windows)]
fn apply_occlusion(
    hwnd: windows::Win32::Foundation::HWND,
    overlays: &[NativeBounds],
) -> Result<(), String> {
    use windows::Win32::{
        Foundation::RECT,
        Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, RGN_DIFF, SetWindowRgn},
        UI::WindowsAndMessaging::GetClientRect,
    };
    unsafe {
        if overlays.is_empty() {
            return (SetWindowRgn(hwnd, None, true) != 0)
                .then_some(())
                .ok_or_else(|| "BROWSER_REGION_FAILED".into());
        }
        let mut client = RECT::default();
        GetClientRect(hwnd, &mut client).map_err(|error| error.to_string())?;
        let visible = CreateRectRgn(0, 0, client.right, client.bottom);
        if visible.is_invalid() {
            return Err("BROWSER_REGION_FAILED".into());
        }
        for rect in overlays {
            let cut = CreateRectRgn(
                rect.x as i32,
                rect.y as i32,
                (rect.x + rect.width) as i32,
                (rect.y + rect.height) as i32,
            );
            let combined = if cut.is_invalid() {
                0
            } else {
                let result = CombineRgn(Some(visible), Some(visible), Some(cut), RGN_DIFF).0;
                let _ = DeleteObject(cut.into());
                result
            };
            if combined == 0 {
                let _ = DeleteObject(visible.into());
                return Err("BROWSER_REGION_FAILED".into());
            }
        }
        if SetWindowRgn(hwnd, Some(visible), true) != 0 {
            return Ok(());
        }
        let _ = DeleteObject(visible.into());
    }
    Err("BROWSER_REGION_FAILED".into())
}

const MAX_PREVIEW_BYTES: usize = 16 * 1024 * 1024;

fn format_preview_data_url(bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("PREVIEW_EMPTY".into());
    }
    use base64::{Engine, engine::general_purpose::STANDARD};
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

#[cfg(windows)]
fn read_mem_stream(stream: &windows::Win32::System::Com::IStream) -> Result<Vec<u8>, String> {
    use windows::Win32::System::Com::STREAM_SEEK_SET;
    unsafe {
        stream
            .Seek(0, STREAM_SEEK_SET, None)
            .map_err(|error| error.to_string())?;
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 16 * 1024];
        loop {
            let mut read = 0u32;
            let status = stream.Read(
                chunk.as_mut_ptr() as *mut core::ffi::c_void,
                chunk.len() as u32,
                Some(&mut read),
            );
            if status.is_err() {
                return Err(status.message());
            }
            if read == 0 {
                break;
            }
            let count = read as usize;
            if bytes.len().saturating_add(count) > MAX_PREVIEW_BYTES {
                return Err("PREVIEW_TOO_LARGE".into());
            }
            bytes.extend_from_slice(&chunk[..count]);
        }
        Ok(bytes)
    }
}

/// 模态弹窗覆盖前截取当前原生视口画面，用于在隐藏 WebView 期间铺底避免白屏。
#[tauri::command]
pub async fn browser_capture_preview(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
) -> Result<String, String> {
    let view = find_webview(&app, &state, &session_id, &tab_id)?;
    #[cfg(windows)]
    {
        use webview2_com::CapturePreviewCompletedHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG;
        use windows::Win32::UI::Shell::SHCreateMemStream;

        let (send, receive) = tokio::sync::oneshot::channel();
        let sender = std::sync::Arc::new(std::sync::Mutex::new(Some(send)));
        let dispatch_sender = sender.clone();
        view.with_webview(move |platform| {
            let Some(stream) = (unsafe { SHCreateMemStream(None) }) else {
                if let Ok(mut guard) = dispatch_sender.lock()
                    && let Some(tx) = guard.take()
                {
                    let _ = tx.send(Err("PREVIEW_STREAM_FAILED".into()));
                }
                return;
            };
            let callback_stream = stream.clone();
            let callback_sender = dispatch_sender.clone();
            let callback = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                let payload = match result {
                    Ok(()) => read_mem_stream(&callback_stream)
                        .and_then(|bytes| format_preview_data_url(&bytes)),
                    Err(error) => Err(error.to_string()),
                };
                if let Ok(mut guard) = callback_sender.lock()
                    && let Some(tx) = guard.take()
                {
                    let _ = tx.send(payload);
                }
                Ok(())
            }));
            let started = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    core.CapturePreview(
                        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                        &stream,
                        &callback,
                    )
                })
            };
            if let Err(error) = started
                && let Ok(mut guard) = dispatch_sender.lock()
                && let Some(tx) = guard.take()
            {
                let _ = tx.send(Err(error.to_string()));
            }
        })
        .map_err(|error| error.to_string())?;
        tokio::time::timeout(std::time::Duration::from_millis(500), receive)
            .await
            .map_err(|_| "PREVIEW_TIMEOUT".to_string())?
            .map_err(|_| "PREVIEW_CANCELLED".to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = view;
        Err("PREVIEW_UNAVAILABLE".into())
    }
}

#[tauri::command]
pub async fn browser_set_zoom(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
    zoom: f64,
) -> Result<(), String> {
    if !zoom.is_finite() || !(0.25..=3.0).contains(&zoom) {
        return Err("INVALID_ZOOM".into());
    }
    #[cfg(windows)]
    {
        let generation = state
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .spaces
            .get(&session_id)
            .and_then(|space| space.tabs.get(&tab_id))
            .map(|tab| tab.generation)
            .ok_or("TAB_NOT_FOUND")?;
        let webview = find_webview(&app, &state, &session_id, &tab_id)?;
        // WebView2 may omit ZoomFactorChanged for programmatic changes.
        let applied = super::webview2::set_zoom(&webview, zoom).await?;
        emit_zoom(&app, &session_id, &tab_id, generation, applied);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        find_webview(&app, &state, &session_id, &tab_id)?
            .set_zoom(zoom)
            .map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub fn browser_snapshot(
    session_id: String,
    state: State<'_, BrowserHost>,
) -> Result<BrowserSpaceSnapshot, String> {
    let runtime = state.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
    let space = runtime.spaces.get(&session_id).ok_or("SESSION_NOT_FOUND")?;
    let mut snapshot = BrowserSpaceSnapshot::from(space);
    snapshot.blocked = Some(runtime.popups.summaries(&session_id));
    snapshot.selected = runtime.popups.selected(&session_id).map(str::to_owned);
    Ok(snapshot)
}

#[tauri::command]
pub async fn browser_open_blocked_popup(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, BrowserHost>,
    session_id: String,
    popup_id: String,
) -> Result<Tab, String> {
    if webview.label() != "main" {
        return Err("ACCESS_DENIED".into());
    }
    let operation = uuid::Uuid::new_v4().to_string();
    let (url, source, control, takeover) = {
        let mut rt = state.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let (url, source, generation) = rt.popups.consume(&session_id, &popup_id)?;
        let url = validate_navigation_target(&url)?;
        let space = rt.spaces.get(&session_id).ok_or("SESSION_NOT_FOUND")?;
        let tab = space
            .tabs
            .get(&source)
            .filter(|t| {
                t.generation == generation
                    && t.local_preview.is_none()
                    && t.lifecycle == super::model::TabLifecycle::Ready
            })
            .ok_or("POPUP_EXPIRED")?;
        let control = tab.control.generation;
        let takeover = if space.agent_active {
            Some(rt.user_takeover(&session_id, &source, control)?)
        } else {
            None
        };
        rt.popups
            .takeover(&session_id, &source, &popup_id, &operation, "accepted");
        (url, source, control, takeover)
    };
    if let Some(space) = takeover {
        state.invalidate_session_approvals(&session_id)?;
        publish_activity(&app, &state, &BrowserSpaceSnapshot::from(&space))?;
        let _ = app.emit(
            "aaw://browser-user-takeover",
            serde_json::json!({"sessionId":session_id,"tabId":source,"controlGeneration":control}),
        );
    }
    let result = create_tab_for(
        &app,
        &state,
        &session_id,
        &url,
        NativeBounds {
            x: 0.,
            y: 0.,
            width: 800.,
            height: 600.,
        },
        PageSource::User,
    )
    .await;
    if let Ok(mut rt) = state.runtime.lock() {
        rt.popups.takeover(
            &session_id,
            &source,
            &popup_id,
            &operation,
            if result.is_ok() { "opened" } else { "failed" },
        );
    }
    result
}

fn assert_user_navigation(state: &BrowserHost, session_id: &str) -> Result<(), String> {
    state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .assert_session_control(session_id, PageSource::User)
}

pub(super) async fn navigate_history(view: &tauri::Webview, back: bool) -> Result<(), String> {
    #[cfg(windows)]
    return super::webview2::go(view, back).await;
    #[cfg(not(windows))]
    view.eval(if back {
        "history.back()"
    } else {
        "history.forward()"
    })
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn browser_back(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
) -> Result<(), String> {
    assert_user_navigation(&state, &session_id)?;
    let view = find_webview(&app, &state, &session_id, &tab_id)?;
    navigate_history(&view, true).await
}

#[tauri::command]
pub async fn browser_forward(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
) -> Result<(), String> {
    assert_user_navigation(&state, &session_id)?;
    let view = find_webview(&app, &state, &session_id, &tab_id)?;
    navigate_history(&view, false).await
}

#[tauri::command]
pub fn browser_reload(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
) -> Result<(), String> {
    assert_user_navigation(&state, &session_id)?;
    let view=find_webview(&app,&state,&session_id,&tab_id)?;
    reload_view(&state,&session_id,&tab_id,&view)
}

// WebView2 可能等新窗口的 deferral 完成后才发送 Started，刷新意图必须先撤销旧授权。
pub(super) fn reload_view(host:&BrowserHost,session:&str,tab:&str,view:&tauri::Webview)->Result<(),String>{
    host.runtime.lock().map_err(|_|"BROWSER_LOCK_FAILED")?.popups.invalidate(session,tab);
    view.reload().map_err(|error|error.to_string())
}

#[tauri::command]
pub async fn browser_stop(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
) -> Result<(), String> {
    assert_user_navigation(&state, &session_id)?;
    let view = find_webview(&app, &state, &session_id, &tab_id)?;
    #[cfg(windows)]
    let res = super::webview2::stop(&view).await;
    #[cfg(not(windows))]
    let res = view
        .eval("window.stop()")
        .map_err(|error| error.to_string());
    if let Ok(mut runtime) = state.runtime.lock()
        && let Some(tab) = runtime
            .spaces
            .get_mut(&session_id)
            .and_then(|space| space.tabs.get_mut(&tab_id))
    {
        tab.navigation.is_loading = false;
    }
    res
}

#[tauri::command]
pub async fn browser_approval_decide(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, BrowserHost>,
    approval_id: String,
    approved: bool,
) -> Result<super::security::ApprovalRecord, String> {
    if webview.label() != "main" {
        return Err("ACCESS_DENIED".into());
    }
    let approved = if approved {
        let picker_target = {
            let approvals = state.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            let record = approvals
                .records
                .get(&approval_id)
                .ok_or("APPROVAL_NOT_FOUND")?;
            if record.status != "pending" {
                return Err("APPROVAL_CLOSED".into());
            }
            record
                .action
                .strip_prefix("pick-preview:")
                .map(str::to_owned)
        };
        if let Some(target) = picker_target {
            #[cfg(windows)]
            {
                use tauri_plugin_dialog::DialogExt;
                let picker = app
                    .dialog()
                    .file()
                    .set_title("选择本次要预览的 HTML 文件")
                    .add_filter("HTML", &["html"]);
                let (send, receive) = tokio::sync::oneshot::channel();
                picker.pick_file(move |path| {
                    let _ = send.send(path);
                });
                receive
                    .await
                    .ok()
                    .flatten()
                    .and_then(|path| path.into_path().ok())
                    .is_some_and(|path| LocalPreview::matches_file(&target, &path))
            }
            #[cfg(not(windows))]
            {
                let _ = target;
                false
            }
        } else {
            true
        }
    } else {
        false
    };
    let record = super::security::decide_approval(
        &mut *state.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?,
        &approval_id,
        approved,
    )?;
    if !approved {
        refresh_tab_memory(&app, &record.session_id, &record.tab_id);
    }
    Ok(record)
}

#[tauri::command]
pub fn browser_dialog_snapshot(
    state: State<'_, BrowserHost>,
    session_id: String,
) -> Result<Vec<super::dialog::DialogRecord>, String> {
    Ok(state
        .dialogs
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .records
        .values()
        .filter(|record| record.session_id == session_id && record.status == "pending")
        .cloned()
        .collect())
}

fn validated_dialog_decision(
    host: &BrowserHost,
    session_id: &str,
    tab_id: &str,
    dialog_id: &str,
    accept: bool,
    prompt_text: Option<String>,
) -> Result<super::dialog::DialogDecision, String> {
    let generation = host
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .spaces
        .get(session_id)
        .and_then(|space| space.tabs.get(tab_id))
        .map(|tab| tab.generation)
        .ok_or("DIALOG_INVALIDATED")?;
    super::dialog::dialog_decision(
        &*host.dialogs.lock().map_err(|_| "BROWSER_LOCK_FAILED")?,
        dialog_id,
        session_id,
        tab_id,
        generation,
        accept,
        prompt_text,
    )
}

fn complete_dialog_decision(
    app: &AppHandle,
    host: &BrowserHost,
    dialog_id: &str,
    accept: bool,
) -> Result<super::dialog::DialogRecord, String> {
    let record = super::dialog::complete_dialog(
        &mut *host.dialogs.lock().map_err(|_| "BROWSER_LOCK_FAILED")?,
        dialog_id,
        if accept { "accepted" } else { "cancelled" },
    )?;
    refresh_tab_memory(app, &record.session_id, &record.tab_id);
    app.emit("aaw://browser-dialog", &record)
        .map_err(|error| error.to_string())?;
    Ok(record)
}

#[tauri::command]
pub async fn browser_dialog_decide(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
    tab_id: String,
    dialog_id: String,
    accept: bool,
    prompt_text: Option<String>,
) -> Result<super::dialog::DialogRecord, String> {
    decide_dialog_for(
        &app,
        &state,
        &session_id,
        &tab_id,
        &dialog_id,
        accept,
        prompt_text,
    )
    .await
}

pub async fn decide_dialog_for(
    app: &AppHandle,
    host: &BrowserHost,
    session_id: &str,
    tab_id: &str,
    dialog_id: &str,
    accept: bool,
    prompt_text: Option<String>,
) -> Result<super::dialog::DialogRecord, String> {
    let decision =
        validated_dialog_decision(host, session_id, tab_id, dialog_id, accept, prompt_text)?;
    let dialog_id = dialog_id.to_owned();
    let webview = find_webview(app, host, session_id, tab_id)?;
    let mut payload = serde_json::json!({ "accept": decision.accept });
    if let Some(text) = decision.prompt_text.as_deref() {
        payload["promptText"] = serde_json::Value::String(text.to_owned());
    }
    super::evidence::call_cdp(&webview, "Page.handleJavaScriptDialog", payload).await?;
    complete_dialog_decision(app, host, &dialog_id, decision.accept)
}

#[tauri::command]
pub fn browser_approval_snapshot(
    state: State<'_, BrowserHost>,
    session_id: String,
) -> Result<Vec<super::security::ApprovalRecord>, String> {
    Ok(state
        .approvals
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .records
        .values()
        .filter(|record| record.session_id == session_id && record.status == "pending")
        .cloned()
        .collect())
}

#[tauri::command]
pub fn browser_agent_control_status(state: State<'_, BrowserHost>) -> bool {
    state.agent_control_enabled()
}

#[derive(Deserialize, Serialize)]
struct AgentControlPreference {
    enabled: bool,
}

impl Default for AgentControlPreference {
    fn default() -> Self {
        Self { enabled: true }
    }
}

#[cfg(test)]
#[test]
fn browser_agent_control_preference_survives_readback() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("browser-agent-control.json");
    let load = || crate::storage_preferences::read_record::<AgentControlPreference>(&path).unwrap();
    assert!(load().enabled);
    for enabled in [false, true] {
        crate::storage_preferences::write_record(&path, &AgentControlPreference { enabled })
            .unwrap();
        assert_eq!(load().enabled, enabled);
    }
}

static AGENT_CONTROL_WRITER: Mutex<()> = Mutex::new(());

fn agent_control_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(crate::storage_location::data_dir(app)?
        .join("configuration")
        .join("browser-agent-control.json"))
}

pub(crate) fn initialize_agent_control(app: &AppHandle) {
    let preference = agent_control_path(app)
        .and_then(|path| crate::storage_preferences::read_record::<AgentControlPreference>(&path));
    let enabled = match preference {
        Ok(preference) => preference.enabled,
        Err(error) => {
            eprintln!("浏览器 MCP 授权设置无法读取，已保持关闭：{error}");
            false
        }
    };
    app.state::<BrowserHost>()
        .agent_control
        .store(enabled, Ordering::Release);
}

#[tauri::command]
pub fn browser_set_agent_control(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, BrowserHost>,
    enabled: bool,
) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以修改浏览器 MCP 授权".into());
    }
    let _writer = AGENT_CONTROL_WRITER
        .lock()
        .map_err(|_| "浏览器 MCP 授权设置正在使用")?;
    let change = (|| {
        if !enabled {
            state.set_agent_control(false)?;
        }
        crate::storage_preferences::write_record(
            &agent_control_path(&app)?,
            &AgentControlPreference { enabled },
        )?;
        if enabled {
            state.set_agent_control(true)?;
        }
        Ok::<(), String>(())
    })();
    let actual = state.agent_control_enabled();
    app.emit(
        "aaw://browser-agent-control",
        serde_json::json!({ "enabled": actual }),
    )
    .map_err(|error| error.to_string())?;
    change.map(|()| actual)
}

#[tauri::command]
pub async fn browser_cancel_requests(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
) -> Result<Vec<String>, String> {
    let cancelled = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .cancel_session_requests(&session_id);
    for approval in state
        .approvals
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .records
        .values_mut()
    {
        if approval.session_id == session_id
            && matches!(approval.status.as_str(), "pending" | "approved")
        {
            approval.status = "invalidated".into();
        }
    }
    // 取消请求和审批后，按当前状态评估，仍打开的对话框会继续阻止降级。
    let tab_ids = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .spaces
        .get(&session_id)
        .map(|space| {
            space
                .tabs
                .values()
                .filter(|tab| tab.lifecycle != super::model::TabLifecycle::Closed)
                .map(|tab| tab.tab_id.clone())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    for tab_id in tab_ids {
        refresh_tab_memory(&app, &session_id, &tab_id);
    }
    let dialogs: Vec<_> = state
        .dialogs
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .records
        .values()
        .filter(|dialog| dialog.session_id == session_id && dialog.status == "pending")
        .cloned()
        .collect();
    for dialog in dialogs {
        if let Ok(webview) = find_webview(&app, &state, &dialog.session_id, &dialog.tab_id) {
            let _ = super::evidence::call_cdp(
                &webview,
                "Page.handleJavaScriptDialog",
                serde_json::json!({ "accept": false }),
            )
            .await;
        }
        if let Ok(mut registry) = state.dialogs.lock()
            && let Ok(record) =
                super::dialog::complete_dialog(&mut registry, &dialog.dialog_id, "cancelled")
        {
            refresh_tab_memory(&app, &record.session_id, &record.tab_id);
            let _ = app.emit("aaw://browser-dialog", record);
        }
    }
    Ok(cancelled)
}

impl BrowserHost {
    pub fn agent_control_enabled(&self) -> bool {
        self.agent_control.load(Ordering::Acquire)
    }

    pub fn set_agent_control(&self, enabled: bool) -> Result<(), String> {
        self.agent_control.store(enabled, Ordering::Release);
        if enabled {
            return Ok(());
        }
        let session_ids: Vec<String> = self
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .spaces
            .keys()
            .cloned()
            .collect();
        for session_id in session_ids {
            self.runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .invalidate_session(&session_id)?;
        }
        // 软开关：不再永久吊销 MCP 端点（#658），关闭期间由入口检查 agent_control_enabled 拒绝调用，
        // 重新开启后原会话无需重建即可立即恢复浏览器工具。
        let mut approvals = self.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        for approval in approvals.records.values_mut() {
            if matches!(approval.status.as_str(), "pending" | "approved") {
                approval.status = "invalidated".into();
            }
        }
        Ok(())
    }

    pub fn has_active_operations(&self) -> bool {
        self.runtime
            .lock()
            .map(|runtime| runtime.pending_request_count() > 0)
            .unwrap_or(true)
    }
}

pub fn retire_page(app: &AppHandle, window_id: &str) {
    let host = app.state::<BrowserHost>();
    let session_ids: Vec<String> = host
        .runtime
        .lock()
        .map(|runtime| {
            runtime
                .spaces
                .values()
                .filter(|space| space.window_id == window_id)
                .map(|space| space.session_id.to_owned())
                .collect()
        })
        .unwrap_or_default();
    for session_id in session_ids {
        super::native_glass::release_session(app, &session_id);
        let prefix = format!("{session_id}::");
        if let Ok(mut targets) = host.cdp_targets.lock() {
            targets.retain(|key, _| !key.starts_with(&prefix));
        }
        let labels = host.labels.lock();
        if let Ok(labels) = labels {
            for (key, label) in labels.iter() {
                if key.starts_with(&prefix)
                    && let Some(webview) = app.get_webview(label)
                {
                    let _ = webview.close();
                }
            }
        }
        if let Ok(mut labels) = host.labels.lock() {
            labels.retain(|key, _| !key.starts_with(&prefix));
        }
        if let Ok(mut runtime) = host.runtime.lock() {
            runtime.spaces.remove(&session_id);
        }
        if let Ok(mut approvals) = host.approvals.lock() {
            for approval in approvals.records.values_mut() {
                if approval.session_id == session_id
                    && matches!(approval.status.as_str(), "pending" | "approved")
                {
                    approval.status = "invalidated".into();
                }
            }
        }
        if let Ok(mut registry) = host.mcp.lock() {
            for endpoint in registry.endpoints.values_mut() {
                if endpoint.session_id.as_deref() == Some(session_id.as_str()) {
                    endpoint.revoked = true;
                    endpoint.generation += 1;
                }
            }
        }
    }
}

#[cfg(windows)]
fn register_user_message_bridge(
    webview: &tauri::Webview,
    app: &AppHandle,
    session_id: &str,
    tab_id: &str,
    generation: u64,
    pointer_token: String,
) -> Result<(), String> {
    use webview2_com::{CoTaskMemPWSTR, WebMessageReceivedEventHandler};
    let session = session_id.to_owned();
    let tab = tab_id.to_owned();
    let app = app.clone();
    webview
        .with_webview(move |platform| {
            let pointer_context = (
                app.clone(),
                session.clone(),
                tab.clone(),
                pointer_token.clone(),
            );
            let handler =
                WebMessageReceivedEventHandler::create(Box::new(move |_sender, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut message = windows_core::PWSTR::null();
                    if unsafe { args.TryGetWebMessageAsString(&mut message) }.is_err() {
                        // 对象消息只用于浮窗点击观察，避免进入 Wry 的字符串 IPC。
                        return observe_native_pointer(&args, &app, &session, &tab, &pointer_token);
                    }
                    let text = CoTaskMemPWSTR::from(message).to_string();
                    let Ok(message) = serde_json::from_str::<serde_json::Value>(&text) else {
                        return Ok(());
                    };
                    match message.get("type").and_then(serde_json::Value::as_str) {
                        Some(kind @ ("local-preview-link" | "local-preview-blocked")) => {
                            let mut source = windows_core::PWSTR::null();
                            unsafe { args.Source(&mut source)? };
                            let source = CoTaskMemPWSTR::from(source).to_string();
                            let Ok(source) = tauri::Url::parse(&source) else {
                                return Ok(());
                            };
                            let host = app.state::<BrowserHost>();
                            let valid = host.runtime.lock().is_ok_and(|runtime| {
                                runtime
                                    .assert_session_control(&session, PageSource::User)
                                    .is_ok()
                                    && runtime
                                        .spaces
                                        .get(&session)
                                        .and_then(|space| space.tabs.get(&tab))
                                        .is_some_and(|current| {
                                            current.generation == generation
                                                && current.lifecycle
                                                    == super::model::TabLifecycle::Ready
                                                && current
                                                    .local_preview
                                                    .as_ref()
                                                    .is_some_and(|local| local.allows(&source))
                                        })
                            });
                            if valid && kind == "local-preview-blocked" {
                                update_page(
                                    &app,
                                    &session,
                                    &tab,
                                    generation,
                                    "LocalPreviewNavigationBlocked",
                                    |_| {},
                                );
                            } else if valid
                                && let Some(url) =
                                    message.get("url").and_then(serde_json::Value::as_str)
                                && let Ok(url) = tauri::Url::parse(url)
                                && matches!(url.scheme(), "http" | "https")
                            {
                                let _ = app.emit("aaw://browser-popup", serde_json::json!({
                                "sessionId": session, "sourceTabId": tab, "url": url.as_str(),
                            }));
                            }
                        }
                        Some("pick")
                            if message.get("sessionId").and_then(serde_json::Value::as_str)
                                == Some(session.as_str())
                                && message.get("tabId").and_then(serde_json::Value::as_str)
                                    == Some(tab.as_str()) =>
                        {
                            let Ok(mut element) = serde_json::from_value::<
                                super::enhancements::BrowserElement,
                            >(message.clone()) else {
                                return Ok(());
                            };
                            let host = app.state::<BrowserHost>();
                            let current = host.runtime.lock().ok().and_then(|runtime| {
                                runtime
                                    .spaces
                                    .get(session.as_str())
                                    .and_then(|space| space.tabs.get(tab.as_str()))
                                    .map(|tab| (tab.generation, tab.committed_url.clone()))
                            });
                            let Some((generation, Some(committed_url))) = current else {
                                return Ok(());
                            };
                            let valid = element.tab_generation == generation
                                && !element.reference_id.is_empty()
                                && element.reference_id.len() <= 128
                                && !element.role.is_empty()
                                && element.role.len() <= 128
                                && !element.selector.is_empty()
                                && element.selector.len() <= 4096
                                && !element.xpath.is_empty()
                                && element.xpath.len() <= 4096
                                && element.text.chars().count() <= 200
                                && [
                                    element.rect.x,
                                    element.rect.y,
                                    element.rect.width,
                                    element.rect.height,
                                ]
                                .into_iter()
                                .all(|value| value.is_finite())
                                && element.rect.width >= 0.0
                                && element.rect.height >= 0.0
                                && !element.style.display.is_empty()
                                && element.style.display.len() <= 128
                                && !element.style.position.is_empty()
                                && element.style.position.len() <= 128
                                && !element.style.visibility.is_empty()
                                && element.style.visibility.len() <= 128
                                && element.frame_path.len() <= 16
                                && element
                                    .frame_path
                                    .iter()
                                    .all(|frame| !frame.is_empty() && frame.len() <= 512);
                            if valid {
                                element.url = committed_url;
                                let _ = app.emit("aaw://browser-element", element);
                            }
                        }
                        Some("pick-cancel")
                            if message.get("sessionId").and_then(serde_json::Value::as_str)
                                == Some(session.as_str())
                                && message.get("tabId").and_then(serde_json::Value::as_str)
                                    == Some(tab.as_str()) =>
                        {
                            let generation = message
                                .get("tabGeneration")
                                .and_then(serde_json::Value::as_u64);
                            let host = app.state::<BrowserHost>();
                            let current = host.runtime.lock().ok().and_then(|runtime| {
                                runtime
                                    .spaces
                                    .get(session.as_str())
                                    .and_then(|space| space.tabs.get(tab.as_str()))
                                    .map(|tab| tab.generation)
                            });
                            if generation.is_some() && generation == current {
                                let _ = app.emit(
                                    "aaw://browser-pick-cancel",
                                    serde_json::json!({"sessionId":session,"tabId":tab}),
                                );
                            }
                        }
                        Some("user-takeover")
                            if cfg!(not(windows))
                                && message.get("sessionId").and_then(serde_json::Value::as_str)
                                    == Some(session.as_str())
                                && message.get("tabId").and_then(serde_json::Value::as_str)
                                    == Some(tab.as_str()) =>
                        {
                            let Some(control_generation) = message
                                .get("controlGeneration")
                                .and_then(serde_json::Value::as_u64)
                            else {
                                return Ok(());
                            };
                            let host = app.state::<BrowserHost>();
                            if let Ok(snapshot) =
                                host.takeover_active_agent(&session, &tab, control_generation)
                            {
                                let _ = publish_activity(&app, &host, &snapshot);
                                let _ = app.emit(
                                    "aaw://browser-user-takeover",
                                    serde_json::json!({
                                        "sessionId":session,
                                        "tabId":tab,
                                        "controlGeneration":control_generation,
                                    }),
                                );
                            }
                        }
                        _ => {}
                    }
                    Ok(())
                }));
            unsafe {
                if let Ok(core) = platform.controller().CoreWebView2() {
                    let mut token = 0;
                    let _ = core.add_WebMessageReceived(&handler, &mut token);
                    register_frame_pointer_bridge(&core, pointer_context);
                }
            }
        })
        .map_err(|error| error.to_string())
}

#[cfg(windows)]
fn emit_zoom(app: &AppHandle, session_id: &str, tab_id: &str, generation: u64, zoom: f64) {
    let _ = app.emit(
        "aaw://browser-zoom",
        serde_json::json!({
            "sessionId": session_id,
            "tabId": tab_id,
            "tabGeneration": generation,
            "zoom": zoom,
        }),
    );
}

#[cfg(windows)]
fn observe_native_pointer(
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebMessageReceivedEventArgs,
    app: &AppHandle,
    session: &str,
    tab: &str,
    token: &str,
) -> windows_core::Result<()> {
    let mut text = windows_core::PWSTR::null();
    unsafe { args.WebMessageAsJson(&mut text)? };
    let text = webview2_com::CoTaskMemPWSTR::from(text).to_string();
    let Ok(message) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Ok(());
    };
    if message.get("type").and_then(serde_json::Value::as_str) == Some("native-pointer")
        && message.get("token").and_then(serde_json::Value::as_str) == Some(token)
    {
        let _ = app.emit(
            "aaw://browser-native-pointer",
            serde_json::json!({"sessionId": session, "tabId": tab}),
        );
    }
    Ok(())
}

#[cfg(windows)]
fn register_frame_pointer_bridge(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    context: (AppHandle, String, String, String),
) {
    use webview2_com::{
        FrameCreatedEventHandler, Microsoft::Web::WebView2::Win32::ICoreWebView2_4,
    };
    use windows_core::Interface;
    let Ok(core) = core.cast::<ICoreWebView2_4>() else {
        return;
    };
    let handler = FrameCreatedEventHandler::create(Box::new(move |_, args| {
        if let Some(args) = args {
            attach_frame_pointer_handler(&unsafe { args.Frame()? }, context.clone());
        }
        Ok(())
    }));
    let _ = unsafe { core.add_FrameCreated(&handler, &mut 0) };
}

#[cfg(windows)]
fn attach_frame_pointer_handler(
    frame: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Frame,
    context: (AppHandle, String, String, String),
) {
    use webview2_com::{
        FrameChildFrameCreatedEventHandler, FrameWebMessageReceivedEventHandler,
        Microsoft::Web::WebView2::Win32::{ICoreWebView2Frame2, ICoreWebView2Frame7},
    };
    use windows_core::Interface;
    if let Ok(frame) = frame.cast::<ICoreWebView2Frame2>() {
        let (app, session, tab, pointer_token) = context.clone();
        let handler = FrameWebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            observe_native_pointer(&args, &app, &session, &tab, &pointer_token)
        }));
        let _ = unsafe { frame.add_WebMessageReceived(&handler, &mut 0) };
    }
    if let Ok(frame) = frame.cast::<ICoreWebView2Frame7>() {
        let handler = FrameChildFrameCreatedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                attach_frame_pointer_handler(&unsafe { args.Frame()? }, context.clone());
            }
            Ok(())
        }));
        let _ = unsafe { frame.add_FrameCreated(&handler, &mut 0) };
    }
}

#[cfg(windows)]
fn register_zoom_bridge(
    webview: &tauri::Webview,
    app: &AppHandle,
    session_id: &str,
    tab_id: &str,
    tab_generation: u64,
) -> Result<(), String> {
    use webview2_com::ZoomFactorChangedEventHandler;
    let session = session_id.to_owned();
    let tab = tab_id.to_owned();
    let app = app.clone();
    let registration_error = std::sync::Arc::new(Mutex::new(None::<String>));
    let received_error = registration_error.clone();
    webview
        .with_webview(move |platform| {
            let handler =
                ZoomFactorChangedEventHandler::create(Box::new(move |controller, _args| {
                    let Some(controller) = controller else {
                        return Ok(());
                    };
                    let mut zoom = 0.0;
                    unsafe { controller.ZoomFactor(&mut zoom)? };
                    emit_zoom(&app, &session, &tab, tab_generation, zoom);
                    Ok(())
                }));
            let registration = unsafe {
                platform
                    .controller()
                    .add_ZoomFactorChanged(&handler, &mut std::mem::zeroed())
            };
            if let Err(error) = registration
                && let Ok(mut target) = received_error.lock()
            {
                *target = Some(error.to_string());
            }
        })
        .map_err(|error| error.to_string())?;
    if let Some(error) = registration_error
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .take()
    {
        return Err(error);
    }
    Ok(())
}

#[cfg(not(windows))]
fn register_zoom_bridge(
    _webview: &tauri::Webview,
    _app: &AppHandle,
    _session_id: &str,
    _tab_id: &str,
    _tab_generation: u64,
) -> Result<(), String> {
    Err("ZOOM_BRIDGE_NOT_SUPPORTED".into())
}

#[cfg(any(windows, test))]
fn crash_current_tab(
    runtime: &mut BrowserRuntime,
    session: &str,
    tab: &str,
    generation: u64,
) -> bool {
    // 恢复网页后，旧控制器仍可能送达延迟的退出事件。
    let is_current = runtime.spaces.get(session)
        .and_then(|space| space.tabs.get(tab))
        .is_some_and(|current| {
            current.generation == generation
                && current.lifecycle == super::model::TabLifecycle::Ready
        });
    is_current && runtime.crash_tab(session, tab).is_ok()
}

#[test]
fn webview_recovery_ignores_duplicate_and_retired_tab_failures() {
    let mut runtime = BrowserRuntime::default();
    runtime.create_space("main", "workspace", "session").unwrap();
    let old = runtime.create_tab("session", "about:blank").unwrap();
    let id = old.tab_id.as_str();
    assert!(crash_current_tab(&mut runtime, "session", id, old.generation));
    assert!(!crash_current_tab(&mut runtime, "session", id, old.generation));
    let new = runtime.recover_tab("session", id).unwrap();
    assert!(!crash_current_tab(&mut runtime, "session", id, old.generation));
    assert!(crash_current_tab(&mut runtime, "session", id, new.generation));
}

#[cfg(windows)]
fn register_process_failure_bridge(
    webview: &tauri::Webview,
    app: &AppHandle,
    session_id: &str,
    tab_id: &str,
    generation: u64,
) -> Result<(), String> {
    use webview2_com::ProcessFailedEventHandler;
    let session = session_id.to_owned();
    let tab = tab_id.to_owned();
    let app = app.clone();
    let registration_error = std::sync::Arc::new(Mutex::new(None::<String>));
    let received_error = registration_error.clone();
    webview
        .with_webview(move |platform| {
            let handler = ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
                if crate::webview_recovery::failure(args.as_ref()).is_none() {
                    return Ok(());
                }
                let host = app.state::<BrowserHost>();
                if !host.runtime.lock().is_ok_and(|mut runtime| {
                    crash_current_tab(&mut runtime, &session, &tab, generation)
                }) {
                    return Ok(());
                }
                if let Ok(mut approvals) = host.approvals.lock() {
                    for approval in approvals.records.values_mut() {
                        if approval.session_id == session
                            && approval.tab_id == tab
                            && matches!(approval.status.as_str(), "pending" | "approved")
                        {
                            approval.status = "invalidated".into();
                        }
                    }
                }
                let _ = app.emit(
                    "aaw://browser-page",
                    serde_json::json!({"sessionId":session,"tabId":tab,"event":"crashed"}),
                );
                Ok(())
            }));
            let registration = unsafe {
                platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.add_ProcessFailed(&handler, &mut std::mem::zeroed()))
            };
            if let Err(error) = registration
                && let Ok(mut target) = received_error.lock()
            {
                *target = Some(error.to_string());
            }
        })
        .map_err(|error| error.to_string())?;
    if let Some(error) = registration_error
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .take()
    {
        return Err(error);
    }
    Ok(())
}

#[cfg(not(windows))]
fn register_process_failure_bridge(
    _webview: &tauri::Webview,
    _app: &AppHandle,
    _session_id: &str,
    _tab_id: &str,
    _generation: u64,
) -> Result<(), String> {
    Err("PROCESS_FAILURE_BRIDGE_NOT_SUPPORTED".into())
}

#[cfg(windows)]
fn register_permission_bridge(
    webview: &tauri::Webview,
    app: &AppHandle,
    session_id: &str,
    tab_id: &str,
) -> Result<(), String> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
            COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY,
        },
        PermissionRequestedEventHandler,
    };
    let session = session_id.to_owned();
    let tab = tab_id.to_owned();
    let app = app.clone();
    let registration_error = std::sync::Arc::new(Mutex::new(None::<String>));
    let received_error = registration_error.clone();
    webview
        .with_webview(move |platform| {
            let handler = PermissionRequestedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut raw_kind = Default::default();
                unsafe { args.PermissionKind(&mut raw_kind)? };
                let kind = if raw_kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA {
                    "camera"
                } else if raw_kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                    "microphone"
                } else if raw_kind == COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION {
                    "geolocation"
                } else if raw_kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS {
                    "notifications"
                } else {
                    ""
                };
                let mut uri = windows_core::PWSTR::null();
                unsafe { args.Uri(&mut uri)? };
                let uri = unsafe { uri.to_string() }?;
                let host = app.state::<BrowserHost>();
                let allowed = host
                    .permissions
                    .lock()
                    .ok()
                    .and_then(|registry| {
                        super::security::permission_decision(&registry, &session, &uri, kind).ok()
                    })
                    .as_deref()
                    == Some("allow");
                // 权限决策按 AAW 会话保存，WebView2 不得跨会话记住它。
                use windows_core::Interface;
                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2PermissionRequestedEventArgs3;
                if let Ok(request) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    unsafe { request.SetSavesInProfile(false)? };
                } else {
                    unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)? };
                    return Ok(());
                }
                unsafe { args.SetState(if allowed { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY })? };
                if !allowed && !kind.is_empty() {
                    if let Ok(mut registry) = host.permissions.lock()
                        && let Ok(record) = super::security::decide_permission(
                            &mut registry,
                            &session,
                            &uri,
                            kind,
                            false,
                        )
                    {
                        let _ = app.emit(
                            "aaw://browser-permission",
                            serde_json::json!({"sessionId":session,"tabId":tab,"permission":record}),
                        );
                    }
                }
                Ok(())
            }));
            let registration = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    core.add_PermissionRequested(&handler, &mut std::mem::zeroed())
                })
            };
            if let Err(error) = registration
                && let Ok(mut target) = received_error.lock()
            {
                *target = Some(error.to_string());
            }
        })
        .map_err(|error| error.to_string())?;
    if let Some(error) = registration_error
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .take()
    {
        return Err(error);
    }
    Ok(())
}

#[cfg(not(windows))]
fn register_permission_bridge(
    _webview: &tauri::Webview,
    _app: &AppHandle,
    _session_id: &str,
    _tab_id: &str,
) -> Result<(), String> {
    Err("PERMISSION_BRIDGE_NOT_SUPPORTED".into())
}

#[cfg(not(windows))]
fn register_user_message_bridge(
    _webview: &tauri::Webview,
    _app: &AppHandle,
    _session_id: &str,
    _tab_id: &str,
    _generation: u64,
    _pointer_token: String,
) -> Result<(), String> {
    Err("USER_INPUT_BRIDGE_NOT_SUPPORTED".into())
}

impl BrowserHost {
    /// MCP 可从没有页面的会话启动；只初始化端点所属会话，不借用前台空间。
    pub(super) fn prepare_agent_space(
        &self,
        session_id: &str,
        workspace_id: Option<&str>,
        register_partition: impl FnOnce(&str, &str) -> Result<(), String>,
    ) -> Result<(), String> {
        if !self.agent_control_enabled() {
            return Err("AGENT_CONTROL_DISABLED".into());
        }
        super::data::ensure_partition_available(self, session_id)?;
        let workspace_id = {
            let mut runtime = self.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            if !runtime.spaces.contains_key(session_id) {
                runtime.create_space("main", workspace_id.unwrap_or(session_id), session_id)?;
            }
            if workspace_id
                .is_some_and(|workspace| runtime.spaces[session_id].workspace_id != workspace)
            {
                return Err("ACCESS_DENIED".into());
            }
            runtime.assert_session_control(session_id, PageSource::Agent)?;
            runtime.spaces[session_id].workspace_id.clone()
        };
        // 注册失败时保留空空间；下一次调用仍会补全分区，不能跳过半初始化状态。
        register_partition(&workspace_id, session_id)?;
        super::data::ensure_partition_available(self, session_id)
    }

    pub(super) fn invalidate_session_approvals(&self, session_id: &str) -> Result<(), String> {
        let mut approvals = self.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        for approval in approvals.records.values_mut() {
            if approval.session_id == session_id
                && matches!(approval.status.as_str(), "pending" | "approved")
            {
                approval.status = "invalidated".into();
            }
        }
        Ok(())
    }

    pub fn begin_turn_work(
        &self,
        session_id: &str,
    ) -> Result<Option<BrowserSpaceSnapshot>, String> {
        let space = {
            let mut runtime = self.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            runtime.active_turns.insert(session_id.into());
            if !runtime.spaces.contains_key(session_id) {
                return Ok(None);
            }
            runtime.begin_turn(session_id)?
        };
        self.invalidate_session_approvals(session_id)?;
        Ok(Some(BrowserSpaceSnapshot::from(&space)))
    }

    pub fn takeover_active_agent(
        &self,
        session_id: &str,
        tab_id: &str,
        control_generation: u64,
    ) -> Result<BrowserSpaceSnapshot, String> {
        let space = self
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .user_takeover(session_id, tab_id, control_generation)?;
        self.invalidate_session_approvals(session_id)?;
        Ok(BrowserSpaceSnapshot::from(&space))
    }

    pub fn cancel_turn_work(&self, session_id: &str) -> Result<Vec<String>, String> {
        let mut runtime = self.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        runtime.active_turns.remove(session_id);
        if runtime.spaces.contains_key(session_id) {
            runtime.end_turn(session_id)?;
        }
        Ok(runtime.cancel_session_requests(session_id))
    }
}

#[tauri::command]
pub fn browser_resume_agent(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, BrowserHost>,
    session_id: String,
    generation: u64,
) -> Result<BrowserSpaceSnapshot, String> {
    if webview.label() != "main" {
        return Err("ACCESS_DENIED".into());
    }
    if !state.agent_control_enabled() {
        return Err("AGENT_CONTROL_DISABLED".into());
    }
    let space = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .resume_agent(&session_id, generation)?;
    let snapshot = BrowserSpaceSnapshot::from(&space);
    publish_activity(&app, &state, &snapshot)?;
    Ok(snapshot)
}

#[tauri::command]
pub fn browser_begin_work(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
) -> Result<Option<BrowserSpaceSnapshot>, String> {
    let snapshot = state.begin_turn_work(&session_id)?;
    if let Some(snapshot) = &snapshot {
        publish_activity(&app, &state, snapshot)?;
    }
    Ok(snapshot)
}

#[tauri::command]
pub async fn browser_cancel_work(
    app: AppHandle,
    state: State<'_, BrowserHost>,
    session_id: String,
) -> Result<Vec<String>, String> {
    let cancelled = state.cancel_turn_work(&session_id)?;
    let snapshot = state
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .spaces
        .get(&session_id)
        .map(BrowserSpaceSnapshot::from);
    if let Some(snapshot) = &snapshot {
        publish_activity(&app, &state, snapshot)?;
    }
    Ok(cancelled)
}

#[cfg(test)]
mod preview_tests {
    use super::*;

    #[test]
    fn format_preview_data_url_rejects_empty_and_encodes_jpeg() {
        assert_eq!(format_preview_data_url(&[]), Err("PREVIEW_EMPTY".into()));
        let encoded = format_preview_data_url(&[0xff, 0xd8, 0xff, 0xd9]).unwrap();
        assert!(encoded.starts_with("data:image/jpeg;base64,"));
    }

    #[cfg(windows)]
    #[test]
    fn read_mem_stream_round_trips_bytes() {
        use windows::Win32::UI::Shell::SHCreateMemStream;
        let sample = b"\xff\xd8\xff\xe0preview-frame";
        let stream = unsafe { SHCreateMemStream(Some(sample)) }.expect("mem stream");
        let bytes = read_mem_stream(&stream).expect("read stream");
        assert_eq!(bytes, sample);
    }
}
