//! 任务看板与 Supervisor 的 MCP：AAW 会话里的 Agent 通过它查看、更新关联的任务，或帮用户记待办。
//!
//! 任务数据在前端（任务看板插件），这里只做传输：
//! - 应用运行期间共用一个本机端口；每个会话附加工具各领一个令牌，令牌对应哪个会话由前端记着；
//! - 收到 `tools/call` 时把调用连同令牌发给主窗口（`aaw://task-board-tool-call`），
//!   等前端执行完用 `task_board_tools_reply` 交回结果，再回给 Agent。
use crate::browser::mcp::{bearer_token, negotiate_protocol_version, random_id, read_http_request};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, oneshot};

const CALL_EVENT: &str = "aaw://task-board-tool-call";
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const FALLBACK_PROTOCOL_VERSION: &str = "2025-06-18";
const SESSION_INSTRUCTIONS: &str = "本会话可以使用用户的任务看板。会话关联了任务时，用 task_view 查看任务，用 task_update_notes 记下进展或结论，用 task_set_dates 排期，做完时用 task_complete 写完成说明。用户让你记一件待办时用 task_create。";
const BOARD_INSTRUCTIONS: &str = "你是用户的 Supervisor。用户交代一件要做的事时，先用 session_find 找有没有能接着用的旧会话，再用 follow_up_propose 整理成跟进项，等用户点「开始」后由程序执行，用户说了直接开始的传 start 整理好就开始；不要自己动手做。用户问做到哪了，先用 follow_up_list 读最新情况。用户问一段时间里做了什么，或要日报、周报，用 session_find 按时间找会话，再用 session_read 读内容。整理看板用 board_* 工具：查询、新建、更新、排期、移动任务，常规整理直接执行并简明汇报；禁止删除任务。这些工具之外会改变东西的操作，动手前先用 ledger_list 看用户允许过没有：允许过的用 ledger_record 登记后再做，没有的用 ledger_request_permission 申请并停下等回复。用户问你做过什么，用 ledger_list 查。用户要你到点自动做一件事时，用 schedule_save 建定时任务。";
const FOLLOW_UP_INSTRUCTIONS: &str = "本会话由 Supervisor 派发。有阶段性进展时用 follow_up_report 汇报一句（kind 为 progress）；需要用户决定时汇报问题（kind 为 question），然后停下；做完或做不下去时汇报结果和证据（kind 为 result）。";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ToolScope {
    Session,
    Board,
    FollowUp,
}

impl ToolScope {
    fn from_arg(scope: Option<&str>) -> Self {
        match scope {
            Some("board") => Self::Board,
            Some("followUp") => Self::FollowUp,
            _ => Self::Session,
        }
    }

    /// 会话里看到的 MCP 服务名；同一会话可以同时拿到看板和汇报工具，名字要分开。
    fn server_name(self) -> &'static str {
        match self {
            Self::Session | Self::Board => "aaw-task-board",
            Self::FollowUp => "aaw-supervisor",
        }
    }

    fn instructions(self) -> &'static str {
        match self {
            Self::Session => SESSION_INSTRUCTIONS,
            Self::Board => BOARD_INSTRUCTIONS,
            Self::FollowUp => FOLLOW_UP_INSTRUCTIONS,
        }
    }
}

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
    tokens: Mutex<HashMap<String, ToolScope>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
}

#[derive(Default)]
pub struct TaskBoardToolsHost(Arc<Inner>);

impl TaskBoardToolsHost {
    pub(crate) async fn registered_url(&self, token: &str) -> Option<String> {
        if !self.0.tokens.lock().await.contains_key(token) {
            return None;
        }
        self.0.url.lock().await.clone()
    }
}

/// 为一个会话领取令牌（首次调用时启动本机端点）。
#[tauri::command]
pub async fn task_board_tools_bind(
    app: AppHandle,
    state: State<'_, TaskBoardToolsHost>,
    scope: Option<String>,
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
    let scope = ToolScope::from_arg(scope.as_deref());
    inner.tokens.lock().await.insert(token.clone(), scope);
    Ok(TaskBoardToolsEndpoint {
        name: scope.server_name().into(),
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
    let scope = match token.as_ref() {
        Some(token) => inner.tokens.lock().await.get(token).copied(),
        None => None,
    };
    let request = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let response = match scope {
        None => Some(rpc_error(Value::Null, -32001, "UNAUTHORIZED")),
        Some(scope) => match respond(&request, scope) {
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
fn respond(request: &Value, scope: ToolScope) -> Step {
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
                "serverInfo": {"name": scope.server_name(), "version": "1.0"},
                "instructions": scope.instructions(),
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools": tools(scope)}),
        "tools/call" => {
            let name = request
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            if !tools(scope).iter().any(|tool| tool["name"] == name) {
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

fn tools(scope: ToolScope) -> Vec<Value> {
    match scope {
        ToolScope::Session => session_tools(),
        ToolScope::Board => [
            board_tools(),
            follow_up_tools(),
            schedule_tools(),
            ledger_tools(),
        ]
        .concat(),
        ToolScope::FollowUp => vec![report_tool()],
    }
}

fn session_tools() -> Vec<Value> {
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

fn board_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "board_list_tasks",
            "description": "按条件查询看板任务（含 id、标题、列、项目、日期、逾期标记与关联会话实时状态）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "column": {"type": "string", "enum": ["todo", "doing", "done", "open"], "description": "按列筛选；open 表示未完成（待办+进行中）"},
                    "project": {"type": "string", "description": "按项目名或路径筛选；传 none 表示仅看未挂项目的任务"},
                    "overdueOnly": {"type": "boolean", "description": "仅看已逾期的未完成任务"},
                    "dueFrom": {"type": "string", "description": "截止日起始 YYYY-MM-DD（含）"},
                    "dueTo": {"type": "string", "description": "截止日结束 YYYY-MM-DD（含）"},
                    "query": {"type": "string", "description": "标题或备注关键词"},
                },
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "board_get_task",
            "description": "按 taskId 查看单条任务的完整备注与关联会话列表。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": {"type": "string", "description": "任务 ID"},
                },
                "required": ["taskId"],
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "board_list_projects",
            "description": "列出桌面端已知项目（名称、路径、未完成任务数），用于给任务准确归类项目。",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "board_create_task",
            "description": "在看板上新建一条任务。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "任务标题，一句话"},
                    "notes": {"type": "string", "description": "补充说明（可选）"},
                    "project": {"type": "string", "description": "所属项目路径或名称；留空表示不挂项目"},
                    "column": {"type": "string", "enum": ["todo", "doing", "done"], "description": "目标列，默认 todo"},
                    "dueDate": {"type": "string", "description": "截止日 YYYY-MM-DD（可选）"},
                    "startDate": {"type": "string", "description": "开始日 YYYY-MM-DD（可选，需同时给截止日）"},
                },
                "required": ["title"],
            },
        }),
        json!({
            "name": "board_update_task",
            "description": "更新指定任务的标题、备注、所属项目或日期（未传字段保持不变；clearDates 为 true 时清除日期）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": {"type": "string", "description": "任务 ID"},
                    "title": {"type": "string", "description": "新标题"},
                    "notes": {"type": "string", "description": "备注内容"},
                    "notesMode": {"type": "string", "enum": ["append", "replace"], "description": "append 追加（默认），replace 整体改写"},
                    "project": {"type": "string", "description": "所属项目路径或名称；传空字符串或 none 取消项目归属"},
                    "dueDate": {"type": "string", "description": "截止日 YYYY-MM-DD"},
                    "startDate": {"type": "string", "description": "开始日 YYYY-MM-DD（需有截止日）"},
                    "clearDates": {"type": "boolean", "description": "为 true 时清除起止日期"},
                },
                "required": ["taskId"],
            },
        }),
        json!({
            "name": "board_move_task",
            "description": "把指定任务移动到目标列或调整列内顺序（置顶 / 置底 / 插到某任务前）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": {"type": "string", "description": "任务 ID"},
                    "column": {"type": "string", "enum": ["todo", "doing", "done"], "description": "目标列（缺省保留当前列）"},
                    "position": {"type": "string", "enum": ["top", "bottom"], "description": "放到列顶或列底（默认 top）"},
                    "beforeId": {"type": "string", "description": "放到指定任务之前（优先于 position）"},
                },
                "required": ["taskId"],
            },
        }),
        json!({
            "name": "board_dispatch_task",
            "description": "把指定任务交给 Agent 做：用任务的标题、备注和项目生成跟进项，等用户点「开始」后执行。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": {"type": "string", "description": "任务 ID"},
                    "project": {"type": "string", "description": "任务未挂项目时指定的项目路径或名称"},
                },
                "required": ["taskId"],
            },
        }),
    ]
}

/// Supervisor 的对话用的跟进项工具。开始由人点，用户说了直接开始的才在整理时一并开始。
fn follow_up_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "session_find",
            "description": "找会话，覆盖全部项目和全部 Agent。给 query 按内容找；给 from/to 列出那段时间里有对话的会话和当时说了什么；都不给时按最近活动列出。不给时间时，附上能不能接着用的依据。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "空格分开的关键词，挑这件事特有的词，例如功能名、报错、文件名；命中的词越多越靠前"},
                    "from": {"type": "string", "description": "从什么时候起，本地时间 YYYY-MM-DD 或 YYYY-MM-DD HH:mm"},
                    "to": {"type": "string", "description": "到什么时候为止，格式同上；只写日期时包含那一整天，不写表示到现在"},
                    "project": {"type": "string", "description": "只找某个项目：路径或名称；留空找全部项目"},
                    "isActive": {"type": "boolean", "description": "为 true 时只列正在运行、等用户处理、出错或有新回复没看的"},
                    "offset": {"type": "integer", "description": "跳过前几个，用来往下翻"},
                    "limit": {"type": "integer", "description": "最多返回条数（默认 8，给时间时默认 30，上限 50）"},
                },
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "session_read",
            "description": "读会话的内容，可以一次读几个。时间、轮次和关键词可以一起用；都不给时返回第 1 轮和最近几轮。先用 outline 或 brief 了解大概，再用 full 看关键的几轮。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionIds": {"type": "array", "items": {"type": "string"}, "description": "会话 ID，一次最多 12 个；个数越多，每个能显示的内容越少"},
                    "taskIds": {"type": "array", "items": {"type": "string"}, "description": "看板任务 ID，读它们关联的会话"},
                    "from": {"type": "string", "description": "只读这时候起的对话，本地时间 YYYY-MM-DD 或 YYYY-MM-DD HH:mm"},
                    "to": {"type": "string", "description": "只读到这时候为止；只写日期时包含那一整天"},
                    "fromTurn": {"type": "integer", "description": "从第几轮起"},
                    "toTurn": {"type": "integer", "description": "到第几轮为止（含）"},
                    "query": {"type": "string", "description": "只读提到这个词的轮次（对话、工具名或文件路径）"},
                    "detail": {"type": "string", "enum": ["outline", "brief", "full"], "description": "outline 每轮一行，brief 每轮一小段（默认），full 接近全文"},
                    "includeTools": {"type": "boolean", "description": "为 true 时附上每轮用过的工具和结果"},
                },
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "session_ask",
            "description": "向一个旧会话问一件它知道的事，例如当时为什么这么设计。问的是它的临时副本，原会话不受影响；问不成时改为查阅它的记录。同一件事最多问 3 次。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionId": {"type": "string", "description": "问哪个会话，来自 session_find，不限项目"},
                    "question": {"type": "string", "description": "一个具体的问题，单看也明白说的是什么"},
                    "followUpId": {"type": "string", "description": "为已有的哪条跟进项问；还没整理成跟进项时留空"},
                },
                "required": ["sessionId", "question"],
            },
        }),
        json!({
            "name": "session_ask_result",
            "description": "取 session_ask 的回答。会等一小会儿；还没答完时会说明，过一会儿再取。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "提问 ID"},
                },
                "required": ["id"],
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "workflow_list",
            "description": "列出可用的工作流和各自适合做什么。要经过设计、开发、检查几步把关的事才考虑用；一个会话能做完的不用查。",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "follow_up_list",
            "description": "列出跟进项：名称、状态、项目、最新进展或结果。回答「手上有什么、做到哪了」之前先调用。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "group": {"type": "string", "enum": ["open", "need", "active", "done", "all"], "description": "open 没结束的（默认），need 需要用户处理的，active 运行和排队中的，done 已结束的"},
                },
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "follow_up_get",
            "description": "查看一条跟进项的目标、完成标准、结果、证据和全过程。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "跟进项 ID"},
                },
                "required": ["id"],
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "follow_up_propose",
            "description": "把用户交代的一件事整理成跟进项，等用户确认；用户说了直接开始的传 start，整理好就开始。不相干的事分开建。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "名称，一句话"},
                    "goal": {"type": "string", "description": "目标：一两句话写做成什么样，不超过 80 字，不写代码现状和做法。用户据此确认，执行的会话也会收到"},
                    "criteria": {"type": "string", "description": "完成标准：怎样算做完，要能检验；最多三条，每条一行、一句短话，不编号，不重复目标"},
                    "project": {"type": "string", "description": "在哪个项目做：项目路径或名称；判断不出时留空并询问用户"},
                    "reason": {"type": "string", "description": "安排有讲究时说明原因，一句话；不言自明的不写（可选）"},
                    "request": {"type": "string", "description": "用户的原话"},
                    "sessionId": {"type": "string", "description": "用哪个旧会话，来自 session_find；留空则新建会话"},
                    "fork": {"type": "boolean", "description": "默认 false，在原会话里接着做；true 则从它分出一个带着背景的新会话来做，原会话保持原样"},
                    "workflow": {"type": "string", "description": "用哪个工作流，来自 workflow_list；不用工作流时留空。与 sessionId 只能传一个"},
                    "references": {"type": "array", "items": {"type": "string"}, "description": "带给执行会话的参考：session_ask 的提问 ID（可选）"},
                    "taskId": {"type": "string", "description": "对应的看板任务 ID（可选）"},
                    "start": {"type": "boolean", "description": "用户这次的原话明确说了直接开始、不用确认时传 true，整理好就开始执行；没说就不传，等用户确认"},
                },
                "required": ["title", "goal", "criteria", "request"],
            },
        }),
        json!({
            "name": "follow_up_update",
            "description": "修改还没确认的跟进项，未传的字段不变。用户已经确认的不能改。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "跟进项 ID"},
                    "title": {"type": "string", "description": "名称"},
                    "goal": {"type": "string", "description": "目标，一两句话，不超过 80 字"},
                    "criteria": {"type": "string", "description": "完成标准，最多三条，每条一行"},
                    "project": {"type": "string", "description": "项目路径或名称"},
                    "reason": {"type": "string", "description": "安排理由"},
                    "sessionId": {"type": "string", "description": "改用哪个旧会话，来自 session_find；传 none 改成新建会话"},
                    "fork": {"type": "boolean", "description": "true 从旧会话分出新会话来做，false 在原会话里接着做"},
                    "workflow": {"type": "string", "description": "改用哪个工作流，来自 workflow_list；传 none 不用工作流，改成新建会话"},
                    "references": {"type": "array", "items": {"type": "string"}, "description": "再加几条参考：session_ask 的提问 ID"},
                },
                "required": ["id"],
            },
        }),
        json!({
            "name": "follow_up_decide",
            "description": "跟进项有变化、程序叫你来看时，用它交出决定，只调用一次。平时的对话里不能用。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "跟进项 ID"},
                    "decision": {"type": "string", "enum": ["continue", "complete", "ask_user", "wait"], "description": "continue 让会话在已确认的目标内接着做，也用来替用户回答提问；complete 对照完成标准有证据，结束这件事；ask_user 交给用户；wait 会话只是在等，继续等"},
                    "text": {"type": "string", "description": "continue 时是发给会话的话；complete 时是结论和证据；ask_user 时是给用户看的情况和建议；wait 时写在等什么"},
                    "basis": {"type": "string", "description": "依据：用户授权的许可、用户的原话、目标或完成标准里的那句，或「默认处理」。wait 以外都写"},
                    "category": {"type": "string", "description": "几个字说这类事是什么，例如「变量命名」。wait 以外都写"},
                    "permissionId": {"type": "string", "description": "依据是用户授权你自己定的那一类时，填那条许可的 ID"},
                    "reply": {"type": "string", "description": "只在会话提问、decision 为 ask_user 且你有倾向时写：照你的建议，用户可以直接发给会话的回答"},
                },
                "required": ["id", "decision", "text"],
            },
        }),
    ]
}

/// 定时任务：到点另开一段对话来做。删除只能由人在界面上做。
fn schedule_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "schedule_list",
            "description": "列出交给你到点自动做的定时任务：ID、时间、要求、下次运行和最近一次的结果。",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "schedule_save",
            "description": "新建或修改一个定时任务。到点时另开一段对话，把 request 交给你做，结果送给用户。只在用户要求时使用。修改时给 id，没给的部分保持原样。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "要修改的任务，来自 schedule_list；新建时不填"},
                    "name": {"type": "string", "description": "做什么，几个字，例如「写日报」"},
                    "request": {"type": "string", "description": "到点时交给你的要求，单看也明白，不写时间，例如「写今天的日报，按项目分组」"},
                    "repeat": {"type": "string", "enum": ["once", "daily", "weekly"], "description": "once 只做一次；daily 每天；weekly 每周固定几天，工作日也用它"},
                    "time": {"type": "string", "description": "本地时间 HH:MM，24 小时制"},
                    "date": {"type": "string", "description": "repeat 为 once 时的日期，YYYY-MM-DD"},
                    "weekdays": {"type": "array", "items": {"type": "integer", "minimum": 1, "maximum": 7}, "description": "repeat 为 weekly 时的星期几，1 是周一，7 是周日"},
                    "isEnabled": {"type": "boolean", "description": "false 停用，true 启用"},
                },
            },
        }),
    ]
}

/// 账本：许可和做过的事。给出许可只能由人在界面上点，所以没有这样的工具。
fn ledger_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "ledger_list",
            "description": "查账本：用户允许过你做什么、哪些申请在等决定或被拒绝，以及你做过的事、起因和前后变化。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "只看做过的事里提到这个词的"},
                    "includeReads": {"type": "boolean", "description": "为 true 时连查看类的操作也列出，默认只列改动和命令"},
                    "limit": {"type": "integer", "description": "最多列几条做过的事（默认 20，上限 100）"},
                },
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "ledger_review",
            "description": "复盘用：按执行环境和类别，数好一段时间里主动跟进交出的决定和用户的反应（自己定的被撤回、纠正几次，交给用户的直接通过、照你的建议回了几次），以及现在的授权、等决定和被拒绝过的申请。数字照它给的写。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "days": {"type": "integer", "description": "看最近几天，默认 7，最多 31"},
                },
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "ledger_request_permission",
            "description": "向用户申请：做一件还没允许过的事、一类事以后由你自己定或要问用户、调整某个执行环境的默认处理。用户批准后才生效；申请做事后停下等回复。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["action", "decision", "ask", "stance"], "description": "action 做一件事（默认）；decision 这类事以后你自己定；ask 这类事以后要问用户；stance 调整一个执行环境的默认处理"},
                    "action": {"type": "string", "description": "action 时写要做什么，一句话写到能看出范围，例如「运行 npm test」「删除 dist 目录」；decision、ask 时写哪类事，例如「变量命名」；stance 时不填"},
                    "environment": {"type": "string", "description": "stance 时填执行环境的 key，来自 ledger_list"},
                    "stance": {"type": "string", "enum": ["ask", "routine", "free"], "description": "stance 时填改成哪一档：ask 都问我、routine 常规的自己定、free 尽量别找我"},
                    "reason": {"type": "string", "description": "为什么要做，一句话"},
                    "project": {"type": "string", "description": "限于哪个项目：路径或名称；和项目无关时留空"},
                },
                "required": ["reason"],
            },
        }),
        json!({
            "name": "ledger_record",
            "description": "登记你自己动手做的事。动手前登记，依据填许可 ID 或用户在这段对话里的原话；做完再用返回的 ID 补上结果。自带的看板、跟进项和会话工具会自动记，不用登记。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "description": "要做什么，一句话"},
                    "project": {"type": "string", "description": "在哪个项目里做：路径或名称"},
                    "permissionId": {"type": "string", "description": "依据的许可，来自 ledger_list"},
                    "userSaid": {"type": "string", "description": "没有许可、但用户在对话里明确让你做时，照抄那句原话"},
                    "id": {"type": "string", "description": "补结果时填登记 ID，其余只填 result"},
                    "result": {"type": "string", "description": "做完的结果，一两句话"},
                    "isFailed": {"type": "boolean", "description": "没做成时为 true"},
                },
            },
        }),
    ]
}

/// 派发出去的会话用它汇报。
fn report_tool() -> Value {
    json!({
        "name": "follow_up_report",
        "description": "向用户汇报这件事的进展或结果。用户不打开会话也能看到，所以写清楚做了什么、结论是什么。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": ["progress", "question", "result"], "description": "progress 阶段进展；question 要用户决定或补充才能继续，汇报后停下等回复；result 做完了，或做不下去了"},
                "text": {"type": "string", "description": "进展和结果写一句话，不写文件名和命令；提问时写清问题和选项"},
                "evidence": {"type": "string", "description": "结果的依据，一两句话，例如跑了哪些测试、结果如何（可选）"},
            },
            "required": ["kind", "text"],
        },
    })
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

    fn reply(request: Value, scope: ToolScope) -> Value {
        match respond(&request, scope) {
            Step::Reply(Some(reply)) => reply,
            _ => panic!("应直接回复"),
        }
    }

    #[test]
    fn initialize_carries_instructions() {
        let result = reply(
            json!({"jsonrpc":"2.0","id":1,"method":"initialize",
                "params":{"protocolVersion":"2025-03-26"}}),
            ToolScope::Session,
        );
        assert_eq!(result["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(result["result"]["instructions"], SESSION_INSTRUCTIONS);

        let board = reply(
            json!({"jsonrpc":"2.0","id":2,"method":"initialize",
                "params":{"protocolVersion":"2025-03-26"}}),
            ToolScope::Board,
        );
        assert_eq!(board["result"]["instructions"], BOARD_INSTRUCTIONS);
    }

    #[test]
    fn lists_scoped_tools() {
        let session_list = reply(
            json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
            ToolScope::Session,
        );
        let session_names: Vec<_> = session_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(
            session_names,
            [
                "task_view",
                "task_update_notes",
                "task_set_dates",
                "task_complete",
                "task_create"
            ]
        );

        let board_list = reply(
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            ToolScope::Board,
        );
        let board_names: Vec<_> = board_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(
            board_names,
            [
                "board_list_tasks",
                "board_get_task",
                "board_list_projects",
                "board_create_task",
                "board_update_task",
                "board_move_task",
                "board_dispatch_task",
                "session_find",
                "session_read",
                "session_ask",
                "session_ask_result",
                "workflow_list",
                "follow_up_list",
                "follow_up_get",
                "follow_up_propose",
                "follow_up_update",
                "follow_up_decide",
                "schedule_list",
                "schedule_save",
                "ledger_list",
                "ledger_review",
                "ledger_request_permission",
                "ledger_record",
            ]
        );
    }

    #[test]
    fn dispatched_sessions_can_only_report() {
        let listed = reply(
            json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
            ToolScope::from_arg(Some("followUp")),
        );
        let tools = listed["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], "follow_up_report");
        let started = reply(
            json!({"jsonrpc":"2.0","id":2,"method":"initialize","params":{}}),
            ToolScope::FollowUp,
        );
        assert_eq!(started["result"]["serverInfo"]["name"], "aaw-supervisor");
    }

    #[test]
    fn known_tool_calls_go_to_the_frontend() {
        match respond(
            &json!({"jsonrpc":"2.0","id":7,"method":"tools/call",
                "params":{"name":"task_create","arguments":{"title":"写周报"}}}),
            ToolScope::Session,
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
        let cross_scope = reply(
            json!({"jsonrpc":"2.0","id":8,"method":"tools/call",
                "params":{"name":"board_list_tasks"}}),
            ToolScope::Session,
        );
        assert_eq!(cross_scope["error"]["code"], -32602);
        let unknown = reply(
            json!({"jsonrpc":"2.0","id":9,"method":"tools/call",
                "params":{"name":"other"}}),
            ToolScope::Board,
        );
        assert_eq!(unknown["error"]["code"], -32602);
    }

    #[test]
    fn notifications_get_no_reply() {
        assert!(matches!(
            respond(
                &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
                ToolScope::Session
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
