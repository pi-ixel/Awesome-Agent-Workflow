//! 应用给 Agent 的工具（MCP）：看板、Supervisor 等插件把自己的工具交给会话用。
//!
//! 工具写在前端（说明、参数和实现放在一起），这里只做传输：
//! - 应用运行期间共用一个本机端口；每领一次令牌就登记一组工具，令牌对应什么由前端记着；
//! - 收到 `tools/call` 时把调用连同令牌发给主窗口（`aaw://agent-tool-call`），
//!   等前端执行完用 `agent_tools_reply` 交回结果，再回给 Agent。
use crate::browser::mcp::{bearer_token, negotiate_protocol_version, random_id, read_http_request};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, oneshot};

const CALL_EVENT: &str = "aaw://agent-tool-call";
/// Agent 读过某个令牌的工具清单：给工具的插件据此知道 Agent 手里真的有工具。
const LISTED_EVENT: &str = "aaw://agent-tools-listed";
/// 多数 Agent 等一次工具调用最多 60 秒，要赶在它放弃之前说明原因。
const CALL_TIMEOUT: Duration = Duration::from_secs(50);
const FALLBACK_PROTOCOL_VERSION: &str = "2025-06-18";

/// 一个 MCP 服务：名字、说明和它的工具（`tools/list` 的原样内容）。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSet {
    name: String,
    instructions: String,
    tools: Vec<Value>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentToolsEndpoint {
    pub name: String,
    pub url: String,
    pub token: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ToolCall {
    call_id: String,
    token: String,
    name: String,
    arguments: Value,
}

struct Reply {
    text: String,
    is_error: bool,
}

#[derive(Default)]
struct Inner {
    url: Mutex<Option<String>>,
    tokens: Mutex<HashMap<String, Arc<ToolSet>>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
}

#[derive(Default)]
pub struct AgentToolsHost(Arc<Inner>);

impl AgentToolsHost {
    pub(crate) async fn registered_url(&self, token: &str) -> Option<String> {
        if !self.0.tokens.lock().await.contains_key(token) {
            return None;
        }
        self.0.url.lock().await.clone()
    }
}

/// 登记一组工具并领取令牌（首次调用时启动本机端点）。
#[tauri::command]
pub async fn agent_tools_bind(
    app: AppHandle,
    state: State<'_, AgentToolsHost>,
    set: ToolSet,
) -> Result<AgentToolsEndpoint, String> {
    let inner = state.0.clone();
    let url = {
        let mut url = inner.url.lock().await;
        match url.as_ref() {
            Some(current) => current.clone(),
            None => {
                let listener = TcpListener::bind("127.0.0.1:0")
                    .await
                    .map_err(|error| error.to_string())?;
                let port = listener
                    .local_addr()
                    .map_err(|error| error.to_string())?
                    .port();
                let shared = inner.clone();
                tokio::spawn(async move {
                    while let Ok((stream, _)) = listener.accept().await {
                        let shared = shared.clone();
                        let app = app.clone();
                        tokio::spawn(async move {
                            let _ = serve(stream, &shared, &app).await;
                        });
                    }
                });
                let created = format!("http://127.0.0.1:{port}/mcp");
                *url = Some(created.clone());
                created
            }
        }
    };
    let token = random_id(32)?;
    let name = set.name.clone();
    inner
        .tokens
        .lock()
        .await
        .insert(token.clone(), Arc::new(set));
    Ok(AgentToolsEndpoint { name, url, token })
}

/// 不再使用时收回令牌。
#[tauri::command]
pub async fn agent_tools_unbind(
    state: State<'_, AgentToolsHost>,
    token: String,
) -> Result<(), String> {
    state.0.tokens.lock().await.remove(&token);
    Ok(())
}

/// 前端交回一次工具调用的结果。
#[tauri::command]
pub async fn agent_tools_reply(
    state: State<'_, AgentToolsHost>,
    call_id: String,
    text: String,
    is_error: bool,
) -> Result<(), String> {
    if let Some(sender) = state.0.pending.lock().await.remove(&call_id) {
        let _ = sender.send(Reply { text, is_error });
    }
    Ok(())
}

async fn serve(mut stream: TcpStream, inner: &Inner, app: &AppHandle) -> Result<(), String> {
    let Some((headers, body)) = read_http_request(&mut stream).await? else {
        return Ok(());
    };
    let token = bearer_token(&headers);
    let set = match token.as_ref() {
        Some(token) => inner.tokens.lock().await.get(token).cloned(),
        None => None,
    };
    let request: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    if set.is_some() && request["method"] == "tools/list" {
        let _ = app.emit(LISTED_EVENT, &token);
    }
    let response = match set {
        None => unauthorized(&request),
        Some(set) => match respond(&request, &set) {
            Step::Reply(reply) => reply,
            Step::Call {
                id,
                name,
                arguments,
            } => {
                let token = token.unwrap_or_default();
                Some(call(inner, app, id, token, name, arguments).await)
            }
        },
    };
    let reply = match response {
        Some(body) => {
            let body = body.to_string();
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
        }
        // 通知没有 id，按 Streamable HTTP 约定回 202、不带正文
        None => "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
    };
    stream
        .write_all(reply.as_bytes())
        .await
        .map_err(|error| error.to_string())
}

/// 把工具调用交给前端执行，等结果（超时按出错回给 Agent）。
async fn call(
    inner: &Inner,
    app: &AppHandle,
    id: Value,
    token: String,
    name: String,
    arguments: Value,
) -> Value {
    let call_id = match random_id(16) {
        Ok(call_id) => call_id,
        Err(error) => return rpc_error(id, -32603, &error),
    };
    let (sender, receiver) = oneshot::channel();
    inner.pending.lock().await.insert(call_id.clone(), sender);
    let event = ToolCall {
        call_id: call_id.clone(),
        token,
        name,
        arguments,
    };
    if app.emit(CALL_EVENT, event).is_err() {
        inner.pending.lock().await.remove(&call_id);
        return tool_result(id, "工具当前不可用", true);
    }
    match tokio::time::timeout(CALL_TIMEOUT, receiver).await {
        Ok(Ok(reply)) => tool_result(id, &reply.text, reply.is_error),
        _ => {
            inner.pending.lock().await.remove(&call_id);
            tool_result(id, "等得太久，这次没有结果", true)
        }
    }
}

/// 令牌失效。带上请求的编号，Agent 才读得出原因；编号写空它只会报解析失败。
fn unauthorized(request: &Value) -> Option<Value> {
    let id = request.get("id")?.clone();
    Some(rpc_error(
        id,
        -32001,
        "工具连接已经失效，请让用户重新打开这段对话再试",
    ))
}

enum Step {
    /// 直接回复（通知为 None）。
    Reply(Option<Value>),
    /// 要前端执行的工具调用。
    Call {
        id: Value,
        name: String,
        arguments: Value,
    },
}

/// 处理一条 JSON-RPC 消息。
fn respond(request: &Value, set: &ToolSet) -> Step {
    let Some(id) = request.get("id").cloned() else {
        return Step::Reply(None);
    };
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let result = match method {
        "initialize" => {
            let requested = request
                .pointer("/params/protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("");
            json!({
                "protocolVersion": negotiate_protocol_version(requested)
                    .unwrap_or_else(|_| FALLBACK_PROTOCOL_VERSION.into()),
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": set.name, "version": "1.0"},
                "instructions": set.instructions,
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools": set.tools}),
        "tools/call" => {
            let name = request
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            if !set.tools.iter().any(|tool| tool["name"] == name) {
                return Step::Reply(Some(rpc_error(id, -32602, "UNKNOWN_TOOL")));
            }
            let arguments = request
                .pointer("/params/arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            return Step::Call {
                id,
                name: name.into(),
                arguments,
            };
        }
        _ => return Step::Reply(Some(rpc_error(id, -32601, "METHOD_NOT_SUPPORTED"))),
    };
    Step::Reply(Some(json!({"jsonrpc": "2.0", "id": id, "result": result})))
}

fn tool_result(id: Value, text: &str, is_error: bool) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": {
        "content": [{"type": "text", "text": text}],
        "isError": is_error,
    }})
}

fn rpc_error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set() -> ToolSet {
        serde_json::from_value(json!({
            "name": "aaw-test",
            "instructions": "说明",
            "tools": [{"name": "task_create", "inputSchema": {"type": "object"}}],
        }))
        .unwrap()
    }

    fn reply(request: Value) -> Value {
        match respond(&request, &set()) {
            Step::Reply(Some(reply)) => reply,
            _ => panic!("应直接回复"),
        }
    }

    #[test]
    fn describes_itself_and_lists_the_registered_tools() {
        let result = reply(json!({"jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"protocolVersion":"2025-03-26"}}));
        assert_eq!(result["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(result["result"]["instructions"], "说明");
        assert_eq!(result["result"]["serverInfo"]["name"], "aaw-test");
        let listed = reply(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
        assert_eq!(listed["result"]["tools"][0]["name"], "task_create");
    }

    #[test]
    fn an_expired_token_answers_with_the_request_id() {
        let error = unauthorized(&json!({"jsonrpc":"2.0","id":3,"method":"tools/call"})).unwrap();
        assert_eq!(error["id"], 3);
        assert_eq!(error["error"]["code"], -32001);
        assert!(unauthorized(&json!({"jsonrpc":"2.0","method":"notifications/initialized"})).is_none());
    }

    #[test]
    fn known_tool_calls_go_to_the_frontend() {
        match respond(
            &json!({"jsonrpc":"2.0","id":7,"method":"tools/call",
                "params":{"name":"task_create","arguments":{"title":"写周报"}}}),
            &set(),
        ) {
            Step::Call {
                id,
                name,
                arguments,
            } => {
                assert_eq!(id, 7);
                assert_eq!(name, "task_create");
                assert_eq!(arguments["title"], "写周报");
            }
            Step::Reply(_) => panic!("应交给前端"),
        }
        let unknown = reply(json!({"jsonrpc":"2.0","id":9,"method":"tools/call",
            "params":{"name":"other"}}));
        assert_eq!(unknown["error"]["code"], -32602);
    }

    #[test]
    fn notifications_get_no_reply() {
        assert!(matches!(
            respond(
                &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
                &set()
            ),
            Step::Reply(None)
        ));
    }

    #[test]
    fn tool_results_carry_error_flag() {
        let result = tool_result(json!(3), "没有关联任务", true);
        assert_eq!(result["result"]["isError"], true);
        assert_eq!(result["result"]["content"][0]["text"], "没有关联任务");
    }
}
