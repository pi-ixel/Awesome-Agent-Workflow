//! 每个原生 serve 一个入口。公共清单仅含本机入口，不含项目、会话和上游凭据。
use super::{Client, Registry, Result, invalid, lock, scope};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    convert::Infallible,
    sync::{Arc, Mutex, Weak},
    time::Instant,
};
use tokio::{net::TcpListener, sync::OnceCell};
use tokio_util::sync::CancellationToken;

pub(super) struct Gateway {
    pub plugin: tempfile::TempDir,
    shutdown: CancellationToken,
    instance: uuid::Uuid,
}

// 只采信已鉴权的 CodeAgent 事件。MCP 元数据只是关联键，不能替代会话内实际的工具调用。
#[derive(Default)]
pub(super) struct Calls(HashMap<String, Option<(Instant, [u8; 32])>>);

fn fingerprint(name: &str, args: &Value) -> [u8; 32] {
    Sha256::digest(json!([name, args]).to_string().as_bytes()).into()
}

impl Calls {
    pub(super) fn observe(&mut self, kind: &str, props: &Value) {
        if matches!(kind, "session.idle" | "session.error" | "session.deleted")
            || (kind == "session.status" && props["status"]["type"] == "idle")
        {
            self.0.clear();
            return;
        }
        let part = &props["part"];
        if kind != "message.part.updated" || part["type"] != "tool" {
            return;
        }
        let Some(id) = part["callID"]
            .as_str()
            .filter(|v| !v.is_empty() && v.len() <= 256)
        else {
            return;
        };
        let name = match part["tool"].as_str() {
            Some("mcp__plugin_aaw_session__list") => "list",
            Some("mcp__plugin_aaw_session__call") => "call",
            _ => return,
        };
        if self.0.len() >= 2048 && !self.0.contains_key(id) {
            return;
        }
        let state = &part["state"];
        if state["status"] == "running" && state["input"].is_object() {
            self.0
                .entry(id.into())
                .or_insert_with(|| Some((Instant::now(), fingerprint(name, &state["input"]))));
        } else if state["status"] != "pending" {
            self.0.insert(id.into(), None);
        }
    }
    pub(super) fn observed(&self, call: &str) -> bool {
        self.0.contains_key(call)
    }
    pub(super) fn take(&mut self, call: &str, params: &Value) -> bool {
        let Some(slot) = self.0.get_mut(call) else {
            return false;
        };
        let Some((time, expected)) = slot else {
            return false;
        };
        let Some(name) = params["name"].as_str() else {
            return false;
        };
        if time.elapsed() > super::TIMEOUT || *expected != fingerprint(name, &params["arguments"]) {
            return false;
        }
        *slot = None;
        true
    }
}

#[derive(Clone)]
struct Context {
    registry: Weak<Mutex<Registry>>,
    instance: uuid::Uuid,
}
const NO_CALLER: &str = "无法核实发起会话，未转发工具请求";
const UNAVAILABLE: &str = "当前会话未启用此工具或授权已撤销";
type Outcome<T> = std::result::Result<T, &'static str>;

impl Context {
    async fn route(&self, params: &Value) -> Outcome<Value> {
        let meta = &params["_meta"];
        let sid = meta["sessionID"].as_str().ok_or(NO_CALLER)?;
        let call = meta["callID"].as_str().ok_or(NO_CALLER)?;
        let (session, cancel, client) = {
            let registry = self.registry.upgrade().ok_or(NO_CALLER)?;
            let registry = lock(&registry);
            let (service, _) = registry
                .managed
                .iter()
                .find(|(_, r)| {
                    r.gateway
                        .as_ref()
                        .is_some_and(|g| g.instance == self.instance)
                })
                .ok_or(NO_CALLER)?;
            let handle = registry
                .writers
                .get(&(service.discovery.config_directory(), sid.into()))
                .ok_or(NO_CALLER)?;
            let lease = registry
                .handles
                .get(handle)
                .filter(|l| Arc::ptr_eq(&l.service, service))
                .ok_or(NO_CALLER)?;
            let session = lease.session.clone().ok_or(NO_CALLER)?;
            (session, lease.cancel.clone(), service.client.clone())
        };
        let proof = session.take_call(sid, call, params);
        tokio::select! {biased;
            _ = cancel.cancelled() => return Err(UNAVAILABLE),
            valid = proof => if !valid { return Err(NO_CALLER); }
        }
        tokio::select! {biased;
            _ = cancel.cancelled() => Err(UNAVAILABLE),
            result = session.upstream.forward(&client, &session.plugins.servers, params) => {
                if cancel.is_cancelled() { Err(UNAVAILABLE) } else { result }
            }
        }
    }
}

#[derive(Default)]
pub(super) struct Upstreams(Mutex<HashMap<String, Arc<OnceCell<()>>>>);

impl Upstreams {
    async fn forward(
        &self,
        client: &Client,
        servers: &Map<String, Value>,
        params: &Value,
    ) -> Outcome<Value> {
        let args = &params["arguments"];
        let list = params["name"] == "list";
        if list && args.get("server").is_none() {
            return Ok(text(
                serde_json::to_value(servers.keys().collect::<Vec<_>>()).unwrap(),
            ));
        }
        let name = args["server"].as_str().ok_or(UNAVAILABLE)?;
        let endpoint = servers.get(name).ok_or(UNAVAILABLE)?;
        let (method, body) = if list {
            ("tools/list", json!({}))
        } else {
            if !args["tool"].is_string() || !args["arguments"].is_object() {
                return Err(UNAVAILABLE);
            }
            (
                "tools/call",
                json!({"name":args["tool"],"arguments":args["arguments"]}),
            )
        };
        let ready = lock(&self.0).entry(name.into()).or_default().clone();
        ready
            .get_or_try_init(|| async {
                let init = json!({
                    "protocolVersion": "2025-06-18",
                    "clientInfo": {"name": "aaw", "version": "1.0.0"},
                    "capabilities": {}
                });
                rpc(client, endpoint, "initialize", init).await?;
                rpc(client, endpoint, "notifications/initialized", json!({})).await?;
                Ok::<(), &'static str>(())
            })
            .await?;
        let result = rpc(client, endpoint, method, body).await?;
        Ok(if list { text(result) } else { result })
    }
}
fn text(value: Value) -> Value {
    json!({"content":[{"type":"text","text":value.to_string()}]})
}

// 端点和凭据只取自宿主创建的本机会话代理。服务端的会话元数据不下发给外部 MCP。
async fn rpc(client: &Client, endpoint: &Value, method: &str, params: Value) -> Outcome<Value> {
    let url = endpoint["url"]
        .as_str()
        .filter(|url| url.starts_with("http://127.0.0.1:"))
        .ok_or(UNAVAILABLE)?;
    let auth = endpoint["headers"]["Authorization"]
        .as_str()
        .ok_or(UNAVAILABLE)?;
    let mut msg = json!({"jsonrpc":"2.0","method":method,"params":params});
    let notification = method == "notifications/initialized";
    if !notification {
        msg["id"] = json!(uuid::Uuid::new_v4().to_string())
    }
    let mut response = client
        .post(url)
        .header("Authorization", auth)
        .json(&msg)
        .send()
        .await
        .and_then(|res| res.error_for_status())
        .map_err(|_| UNAVAILABLE)?;
    if notification {
        return Ok(Value::Null);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if body.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err(UNAVAILABLE);
        }
        body.extend_from_slice(&chunk);
    }
    let mut response: Value = serde_json::from_slice(&body).map_err(|_| UNAVAILABLE)?;
    if response["id"] != msg["id"]
        || response.get("error").is_some()
        || !response["result"].is_object()
    {
        return Err(UNAVAILABLE);
    }
    Ok(response["result"].take())
}
impl Drop for Gateway {
    fn drop(&mut self) {
        self.shutdown.cancel();
    }
}

impl Gateway {
    pub async fn start(registry: Weak<Mutex<Registry>>) -> Result<Self> {
        let error = |_| invalid("无法启动本机 SDK 工具入口");
        let socket = TcpListener::bind("127.0.0.1:0").await.map_err(error)?;
        let addr = socket.local_addr().map_err(error)?.to_string();
        let auth = format!("Bearer {}", uuid::Uuid::new_v4());
        let plugin = scope::plugin_files(&Map::from_iter([(
            "session".to_owned(),
            json!({
                "type":"http","url":format!("http://{addr}/mcp"),"headers":{"Authorization":auth}
            }),
        )]))?;
        let context = Context {
            registry,
            instance: uuid::Uuid::new_v4(),
        };
        let instance = context.instance;
        let shutdown = CancellationToken::new();
        let stop = shutdown.clone();
        tokio::spawn(async move {
            let slots = Arc::new(tokio::sync::Semaphore::new(32));
            loop {
                let request =
                    tokio::select! {biased; _=stop.cancelled()=>return, req=socket.accept()=>req};
                let Ok((stream, _)) = request else { return };
                let Ok(permit) = slots.clone().try_acquire_owned() else {
                    continue;
                };
                let context = context.clone();
                let (addr, auth, stop) = (addr.clone(), auth.clone(), stop.clone());
                tokio::spawn(async move {
                    let _permit = permit;
                    let handler = service_fn(|request| receive(request, &addr, &auth, &context));
                    let http = http1::Builder::new()
                        .keep_alive(false)
                        .serve_connection(TokioIo::new(stream), handler);
                    tokio::select! {biased; _=stop.cancelled()=>{}, _=tokio::time::timeout(super::TIMEOUT,http)=>{}}
                });
            }
        });
        Ok(Self {
            plugin,
            shutdown,
            instance,
        })
    }
}

async fn receive(
    request: Request<Incoming>,
    addr: &str,
    auth: &str,
    context: &Context,
) -> std::result::Result<Response<Full<Bytes>>, Infallible> {
    let empty = |code| {
        Ok(Response::builder()
            .status(code)
            .body(Full::new(Bytes::new()))
            .unwrap())
    };
    let headers = request.headers();
    if request.uri().path_and_query().map(|p| p.as_str()) != Some("/mcp")
        || headers.get("host").is_none_or(|v| v != addr)
        || headers.contains_key("origin")
        || headers.get("authorization").is_none_or(|v| v != auth)
    {
        return empty(StatusCode::FORBIDDEN);
    }
    if request.method() != Method::POST {
        return empty(StatusCode::METHOD_NOT_ALLOWED);
    }
    let Ok(body) = Limited::new(request.into_body(), 4 * 1024 * 1024)
        .collect()
        .await
    else {
        return empty(StatusCode::PAYLOAD_TOO_LARGE);
    };
    let Ok(msg) = serde_json::from_slice::<Value>(&body.to_bytes()) else {
        return empty(StatusCode::BAD_REQUEST);
    };
    if msg["jsonrpc"] != "2.0" {
        return empty(StatusCode::BAD_REQUEST);
    }
    let Some(id) = msg.get("id") else {
        return empty(StatusCode::ACCEPTED);
    };
    let mut reply = json!({"jsonrpc":"2.0","id":id});
    match msg["method"].as_str().unwrap_or_default() {
        "initialize" => {
            reply["result"] = json!({"protocolVersion":"2025-06-18","serverInfo":{"name":"aaw","version":"1.0.0"},"capabilities":{"tools":{}}})
        }
        "ping" => reply["result"] = json!({}),
        "tools/list" => {
            reply["result"] = json!({"tools":[
                {"name":"list","description":"列出当前会话获准访问的 MCP 服务。传入 server 查询其工具。","inputSchema":{"type":"object","properties":{"server":{"type":"string"}},"additionalProperties":false}},
                {"name":"call","description":"调用当前会话已启用的 MCP 工具。","inputSchema":{"type":"object","properties":{"server":{"type":"string"},"tool":{"type":"string"},"arguments":{"type":"object"}},"required":["server","tool","arguments"],"additionalProperties":false}}
            ]})
        }
        "tools/call" => match context.route(&msg["params"]).await {
            Ok(result) => reply["result"] = result,
            Err(reason) => reply["error"] = json!({"code":-32000,"message":reason}),
        },
        _ => reply["error"] = json!({"code":-32601,"message":"不支持的 MCP 方法"}),
    }
    Ok(Response::builder()
        .header("content-type", "application/json")
        .body(Full::new(Bytes::from(reply.to_string())))
        .unwrap())
}
