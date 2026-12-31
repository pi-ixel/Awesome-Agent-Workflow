//! 本机 CodeAgent SDK 宿主。多个句柄可以共用 HTTP 连接，订阅及取消始终属于各自句柄。
mod binding;
mod discovery;
mod gateway;
mod install;
mod launcher;
mod project_workspace;
mod routes;
mod scope;
#[cfg(test)]
mod serve_tests;
mod sse;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod verification;
mod workspace_recovery;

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
fn disconnected(reason: &str) -> String {
    invalid(&format!("SDK_DISCONNECTED {reason}"))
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
    created: std::sync::atomic::AtomicBool,
    activating: tokio::sync::OnceCell<Result<()>>,
    connecting: tokio::sync::Mutex<()>,
    projects: Mutex<HashMap<std::path::PathBuf, project_workspace::Slot>>,
    missing_workspaces: Mutex<std::collections::HashSet<String>>,
    migrations: Mutex<std::collections::HashSet<String>>,
    attempted: Mutex<std::collections::HashSet<String>>,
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
            created: false.into(),
            activating: Default::default(),
            connecting: Default::default(),
            projects: Default::default(),
            missing_workspaces: Default::default(),
            migrations: Default::default(),
            attempted: Default::default(),
        }))
    }

    async fn send(
        self: &Arc<Self>,
        builder: RequestBuilder,
        authenticated: bool,
        method: &str,
    ) -> Result<Response> {
        let service = self.clone();
        tokio::task::spawn_blocking(move || service.discovery.check_listener())
            .await
            .map_err(|_| invalid("无法检查 CodeAgent 服务"))??;
        let builder = if authenticated {
            builder.bearer_auth(&self.discovery.token)
        } else {
            builder
        };
        let response = builder.send().await.map_err(|e| {
            if e.is_connect() || e.is_builder() {
                disconnected("无法连接本机 CodeAgent 服务")
            } else {
                unknown()
            }
        })?;
        let status = response.status();
        if !status.is_success() {
            // 错误正文可能含凭据或用户输入，禁止进入 IPC 和诊断日志。
            if status.as_u16() == 404 {
                // 仅报告已核准的方法名，区分会话、工作区、消息和事件流。
                return Err(format!("SDK_REJECTED CodeAgent HTTP 404（{method}）"));
            }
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
        let workspace = (method == "workspaces.get")
            .then(|| {
                params
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .flatten();
        let result = self.call(method, params, true).await;
        if let Some(id) = workspace {
            if result
                .as_ref()
                .is_err_and(|e| e == project_workspace::MISSING)
            {
                lock(&self.missing_workspaces).insert(id);
            } else if result.is_ok() {
                lock(&self.missing_workspaces).remove(&id);
            }
        }
        result
    }

    async fn call(
        self: &Arc<Self>,
        method: &str,
        params: Map<String, Value>,
        authenticated: bool,
    ) -> Result<Value> {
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
        let mut response = self
            .send(req.timeout(timeout), authenticated, method)
            .await?;
        if response.status() == 204 {
            return Ok(if method == "session.delete" {
                Value::Bool(true)
            } else {
                Value::Null
            });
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

    async fn verify(self: &Arc<Self>, serve: bool) -> Result<()> {
        let health = self.call("global.health", Map::new(), !serve).await?;
        if health["healthy"] != true || health["version"] != self.discovery.version {
            return Err(invalid(
                "本机 CodeAgent 健康检查失败或服务版本与发现记录不符",
            ));
        }
        // 所有入口都要验证凭据。只读查询配置目录，不加载用户项目、不创建会话。
        let params = Map::from_iter([
            ("directory".into(), json!(self.discovery.config_directory())),
            ("scope".into(), json!("project")),
            ("limit".into(), json!(1)),
        ]);
        let list = tokio::time::timeout(CONNECT, self.request("session.list", params))
            .await
            .map_err(|_| invalid("CodeAgent SDK 认证检查超时"))??;
        if !list.is_array() {
            return Err(invalid("CodeAgent SDK 会话列表响应格式不兼容"));
        }
        Ok(())
    }

    async fn stream(
        self: &Arc<Self>,
        directory: String,
    ) -> Result<Response> {
        let req = routes::stream(&self.client, &self.discovery.base, directory, None)?
            .header(ACCEPT, "text/event-stream");
        let response = tokio::time::timeout(CONNECT, self.send(req, true, "event.subscribe"))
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
    session: Option<Arc<scope::Session>>,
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
    managed: Vec<(Arc<Service>, Running)>,
    handles: HashMap<String, Lease>,
    writers: HashMap<(String, String), String>,
}

impl Registry {
    fn grant(
        &mut self,
        service: Arc<Service>,
        started: Option<Running>,
        session: Option<Arc<scope::Session>>,
    ) -> Result<Connection> {
        if self.handles.len() >= 128 {
            return Err(invalid("SDK 连接数已达上限"));
        }
        if let Some(running) = started {
            self.managed.push((service.clone(), running));
        }
        let handle = uuid::Uuid::new_v4().to_string();
        let version = service.discovery.version.clone();
        let plugins = session.as_ref().map(|s| s.names()).unwrap_or_default();
        self.handles.insert(
            handle.clone(),
            Lease {
                session,
                service,
                cancel: CancellationToken::new(),
                streams: HashMap::new(),
            },
        );
        self.release_idle();
        Ok(Connection {
            handle,
            version,
            plugins,
        })
    }

    // 只复用本次切换已核验的服务。会话权限、取消信号和订阅仍单独分配。
    fn lease_for_switch(
        &mut self,
        prepared: &str,
        source: Source,
        session: Arc<scope::Session>,
    ) -> Result<Connection> {
        if !session.restoring() {
            return Err(invalid("切换连接只能用于恢复原会话"));
        }
        let service = self
            .handles
            .get(prepared)
            .filter(|lease| lease.session.is_none())
            .ok_or_else(|| disconnected("切换连接已失效"))?
            .service
            .clone();
        let matches = match source {
            Source::External(discovery) => service.discovery == discovery,
            Source::Launch(spec) => self
                .reuse(&spec)?
                .is_some_and(|active| Arc::ptr_eq(&active, &service)),
        };
        if !matches {
            return Err(disconnected("CodeAgent 服务已变化，请重新切换"));
        }
        self.grant(service, None, Some(session))
    }

    fn claim(&mut self, identity: (String, String), handle: &str) -> Result<()> {
        let holder = self
            .writers
            .entry(identity)
            .or_insert_with(|| handle.to_owned());
        if holder != handle {
            return Err(invalid("该会话已有写入连接，请先关闭原连接"));
        }
        Ok(())
    }

    fn reuse(&mut self, spec: &launcher::Launch) -> Result<Option<Arc<Service>>> {
        let Some(index) = self.managed.iter().position(|(_, r)| &r.spec == spec) else {
            return Ok(None);
        };
        if !self.managed[index].1.alive()? {
            self.managed.remove(index);
            return Ok(None);
        }
        // opening 串行化检测。把正在核验的实例留在末位，旧句柄关闭时不会中断核验。
        let last = self.managed.len() - 1;
        self.managed.swap(index, last);
        Ok(Some(self.managed[last].0.clone()))
    }

    fn release_idle(&mut self) {
        // 保留最近检测的服务供确认切换复用。取消中的请求也会短暂持有 Arc，按实际句柄回收旧进程。
        let Some((latest, _)) = self.managed.last() else {
            return;
        };
        let latest = latest.clone();
        self.managed.retain(|(service, _)| {
            Arc::ptr_eq(service, &latest)
                || self
                    .handles
                    .values()
                    .any(|lease| Arc::ptr_eq(&lease.service, service))
        });
    }
}

#[derive(Default)]
pub(crate) struct CodeAgentHost {
    registry: Arc<Mutex<Registry>>,
    opening: tokio::sync::Mutex<()>,
    initializing: tokio::sync::Mutex<()>,
    dispatch: tokio::sync::RwLock<()>,
}

#[derive(Serialize)]
pub(crate) struct Connection {
    plugins: Vec<String>,
    handle: String,
    version: String,
}

impl CodeAgentHost {
    pub(crate) fn retire(&self) {
        let mut registry = lock(&self.registry);
        registry.generation = registry.generation.wrapping_add(1);
        registry.handles.clear();
        registry.writers.clear();
        let managed = std::mem::take(&mut registry.managed);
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
        let serve = matches!(&source, Source::Launch(spec) if spec.native);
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
                    Service::new(discovery)?
                }
            }
            Source::Launch(spec) => {
                let existing = lock(&self.registry).reuse(&spec)?;
                if let Some(service) = existing {
                    service
                } else {
                    let (service, running) = self.launch(spec).await?;
                    started = Some(running);
                    service
                }
            }
        };
        service.verify(serve).await?;
        let mut registry = lock(&self.registry);
        if registry.generation != generation {
            return Err(invalid("SDK 所属页面已关闭"));
        }
        registry.grant(service, started, None)
    }

    async fn launch(&self, spec: launcher::Launch) -> Result<(Arc<Service>, Running)> {
        let gateway = if spec.native {
            Some(gateway::Gateway::start(Arc::downgrade(&self.registry)).await?)
        } else {
            None
        };
        let (running, discovery) = tokio::task::spawn_blocking(move || spec.start(gateway))
            .await
            .map_err(|_| invalid("受管 CodeAgent 启动失败"))??;
        Ok((Service::new(discovery)?, running))
    }

    fn close(&self, handle: &str) {
        let mut registry = lock(&self.registry);
        registry.handles.remove(handle);
        registry.writers.retain(|_, owner| owner != handle);
        registry.release_idle();
    }

    async fn request(
        &self,
        handle: &str,
        method: &str,
        params: Map<String, Value>,
    ) -> Result<Value> {
        // 同一批打开操作在换服后重新取句柄，避免向已退役进程重发请求。
        let initializing = matches!(method, "session.get" | "session.create")
            && lock(&self.registry)
                .handles
                .get(handle)
                .and_then(|l| l.session.as_ref())
                .is_some_and(|s| !s.spec.roots.is_empty() && s.id().is_none());
        let _init = if initializing {
            Some(self.initializing.lock().await)
        } else {
            None
        };
        let _dispatch = if initializing {
            None
        } else {
            Some(self.dispatch.read().await)
        };
        let (service, cancel, session) = {
            let mut registry = lock(&self.registry);
            let lease = registry
                .handles
                .get(handle)
                .ok_or_else(|| disconnected("SDK 连接已释放"))?;
            let request = (
                lease.service.clone(),
                lease.cancel.clone(),
                lease.session.clone(),
            );
            if let Some(session) = &request.2
                && scope::writes_session(method)
            {
                let id = session
                    .write_id(method)
                    .ok_or_else(|| invalid("会话尚未完成校验"))?;
                registry.claim((request.0.discovery.config_directory(), id), handle)?;
            }
            request
        };
        tokio::select! {
            biased;
            _=cancel.cancelled()=> Err(unknown()),
            result=async {
                if let Some(session)=session {
                    session.request_with_host(&service,method,params,Some((self, handle))).await
                }else{ service.request(method,params).await }
            }=>if cancel.is_cancelled(){Err(unknown())}else{result},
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
        let (service, guard, session) = {
            let mut registry = lock(&self.registry);
            let lease = registry
                .handles
                .get_mut(&handle)
                .ok_or_else(|| disconnected("SDK 连接已释放"))?;
            if lease
                .session
                .as_ref()
                .is_some_and(|s| !s.directory(&directory) || !s.can_subscribe(workspace.as_deref()))
            {
                return Err(invalid("会话订阅目录与连接不符"));
            }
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
                lease.session.clone(),
            )
        };
        let response = tokio::select! {
            biased;
            _=guard.cancel.cancelled()=>return Err(invalid("SDK 订阅已关闭")),
            result=service.stream(directory)=>result?,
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
                        if session.as_ref().is_some_and(|s| !s.event(&event)) {
                            return Ok(());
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

/// 经应用共用端点（agent_tools.rs）给会话的内置工具。新增一组时要加在这里，
/// 否则 SDK 模式的会话打不开。
fn shared_tools(name: &str) -> Option<&'static str> {
    ["aaw-task-board", "aaw-supervisor", "aaw-workflow-result"]
        .into_iter()
        .find(|known| *known == name)
}

// 不使用前端提供的地址建立连接。每种工具必须先在本机宿主登记，且只复制核验过的凭据。
async fn validated_builtin(
    app: &tauri::AppHandle,
    scope: &scope::Scope,
    server: &Value,
) -> Result<(&'static str, Value)> {
    use tauri::Manager;
    let denied = || invalid("会话工具未登记或授权已失效");
    let header = &server["headers"][0];
    let token = header["value"].as_str().and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| !s.is_empty()).ok_or_else(denied)?;
    if server["type"] != "http" || header["name"] != "Authorization" {
        return Err(denied());
    }
    let name = server["name"].as_str().ok_or_else(denied)?;
    let (name, url) = if let Some(name) = shared_tools(name) {
        let host = app.state::<crate::agent_tools::AgentToolsHost>();
        (name, host.registered_url(token).await)
    } else {
        match name {
            "aaw-visual" => ("aaw-visual", app.state::<crate::visual_guide::VisualGuideHost>()
                .registered_url(token).await),
            name => {
                let id = name.strip_prefix("aaw-browser-").ok_or_else(denied)?;
                let browser = app.state::<crate::browser::host::BrowserHost>();
                let registry = lock(&browser.mcp);
                let url = registry.endpoints.get(id).filter(|e| {
                    !e.revoked && scope.allows_endpoint(e.session_id.as_deref()) && e.token == token
                }).map(|e| e.url.clone());
                ("browser", url)
            }
        }
    };
    let url = url.filter(|u| server["url"] == *u).ok_or_else(denied)?;
    Ok((name, json!({"type":"http","url":url,"headers":{"Authorization":format!("Bearer {token}")}})))
}

#[tauri::command]
pub(crate) async fn codeagent_sdk_open(
    webview: Webview,
    host: State<'_, CodeAgentHost>,
    binary_path: String,
    scope: Option<scope::Scope>,
    prepared_handle: Option<String>,
) -> Result<Connection> {
    use tauri::Manager;
    main_only(&webview)?;
    let Some(mut scope) = scope else {
        if prepared_handle.is_some() {
            return Err(invalid("切换恢复缺少会话范围"));
        }
        return host.connect(binary_path, None).await;
    };
    scope.check()?;
    let app = webview.app_handle();
    let mut plugins = if scope.deleting() {
        crate::mcp_management::empty_plugins()
    } else {
        crate::mcp_management::sdk_plugins(app, &scope.project).await?
    };
    for server in std::mem::take(&mut scope.servers) {
        let (name, entry) = validated_builtin(app, &scope, &server).await?;
        if plugins.servers.insert(name.into(), entry).is_some() {
            return Err(invalid("会话工具与项目配置重名，请检查 MCP 设置"));
        }
    }
    let has_plugins = !plugins.servers.is_empty();
    let session = Arc::new(scope::Session::new(
        scope,
        plugins,
        crate::storage_location::data_dir(app)?,
    ));
    let discover = move || {
        let src = launcher::configured(binary_path, None)?;
        if has_plugins && !matches!(&src, Source::Launch(spec) if spec.native) {
            return Err(invalid("当前外部服务不支持共享会话工具"));
        }
        Ok(src)
    };
    if let Some(prepared) = prepared_handle {
        let source = tokio::task::spawn_blocking(discover)
            .await
            .map_err(|_| invalid("无法读取 CodeAgent 启动配置"))??;
        return lock(&host.registry).lease_for_switch(&prepared, source, session);
    }
    let mut result = host.prepare(discover).await?;
    let mut registry = lock(&host.registry);
    let lease = registry
        .handles
        .get_mut(&result.handle)
        .ok_or_else(|| disconnected("会话连接已释放"))?;
    result.plugins = session.names();
    lease.session = Some(session);
    Ok(result)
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
    client_request(&host, handle, method, params).await
}

async fn client_request(
    host: &CodeAgentHost,
    handle: String,
    method: String,
    params: Map<String, Value>,
) -> Result<Value> {
    if !scope::catalog_read(&method)
        && lock(&host.registry)
            .handles
            .get(&handle)
            .is_none_or(|lease| lease.session.is_none())
    {
        return Err(invalid("目录查询连接不允许执行该操作"));
    }
    let value = host.request(&handle, &method, params).await?;
    // 项目和全局配置可能包含凭据。输入框只需要模型标识。
    if matches!(method.as_str(), "config.get" | "global.config.get") {
        let model = &value["model"];
        let name = model.as_str().map(str::to_string).or_else(|| {
            let provider = model.get("providerID")?.as_str()?;
            let id = model.get("id").or_else(|| model.get("modelID"))?.as_str()?;
            Some(format!("{provider}/{id}"))
        });
        return Ok(serde_json::json!({ "model": name }));
    }
    Ok(value)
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
    if lock(&host.registry).handles.get(&handle).is_none_or(|l| {
        l.session
            .as_ref()
            .is_none_or(|s| !s.can_subscribe(workspace.as_deref()))
    }) {
        return Err(invalid("订阅需要经过核验的会话连接"));
    }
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
