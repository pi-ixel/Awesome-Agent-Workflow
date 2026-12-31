//! Per-actor workflow result bridge, offered to the node agent as a standard
//! MCP server over stdio (spec baseline) or HTTP (when the agent declares it).
//! A submission is only a candidate until the ACP turn returns successfully.
use crate::question_pool::QuestionPool;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};
use uuid::Uuid;

type ResultReader = Arc<dyn Fn(Option<&str>, Option<u32>) -> Result<Value, String> + Send + Sync>;
type ArtifactCapture = Arc<dyn Fn(&str) -> Result<Value, String> + Send + Sync>;
type ArtifactReader = Arc<dyn Fn(&str, usize, usize) -> Result<Value, String> + Send + Sync>;

struct State {
    schema: Value,
    result: Option<Value>,
    accepting: bool,
    recorder: Option<Arc<dyn Fn(&Value) -> Result<(), String> + Send + Sync>>,
    reader: Option<ResultReader>,
    artifact_capture: Option<ArtifactCapture>,
    artifact_reader: Option<ArtifactReader>,
    question_pool: Option<Arc<QuestionPool>>,
    pool_tools: Vec<Value>,
    /// 当前动作的工单与运行变量（ADR 041，`get_workflow_step`）。
    step: Option<StepView>,
    /// The agent has listed this channel's tools at least once (over either
    /// transport). Without it the agent cannot hold submit_workflow_result,
    /// so a turn that ends with no result is undeliverable, not "waiting".
    tools_listed: bool,
}

/// `get_workflow_step` 与 `read_workflow_knowledge` 看到的这一步（ADR 041）。
#[derive(Debug, Clone)]
pub struct StepView {
    /// 工单全文（与开场白相同，含交结果的约定）。
    pub brief: String,
    /// 动作派发时的运行变量：按名字读取。
    pub vars: Value,
    /// 这一步关联的知识文档（按文件名读取全文）。
    pub knowledge: Vec<crate::graph::KnowledgeDoc>,
}

/// MCP server name the result channel is mounted under.
pub const RESULT_CHANNEL_SERVER_NAME: &str = "aaw-workflow-result";
/// Environment variable carrying the bridge token to the stdio bridge, so the
/// secret never appears on a process command line.
pub const RESULT_CHANNEL_TOKEN_ENV: &str = "AAW_RESULT_TOKEN";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NameValue {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StdioTransport {
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<NameValue>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HttpTransport {
    pub url: String,
    pub headers: Vec<NameValue>,
}

/// Every transport the result channel can be reached over. The engine offers
/// all of them; the session host — the only side that sees the agent's
/// `initialize` capabilities — picks one with [`ResultChannelOffer::mcp_server`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResultChannelOffer {
    pub name: String,
    pub stdio: StdioTransport,
    pub http: HttpTransport,
}

impl ResultChannelOffer {
    /// The single transport rule (ADR 024 §9-3), mirrored verbatim by the
    /// Desktop host and pinned by `tests/fixtures/result_channel_offer.json`:
    /// an agent that declares `mcpCapabilities.http` gets HTTP; every other
    /// agent gets stdio, which ACP requires all agents to support. Returns a
    /// standard ACP `McpServer` element.
    pub fn mcp_server(&self, agent_supports_http: bool) -> Value {
        if agent_supports_http {
            json!({"type":"http","name":self.name,"url":self.http.url,"headers":self.http.headers})
        } else {
            json!({"name":self.name,"command":self.stdio.command,"args":self.stdio.args,"env":self.stdio.env})
        }
    }
}

pub struct ResultChannel {
    addr: String,
    token: String,
    state: Arc<Mutex<State>>,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl ResultChannel {
    pub fn new(schema: Value) -> Result<Self, String> {
        let listener =
            TcpListener::bind("127.0.0.1:0").map_err(|_| "RESULT_CHANNEL_BIND_FAILED")?;
        listener
            .set_nonblocking(true)
            .map_err(|_| "RESULT_CHANNEL_BIND_FAILED")?;
        let addr = listener
            .local_addr()
            .map_err(|_| "RESULT_CHANNEL_BIND_FAILED")?
            .to_string();
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let state = Arc::new(Mutex::new(State {
            schema,
            result: None,
            accepting: false,
            recorder: None,
            reader: None,
            artifact_capture: None,
            artifact_reader: None,
            question_pool: None,
            pool_tools: Vec::new(),
            step: None,
            tools_listed: false,
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let (shared, ending, secret) = (state.clone(), stop.clone(), token.clone());
        let thread = thread::spawn(move || {
            while !ending.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, _)) => serve_one(stream, &secret, &shared),
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(20))
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            addr,
            token,
            state,
            stop,
            thread: Some(thread),
        })
    }
    pub fn set_question_pool(&self, pool: Arc<QuestionPool>) -> Result<(), String> {
        let tools = pool
            .tools()?
            .as_array()
            .cloned()
            .ok_or("QUESTION_POOL_INVALID_TOOLS")?;
        let mut state = self.state.lock().map_err(|_| "RESULT_CHANNEL_LOCKED")?;
        state.question_pool = Some(pool);
        state.pool_tools = tools;
        Ok(())
    }
    pub fn set_reader(&self, reader: ResultReader) -> Result<(), String> {
        self.state
            .lock()
            .map_err(|_| "RESULT_CHANNEL_LOCKED")?
            .reader = Some(reader);
        Ok(())
    }
    pub fn set_artifact_capture(&self, capture: ArtifactCapture) -> Result<(), String> {
        self.state
            .lock()
            .map_err(|_| "RESULT_CHANNEL_LOCKED")?
            .artifact_capture = Some(capture);
        Ok(())
    }
    pub fn set_artifact_reader(&self, reader: ArtifactReader) -> Result<(), String> {
        self.state
            .lock()
            .map_err(|_| "RESULT_CHANNEL_LOCKED")?
            .artifact_reader = Some(reader);
        Ok(())
    }
    /// 换上当前动作的工单（每次 begin 之后设置）。
    pub fn set_step(&self, step: StepView) -> Result<(), String> {
        self.state.lock().map_err(|_| "RESULT_CHANNEL_LOCKED")?.step = Some(step);
        Ok(())
    }
    pub fn begin(&self, schema: Value) -> Result<(), String> {
        self.begin_with_recorder(schema, None)
    }
    pub fn begin_with_recorder(
        &self,
        schema: Value,
        recorder: Option<Arc<dyn Fn(&Value) -> Result<(), String> + Send + Sync>>,
    ) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|_| "RESULT_CHANNEL_LOCKED")?;
        // Agents may cache tools/list for the lifetime of a session.
        if state.schema != schema {
            return Err("RESULT_CHANNEL_SCHEMA_CHANGED".into());
        }
        state.schema = schema;
        state.result = None;
        state.accepting = true;
        state.recorder = recorder;
        Ok(())
    }
    pub fn finish(&self) -> Result<Value, String> {
        let mut state = self.state.lock().map_err(|_| "RESULT_CHANNEL_LOCKED")?;
        state.accepting = false;
        state
            .result
            .take()
            .ok_or_else(|| "WORKFLOW_RESULT_NOT_SUBMITTED".into())
    }
    /// Whether the agent has ever listed this channel's tools (see
    /// `State::tools_listed`). Persists for the channel's lifetime: agents
    /// may cache tools/list for the whole session.
    pub fn tools_listed(&self) -> Result<bool, String> {
        Ok(self
            .state
            .lock()
            .map_err(|_| "RESULT_CHANNEL_LOCKED")?
            .tools_listed)
    }
    /// 这个角色此刻是否有一步在等结果。
    pub fn accepting(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.accepting)
    }
    /// 执行一次工具调用（ADR 042）：Desktop 的会话从新建起就带着这组工具，
    /// 调用经服务协议 `session-tool-call` 到这里，返回 MCP 工具结果。
    pub fn call_tool(&self, name: &str, arguments: &Value) -> Value {
        let request = json!({"id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}});
        http_rpc(&request, &self.state)
            .and_then(|mut response| response.get_mut("result").map(Value::take))
            .unwrap_or_else(|| tool_response(json!({"error":"工作流没有这个工具"})))
    }
    pub fn has_result(&self) -> Result<bool, String> {
        Ok(self
            .state
            .lock()
            .map_err(|_| "RESULT_CHANNEL_LOCKED")?
            .result
            .is_some())
    }
    pub fn abort(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.accepting = false;
            state.result = None;
        }
    }
    /// Both transports to this channel. `exe` is the workflow_service binary
    /// the agent launches as the stdio bridge (`--result-mcp <addr>`).
    pub fn offer(&self, exe: &str) -> ResultChannelOffer {
        ResultChannelOffer {
            name: RESULT_CHANNEL_SERVER_NAME.into(),
            stdio: StdioTransport {
                command: exe.into(),
                args: vec!["--result-mcp".into(), self.addr.clone()],
                env: vec![NameValue {
                    name: RESULT_CHANNEL_TOKEN_ENV.into(),
                    value: self.token.clone(),
                }],
            },
            http: HttpTransport {
                url: format!("http://{}/mcp", self.addr),
                headers: vec![NameValue {
                    name: "Authorization".into(),
                    value: format!("Bearer {}", self.token),
                }],
            },
        }
    }
}
/// 结果通道仓库（ADR 037）：按（运行, 角色）保存结果通道，跨越停止与继续。
///
/// 停止只是「流程不自己往下走」：运行没结束时，节点会话里 Agent 手上的结果
/// 工具一直有效，地址和口令不变；停止期间交上来的结果照常记为候选。运行
/// 完成或删除后才清掉。
#[derive(Default)]
pub struct ResultChannelStore {
    channels: Mutex<std::collections::BTreeMap<(String, String), Arc<ResultChannel>>>,
}

impl ResultChannelStore {
    pub fn new() -> Self {
        Self::default()
    }
    /// 这个角色在这次运行里的结果通道；还没有就新建一个。
    pub fn get_or_create(
        &self,
        run: &str,
        actor: &str,
        create: impl FnOnce() -> Result<ResultChannel, String>,
    ) -> Result<Arc<ResultChannel>, String> {
        let mut channels = self.channels.lock().map_err(|_| "RESULT_CHANNEL_LOCKED")?;
        let key = (run.to_owned(), actor.to_owned());
        if let Some(channel) = channels.get(&key) {
            return Ok(channel.clone());
        }
        let channel = Arc::new(create()?);
        channels.insert(key, channel.clone());
        Ok(channel)
    }
    pub fn get(&self, run: &str, actor: &str) -> Option<Arc<ResultChannel>> {
        self.channels
            .lock()
            .ok()?
            .get(&(run.to_owned(), actor.to_owned()))
            .cloned()
    }
    /// 运行结束（完成或删除）：关掉这次运行的全部结果通道。
    pub fn clear_run(&self, run: &str) {
        if let Ok(mut channels) = self.channels.lock() {
            channels.retain(|(id, _), _| id != run);
        }
    }
}

impl Drop for ResultChannel {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

pub(crate) fn validate(value: &Value, schema: &Value) -> bool {
    if let Some(options) = schema["enum"].as_array() {
        if !options.contains(value) {
            return false;
        }
    }
    match schema["type"].as_str() {
        Some("object") => {
            let Some(obj) = value.as_object() else {
                return false;
            };
            if let Some(req) = schema["required"].as_array() {
                if req
                    .iter()
                    .any(|v| v.as_str().is_none_or(|k| !obj.contains_key(k)))
                {
                    return false;
                }
            }
            let props = schema["properties"].as_object();
            for (k, v) in obj {
                match props.and_then(|p| p.get(k)) {
                    Some(s) if !validate(v, s) => return false,
                    None if schema["additionalProperties"] == false => return false,
                    _ => {}
                }
            }
            true
        }
        Some("array") => value
            .as_array()
            .is_some_and(|items| items.iter().all(|v| validate(v, &schema["items"]))),
        Some("string") => value.is_string(),
        Some("boolean") => value.is_boolean(),
        Some("number") => value.is_number(),
        Some("integer") => value.is_i64() || value.is_u64(),
        Some("null") => value.is_null(),
        None => true,
        _ => false,
    }
}

/// 结果不合要求时告诉 Agent 哪里不对。工具参数是通用格式（各节点要交的字段
/// 写在工单里），所以要说到字段，Agent 才能自己改对。
fn result_problem(value: &Value, schema: &Value) -> Option<String> {
    if validate(value, schema) {
        return None;
    }
    let mut problems = Vec::new();
    match (value.as_object(), schema["properties"].as_object()) {
        (Some(object), Some(properties)) => {
            let missing: Vec<&str> = schema["required"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|name| !object.contains_key(*name))
                .collect();
            if !missing.is_empty() {
                problems.push(format!("缺少 {}", missing.join("、")));
            }
            for (name, given) in object {
                match properties.get(name) {
                    Some(expected) if !validate(given, expected) => {
                        problems.push(format!("{name} 应为 {}", expectation(expected)));
                    }
                    None if schema["additionalProperties"] == false => {
                        problems.push(format!("没有 {name} 这个字段"));
                    }
                    _ => {}
                }
            }
        }
        (None, _) if schema["type"] == "object" => problems.push("result 应为对象".into()),
        _ => {}
    }
    let detail = if problems.is_empty() { String::new() } else { format!("：{}", problems.join("；")) };
    Some(format!("结果不符合当前动作的交付要求{detail}。请按工单里【要交的结果】修改后重新提交"))
}
fn expectation(schema: &Value) -> String {
    if let Some(options) = schema["enum"].as_array() {
        let options: Vec<String> = options.iter().map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_owned)).collect();
        return options.join(" / ");
    }
    match schema["type"].as_str() {
        Some("object") => "符合要求的对象",
        Some("array") => "符合要求的列表",
        Some("string") => "文字",
        Some("boolean") => "true 或 false",
        Some("number") => "数字",
        Some("integer") => "整数",
        _ => "工单要求的内容",
    }
    .into()
}
/// 参数是通用格式时，有的模型会把整个对象写成 JSON 文字：能解析就按对象收。
fn submitted(value: &Value, schema: &Value) -> Value {
    if schema["type"] == "object"
        && let Some(object) = value
            .as_str()
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
            .filter(Value::is_object)
    {
        return object;
    }
    value.clone()
}

/// Reject schema constraints this runtime cannot enforce instead of silently
/// claiming validation succeeded.
pub(crate) fn validate_schema(schema: &Value) -> bool {
    let Some(obj) = schema.as_object() else {
        return false;
    };
    if obj.keys().any(|key| {
        ![
            "type",
            "enum",
            "properties",
            "required",
            "additionalProperties",
            "items",
            "description",
            "title",
        ]
        .contains(&key.as_str())
    }) {
        return false;
    }
    if let Some(kind) = obj.get("type") {
        if ![
            "object", "array", "string", "boolean", "number", "integer", "null",
        ]
        .contains(&kind.as_str().unwrap_or(""))
        {
            return false;
        }
    }
    if let Some(extra) = obj.get("additionalProperties") {
        if !extra.is_boolean() {
            return false;
        }
    }
    if let Some(required) = obj.get("required") {
        if !required
            .as_array()
            .is_some_and(|a| a.iter().all(Value::is_string))
        {
            return false;
        }
    }
    if let Some(properties) = obj.get("properties") {
        if !properties
            .as_object()
            .is_some_and(|o| o.values().all(validate_schema))
        {
            return false;
        }
    }
    if let Some(items) = obj.get("items") {
        if !validate_schema(items) {
            return false;
        }
    }
    if let Some(options) = obj.get("enum") {
        if !options.is_array() {
            return false;
        }
    }
    true
}

fn serve_one(mut stream: TcpStream, secret: &str, state: &Mutex<State>) {
    if stream.set_nonblocking(false).is_err() {
        return;
    }
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut line = String::new();
    let Ok(copy) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(copy);
    let Ok(n) = reader.read_line(&mut line) else {
        return;
    };
    if n > 4 * 1024 * 1024 {
        return;
    }
    if line.starts_with("POST ") || line.starts_with("GET ") || line.starts_with("DELETE ") {
        serve_http(stream, reader, &line, secret, state);
        return;
    }
    let Ok(msg) = serde_json::from_str::<Value>(&line) else {
        return;
    };
    if msg["token"].as_str() != Some(secret) {
        return;
    }
    let slow = match msg["method"].as_str() {
        Some("capture_artifact") => Some(artifact_call(state, "capture", &msg["result"])),
        Some("read_artifact") => Some(artifact_call(state, "read", &msg["result"])),
        Some("pool") => Some(call_pool(
            state,
            msg["result"]["name"].as_str().unwrap_or(""),
            msg["result"]["arguments"].clone(),
        )),
        _ => None,
    };
    if let Some(response) = slow {
        let _ = writeln!(stream, "{response}");
        return;
    }
    let Ok(mut state) = state.lock() else {
        return;
    };
    let response = match msg["method"].as_str() {
        Some("schema") => json!({"schema":state.schema}),
        Some("tools") => {
            state.tools_listed = true;
            json!({"tools":tools(&state.schema, &state.pool_tools)})
        }
        Some("list") => read_result(&state, None, None),
        Some("step") => read_step(&state, &msg["result"]),
        Some("knowledge") => read_knowledge(&state, &msg["result"]),
        Some("get") => read_result(
            &state,
            msg["result"]["siteId"].as_str(),
            msg["result"]["ordinal"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok()),
        ),
        Some("submit") if !state.accepting => json!({"error":"当前没有等待结果的动作"}),
        Some("submit") if state.result.is_some() => json!({"error":"本次动作已经提交结果"}),
        Some("submit") if !validate(&msg["result"], &state.schema) => {
            json!({"error":"结果不符合当前动作的交付要求，请检查工具参数"})
        }
        Some("submit") => match record_submission(&mut state, &msg["result"]) {
            Ok(()) => json!({"ok":true}),
            Err(_) => json!({"error":"结果保存失败，尚未提交，请重试"}),
        },
        _ => json!({"error":"unknown method"}),
    };
    let _ = writeln!(stream, "{response}");
}

fn serve_http(
    mut stream: TcpStream,
    mut reader: BufReader<TcpStream>,
    first: &str,
    secret: &str,
    state: &Mutex<State>,
) {
    let mut len = None;
    let mut auth = false;
    let mut header_bytes = 0usize;
    loop {
        let mut line = String::new();
        let Ok(n) = reader.read_line(&mut line) else {
            return;
        };
        header_bytes += n;
        if n == 0 || header_bytes > 16384 {
            return;
        }
        if line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                len = value.trim().parse::<usize>().ok();
            }
            if name.eq_ignore_ascii_case("authorization") {
                auth = value.trim() == format!("Bearer {secret}");
            }
        }
    }
    let (status, body) = if !auth {
        ("401 Unauthorized", None)
    } else if !first.starts_with("POST /mcp ") {
        ("405 Method Not Allowed", None)
    } else if let Some(size) = len.filter(|n| *n <= 4 * 1024 * 1024) {
        let mut bytes = vec![0; size];
        if reader.read_exact(&mut bytes).is_err() {
            return;
        }
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(msg) => match http_rpc(&msg, state) {
                Some(response) => ("200 OK", Some(response)),
                None => ("202 Accepted", None),
            },
            Err(_) => ("400 Bad Request", None),
        }
    } else {
        ("400 Bad Request", None)
    };
    let body = body.map(|v| v.to_string()).unwrap_or_default();
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

fn read_result(state: &State, site: Option<&str>, ordinal: Option<u32>) -> Value {
    if !state.accepting {
        return json!({"error":"当前没有活动的工作流动作"});
    }
    match state
        .reader
        .as_ref()
        .ok_or("WORKFLOW_RESULTS_UNAVAILABLE")
        .and_then(|f| f(site, ordinal).map_err(|_| "WORKFLOW_RESULT_UNAVAILABLE"))
    {
        Ok(value) => json!({"value":value}),
        Err(error) => json!({"error":error}),
    }
}
/// `get_workflow_step`：不带参数返回工单；带 `read` 返回这个运行变量的当前值。
fn read_step(state: &State, args: &Value) -> Value {
    if !state.accepting {
        return json!({"error":"当前没有活动的工作流动作"});
    }
    let Some(step) = &state.step else {
        return json!({"error":"这一步的工单暂时不可用"});
    };
    match args.get("read").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()) {
        None => json!({"value": step.brief}),
        Some(name) => match step.vars.get(name) {
            Some(value) => json!({"value": value}),
            None => {
                let names: Vec<&str> = step.vars.as_object().map(|v| v.keys().map(String::as_str).collect()).unwrap_or_default();
                json!({"error": format!("这次运行里没有「{name}」。现有：{}", names.join("、"))})
            }
        },
    }
}
/// `read_workflow_knowledge`：不带参数返回当前步骤关联的知识目录索引；带 `name` 返回该文档全文。
fn read_knowledge(state: &State, args: &Value) -> Value {
    if !state.accepting {
        return json!({"error":"当前没有活动的工作流动作"});
    }
    let Some(step) = &state.step else {
        return json!({"error":"这一步的知识文档暂时不可用"});
    };
    let requested = args
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(|n| n.trim_start_matches("knowledge/"))
        .filter(|n| !n.is_empty());
    match requested {
        None => {
            if step.knowledge.is_empty() {
                return json!({"value":"当前步骤没有关联的知识文档。"});
            }
            let mut lines = Vec::with_capacity(step.knowledge.len() + 1);
            lines.push("当前步骤关联的知识文档（用 {\"name\":\"<文件名>\"} 读取全文）：".to_owned());
            for doc in &step.knowledge {
                if doc.summary.is_empty() {
                    lines.push(format!("- {}", doc.name));
                } else {
                    lines.push(format!("- {}：{}", doc.name, doc.summary));
                }
            }
            json!({"value": lines.join("\n")})
        }
        Some(name) => match step.knowledge.iter().find(|doc| doc.name == name) {
            Some(doc) => json!({"value": doc.content}),
            None => {
                if step.knowledge.is_empty() {
                    json!({"error": format!("当前步骤没有关联知识文档「{name}」（本步未关联任何知识文档）。")})
                } else {
                    let names: Vec<&str> = step.knowledge.iter().map(|d| d.name.as_str()).collect();
                    json!({"error": format!("当前步骤没有关联知识文档「{name}」。可读取：{}", names.join("、"))})
                }
            }
        },
    }
}
fn tools(schema: &Value, pool_tools: &[Value]) -> Value {
    // submit_workflow_result carries the per-node schema, so it goes LAST:
    // the stable tool definitions stay in the shared prefix agents cache.
    let mut list = json!([
        {"name":"get_workflow_step","description":"查看这一步的工单（在做什么、要读什么、怎么交付）；带 read 参数时按名字读取本次运行里的内容（如设计、任务计划）的当前版本。","inputSchema":{"type":"object","properties":{"read":{"type":"string","description":"要读取的内容名，见工单里列出的名字；不填返回工单"}},"additionalProperties":false}},
        {"name":"read_workflow_knowledge","description":"按文件名读取当前步骤关联的知识文档全文（如规范、方法论、检查清单）；不填 name 时返回当前步骤的知识目录索引。","inputSchema":{"type":"object","properties":{"name":{"type":"string","description":"要读取的知识文件名，见工单里的【这一步关联的知识文档】列表；不填返回目录索引"}},"additionalProperties":false}},
        {"name":"list_workflow_results","description":"列出本次运行已完成节点的结果和字段。","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"get_workflow_result","description":"按节点和执行序号读取本次运行中的原始结果。","inputSchema":{"type":"object","properties":{"siteId":{"type":"string"},"ordinal":{"type":"integer"}},"required":["siteId","ordinal"],"additionalProperties":false}},
        {"name":"capture_workflow_artifact","description":"固定本地文件或 HTTP(S) 内容为不可变引用，返回 SHA-256。","inputSchema":{"type":"object","properties":{"reference":{"type":"string"}},"required":["reference"],"additionalProperties":false}},
        {"name":"read_workflow_artifact","description":"按不可变引用读取内容片段，返回 UTF-8 文本及 base64。","inputSchema":{"type":"object","properties":{"uri":{"type":"string"},"offset":{"type":"integer"},"length":{"type":"integer"}},"required":["uri"],"additionalProperties":false}}
    ]).as_array().cloned().unwrap();
    list.extend_from_slice(pool_tools);
    list.push(json!({"name":"submit_workflow_result","description":"在 result 参数中交付本次动作的实际结果。","inputSchema":{"type":"object","properties":{"result":schema},"required":["result"],"additionalProperties":false}}));
    Value::Array(list)
}
/// 固定产物、问题池这类调用很慢（下载、等宿主从标准输入回话）：只在取用要调的函数时
/// 占锁，执行时放开。占着锁等宿主，读标准输入的线程一碰这个通道就会和它互相等死。
fn while_accepting<T>(state: &Mutex<State>, pick: impl FnOnce(&State) -> T) -> Result<T, Value> {
    let state = state.lock().map_err(|_| json!({"error":"RESULT_CHANNEL_LOCKED"}))?;
    if !state.accepting {
        return Err(json!({"error":"当前没有活动的工作流动作"}));
    }
    Ok(pick(&state))
}
fn artifact_call(state: &Mutex<State>, method: &str, args: &Value) -> Value {
    let (artifact_capture, artifact_reader) =
        match while_accepting(state, |state| (state.artifact_capture.clone(), state.artifact_reader.clone())) {
            Ok(tools) => tools,
            Err(error) => return error,
        };
    let result: Result<Value, String> = (|| match method {
        "capture" => {
            let reference = args["reference"]
                .as_str()
                .ok_or("ARTIFACT_REFERENCE_REQUIRED")?;
            artifact_capture
                .as_ref()
                .ok_or("ARTIFACTS_UNAVAILABLE")?(reference)
        }
        "read" => {
            let uri = args["uri"].as_str().ok_or("INVALID_ARTIFACT_URI")?;
            let offset = if args.get("offset").is_none() {
                Some(0)
            } else {
                args["offset"]
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
            }
            .ok_or("ARTIFACT_READ_INVALID")?;
            let length = if args.get("length").is_none() {
                Some(64 * 1024)
            } else {
                args["length"]
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
            }
            .ok_or("ARTIFACT_READ_INVALID")?;
            artifact_reader
                .as_ref()
                .ok_or("ARTIFACTS_UNAVAILABLE")?(uri, offset, length)
        }
        _ => Err("ARTIFACT_METHOD_INVALID".into()),
    })();
    match result {
        Ok(value) => json!({"value":value}),
        Err(error) => json!({"error":error}),
    }
}
fn call_pool(state: &Mutex<State>, name: &str, args: Value) -> Value {
    let question_pool = match while_accepting(state, |state| state.question_pool.clone()) {
        Ok(pool) => pool,
        Err(error) => return error,
    };
    let Some(name) = name.strip_prefix("aaw_pool_") else {
        return json!({"error":"未知问题池工具"});
    };
    match question_pool
        .as_ref()
        .ok_or("QUESTION_POOL_UNAVAILABLE")
        .and_then(|p| p.call(name, args).map_err(|_| "QUESTION_POOL_CALL_FAILED"))
    {
        Ok(value) => json!({"value":value}),
        Err(error) => json!({"error":error}),
    }
}
fn tool_response(response: Value) -> Value {
    if let Some(error) = response["error"].as_str() {
        json!({"isError":true,"content":[{"type":"text","text":error}]})
    } else {
        // 文字原样给（工单），其余按 JSON。
        let text = match &response["value"] {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        };
        json!({"content":[{"type":"text","text":text}]})
    }
}

/// 不占锁执行的工具；不是这几个时返回 None。
fn slow_call(msg: &Value, state: &Mutex<State>) -> Option<Value> {
    let arguments = &msg["params"]["arguments"];
    match msg["params"]["name"].as_str()? {
        "capture_workflow_artifact" => Some(tool_response(artifact_call(state, "capture", arguments))),
        "read_workflow_artifact" => Some(tool_response(artifact_call(state, "read", arguments))),
        name if name.starts_with("aaw_pool_") => {
            let response = call_pool(state, name, arguments.clone());
            Some(if response.get("error").is_some() {
                tool_response(response)
            } else {
                response["value"].clone()
            })
        }
        _ => None,
    }
}

fn http_rpc(msg: &Value, state: &Mutex<State>) -> Option<Value> {
    let id = msg.get("id")?;
    if msg["method"] == "tools/call"
        && let Some(result) = slow_call(msg, state)
    {
        return Some(json!({"jsonrpc":"2.0","id":id,"result":result}));
    }
    let mut state = state.lock().ok()?;
    let result = match msg["method"].as_str() {
        Some("initialize") => {
            let requested = msg["params"]["protocolVersion"]
                .as_str()
                .unwrap_or("2025-06-18");
            let version =
                if ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].contains(&requested) {
                    requested
                } else {
                    "2025-06-18"
                };
            json!({"protocolVersion":version,"capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"aaw-workflow-result","version":"1.0.0"}})
        }
        Some("ping") => json!({}),
        Some("tools/list") => {
            state.tools_listed = true;
            json!({"tools":tools(&state.schema, &state.pool_tools)})
        }
        Some("tools/call") if msg["params"]["name"] == "get_workflow_step" => {
            tool_response(read_step(&state, &msg["params"]["arguments"]))
        }
        Some("tools/call") if msg["params"]["name"] == "read_workflow_knowledge" => {
            tool_response(read_knowledge(&state, &msg["params"]["arguments"]))
        }
        Some("tools/call") if msg["params"]["name"] == "list_workflow_results" => {
            tool_response(read_result(&state, None, None))
        }
        Some("tools/call") if msg["params"]["name"] == "get_workflow_result" => {
            let args = &msg["params"]["arguments"];
            match (
                args["siteId"].as_str(),
                args["ordinal"].as_u64().and_then(|n| u32::try_from(n).ok()),
            ) {
                (Some(site), Some(ordinal)) => {
                    tool_response(read_result(&state, Some(site), Some(ordinal)))
                }
                _ => tool_response(json!({"error":"需要节点标识和执行序号"})),
            }
        }
        Some("tools/call") if msg["params"]["name"] == "submit_workflow_result" => {
            let result = submitted(&msg["params"]["arguments"]["result"], &state.schema);
            let error = if !state.accepting {
                Some("当前没有等待结果的动作".to_owned())
            } else if state.result.is_some() {
                Some("本次动作已经提交结果".to_owned())
            } else if let Some(problem) = result_problem(&result, &state.schema) {
                Some(problem)
            } else if record_submission(&mut state, &result).is_err() {
                Some("结果保存失败，尚未提交，请重试".to_owned())
            } else {
                None
            };
            match error {
                Some(text) => json!({"isError":true,"content":[{"type":"text","text":text}]}),
                None => {
                    json!({"content":[{"type":"text","text":"结果已提交，工作流将在本轮正常结束后核验。"}]})
                }
            }
        }
        _ => {
            return Some(
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}),
            );
        }
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}

fn record_submission(state: &mut State, value: &Value) -> Result<(), String> {
    if let Some(recorder) = &state.recorder {
        recorder(value)?;
    }
    state.result = Some(value.clone());
    Ok(())
}

fn call_bridge(addr: &str, token: &str, method: &str, result: Value) -> Result<Value, String> {
    let mut stream = TcpStream::connect(addr).map_err(|_| "RESULT_CHANNEL_UNAVAILABLE")?;
    stream
        .set_read_timeout(Some(Duration::from_secs(if method == "capture_artifact" {
            35
        } else {
            5
        })))
        .map_err(|_| "RESULT_CHANNEL_UNAVAILABLE")?;
    writeln!(
        stream,
        "{}",
        json!({"token":token,"method":method,"result":result})
    )
    .map_err(|_| "RESULT_CHANNEL_UNAVAILABLE")?;
    let mut line = String::new();
    BufReader::new(stream)
        .read_line(&mut line)
        .map_err(|_| "RESULT_CHANNEL_UNAVAILABLE")?;
    serde_json::from_str(&line).map_err(|_| "RESULT_CHANNEL_INVALID".into())
}

const METHOD_NOT_FOUND: &str = "MCP_METHOD_NOT_FOUND";

/// MCP stdio entry point; stdout contains only JSON-RPC messages.
pub fn serve_mcp(addr: &str, token: &str) -> Result<(), String> {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let line = line.map_err(|_| "MCP_INPUT_ERROR")?;
        if line.len() > 4 * 1024 * 1024 {
            return Err("MCP_INPUT_TOO_LARGE".into());
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(id) = msg.get("id") else {
            continue;
        };
        // 每条请求单独应答：连不上结果服务时回错误，不退出（Agent 不会把整个工具当成坏掉）。
        let result = (|| -> Result<Value, String> { Ok(match msg["method"].as_str() {
            Some("initialize") => {
                let requested = msg["params"]["protocolVersion"]
                    .as_str()
                    .unwrap_or("2025-06-18");
                let version = if ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]
                    .contains(&requested)
                {
                    requested
                } else {
                    "2025-06-18"
                };
                json!({"protocolVersion":version,"capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"aaw-workflow-result","version":"1.0.0"}})
            }
            Some("ping") => json!({}),
            Some("tools/list") => call_bridge(addr, token, "tools", Value::Null)?,
            Some("tools/call") if msg["params"]["name"] == "capture_workflow_artifact" => {
                tool_response(call_bridge(
                    addr,
                    token,
                    "capture_artifact",
                    msg["params"]["arguments"].clone(),
                )?)
            }
            Some("tools/call") if msg["params"]["name"] == "read_workflow_artifact" => {
                tool_response(call_bridge(
                    addr,
                    token,
                    "read_artifact",
                    msg["params"]["arguments"].clone(),
                )?)
            }
            Some("tools/call")
                if msg["params"]["name"]
                    .as_str()
                    .is_some_and(|n| n.starts_with("aaw_pool_")) =>
            {
                let response = call_bridge(
                    addr,
                    token,
                    "pool",
                    json!({"name":msg["params"]["name"],"arguments":msg["params"]["arguments"]}),
                )?;
                if response.get("error").is_some() {
                    tool_response(response)
                } else {
                    response["value"].clone()
                }
            }
            Some("tools/call") if msg["params"]["name"] == "get_workflow_step" => {
                tool_response(call_bridge(addr, token, "step", msg["params"]["arguments"].clone())?)
            }
            Some("tools/call") if msg["params"]["name"] == "read_workflow_knowledge" => {
                tool_response(call_bridge(addr, token, "knowledge", msg["params"]["arguments"].clone())?)
            }
            Some("tools/call") if msg["params"]["name"] == "list_workflow_results" => {
                tool_response(call_bridge(addr, token, "list", Value::Null)?)
            }
            Some("tools/call") if msg["params"]["name"] == "get_workflow_result" => {
                let args = &msg["params"]["arguments"];
                if args["siteId"].as_str().is_none()
                    || args["ordinal"]
                        .as_u64()
                        .and_then(|n| u32::try_from(n).ok())
                        .is_none()
                {
                    tool_response(json!({"error":"需要节点标识和执行序号"}))
                } else {
                    tool_response(call_bridge(addr, token, "get", args.clone())?)
                }
            }
            Some("tools/call") if msg["params"]["name"] == "submit_workflow_result" => {
                let response = call_bridge(
                    addr,
                    token,
                    "submit",
                    msg["params"]["arguments"]["result"].clone(),
                )?;
                if let Some(error) = response["error"].as_str() {
                    json!({"isError":true,"content":[{"type":"text","text":error}]})
                } else {
                    json!({"content":[{"type":"text","text":"结果已提交，工作流将在本轮正常结束后核验。"}]})
                }
            }
            _ => return Err(METHOD_NOT_FOUND.into()),
        }) })();
        let response = match result {
            Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
            Err(error) if error == METHOD_NOT_FOUND => {
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}})
            }
            Err(error) => {
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":format!("工作流的结果服务暂时连不上（{error}）")}})
            }
        };
        writeln!(out, "{response}").map_err(|_| "MCP_OUTPUT_ERROR")?;
        out.flush().map_err(|_| "MCP_OUTPUT_ERROR")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_submission_preserves_dynamic_fields_inside_declared_envelope() {
        let schema = json!({"type":"object","properties":{},"additionalProperties":true});
        let channel = ResultChannel::new(schema.clone()).unwrap();
        let declared = tools(&schema, &[]);
        // The per-node schema lives in the LAST tool so stable tool
        // definitions stay in the prefix agents can cache.
        let submit = declared
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["name"] == "submit_workflow_result")
            .unwrap();
        assert_eq!(submit["inputSchema"]["required"], json!(["result"]));
        assert_eq!(declared.as_array().unwrap().last().unwrap()["name"], "submit_workflow_result");
        channel.begin(schema).unwrap();
        let result = json!({"files":{"comment":"交付的文件","values":["a.md"]},"custom":42});
        let response = http_rpc(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"submit_workflow_result","arguments":{"result":result}}}), &channel.state).unwrap();
        assert_ne!(response["result"]["isError"], true);
        assert_eq!(channel.finish().unwrap(), result);
    }

    #[test]
    fn the_step_tool_returns_the_work_order_and_reads_run_contents_by_name() {
        let channel = ResultChannel::new(json!({"type":"object"})).unwrap();
        channel.begin(json!({"type":"object"})).unwrap();
        channel
            .set_step(StepView { brief: "【这一步】代码检查
做检查".into(), vars: json!({"design":{"reference":"d.md"},"count":1}), knowledge: Vec::new() })
            .unwrap();
        // HTTP：不带参数给工单原文。
        let brief = http_rpc(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_workflow_step","arguments":{}}}), &channel.state).unwrap();
        assert_eq!(brief["result"]["content"][0]["text"], "【这一步】代码检查
做检查");
        // stdio 桥：按名字读当前版本。
        let design = call_bridge(&channel.addr, &channel.token, "step", json!({"read":"design"})).unwrap();
        assert_eq!(design["value"]["reference"], "d.md");
        let missing = call_bridge(&channel.addr, &channel.token, "step", json!({"read":"plan"})).unwrap();
        let error = missing["error"].as_str().unwrap();
        assert!(error.contains("plan") && error.contains("design"), "{error}");
        let listed = tools(&json!({"type":"object"}), &[]);
        assert!(listed.as_array().unwrap().iter().any(|t| t["name"] == "get_workflow_step"));
        channel.abort();
        assert!(call_bridge(&channel.addr, &channel.token, "step", json!({})).unwrap().get("error").is_some());
    }

    #[test]
    fn the_knowledge_tool_lists_index_and_reads_doc_by_name() {
        let channel = ResultChannel::new(json!({"type":"object"})).unwrap();
        channel.begin(json!({"type":"object"})).unwrap();
        channel
            .set_step(StepView {
                brief: "【这一步】生成动画".into(),
                vars: json!({}),
                knowledge: vec![crate::graph::KnowledgeDoc::from_file(
                    "svg-motion.md",
                    "# SVG 动画风格指引\n\n保持路径平滑且动效克制。\n\n## 细节\n这里是很长的正文内容。".into(),
                )],
            })
            .unwrap();
        // 工具清单中存在 read_workflow_knowledge，且仍在 submit_workflow_result 之前。
        let listed = tools(&json!({"type":"object"}), &[]);
        let arr = listed.as_array().unwrap();
        assert!(arr.iter().any(|t| t["name"] == "read_workflow_knowledge"));
        assert_eq!(arr.last().unwrap()["name"], "submit_workflow_result");
        // HTTP：不带参数返回知识目录索引（含文件名与摘要，不含长正文）。
        let index = http_rpc(
            &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_workflow_knowledge","arguments":{}}}),
            &channel.state,
        )
        .unwrap();
        let index_text = index["result"]["content"][0]["text"].as_str().unwrap();
        assert!(index_text.contains("svg-motion.md"), "{index_text}");
        assert!(index_text.contains("SVG 动画风格指引：保持路径平滑且动效克制。"), "{index_text}");
        assert!(!index_text.contains("这里是很长的正文内容"), "{index_text}");
        // HTTP：按文件名读取全文（兼容带 knowledge/ 前缀）。
        let doc = http_rpc(
            &json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_workflow_knowledge","arguments":{"name":"knowledge/svg-motion.md"}}}),
            &channel.state,
        )
        .unwrap();
        assert!(doc["result"]["content"][0]["text"].as_str().unwrap().contains("这里是很长的正文内容"));
        // stdio 桥：按文件名读取与报错提示。
        let via_bridge = call_bridge(&channel.addr, &channel.token, "knowledge", json!({"name":"svg-motion.md"})).unwrap();
        assert!(via_bridge["value"].as_str().unwrap().contains("这里是很长的正文内容"));
        let missing = call_bridge(&channel.addr, &channel.token, "knowledge", json!({"name":"other.md"})).unwrap();
        let err = missing["error"].as_str().unwrap();
        assert!(err.contains("other.md") && err.contains("svg-motion.md"), "{err}");
    }

    /// ADR 042：会话里的工具是通用格式，调用经 `call_tool` 进来；交错了要说清
    /// 是哪个字段，写成 JSON 文字的对象也收；没有等结果的步骤时什么也不改。
    #[test]
    fn tool_calls_explain_which_fields_are_wrong() {
        let schema = json!({"type":"object","properties":{"status":{"enum":["ready"]},"evidence":{"type":"string"}},"required":["status","evidence"],"additionalProperties":false});
        let channel = ResultChannel::new(schema.clone()).unwrap();
        let submit = |result: Value| channel.call_tool("submit_workflow_result", &json!({ "result": result }));
        let idle = submit(json!({"status":"ready","evidence":"x"}));
        assert_eq!(idle["isError"], true);
        assert!(!channel.has_result().unwrap());
        channel.begin(schema).unwrap();
        let text = submit(json!({"status":"done","note":1}))["content"][0]["text"].as_str().unwrap().to_owned();
        for part in ["缺少 evidence", "status 应为 ready", "没有 note 这个字段"] {
            assert!(text.contains(part), "{text}");
        }
        assert!(!channel.has_result().unwrap());
        assert!(submit(json!("{\"status\":\"ready\",\"evidence\":\"x\"}")).get("isError").is_none());
        assert_eq!(channel.finish().unwrap(), json!({"status":"ready","evidence":"x"}));
        assert_eq!(channel.call_tool("nope", &json!({}))["isError"], true);
    }
    #[test]
    fn completed_results_can_be_listed_and_read_without_replacing_them() {
        let channel = ResultChannel::new(json!({"type":"object"})).unwrap();
        channel
            .set_reader(Arc::new(|site, ordinal| match (site, ordinal) {
                (None, None) => {
                    Ok(json!([{"siteId":"review-a","ordinal":1,"fields":["report","custom"]}]))
                }
                (Some("review-a"), Some(1)) => {
                    Ok(json!({"report":"original report","custom":{"files":["a.md"]}}))
                }
                _ => Err("not found".into()),
            }))
            .unwrap();
        channel.begin(json!({"type":"object"})).unwrap();
        let list = call_bridge(&channel.addr, &channel.token, "list", Value::Null).unwrap();
        assert_eq!(list["value"][0]["siteId"], "review-a");
        let original = call_bridge(
            &channel.addr,
            &channel.token,
            "get",
            json!({"siteId":"review-a","ordinal":1}),
        )
        .unwrap();
        assert_eq!(original["value"]["report"], "original report");
        assert_eq!(original["value"]["custom"]["files"][0], "a.md");
        let missing = call_bridge(
            &channel.addr,
            &channel.token,
            "get",
            json!({"siteId":"review-a","ordinal":2}),
        )
        .unwrap();
        assert!(missing.get("error").is_some());
        channel.abort();
        assert!(
            call_bridge(&channel.addr, &channel.token, "list", Value::Null)
                .unwrap()
                .get("error")
                .is_some()
        );
    }

    #[test]
    fn artifact_tools_work_over_http_and_stdio_bridge() {
        let channel = ResultChannel::new(json!({"type":"object"})).unwrap();
        channel
            .set_artifact_capture(Arc::new(|reference| {
                Ok(json!({"uri":"workflow-artifact://example","source":reference}))
            }))
            .unwrap();
        channel
            .set_artifact_reader(Arc::new(|uri, offset, length| {
                Ok(json!({"uri":uri,"offset":offset,"length":length,"text":"data"}))
            }))
            .unwrap();
        channel.begin(json!({"type":"object"})).unwrap();
        let captured=http_rpc(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"capture_workflow_artifact","arguments":{"reference":"a.md"}}}),&channel.state).unwrap();
        assert!(
            captured["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("workflow-artifact://example")
        );
        let read = call_bridge(
            &channel.addr,
            &channel.token,
            "read_artifact",
            json!({"uri":"workflow-artifact://example","offset":2,"length":10}),
        )
        .unwrap();
        assert_eq!(read["value"]["offset"], 2);
        assert_eq!(read["value"]["text"], "data");
    }

    #[test]
    fn pool_tools_share_the_run_scope_over_mcp() {
        use crate::session_host::SessionHost;
        /// 测试宿主：把引擎侧 QuestionPool 的中继接到真实 tracker 进程
        /// （宿主侧 TrackerClient）——MCP 桥 + 作用域注入走的是生产同一条
        /// 引擎↔宿主接缝。
        struct TrackerHost(crate::tracker_client::TrackerClient);
        impl SessionHost for TrackerHost {
            fn spawn_node_session(
                &self,
                _requirement: &crate::session_host::SessionRequirement,
                _cancel: Arc<AtomicBool>,
            ) -> Result<Box<dyn crate::session_host::NodeSession>, String> {
                Err("NOT_SUPPORTED".into())
            }
            fn question_tracker_request(
                &self,
                method: &str,
                params: Value,
            ) -> Result<Value, String> {
                self.0.request(method, params)
            }
        }
        let root = std::env::temp_dir().join(format!("aaw-mcp-pool-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        {
            let client = crate::tracker_client::TrackerClient::start(
                &crate::question_pool::tracker_start_params(&root, "actual-run", Some(&root))
                    .unwrap(),
            )
            .unwrap();
            client
                .call_tool("create_session", json!({}), "actual-run")
                .unwrap();
            let pool = Arc::new(QuestionPool::over_host(
                Arc::new(TrackerHost(client)),
                "actual-run".into(),
            ));
            let first = ResultChannel::new(json!({"type":"object"})).unwrap();
            let second = ResultChannel::new(json!({"type":"object"})).unwrap();
            first.set_question_pool(pool.clone()).unwrap();
            second.set_question_pool(pool.clone()).unwrap();
            first.begin(json!({"type":"object"})).unwrap();
            second.begin(json!({"type":"object"})).unwrap();
            let list = http_rpc(
                &json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
                &first.state,
            )
            .unwrap();
            assert!(
                list["result"]["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|t| t["name"] == "aaw_pool_get_status")
            );
            let add = call_bridge(&first.addr, &first.token, "pool", json!({"name":"aaw_pool_add_questions","arguments":{"session":"wrong-run","questions":["question one"]}})).unwrap();
            assert!(add.get("error").is_none());
            let answer = http_rpc(&json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"aaw_pool_answer_question","arguments":{"question":"question one","answer":"answer one"}}}), &first.state).unwrap();
            assert_ne!(answer["result"]["isError"], true);
            let status = http_rpc(&json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"aaw_pool_get_status","arguments":{"detail":"full"}}}), &second.state).unwrap();
            assert!(status.to_string().contains("answer one"));
            assert!(!root.join("wrong-run").exists());
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn results_are_isolated_validated_and_closed_per_attempt() {
        let schema = json!({"type":"object","properties":{"status":{"enum":["ready","blocked"]},"evidence":{"type":"string"}},"required":["status","evidence"],"additionalProperties":false});
        let first = ResultChannel::new(schema.clone()).unwrap();
        let second = ResultChannel::new(schema.clone()).unwrap();
        first.begin(schema.clone()).unwrap();
        second.begin(schema).unwrap();
        let invalid = call_bridge(
            &first.addr,
            &first.token,
            "submit",
            json!({"status":"ready"}),
        )
        .unwrap();
        assert!(invalid.get("error").is_some());
        let value = json!({"status":"ready","evidence":"actual"});
        assert_eq!(
            call_bridge(&first.addr, &first.token, "submit", value.clone()).unwrap()["ok"],
            true
        );
        assert!(
            call_bridge(&first.addr, &first.token, "submit", value.clone())
                .unwrap()
                .get("error")
                .is_some()
        );
        assert!(!second.has_result().unwrap());
        assert_eq!(first.finish().unwrap(), value);
        assert!(
            call_bridge(&first.addr, &first.token, "submit", json!({}))
                .unwrap()
                .get("error")
                .is_some()
        );
        second.abort();
        assert_eq!(
            second.finish().unwrap_err(),
            "WORKFLOW_RESULT_NOT_SUBMITTED"
        );
    }
}
