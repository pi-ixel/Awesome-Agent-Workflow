use super::host::{BrowserHost, find_webview};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Digest;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tokio::io::AsyncReadExt;
use tokio::net::{TcpListener, TcpStream};

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpEndpoint {
    pub endpoint_id: String,
    pub name: String,
    pub url: String,
    pub token: String,
    pub session_id: Option<String>,
    pub workspace_id: Option<String>,
    #[serde(skip)]
    pub(super) local_roots: Vec<std::path::PathBuf>,
    pub generation: u64,
    pub revoked: bool,
    pub image_capable: bool,
    #[serde(skip)]
    is_inspection: bool,
}

#[derive(Default)]
pub struct McpRegistry {
    pub endpoints: BTreeMap<String, McpEndpoint>,
    current_endpoints: BTreeMap<String, String>,
    ready_endpoints: std::collections::BTreeSet<String>,
    shutdowns: BTreeMap<String, tokio::sync::oneshot::Sender<()>>,
}

pub type SharedMcpRegistry = Arc<Mutex<McpRegistry>>;

pub(crate) fn random_id(bytes: usize) -> Result<String, String> {
    let mut buffer = vec![0; bytes];
    SystemRandom::new()
        .fill(&mut buffer)
        .map_err(|_| "RANDOM_UNAVAILABLE")?;
    Ok(buffer.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
pub fn create_endpoint(registry: &mut McpRegistry, port: u16) -> Result<McpEndpoint, String> {
    register_endpoint(registry, port, false)
}

fn register_endpoint(
    registry: &mut McpRegistry,
    port: u16,
    is_inspection: bool,
) -> Result<McpEndpoint, String> {
    let endpoint_id = random_id(12)?;
    let endpoint = McpEndpoint {
        name: format!("aaw-browser-{endpoint_id}"),
        url: format!("http://127.0.0.1:{port}/mcp"),
        token: random_id(32)?,
        endpoint_id,
        session_id: None,
        workspace_id: None,
        local_roots: Vec::new(),
        generation: 1,
        revoked: false,
        image_capable: false,
        is_inspection,
    };
    registry
        .endpoints
        .insert(endpoint.endpoint_id.clone(), endpoint.clone());
    Ok(endpoint)
}

pub fn bind_endpoint(
    registry: &mut McpRegistry,
    endpoint_id: &str,
    session_id: &str,
    workspace_id: Option<&str>,
) -> Result<McpEndpoint, String> {
    let endpoint = registry
        .endpoints
        .get_mut(endpoint_id)
        .ok_or("ENDPOINT_UNKNOWN")?;
    if endpoint.revoked {
        return Err("ENDPOINT_INVALIDATED".into());
    }
    if endpoint.is_inspection {
        return Err("INSPECTION_ENDPOINT".into());
    }
    if endpoint
        .session_id
        .as_deref()
        .is_some_and(|current| current != session_id)
    {
        return Err("ENDPOINT_ALREADY_BOUND".into());
    }
    if endpoint
        .workspace_id
        .as_deref()
        .zip(workspace_id)
        .is_some_and(|(current, next)| current != next)
    {
        return Err("ENDPOINT_ALREADY_BOUND".into());
    }
    if let Some(workspace) = workspace_id {
        endpoint.workspace_id = Some(workspace.into());
    }
    if endpoint.session_id.is_none() {
        endpoint.session_id = Some(session_id.into());
        registry
            .current_endpoints
            .insert(session_id.into(), endpoint_id.into());
    }
    Ok(endpoint.clone())
}

pub fn authenticate_endpoint(registry: &McpRegistry, token: &str) -> Result<McpEndpoint, String> {
    let endpoint = registry
        .endpoints
        .values()
        .find(|endpoint| endpoint.token == token)
        .ok_or("ENDPOINT_UNKNOWN")?;
    if endpoint.revoked {
        return Err("ENDPOINT_INVALIDATED".into());
    }
    Ok(endpoint.clone())
}

pub fn resolve_endpoint(registry: &McpRegistry, token: &str) -> Result<McpEndpoint, String> {
    let endpoint = authenticate_endpoint(registry, token)?;
    if endpoint.session_id.is_none() {
        return Err("ENDPOINT_NOT_BOUND".into());
    }
    Ok(endpoint)
}

#[test]
fn inspection_endpoint_can_handshake_without_becoming_a_session_endpoint() {
    let mut registry = McpRegistry::default();
    let endpoint = register_endpoint(&mut registry, 41021, true).unwrap();
    complete_handshake(&mut registry, &endpoint.endpoint_id).unwrap();
    ensure_protocol_ready(&registry, &endpoint.endpoint_id).unwrap();
    assert_eq!(
        bind_endpoint(&mut registry, &endpoint.endpoint_id, "session", None),
        Err("INSPECTION_ENDPOINT".into()),
    );
    assert_eq!(
        resolve_endpoint(&registry, &endpoint.token),
        Err("ENDPOINT_NOT_BOUND".into()),
    );
    revoke_endpoint(&mut registry, &endpoint.endpoint_id).unwrap();
    assert!(!registry.endpoints.contains_key(&endpoint.endpoint_id));
}

pub fn session_status(registry: &McpRegistry, session_id: &str) -> &'static str {
    let mut found = false;
    for endpoint in registry
        .endpoints
        .values()
        .filter(|endpoint| endpoint.session_id.as_deref() == Some(session_id))
    {
        found = true;
        if !endpoint.revoked {
            return "active";
        }
    }
    if found { "revoked" } else { "not_bound" }
}

#[tauri::command]
pub fn browser_mcp_status(
    session_id: String,
    state: State<'_, BrowserHost>,
) -> Result<String, String> {
    let registry = state.mcp.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
    Ok(session_status(&registry, &session_id).into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRegistration {
    endpoint_name: String,
    handshake_complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    has_enabled_tools: Option<bool>,
}

fn current_registration(registry: &McpRegistry, session_id: &str) -> Option<McpRegistration> {
    let endpoint_id = registry.current_endpoints.get(session_id)?;
    let endpoint = registry.endpoints.get(endpoint_id)?;
    (!endpoint.revoked).then(|| McpRegistration {
        endpoint_name: endpoint.name.clone(),
        handshake_complete: registry.ready_endpoints.contains(endpoint_id),
        has_enabled_tools: None,
    })
}

#[cfg(test)]
#[test]
fn registration_tracks_the_replacement_endpoint_and_its_handshake() {
    let mut registry = McpRegistry::default();
    let original = create_endpoint(&mut registry, 41022).unwrap();
    let replacement = create_endpoint(&mut registry, 41023).unwrap();
    bind_endpoint(&mut registry, &original.endpoint_id, "session", None).unwrap();
    complete_handshake(&mut registry, &original.endpoint_id).unwrap();
    bind_endpoint(&mut registry, &replacement.endpoint_id, "session", None).unwrap();
    bind_endpoint(&mut registry, &original.endpoint_id, "session", None).unwrap();
    revoke_endpoint(&mut registry, &original.endpoint_id).unwrap();
    assert_eq!(session_status(&registry, "session"), "active");
    let current = current_registration(&registry, "session").unwrap();
    assert_eq!(current.endpoint_name, replacement.name);
    assert!(!current.handshake_complete);
    complete_handshake(&mut registry, &replacement.endpoint_id).unwrap();
    assert!(
        current_registration(&registry, "session")
            .unwrap()
            .handshake_complete
    );
    revoke_endpoint(&mut registry, &replacement.endpoint_id).unwrap();
    assert_eq!(session_status(&registry, "session"), "revoked");
    assert!(current_registration(&registry, "session").is_none());
}

#[tauri::command]
pub async fn browser_mcp_registration(
    app: AppHandle,
    session_id: String,
    state: State<'_, BrowserHost>,
) -> Result<Option<McpRegistration>, String> {
    let result = {
        let registry = state.mcp.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        current_registration(&registry, &session_id)
    };
    if let Some(mut registration) = result {
        if let Ok(definitions) = permitted_definitions(&app).await {
            registration.has_enabled_tools = definitions["tools"]
                .as_array()
                .map(|tools| !tools.is_empty());
        }
        Ok(Some(registration))
    } else {
        Ok(None)
    }
}

pub fn complete_handshake(registry: &mut McpRegistry, endpoint_id: &str) -> Result<(), String> {
    let endpoint = registry
        .endpoints
        .get(endpoint_id)
        .ok_or("ENDPOINT_UNKNOWN")?;
    if endpoint.revoked {
        return Err("ENDPOINT_INVALIDATED".into());
    }
    registry.ready_endpoints.insert(endpoint_id.into());
    Ok(())
}

pub fn ensure_protocol_ready(registry: &McpRegistry, endpoint_id: &str) -> Result<(), String> {
    if registry.ready_endpoints.contains(endpoint_id) {
        Ok(())
    } else {
        Err("PROTOCOL_NOT_READY".into())
    }
}

pub fn revoke_endpoint(
    registry: &mut McpRegistry,
    endpoint_id: &str,
) -> Result<McpEndpoint, String> {
    let endpoint = registry
        .endpoints
        .get_mut(endpoint_id)
        .ok_or("ENDPOINT_UNKNOWN")?;
    if !endpoint.revoked {
        endpoint.revoked = true;
        endpoint.generation += 1;
    }
    let endpoint = endpoint.clone();
    if let Some(session_id) = &endpoint.session_id
        && registry
            .current_endpoints
            .get(session_id)
            .is_some_and(|current| current == endpoint_id)
    {
        registry.current_endpoints.remove(session_id);
    }
    registry.ready_endpoints.remove(endpoint_id);
    if let Some(shutdown) = registry.shutdowns.remove(endpoint_id) {
        let _ = shutdown.send(());
    }
    if endpoint.is_inspection {
        registry.endpoints.remove(endpoint_id);
    }
    Ok(endpoint)
}

#[tauri::command]
pub async fn browser_mcp_create(
    app: AppHandle,
    state: State<'_, BrowserHost>,
) -> Result<McpEndpoint, String> {
    start_endpoint(app, &state, false).await
}

#[tauri::command]
pub async fn browser_mcp_create_inspection(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, BrowserHost>,
) -> Result<McpEndpoint, String> {
    if webview.label() != "main" {
        return Err("当前窗口无法检测浏览器 MCP".into());
    }
    start_endpoint(app, &state, true).await
}

async fn start_endpoint(
    app: AppHandle,
    state: &BrowserHost,
    is_inspection: bool,
) -> Result<McpEndpoint, String> {
    if !is_inspection && !state.agent_control_enabled() {
        return Err("AGENT_CONTROL_DISABLED".into());
    }
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let (shutdown, mut stopped) = tokio::sync::oneshot::channel();
    let endpoint = {
        let mut registry = state.mcp.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        if !is_inspection && !state.agent_control_enabled() {
            return Err("AGENT_CONTROL_DISABLED".into());
        }
        let endpoint = register_endpoint(&mut registry, port, is_inspection)?;
        registry
            .shutdowns
            .insert(endpoint.endpoint_id.clone(), shutdown);
        endpoint
    };
    crate::diagnostics::log(
        "info",
        "browser-mcp",
        "浏览器 MCP 端点已创建",
        json!({
            "endpointId": endpoint.endpoint_id,
            "endpointName": endpoint.name,
            "isInspection": is_inspection,
        }),
    );
    let registry = state.mcp.clone();
    let endpoint_id = endpoint.endpoint_id.clone();
    tokio::spawn(async move {
        let expires = tokio::time::sleep(Duration::from_secs(45));
        tokio::pin!(expires);
        loop {
            tokio::select! {
                _ = &mut stopped => break,
                _ = &mut expires, if is_inspection => {
                    if let Ok(mut registry) = registry.lock() {
                        let _ = revoke_endpoint(&mut registry, &endpoint_id);
                    }
                    break;
                }
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else { break };
                    let app = app.clone();
                    let registry = registry.clone();
                    tokio::spawn(async move {
                        let _ = serve_connection(stream, app, registry).await;
                    });
                }
            }
        }
    });
    Ok(endpoint)
}

#[tauri::command]
pub fn browser_mcp_bind(
    endpoint_id: String,
    session_id: String,
    workspace_id: Option<String>,
    local_roots: Option<Vec<String>>,
    webview: tauri::Webview,
    state: State<'_, BrowserHost>,
) -> Result<McpEndpoint, String> {
    if webview.label() != "main" {
        return Err("ACCESS_DENIED".into());
    }
    let roots = local_roots
        .unwrap_or_default()
        .into_iter()
        .filter(|root| super::preview::is_local_path(std::path::Path::new(root)))
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .filter(|root| root.is_dir() && super::preview::is_local_path(root))
        .collect();
    let (endpoint, previous_endpoint_id) = {
        let mut registry = state.mcp.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let previous = registry.current_endpoints.get(&session_id).cloned();
        bind_endpoint(
            &mut registry,
            &endpoint_id,
            &session_id,
            workspace_id.as_deref(),
        )?;
        let endpoint = registry
            .endpoints
            .get_mut(&endpoint_id)
            .ok_or("ENDPOINT_UNKNOWN")?;
        endpoint.local_roots = roots;
        (endpoint.clone(), previous)
    };
    crate::diagnostics::log(
        "info",
        "browser-mcp",
        "浏览器 MCP 端点已绑定会话",
        json!({
            "sessionId": session_id,
            "endpointId": endpoint.endpoint_id,
            "endpointName": endpoint.name,
            "replacedEndpointId": previous_endpoint_id,
        }),
    );
    let _ = tauri::Emitter::emit(
        webview.app_handle(),
        "aaw://browser-mcp-status",
        json!({"sessionId": session_id, "status": "active"}),
    );
    Ok(endpoint)
}

#[tauri::command]
pub fn browser_mcp_capabilities(
    endpoint_id: String,
    image_capable: bool,
    state: State<'_, BrowserHost>,
) -> Result<McpEndpoint, String> {
    let mut registry = state.mcp.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
    let endpoint = registry
        .endpoints
        .get_mut(&endpoint_id)
        .ok_or("ENDPOINT_UNKNOWN")?;
    if endpoint.revoked {
        return Err("ENDPOINT_INVALIDATED".into());
    }
    endpoint.image_capable = image_capable;
    Ok(endpoint.clone())
}

#[tauri::command]
pub fn browser_mcp_revoke(
    app: AppHandle,
    endpoint_id: String,
    state: State<'_, BrowserHost>,
) -> Result<McpEndpoint, String> {
    let (endpoint, still_active_for_session) = {
        let mut registry = state.mcp.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let endpoint = revoke_endpoint(&mut registry, &endpoint_id)?;
        let still_active = endpoint
            .session_id
            .as_deref()
            .is_some_and(|session_id| session_status(&registry, session_id) == "active");
        (endpoint, still_active)
    };
    crate::diagnostics::log(
        "info",
        "browser-mcp",
        "浏览器 MCP 端点已吊销",
        json!({
            "sessionId": endpoint.session_id,
            "endpointId": endpoint.endpoint_id,
            "endpointName": endpoint.name,
            "sessionStillActive": still_active_for_session,
        }),
    );
    // 重连时若新端点已绑定到同一会话，吊销旧端点不得误伤新会话的浏览器空间、审批与状态事件。
    if !still_active_for_session
        && let Some(session_id) = endpoint.session_id.as_deref()
    {
        if let Ok(mut runtime) = state.runtime.lock() {
            let _ = runtime.invalidate_session(session_id);
        }
        let mut approvals = state.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        for approval in approvals.records.values_mut() {
            if approval.session_id == session_id
                && matches!(approval.status.as_str(), "pending" | "approved")
            {
                approval.status = "invalidated".into();
            }
        }
        let _ = tauri::Emitter::emit(
            &app,
            "aaw://browser-mcp-status",
            json!({"sessionId": session_id, "status": "revoked"}),
        );
    }
    Ok(endpoint)
}

pub fn validate_http_request(headers: &str, port: u16) -> Result<(), String> {
    if !headers.starts_with("POST /mcp HTTP/1.1\r\n") {
        return Err("TRANSPORT_DENIED".into());
    }
    let valid_host = headers.lines().skip(1).any(|line| {
        let Some((name, value)) = line.split_once(':') else {
            return false;
        };
        name.eq_ignore_ascii_case("host")
            && [format!("127.0.0.1:{port}"), format!("localhost:{port}")]
                .contains(&value.trim().to_owned())
    });
    if valid_host {
        Ok(())
    } else {
        Err("TRANSPORT_DENIED".into())
    }
}

/// 读取一条本机 MCP 请求（POST /mcp），校验对端与 Host。返回 None 表示对端已关闭。
pub(crate) async fn read_http_request(
    stream: &mut TcpStream,
) -> Result<Option<(String, Vec<u8>)>, String> {
    let mut bytes = Vec::new();
    let mut buffer = [0; 4096];
    let header_end = loop {
        let read = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut buffer))
            .await
            .map_err(|_| "TIMEOUT")?
            .map_err(|error| error.to_string())?;
        if read == 0 {
            return Ok(None);
        }
        bytes.extend_from_slice(&buffer[..read]);
        if bytes.len() > 1_048_576 {
            return Err("REQUEST_TOO_LARGE".into());
        }
        if let Some(position) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            break position + 4;
        }
    };
    let headers = String::from_utf8_lossy(&bytes[..header_end]).into_owned();
    let local = stream.local_addr().map_err(|error| error.to_string())?;
    let peer = stream.peer_addr().map_err(|error| error.to_string())?;
    if !peer.ip().is_loopback() {
        return Err("TRANSPORT_DENIED".into());
    }
    validate_http_request(&headers, local.port())?;
    let content_length = headers
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().ok())
                .flatten()
        })
        .unwrap_or(0);
    if header_end + content_length > 1_048_576 {
        return Err("REQUEST_TOO_LARGE".into());
    }
    while bytes.len() < header_end + content_length {
        let read = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut buffer))
            .await
            .map_err(|_| "TIMEOUT")?
            .map_err(|error| error.to_string())?;
        if read == 0 {
            return Err("INCOMPLETE_REQUEST".into());
        }
        bytes.extend_from_slice(&buffer[..read]);
    }
    let body = bytes[header_end..header_end + content_length].to_vec();
    Ok(Some((headers, body)))
}

/// 请求头里的 Bearer 令牌。
pub(crate) fn bearer_token(headers: &str) -> Option<String> {
    headers.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("authorization")
            .then(|| value.trim().strip_prefix("Bearer ").map(str::to_owned))
            .flatten()
    })
}

async fn serve_connection(
    stream: TcpStream,
    app: AppHandle,
    registry: SharedMcpRegistry,
) -> Result<(), String> {
    use http_body_util::{BodyExt, Full, Limited};
    use hyper::body::{Bytes, Incoming};
    use hyper::server::conn::http1;
    use hyper::service::service_fn;
    use hyper::{Method, Request, Response, StatusCode};
    use hyper_util::rt::TokioIo;

    let local = stream.local_addr().map_err(|error| error.to_string())?;
    let peer = stream.peer_addr().map_err(|error| error.to_string())?;
    if !peer.ip().is_loopback() {
        return Err("TRANSPORT_DENIED".into());
    }
    let port = local.port();
    let io = TokioIo::new(stream);
    let service = service_fn(move |req: Request<Incoming>| {
        let app = app.clone();
        let registry = registry.clone();
        async move {
            let valid_host = req
                .headers()
                .get(hyper::header::HOST)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|host| {
                    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
                });
            if req.method() != Method::POST || req.uri().path() != "/mcp" || !valid_host {
                return Ok::<_, hyper::Error>(
                    Response::builder()
                        .status(StatusCode::FORBIDDEN)
                        .header("Content-Type", "application/json")
                        .body(Full::new(Bytes::from(
                            r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"TRANSPORT_DENIED"}}"#,
                        )))
                        .unwrap(),
                );
            }

            let authorized = req
                .headers()
                .get(hyper::header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.trim().strip_prefix("Bearer "))
                .map(str::to_owned);

            let body_bytes = match Limited::new(req.into_body(), 1_048_576).collect().await {
                Ok(collected) => collected.to_bytes(),
                Err(_) => {
                    return Ok(Response::builder()
                        .status(StatusCode::PAYLOAD_TOO_LARGE)
                        .header("Content-Type", "application/json")
                        .body(Full::new(Bytes::from(
                            r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"REQUEST_TOO_LARGE"}}"#,
                        )))
                        .unwrap());
                }
            };

            let response = match authorized {
                Some(token) => {
                    let endpoint = registry
                        .lock()
                        .map_err(|_| "BROWSER_LOCK_FAILED".to_owned())
                        .and_then(|guard| authenticate_endpoint(&guard, &token));
                    match endpoint {
                        Ok(endpoint) => {
                            let request: Value =
                                serde_json::from_slice(&body_bytes).unwrap_or(Value::Null);
                            let method =
                                request.get("method").and_then(Value::as_str).unwrap_or("");
                            let mut gate = {
                                let mut guard = match registry.lock() {
                                    Ok(g) => g,
                                    Err(_) => {
                                        return Ok(Response::builder()
                                            .status(StatusCode::INTERNAL_SERVER_ERROR)
                                            .header("Content-Type", "application/json")
                                            .body(Full::new(Bytes::from(
                                                r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"BROWSER_LOCK_FAILED"}}"#,
                                            )))
                                            .unwrap());
                                    }
                                };
                                match method {
                                    "notifications/initialized" => {
                                        complete_handshake(&mut guard, &endpoint.endpoint_id)
                                    }
                                    "tools/list" | "tools/call" => {
                                        ensure_protocol_ready(&guard, &endpoint.endpoint_id)
                                    }
                                    _ => Ok(()),
                                }
                            };
                            // 缓解并发 HTTP 握手竞态：若客户端并发发出 initialized 与 tools/list，短暂等待重检一次。
                            if matches!(
                                gate.as_ref().err().map(String::as_str),
                                Some("PROTOCOL_NOT_READY")
                            ) {
                                for _ in 0..6 {
                                    tokio::time::sleep(Duration::from_millis(50)).await;
                                    if let Ok(guard) = registry.lock() {
                                        gate = ensure_protocol_ready(&guard, &endpoint.endpoint_id);
                                        if gate.is_ok() {
                                            break;
                                        }
                                    }
                                }
                            }
                            match gate {
                                Ok(()) => handle_rpc(&app, endpoint, request).await,
                                Err(code) => {
                                    crate::diagnostics::log(
                                        "warn",
                                        "browser-mcp",
                                        "浏览器 MCP 请求未通过协议门禁",
                                        json!({
                                            "sessionId": endpoint.session_id,
                                            "endpointId": endpoint.endpoint_id,
                                            "endpointName": endpoint.name,
                                            "method": method,
                                            "reason": code,
                                        }),
                                    );
                                    rpc_error(
                                        request.get("id").cloned().unwrap_or(Value::Null),
                                        -32002,
                                        &code,
                                    )
                                }
                            }
                        }
                        Err(code) => {
                            crate::diagnostics::log(
                                "warn",
                                "browser-mcp",
                                "浏览器 MCP 请求鉴权被拒绝",
                                json!({ "reason": code }),
                            );
                            json!({"jsonrpc":"2.0","id":Value::Null,"error":{"code":-32001,"message":code}})
                        }
                    }
                }
                None => {
                    json!({"jsonrpc":"2.0","id":Value::Null,"error":{"code":-32001,"message":"ENDPOINT_UNKNOWN"}})
                }
            };

            let body = response.to_string();
            Ok(Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", "application/json")
                .body(Full::new(Bytes::from(body)))
                .unwrap())
        }
    });

    http1::Builder::new()
        .keep_alive(true)
        .serve_connection(io, service)
        .await
        .map_err(|error| error.to_string())
}

fn rpc_error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

pub fn decode_evaluation(raw: &str) -> Result<Value, String> {
    let outer: Value = serde_json::from_str(raw).map_err(|_| "EVALUATION_FAILED")?;
    match outer {
        Value::String(inner) => {
            serde_json::from_str(&inner).map_err(|_| "EVALUATION_FAILED".to_owned())
        }
        value => Ok(value),
    }
}

pub fn negotiate_protocol_version(requested: &str) -> Result<String, String> {
    if ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].contains(&requested) {
        Ok(requested.into())
    } else {
        Err("PROTOCOL_VERSION_UNSUPPORTED".into())
    }
}

async fn handle_rpc(app: &AppHandle, endpoint: McpEndpoint, request: Value) -> Value {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    match method {
        "initialize" => match negotiate_protocol_version(
            request
                .pointer("/params/protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(""),
        ) {
            Ok(version) => {
                crate::diagnostics::log(
                    "info",
                    "browser-mcp",
                    "浏览器 MCP 收到 initialize 握手",
                    json!({
                        "sessionId": endpoint.session_id,
                        "endpointId": endpoint.endpoint_id,
                        "endpointName": endpoint.name,
                        "protocolVersion": version,
                    }),
                );
                json!({"jsonrpc":"2.0","id":id,"result":{
                    "protocolVersion":version,
                    "capabilities":{"tools":{"listChanged":false}},
                    "serverInfo":{"name":endpoint.name,"version":"1.0"}
                }})
            }
            Err(code) => {
                crate::diagnostics::log(
                    "warn",
                    "browser-mcp",
                    "浏览器 MCP 协议版本协商失败",
                    json!({
                        "sessionId": endpoint.session_id,
                        "endpointId": endpoint.endpoint_id,
                        "endpointName": endpoint.name,
                        "reason": code,
                    }),
                );
                rpc_error(id, -32002, &code)
            }
        },
        "notifications/initialized" => {
            crate::diagnostics::log(
                "info",
                "browser-mcp",
                "浏览器 MCP 握手就绪",
                json!({
                    "sessionId": endpoint.session_id,
                    "endpointId": endpoint.endpoint_id,
                    "endpointName": endpoint.name,
                }),
            );
            json!({"jsonrpc":"2.0","id":id,"result":{}})
        }
        "tools/list" => match permitted_definitions(app).await {
            Ok(result) => {
                let count = result["tools"].as_array().map_or(0, Vec::len);
                crate::diagnostics::log(
                    "info",
                    "browser-mcp",
                    "浏览器 MCP 返回工具清单",
                    json!({
                        "sessionId": endpoint.session_id,
                        "endpointId": endpoint.endpoint_id,
                        "endpointName": endpoint.name,
                        "toolCount": count,
                    }),
                );
                json!({"jsonrpc":"2.0","id":id,"result":result})
            }
            Err(error) => {
                crate::diagnostics::log(
                    "warn",
                    "browser-mcp",
                    "浏览器 MCP 读取工具清单失败",
                    json!({
                        "sessionId": endpoint.session_id,
                        "endpointId": endpoint.endpoint_id,
                        "endpointName": endpoint.name,
                        "reason": error,
                    }),
                );
                rpc_error(id, -32002, &error)
            }
        },
        "tools/call" if endpoint.is_inspection => rpc_error(id, -32601, "INSPECTION_ENDPOINT"),
        "tools/call" => {
            let params = request.get("params").cloned().unwrap_or(Value::Null);
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match call_tool(app, &endpoint, name, arguments, params.get("_meta")).await {
                Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
                Err(error) => rpc_error(id, -32002, &error),
            }
        }
        _ => rpc_error(id, -32601, "METHOD_NOT_SUPPORTED"),
    }
}

async fn disabled_tools(app: &AppHandle) -> Result<Vec<String>, String> {
    let root = crate::storage_location::data_dir(app)?;
    tokio::task::spawn_blocking(move || crate::mcp_management::inspection::browser_disabled(&root))
        .await
        .map_err(|_| "无法读取浏览器工具权限".to_owned())?
}

async fn permitted_definitions(app: &AppHandle) -> Result<Value, String> {
    let disabled = disabled_tools(app).await?;
    let mut definitions = super::tool::tool_definitions();
    if let Some(tools) = definitions["tools"].as_array_mut() {
        tools.retain(|tool| {
            tool["name"]
                .as_str()
                .is_some_and(|name| !disabled.iter().any(|value| value == name))
        });
    }
    Ok(definitions)
}

async fn open_agent_tab(
    app: &AppHandle,
    host: &BrowserHost,
    session_id: &str,
    url: &str,
) -> Result<super::model::Tab, String> {
    let tab = super::host::create_tab_for(
        app,
        host,
        session_id,
        url,
        super::host::NativeBounds {
            x: 0.0,
            y: 0.0,
            width: 800.0,
            height: 600.0,
        },
        super::model::PageSource::Agent,
    )
    .await?;
    show_agent_tab(app, session_id, &tab.tab_id)?;
    Ok(tab)
}

fn show_agent_tab(app: &AppHandle, session_id: &str, tab_id: &str) -> Result<(), String> {
    app.state::<BrowserHost>()
        .runtime
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .popups
        .select(session_id, tab_id);
    tauri::Emitter::emit(
        app,
        "aaw://browser-visibility",
        json!({"sessionId":session_id,"visible":true}),
    )
    .map_err(|error| error.to_string())?;
    tauri::Emitter::emit(
        app,
        "aaw://browser-select",
        json!({"sessionId":session_id,"tabId":tab_id}),
    )
    .map_err(|error| error.to_string())
}

#[cfg(windows)]
async fn open_agent_preview(
    app: &AppHandle,
    host: &BrowserHost,
    endpoint: &McpEndpoint,
    session_id: &str,
    source_tab: Option<&str>,
    url: tauri::Url,
    approval_id: Option<&str>,
) -> Result<super::model::Tab, String> {
    use super::{host::NativeBounds, model::PageSource, preview::LocalPreview, security};
    let (generation, source_generation) = {
        let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
        let source_generation = source_tab
            .map(|tab_id| {
                space
                    .tabs
                    .get(tab_id)
                    .map(|tab| tab.generation)
                    .ok_or("ACCESS_DENIED")
            })
            .transpose()?;
        (space.generation, source_generation)
    };
    let roots = endpoint.local_roots.clone();
    let preview =
        tokio::task::spawn_blocking(move || LocalPreview::prepare_agent(url.as_str(), &roots))
            .await
            .map_err(|error| error.to_string())??;
    let kind = if preview.requires_file_selection() {
        "pick-preview"
    } else {
        "preview"
    };
    let action = format!("{kind}:{}", preview.url);
    let tab_id = source_tab.unwrap_or("");
    let approval_id = if let Some(approval_id) = approval_id {
        approval_id.to_owned()
    } else {
        let approval = security::require_approval(
            &mut *host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?,
            session_id,
            tab_id,
            &action,
            generation,
        )?;
        let id = approval.approval_id.clone();
        tauri::Emitter::emit(app, "aaw://browser-approval", approval)
            .map_err(|error| error.to_string())?;
        security::wait_for_approval(&host.approvals, &id, security::APPROVAL_WAIT_TIMEOUT).await?;
        id
    };
    {
        let registry = host.mcp.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        if resolve_endpoint(&registry, &endpoint.token)?.local_roots != endpoint.local_roots {
            return Err("APPROVAL_INVALIDATED".into());
        }
    }
    {
        let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        runtime.assert_session_control(session_id, PageSource::Agent)?;
        let current = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
        if let Some(tab_id) = source_tab {
            runtime.assert_agent_control(session_id, tab_id)?;
            if current.tabs.get(tab_id).map(|tab| tab.generation) != source_generation {
                return Err("APPROVAL_INVALIDATED".into());
            }
        }
        let mut approvals = host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
        let approval = security::validate_approval(
            &approvals,
            &approval_id,
            session_id,
            tab_id,
            current.generation,
        )?;
        if approval.action != action {
            return Err("APPROVAL_INVALIDATED".into());
        }
        security::consume_approval(&mut approvals, &approval_id)?;
    }
    let tab = super::host::create_local_tab(
        app,
        host,
        session_id,
        preview,
        NativeBounds {
            x: 0.0,
            y: 0.0,
            width: 800.0,
            height: 600.0,
        },
        PageSource::Agent,
    )
    .await?;
    show_agent_tab(app, session_id, &tab.tab_id)?;
    Ok(tab)
}

fn ensure_tool_enabled(disabled: &[String], name: &str) -> Result<(), String> {
    if disabled.iter().any(|tool| tool == name) {
        return Err("此浏览器工具已关闭".into());
    }
    Ok(())
}

fn current_cdp_port() -> u16 {
    #[cfg(windows)]
    {
        super::profile::cdp_port()
    }
    #[cfg(not(windows))]
    {
        0
    }
}

async fn resolve_cdp_target(
    app: &AppHandle,
    host: &BrowserHost,
    session_id: &str,
    tab_id: &str,
) -> Result<(u16, String), String> {
    let port = current_cdp_port();
    if port == 0 {
        return Err("BROWSER_CDP_PORT_UNAVAILABLE".into());
    }
    if let Some(target_id) = host.cdp_target_id(session_id, tab_id) {
        return Ok((port, target_id));
    }
    let webview = find_webview(app, host, session_id, tab_id)?;
    let info = super::evidence::call_cdp(&webview, "Target.getTargetInfo", json!({})).await?;
    let target_id = info
        .pointer("/targetInfo/targetId")
        .and_then(Value::as_str)
        .ok_or("BROWSER_CDP_TARGET_UNAVAILABLE")?
        .to_owned();
    host.set_cdp_target_id(session_id, tab_id, target_id.clone());
    Ok((port, target_id))
}

fn is_read_only_tool(name: &str) -> bool {
    matches!(
        name,
        "browser_capabilities"
            | "browser_list_tabs"
            | "browser_dialogs"
            | "browser_snapshot"
            | "browser_locate"
            | "browser_screenshot"
            | "browser_diagnostics"
            | "browser_get_text"
    )
}

async fn call_tool(
    app: &AppHandle,
    endpoint: &McpEndpoint,
    name: &str,
    arguments: Value,
    runtime_meta: Option<&Value>,
) -> Result<Value, String> {
    let disabled = disabled_tools(app).await?;
    ensure_tool_enabled(&disabled, name)?;
    let host = app.state::<BrowserHost>();
    if !host.agent_control_enabled() {
        return Err("AGENT_CONTROL_DISABLED".into());
    }
    let session_id = endpoint.session_id.as_deref().ok_or("ENDPOINT_NOT_BOUND")?;
    super::identity::resolve_session(session_id, runtime_meta)?;
    // 排队期间不持有弹窗授权。拿到目标锁后再读取选中页和校验控制权。
    let _target_guard = if matches!(
        name,
        "browser_click"
            | "browser_press"
            | "browser_fill"
            | "browser_scroll"
            | "browser_wait"
            | "browser_snapshot"
            | "browser_locate"
            | "browser_select"
            | "browser_frame"
            | "browser_get_text"
            | "browser_submit"
            | "browser_screenshot"
            | "browser_diagnostics"
            | "browser_execute_script"
            | "browser_navigate"
            | "browser_upload"
            | "browser_close_tab"
    ) {
        Some(super::agent_browser::lock_target(session_id).await?)
    } else {
        None
    };
    let mut arguments = arguments;
    if super::tool::defaults_to_selected(name)
        && let Some(obj) = arguments.as_object_mut()
        && !obj.contains_key("tabId")
        && let Some(active) = host
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .popups
            .selected(session_id)
    {
        obj.insert("tabId".into(), json!(active));
    }
    super::tool::validate_tool_arguments(name, &arguments)?;
    let expectation = super::confirmation::parse_expectation(&arguments)?;

    if name == "browser_handoff" {
        let tab_id = arguments["tabId"].as_str().ok_or("MISSING_ARGUMENT")?;
        let space = host
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .handoff_to_user(session_id, tab_id)?;
        host.invalidate_session_approvals(session_id)?;
        super::host::publish_activity(
            app,
            &host,
            &super::host::BrowserSpaceSnapshot::from(&space),
        )?;
        return Ok(json!({
            "content": [{"type": "text", "text": "浏览器已交还给用户"}],
            "structuredContent": {"status": "handed_off", "tabId": tab_id}
        }));
    }

    host.prepare_agent_space(
        session_id,
        endpoint.workspace_id.as_deref(),
        |workspace_id, session_id| {
            let registered = host
                .partitions
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .iter()
                .any(|partition| {
                    partition.session_id == session_id && partition.lifecycle == "active"
                });
            if !registered {
                super::data::register_partition(app, &host, workspace_id, session_id)?;
            }
            Ok(())
        },
    )?;

    if name == "browser_request_control" {
        let tab_id = arguments
            .get("tabId")
            .and_then(Value::as_str)
            .ok_or("MISSING_ARGUMENT")?;
        let (tab, manual_takeover) = {
            let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
            let tab = space.tabs.get(tab_id).cloned().ok_or("ACCESS_DENIED")?;
            (tab, space.manual_takeover)
        };
        if manual_takeover {
            return Err("CONTROL_NOT_GRANTED".into());
        }
        let text = serde_json::to_string(&tab).map_err(|error| error.to_string())?;
        return Ok(json!({"content":[{"type":"text","text":text}],"structuredContent":tab}));
    }

    // 只读工具不再强行锁管浏览器或因用户接管而拒绝观察。
    if !is_read_only_tool(name) {
        let activity = host
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .begin_agent_activity(session_id)?;
        super::host::publish_activity(
            app,
            &host,
            &super::host::BrowserSpaceSnapshot::from(&activity),
        )?;
        if let Err(error) =
            super::native_glass::synchronize_session_wait(app, &host, session_id).await
        {
            let _ = host.cancel_turn_work(session_id);
            if let Some(space) = host
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .spaces
                .get(session_id)
                .cloned()
            {
                let _ = super::host::publish_activity(
                    app,
                    &host,
                    &super::host::BrowserSpaceSnapshot::from(&space),
                );
            }
            return Err(error);
        }
    }

    super::data::ensure_partition_available(&host, session_id)?;

    if !is_read_only_tool(name)
        && !matches!(
            name,
            "browser_open" | "browser_set_visibility" | "browser_select_tab"
        )
    {
        let tab_id = arguments
            .get("tabId")
            .and_then(Value::as_str)
            .ok_or("MISSING_ARGUMENT")?;
        host.runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .assert_agent_control(session_id, tab_id)?;
    }

    let before = if name == "browser_open" || super::outcome::action_kind(name).is_none() {
        None
    } else {
        Some(super::outcome::capture(app, &host, session_id, arguments.get("tabId").and_then(Value::as_str).unwrap_or(""), arguments.get("selector").and_then(Value::as_str), expectation.as_ref()).await?)
    };
    let is_local_preview = matches!(name, "browser_navigate" | "browser_click")
        && host
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .spaces
            .get(session_id)
            .and_then(|space| space.tabs.get(arguments["tabId"].as_str().unwrap_or("")))
            .is_some_and(|tab| tab.local_preview.is_some());

    let result = match name {
        "browser_capabilities" => {
            let definitions = permitted_definitions(app).await?;
            let names: Vec<_> = definitions["tools"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|tool| tool["name"].as_str())
                .collect();
            Ok(json!({
                "content":[{"type":"text","text":"浏览器自动化由内置 agent-browser（原生 CDP）驱动；工具仅作用于当前会话；人工接管开启时拒绝写操作，关闭后恢复；高风险动作需当次审批。"}],
                "structuredContent":{"tools":names,"generation":endpoint.generation,"imageCapable":endpoint.image_capable,"engine":"agent-browser-cdp"}
            }))
        }
        "browser_select_tab" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let tab = host
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .spaces
                .get(session_id)
                .and_then(|space| space.tabs.get(tab_id))
                .cloned()
                .ok_or("ACCESS_DENIED")?;
            host.runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .popups
                .select(session_id, tab_id);
            tauri::Emitter::emit(
                app,
                "aaw://browser-select",
                json!({"sessionId":session_id,"tabId":tab_id}),
            )
            .map_err(|error| error.to_string())?;
            Ok(json!({"content":[{"type":"text","text":tab_id}],"structuredContent":tab}))
        }
        "browser_close_tab" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            if let Ok(webview) = find_webview(app, &host, session_id, tab_id) {
                let _ = webview.close();
            }
            host.labels
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .remove(&format!("{session_id}::{tab_id}"));
            host.remove_cdp_target_id(session_id, tab_id);
            super::agent_browser::invalidate_pin(session_id);
            let tab = host
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .close_tab(session_id, tab_id)?;
            for approval in host
                .approvals
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .records
                .values_mut()
            {
                if approval.session_id == session_id
                    && approval.tab_id == tab_id
                    && matches!(approval.status.as_str(), "pending" | "approved")
                {
                    approval.status = "invalidated".into();
                }
            }
            let text = serde_json::to_string(&tab).map_err(|error| error.to_string())?;
            Ok(json!({"content":[{"type":"text","text":text}],"structuredContent":tab}))
        }
        "browser_back" | "browser_forward" | "browser_reload" | "browser_stop" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let webview = find_webview(app, &host, session_id, tab_id)?;
            match name {
                "browser_back" => super::host::navigate_history(&webview, true).await?,
                "browser_forward" => super::host::navigate_history(&webview, false).await?,
                "browser_reload" => super::host::reload_view(&host,session_id,tab_id,&webview)?,
                _ => {
                    let _ =
                        super::evidence::call_cdp(&webview, "Page.stopLoading", json!({})).await;
                    if let Ok(mut runtime) = host.runtime.lock()
                        && let Some(tab) = runtime
                            .spaces
                            .get_mut(session_id)
                            .and_then(|space| space.tabs.get_mut(tab_id))
                    {
                        tab.navigation.is_loading = false;
                    }
                }
            }
            let tab = host
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .spaces
                .get(session_id)
                .and_then(|space| space.tabs.get(tab_id))
                .cloned()
                .ok_or("ACCESS_DENIED")?;
            let text = serde_json::to_string(&tab).map_err(|error| error.to_string())?;
            Ok(json!({"content":[{"type":"text","text":text}],"structuredContent":tab}))
        }
        "browser_open" => {
            let url = arguments
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("about:blank");
            let target: tauri::Url = url.trim().parse().map_err(|_| "INVALID_URL")?;
            let tab = if target.scheme() == "file" {
                ensure_tool_enabled(&disabled, "browser_open")?;
                #[cfg(windows)]
                {
                    open_agent_preview(
                        app,
                        &host,
                        endpoint,
                        session_id,
                        None,
                        target,
                        arguments["approvalId"].as_str(),
                    )
                    .await?
                }
                #[cfg(not(windows))]
                {
                    return Err("LOCAL_PREVIEW_UNSUPPORTED".into());
                }
            } else {
                open_agent_tab(app, &host, session_id, url).await?
            };
            Ok(json!({
                "content": [{"type": "text", "text": serde_json::to_string(&tab).map_err(|error| error.to_string())?}],
                "structuredContent": tab
            }))
        }
        "browser_list_tabs" => {
            let runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            let space = runtime.spaces.get(session_id).ok_or("SESSION_NOT_FOUND")?;
            let tabs: Vec<_> = space.tabs.values().cloned().collect();
            Ok(json!({
                "content": [{"type": "text", "text": serde_json::to_string(&tabs).map_err(|error| error.to_string())?}],
                "structuredContent": {"tabs": tabs,"activeTabId":runtime.popups.selected(session_id)}
            }))
        }
        "browser_dialogs" => {
            let dialogs: Vec<_> = host
                .dialogs
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .records
                .values()
                .filter(|dialog| dialog.session_id == session_id && dialog.status == "pending")
                .cloned()
                .collect();
            let text = serde_json::to_string(&dialogs).map_err(|error| error.to_string())?;
            Ok(
                json!({"content":[{"type":"text","text":text}],"structuredContent":{"dialogs":dialogs}}),
            )
        }
        "browser_handle_dialog" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let dialog_id = arguments
                .get("dialogId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let accept = arguments
                .get("accept")
                .and_then(Value::as_bool)
                .ok_or("MISSING_ARGUMENT")?;
            let prompt_text = arguments
                .get("promptText")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let record = super::host::decide_dialog_for(
                app,
                &host,
                session_id,
                tab_id,
                dialog_id,
                accept,
                prompt_text,
            )
            .await?;
            let text = serde_json::to_string(&record).map_err(|error| error.to_string())?;
            Ok(json!({"content":[{"type":"text","text":text}],"structuredContent":record}))
        }
        "browser_navigate" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let url = arguments
                .get("url")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let target: tauri::Url = url.trim().parse().map_err(|_| "INVALID_URL")?;
            let tab = if target.scheme() == "file" {
                #[cfg(windows)]
                {
                    open_agent_preview(
                        app,
                        &host,
                        endpoint,
                        session_id,
                        Some(tab_id),
                        target,
                        arguments["approvalId"].as_str(),
                    )
                    .await?
                }
                #[cfg(not(windows))]
                {
                    return Err("LOCAL_PREVIEW_UNSUPPORTED".into());
                }
            } else if is_local_preview && matches!(target.scheme(), "http" | "https") {
                ensure_tool_enabled(&disabled, "browser_open")?;
                open_agent_tab(app, &host, session_id, url).await?
            } else {
                super::host::validate_navigation_target(target.as_str())?;
                if let Ok((port, target_id)) =
                    resolve_cdp_target(app, &host, session_id, tab_id).await
                {
                    super::agent_browser::exec_on_target(
                        Some(app),
                        session_id,
                        port,
                        &target_id,
                        &[],
                        &["open".into(), target.as_str().to_owned()],
                    )
                    .await?;
                } else {
                    find_webview(app, &host, session_id, tab_id)?
                        .navigate(target)
                        .map_err(|error| error.to_string())?;
                }
                host.runtime
                    .lock()
                    .map_err(|_| "BROWSER_LOCK_FAILED")?
                    .spaces
                    .get(session_id)
                    .and_then(|space| space.tabs.get(tab_id))
                    .cloned()
                    .ok_or("ACCESS_DENIED")?
            };
            Ok(json!({
                "content": [{"type": "text", "text": serde_json::to_string(&tab).map_err(|error| error.to_string())?}],
                "structuredContent": tab
            }))
        }
        "browser_snapshot" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let max_chars = arguments
                .get("maxChars")
                .and_then(Value::as_u64)
                .unwrap_or(12_000)
                .clamp(1_000, 60_000);
            let global_args = vec!["--max-output".into(), max_chars.to_string()];
            let mut cmd_args = vec!["snapshot".into(), "-i".into(), "-c".into()];
            if let Some(sel) = arguments.get("selector").and_then(Value::as_str) {
                cmd_args.push("-s".into());
                cmd_args.push(sel.to_owned());
            }
            if let Some(depth) = arguments.get("depth").and_then(Value::as_u64) {
                cmd_args.push("-d".into());
                cmd_args.push(depth.clamp(1, 20).to_string());
            }
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &global_args,
                &cmd_args,
            )
            .await?;
            let origin = data.get("origin").and_then(Value::as_str).unwrap_or("");
            let ref_count = data
                .get("refs")
                .and_then(Value::as_object)
                .map(|m| m.len())
                .unwrap_or(0);
            let text = data
                .get("snapshot")
                .and_then(Value::as_str)
                .map(|tree| format!("URL: {origin}\n{tree}"))
                .unwrap_or_else(|| data.to_string());
            // 不再在 structuredContent 重复塞整份 snapshot/refs/lifecycle，减少 60%+ 上下文体积。
            Ok(json!({
                "content": [{"type": "text", "text": text}],
                "structuredContent": {"origin": origin, "refCount": ref_count}
            }))
        }
        "browser_locate" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let selector = super::agent_browser::normalize_selector(
                arguments
                    .get("selector")
                    .and_then(Value::as_str)
                    .ok_or("MISSING_ARGUMENT")?,
            );
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["get".into(), "box".into(), selector],
            )
            .await?;
            let text = data.to_string();
            Ok(json!({"content":[{"type":"text","text":text}],"structuredContent":data}))
        }
        "browser_select" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let selector = super::agent_browser::normalize_selector(
                arguments
                    .get("selector")
                    .and_then(Value::as_str)
                    .ok_or("MISSING_ARGUMENT")?,
            );
            let value = arguments
                .get("value")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["select".into(), "--".into(), selector, value.to_owned()],
            )
            .await?;
            super::host::refresh_tab_memory(app, session_id, tab_id);
            let text = data.to_string();
            Ok(json!({
                "content": [{"type": "text", "text": text}],
                "structuredContent": {"action": name, "result": data}
            }))
        }
        "browser_frame" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let selector = arguments
                .get("selector")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["frame".into(), selector.to_owned()],
            )
            .await?;
            let text = data.to_string();
            Ok(json!({
                "content": [{"type": "text", "text": text}],
                "structuredContent": {"action": name, "result": data}
            }))
        }
        "browser_get_text" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let selector = arguments
                .get("selector")
                .and_then(Value::as_str)
                .map(super::agent_browser::normalize_selector)
                .unwrap_or_else(|| "body".into());
            let max_chars = arguments
                .get("maxChars")
                .and_then(Value::as_u64)
                .unwrap_or(8_000)
                .clamp(200, 60_000);
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &["--max-output".into(), max_chars.to_string()],
                &["get".into(), "text".into(), selector],
            )
            .await?;
            let text = data
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            Ok(json!({
                "content": [{"type": "text", "text": text}],
                "structuredContent": {"text": text}
            }))
        }
        "browser_click" | "browser_fill" | "browser_press" | "browser_scroll" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let cmd_args: Vec<String> = match name {
                "browser_click" => {
                    let selector = super::agent_browser::normalize_selector(
                        arguments
                            .get("selector")
                            .and_then(Value::as_str)
                            .ok_or("MISSING_ARGUMENT")?,
                    );
                    vec!["click".into(), "--".into(), selector]
                }
                "browser_fill" => {
                    let selector = super::agent_browser::normalize_selector(
                        arguments
                            .get("selector")
                            .and_then(Value::as_str)
                            .ok_or("MISSING_ARGUMENT")?,
                    );
                    let value = arguments.get("value").and_then(Value::as_str).unwrap_or("");
                    vec!["fill".into(), selector, "--".into(), value.to_owned()]
                }
                "browser_press" => {
                    let key = arguments
                        .get("key")
                        .and_then(Value::as_str)
                        .ok_or("MISSING_ARGUMENT")?;
                    vec!["press".into(), "--".into(), key.to_owned()]
                }
                _ => {
                    let dx = arguments
                        .get("deltaX")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    let dy = arguments
                        .get("deltaY")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    vec![
                        "mouse".into(),
                        "wheel".into(),
                        (dy.round() as i64).to_string(),
                        (dx.round() as i64).to_string(),
                    ]
                }
            };
            let observe = arguments
                .get("observe")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let global_args: Vec<String> = if observe {
                vec!["--observe".into()]
            } else {
                Vec::new()
            };
            #[cfg(windows)]
            // 已显示的 WebView 已能投递输入，不为每次点击增加主线程往返。
            let _background = if matches!(name, "browser_click" | "browser_press")
                && !super::native_glass::visible_for(session_id, tab_id)
            {
                super::webview2::background_input(super::host::find_webview(
                    app, &host, session_id, tab_id,
                )?)
                .await?
            } else {
                None
            };
            let popup = if matches!(name, "browser_click" | "browser_press") {
                super::popup::begin(&host, session_id, tab_id, name)?
            } else {
                None
            };
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &global_args,
                &cmd_args,
            )
            .await?;
            super::host::refresh_tab_memory(app, session_id, tab_id);
            let mut reply = json!({"action":name,"result":data});
            let mut text = data.to_string();
            if let Some(action) = popup {
                action.finish(&mut reply).await?;
                let mut details = serde_json::Map::new();
                for field in ["openedTabs", "blockedPopups", "failedPopups"] {
                    if let Some(rows) = reply.get(field) {
                        details.insert(field.into(), rows.clone());
                    }
                }
                if !details.is_empty() {
                    details.insert("operationId".into(), reply["operationId"].clone());
                    text.push('\n');
                    text.push_str(&Value::Object(details).to_string());
                }
            }
            Ok(json!({"content":[{"type":"text","text":text}],"structuredContent":reply}))
        }
        "browser_wait" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let target_arg = if let Some(sel) = arguments.get("selector").and_then(Value::as_str) {
                super::agent_browser::normalize_selector(sel)
            } else {
                let ms = arguments
                    .get("timeoutMs")
                    .and_then(Value::as_f64)
                    .unwrap_or(1000.0);
                if !ms.is_finite() || ms < 0.0 || ms > 30_000.0 {
                    return Err("WAIT_BUDGET_EXCEEDED".into());
                }
                (ms.round() as u64).to_string()
            };
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["wait".into(), target_arg],
            )
            .await?;
            super::host::refresh_tab_memory(app, session_id, tab_id);
            let text = data.to_string();
            Ok(json!({"content":[{"type":"text","text":text}],"structuredContent":data}))
        }
        "browser_submit" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let selector = super::agent_browser::normalize_selector(
                arguments
                    .get("selector")
                    .and_then(Value::as_str)
                    .ok_or("MISSING_ARGUMENT")?,
            );
            let generation = host
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .spaces
                .get(session_id)
                .and_then(|space| space.tabs.get(tab_id))
                .map(|tab| tab.generation)
                .ok_or("ACCESS_DENIED")?;
            let approval_id = match arguments.get("approvalId").and_then(Value::as_str) {
                Some(id) => id.to_owned(),
                None => {
                    let approval = {
                        let mut approvals =
                            host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
                        super::security::require_approval(
                            &mut approvals,
                            session_id,
                            tab_id,
                            "submit",
                            generation,
                        )?
                    };
                    let approval_id = approval.approval_id.clone();
                    let _ = tauri::Emitter::emit(app, "aaw://browser-approval", approval);
                    super::security::wait_for_approval(
                        &host.approvals,
                        &approval_id,
                        super::security::APPROVAL_WAIT_TIMEOUT,
                    )
                    .await?;
                    approval_id
                }
            };
            {
                let approvals = host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
                let approval = super::security::validate_approval(
                    &approvals,
                    &approval_id,
                    session_id,
                    tab_id,
                    generation,
                )?;
                if approval.action != "submit" {
                    return Err("APPROVAL_INVALIDATED".into());
                }
            }
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["click".into(), selector],
            )
            .await?;
            super::security::consume_approval(
                &mut *host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?,
                &approval_id,
            )?;
            super::host::refresh_tab_memory(app, session_id, tab_id);
            let text = data.to_string();
            Ok(json!({
                "content": [{"type": "text", "text": text}],
                "structuredContent": {"action": "submit", "approvalId": approval_id, "result": data}
            }))
        }
        "browser_screenshot" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let include_image = arguments
                .get("includeImage")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let quality = arguments
                .get("quality")
                .and_then(Value::as_u64)
                .unwrap_or(70)
                .clamp(20, 95);
            let (evidence, mime_type) = if let Ok((port, target_id)) =
                resolve_cdp_target(app, &host, session_id, tab_id).await
            {
                let (root, artifact_id, out_path) =
                    super::evidence::prepare_screenshot_target(app, session_id, "jpg").await?;
                super::agent_browser::exec_on_target(
                    Some(app),
                    session_id,
                    port,
                    &target_id,
                    &[
                        "--screenshot-format".into(),
                        "jpeg".into(),
                        "--screenshot-quality".into(),
                        quality.to_string(),
                    ],
                    &["screenshot".into(), out_path.to_string_lossy().into_owned()],
                )
                .await?;
                let rec = super::evidence::commit_external_screenshot(
                    &root,
                    artifact_id,
                    session_id,
                    tab_id,
                    out_path,
                )
                .await?;
                (rec, "image/jpeg")
            } else {
                (
                    super::evidence::capture_screenshot(app, session_id, tab_id).await?,
                    "image/png",
                )
            };
            let mut content = Vec::new();
            let send_image = endpoint.image_capable && include_image;
            if send_image {
                let bytes = tokio::fs::read(&evidence.path)
                    .await
                    .map_err(|error| error.to_string())?;
                let image =
                    base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
                content.push(json!({"type":"image","data":image,"mimeType":mime_type}));
            }
            content.push(json!({"type":"text","text":if send_image {
                format!("截图已保存：{}（{} bytes，{}）", evidence.artifact_id, evidence.byte_length, mime_type)
            } else {
                format!("截图已保存：{}（{} bytes，未内联图片）", evidence.artifact_id, evidence.byte_length)
            }}));
            Ok(json!({
                "content": content,
                "structuredContent": {"evidence": evidence, "imageRead": send_image}
            }))
        }
        "browser_set_visibility" => {
            let visible = arguments
                .get("visible")
                .and_then(Value::as_bool)
                .ok_or("MISSING_ARGUMENT")?;
            tauri::Emitter::emit(
                app,
                "aaw://browser-visibility",
                json!({"sessionId":session_id,"visible":visible}),
            )
            .map_err(|error| error.to_string())?;
            Ok(json!({
                "content": [{"type": "text", "text": if visible { "显示浏览器面板" } else { "隐藏浏览器面板" }}],
                "structuredContent": {"sessionId": session_id, "visible": visible}
            }))
        }
        "browser_diagnostics" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let errors = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["errors".into()],
            )
            .await
            .unwrap_or_else(|_| json!([]));
            let console = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["console".into()],
            )
            .await
            .unwrap_or_else(|_| json!([]));
            let (events, loss) = {
                let rt = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
                (
                    json!(rt.popups.events(session_id, tab_id)),
                    rt.popups.loss(session_id),
                )
            };
            let payload = json!({ "errors": errors, "console": console,"popupEvents":events,"popupLogLoss":loss });
            let text = payload.to_string();
            Ok(json!({"content":[{"type":"text","text":text}],"structuredContent":payload}))
        }
        "browser_execute_script" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let script = arguments
                .get("script")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            super::security::validate_restricted_script(script)?;
            let generation = host
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .spaces
                .get(session_id)
                .and_then(|space| space.tabs.get(tab_id))
                .map(|tab| tab.generation)
                .ok_or("ACCESS_DENIED")?;
            let digest = sha2::Sha256::digest(script.as_bytes());
            let action = format!("script:{digest:x}");
            let approval_id = if let Some(id) = arguments.get("approvalId").and_then(Value::as_str)
            {
                id.to_owned()
            } else {
                let approval = {
                    let mut approvals = host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
                    super::security::require_approval(
                        &mut approvals,
                        session_id,
                        tab_id,
                        &action,
                        generation,
                    )?
                };
                let approval_id = approval.approval_id.clone();
                tauri::Emitter::emit(app, "aaw://browser-approval", approval)
                    .map_err(|error| error.to_string())?;
                super::security::wait_for_approval(
                    &host.approvals,
                    &approval_id,
                    super::security::APPROVAL_WAIT_TIMEOUT,
                )
                .await?;
                approval_id
            };
            {
                let approvals = host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
                let approval = super::security::validate_approval(
                    &approvals,
                    &approval_id,
                    session_id,
                    tab_id,
                    generation,
                )?;
                if approval.action != action {
                    return Err("APPROVAL_INVALIDATED".into());
                }
            }
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let wrapped = super::agent_browser::wrap_eval_script(script);
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["eval".into(), wrapped],
            )
            .await?;
            super::security::consume_approval(
                &mut *host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?,
                &approval_id,
            )?;
            super::host::refresh_tab_memory(app, session_id, tab_id);
            let text = data.to_string();
            Ok(json!({
                "content": [{"type": "text", "text": text}],
                "structuredContent": {"result": data, "restricted": true}
            }))
        }
        "browser_upload" => {
            let tab_id = arguments
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let selector = super::agent_browser::normalize_selector(
                arguments
                    .get("selector")
                    .and_then(Value::as_str)
                    .ok_or("MISSING_ARGUMENT")?,
            );
            let path = arguments
                .get("path")
                .and_then(Value::as_str)
                .ok_or("MISSING_ARGUMENT")?;
            let generation = host
                .runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .spaces
                .get(session_id)
                .and_then(|space| space.tabs.get(tab_id))
                .map(|tab| tab.generation)
                .ok_or("ACCESS_DENIED")?;
            let action = format!("upload:{path}");
            let approval_id = if let Some(id) = arguments.get("approvalId").and_then(Value::as_str)
            {
                id.to_owned()
            } else {
                let approval = {
                    let mut approvals = host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
                    super::security::require_approval(
                        &mut approvals,
                        session_id,
                        tab_id,
                        &action,
                        generation,
                    )?
                };
                let approval_id = approval.approval_id.clone();
                tauri::Emitter::emit(app, "aaw://browser-approval", approval)
                    .map_err(|error| error.to_string())?;
                super::security::wait_for_approval(
                    &host.approvals,
                    &approval_id,
                    super::security::APPROVAL_WAIT_TIMEOUT,
                )
                .await?;
                approval_id
            };
            {
                let approvals = host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
                let approval = super::security::validate_approval(
                    &approvals,
                    &approval_id,
                    session_id,
                    tab_id,
                    generation,
                )?;
                if approval.action != action {
                    return Err("APPROVAL_INVALIDATED".into());
                }
            }
            let metadata = tokio::fs::metadata(path)
                .await
                .map_err(|error| error.to_string())?;
            if !metadata.is_file() {
                return Err("FILE_NOT_ALLOWED".into());
            }
            let (port, target_id) = resolve_cdp_target(app, &host, session_id, tab_id).await?;
            let data = super::agent_browser::exec_on_target(
                Some(app),
                session_id,
                port,
                &target_id,
                &[],
                &["upload".into(), "--".into(), selector, path.to_owned()],
            )
            .await?;
            super::security::consume_approval(
                &mut *host.approvals.lock().map_err(|_| "BROWSER_LOCK_FAILED")?,
                &approval_id,
            )?;
            super::host::refresh_tab_memory(app, session_id, tab_id);
            Ok(json!({
                "content": [{"type": "text", "text": "文件已绑定到上传控件"}],
                "structuredContent": {"status": "completed", "path": path, "result": data}
            }))
        }
        _ => Err("TOOL_NOT_SUPPORTED".into()),
    };
    match before {
        Some(before) => super::outcome::finalize_tool_result(app, &host, name, &arguments, expectation, before, session_id, result).await,
        None => result,
    }
}

pub(crate) async fn evaluate(webview: &tauri::Webview, script: &str) -> Result<String, String> {
    let source = serde_json::to_string(script).map_err(|error| error.to_string())?;
    let expression = format!(
        "(async()=>{{const value=await (0,eval)({source});return value===undefined?'null':JSON.stringify(value)}})()"
    );
    let response = super::evidence::call_cdp(
        webview,
        "Runtime.evaluate",
        json!({"expression":expression,"awaitPromise":true,"returnByValue":true,"userGesture":true}),
    )
    .await?;
    if response.get("exceptionDetails").is_some() {
        return Err("EVALUATION_FAILED".into());
    }
    response
        .pointer("/result/value")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| "EVALUATION_FAILED".into())
}
