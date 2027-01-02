use crate::mcp_management::HttpConfig;
use http_body_util::{BodyExt, Full, Limited};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode, body::Bytes};
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
    io::Write as _,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    process::{Child, ChildStdin, Command},
    sync::{Mutex as AsyncMutex, oneshot},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;

const MAX_MESSAGE: usize = 4 * 1024 * 1024;
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(90);
#[cfg(not(test))]
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
#[cfg(test)]
const REQUEST_TIMEOUT: Duration = Duration::from_millis(100);
const WRITE_TOOLS: &[&str] = &[
    "launch_app",
    "activate_window",
    "set_window_rect",
    "click_element",
    "type_element",
    "click",
    "click_text",
    "type_text",
    "key",
    "set_clipboard",
    "drag",
    "mouse_down",
    "mouse_up",
    "hold",
    "scroll",
    "browser_click",
    "browser_type",
    "move",
];
const PHYSICAL_TOOLS: &[&str] = &[
    "move",
    "click",
    "click_text",
    "type_text",
    "key",
    "drag",
    "mouse_down",
    "mouse_up",
    "hold",
    "scroll",
];

#[derive(Clone, serde::Serialize)]
struct Lease {
    session_id: String,
    generation: String,
    expires_epoch: u64,
}

struct PendingApproval {
    session_id: String,
    tool: String,
    process: String,
    level: String,
    grant_kind: String,
    sender: oneshot::Sender<bool>,
}

#[derive(Clone, serde::Serialize)]
pub struct ControlActivation {
    pub session_id: String,
    pub activation_id: String,
}

pub struct ControlRelease {
    pub removed: bool,
    pub session_id: String,
    pub activation_id: String,
}

pub struct ControlClear {
    pub generation: String,
    pub inactive: Vec<ControlActivation>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlMode {
    Structured,
    Physical,
}

#[derive(Default)]
pub struct ControlRegistry {
    activations: Vec<ControlActivation>,
    next_id: HashMap<String, usize>,
}

impl ControlRegistry {
    pub fn len(&self) -> usize {
        self.activations.len()
    }

    pub fn contains(&self, session_id: &str) -> bool {
        self.activations
            .iter()
            .any(|activation| activation.session_id == session_id)
    }

    pub fn overlay_mode(&self) -> ControlMode {
        ControlMode::Structured
    }

    pub fn sessions(&self) -> Vec<ControlActivation> {
        self.activations.clone()
    }

    pub fn activate(&mut self, session_id: &str) -> ControlActivation {
        if let Some(index) = self
            .activations
            .iter()
            .position(|activation| activation.session_id == session_id)
        {
            let activation = self.activations.remove(index);
            self.activations.push(activation.clone());
            return activation;
        }
        let next_id = self.next_id.entry(session_id.into()).or_default();
        *next_id += 1;
        let activation = ControlActivation {
            session_id: session_id.into(),
            activation_id: format!("{session_id}{next_id}"),
        };
        self.activations.push(activation.clone());
        activation
    }

    pub fn release(&mut self, session_id: &str, activation_id: &str) -> ControlRelease {
        let index = self.activations.iter().position(|activation| {
            activation.session_id == session_id && activation.activation_id == activation_id
        });
        let removed = index.is_some();
        if let Some(index) = index {
            self.activations.remove(index);
        }
        ControlRelease {
            removed,
            session_id: session_id.into(),
            activation_id: activation_id.into(),
        }
    }

    pub fn target(&self) -> Option<ControlActivation> {
        self.activations.last().cloned()
    }

    pub fn rebind(&mut self, previous: &str, current: &str) -> ControlActivation {
        if let Some(activation) = self
            .activations
            .iter_mut()
            .find(|activation| activation.session_id == previous)
        {
            activation.session_id = current.into();
            return activation.clone();
        }
        self.activate(current)
    }

    pub fn retire(&mut self, session_id: &str) -> ControlRelease {
        self.revoke(session_id)
    }

    pub fn revoke(&mut self, session_id: &str) -> ControlRelease {
        let activation_id = self
            .activations
            .iter()
            .find(|activation| activation.session_id == session_id)
            .map(|activation| activation.activation_id.clone())
            .unwrap_or_default();
        let before = self.activations.len();
        self.activations
            .retain(|activation| activation.session_id != session_id);
        ControlRelease {
            removed: self.activations.len() != before,
            session_id: session_id.into(),
            activation_id,
        }
    }

    pub fn clear(&mut self, generation: &str) -> ControlClear {
        ControlClear {
            generation: generation.into(),
            inactive: std::mem::take(&mut self.activations),
        }
    }
}

pub fn requires_overlay(tool: &str) -> bool {
    WRITE_TOOLS.contains(&tool)
}

pub fn requires_physical_lease(tool: &str, has_structured_element: bool) -> bool {
    PHYSICAL_TOOLS.contains(&tool) && !has_structured_element
}

struct BridgeControl<R: tauri::Runtime> {
    writer: AsyncMutex<ChildStdin>,
    responses: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    request_instances: Mutex<HashMap<String, String>>,
    request_origins: Mutex<HashMap<String, String>>,
    approvals: Mutex<HashMap<String, PendingApproval>>,
    sessions: Mutex<HashMap<String, String>>,
    desktop_grants: Mutex<HashSet<String>>,
    admission: AsyncMutex<()>,
    lease: Mutex<Option<Lease>>,
    generation: String,
    port: u16,
    host_token: String,
    root: PathBuf,
    app: AppHandle<R>,
    overlays: Mutex<crate::deskpilot_overlay::OverlayWindows<R>>,
    allowed_apps: Mutex<crate::deskpilot_apps::AllowedApps>,
    control: Mutex<ControlRegistry>,
    control_diagnostics: Mutex<Option<String>>,
    terminated_sessions: Arc<Mutex<HashSet<String>>>,
}

struct Bridge<R: tauri::Runtime> {
    child: Child,
    control: Arc<BridgeControl<R>>,
    root: PathBuf,
}

type PendingCall = (Value, String, oneshot::Receiver<Value>);

pub struct DeskPilotHost<R: tauri::Runtime = tauri::Wry> {
    bridge: AsyncMutex<Option<Bridge<R>>>,
    terminated_sessions: Arc<Mutex<HashSet<String>>>,
}

impl<R: tauri::Runtime> Default for DeskPilotHost<R> {
    fn default() -> Self {
        Self {
            bridge: AsyncMutex::new(None),
            terminated_sessions: Arc::new(Mutex::new(HashSet::new())),
        }
    }
}

fn now_epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn valid_session(session_id: &str) -> Result<()> {
    if session_id.is_empty()
        || session_id.len() > 160
        || !session_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return Err("INVALID_SESSION: 会话标识无效".into());
    }
    Ok(())
}

pub(crate) fn sidecar_exe<R: tauri::Runtime>(app: &AppHandle<R>) -> PathBuf {
    if let Some(path) = std::env::var_os("AAW_DESKPILOT_EXE") {
        return PathBuf::from(path);
    }
    let bundled =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../services/deskpilot/deskpilot.exe");
    if bundled.is_file() {
        return bundled;
    }
    app.path()
        .resource_dir()
        .map(|root| root.join("deskpilot").join("deskpilot.exe"))
        .unwrap_or_else(|_| PathBuf::from("deskpilot/deskpilot.exe"))
}

fn sidecar_policy<R: tauri::Runtime>(app: &AppHandle<R>) -> PathBuf {
    let bundled = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../services/deskpilot/policy.yml");
    if bundled.is_file() {
        return bundled;
    }
    app.path()
        .resource_dir()
        .map(|root| root.join("deskpilot").join("policy.yml"))
        .unwrap_or_else(|_| PathBuf::from("deskpilot/policy.yml"))
}

fn integration_root() -> PathBuf {
    if let Some(path) = std::env::var_os("AAW_DESKPILOT_HOME") {
        return PathBuf::from(path);
    }
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("AAW")
        .join("deskpilot-integration")
}

fn audit_export_path(root: &Path, session_id: &str) -> PathBuf {
    let digest = format!("{:x}", Sha256::digest(session_id.as_bytes()));
    root.join("exports").join(format!("{digest}.jsonl"))
}

fn response(status: StatusCode, body: Option<Value>) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::new(
        body.map_or_else(Bytes::new, |value| Bytes::from(value.to_string())),
    ));
    *response.status_mut() = status;
    if status == StatusCode::OK {
        response.headers_mut().insert(
            "content-type",
            hyper::header::HeaderValue::from_static("application/json"),
        );
    }
    response
}

fn rpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message.into()}})
}

fn tool_error(id: Value, code: &str, message: impl Into<String>) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": {"content": [{"type": "text", "text": json!({"ok": false, "error_code": code, "message": message.into(), "data": Value::Null}).to_string()}]}})
}

async fn request_approval<R: tauri::Runtime>(
    control: Arc<BridgeControl<R>>,
    session_id: &str,
    _tool: &str,
    process: &str,
    level: &str,
) -> bool {
    let approval_id = Uuid::new_v4().simple().to_string();
    let (sender, receiver) = oneshot::channel();
    let grant_kind = if process.is_empty() {
        "desktop"
    } else {
        match control
            .allowed_apps
            .lock()
            .expect("应用白名单锁")
            .scope_of(process)
        {
            Some(crate::deskpilot_apps::GrantScope::All) => "reuse",
            Some(crate::deskpilot_apps::GrantScope::Regular) => "upgrade",
            None => "first",
        }
    };
    control.approvals.lock().expect("审批表锁").insert(
        approval_id.clone(),
        PendingApproval {
            session_id: session_id.to_string(),
            tool: _tool.to_string(),
            process: process.to_string(),
            level: level.to_string(),
            grant_kind: grant_kind.to_string(),
            sender,
        },
    );
    let event = json!({
        "approval_id": approval_id,
        "session_id": session_id,
        "tool": _tool,
        "process": process,
        "level": level,
    });
    if control.app.emit("deskpilot://approval", event).is_err() {
        control
            .approvals
            .lock()
            .expect("审批表锁")
            .remove(&approval_id);
        return false;
    }
    let outcome = tokio::time::timeout(APPROVAL_TIMEOUT, receiver).await;
    control
        .approvals
        .lock()
        .expect("审批表锁")
        .remove(&approval_id);
    matches!(outcome, Ok(Ok(true)))
}

fn show_overlay_mode<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    session_id: &str,
    mode: ControlMode,
) -> std::result::Result<(), (String, String)> {
    control
        .overlays
        .lock()
        .expect("提示窗口锁")
        .show_mode(&control.app, session_id, false, mode)
        .map_err(|error| ("OVERLAY_UNAVAILABLE".into(), error))
}

fn hide_overlay<R: tauri::Runtime>(control: &Arc<BridgeControl<R>>) {
    control.overlays.lock().expect("提示窗口锁").hide();
}

fn control_mode<R: tauri::Runtime>(control: &Arc<BridgeControl<R>>, physical: bool) -> ControlMode {
    if physical || control.lease.lock().expect("租约锁").is_some() {
        ControlMode::Physical
    } else {
        ControlMode::Structured
    }
}

fn record_control_event<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    event: &str,
    activation: &ControlActivation,
    mode: ControlMode,
) {
    let path = control.root.join("control-events.jsonl");
    let record = || {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(io_error)?;
        file.write_all(
            json!({
                "generation": control.generation,
                "session_id": activation.session_id,
                "activation_id": activation.activation_id,
                "event": event,
                "mode": format!("{mode:?}"),
                "epoch": now_epoch(),
            })
            .to_string()
            .as_bytes(),
        )
        .map_err(io_error)?;
        file.write_all(b"\n").map_err(io_error)
    };
    if std::env::var_os("AAW_DESKPILOT_CONTROL_LOG_FAIL").is_some() || record().is_err() {
        *control.control_diagnostics.lock().expect("控制诊断锁") =
            Some(path.to_string_lossy().into_owned());
    }
}

fn activate_control<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    session_id: &str,
    physical: bool,
) -> std::result::Result<(), (String, String)> {
    let existed = control
        .control
        .lock()
        .expect("控制注册表锁")
        .contains(session_id);
    let activation = control
        .control
        .lock()
        .expect("控制注册表锁")
        .activate(session_id);
    let previous_mode = control_mode(control, false);
    let mode = control_mode(control, physical);
    if let Err(error) = show_overlay_mode(control, session_id, mode) {
        control
            .control
            .lock()
            .expect("控制注册表锁")
            .release(session_id, &activation.activation_id);
        return Err(error);
    }
    if !existed {
        let _ = control.app.emit(
            "deskpilot://control",
            json!({"session_id": session_id, "activation_id": activation.activation_id, "active": true}),
        );
        record_control_event(control, "active", &activation, mode);
    }
    if !existed || previous_mode != mode {
        record_control_event(control, "mode", &activation, mode);
    }
    Ok(())
}

fn finish_control_release<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    release: ControlRelease,
) {
    let had_lease = control
        .lease
        .lock()
        .expect("租约锁")
        .as_ref()
        .is_some_and(|lease| lease.session_id == release.session_id);
    if had_lease {
        control.lease.lock().expect("租约锁").take();
        let _ = control.app.emit(
            "deskpilot://lease",
            json!({"session_id": release.session_id, "active": false, "paused": false}),
        );
    }
    if release.removed {
        let _ = control.app.emit(
            "deskpilot://control",
            json!({"session_id": release.session_id, "activation_id": release.activation_id, "active": false}),
        );
        record_control_event(
            control,
            "inactive",
            &ControlActivation {
                session_id: release.session_id,
                activation_id: release.activation_id,
            },
            control_mode(control, false),
        );
    }
    let target = control.control.lock().expect("控制注册表锁").target();
    let Some(target) = target else {
        hide_overlay(control);
        return;
    };
    let mode = control_mode(control, false);
    if show_overlay_mode(control, &target.session_id, mode).is_err() {
        hide_overlay(control);
    }
}

fn response_key(forwarded_id: &str) -> String {
    Value::String(forwarded_id.to_string()).to_string()
}

fn external_request_key(token: &str, original_id: &Value) -> String {
    format!("{token}:{}", original_id)
}

fn ensure_request_instance<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    token: &str,
    original_id: &Value,
) -> String {
    let external = external_request_key(token, original_id);
    if let Some(forwarded) = control
        .request_instances
        .lock()
        .expect("请求实例表锁")
        .get(&external)
        .cloned()
    {
        if control
            .request_origins
            .lock()
            .expect("请求来源表锁")
            .contains_key(&response_key(&forwarded))
        {
            return forwarded;
        }
    }
    let forwarded = format!("deskpilot:{}", Uuid::new_v4().simple());
    control
        .request_instances
        .lock()
        .expect("请求实例表锁")
        .insert(external.clone(), forwarded.clone());
    control
        .request_origins
        .lock()
        .expect("请求来源表锁")
        .insert(response_key(&forwarded), external);
    forwarded
}

fn cancellation_request_instance<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    token: &str,
    original_id: &Value,
) -> String {
    let external = external_request_key(token, original_id);
    if let Some(forwarded) = control
        .request_instances
        .lock()
        .expect("请求实例表锁")
        .get(&external)
        .cloned()
    {
        return forwarded;
    }
    ensure_request_instance(control, token, original_id)
}

fn remove_pending_response<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    key: &str,
) -> Option<oneshot::Sender<Value>> {
    let sender = control.responses.lock().expect("响应表锁").remove(key);
    control
        .request_origins
        .lock()
        .expect("请求来源表锁")
        .remove(key);
    sender
}

fn discard_pending_call<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    wait: &Option<PendingCall>,
) {
    if let Some((_, forwarded, _)) = wait {
        remove_pending_response(control, &response_key(forwarded));
    }
}

fn cancel_pending_io<R: tauri::Runtime>(control: &Arc<BridgeControl<R>>) {
    let responses = std::mem::take(&mut *control.responses.lock().expect("响应表锁"));
    drop(responses);
    control
        .request_instances
        .lock()
        .expect("请求实例表锁")
        .clear();
    control
        .request_origins
        .lock()
        .expect("请求来源表锁")
        .clear();
    let approvals = std::mem::take(&mut *control.approvals.lock().expect("审批表锁"));
    for approval in approvals.into_values() {
        let _ = approval.sender.send(false);
    }
}

fn cancel_pending_approvals<R: tauri::Runtime>(control: &Arc<BridgeControl<R>>) {
    let approvals = std::mem::take(&mut *control.approvals.lock().expect("审批表锁"));
    for approval in approvals.into_values() {
        let _ = approval.sender.send(false);
    }
}

fn cancel_session_io<R: tauri::Runtime>(control: &Arc<BridgeControl<R>>, session_id: &str) {
    let prefixes: Vec<String> = control
        .sessions
        .lock()
        .expect("会话表锁")
        .iter()
        .filter(|(_, owner)| owner.as_str() == session_id)
        .map(|(token, _)| format!("{token}:"))
        .collect();
    let forwarded_ids: Vec<String> = control
        .request_instances
        .lock()
        .expect("请求实例表锁")
        .iter()
        .filter(|(external, _)| prefixes.iter().any(|prefix| external.starts_with(prefix)))
        .map(|(_, forwarded)| forwarded.clone())
        .collect();
    for forwarded in forwarded_ids {
        remove_pending_response(control, &response_key(&forwarded));
    }
    control
        .request_instances
        .lock()
        .expect("请求实例表锁")
        .retain(|external, _| !prefixes.iter().any(|prefix| external.starts_with(prefix)));
    control
        .request_origins
        .lock()
        .expect("请求来源表锁")
        .retain(|_, external| !prefixes.iter().any(|prefix| external.starts_with(prefix)));
    let stale: Vec<String> = control
        .approvals
        .lock()
        .expect("审批表锁")
        .keys()
        .cloned()
        .collect();
    for approval_id in stale {
        let sender = {
            let mut approvals = control.approvals.lock().expect("审批表锁");
            if approvals
                .get(&approval_id)
                .is_some_and(|approval| approval.session_id == session_id)
            {
                approvals.remove(&approval_id)
            } else {
                None
            }
        };
        if let Some(approval) = sender {
            let _ = approval.sender.send(false);
        }
    }
}

async fn check_write<R: tauri::Runtime>(
    control: Arc<BridgeControl<R>>,
    session_id: &str,
    process: &str,
    tool: &str,
    physical: bool,
) -> std::result::Result<(), (String, String)> {
    debug_assert!(requires_overlay(tool));
    let _admission = control.admission.lock().await;
    if control
        .terminated_sessions
        .lock()
        .expect("回合终止锁")
        .contains(session_id)
    {
        return Err((
            "USER_TAKEOVER".into(),
            "当前 Agent 回合已由用户接管终止，请由用户发起新回合".into(),
        ));
    }
    if process.is_empty() {
        if !control
            .desktop_grants
            .lock()
            .expect("桌面授权锁")
            .contains(session_id)
        {
            if !request_approval(control.clone(), session_id, "desktop", process, "L2").await {
                return Err((
                    "DESKTOP_PERMISSION_REQUIRED".into(),
                    "需要用户在 AAW 中批准桌面自动化总授权".into(),
                ));
            }
            control
                .desktop_grants
                .lock()
                .expect("桌面授权锁")
                .insert(session_id.into());
        }
    } else if !control
        .allowed_apps
        .lock()
        .expect("应用白名单锁")
        .allows(process, "L2")
        && !request_approval(control.clone(), session_id, "application", process, "L2").await
    {
        return Err((
            "APPLICATION_PERMISSION_REQUIRED".into(),
            "需要用户在 AAW 中批准目标应用权限".into(),
        ));
    }
    if physical {
        let current_lease = { control.lease.lock().expect("租约锁").clone() };
        if let Some(lease) = current_lease {
            if lease.expires_epoch > now_epoch() && lease.session_id != session_id {
                return Err(("LEASE_CONFLICT".into(), "另一会话正在接管桌面输入".into()));
            }
            if lease.expires_epoch > now_epoch() && lease.session_id == session_id {
                activate_control(&control, session_id, true)?;
                return Ok(());
            }
        }
        control.lease.lock().expect("租约锁").take();
        let has_app_grant = if process.is_empty() {
            control
                .desktop_grants
                .lock()
                .expect("桌面授权锁")
                .contains(session_id)
        } else {
            control
                .allowed_apps
                .lock()
                .expect("应用白名单锁")
                .contains(process)
        };
        if !has_app_grant
            && !request_approval(control.clone(), session_id, "takeover", process, "L2").await
        {
            return Err(("TAKEOVER_REQUIRED".into(), "需要用户批准阶段接管".into()));
        }
    }
    activate_control(&control, session_id, physical)?;
    if physical {
        *control.lease.lock().expect("租约锁") = Some(Lease {
            session_id: session_id.into(),
            generation: control.generation.clone(),
            expires_epoch: now_epoch() + 3600,
        });
        let _ = control.app.emit(
            "deskpilot://lease",
            json!({"session_id": session_id, "active": true, "paused": false}),
        );
    }
    Ok(())
}

fn is_host_window<R: tauri::Runtime>(app: &AppHandle<R>, hwnd: i64) -> bool {
    let Some(main) = app
        .get_webview_window("main")
        .and_then(|window| window.hwnd().ok().map(|hwnd| hwnd.0 as isize))
    else {
        return false;
    };
    if hwnd == main as i64 {
        return true;
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GA_ROOT, GetAncestor, IsChild};
        return IsChild(main as _, hwnd as _) != 0
            || GetAncestor(hwnd as _, GA_ROOT) as isize == main;
    }
    #[cfg(not(windows))]
    false
}

fn upstream_tool_name(public_name: &str) -> &str {
    match public_name {
        "deskpilot_browser_snapshot" => "browser_snapshot",
        "deskpilot_browser_get_rect" => "browser_get_rect",
        "deskpilot_browser_click" => "browser_click",
        "deskpilot_browser_type" => "browser_type",
        other => other,
    }
}

fn public_tool_name(upstream_name: &str) -> &str {
    match upstream_name {
        "browser_snapshot" => "deskpilot_browser_snapshot",
        "browser_get_rect" => "deskpilot_browser_get_rect",
        "browser_click" => "deskpilot_browser_click",
        "browser_type" => "deskpilot_browser_type",
        other => other,
    }
}

async fn call_mcp<R: tauri::Runtime>(
    control: Arc<BridgeControl<R>>,
    token: &str,
    mut message: Value,
) -> Result<Option<Value>> {
    let session_id = control
        .sessions
        .lock()
        .expect("会话表锁")
        .get(token)
        .cloned()
        .ok_or("INVALID_SESSION: 凭据或会话已失效")?;
    let method = message["method"].as_str().unwrap_or_default().to_string();
    let is_tools_list = method == "tools/list";
    let original_id = message.get("id").cloned();
    let wait = original_id.as_ref().map(|original| {
        let forwarded = ensure_request_instance(&control, token, original);
        message["id"] = Value::from(forwarded.clone());
        let (sender, receiver) = oneshot::channel();
        control
            .responses
            .lock()
            .expect("响应表锁")
            .insert(response_key(&forwarded), sender);
        trace_rpc(
            &control,
            &json!({"method":"deskpilot-forward","id":forwarded}),
        );
        (original.clone(), forwarded, receiver)
    });
    if method == "tools/call" {
        let public_tool = message
            .pointer("/params/name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let tool = upstream_tool_name(public_tool).to_string();
        message["params"]["name"] = Value::from(tool.clone());
        let hwnd = message
            .pointer("/params/arguments/hwnd")
            .and_then(Value::as_i64)
            .or_else(|| {
                message
                    .pointer("/params/arguments/window")
                    .and_then(Value::as_i64)
            });
        if hwnd.is_some_and(|hwnd| is_host_window(&control.app, hwnd)) {
            discard_pending_call(&control, &wait);
            return Ok(Some(tool_error(
                original_id.clone().unwrap_or(Value::Null),
                "WRONG_BACKEND",
                "AAW 内置页面只能由 AAW Browser MCP 操作",
            )));
        }
        if matches!(tool.as_str(), "browser_click" | "browser_type")
            && !message
                .pointer("/params/arguments/target_id")
                .and_then(Value::as_str)
                .is_some_and(|target| !target.is_empty())
        {
            discard_pending_call(&control, &wait);
            return Ok(Some(tool_error(
                original_id.clone().unwrap_or(Value::Null),
                "INVALID_PARAMS",
                "AAW 共管浏览器写入必须显式指定 target_id；请先 browser_snapshot 重新观察",
            )));
        }
        if WRITE_TOOLS.contains(&tool.as_str()) {
            let process = message
                .pointer("/params/arguments/process")
                .and_then(Value::as_str)
                .or_else(|| {
                    if tool == "launch_app" {
                        message
                            .pointer("/params/arguments/app")
                            .and_then(Value::as_str)
                    } else {
                        None
                    }
                })
                .unwrap_or("");
            let structured_scroll = tool == "scroll"
                && message
                    .pointer("/params/arguments/name")
                    .and_then(Value::as_str)
                    .is_some_and(|name| !name.is_empty());
            let physical = requires_physical_lease(&tool, structured_scroll);
            if let Err((code, error_message)) =
                check_write(control.clone(), &session_id, process, &tool, physical).await
            {
                discard_pending_call(&control, &wait);
                return Ok(Some(tool_error(
                    original_id.clone().unwrap_or(Value::Null),
                    &code,
                    error_message,
                )));
            }
        }
    }
    if method == "notifications/cancelled" {
        if let Some(request_id) = message.pointer("/params/requestId").cloned() {
            message["params"]["requestId"] =
                Value::from(cancellation_request_instance(&control, token, &request_id));
        }
    }
    if let Some(arguments) = message
        .pointer_mut("/params/arguments")
        .and_then(Value::as_object_mut)
    {
        arguments.insert("_aaw_session_id".into(), Value::from(session_id.clone()));
    }
    let write_result = async {
        let mut writer = control.writer.lock().await;
        writer
            .write_all(message.to_string().as_bytes())
            .await
            .map_err(io_error)?;
        writer.write_all(b"\n").await.map_err(io_error)?;
        writer.flush().await.map_err(io_error)
    }
    .await;
    if let Err(error) = write_result {
        if let Some((_, forwarded, _)) = &wait {
            remove_pending_response(&control, &response_key(forwarded));
        }
        return Err(error);
    }
    let Some((original_id, forwarded_id, wait)) = wait else {
        return Ok(None);
    };
    match tokio::time::timeout(REQUEST_TIMEOUT, wait).await {
        Ok(Ok(mut value)) => {
            value["id"] = original_id;
            if is_tools_list {
                if let Some(tools) = value
                    .pointer_mut("/result/tools")
                    .and_then(Value::as_array_mut)
                {
                    tools.retain(|tool| tool["name"] != "request_remove_from_whitelist");
                    for tool in tools {
                        if let Some(name) = tool["name"].as_str() {
                            tool["name"] = Value::from(public_tool_name(name));
                        }
                    }
                }
            }
            if let Some(tool) = message["params"]["name"].as_str() {
                if WRITE_TOOLS.contains(&tool) {
                    let process = message
                        .pointer("/params/arguments/process")
                        .and_then(Value::as_str)
                        .or_else(|| {
                            if tool == "launch_app" {
                                message
                                    .pointer("/params/arguments/app")
                                    .and_then(Value::as_str)
                            } else {
                                None
                            }
                        })
                        .unwrap_or("");
                    let payload = value["id"].clone();
                    let grant_kind = if process.is_empty() {
                        "desktop"
                    } else {
                        match control
                            .allowed_apps
                            .lock()
                            .expect("应用白名单锁")
                            .scope_of(process)
                        {
                            Some(crate::deskpilot_apps::GrantScope::All) => "reuse",
                            Some(crate::deskpilot_apps::GrantScope::Regular) => "regular",
                            None => "unauthorized",
                        }
                    };
                    let result = value
                        .pointer("/result/content/0/text")
                        .and_then(Value::as_str)
                        .and_then(|text| serde_json::from_str::<Value>(text).ok())
                        .unwrap_or(Value::Null);
                    trace_permission_event(json!({
                        "event": "execution",
                        "session_id": session_id,
                        "tool": tool,
                        "process": process,
                        "request_id": payload,
                        "grant_kind": grant_kind,
                        "ok": result["ok"].as_bool().unwrap_or(false),
                        "error_code": result["error_code"].as_str().unwrap_or(""),
                    }));
                }
            }
            Ok(Some(value))
        }
        _ => {
            remove_pending_response(&control, &response_key(&forwarded_id));
            let mut error = rpc_error(
                original_id,
                -32000,
                "DeskPilot 请求超时或连接中断；动作可能已发送，禁止盲目重试，请重新观察目标",
            );
            error["error"]["data"] = json!({"side_effect": "unknown", "retry": "reobserve"});
            Ok(Some(error))
        }
    }
}

fn io_error(error: std::io::Error) -> String {
    format!("DeskPilot I/O 失败: {error}")
}

fn trace_permission_event(event: Value) {
    let directory = integration_root().join("audit").join("logs");
    let path = directory.join("permission-events.jsonl");
    if std::fs::create_dir_all(&directory).is_err() {
        return;
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        use std::io::Write;
        let _ = writeln!(file, "{event}");
    }
}

fn trace_http<R: tauri::Runtime>(control: &BridgeControl<R>, method: &Method, path: &str) {
    let trace_path = control.root.join("http-requests.jsonl");
    if trace_path
        .metadata()
        .is_ok_and(|metadata| metadata.len() > 64 * 1024)
    {
        let _ = std::fs::write(&trace_path, "");
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(trace_path)
    {
        use std::io::Write;
        let _ = writeln!(
            file,
            "{}",
            json!({"method":method.as_str(),"path":path,"timestamp":now_epoch()})
        );
    }
}

fn trace_rpc<R: tauri::Runtime>(control: &BridgeControl<R>, message: &Value) {
    let trace_path = control.root.join("http-requests.jsonl");
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(trace_path)
    {
        use std::io::Write;
        let _ = writeln!(
            file,
            "{}",
            json!({"rpc_method":message["method"],"id":message["id"],"protocolVersion":message["result"]["protocolVersion"],"requestProtocolVersion":message["params"]["protocolVersion"],"clientInfo":message["params"]["clientInfo"],"error":message["error"]})
        );
    }
}

async fn serve<R: tauri::Runtime>(
    request: Request<hyper::body::Incoming>,
    control: Arc<BridgeControl<R>>,
) -> std::result::Result<Response<Full<Bytes>>, Infallible> {
    let path = request.uri().path().to_string();
    trace_http(&control, request.method(), &path);
    if request.method() != Method::POST {
        return Ok(response(StatusCode::METHOD_NOT_ALLOWED, None));
    }
    let headers = request.headers().clone();
    let token = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("");
    let host_token = headers
        .get("x-deskpilot-host-token")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if path != "/mcp" && host_token != control.host_token {
        return Ok(response(StatusCode::UNAUTHORIZED, None));
    }
    let body = match Limited::new(request.into_body(), MAX_MESSAGE)
        .collect()
        .await
    {
        Ok(body) => body.to_bytes(),
        Err(_) => return Ok(response(StatusCode::PAYLOAD_TOO_LARGE, None)),
    };
    let message: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => return Ok(response(StatusCode::BAD_REQUEST, None)),
    };
    match path.as_str() {
        "/mcp" => {
            if !control
                .sessions
                .lock()
                .expect("会话表锁")
                .contains_key(token)
            {
                return Ok(response(StatusCode::UNAUTHORIZED, None));
            }
            trace_rpc(&control, &message);
            let id = message.get("id").cloned().unwrap_or(Value::Null);
            let is_initialize = message["method"] == "initialize";
            let is_tools_list = message["method"] == "tools/list";
            let outcome = call_mcp(control.clone(), token, message).await;
            if is_tools_list {
                if let Ok(Some(value)) = &outcome {
                    trace_rpc(
                        &control,
                        &json!({"method":"tools-list-result","result":{"count":value.pointer("/result/tools").and_then(Value::as_array).map(Vec::len),"error":value["error"]}}),
                    );
                }
            }
            if is_initialize {
                if let Ok(Some(value)) = &outcome {
                    trace_rpc(
                        &control,
                        &json!({"method":"initialize-result","result":value["result"]}),
                    );
                }
            }
            match outcome {
                Ok(Some(value)) => Ok(response(StatusCode::OK, Some(value))),
                Ok(None) => Ok(response(StatusCode::ACCEPTED, None)),
                Err(error) => Ok(response(StatusCode::OK, Some(rpc_error(id, -32000, error)))),
            }
        }
        "/approval" => {
            let session = message["session_id"].as_str().unwrap_or("");
            if !control
                .sessions
                .lock()
                .expect("会话表锁")
                .values()
                .any(|owner| owner == session)
            {
                return Ok(response(StatusCode::UNAUTHORIZED, None));
            }
            let tool = message["tool"].as_str().unwrap_or("desktop");
            let process = message["process"].as_str().unwrap_or("");
            let level = message["level"].as_str().unwrap_or("L2");
            let approved = if control
                .allowed_apps
                .lock()
                .expect("应用白名单锁")
                .allows(process, level)
            {
                true
            } else {
                request_approval(control, session, tool, process, level).await
            };
            Ok(response(
                StatusCode::OK,
                Some(json!({"decision": if approved { "approve_once" } else { "deny" }})),
            ))
        }
        "/health" => Ok(response(
            StatusCode::OK,
            Some(json!({"status": "ok", "generation": control.generation})),
        )),
        _ => Ok(response(StatusCode::NOT_FOUND, None)),
    }
}

async fn control_request<R: tauri::Runtime>(
    control: &Arc<BridgeControl<R>>,
    method: &str,
    timeout: Duration,
) -> Result<Value> {
    let id = Uuid::new_v4().simple().to_string();
    let (sender, receiver) = oneshot::channel();
    control
        .responses
        .lock()
        .expect("响应表锁")
        .insert(Value::String(id.clone()).to_string(), sender);
    {
        let mut writer = control.writer.lock().await;
        writer
            .write_all(
                json!({"jsonrpc":"2.0","id":id,"method":method,"params":{}})
                    .to_string()
                    .as_bytes(),
            )
            .await
            .map_err(io_error)?;
        writer.write_all(b"\n").await.map_err(io_error)?;
        writer.flush().await.map_err(io_error)?;
    }
    match tokio::time::timeout(timeout, receiver).await {
        Ok(Ok(value)) if value["error"].is_null() => Ok(value),
        Ok(Ok(value)) => Err(format!("DeskPilot 健康检查返回错误: {}", value["error"])),
        _ => {
            remove_pending_response(control, &response_key(&id));
            Err("DeskPilot 健康检查超时或进程提前退出".into())
        }
    }
}

async fn start_bridge<R: tauri::Runtime>(
    app: &AppHandle<R>,
    terminated_sessions: Arc<Mutex<HashSet<String>>>,
) -> Result<Bridge<R>> {
    let root = integration_root();
    std::fs::create_dir_all(&root).map_err(io_error)?;
    let policy = root.join("policy.yml");
    if !policy.is_file() {
        let source = sidecar_policy(app);
        std::fs::copy(&source, &policy).map_err(io_error)?;
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(io_error)?;
    let port = listener.local_addr().map_err(io_error)?.port();
    let host_token = Uuid::new_v4().simple().to_string();
    let generation = Uuid::new_v4().simple().to_string();
    let mut command = Command::new(sidecar_exe(app));
    command
        .env("DESKPILOT_POLICY_PATH", &policy)
        .env("DESKPILOT_LOCAL_POLICY_PATH", root.join("policy.local.yml"))
        .env("DESKPILOT_AUDIT_DIR", root.join("audit"))
        .env(
            "DESKPILOT_AAW_APPROVAL_URL",
            format!("http://127.0.0.1:{port}/approval"),
        )
        .env("DESKPILOT_AAW_APPROVAL_TOKEN", &host_token)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    command.kill_on_drop(true);
    #[cfg(test)]
    command.stderr(Stdio::inherit());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(io_error)?;
    let writer = child.stdin.take().ok_or("DeskPilot stdin 不可用")?;
    let stdout = child.stdout.take().ok_or("DeskPilot stdout 不可用")?;
    let control = Arc::new(BridgeControl {
        writer: AsyncMutex::new(writer),
        responses: Mutex::new(HashMap::new()),
        request_instances: Mutex::new(HashMap::new()),
        request_origins: Mutex::new(HashMap::new()),
        approvals: Mutex::new(HashMap::new()),
        sessions: Mutex::new(HashMap::new()),
        desktop_grants: Mutex::new(HashSet::new()),
        admission: AsyncMutex::new(()),
        lease: Mutex::new(None),
        generation: generation.clone(),
        port,
        host_token,
        root: root.clone(),
        app: app.clone(),
        overlays: Mutex::new(crate::deskpilot_overlay::OverlayWindows::default()),
        allowed_apps: Mutex::new(crate::deskpilot_apps::AllowedApps::load(
            root.join("allowed-apps.json"),
        )?),
        control: Mutex::new(ControlRegistry::default()),
        control_diagnostics: Mutex::new(None),
        terminated_sessions,
    });
    let reader_control = control.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(id) = value.get("id").cloned() else {
                continue;
            };
            if let Some(sender) = remove_pending_response(&reader_control, &id.to_string()) {
                let _ = sender.send(value);
            }
        }
        reader_control
            .control
            .lock()
            .expect("控制注册表锁")
            .clear(&reader_control.generation);
        reader_control.lease.lock().expect("租约锁").take();
        hide_overlay(&reader_control);
        cancel_pending_io(&reader_control);
    });
    let server_control = control.clone();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let control = server_control.clone();
            tokio::spawn(async move {
                let _ = http1::Builder::new()
                    .keep_alive(false)
                    .serve_connection(
                        TokioIo::new(stream),
                        service_fn(move |request| serve(request, control.clone())),
                    )
                    .await;
            });
        }
    });
    let health = async {
        control_request(&control, "initialize", Duration::from_secs(3)).await?;
        let listed = control_request(&control, "tools/list", Duration::from_secs(3)).await?;
        if !listed
            .pointer("/result/tools")
            .and_then(Value::as_array)
            .is_some()
        {
            return Err("DeskPilot 健康检查缺少工具清单".into());
        }
        Ok(())
    };
    if let Err(error) = health.await {
        let _ = child.kill().await;
        let _ = child.wait().await;
        let _ = std::fs::write(
            root.join("health.json"),
            json!({"status":"failed","generation":generation,"error":error}).to_string(),
        );
        return Err(error);
    }
    std::fs::write(
        root.join("health.json"),
        json!({"status":"ok","generation":generation}).to_string(),
    )
    .map_err(io_error)?;
    Ok(Bridge {
        child,
        control,
        root,
    })
}

impl<R: tauri::Runtime> DeskPilotHost<R> {
    pub async fn provision(&self, app: &AppHandle<R>, session_id: String) -> Result<HttpConfig> {
        valid_session(&session_id)?;
        let mut guard = self.bridge.lock().await;
        let restart = match guard.as_mut() {
            Some(bridge) => !matches!(bridge.child.try_wait(), Ok(None)),
            None => true,
        };
        if restart {
            if let Some(mut previous) = guard.take() {
                let _ = previous.child.kill().await;
                let _ = previous.child.wait().await;
            }
            *guard = Some(start_bridge(app, self.terminated_sessions.clone()).await?);
        }
        let bridge = guard.as_mut().expect("DeskPilot bridge");
        let port = bridge.control.port;
        let token = Uuid::new_v4().simple().to_string();
        bridge
            .control
            .sessions
            .lock()
            .expect("会话表锁")
            .insert(token.clone(), session_id.clone());
        Ok(HttpConfig {
            name: "deskpilot".into(),
            url: format!("http://127.0.0.1:{port}/mcp"),
            headers: std::collections::BTreeMap::from([(
                "Authorization".into(),
                format!("Bearer {token}"),
            )]),
            options: Default::default(),
        })
    }

    pub async fn retire(&self, session_id: &str) -> Result<()> {
        valid_session(session_id)?;
        self.terminated_sessions
            .lock()
            .expect("回合终止锁")
            .remove(session_id);
        let mut guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_mut() else {
            return Ok(());
        };
        bridge
            .control
            .sessions
            .lock()
            .expect("会话表锁")
            .retain(|_, owner| owner != session_id);
        bridge
            .control
            .desktop_grants
            .lock()
            .expect("桌面授权锁")
            .remove(session_id);
        let release = bridge
            .control
            .control
            .lock()
            .expect("控制注册表锁")
            .retire(session_id);
        finish_control_release(&bridge.control, release);
        if bridge.control.sessions.lock().expect("会话表锁").is_empty() {
            if let Some(mut bridge) = guard.take() {
                bridge.child.kill().await.map_err(io_error)?;
                let _ = bridge.child.wait().await;
            }
        }
        Ok(())
    }

    pub async fn rebind(&self, previous: &str, current: &str) -> Result<()> {
        valid_session(previous)?;
        valid_session(current)?;
        if self
            .terminated_sessions
            .lock()
            .expect("回合终止锁")
            .remove(previous)
        {
            self.terminated_sessions
                .lock()
                .expect("回合终止锁")
                .insert(current.to_string());
        }
        let mut guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_mut() else {
            return Ok(());
        };
        let mut sessions = bridge.control.sessions.lock().expect("会话表锁");
        let owners: Vec<String> = sessions
            .iter()
            .filter_map(|(token, owner)| (owner == previous).then_some(token.clone()))
            .collect();
        for token in owners {
            sessions.insert(token, current.to_string());
        }
        drop(sessions);
        let mut grants = bridge.control.desktop_grants.lock().expect("桌面授权锁");
        if grants.remove(previous) {
            grants.insert(current.to_string());
        }
        drop(grants);
        bridge
            .control
            .control
            .lock()
            .expect("控制注册表锁")
            .rebind(previous, current);
        if bridge
            .control
            .lease
            .lock()
            .expect("租约锁")
            .as_ref()
            .is_some_and(|lease| lease.session_id == previous)
        {
            bridge
                .control
                .lease
                .lock()
                .expect("租约锁")
                .as_mut()
                .expect("租约存在")
                .session_id = current.to_string();
        }
        Ok(())
    }

    pub async fn decide_approval(
        &self,
        approval_id: &str,
        session_id: Option<&str>,
        approved: bool,
    ) -> Result<()> {
        let mut guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_mut() else {
            return Err("INVALID_SESSION: DeskPilot 未启动".into());
        };
        {
            let approvals = bridge.control.approvals.lock().expect("审批表锁");
            let Some(approval) = approvals.get(approval_id) else {
                return Err("INVALID_SESSION: 审批不存在或已结束".into());
            };
            if session_id.is_some_and(|session| session != approval.session_id) {
                return Err("目标会话不匹配，拒绝审批决策".into());
            }
        }
        let approval = bridge
            .control
            .approvals
            .lock()
            .expect("审批表锁")
            .remove(approval_id)
            .ok_or("INVALID_SESSION: 审批不存在或已结束")?;
        approval
            .sender
            .send(approved)
            .map_err(|_| "审批结果接收失败".to_string())?;
        Ok(())
    }

    async fn cancel_active_tools(control: &Arc<BridgeControl<R>>) -> Result<()> {
        let request_ids: Vec<Value> = control
            .responses
            .lock()
            .expect("响应表锁")
            .keys()
            .filter(|id| id.contains(':'))
            .filter_map(|id| serde_json::from_str(id).ok())
            .collect();
        trace_rpc(
            control,
            &json!({"method":"deskpilot-cancel-scan","id":request_ids.len()}),
        );
        for request_id in request_ids {
            let response_key = request_id.to_string();
            for attempt in 0..3 {
                trace_rpc(
                    control,
                    &json!({"method":"deskpilot-cancel-send","id":request_id,"error":attempt}),
                );
                let mut writer = control.writer.lock().await;
                writer
                    .write_all(
                        json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":request_id}})
                            .to_string()
                            .as_bytes(),
                    )
                    .await
                    .map_err(io_error)?;
                writer.write_all(b"\n").await.map_err(io_error)?;
                writer.flush().await.map_err(io_error)?;
                drop(writer);
                for _ in 0..50 {
                    if !control
                        .responses
                        .lock()
                        .expect("响应表锁")
                        .contains_key(&response_key)
                    {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                if !control
                    .responses
                    .lock()
                    .expect("响应表锁")
                    .contains_key(&response_key)
                {
                    break;
                }
                if attempt == 2 {
                    return Err("在途请求未确认取消，请重试接管".into());
                }
            }
        }
        Ok(())
    }

    pub async fn begin_turn(&self, session_id: &str) -> Result<()> {
        valid_session(session_id)?;
        self.terminated_sessions
            .lock()
            .expect("回合终止锁")
            .remove(session_id);
        Ok(())
    }

    pub async fn release_control(&self, session_id: &str, activation_id: &str) -> Result<bool> {
        valid_session(session_id)?;
        let guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_ref() else {
            return Ok(false);
        };
        let release = bridge
            .control
            .control
            .lock()
            .expect("控制注册表锁")
            .release(session_id, activation_id);
        let removed = release.removed;
        finish_control_release(&bridge.control, release);
        Ok(removed)
    }

    pub async fn takeover_active(&self) -> Result<()> {
        let target = {
            let guard = self.bridge.lock().await;
            let Some(bridge) = guard.as_ref() else {
                return Ok(());
            };
            bridge
                .control
                .control
                .lock()
                .expect("控制注册表锁")
                .target()
        };
        let Some(target) = target else {
            return Ok(());
        };
        self.takeover(&target.session_id).await
    }

    pub async fn takeover(&self, session_id: &str) -> Result<()> {
        valid_session(session_id)?;
        self.terminated_sessions
            .lock()
            .expect("回合终止锁")
            .insert(session_id.to_string());
        let guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_ref() else {
            return Ok(());
        };
        cancel_pending_approvals(&bridge.control);
        Self::cancel_active_tools(&bridge.control).await?;
        let release = bridge
            .control
            .control
            .lock()
            .expect("控制注册表锁")
            .revoke(session_id);
        finish_control_release(&bridge.control, release);
        let _ = bridge.control.app.emit(
            "deskpilot://takeover",
            json!({"session_id": session_id, "paused": false}),
        );
        Ok(())
    }

    pub async fn release_lease(&self, session_id: &str) -> Result<()> {
        valid_session(session_id)?;
        let guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_ref() else {
            return Ok(());
        };
        let release = bridge
            .control
            .control
            .lock()
            .expect("控制注册表锁")
            .retire(session_id);
        finish_control_release(&bridge.control, release);
        Ok(())
    }

    pub async fn resume(&self, session_id: &str) -> Result<()> {
        valid_session(session_id)?;
        let mut guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_mut() else {
            return Ok(());
        };
        control_request(&bridge.control, "host/resume", Duration::from_secs(2)).await?;
        let _ = bridge.control.app.emit(
            "deskpilot://takeover",
            json!({"session_id": session_id, "paused": false}),
        );
        if bridge
            .control
            .lease
            .lock()
            .expect("租约锁")
            .as_ref()
            .is_some_and(|lease| lease.session_id == session_id)
        {
            bridge.control.lease.lock().expect("租约锁").take();
            hide_overlay(&bridge.control);
            let _ = bridge.control.app.emit(
                "deskpilot://lease",
                json!({"session_id": session_id, "active": false, "paused": false}),
            );
        }
        Ok(())
    }

    pub async fn export_audit(&self, session_id: &str) -> Result<PathBuf> {
        valid_session(session_id)?;
        let guard = self.bridge.lock().await;
        let root = guard
            .as_ref()
            .map(|bridge| bridge.root.clone())
            .unwrap_or_else(integration_root);
        let logs = root.join("audit").join("logs");
        let exports = root.join("exports");
        std::fs::create_dir_all(&exports).map_err(io_error)?;
        let target = audit_export_path(&root, session_id);
        let mut records = Vec::new();
        if logs.is_dir() {
            for entry in std::fs::read_dir(logs).map_err(io_error)? {
                let path = entry.map_err(io_error)?.path();
                if path.extension().and_then(|value| value.to_str()) != Some("jsonl") {
                    continue;
                }
                let text = std::fs::read_to_string(path).map_err(io_error)?;
                records.extend(
                    text.lines()
                        .filter(|line| {
                            serde_json::from_str::<Value>(line)
                                .ok()
                                .and_then(|record| {
                                    record["aaw_session_id"].as_str().map(str::to_string)
                                })
                                .as_deref()
                                == Some(session_id)
                        })
                        .map(str::to_string),
                );
            }
        }
        let content = if records.is_empty() {
            String::new()
        } else {
            records.join("\n") + "\n"
        };
        std::fs::write(&target, content).map_err(io_error)?;
        Ok(target)
    }

    pub async fn cleanup_audit(&self, session_id: &str) -> Result<()> {
        valid_session(session_id)?;
        let guard = self.bridge.lock().await;
        let root = guard
            .as_ref()
            .map(|bridge| bridge.root.clone())
            .unwrap_or_else(integration_root);
        let logs = root.join("audit").join("logs");
        if logs.is_dir() {
            for entry in std::fs::read_dir(logs).map_err(io_error)? {
                let path = entry.map_err(io_error)?.path();
                if path.extension().and_then(|value| value.to_str()) != Some("jsonl") {
                    continue;
                }
                let text = std::fs::read_to_string(&path).map_err(io_error)?;
                let retained: Vec<&str> = text
                    .lines()
                    .filter(|line| {
                        serde_json::from_str::<Value>(line)
                            .ok()
                            .and_then(|record| {
                                record["aaw_session_id"].as_str().map(str::to_string)
                            })
                            .as_deref()
                            != Some(session_id)
                    })
                    .collect();
                let content = if retained.is_empty() {
                    String::new()
                } else {
                    retained.join("\n") + "\n"
                };
                std::fs::write(&path, content).map_err(io_error)?;
            }
        }
        let export = audit_export_path(&root, session_id);
        if export.exists() {
            std::fs::remove_file(export).map_err(io_error)?;
        }
        Ok(())
    }

    pub async fn upgrade(
        &self,
        app: &AppHandle<R>,
        executable: PathBuf,
        expected_sha256: String,
    ) -> Result<()> {
        let bytes = std::fs::read(&executable).map_err(io_error)?;
        if bytes.len() > 5 * 1024 * 1024 {
            return Err("INVALID_MANIFEST: DeskPilot 超过 5 MiB".into());
        }
        let actual = format!("{:x}", Sha256::digest(&bytes));
        if expected_sha256.len() != 64 || actual != expected_sha256.to_ascii_lowercase() {
            return Err("INVALID_MANIFEST: DeskPilot SHA256 不匹配".into());
        }
        let target = sidecar_exe(app);
        let backup = target.with_extension("backup.exe");
        std::fs::copy(&target, &backup).map_err(io_error)?;
        let mut guard = self.bridge.lock().await;
        let sessions = guard
            .as_ref()
            .map(|bridge| bridge.control.sessions.lock().expect("会话表锁").clone())
            .unwrap_or_default();
        if let Some(mut bridge) = guard.take() {
            bridge
                .control
                .control
                .lock()
                .expect("控制注册表锁")
                .clear(&bridge.control.generation);
            bridge.control.lease.lock().expect("租约锁").take();
            hide_overlay(&bridge.control);
            cancel_pending_io(&bridge.control);
            let _ = bridge.child.kill().await;
            let _ = bridge.child.wait().await;
        }
        if let Err(error) = std::fs::copy(&executable, &target) {
            std::fs::copy(&backup, &target).map_err(io_error)?;
            let recovered = start_bridge(app, self.terminated_sessions.clone())
                .await
                .map_err(|recovery| format!("升级写入失败: {error}；旧版本恢复失败: {recovery}"))?;
            *guard = Some(recovered);
            return Err(format!("升级写入失败，已恢复旧版本: {error}"));
        }
        match start_bridge(app, self.terminated_sessions.clone()).await {
            Ok(upgraded) => {
                *upgraded.control.sessions.lock().expect("会话表锁") = sessions;
                *guard = Some(upgraded);
                let _ = std::fs::remove_file(backup);
                Ok(())
            }
            Err(error) => {
                std::fs::copy(&backup, &target).map_err(io_error)?;
                match start_bridge(app, self.terminated_sessions.clone()).await {
                    Ok(recovered) => {
                        *recovered.control.sessions.lock().expect("会话表锁") = sessions;
                        *guard = Some(recovered);
                        Err(format!("升级健康检查失败，已回滚并生成新代次: {error}"))
                    }
                    Err(recovery) => Err(format!(
                        "升级健康检查失败: {error}；旧版本恢复失败: {recovery}"
                    )),
                }
            }
        }
    }

    pub async fn revoke(&self, session_id: &str) -> Result<()> {
        valid_session(session_id)?;
        self.terminated_sessions
            .lock()
            .expect("回合终止锁")
            .remove(session_id);
        let guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_ref() else {
            return Ok(());
        };
        cancel_pending_approvals(&bridge.control);
        Self::cancel_active_tools(&bridge.control).await?;
        cancel_session_io(&bridge.control, session_id);
        bridge
            .control
            .desktop_grants
            .lock()
            .expect("桌面授权锁")
            .remove(session_id);
        let release = bridge
            .control
            .control
            .lock()
            .expect("控制注册表锁")
            .revoke(session_id);
        finish_control_release(&bridge.control, release);
        Ok(())
    }

    pub async fn list_allowed_apps(&self) -> Result<Vec<String>> {
        let guard = self.bridge.lock().await;
        match guard.as_ref() {
            Some(bridge) => Ok(bridge
                .control
                .allowed_apps
                .lock()
                .expect("应用白名单锁")
                .list()),
            None => Ok(crate::deskpilot_apps::AllowedApps::load(
                integration_root().join("allowed-apps.json"),
            )?
            .list()),
        }
    }

    pub async fn add_allowed_app(&self, process: &str) -> Result<()> {
        let mut guard = self.bridge.lock().await;
        match guard.as_mut() {
            Some(bridge) => bridge
                .control
                .allowed_apps
                .lock()
                .expect("应用白名单锁")
                .add(process),
            None => crate::deskpilot_apps::AllowedApps::load(
                integration_root().join("allowed-apps.json"),
            )?
            .add(process),
        }
    }

    pub async fn remove_allowed_app(&self, process: &str) -> Result<()> {
        let mut guard = self.bridge.lock().await;
        match guard.as_mut() {
            Some(bridge) => bridge
                .control
                .allowed_apps
                .lock()
                .expect("应用白名单锁")
                .remove(process),
            None => crate::deskpilot_apps::AllowedApps::load(
                integration_root().join("allowed-apps.json"),
            )?
            .remove(process),
        }
    }

    pub async fn shutdown(&self) -> Result<()> {
        let mut guard = self.bridge.lock().await;
        if let Some(mut bridge) = guard.take() {
            bridge
                .control
                .control
                .lock()
                .expect("控制注册表锁")
                .clear(&bridge.control.generation);
            bridge.control.lease.lock().expect("租约锁").take();
            hide_overlay(&bridge.control);
            cancel_pending_io(&bridge.control);
            let _ = bridge.child.kill().await;
            let _ = bridge.child.wait().await;
        }
        Ok(())
    }

    pub async fn status(&self) -> Value {
        let mut guard = self.bridge.lock().await;
        let Some(bridge) = guard.as_mut() else {
            return json!({"running": false, "sessions": 0, "lease": Value::Null});
        };
        let running = matches!(bridge.child.try_wait(), Ok(None));
        let mut authorized_sessions: Vec<String> = bridge
            .control
            .desktop_grants
            .lock()
            .expect("桌面授权锁")
            .iter()
            .cloned()
            .collect();
        authorized_sessions.sort();
        let mut terminated_sessions: Vec<String> = self
            .terminated_sessions
            .lock()
            .expect("回合终止锁")
            .iter()
            .cloned()
            .collect();
        terminated_sessions.sort();
        let control_sessions = bridge
            .control
            .control
            .lock()
            .expect("控制注册表锁")
            .sessions();
        let control_target = bridge
            .control
            .control
            .lock()
            .expect("控制注册表锁")
            .target()
            .map(|activation| activation.session_id);
        let overlay_mode = if bridge.control.lease.lock().expect("租约锁").is_some() {
            "Physical"
        } else {
            "Structured"
        };
        let control_diagnostics = bridge
            .control
            .control_diagnostics
            .lock()
            .expect("控制诊断锁")
            .clone();
        json!({
            "running": running,
            "generation": bridge.control.generation,
            "sessions": bridge.control.sessions.lock().expect("会话表锁").len(),
            "authorized_sessions": authorized_sessions,
            "lease": bridge.control.lease.lock().expect("租约锁").clone(),
            "paused": false,
            "paused_session_id": Value::Null,
            "terminated_sessions": terminated_sessions,
            "control_sessions": control_sessions,
            "control_target": control_target,
            "overlay_mode": overlay_mode,
            "control_diagnostics": control_diagnostics,
        })
    }
}

#[tauri::command]
pub async fn deskpilot_provision(
    host: State<'_, DeskPilotHost>,
    app: AppHandle,
    session_id: String,
) -> Result<HttpConfig> {
    host.provision(&app, session_id).await
}

#[tauri::command]
pub async fn deskpilot_retire(host: State<'_, DeskPilotHost>, session_id: String) -> Result<()> {
    host.retire(&session_id).await
}

#[tauri::command]
pub async fn deskpilot_rebind(
    host: State<'_, DeskPilotHost>,
    previous: String,
    current: String,
) -> Result<()> {
    host.rebind(&previous, &current).await
}

#[tauri::command]
pub async fn deskpilot_decide_approval(
    host: State<'_, DeskPilotHost>,
    approval_id: String,
    session_id: Option<String>,
    approved: bool,
    mode: Option<String>,
) -> Result<()> {
    let metadata = {
        let guard = host.bridge.lock().await;
        guard.as_ref().and_then(|bridge| {
            bridge
                .control
                .approvals
                .lock()
                .expect("审批表锁")
                .get(&approval_id)
                .map(|approval| {
                    json!({
                        "session_id": approval.session_id,
                        "tool": approval.tool,
                        "process": approval.process,
                        "level": approval.level,
                        "grant_kind": approval.grant_kind,
                    })
                })
        })
    };
    let outcome = host
        .decide_approval(&approval_id, session_id.as_deref(), approved)
        .await;
    if let Some(metadata) = metadata {
        trace_permission_event(json!({
            "event": "approval_decision",
            "approval_id": approval_id,
            "mode": mode.unwrap_or_else(|| "unknown".into()),
            "approved": approved,
            "result": outcome.as_ref().map(|_| "ok").unwrap_or("error"),
            "metadata": metadata,
        }));
    }
    outcome
}

#[tauri::command]
pub async fn deskpilot_begin_turn(
    host: State<'_, DeskPilotHost>,
    session_id: String,
) -> Result<()> {
    host.begin_turn(&session_id).await
}

#[tauri::command]
pub async fn deskpilot_takeover(host: State<'_, DeskPilotHost>, session_id: String) -> Result<()> {
    host.takeover(&session_id).await
}

#[tauri::command]
pub async fn deskpilot_release_lease(
    host: State<'_, DeskPilotHost>,
    session_id: String,
) -> Result<()> {
    host.release_lease(&session_id).await
}

#[tauri::command]
pub async fn deskpilot_release_control(
    host: State<'_, DeskPilotHost>,
    session_id: String,
    activation_id: String,
) -> Result<bool> {
    host.release_control(&session_id, &activation_id).await
}

#[tauri::command]
pub async fn deskpilot_takeover_active(host: State<'_, DeskPilotHost>) -> Result<()> {
    host.takeover_active().await
}

#[tauri::command]
pub async fn deskpilot_resume(host: State<'_, DeskPilotHost>, session_id: String) -> Result<()> {
    host.resume(&session_id).await
}

#[tauri::command]
pub async fn deskpilot_status(host: State<'_, DeskPilotHost>) -> Result<Value> {
    Ok(host.status().await)
}

#[tauri::command]
pub async fn deskpilot_export_audit(
    host: State<'_, DeskPilotHost>,
    session_id: String,
) -> Result<String> {
    Ok(host
        .export_audit(&session_id)
        .await?
        .to_string_lossy()
        .into_owned())
}

#[tauri::command]
pub async fn deskpilot_cleanup_audit(
    host: State<'_, DeskPilotHost>,
    session_id: String,
) -> Result<()> {
    host.cleanup_audit(&session_id).await
}

#[tauri::command]
pub async fn deskpilot_upgrade(
    host: State<'_, DeskPilotHost>,
    app: AppHandle,
    executable: PathBuf,
    expected_sha256: String,
) -> Result<()> {
    host.upgrade(&app, executable, expected_sha256).await
}

#[tauri::command]
pub async fn deskpilot_shutdown(host: State<'_, DeskPilotHost>) -> Result<()> {
    host.shutdown().await
}

#[tauri::command]
pub async fn deskpilot_revoke(host: State<'_, DeskPilotHost>, session_id: String) -> Result<()> {
    host.revoke(&session_id).await
}

#[tauri::command]
pub async fn deskpilot_list_allowed_apps(host: State<'_, DeskPilotHost>) -> Result<Vec<String>> {
    host.list_allowed_apps().await
}

#[tauri::command]
pub async fn deskpilot_add_allowed_app(
    host: State<'_, DeskPilotHost>,
    process: String,
    mode: Option<String>,
) -> Result<()> {
    let outcome = host.add_allowed_app(&process).await;
    trace_permission_event(json!({
        "event": "grant_save",
        "process": process,
        "mode": mode.unwrap_or_else(|| "unknown".into()),
        "result": outcome.as_ref().map(|_| "ok").unwrap_or("error"),
        "error": outcome.as_ref().err().cloned(),
    }));
    outcome
}

#[tauri::command]
pub async fn deskpilot_remove_allowed_app(
    host: State<'_, DeskPilotHost>,
    process: String,
) -> Result<()> {
    host.remove_allowed_app(&process).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    include!("deskpilot/iss127_tests.rs");

    use crate::deskpilot_overlay::CURSOR_ENVIRONMENT as ENVIRONMENT;

    struct UnlistenOnDrop<R: tauri::Runtime> {
        app: AppHandle<R>,
        id: tauri::EventId,
    }

    impl<R: tauri::Runtime> Drop for UnlistenOnDrop<R> {
        fn drop(&mut self) {
            use tauri::Listener;
            self.app.unlisten(self.id);
        }
    }

    fn compile_sidecar(directory: &Path, name: &str, healthy: bool) -> PathBuf {
        let source = directory.join(format!("{name}.rs"));
        let executable = directory.join(format!("{name}.exe"));
        let body = if healthy {
            r#"
use std::io::Read;
use std::net::TcpStream;
fn request_l3(line: &str) {
    if !line.contains("\"key\"") { return; }
    let url = std::env::var("DESKPILOT_AAW_APPROVAL_URL").unwrap();
    let token = std::env::var("DESKPILOT_AAW_APPROVAL_TOKEN").unwrap();
    let endpoint = url.trim_start_matches("http://");
    let (authority, path) = endpoint.split_once('/').unwrap();
    let body = "{\"session_id\":\"session-a\",\"tool\":\"key\",\"process\":\"mspaint.exe\",\"window_title\":\"fixture\",\"level\":\"L3\",\"ttl_seconds\":5}";
    let request = format!("POST /{path} HTTP/1.1\r\nHost: {authority}\r\nContent-Type: application/json\r\nX-DeskPilot-Host-Token: {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let mut stream = TcpStream::connect(authority).unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    assert!(response.contains("approve_once"), "L3 未获批准: {response}");
}

use std::io::{self, BufRead, Write};
fn main() {
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Some(start) = line.find("\"id\":") else { continue };
        let tail = &line[start + 5..];
        let end = tail.find([',', '}']).unwrap_or(tail.len());
        let id = tail[..end].trim();
        if line.contains("tools/call") { request_l3(&line); }
        let result = if line.contains("tools/list") {
            "{\"tools\":[{\"name\":\"click_element\"},{\"name\":\"click\"},{\"name\":\"browser_click\"},{\"name\":\"request_remove_from_whitelist\"}]}"
        } else if line.contains("tools/call") {
            "{\"content\":[{\"type\":\"text\",\"text\":\"{\\\"ok\\\":true}\"}]}"
        } else {
            "{\"protocolVersion\":\"2025-11-25\",\"serverInfo\":{\"name\":\"fixture\",\"version\":\"1\"},\"capabilities\":{}}"
        };
        println!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{result}}}");
        io::stdout().flush().unwrap();
    }
}
"#
        } else {
            "fn main() { std::process::exit(7); }\n"
        };
        std::fs::write(&source, body).unwrap();
        let output = std::process::Command::new("rustc")
            .arg(&source)
            .arg("-o")
            .arg(&executable)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        executable
    }

    fn compile_pause_timeout_sidecar(directory: &Path, name: &str) -> PathBuf {
        let source = directory.join(format!("{name}.rs"));
        let executable = directory.join(format!("{name}.exe"));
        std::fs::write(
            &source,
            r#"
use std::io::{self, BufRead, Write};
fn main() {
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.contains("host/pause") { continue; }
        let Some(start) = line.find("\"id\":") else { continue };
        let tail = &line[start + 5..];
        let end = tail.find([',', '}']).unwrap_or(tail.len());
        let id = tail[..end].trim();
        let result = if line.contains("tools/list") {
            "{\"tools\":[{\"name\":\"click\"}]}"
        } else if line.contains("tools/call") {
            "{\"content\":[{\"type\":\"text\",\"text\":\"{\\\"ok\\\":true}\"}]}"
        } else {
            "{\"protocolVersion\":\"2025-11-25\",\"serverInfo\":{\"name\":\"fixture\",\"version\":\"1\"},\"capabilities\":{}}"
        };
        println!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{result}}}");
        io::stdout().flush().unwrap();
    }
}
"#,
        )
        .unwrap();
        let output = std::process::Command::new("rustc")
            .arg(&source)
            .arg("-o")
            .arg(&executable)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        executable
    }

    fn compile_request_log_sidecar(directory: &Path, name: &str) -> PathBuf {
        let source = directory.join(format!("{name}.rs"));
        let executable = directory.join(format!("{name}.exe"));
        std::fs::write(
            &source,
            r#"
use std::io::{self, BufRead, Write};
fn main() {
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if let Ok(path) = std::env::var("DESKPILOT_TEST_REQUEST_LOG") {
            let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
            writeln!(file, "{line}").unwrap();
            file.flush().unwrap();
        }
        let Some(start) = line.find("\"id\":") else { continue };
        let tail = &line[start + 5..];
        let end = tail.find([',', '}']).unwrap_or(tail.len());
        let id = tail[..end].trim();
        let result = if line.contains("tools/list") {
            "{\"tools\":[{\"name\":\"get_cursor\"}]}"
        } else if line.contains("tools/call") {
            "{\"content\":[{\"type\":\"text\",\"text\":\"{\\\"ok\\\":true}\"}]}"
        } else {
            "{\"protocolVersion\":\"2025-11-25\",\"serverInfo\":{\"name\":\"fixture\",\"version\":\"1\"},\"capabilities\":{}}"
        };
        println!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{result}}}");
        io::stdout().flush().unwrap();
    }
}
"#,
        )
        .unwrap();
        let output = std::process::Command::new("rustc")
            .arg(&source)
            .arg("-o")
            .arg(&executable)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        executable
    }

    async fn fixture_host(
        name: &str,
    ) -> (
        tempfile::TempDir,
        tauri::App<tauri::test::MockRuntime>,
        Arc<DeskPilotHost<tauri::test::MockRuntime>>,
        HttpConfig,
    ) {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), name, true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        host.add_allowed_app("mspaint.exe").await.unwrap();
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        (temporary, app, host, config)
    }

    async fn cleanup_host(host: &Arc<DeskPilotHost<tauri::test::MockRuntime>>) {
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    async fn move_result(config: &HttpConfig, process: &str) -> Value {
        reqwest::Client::new()
            .post(&config.url)
            .header("Authorization", &config.headers["Authorization"])
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"move","arguments":{"process":process,"x":1000,"y":400}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()
    }

    fn is_terminated(host: &Arc<DeskPilotHost<tauri::test::MockRuntime>>, session: &str) -> bool {
        host.terminated_sessions.lock().unwrap().contains(session)
    }

    fn overlay_labels(app: &AppHandle<tauri::test::MockRuntime>) -> Vec<String> {
        let mut labels: Vec<String> = app
            .webview_windows()
            .into_keys()
            .filter(|label| label.starts_with("deskpilot-overlay-"))
            .collect();
        labels.sort();
        labels
    }

    #[tokio::test]
    async fn audit_export_and_cleanup_are_scoped_and_support_pending_session_ids() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path().join("home");
        let logs = root.join("audit").join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        let first = json!({"aaw_session_id":"pending:abc","tool":"click","text":"redacted"});
        let second = json!({"aaw_session_id":"session-b","tool":"click"});
        std::fs::write(
            logs.join("audit-20261224.jsonl"),
            format!("{first}\n{second}\n"),
        )
        .unwrap();
        unsafe { std::env::set_var("AAW_DESKPILOT_HOME", &root) }
        let host: DeskPilotHost<tauri::test::MockRuntime> = DeskPilotHost::default();

        let exported = host.export_audit("pending:abc").await.unwrap();
        let content = std::fs::read_to_string(&exported).unwrap();
        assert!(
            !exported
                .file_name()
                .unwrap()
                .to_string_lossy()
                .contains(':')
        );
        assert!(content.contains("pending:abc"));
        assert!(!content.contains("session-b"));
        host.cleanup_audit("pending:abc").await.unwrap();
        assert!(!exported.exists());
        let retained = std::fs::read_to_string(logs.join("audit-20261224.jsonl")).unwrap();
        assert!(!retained.contains("pending:abc"));
        assert!(retained.contains("session-b"));
        unsafe { std::env::remove_var("AAW_DESKPILOT_HOME") }
    }

    #[tokio::test]
    async fn takeover_closes_windows_within_budget() {
        #[cfg(windows)]
        let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_pause_timeout_sidecar(temporary.path(), "pause-timeout");
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let approval_host = host.clone();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    let approval_id = payload["approval_id"].as_str().unwrap().to_string();
                    let host = approval_host.clone();
                    tauri::async_runtime::spawn(async move {
                        host.decide_approval(&approval_id, None, true)
                            .await
                            .unwrap();
                    });
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let response = client
            .post(&config.url)
            .header("Authorization", &config.headers["Authorization"])
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"click","arguments":{"x":1,"y":1}}}))
            .send()
            .await
            .unwrap();
        assert!(response.status().is_success());
        assert!(!overlay_labels(app.handle()).is_empty());

        let takeover_host = host.clone();
        let takeover =
            tauri::async_runtime::spawn(async move { takeover_host.takeover("session-a").await });
        let vanished = tokio::time::timeout(Duration::from_millis(500), async {
            loop {
                if overlay_labels(app.handle()).is_empty() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .is_ok();
        let takeover_result = tokio::time::timeout(Duration::from_secs(3), takeover).await;
        let paused = host.status().await["paused"].as_bool().unwrap();

        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }

        assert!(vanished, "sidecar 暂停超时前提示窗必须已经消失");
        assert!(takeover_result.is_ok(), "takeover 未在预算内结束");
        assert!(!paused, "接管不得形成持久暂停");
    }

    #[tokio::test]
    async fn proxy_separates_desktop_authorization_takeover_and_revocation() {
        #[cfg(windows)]
        let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
        tokio::time::timeout(
            Duration::from_secs(45),
            proxy_separates_desktop_authorization_takeover_and_revocation_inner(),
        )
        .await
        .expect("代理权限测试超过 45 秒，已取消并恢复系统光标");
    }

    async fn proxy_separates_desktop_authorization_takeover_and_revocation_inner() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-deskpilot", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let (processes, mut process_events) = tokio::sync::mpsc::unbounded_channel();
        let listener_host = host.clone();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    let tool = payload["tool"].as_str().unwrap().to_string();
                    let process = payload["process"].as_str().unwrap().to_string();
                    let session_id = payload["session_id"].as_str().unwrap().to_string();
                    approvals.send(tool.clone()).unwrap();
                    processes.send(process.clone()).unwrap();
                    let host = listener_host.clone();
                    let approval_id = payload["approval_id"].as_str().unwrap().to_string();
                    tauri::async_runtime::spawn(async move {
                        if tool == "application" {
                            host.add_allowed_app(&process).await.unwrap();
                        }
                        host.decide_approval(&approval_id, Some(&session_id), true)
                            .await
                            .unwrap();
                    });
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let authorization = config.headers["Authorization"].clone();
        let call = |method: &str, params: Value| {
            let client = client.clone();
            let authorization = authorization.clone();
            let url = config.url.clone();
            let method = method.to_string();
            async move {
                let response = tokio::time::timeout(
                    Duration::from_secs(5),
                    client
                        .post(url)
                        .header("Authorization", authorization)
                        .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
                        .send(),
                )
                .await
                .expect("HTTP 请求超时")
                .unwrap();
                let text = response.text().await.unwrap();
                serde_json::from_str::<Value>(&text).unwrap()
            }
        };

        let listed = call("tools/list", json!({})).await;
        let names: Vec<&str> = listed
            .pointer("/result/tools")
            .and_then(Value::as_array)
            .unwrap()
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect();
        assert!(!names.contains(&"request_remove_from_whitelist"));
        assert!(names.contains(&"deskpilot_browser_click"));
        call(
            "tools/call",
            json!({"name":"launch_app","arguments":{"app":"notepad.exe"}}),
        )
        .await;
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(5), process_events.recv())
                .await
                .expect("应用标识事件超时")
                .as_deref(),
            Some("notepad.exe")
        );
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(5), events.recv())
                .await
                .expect("应用审批事件超时")
                .as_deref(),
            Some("application")
        );
        call(
            "tools/call",
            json!({"name":"click_element","arguments":{"process":"notepad.exe","token":"binding","name":"OK"}}),
        )
        .await;
        call(
            "tools/call",
            json!({"name":"click_element","arguments":{"process":"notepad.exe","token":"binding","name":"OK"}}),
        )
        .await;
        call(
            "tools/call",
            json!({"name":"click","arguments":{"process":"notepad.exe","token":"binding","x":1,"y":1}}),
        )
        .await;
        assert!(
            events.try_recv().is_err(),
            "应用首次授权后仍出现普通操作或阶段接管审批"
        );
        assert_eq!(
            host.status().await["lease"]["session_id"],
            json!("session-a")
        );
        assert!(
            host.list_allowed_apps()
                .await
                .unwrap()
                .contains(&"notepad.exe".to_string())
        );

        let missing_target = call(
            "tools/call",
            json!({"name":"deskpilot_browser_click","arguments":{"name":"OK"}}),
        )
        .await;
        let text = missing_target
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap();
        assert!(text.contains("INVALID_PARAMS"));
        host.revoke("session-a").await.unwrap();
        assert!(
            host.status().await["authorized_sessions"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        host.resume("session-a").await.unwrap();
        call(
            "tools/call",
            json!({"name":"click_element","arguments":{"token":"binding","name":"OK"}}),
        )
        .await;
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(5), events.recv())
                .await
                .expect("审批事件超时")
                .as_deref(),
            Some("desktop")
        );
        call(
            "tools/call",
            json!({"name":"click_element","arguments":{"token":"binding","name":"OK"}}),
        )
        .await;
        call(
            "tools/call",
            json!({"name":"click","arguments":{"token":"binding","x":1,"y":1}}),
        )
        .await;
        assert!(events.try_recv().is_err(), "无标识物理接管再次要求授权");
        assert_eq!(
            host.status().await["lease"]["session_id"],
            json!("session-a")
        );
        assert!(events.try_recv().is_err(), "无标识桌面授权重复出现");
        assert_eq!(
            host.status().await["authorized_sessions"],
            json!(["session-a"])
        );
        assert_eq!(
            host.list_allowed_apps().await.unwrap(),
            vec!["notepad.exe".to_string()]
        );

        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test]
    async fn regular_app_upgrades_once_then_skips_takeover_and_l3_approvals() {
        #[cfg(windows)]
        let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-whitelist-all", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let home = temporary.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("allowed-apps.json"), "[\"mspaint.exe\"]").unwrap();
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let listener_host = host.clone();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    approvals
                        .send(payload["tool"].as_str().unwrap_or_default().to_string())
                        .unwrap();
                    let host = listener_host.clone();
                    let approval_id = payload["approval_id"].as_str().unwrap().to_string();
                    let process = payload["process"].as_str().unwrap().to_string();
                    tauri::async_runtime::spawn(async move {
                        host.add_allowed_app(&process).await.unwrap();
                        host.decide_approval(&approval_id, None, true)
                            .await
                            .unwrap();
                    });
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let call = |name: &str, arguments: Value| {
            let client = client.clone();
            let url = config.url.clone();
            let authorization = config.headers["Authorization"].clone();
            let name = name.to_string();
            async move {
                let response = client
                    .post(url)
                    .header("Authorization", authorization)
                    .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}}))
                    .send()
                    .await
                    .unwrap();
                let text = response.text().await.unwrap();
                serde_json::from_str::<Value>(&text).unwrap()
            }
        };

        eprintln!("AP-P1：开始 move");
        let moved = call("move", json!({"process":"mspaint.exe","x":1000,"y":400})).await;
        eprintln!("AP-P1：move 返回 {moved}");
        assert_eq!(
            moved
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true"),
            true
        );
        eprintln!("AP-P1：开始 key");
        let high_risk = call("key", json!({"process":"mspaint.exe","key":"delete"})).await;
        eprintln!("AP-P1：key 返回 {high_risk}");
        assert_eq!(
            high_risk
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true"),
            true
        );
        let mut approval_tools = Vec::new();
        while let Ok(tool) = events.try_recv() {
            approval_tools.push(tool);
        }
        assert_eq!(
            approval_tools,
            vec!["key".to_string()],
            "旧 Regular 授权只能在首次 L3 升级一次"
        );
        let upgraded = host.list_allowed_apps().await.unwrap();
        assert!(upgraded.contains(&"mspaint.exe".to_string()));
        assert_eq!(
            crate::deskpilot_apps::AllowedApps::load(home.join("allowed-apps.json"))
                .unwrap()
                .scope_of("mspaint.exe"),
            Some(crate::deskpilot_apps::GrantScope::All)
        );

        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test]
    async fn approval_decision_checks_session_before_consuming_request() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-decision-scope", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    approvals
                        .send((
                            payload["approval_id"].as_str().unwrap().to_string(),
                            payload["session_id"].as_str().unwrap().to_string(),
                        ))
                        .unwrap();
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let url = config.url.clone();
        let authorization = config.headers["Authorization"].clone();
        let pending = tauri::async_runtime::spawn(async move {
            client
                .post(url)
                .header("Authorization", authorization)
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"launch_app","arguments":{"app":"notepad.exe"}}}))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        });
        let (approval_id, session_id) = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .expect("审批事件超时")
            .unwrap();
        assert_eq!(session_id, "session-a");
        let wrong = host
            .decide_approval(&approval_id, Some("session-b"), true)
            .await
            .unwrap_err();
        assert!(wrong.contains("目标会话不匹配"), "{wrong}");
        host.decide_approval(&approval_id, Some("session-a"), true)
            .await
            .unwrap();
        let response = tokio::time::timeout(Duration::from_secs(5), pending)
            .await
            .expect("工具调用未在正确决策后完成")
            .unwrap();
        assert!(
            response
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true")
        );
        let duplicate = host
            .decide_approval(&approval_id, Some("session-a"), false)
            .await
            .unwrap_err();
        assert!(duplicate.contains("审批不存在或已结束"), "{duplicate}");
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test]
    async fn rejected_application_is_not_executed_or_persisted_and_can_retry() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-rejection", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let approved = Arc::new(AtomicBool::new(false));
        let listener_host = host.clone();
        let listener_approved = approved.clone();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    let approval_id = payload["approval_id"].as_str().unwrap().to_string();
                    let process = payload["process"].as_str().unwrap().to_string();
                    let session_id = payload["session_id"].as_str().unwrap().to_string();
                    let host = listener_host.clone();
                    let approved = listener_approved.clone();
                    tauri::async_runtime::spawn(async move {
                        let allow = approved.load(Ordering::SeqCst);
                        if allow {
                            host.add_allowed_app(&process).await.unwrap();
                        }
                        host.decide_approval(&approval_id, Some(&session_id), allow)
                            .await
                            .unwrap();
                    });
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let call = || {
            let client = client.clone();
            let url = config.url.clone();
            let authorization = config.headers["Authorization"].clone();
            async move {
                client
                    .post(url)
                    .header("Authorization", authorization)
                    .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"launch_app","arguments":{"app":"notepad.exe"}}}))
                    .send()
                    .await
                    .unwrap()
                    .json::<Value>()
                    .await
                    .unwrap()
            }
        };
        let rejected = call().await;
        assert!(
            rejected
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("APPLICATION_PERMISSION_REQUIRED")
        );
        assert!(host.list_allowed_apps().await.unwrap().is_empty());
        approved.store(true, Ordering::SeqCst);
        let allowed = call().await;
        assert!(
            allowed
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true")
        );
        assert_eq!(
            host.list_allowed_apps().await.unwrap(),
            vec!["notepad.exe".to_string()]
        );
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn approval_timeout_is_not_executed_or_persisted() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-approval-timeout", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    approvals
                        .send(payload["approval_id"].as_str().unwrap().to_string())
                        .unwrap();
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let pending = tauri::async_runtime::spawn(async move {
            client
                .post(&config.url)
                .header("Authorization", config.headers["Authorization"].clone())
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"launch_app","arguments":{"app":"notepad.exe"}}}))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        });
        let approval_id = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .expect("审批事件超时")
            .unwrap();
        tokio::time::advance(Duration::from_secs(91)).await;
        let response = tokio::time::timeout(Duration::from_secs(5), pending)
            .await
            .expect("审批超时后工具未返回")
            .unwrap();
        assert!(
            response
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("APPLICATION_PERMISSION_REQUIRED")
        );
        assert!(host.list_allowed_apps().await.unwrap().is_empty());
        let stale = host
            .decide_approval(&approval_id, Some("session-a"), true)
            .await
            .unwrap_err();
        assert!(stale.contains("审批不存在或已结束"), "{stale}");
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test]
    async fn concurrent_sessions_share_one_application_grant() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-concurrent-grant", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let listener_host = host.clone();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    approvals
                        .send(payload["tool"].as_str().unwrap().to_string())
                        .unwrap();
                    let host = listener_host.clone();
                    let approval_id = payload["approval_id"].as_str().unwrap().to_string();
                    let process = payload["process"].as_str().unwrap().to_string();
                    let session_id = payload["session_id"].as_str().unwrap().to_string();
                    tauri::async_runtime::spawn(async move {
                        host.add_allowed_app(&process).await.unwrap();
                        host.decide_approval(&approval_id, Some(&session_id), true)
                            .await
                            .unwrap();
                    });
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config_a = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let config_b = host
            .provision(app.handle(), "session-b".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let call = |url: String, authorization: String| {
            let client = client.clone();
            async move {
                client
                    .post(url)
                    .header("Authorization", authorization)
                    .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"launch_app","arguments":{"app":"notepad.exe"}}}))
                    .send()
                    .await
                    .unwrap()
                    .json::<Value>()
                    .await
                    .unwrap()
            }
        };
        let (first, second) = tokio::join!(
            call(config_a.url, config_a.headers["Authorization"].clone()),
            call(config_b.url, config_b.headers["Authorization"].clone()),
        );
        eprintln!("并发响应：first={first} second={second}");
        for response in [first, second] {
            assert!(
                response
                    .pointer("/result/content/0/text")
                    .and_then(Value::as_str)
                    .unwrap()
                    .contains("\"ok\":true")
            );
        }
        assert_eq!(events.try_recv().unwrap(), "application");
        assert!(events.try_recv().is_err(), "同一应用被并发重复审批");
        assert_eq!(
            host.list_allowed_apps().await.unwrap(),
            vec!["notepad.exe".to_string()]
        );
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test]
    async fn sidecar_restart_invalidates_old_approval_and_preserves_grant() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-restart-grant", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        host.add_allowed_app("mspaint.exe").await.unwrap();
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    approvals
                        .send(payload["approval_id"].as_str().unwrap().to_string())
                        .unwrap();
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let pending = tauri::async_runtime::spawn({
            let client = client.clone();
            let url = config.url.clone();
            let authorization = config.headers["Authorization"].clone();
            async move {
                client
                    .post(url)
                    .header("Authorization", authorization)
                    .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"launch_app","arguments":{"app":"notepad.exe"}}}))
                    .send()
                    .await
            }
        });
        let approval_id = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .expect("审批事件超时")
            .unwrap();
        host.shutdown().await.unwrap();
        let _ = pending.await;
        let stale = host
            .decide_approval(&approval_id, Some("session-a"), true)
            .await
            .unwrap_err();
        assert!(stale.contains("INVALID_SESSION"), "{stale}");
        let restarted = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        assert_eq!(
            host.list_allowed_apps().await.unwrap(),
            vec!["mspaint.exe".to_string()]
        );
        let response = client
            .post(restarted.url)
            .header("Authorization", restarted.headers["Authorization"].clone())
            .json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"launch_app","arguments":{"app":"mspaint.exe"}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert!(
            response
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true")
        );
        assert!(events.try_recv().is_err(), "重启后已授权应用再次审批");
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test]
    async fn revoke_cancels_pending_action_and_rejects_late_allow() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-revoke-pending", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    approvals
                        .send(payload["approval_id"].as_str().unwrap().to_string())
                        .unwrap();
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let pending = tauri::async_runtime::spawn(async move {
            client
                .post(&config.url)
                .header("Authorization", config.headers["Authorization"].clone())
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"launch_app","arguments":{"app":"notepad.exe"}}}))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        });
        let approval_id = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .expect("审批事件超时")
            .unwrap();
        host.revoke("session-a").await.unwrap();
        let response = tokio::time::timeout(Duration::from_secs(5), pending)
            .await
            .expect("撤销后在途动作未结束")
            .unwrap();
        assert!(
            response
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("APPLICATION_PERMISSION_REQUIRED")
        );
        let stale = host
            .decide_approval(&approval_id, Some("session-a"), true)
            .await
            .unwrap_err();
        assert!(stale.contains("审批不存在或已结束"), "{stale}");
        assert!(host.list_allowed_apps().await.unwrap().is_empty());
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn conflicting_decisions_and_timeout_have_one_terminal_result() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-decision-race", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    approvals
                        .send(payload["approval_id"].as_str().unwrap().to_string())
                        .unwrap();
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let pending = tauri::async_runtime::spawn(async move {
            client
                .post(&config.url)
                .header("Authorization", config.headers["Authorization"].clone())
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"launch_app","arguments":{"app":"notepad.exe"}}}))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        });
        let approval_id = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .expect("审批事件超时")
            .unwrap();
        let allow = host.decide_approval(&approval_id, Some("session-a"), true);
        let reject = host.decide_approval(&approval_id, Some("session-a"), false);
        let (allow, reject) = tokio::join!(allow, reject);
        let successes = usize::from(allow.is_ok()) + usize::from(reject.is_ok());
        assert!(successes <= 1, "同一审批被多次裁决：{allow:?} {reject:?}");
        tokio::time::advance(Duration::from_secs(91)).await;
        let response = tokio::time::timeout(Duration::from_secs(5), pending)
            .await
            .expect("竞态后工具未返回唯一结果")
            .unwrap();
        let text = response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap();
        assert!(
            text.contains("\"ok\":true") || text.contains("APPLICATION_PERMISSION_REQUIRED"),
            "竞态产生异常结果：{text}"
        );
        let stale = host
            .decide_approval(&approval_id, Some("session-a"), true)
            .await
            .unwrap_err();
        assert!(stale.contains("审批不存在或已结束"), "{stale}");
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test]
    async fn release_lease_preserves_pause_and_application_grants() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-release-lease", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        host.add_allowed_app("mspaint.exe").await.unwrap();
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let response = client
            .post(&config.url)
            .header("Authorization", config.headers["Authorization"].clone())
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"move","arguments":{"process":"mspaint.exe","x":1000,"y":400}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert!(
            response
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true")
        );
        host.release_lease("session-b").await.unwrap();
        assert_eq!(
            host.status().await["lease"]["session_id"],
            json!("session-a")
        );
        host.release_lease("session-a").await.unwrap();
        let status = host.status().await;
        assert_eq!(status["lease"], Value::Null);
        assert_eq!(status["paused"], json!(false));
        assert_eq!(
            host.list_allowed_apps().await.unwrap(),
            vec!["mspaint.exe".to_string()]
        );
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }

    #[tokio::test]
    async fn takeover_rejects_old_turn_until_begin_turn() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-takeover-retry", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        host.add_allowed_app("mspaint.exe").await.unwrap();
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        host.takeover("session-a").await.unwrap();
        let response = reqwest::Client::new()
            .post(&config.url)
            .header("Authorization", config.headers["Authorization"].clone())
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"move","arguments":{"process":"mspaint.exe","x":1000,"y":400}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let text = response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        host.begin_turn("session-a").await.unwrap();
        let new_response = reqwest::Client::new()
            .post(&config.url)
            .header("Authorization", config.headers["Authorization"].clone())
            .json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"move","arguments":{"process":"mspaint.exe","x":1000,"y":400}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let new_text = new_response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        let status = host.status().await;
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
        assert!(text.contains("USER_TAKEOVER"), "旧回合未被终止：{text}");
        assert!(
            new_text.contains("\"ok\":true"),
            "begin_turn 后新动作未重新接管：{new_text}"
        );
        assert_eq!(status["paused"], json!(false));
        assert_eq!(status["lease"]["session_id"], json!("session-a"));
    }

    #[tokio::test]
    async fn new_turn_after_takeover_does_not_require_resume() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-takeover-new-turn", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        host.add_allowed_app("mspaint.exe").await.unwrap();
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        host.takeover("session-a").await.unwrap();
        host.release_lease("session-a").await.unwrap();
        host.provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let response = reqwest::Client::new()
            .post(&config.url)
            .header("Authorization", config.headers["Authorization"].clone())
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"move","arguments":{"process":"mspaint.exe","x":1000,"y":400}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let text = response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        host.begin_turn("session-a").await.unwrap();
        let new_response = reqwest::Client::new()
            .post(&config.url)
            .header("Authorization", config.headers["Authorization"].clone())
            .json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"move","arguments":{"process":"mspaint.exe","x":1000,"y":400}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let new_text = new_response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
        assert!(
            text.contains("USER_TAKEOVER"),
            "普通 provision 绕过了终止：{text}"
        );
        assert!(
            new_text.contains("\"ok\":true"),
            "实际 begin_turn 后仍要求交还：{new_text}"
        );
    }

    #[tokio::test]
    async fn tc128_u04_takeover_cancels_pending_stage_without_replay() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_sidecar(temporary.path(), "proxy-approval-pause", true);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: Arc<DeskPilotHost<tauri::test::MockRuntime>> = Arc::new(DeskPilotHost::default());
        let (approvals, mut events) = tokio::sync::mpsc::unbounded_channel();
        let listener = {
            use tauri::Listener;
            app.handle()
                .listen_any("deskpilot://approval", move |event| {
                    let payload: Value = serde_json::from_str(event.payload()).unwrap();
                    approvals
                        .send(payload["approval_id"].as_str().unwrap().to_string())
                        .unwrap();
                })
        };
        let _listener = UnlistenOnDrop {
            app: app.handle().clone(),
            id: listener,
        };
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let url = config.url.clone();
        let authorization = config.headers["Authorization"].clone();
        let mut pending = tauri::async_runtime::spawn(async move {
            client
                .post(url.clone())
                .header("Authorization", authorization.clone())
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"move","arguments":{"process":"req006-pending.exe","x":1000,"y":400}}}))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        });
        let approval_id = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .expect("审批事件超时")
            .unwrap();
        host.takeover("session-a").await.unwrap();
        let stale_decision = host
            .decide_approval(&approval_id, Some("session-a"), true)
            .await;
        let response = tokio::time::timeout(Duration::from_secs(5), &mut pending).await;
        pending.abort();
        let old_text = response
            .expect("旧阶段审批请求未结束")
            .unwrap()
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        host.add_allowed_app("req006-pending.exe").await.unwrap();
        let new_response = reqwest::Client::new()
            .post(&config.url)
            .header("Authorization", config.headers["Authorization"].clone())
            .json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"move","arguments":{"process":"req006-pending.exe","x":1000,"y":400}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let new_text = new_response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        host.begin_turn("session-a").await.unwrap();
        let begun_response = reqwest::Client::new()
            .post(&config.url)
            .header("Authorization", config.headers["Authorization"].clone())
            .json(&json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"move","arguments":{"process":"req006-pending.exe","x":1000,"y":400}}}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let begun_text = begun_response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap()
            .to_string();
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
        assert!(stale_decision.is_err(), "旧阶段审批仍被接受");
        assert!(
            !old_text.contains("\"ok\":true"),
            "旧阶段动作被重放：{old_text}"
        );
        assert!(
            new_text.contains("USER_TAKEOVER"),
            "旧回合未被终止：{new_text}"
        );
        assert!(
            begun_text.contains("\"ok\":true"),
            "实际 begin_turn 后无法重新接管：{begun_text}"
        );
    }

    #[tokio::test]
    async fn tc126_b11_i01_forwarded_instances_are_unique_and_responses_are_cleaned() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable = compile_request_log_sidecar(temporary.path(), "request-instances");
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&executable, &target).unwrap();
        let request_log = temporary.path().join("requests.jsonl");
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
            std::env::set_var("DESKPILOT_TEST_REQUEST_LOG", &request_log);
        }
        let app = tauri::test::mock_app();
        let host: DeskPilotHost<tauri::test::MockRuntime> = DeskPilotHost::default();
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let mut original_ids = Vec::new();
        let mut remaining_responses = Vec::new();
        for _ in 0..2 {
            let response = client
                .post(&config.url)
                .header("Authorization", &config.headers["Authorization"])
                .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_cursor","arguments":{}}}))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap();
            original_ids.push(response["id"].clone());
            let guard = host.bridge.lock().await;
            remaining_responses.push(
                guard
                    .as_ref()
                    .unwrap()
                    .control
                    .responses
                    .lock()
                    .unwrap()
                    .len(),
            );
        }
        let forwarded_ids: Vec<String> = std::fs::read_to_string(&request_log)
            .unwrap()
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter(|message| message["method"] == "tools/call")
            .map(|message| message["id"].as_str().unwrap().to_string())
            .collect();
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
            std::env::remove_var("DESKPILOT_TEST_REQUEST_LOG");
        }
        assert_eq!(original_ids, vec![json!(1), json!(1)]);
        assert_eq!(remaining_responses, vec![0, 0]);
        assert_eq!(forwarded_ids.len(), 2);
        assert_ne!(
            forwarded_ids[0], forwarded_ids[1],
            "相同原始 ID 的两次请求复用了转发实例"
        );
    }

    fn response_error_code(response: &Value) -> String {
        response
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
            .map(|result| result["error_code"].as_str().unwrap_or("").to_string())
            .unwrap_or_default()
    }

    #[tokio::test]
    async fn tc128_u01_takeover_blocks_old_turn_write() {
        let (_temporary, _app, host, config) = fixture_host("tc128-u01").await;
        host.takeover("session-a").await.unwrap();
        let response = move_result(&config, "mspaint.exe").await;
        let status = host.status().await;
        let terminated = is_terminated(&host, "session-a");
        cleanup_host(&host).await;
        assert_eq!(response_error_code(&response), "USER_TAKEOVER");
        assert!(terminated, "takeover 未记录当前回合终止");
        assert!(status["lease"].is_null());
    }

    #[tokio::test]
    async fn tc128_u03_u08_only_begin_turn_and_provision_have_distinct_reset_semantics() {
        let (_temporary, _app, host, config) = fixture_host("tc128-u03").await;
        host.takeover("session-a").await.unwrap();
        host.provision(_app.handle(), "session-a".into())
            .await
            .unwrap();
        let provisioned = move_result(&config, "mspaint.exe").await;
        host.begin_turn("session-a").await.unwrap();
        let begun = move_result(&config, "mspaint.exe").await;
        cleanup_host(&host).await;
        assert_eq!(response_error_code(&provisioned), "USER_TAKEOVER");
        assert!(
            begun
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true")
        );
    }

    #[tokio::test]
    async fn tc128_u09_rebind_preserves_terminated_session() {
        let (_temporary, _app, host, _config) = fixture_host("tc128-u09").await;
        host.takeover("session-a").await.unwrap();
        host.rebind("session-a", "session-b").await.unwrap();
        let rebound = host
            .provision(_app.handle(), "session-b".into())
            .await
            .unwrap();
        let response = move_result(&rebound, "mspaint.exe").await;
        let terminated = is_terminated(&host, "session-b");
        cleanup_host(&host).await;
        assert_eq!(response_error_code(&response), "USER_TAKEOVER");
        assert!(terminated, "rebind 未迁移终止状态");
    }

    #[tokio::test]
    async fn tc128_u10a_retire_clears_lifecycle_boundary() {
        let (_temporary, _app, host, _config) = fixture_host("tc128-u10a").await;
        host.takeover("session-a").await.unwrap();
        host.retire("session-a").await.unwrap();
        assert!(!is_terminated(&host, "session-a"));
        let config = host
            .provision(_app.handle(), "session-a".into())
            .await
            .unwrap();
        let response = move_result(&config, "mspaint.exe").await;
        cleanup_host(&host).await;
        assert!(
            response
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true")
        );
    }

    #[tokio::test]
    async fn tc128_u10b_revoke_clears_lifecycle_boundary() {
        let (_temporary, _app, host, config) = fixture_host("tc128-u10b").await;
        host.takeover("session-a").await.unwrap();
        host.revoke("session-a").await.unwrap();
        assert!(!is_terminated(&host, "session-a"));
        host.begin_turn("session-a").await.unwrap();
        let response = move_result(&config, "mspaint.exe").await;
        cleanup_host(&host).await;
        assert!(
            response
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("\"ok\":true")
        );
    }

    #[tokio::test]
    async fn tc128_u11_restart_preserves_terminated_session() {
        let (_temporary, _app, host, config) = fixture_host("tc128-u11").await;
        host.takeover("session-a").await.unwrap();
        let first_generation = host.status().await["generation"]
            .as_str()
            .unwrap()
            .to_string();
        let mut guard = host.bridge.lock().await;
        if let Some(bridge) = guard.as_mut() {
            bridge.child.kill().await.unwrap();
            bridge.child.wait().await.unwrap();
        }
        drop(guard);
        host.provision(_app.handle(), "session-a".into())
            .await
            .unwrap();
        let second_generation = host.status().await["generation"]
            .as_str()
            .unwrap()
            .to_string();
        let response = move_result(&config, "mspaint.exe").await;
        cleanup_host(&host).await;
        assert_ne!(first_generation, second_generation);
        assert_eq!(response_error_code(&response), "USER_TAKEOVER");
    }

    #[tokio::test]
    async fn tc128_u13_begin_turn_failure_is_fail_closed() {
        let (_temporary, _app, host, config) = fixture_host("tc128-u13").await;
        host.takeover("session-a").await.unwrap();
        let error = host.begin_turn("invalid session").await.unwrap_err();
        let response = move_result(&config, "mspaint.exe").await;
        cleanup_host(&host).await;
        assert!(error.contains("INVALID_SESSION"));
        assert_eq!(response_error_code(&response), "USER_TAKEOVER");
    }

    async fn write_json(stdin: &mut ChildStdin, message: Value) {
        stdin
            .write_all(message.to_string().as_bytes())
            .await
            .unwrap();
        stdin.write_all(b"\n").await.unwrap();
        stdin.flush().await.unwrap();
    }

    #[tokio::test]
    #[ignore = "需要本机真实 DeskPilot sidecar 性能验收"]
    async fn real_sidecar_performance_budget() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../services/deskpilot/deskpilot.exe");
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &executable);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: DeskPilotHost<tauri::test::MockRuntime> = DeskPilotHost::default();
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let authorization = config.headers["Authorization"].clone();
        let call = |method: &str, params: Value| {
            let client = client.clone();
            let authorization = authorization.clone();
            let url = config.url.clone();
            let method = method.to_string();
            async move {
                let started = std::time::Instant::now();
                let response = client
                    .post(url)
                    .header("Authorization", authorization)
                    .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
                    .send()
                    .await
                    .unwrap();
                let elapsed = started.elapsed().as_secs_f64() * 1000.0;
                let value = response.json::<Value>().await.unwrap();
                (elapsed, value)
            }
        };
        let initialize = json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"perf","version":"1"}});
        let mut initialize_ms = Vec::new();
        for _ in 0..20 {
            let (elapsed, _) = call("initialize", initialize.clone()).await;
            initialize_ms.push(elapsed);
        }
        let _ = call(
            "tools/call",
            json!({"name":"deskpilot_browser_snapshot","arguments":{"detail":"targets"}}),
        )
        .await;
        let mut snapshot_ms = Vec::new();
        for _ in 0..20 {
            let (elapsed, value) = call(
                "tools/call",
                json!({"name":"deskpilot_browser_snapshot","arguments":{"detail":"targets"}}),
            )
            .await;
            assert!(
                value
                    .pointer("/result/content/0/text")
                    .and_then(Value::as_str)
                    .is_some()
            );
            snapshot_ms.push(elapsed);
        }
        let pending = call(
            "tools/call",
            json!({"name":"wait_for_window","arguments":{"title":"__no_such_window__","timeout":30}}),
        );
        tokio::pin!(pending);
        tokio::task::yield_now().await;
        let cancel_started = std::time::Instant::now();
        let cancel_response = client.post(&config.url)
            .header("Authorization", &authorization)
            .json(&json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}))
            .send().await.unwrap();
        let cancel_ms = cancel_started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(cancel_response.status(), reqwest::StatusCode::ACCEPTED);
        let _ = pending.await;
        let percentile = |samples: &[f64], fraction: f64| {
            let mut sorted = samples.to_vec();
            sorted.sort_by(|left, right| left.total_cmp(right));
            let index = ((sorted.len() - 1) as f64 * fraction).ceil() as usize;
            sorted[index]
        };
        let maximum = |samples: &[f64]| samples.iter().copied().fold(0.0, f64::max);
        let report = json!({
            "samples": 20,
            "initialize": {"p50":percentile(&initialize_ms,0.5),"p95":percentile(&initialize_ms,0.95),"max":maximum(&initialize_ms)},
            "snapshot": {"p50":percentile(&snapshot_ms,0.5),"p95":percentile(&snapshot_ms,0.95),"max":maximum(&snapshot_ms)},
            "cancel_notification_ms": cancel_ms,
        });
        std::fs::write(
            integration_root().join("performance.json"),
            report.to_string(),
        )
        .unwrap();
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
        println!("{report}");
        assert!(percentile(&initialize_ms, 0.95) <= 50.0, "{report}");
        assert!(percentile(&snapshot_ms, 0.95) <= 10.0, "{report}");
        assert!(cancel_ms <= 100.0, "{report}");
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "需要本机真实 DeskPilot sidecar 两小时稳定性验收"]
    async fn real_sidecar_two_hour_soak() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../services/deskpilot/deskpilot.exe");
        let integration_home = std::env::var_os("AAW_DESKPILOT_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| temporary.path().join("home"));
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &executable);
            std::env::set_var("AAW_DESKPILOT_HOME", integration_home);
        }
        let app = tauri::test::mock_app();
        let host: DeskPilotHost<tauri::test::MockRuntime> = DeskPilotHost::default();
        let config = host
            .provision(app.handle(), "session-soak".into())
            .await
            .unwrap();
        let pid = host
            .bridge
            .lock()
            .await
            .as_ref()
            .unwrap()
            .child
            .id()
            .unwrap();
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap();
        let duration = std::env::var("AAW_DESKPILOT_SOAK_SECONDS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(7200);
        let interval = std::env::var("AAW_DESKPILOT_SOAK_INTERVAL_SECONDS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(60);
        assert!(duration >= interval && duration % interval == 0);
        let rounds = duration / interval;
        let started = std::time::Instant::now();
        let report_path = integration_root().join("soak.jsonl");
        let mut failures = Vec::new();
        let mut resources = Vec::new();

        for round in 0..=rounds {
            let mut record =
                json!({"round": round, "elapsed_seconds": started.elapsed().as_secs()});
            for (name, arguments) in [
                ("deskpilot_browser_snapshot", json!({"detail":"targets"})),
                ("get_cursor", json!({})),
            ] {
                let call_started = std::time::Instant::now();
                let result = client
                    .post(&config.url)
                    .header("Authorization", &config.headers["Authorization"])
                    .json(&json!({
                        "jsonrpc":"2.0",
                        "id":round * 2 + if name == "get_cursor" { 2 } else { 1 },
                        "method":"tools/call",
                        "params":{"name":name,"arguments":arguments},
                    }))
                    .send()
                    .await;
                let elapsed_ms = call_started.elapsed().as_secs_f64() * 1000.0;
                match result {
                    Ok(response) => match response.json::<Value>().await {
                        Ok(value) => {
                            record[format!("{name}_ms")] = json!(elapsed_ms);
                            record[name] = value.clone();
                            let text = value
                                .pointer("/result/content/0/text")
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            let tool_result = serde_json::from_str::<Value>(text).ok();
                            if tool_result.as_ref().and_then(|item| item["ok"].as_bool())
                                != Some(true)
                            {
                                failures.push(json!({"round":round,"tool":name,"response":value}));
                            }
                        }
                        Err(error) => failures
                            .push(json!({"round":round,"tool":name,"error":error.to_string()})),
                    },
                    Err(error) => {
                        failures.push(json!({"round":round,"tool":name,"error":error.to_string()}))
                    }
                }
            }
            let process = std::process::Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    &format!("Get-Process -Id {pid} | Select-Object WorkingSet64,HandleCount | ConvertTo-Json -Compress"),
                ])
                .output();
            match process {
                Ok(output) if output.status.success() => {
                    let metrics: Value = serde_json::from_slice(&output.stdout).unwrap();
                    record["working_set_bytes"] = metrics["WorkingSet64"].clone();
                    record["handle_count"] = metrics["HandleCount"].clone();
                    resources.push(record.clone());
                }
                _ => failures.push(json!({"round":round,"tool":"process_metrics","pid":pid})),
            }
            record["failures"] = json!(failures.len());
            let mut line = serde_json::to_vec(&record).unwrap();
            line.push(b'\n');
            use std::io::Write;
            let mut report = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&report_path)
                .unwrap();
            report.write_all(&line).unwrap();
            report.flush().unwrap();
            if round < rounds {
                tokio::time::sleep(Duration::from_secs(interval)).await;
            }
        }

        host.shutdown().await.unwrap();
        let summary = json!({
            "duration_seconds": duration,
            "interval_seconds": interval,
            "rounds": rounds + 1,
            "pid": pid,
            "failures": failures,
            "initial_resources": resources.first(),
            "final_resources": resources.last(),
            "report": report_path,
        });
        std::fs::write(
            report_path.with_file_name("soak-summary.json"),
            summary.to_string(),
        )
        .unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
        assert_eq!(summary["failures"], json!([]), "{summary}");
        assert_eq!(resources.len() as u64, rounds + 1, "{summary}");
    }

    #[tokio::test]
    #[ignore = "需要本机 iCode 和真实 DeskPilot sidecar"]
    async fn real_acp_session_accepts_provisioned_deskpilot() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let executable =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../services/deskpilot/deskpilot.exe");
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &executable);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: DeskPilotHost<tauri::test::MockRuntime> = DeskPilotHost::default();
        let config = host
            .provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let mut agent = Command::new(r"C:\code\workspace\chrys\.venv\Scripts\icode.exe")
            .args(["acp", "-a", "General"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = agent.stdin.take().unwrap();
        let stdout = agent.stdout.take().unwrap();
        let mut reader = BufReader::new(stdout).lines();
        write_json(&mut stdin, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"aaw-test","version":"1"}}})).await;
        let initialized = tokio::time::timeout(Duration::from_secs(15), reader.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(initialized.contains("\"id\":1"), "{initialized}");
        let headers: Vec<Value> = config
            .headers
            .iter()
            .map(|(name, value)| json!({"name":name,"value":value}))
            .collect();
        write_json(&mut stdin, json!({
            "jsonrpc":"2.0","id":2,"method":"session/new",
            "params":{"cwd":temporary.path().to_string_lossy(),"mcpServers":[{"type":"http","name":"deskpilot","url":config.url,"headers":headers}]},
        })).await;
        let response: Value = loop {
            let line = tokio::time::timeout(Duration::from_secs(20), reader.next_line())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let value: Value = serde_json::from_str(&line).unwrap();
            if value["id"] == 2 {
                break value;
            }
        };
        agent.kill().await.unwrap();
        host.shutdown().await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
        assert!(response["error"].is_null(), "{response}");
        assert!(response["result"]["sessionId"].is_string());
    }

    #[tokio::test]
    async fn upgrade_retains_new_bridge_and_restores_old_bridge_after_health_failure() {
        let _environment = ENVIRONMENT.lock().unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let old = compile_sidecar(temporary.path(), "old-deskpilot", true);
        let new = compile_sidecar(temporary.path(), "new-deskpilot", true);
        let broken = compile_sidecar(temporary.path(), "broken-deskpilot", false);
        let target = temporary.path().join("active").join("deskpilot.exe");
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(&old, &target).unwrap();
        unsafe {
            std::env::set_var("AAW_DESKPILOT_EXE", &target);
            std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
        }
        let app = tauri::test::mock_app();
        let host: DeskPilotHost<tauri::test::MockRuntime> = DeskPilotHost::default();
        host.provision(app.handle(), "session-a".into())
            .await
            .unwrap();
        let before = host.status().await;
        assert_eq!(before["running"], true);
        let first_generation = before["generation"].as_str().unwrap().to_string();
        let new_bytes = std::fs::read(&new).unwrap();
        let new_sha256 = format!("{:x}", Sha256::digest(&new_bytes));

        host.upgrade(app.handle(), new, new_sha256).await.unwrap();
        let upgraded = host.status().await;
        assert_eq!(upgraded["running"], true);
        assert_ne!(upgraded["generation"].as_str().unwrap(), first_generation);
        let upgraded_generation = upgraded["generation"].as_str().unwrap().to_string();
        let broken_bytes = std::fs::read(&broken).unwrap();
        let broken_sha256 = format!("{:x}", Sha256::digest(&broken_bytes));
        let error = host
            .upgrade(app.handle(), broken, broken_sha256)
            .await
            .unwrap_err();
        assert!(error.contains("健康检查"), "{error}");

        let rolled_back = host.status().await;
        assert_eq!(rolled_back["running"], true);
        assert_ne!(
            rolled_back["generation"].as_str().unwrap(),
            upgraded_generation
        );
        assert_eq!(std::fs::read(&target).unwrap(), new_bytes);
        host.retire("session-a").await.unwrap();
        unsafe {
            std::env::remove_var("AAW_DESKPILOT_EXE");
            std::env::remove_var("AAW_DESKPILOT_HOME");
        }
    }
}
