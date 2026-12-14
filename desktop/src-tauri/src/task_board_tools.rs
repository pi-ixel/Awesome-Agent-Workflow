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
const BOARD_INSTRUCTIONS: &str = "你是用户的 Supervisor。用户交代一件要做的事时，先用 session_find 找有没有能接着用的旧会话，再用 follow_up_propose 整理成跟进项，等用户点「开始」后由程序执行；你没有派发的工具，也不要自己动手做。用户问做到哪了，先用 follow_up_list 读最新情况。整理看板用 board_* 工具：查询任务、检视会话内容（先 overview 扫全貌，必要时 outline/read 下钻），新建、更新、排期、移动任务，常规整理直接执行并简明汇报；禁止删除任务。";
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
        ToolScope::Board => [board_tools(), follow_up_tools()].concat(),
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
            "name": "board_list_sessions",
            "description": "列出桌面端近期/活跃会话（含 sessionId、标题、项目、实时状态、更新时间及是否已关联看板任务），可用于发现尚未建卡的工作或定位要查看的会话。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {"type": "string", "description": "按项目名或路径筛选（可选）"},
                    "unlinkedOnly": {"type": "boolean", "description": "为 true 时仅看尚未关联任何看板任务的会话"},
                    "activeOnly": {"type": "boolean", "description": "为 true 时仅看正在运行/待处理/出错/未读的活跃会话"},
                    "limit": {"type": "integer", "description": "最多返回条数（默认 20，上限 50）"},
                },
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "board_sessions_overview",
            "description": "批量读取多个会话的轮廓（L1）：每个会话返回第 1 轮原始需求 + 最近 N 轮精简问答 + 元信息（总轮数、实时状态、待确认卡点）。仅读内存与本地快照，不拉起新进程。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionIds": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "会话 ID 列表（可从 board_get_task 或 board_list_sessions 获取，单次最多 12 个）",
                    },
                    "taskIds": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "任务 ID 列表（可选，自动展开这些任务关联的会话，与 sessionIds 合并）",
                    },
                    "recentTurns": {"type": "integer", "description": "每个会话保留的最近轮数（默认 4，范围 1～10）"},
                },
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "board_session_outline",
            "description": "查看单个长会话的完整轮次目录（L2）：每轮一行索引（轮次号、用户摘要、助手摘要、改过的文件与失败工具标记），用于快速定位关键轮次后再用 board_session_read 精读。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionId": {"type": "string", "description": "会话 ID"},
                },
                "required": ["sessionId"],
            },
            "annotations": {"readOnlyHint": true},
        }),
        json!({
            "name": "board_session_read",
            "description": "深入精读或检索单个会话的具体轮次（L3）：支持按 fromTurn/toTurn 区间读取，或按 query 关键词搜索命中轮次，可选附带工具调用摘要。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionId": {"type": "string", "description": "会话 ID"},
                    "fromTurn": {"type": "integer", "description": "起始轮次（从 1 开始，可选）"},
                    "toTurn": {"type": "integer", "description": "结束轮次（含，可选）"},
                    "query": {"type": "string", "description": "关键词检索（匹配用户/助手正文、工具名或文件路径；提供时优先按关键词筛选）"},
                    "includeTools": {"type": "boolean", "description": "为 true 时附带每轮的工具调用标题、状态与涉及文件（默认 false）"},
                    "maxCharsPerTurn": {"type": "integer", "description": "单轮单侧最大字符数（默认 2000，上限 6000）"},
                },
                "required": ["sessionId"],
            },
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

/// Supervisor 的对话用的跟进项工具。没有派发工具：开始只能由人点。
fn follow_up_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "session_find",
            "description": "按内容查找过去的会话（标题、说过的话、改过的文件），返回命中片段和能不能接着用的依据。安排工作前先查。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "空格分开的关键词，挑这件事特有的词，例如功能名、报错、文件名；命中的词越多越靠前。留空时按最近活动列出"},
                    "project": {"type": "string", "description": "只找某个项目：路径或名称；留空找全部项目"},
                    "limit": {"type": "integer", "description": "最多返回条数（默认 8，上限 20）"},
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
            "description": "把用户交代的一件事整理成跟进项，等用户确认。只是建议，不会开始执行。不相干的事分开建。",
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
                "board_list_sessions",
                "board_sessions_overview",
                "board_session_outline",
                "board_session_read",
                "board_create_task",
                "board_update_task",
                "board_move_task",
                "board_dispatch_task",
                "session_find",
                "session_ask",
                "session_ask_result",
                "workflow_list",
                "follow_up_list",
                "follow_up_get",
                "follow_up_propose",
                "follow_up_update",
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
