//! 本机 CodeAgent SDK 宿主。多个句柄可以共用 HTTP 连接，订阅及取消始终属于各自句柄。
mod discovery;
mod launcher;
mod routes;
mod sse;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod verification;

use discovery::Discovery;
use launcher::{Running, Source};
use reqwest::{
    Client, RequestBuilder, Response,
    header::{ACCEPT, CONTENT_TYPE},
};
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tauri::{State, Webview, ipc::Channel};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

type Result<T> = std::result::Result<T, String>;

const MAX_BODY: usize = 32 * 1024 * 1024;
const CONNECT: Duration = Duration::from_secs(10);
const TIMEOUT: Duration = Duration::from_secs(60);

fn invalid(reason: &str) -> String {
    format!("SDK_NOT_SENT {reason}")
}
fn unsupported(reason: &str) -> String {
    format!("SDK_UNSUPPORTED {reason}")
}
fn unknown() -> String {
    "SDK_UNKNOWN 未收到有效的 CodeAgent 响应，请核对执行结果".into()
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn main_only(webview: &Webview) -> Result<()> {
    if webview.label() != "main" {
        return Err(invalid("只有主窗口可以访问 CodeAgent SDK"));
    }
    Ok(())
}

struct Service {
    discovery: Discovery,
    client: Client,
    requests: Semaphore,
}

impl Service {
    fn new(discovery: Discovery) -> Result<Arc<Self>> {
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(CONNECT)
            .pool_max_idle_per_host(8)
            .build()
            .map_err(|_| invalid("无法创建本机 CodeAgent 客户端"))?;
        Ok(Arc::new(Self {
            discovery,
            client,
            requests: Semaphore::new(32),
        }))
    }

    async fn send(self: &Arc<Self>, builder: RequestBuilder) -> Result<Response> {
        let service = self.clone();
        tokio::task::spawn_blocking(move || service.discovery.check_listener())
            .await
            .map_err(|_| invalid("无法检查 CodeAgent 服务"))??;
        let response = builder
            .bearer_auth(&self.discovery.token)
            .send()
            .await
            .map_err(|e| {
                if e.is_connect() || e.is_builder() {
                    invalid("无法连接本机 CodeAgent 服务")
                } else {
                    unknown()
                }
            })?;
        let status = response.status();
        if !status.is_success() {
            // 错误正文可能含凭据或用户输入，禁止进入 IPC 和诊断日志。
            let code = if status.is_client_error() && status.as_u16() != 408 {
                "SDK_REJECTED"
            } else {
                "SDK_UNKNOWN"
            };
            return Err(format!("{code} CodeAgent HTTP {}", status.as_u16()));
        }
        Ok(response)
    }

    async fn request(self: &Arc<Self>, method: &str, params: Map<String, Value>) -> Result<Value> {
        let req = routes::request(&self.client, &self.discovery.base, method, params)?;
        let _permit = self
            .requests
            .try_acquire()
            .map_err(|_| invalid("CodeAgent 并发请求已达上限"))?;
        let timeout = if method == "global.health" {
            CONNECT
        } else {
            TIMEOUT
        };
        let mut response = self.send(req.timeout(timeout)).await?;
        if response.status() == 204 {
            return Ok(Value::Null);
        }
        if response
            .content_length()
            .is_some_and(|n| n > MAX_BODY as u64)
        {
            return Err(unknown());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unknown())? {
            if bytes.len() + chunk.len() > MAX_BODY {
                return Err(unknown());
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() {
            return Ok(Value::Null);
        }
        let mut value: Value = serde_json::from_slice(&bytes).map_err(|_| unknown())?;
        let sensitive = method.contains("config")
            || method.starts_with("provider.")
            || method.starts_with("mcp.")
            || method.starts_with("workspaces.");
        redact(&mut value, &self.discovery.token, sensitive);
        Ok(value)
    }

    async fn health(self: &Arc<Self>) -> Result<()> {
        let health = self.request("global.health", Map::new()).await?;
        if health["healthy"] != true || health["version"] != self.discovery.version {
            return Err(invalid(
                "本机 CodeAgent 健康检查失败或服务版本与发现记录不符",
            ));
        }
        Ok(())
    }

    async fn stream(
        self: &Arc<Self>,
        directory: String,
        workspace: Option<String>,
    ) -> Result<Response> {
        let req = routes::stream(&self.client, &self.discovery.base, directory, workspace)?
            .header(ACCEPT, "text/event-stream");
        let response = tokio::time::timeout(CONNECT, self.send(req))
            .await
            .map_err(|_| invalid("CodeAgent 事件流连接超时"))??;
        if !response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(';').next())
            .is_some_and(|s| s.trim().eq_ignore_ascii_case("text/event-stream"))
        {
            return Err(invalid("CodeAgent 未返回事件流"));
        }
        Ok(response)
    }
}

fn redact(value: &mut Value, token: &str, sensitive: bool) {
    match value {
        Value::String(s) if s.contains(token) => *s = s.replace(token, "[已隐藏]"),
        Value::Array(a) => {
            for item in a {
                redact(item, token, sensitive);
            }
        }
        Value::Object(obj) => {
            obj.retain(|key, _| !key.contains(token));
            for (key, item) in obj {
                let secret = sensitive
                    && matches!(
                        key.to_ascii_lowercase().replace(['-', '_'], "").as_str(),
                        "key"
                            | "apikey"
                            | "password"
                            | "secret"
                            | "clientsecret"
                            | "access"
                            | "refresh"
                            | "token"
                            | "authtoken"
                            | "accesstoken"
                            | "refreshtoken"
                            | "authorization"
                            | "cookie"
                            | "headers"
                            | "credential"
                            | "credentials"
                            | "env"
                            | "environment"
                    );
                if secret {
                    *item = Value::Null;
                } else {
                    redact(item, token, sensitive);
                }
            }
        }
        _ => {}
    }
}

struct Lease {
    service: Arc<Service>,
    cancel: CancellationToken,
    streams: HashMap<String, Arc<CancellationToken>>,
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

#[derive(Default)]
struct Registry {
    generation: u64,
    managed: Option<(Arc<Service>, Running)>,
    handles: HashMap<String, Lease>,
}

#[derive(Default)]
pub(crate) struct CodeAgentHost {
    registry: Arc<Mutex<Registry>>,
    opening: tokio::sync::Mutex<()>,
}

#[derive(Serialize)]
pub(crate) struct Connection {
    handle: String,
    version: String,
}

impl CodeAgentHost {
    pub(crate) fn retire(&self) {
        let mut registry = lock(&self.registry);
        registry.generation = registry.generation.wrapping_add(1);
        registry.handles.clear();
        let managed = registry.managed.take();
        drop(registry);
        drop(managed);
    }

    #[cfg(test)]
    async fn open(
        &self,
        discover: impl FnOnce() -> Result<Discovery> + Send + 'static,
    ) -> Result<Connection> {
        self.prepare(move || discover().map(Source::External)).await
    }

    async fn connect(&self, binary: String, config: Option<String>) -> Result<Connection> {
        self.prepare(move || launcher::configured(binary, config))
            .await
    }

    async fn prepare(
        &self,
        discover: impl FnOnce() -> Result<Source> + Send + 'static,
    ) -> Result<Connection> {
        let generation = lock(&self.registry).generation;
        let _gate = self.opening.lock().await;
        let source = tokio::task::spawn_blocking(discover)
            .await
            .map_err(|_| invalid("无法读取 CodeAgent 启动配置"))??;
        if lock(&self.registry).generation != generation {
            return Err(invalid("SDK 所属页面已关闭"));
        }
        let mut started = None;
        let service = match source {
            Source::External(discovery) => {
                let existing = lock(&self.registry)
                    .handles
                    .values()
                    .find(|l| l.service.discovery == discovery)
                    .map(|l| l.service.clone());
                if let Some(service) = existing {
                    service
                } else {
                    let service = Service::new(discovery)?;
                    service.health().await?;
                    service
                }
            }
            Source::Launch(spec) => {
                let existing = {
                    let mut registry = lock(&self.registry);
                    match registry.managed.as_mut() {
                        Some((service, running)) if running.spec == spec => {
                            if running.alive()? {
                                Some(service.clone())
                            } else {
                                registry.managed = None;
                                None
                            }
                        }
                        Some(_) => return Err(invalid("本窗口已有其他受管 CodeAgent 配置")),
                        None => None,
                    }
                };
                if let Some(service) = existing {
                    service
                } else {
                    let (running, discovery) = tokio::task::spawn_blocking(move || spec.start())
                        .await
                        .map_err(|_| invalid("受管 CodeAgent 启动失败"))??;
                    let service = Service::new(discovery)?;
                    service.health().await?;
                    started = Some(running);
                    service
                }
            }
        };
        let mut registry = lock(&self.registry);
        if registry.generation != generation {
            return Err(invalid("SDK 所属页面已关闭"));
        }
        if registry.handles.len() >= 128 {
            return Err(invalid("SDK 连接数已达上限"));
        }
        if let Some(running) = started {
            registry.managed = Some((service.clone(), running));
        }
        let handle = uuid::Uuid::new_v4().to_string();
        let version = service.discovery.version.clone();
        registry.handles.insert(
            handle.clone(),
            Lease {
                service,
                cancel: CancellationToken::new(),
                streams: HashMap::new(),
            },
        );
        Ok(Connection { handle, version })
    }

    fn close(&self, handle: &str) {
        lock(&self.registry).handles.remove(handle);
    }

    async fn request(
        &self,
        handle: &str,
        method: &str,
        params: Map<String, Value>,
    ) -> Result<Value> {
        let (service, cancel) = {
            let registry = lock(&self.registry);
            let lease = registry
                .handles
                .get(handle)
                .ok_or_else(|| invalid("SDK 连接已释放"))?;
            (lease.service.clone(), lease.cancel.clone())
        };
        tokio::select! {
            biased;
            _=cancel.cancelled()=> Err(unknown()),
            result=service.request(method,params)=>result,
        }
    }

    fn unsubscribe(&self, handle: &str, subscription: &str) {
        if let Some(lease) = lock(&self.registry).handles.get_mut(handle)
            && let Some(token) = lease.streams.remove(subscription)
        {
            token.cancel();
        }
    }

    async fn subscribe(
        &self,
        handle: String,
        directory: String,
        workspace: Option<String>,
        subscription: String,
        channel: Channel<Value>,
    ) -> Result<()> {
        let (service, guard) = {
            let mut registry = lock(&self.registry);
            let lease = registry
                .handles
                .get_mut(&handle)
                .ok_or_else(|| invalid("SDK 连接已释放"))?;
            if subscription.is_empty()
                || subscription.len() > 256
                || lease.streams.contains_key(&subscription)
                || lease.streams.len() >= 64
            {
                return Err(invalid("事件订阅标识无效、重复或订阅数已达上限"));
            }
            let cancel = Arc::new(lease.cancel.child_token());
            lease.streams.insert(subscription.clone(), cancel.clone());
            (
                lease.service.clone(),
                StreamGuard {
                    registry: self.registry.clone(),
                    handle,
                    subscription,
                    cancel,
                },
            )
        };
        let response = tokio::select! {
            biased;
            _=guard.cancel.cancelled()=>return Err(invalid("SDK 订阅已关闭")),
            result=service.stream(directory,workspace)=>result?,
        };
        tokio::spawn(async move {
            let mut decoder = sse::Decoder::default();
            let mut response = response;
            loop {
                let chunk = tokio::select! {
                    biased;
                    _=guard.cancel.cancelled()=>return,
                    result=tokio::time::timeout(TIMEOUT,response.chunk())=>result,
                };
                let Ok(Ok(Some(bytes))) = chunk else {
                    break;
                };
                if decoder
                    .feed(&bytes, |mut event| {
                        if guard.cancel.is_cancelled() {
                            return Err(());
                        }
                        redact(&mut event, &service.discovery.token, false);
                        channel.send(event).map_err(|_| ())
                    })
                    .is_err()
                {
                    break;
                }
            }
            if !guard.cancel.is_cancelled() {
                drop(guard);
                let _ = channel.send(json!({"type":"transport.disconnected"}));
            }
        });
        Ok(())
    }
}

// 订阅可能在握手中被释放。只清除本代条目，允许调用方复用同一个订阅名重连。
struct StreamGuard {
    registry: Arc<Mutex<Registry>>,
    handle: String,
    subscription: String,
    cancel: Arc<CancellationToken>,
}
impl Drop for StreamGuard {
    fn drop(&mut self) {
        if let Some(lease) = lock(&self.registry).handles.get_mut(&self.handle)
            && lease
                .streams
                .get(&self.subscription)
                .is_some_and(|t| Arc::ptr_eq(t, &self.cancel))
        {
            lease.streams.remove(&self.subscription);
        }
    }
}

#[tauri::command]
pub(crate) async fn codeagent_sdk_open(
    webview: Webview,
    host: State<'_, CodeAgentHost>,
    binary_path: String,
    config_dir: Option<String>,
) -> Result<Connection> {
    main_only(&webview)?;
    host.connect(binary_path, config_dir).await
}

#[tauri::command]
pub(crate) async fn codeagent_sdk_request(
    webview: Webview,
    host: State<'_, CodeAgentHost>,
    handle: String,
    method: String,
    params: Map<String, Value>,
) -> Result<Value> {
    main_only(&webview)?;
    host.request(&handle, &method, params).await
}

#[tauri::command]
pub(crate) async fn codeagent_sdk_subscribe(
    webview: Webview,
    host: State<'_, CodeAgentHost>,
    handle: String,
    directory: String,
    workspace: Option<String>,
    subscription: String,
    channel: Channel<Value>,
) -> Result<()> {
    main_only(&webview)?;
    host.subscribe(handle, directory, workspace, subscription, channel)
        .await
}

#[tauri::command]
pub(crate) fn codeagent_sdk_unsubscribe(
    webview: Webview,
    host: State<'_, CodeAgentHost>,
    handle: String,
    subscription: String,
) -> Result<()> {
    main_only(&webview)?;
    host.unsubscribe(&handle, &subscription);
    Ok(())
}

#[tauri::command]
pub(crate) fn codeagent_sdk_close(
    webview: Webview,
    host: State<'_, CodeAgentHost>,
    handle: String,
) -> Result<()> {
    main_only(&webview)?;
    host.close(&handle);
    Ok(())
}
