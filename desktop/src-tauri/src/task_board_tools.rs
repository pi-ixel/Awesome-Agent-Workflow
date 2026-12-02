//! 任务看板 MCP：AAW 会话里的 Agent 通过它查看、更新关联的任务，或帮用户记待办。
//!
//! 任务数据在前端（任务看板插件），这里只做传输：
//! - 应用运行期间共用一个本机端口；每个会话附加工具各领一个令牌，令牌对应哪个会话由前端记着；
//! - 收到 `tools/call` 时把调用连同令牌发给主窗口（`aaw://task-board-tool-call`），
//!   等前端执行完用 `task_board_tools_reply` 交回结果，再回给 Agent。
use crate::browser::mcp::{bearer_token, negotiate_protocol_version, random_id, read_http_request};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, oneshot};

const SERVER_NAME: &str = "aaw-task-board";
const CALL_EVENT: &str = "aaw://task-board-tool-call";
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const FALLBACK_PROTOCOL_VERSION: &str = "2025-06-18";
const INSTRUCTIONS: &str = "本会话可以使用用户的任务看板。会话关联了任务时，用 task_view 查看任务，用 task_update_notes 记下进展或结论，用 task_set_dates 排期，做完时用 task_complete 写完成说明。用户让你记一件待办时用 task_create。";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskBoardToolsEndpoint {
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
    tokens: Mutex<HashSet<String>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
}

#[derive(Default)]
pub struct TaskBoardToolsHost(Arc<Inner>);

/// 为一个会话领取令牌（首次调用时启动本机端点）。
#[tauri::command]
pub async fn task_board_tools_bind(
    app: AppHandle,
    state: State<'_, TaskBoardToolsHost>,
) -> Result<TaskBoardToolsEndpoint, String> {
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
    inner.tokens.lock().await.insert(token.clone());
    Ok(TaskBoardToolsEndpoint {
        name: SERVER_NAME.into(),
        url,
        token,
    })
}

/// 会话关闭时收回令牌。
#[tauri::command]
pub async fn task_board_tools_unbind(
    state: State<'_, TaskBoardToolsHost>,
    token: String,
) -> Result<(), String> {
    state.0.tokens.lock().await.remove(&token);
    Ok(())
}

/// 前端交回一次工具调用的结果。
#[tauri::command]
pub async fn task_board_tools_reply(
    state: State<'_, TaskBoardToolsHost>,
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
    let authorized = match token.as_ref() {
        Some(token) => inner.tokens.lock().await.contains(token),
        None => false,
    };
    let request = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let response = if !authorized {
        Some(rpc_error(Value::Null, -32001, "UNAUTHORIZED"))
    } else {
        match respond(&request) {
            Step::Reply(reply) => reply,
            Step::Call {
                id,
                name,
                arguments,
            } => {
                let token = token.unwrap_or_default();
                Some(call(inner, app, id, token, name, arguments).await)
            }
        }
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
        return tool_result(id, "任务看板当前不可用", true);
    }
    match tokio::time::timeout(CALL_TIMEOUT, receiver).await {
        Ok(Ok(reply)) => tool_result(id, &reply.text, reply.is_error),
        _ => {
            inner.pending.lock().await.remove(&call_id);
            tool_result(id, "任务看板没有响应", true)
        }
    }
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
fn respond(request: &Value) -> Step {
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
                "serverInfo": {"name": SERVER_NAME, "version": "1.0"},
                "instructions": INSTRUCTIONS,
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools": tools()}),
        "tools/call" => {
            let name = request
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            if !tools().iter().any(|tool| tool["name"] == name) {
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

fn tools() -> Vec<Value> {
    vec![
        json!({
            "name": "task_view",
            "description": "查看本会话关联的任务：标题、状态、项目、日期和备注。会话没有关联任务时会说明。",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "task_update_notes",
            "description": "更新本会话关联任务的备注，用来记下进展、发现或结论。默认追加一段，mode 为 replace 时整体改写。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "要写入的内容"},
                    "mode": {"type": "string", "enum": ["append", "replace"], "description": "append 追加（默认），replace 改写"},
                },
                "required": ["text"],
            },
        }),
        json!({
            "name": "task_set_dates",
            "description": "给本会话关联的任务排期：只给 dueDate 是截止日，再给 startDate 是一段日期；dueDate 留空即清除日期。日期用本地日期 YYYY-MM-DD。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "dueDate": {"type": "string", "description": "截止日 YYYY-MM-DD；留空清除日期"},
                    "startDate": {"type": "string", "description": "开始日 YYYY-MM-DD（可选，不晚于截止日）"},
                },
            },
        }),
        json!({
            "name": "task_complete",
            "description": "本会话关联的任务做完时调用：把完成说明追加到备注，任务移到「已完成」。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "summary": {"type": "string", "description": "完成说明：做了什么、结果在哪"},
                },
            },
        }),
        json!({
            "name": "task_create",
            "description": "帮用户在任务看板上记一条新的待办（放在「待办」列，归入本会话的项目）。用户让你记下、稍后再做的事情时使用。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "任务标题，一句话"},
                    "notes": {"type": "string", "description": "补充说明（可选）"},
                    "dueDate": {"type": "string", "description": "截止日 YYYY-MM-DD（可选）"},
                    "startDate": {"type": "string", "description": "开始日 YYYY-MM-DD（可选，需同时给截止日）"},
                },
                "required": ["title"],
            },
        }),
    ]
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

    fn reply(request: Value) -> Value {
        match respond(&request) {
            Step::Reply(Some(reply)) => reply,
            _ => panic!("应直接回复"),
        }
    }

    #[test]
    fn initialize_carries_instructions() {
        let result = reply(json!({"jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"protocolVersion":"2025-03-26"}}));
        assert_eq!(result["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(result["result"]["instructions"], INSTRUCTIONS);
    }

    #[test]
    fn lists_five_tools() {
        let list = reply(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
        let names: Vec<_> = list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(
            names,
            [
                "task_view",
                "task_update_notes",
                "task_set_dates",
                "task_complete",
                "task_create"
            ]
        );
    }

    #[test]
    fn known_tool_calls_go_to_the_frontend() {
        match respond(&json!({"jsonrpc":"2.0","id":7,"method":"tools/call",
            "params":{"name":"task_create","arguments":{"title":"写周报"}}}))
        {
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
        let unknown = reply(json!({"jsonrpc":"2.0","id":8,"method":"tools/call",
            "params":{"name":"other"}}));
        assert_eq!(unknown["error"]["code"], -32602);
    }

    #[test]
    fn notifications_get_no_reply() {
        assert!(matches!(
            respond(&json!({"jsonrpc":"2.0","method":"notifications/initialized"})),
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
