//! 会话绑定在宿主侧。目录查询句柄不能升级为写句柄，首次派发没有自动重试。
pub(super) use super::project_workspace::ProjectBinding;
use super::*;
use serde::Deserialize;
use std::{collections::HashSet, path::Path, sync::atomic::Ordering};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    pub(super) directory: String,
    pub(super) project: String,
    pub(super) roots: Vec<String>,
    source: Option<String>,
    parent: Option<String>,
    operation: String,
    pub(super) servers: Vec<Value>,
}

pub(super) fn key(s: &str) -> String {
    let value = s.replace('\\', "/");
    let value = value.trim_end_matches('/');
    if cfg!(windows) {
        value.to_lowercase()
    } else {
        value.to_owned()
    }
}
pub(super) fn field<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k)?.as_str().filter(|s| !s.trim().is_empty())
}
// ACP 旧会话可能返回 default。它不对应 /workspaces/{id} 中的实体。
pub(super) fn workspace_id<'a>(v: &'a Value, name: &str) -> Option<&'a str> {
    field(v, name).map(str::trim).filter(|s| *s != "default")
}
pub(super) fn wrong() -> String {
    invalid("会话、项目目录或工具归属不一致，请重新打开原会话")
}
fn permission() -> String {
    invalid("无法确认 CodeAgent 正常审批模式，已暂停本次执行")
}

impl Scope {
    pub(super) fn allows_endpoint(&self, owner: Option<&str>) -> bool {
        owner.is_none() || (self.operation == "session.get" && owner == self.source.as_deref())
    }
    pub(super) fn deleting(&self) -> bool {
        self.operation == "session.delete"
    }
    pub(super) fn check(&self) -> Result<()> {
        if !matches!(
            self.operation.as_str(),
            "session.create" | "session.get" | "session.fork" | "session.delete"
        ) || (self.deleting() && !self.servers.is_empty())
            || (self.operation == "session.create") != self.source.is_none()
            || self.source.as_ref().is_some_and(|s| s.trim().is_empty())
        {
            return Err(wrong());
        }
        if !Path::new(&self.project).is_absolute() || !Path::new(&self.directory).is_absolute() {
            return Err(wrong());
        }
        let mut paths = HashSet::new();
        for dir in std::iter::once(&self.directory).chain(self.roots.iter()) {
            let path = std::fs::canonicalize(dir).map_err(|_| wrong())?;
            if !path.is_dir() || !paths.insert(key(&path.to_string_lossy())) {
                return Err(wrong());
            }
        }
        if key(&self.directory) != key(&self.project) {
            let git = |cwd: &str| -> Result<std::path::PathBuf> {
                let dot = std::path::Path::new(cwd).join(".git");
                if dot.is_dir() {
                    return dot.canonicalize().map_err(|_| wrong());
                }
                let pointer = std::fs::read_to_string(&dot).map_err(|_| wrong())?;
                let dir =
                    Path::new(cwd).join(pointer.trim().strip_prefix("gitdir: ").ok_or_else(wrong)?);
                let back = std::fs::read_to_string(dir.join("gitdir")).map_err(|_| wrong())?;
                if dir.join(back.trim()).canonicalize().map_err(|_| wrong())?
                    != dot.canonicalize().map_err(|_| wrong())?
                {
                    return Err(wrong());
                }
                let common = std::fs::read_to_string(dir.join("commondir")).map_err(|_| wrong())?;
                dir.join(common.trim()).canonicalize().map_err(|_| wrong())
            };
            if git(&self.directory)? != git(&self.project)? {
                return Err(wrong());
            }
        }
        Ok(())
    }
    pub(super) fn check_roots(&self, info: &Value) -> Result<()> {
        if field(info, "cwd").is_none_or(|d| key(d) != key(&self.directory))
            || field(info, "directory").is_some_and(|d| key(d) != key(&self.directory))
        {
            return Err(wrong());
        }
        let mut wanted = self.roots.iter().map(|s| key(s)).collect::<HashSet<_>>();
        if let Some(roots) = info.get("additional_roots") {
            for root in roots.as_array().ok_or_else(wrong)? {
                if !wanted.remove(&key(root.as_str().ok_or_else(wrong)?)) {
                    return Err(wrong());
                }
            }
        }
        if !wanted.is_empty() {
            return Err(wrong());
        }
        Ok(())
    }
    fn native_workspace<'a>(&self, info: &'a Value) -> Result<Option<&'a str>> {
        let workspace = workspace_id(info, "workspaceID");
        if info
            .get("workspaceID")
            .is_some_and(|v| !v.is_null() && !v.is_string())
        {
            return Err(wrong());
        }
        // 原生回读必须带真实 ID，绝不把多目录静默变成单目录。
        if workspace.is_none() && !self.roots.is_empty() {
            return Err(invalid(
                "原会话未绑定关联目录，已保留原会话和草稿，请使用原连接继续",
            ));
        }
        Ok(workspace)
    }
    fn identity(&self, info: &Value, method: &str) -> Result<(String, Option<String>)> {
        let id = field(info, "id").ok_or_else(wrong)?;
        if field(info, "directory").is_none_or(|d| key(d) != key(&self.directory))
            || (method == "session.get"
                && self.source.is_some()
                && self.source.as_deref() != Some(id))
            || (method == "session.fork"
                && (field(info, "parentID") != self.source.as_deref()
                    || self.source.as_deref() == Some(id)))
            || (method != "session.fork"
                && self
                    .parent
                    .as_ref()
                    .is_some_and(|p| field(info, "parentID") != Some(p.as_str())))
        {
            return Err(wrong());
        }
        let workspace = self.native_workspace(info)?;
        if method != "session.get" && field(info, "permission_mode") != Some("default") {
            return Err(permission());
        }
        Ok((id.into(), workspace.map(str::to_owned)))
    }
}

#[derive(Default)]
struct Bound {
    pending: Option<binding::Pending>,
    id: Option<String>,
    workspace: Option<String>,
    started: bool,
    requests: HashSet<(String, String)>,
    invalid: bool,
    calls: gateway::Calls,
}

pub(super) struct Session {
    pub spec: Scope,
    state: Mutex<Bound>,
    tool_event: tokio::sync::Notify,
    data: std::path::PathBuf,
    pub(super) plugins: crate::mcp_management::SessionPlugins,
    pub(super) upstream: gateway::Upstreams,
}

pub(super) fn writes_session(method: &str) -> bool {
    matches!(
        method,
        "session.delete"
            | "session.promptAsync"
            | "session.command"
            | "session.summarize"
            | "session.abort"
            | "session.revert"
            | "permission.reply"
            | "question.reply"
            | "question.reject"
    )
}

pub(super) fn catalog_read(method: &str) -> bool {
    matches!(
        method,
        "global.health"
            | "config.get"
            | "global.config.get"
            | "config.providers"
            | "provider.list"
            | "command.list"
            | "session.list"
            | "session.get"
            | routes::MESSAGE_PAGE
            | "session.children"
            | "session.status"
            | "skill.list"
            | "workspaces.get"
            | "workspaces.list"
            | "mcp.status"
    )
}
impl Session {
    pub(super) fn project_workspace(&self) -> project_workspace::Project<'_> {
        project_workspace::Project {
            spec: &self.spec,
            data: &self.data,
        }
    }
    pub(super) fn restoring(&self) -> bool {
        self.spec.operation == "session.get"
    }

    pub fn new(
        spec: Scope,
        plugins: crate::mcp_management::SessionPlugins,
        data: std::path::PathBuf,
    ) -> Self {
        Self {
            spec,
            plugins,
            upstream: Default::default(),
            data,
            state: Mutex::new(Bound::default()),
            tool_event: Default::default(),
        }
    }
    pub fn names(&self) -> Vec<String> {
        if self.plugins.servers.is_empty() {
            vec![]
        } else {
            vec!["plugin:aaw:session".into()]
        }
    }
    pub fn directory(&self, dir: &str) -> bool {
        key(dir) == key(&self.spec.directory)
    }
    pub(super) fn binding_pending(&self) -> bool {
        lock(&self.state).pending.is_some()
    }
    pub fn id(&self) -> Option<String> {
        lock(&self.state).id.clone()
    }
    pub fn write_id(&self, method: &str) -> Option<String> {
        if self.spec.deleting() && method == "session.delete" {
            return self.spec.source.clone();
        }
        self.id()
    }
    pub fn can_subscribe(&self, workspace: Option<&str>) -> bool {
        let state = lock(&self.state);
        !state.invalid && state.id.is_some() && state.workspace.as_deref() == workspace
    }
    pub(super) fn identity_record(
        &self,
        config: &str,
        id: &str,
        workspace: Option<&str>,
        parent: Option<&str>,
    ) -> (std::path::PathBuf, Value) {
        self.project_workspace()
            .identity_record(config, id, workspace, parent)
    }

    // 首次核对后记录原生身份。旧服务丢失 workspace 字段时，不能退回单目录假设。
    fn remember(
        &self,
        config: &str,
        id: &str,
        workspace: Option<&str>,
        parent: Option<&str>,
    ) -> Result<()> {
        use crate::storage_preferences::{read_record, write_record};
        static WRITER: Mutex<()> = Mutex::new(());
        let _guard = lock(&WRITER);
        let (path, value) = self.identity_record(config, id, workspace, parent);
        if let Some(mut previous) = read_record::<Option<Value>>(&path)? {
            if previous["workspace"] == "default" {
                previous["workspace"] = Value::Null;
            }
            // 旧候选版为目录清单另存的映射不参与原生身份核对。
            previous
                .as_object_mut()
                .ok_or_else(wrong)?
                .remove("projectWorkspace");
            let legacy = previous
                .as_object_mut()
                .ok_or_else(wrong)?
                .remove("roots")
                .is_some();
            let first_open = previous.get("parent").is_none();
            if first_open {
                previous["parent"] = json!(parent);
            }
            if previous != value {
                return Err(wrong());
            }
            if !first_open && !legacy {
                return Ok(());
            }
        }
        write_record(&path, &value)
    }
    pub fn event(&self, event: &Value) -> bool {
        let props = &event["properties"];
        let mut state = lock(&self.state);
        let Some(id) = state.id.as_deref() else {
            return false;
        };
        if field(event, "directory").is_some_and(|dir| !self.directory(dir))
            // 外层 default 是事件订阅路由名。真实绑定只看当前会话和 info.workspaceID。
            || workspace_id(event,"workspace").is_some_and(|id| Some(id)!=state.workspace.as_deref())
        {
            return false;
        }
        let kind = field(event, "type").unwrap_or_default();
        let owner = field(props, "sessionID")
            .or_else(|| field(&props["part"], "sessionID"))
            .or_else(|| field(&props["info"], "sessionID"))
            .or_else(|| {
                kind.starts_with("session.")
                    .then(|| field(&props["info"], "id"))
                    .flatten()
            });
        if state.invalid
            || [
                field(props, "sessionID"),
                field(&props["part"], "sessionID"),
                field(&props["info"], "sessionID"),
                kind.starts_with("session.")
                    .then(|| field(&props["info"], "id"))
                    .flatten(),
            ]
            .into_iter()
            .flatten()
            .any(|other| other != id)
        {
            return false;
        }
        if owner.is_none() && (kind.starts_with("message.") || kind.starts_with("session.")) {
            return false;
        }
        let owned = owner == Some(id);
        if owned {
            state.calls.observe(kind, props);
            if kind == "message.part.updated" && props["part"]["type"] == "tool" {
                self.tool_event.notify_waiters();
            }
        }
        if kind.starts_with("permission.") || kind.starts_with("question.") {
            if !owned {
                return false;
            }
            let family = kind.split('.').next().unwrap_or_default();
            if let Some(req) = field(props, "id") {
                state.requests.insert((family.into(), req.into()));
            }
            if let Some(req) = field(props, "requestID") {
                state.requests.remove(&(family.into(), req.into()));
            }
        }
        if kind == "session.updated" && owner.is_some() {
            let info = &props["info"];
            if info.get("workspaceID").is_some()
                && workspace_id(info, "workspaceID") != state.workspace.as_deref()
                || field(info, "directory").is_some_and(|d| !self.directory(d))
            {
                state.invalid = true;
            }
        }
        true
    }

    pub(super) async fn take_call(&self, sid: &str, call: &str, params: &Value) -> bool {
        // HTTP 和事件流不保证相对顺序。只等待尚未到达的调用，重放和参数不符立即拒绝。
        let wait = async {
            loop {
                let notified = self.tool_event.notified();
                {
                    let mut state = lock(&self.state);
                    if state.invalid || state.id.as_deref() != Some(sid) {
                        return false;
                    }
                    if state.calls.observed(call) {
                        return state.calls.take(call, params);
                    }
                }
                notified.await;
            }
        };
        tokio::time::timeout(std::time::Duration::from_millis(300), wait)
            .await
            .unwrap_or(false)
    }

    fn check(&self, method: &str, p: &Map<String, Value>) -> Result<bool> {
        let mut state = lock(&self.state);
        let string = |name: &str| p.get(name).and_then(Value::as_str);
        if !catalog_read(method)
            && !writes_session(method)
            && !matches!(
                method,
                "session.context"
                    | "session.confirmBinding"
                    | "session.diff"
                    | "workspaces.skills"
                    | "workspaces.tools"
                    | "session.create"
                    | "session.fork"
                    | "permission.list"
                    | "question.list"
                    | "mcp.connect"
                    | "mcp.disconnect"
                    | "server.reload"
            )
        {
            return Err(wrong());
        }
        // 单条会话撤权由本机会话代理处理，不能断开整个 serve 共用的入口。
        if method == "mcp.disconnect" && string("name") == Some("plugin:aaw:session") {
            return Err(wrong());
        }
        if method == "server.reload"
            && (string("scope") != Some("project") || p.get("types") != Some(&json!(["mcp"])))
        {
            return Err(wrong());
        }
        if matches!(
            method,
            "session.context" | "session.diff" | "session.confirmBinding"
        ) && (state.id.is_none() || string("sessionID") != state.id.as_deref())
        {
            return Err(wrong());
        }
        if state.invalid
            || string("directory").is_some_and(|d| !self.directory(d))
            || p.contains_key("workspace")
            || string("workspaceId").is_some_and(|w| Some(w) != state.workspace.as_deref())
            || string("sessionID")
                .is_some_and(|s| Some(s) != state.id.as_deref().or(self.spec.source.as_deref()))
        {
            return Err(wrong());
        }
        if state.pending.is_some() && writes_session(method) {
            return Err(invalid("正在核对原会话历史，暂不能写入"));
        }
        let opening = state.id.is_none() && method == self.spec.operation;
        if (method == "session.delete" || self.spec.deleting()) && !opening {
            return Err(wrong());
        }
        if state.id.is_none()
            && !opening
            && !(self.spec.operation == "session.fork" && method == routes::MESSAGE_PAGE)
        {
            return Err(wrong());
        }
        if !opening && matches!(method, "session.create" | "session.fork") {
            return Err(wrong());
        }
        if matches!(method, "session.create" | "session.promptAsync")
            && string("permission_mode") != Some("default")
            || p.contains_key("permission")
            || p.contains_key("access_mode")
        {
            return Err(permission());
        }
        if p.contains_key("workspaceID") || p.contains_key("parentID") {
            return Err(wrong());
        }
        if matches!(
            method,
            "permission.reply" | "question.reply" | "question.reject"
        ) {
            let family = method.split('.').next().unwrap_or_default();
            if !state.requests.remove(&(
                family.into(),
                string("requestID").unwrap_or_default().into(),
            )) {
                return Err(wrong());
            }
        }
        if matches!(
            method,
            "global.config.update"
                | "config.update"
                | "session.update"
                | "mcp.add"
                | "mcp.remove"
                | "skills.add"
                | "skills.remove"
        ) {
            return Err(wrong());
        }
        if opening {
            if string("directory").is_none() || string("sessionID") != self.spec.source.as_deref() {
                return Err(wrong());
            }
            if state.started {
                return Err(invalid("首次请求已发出，不能重复创建"));
            }
            state.started = true;
        }
        Ok(opening)
    }
    #[cfg(test)]
    pub async fn request(
        &self,
        service: &Arc<Service>,
        method: &str,
        p: Map<String, Value>,
    ) -> Result<Value> {
        self.request_with_host(service, method, p, None).await
    }

    pub(super) async fn request_with_host(
        &self,
        service: &Arc<Service>,
        method: &str,
        mut p: Map<String, Value>,
        owner: Option<(&CodeAgentHost, &str)>,
    ) -> Result<Value> {
        let opening = self.check(method, &p)?;
        if method == "session.confirmBinding" {
            let mut state = lock(&self.state);
            state
                .pending
                .as_mut()
                .ok_or_else(wrong)?
                .commit()
                .map_err(|_| invalid("补绑期间原件已变化，已保留备份"))?;
            state.pending = None;
            self.project_workspace().migrate(
                service,
                state.workspace.as_deref(),
                state.id.as_deref(),
            );
            return Ok(Value::Null);
        }
        // workspace 查询参数是路由名称，和工作区实体 ID 是两回事。
        // 项目请求、消息和事件订阅都使用实际目录，创建时把 ID 交给原生会话持有。
        if self.spec.deleting() {
            let id = self.spec.source.as_ref().ok_or_else(wrong)?;
            let (owner, marker, pending) =
                crate::session_metadata::sdk_archive(&self.data, &self.spec.project, id)?;
            if marker.try_exists().map_err(|e| e.to_string())? {
                return Ok(Value::Bool(true));
            }
            let info = service.request("session.get", p.clone()).await?;
            let (_, workspace) = self.spec.identity(&info, "session.get")?;
            self.project_workspace()
                .verify_workspace(service, workspace.as_deref())
                .await?;
            self.remember(
                &service.discovery.config_directory(),
                id,
                workspace.as_deref(),
                field(&info, "parentID"),
            )?;
            // 已发出但缺回执时不重放删除。先写意图，成功后由原子文件标记接手清理。
            std::fs::create_dir_all(pending.parent().ok_or_else(wrong)?)
                .map_err(|e| e.to_string())?;
            std::fs::File::create_new(&pending)
                .and_then(|file| file.sync_all())
                .map_err(|_| invalid("删除记录未核对，已停止重复请求"))?;
            if service.request(method, p).await? != true {
                return Err(unknown());
            }
            crate::storage_preferences::write_record(&marker, &owner)?;
            let _ = std::fs::remove_file(pending);
            return Ok(Value::Bool(true));
        }
        let mut expected = None;
        let mut pending = None;
        let mut active = service.clone();
        if opening
            && method == "session.get"
            && !self.spec.roots.is_empty()
            && binding::supported(Path::new(&service.discovery.config_directory()))
        {
            let sid = self.spec.source.as_deref().ok_or_else(wrong)?;
            let config = service.discovery.config_directory();
            let parent = self.spec.parent.as_deref();
            let (path, _) = self.identity_record(&config, sid, None, parent);
            if let Some(mapped) = self
                .project_workspace()
                .known_session(service, &path)
                .await?
            {
                expected = Some(Some(mapped));
            } else if let Some(transaction) = binding::Pending::begin_open(
                Path::new(&config),
                Path::new(&self.spec.directory),
                sid,
                path,
            )
            .await
            .map_err(|_| invalid("旧会话文件被占用或记录不完整，已保留原连接，请空闲后重试"))?
            {
                let project = self.project_workspace();
                if project
                    .already_bound(service, &transaction.previous)
                    .await?
                {
                    expected = Some(Some(transaction.previous.clone()));
                } else {
                    project.require_owner(sid)?;
                    if let Some((host, handle)) = owner {
                        let mut registry = lock(&host.registry);
                        if !registry.handles.contains_key(handle) {
                            return Err(disconnected("会话连接已释放"));
                        }
                        registry.claim((config, sid.to_owned()), handle)?;
                    }
                    pending = Some(transaction);
                }
            }
        }
        if pending.is_some() || (method == "session.create" && !self.spec.roots.is_empty()) {
            let id = match self
                .project_workspace()
                .resolve_project_binding(service)
                .await?
            {
                ProjectBinding::Matched(id) => id,
                ProjectBinding::Empty(empty) => {
                    let (host, handle) = owner.ok_or_else(wrong)?;
                    let (fresh, id) = host
                        .complete_workspace(handle, service, self, &empty)
                        .await?;
                    active = fresh;
                    id
                }
            };
            if pending.as_ref().is_some_and(|tx| tx.previous == id) {
                // 原地补齐了关联目录，无需再改写会话文件。
                pending = None;
            } else if let Some(transaction) = pending.as_mut() {
                let sid = self.spec.source.as_deref().ok_or_else(wrong)?;
                let (_, record) = self.identity_record(
                    &active.discovery.config_directory(),
                    sid,
                    Some(&id),
                    self.spec.parent.as_deref(),
                );
                let state = binding::WorkspaceSnapshot::load(
                    Path::new(&active.discovery.config_directory()),
                    Path::new(&self.spec.directory),
                    &id,
                    &self.spec.roots,
                )
                .map_err(|_| invalid("项目工作区尚未持久化，未提交补绑"))?;
                transaction
                    .stage(&state, &record)
                    .map_err(|_| invalid("无法核对工作区持久记录或原会话头，未提交补绑"))?;
            } else {
                p.insert("workspaceID".into(), json!(id));
            }
            expected = Some(Some(id));
        }
        let service = &active;
        if matches!(
            method,
            "session.fork" | "session.command" | "session.summarize"
        ) {
            let lookup = Map::from_iter([
                ("directory".into(), json!(self.spec.directory)),
                ("sessionID".into(), json!(p.get("sessionID"))),
            ]);
            let info = service.request("session.get", lookup).await?;
            if info["id"] != p["sessionID"]
                || field(&info, "directory").is_none_or(|d| !self.directory(d))
            {
                return Err(wrong());
            }
            if field(&info, "permission_mode") != Some("default") {
                return Err(permission());
            }
            let native = self.spec.native_workspace(&info)?;
            if method == "session.fork" {
                self.project_workspace()
                    .verify_workspace(service, native)
                    .await?;
                self.remember(
                    &service.discovery.config_directory(),
                    field(&info, "id").ok_or_else(wrong)?,
                    native,
                    field(&info, "parentID"),
                )?;
                expected = Some(native.map(str::to_owned));
            } else {
                self.check_binding(native)?;
            }
        }
        if method == "mcp.connect"
            && p.get("name")
                .and_then(Value::as_str)
                .is_some_and(|n| n.starts_with("plugin:"))
        {
            let name = p["name"].as_str().unwrap();
            if !self.names().iter().any(|n| n == name) {
                return Err(wrong());
            }
            return service.connect_plugin(&self.spec.directory, name).await;
        }
        if matches!(method, "session.command" | "session.promptAsync") {
            self.plugins.enable()?
        }
        let mut result = service.request(method, p).await?;
        if opening {
            let (id, workspace) = self.spec.identity(&result, method)?;
            match expected {
                Some(native) if native != workspace => return Err(wrong()),
                Some(_) => {}
                None => {
                    self.project_workspace()
                        .verify_workspace(service, workspace.as_deref())
                        .await?
                }
            }
            self.remember(
                &service.discovery.config_directory(),
                &id,
                workspace.as_deref(),
                field(&result, "parentID"),
            )?;
            result
                .as_object_mut()
                .ok_or_else(wrong)?
                .remove("projectWorkspaceID");
            let mut state = lock(&self.state);
            let fields = result.as_object_mut().ok_or_else(wrong)?;
            fields.remove("bindingPending");
            if pending.is_some() {
                fields.insert("bindingPending".into(), json!(true));
            }
            state.pending = pending;
            state.id = Some(id);
            state.workspace = workspace;
            if state.pending.is_none() {
                self.project_workspace().migrate(
                    service,
                    state.workspace.as_deref(),
                    state.id.as_deref(),
                );
            }
            if method == "session.create" {
                service.created.store(true, Ordering::Release)
            }
        }
        if !opening && method == "session.get" {
            let (id, workspace) = self.spec.identity(
                &result,
                if self.spec.operation == "session.fork" {
                    "session.fork"
                } else {
                    "session.get"
                },
            )?;
            if Some(id) != self.id() {
                return Err(wrong());
            }
            self.check_binding(workspace.as_deref())?;
        }
        if matches!(method, "permission.list" | "question.list") {
            let mut state = lock(&self.state);
            let family = method.split('.').next().unwrap_or_default();
            if let Some(rows) = result.as_array_mut() {
                rows.retain(|v| field(v, "sessionID") == state.id.as_deref());
                for v in rows {
                    if let Some(id) = field(v, "id") {
                        state.requests.insert((family.into(), id.into()));
                    }
                }
            }
        }
        Ok(result)
    }
    fn check_binding(&self, native: Option<&str>) -> Result<()> {
        if lock(&self.state).workspace.as_deref() != native {
            return Err(wrong());
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) async fn project_binding(&self, service: &Arc<Service>) -> Result<String> {
        match self
            .project_workspace()
            .resolve_project_binding(service)
            .await?
        {
            ProjectBinding::Matched(id) => Ok(id),
            ProjectBinding::Empty(_) => Err(wrong()),
        }
    }
}

impl Service {
    // 只恢复旧会话的 serve 要先执行一次零消息创建。隔离目录和随机标题双重核对，
    // 不复用项目工作区，不给这个临时 ID 建立 AAW 记录。
    async fn initialize_plugins(self: &Arc<Self>) -> Result<()> {
        let failed = || invalid("临时工具会话未能完成初始化和清理，请重试");
        let dir = tempfile::Builder::new()
            .prefix("aaw-mcp-")
            .tempdir()
            .map_err(|_| failed())?;
        let path = dir.path().to_str().ok_or_else(failed)?;
        let title = format!("AAW-MCP-{}", uuid::Uuid::new_v4());
        let mut params = Map::from_iter([("directory".to_owned(), json!(path))]);
        let mut create = params.clone();
        create.insert("title".into(), json!(title));
        create.insert("permission_mode".into(), json!("default"));
        let info = self.request("session.create", create).await?;
        let id = field(&info, "id").ok_or_else(failed)?;
        if field(&info, "directory").is_none_or(|d| key(d) != key(path))
            || field(&info, "title") != Some(title.as_str())
            || field(&info, "parentID").is_some()
            || workspace_id(&info, "workspaceID").is_some()
        {
            return Err(failed());
        }
        let mut delete = params.clone();
        delete.insert("sessionID".into(), json!(id));
        if self.request("session.delete", delete).await? != true {
            return Err(failed());
        }
        params.insert("scope".into(), json!("project"));
        let list = self.request("session.list", params).await?;
        if list
            .as_array()
            .is_none_or(|rows| rows.iter().any(|row| field(row, "id") == Some(id)))
        {
            return Err(failed());
        }
        self.created.store(true, Ordering::Release);
        Ok(())
    }

    pub(super) async fn connect_plugin(
        self: &Arc<Self>,
        directory: &str,
        name: &str,
    ) -> Result<Value> {
        let _gate = self.connecting.lock().await;
        let params = Map::from_iter([("directory".to_owned(), json!(directory))]);
        let mut status = self.request("mcp.status", params.clone()).await?;
        if status[name]["scope"] != "dynamic" {
            return Err(wrong());
        }
        if status[name]["status"] == "connected" {
            return Ok(status[name].clone());
        }
        if status[name]["status"] != "pending" {
            return Err(invalid("请核对插件登录或启用状态"));
        }
        if !self.created.load(Ordering::Acquire) {
            // 关闭标签或取消等待不能中断已创建的临时会话清理。
            let service = self.clone();
            tokio::spawn(async move {
                service
                    .activating
                    .get_or_init(|| service.initialize_plugins())
                    .await
                    .clone()
            })
            .await
            .map_err(|_| invalid("服务工具初始化中断"))??;
        }
        if !lock(&self.attempted).insert(name.to_owned()) {
            return Err(invalid("已请求连接，等待服务确认"));
        }
        let mut action = params.clone();
        action.insert("name".into(), json!(name));
        self.request("mcp.connect", action).await?;
        for delay in [60, 120, 240, 480, 960, 1500] {
            tokio::time::sleep(Duration::from_millis(delay)).await;
            status = self.request("mcp.status", params.clone()).await?;
            if status[name]["scope"] != "dynamic" {
                return Err(wrong());
            }
            if status[name]["status"] != "pending" {
                break;
            }
        }
        Ok(status[name].clone())
    }
}

pub(super) fn plugin_files(servers: &Map<String, Value>) -> Result<tempfile::TempDir> {
    let failed = |_: std::io::Error| invalid("无法创建临时插件目录");
    let tmp = tempfile::Builder::new()
        .prefix("aaw-sdk-serve-")
        .tempdir()
        .map_err(failed)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(tmp.path(), std::fs::Permissions::from_mode(0o700))
            .map_err(failed)?;
    }
    let manifest = tmp.path().join(".cac-plugin");
    std::fs::create_dir(&manifest).map_err(failed)?;
    std::fs::write(
        manifest.join("plugin.json"),
        json!({"name":"aaw","version":"1.0.0","description":"AAW session tools"}).to_string(),
    )
    .map_err(failed)?;
    std::fs::write(
        tmp.path().join(".mcp.json"),
        json!({"mcpServers":servers}).to_string(),
    )
    .map_err(failed)?;
    Ok(tmp)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn session(dir: &Path) -> Session {
        let path = dir.to_str().unwrap().to_string();
        Session::new(
            Scope {
                directory: path.clone(),
                project: path,
                roots: vec![],
                operation: "session.get".into(),
                source: Some("a".into()),
                parent: None,
                servers: vec![],
            },
            crate::mcp_management::empty_plugins(),
            dir.to_owned(),
        )
    }
    #[test]
    fn same_native_session_has_one_writer_and_catalog_never_writes() {
        let mut registry = Registry::default();
        let k = ("home".to_string(), "id".to_string());
        registry.claim(k.clone(), "first").unwrap();
        registry.claim(k.clone(), "first").unwrap();
        assert!(registry.claim(k, "other").is_err());
        registry
            .claim(("home".into(), "different".into()), "other")
            .unwrap();
        for name in [
            "session.create",
            "session.promptAsync",
            "session.abort",
            "mcp.connect",
            "session.fork",
            "permission.reply",
            "session.delete",
        ] {
            assert!(!catalog_read(name))
        }
    }
    #[test]
    fn sessions_cannot_disconnect_the_shared_plugin_for_other_sessions() {
        let root = tempfile::tempdir().unwrap();
        let s = session(root.path());
        lock(&s.state).id = Some("a".into());
        let disconnect =
            |name: &str| s.check("mcp.disconnect", json!({"name":name}).as_object().unwrap());
        assert!(disconnect("plugin:aaw:session").is_err());
        assert!(disconnect("local-calendar").is_ok());
    }

    #[test]
    fn strict_scope_rejects_mixed_owner_events_stale_approvals_and_privilege_escalation() {
        let root = tempfile::tempdir().unwrap();
        let s = session(root.path());
        s.spec.check().unwrap();
        lock(&s.state).id = Some("a".into());
        let check = |op: &str, params: Value| s.check(op, params.as_object().unwrap());
        assert!(
            check(
                "session.promptAsync",
                json!({"sessionID":"a","permission_mode":"default"})
            )
            .is_ok()
        );
        assert!(
            check(
                "session.promptAsync",
                json!({"sessionID":"b","permission_mode":"default"})
            )
            .is_err()
        );
        assert!(
            check(
                "session.promptAsync",
                json!({"sessionID":"a","permission_mode":"bypassPermissions"})
            )
            .is_err()
        );
        assert!(check("session.create", json!({"permission_mode":"default"})).is_err());
        assert!(!s.event(&json!({"type":"message.updated","properties":{"sessionID":"a","info":{"sessionID":"b"}}})));
        assert!(
            !s.event(&json!({"type":"permission.asked","properties":{"sessionID":"b","id":"p"}}))
        );
        let reply = || check("permission.reply", json!({"requestID":"p","reply":"once"}));
        assert!(reply().is_err());
        assert!(
            s.event(&json!({"type":"permission.asked","properties":{"sessionID":"a","id":"p"}}))
        );
        assert!(reply().is_ok());
        assert!(reply().is_err());
        s.event(
            &json!({"type":"session.updated","properties":{"info":{"id":"a","workspaceID":"new"}}}),
        );
        assert!(!s.can_subscribe(None));
    }
    #[test]
    fn default_does_not_identify_a_registered_workspace() {
        let root = tempfile::tempdir().unwrap();
        let mut s = session(root.path());
        let mut info = json!({"id":"a","directory":s.spec.directory,"workspaceID":"default"});
        assert_eq!(s.spec.identity(&info, "session.get").unwrap().1, None);
        s.spec.roots.push("other".into());
        assert!(s.spec.identity(&info, "session.get").is_err());
        info["workspaceID"] = json!("ws_12");
        assert_eq!(
            s.spec.identity(&info, "session.get").unwrap().1.as_deref(),
            Some("ws_12")
        );
    }
    #[test]
    fn restored_workspace_requires_the_same_primary_and_exact_additional_roots() {
        let primary = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let c = tempfile::tempdir().unwrap();
        let mut s = session(primary.path());
        let cwd = primary.path();
        let (b, c) = (b.path(), c.path());
        let valid = json!({"cwd":cwd,"additional_roots":[c,b]});
        let broken = json!({"cwd":cwd,"additional_roots":null});
        assert!(s.spec.check_roots(&broken).is_err());
        s.spec.roots = vec![b.display().to_string(), c.display().to_string()];
        s.spec.check().unwrap();
        s.spec.check_roots(&valid).unwrap();
        for invalid in [
            json!({"cwd":b,"additional_roots":[b,c]}),
            json!({"cwd":cwd,"directory":b,"additional_roots":[b,c]}),
            json!({"cwd":cwd}),
            json!({"cwd":cwd,"additional_roots":[b]}),
            json!({"cwd":cwd,"additional_roots":[b,c,c]}),
            json!({"cwd":cwd,"additional_roots":[b,cwd]}),
        ] {
            assert!(s.spec.check_roots(&invalid).is_err());
        }
        s.spec.roots[1] = b.display().to_string();
        assert!(s.spec.check().is_err());
    }
    #[test]
    fn old_single_root_is_readable_but_known_workspace_cannot_disappear() {
        let root = tempfile::tempdir().unwrap();
        let mut s = session(root.path());
        let data = json!({"id":"a","directory":s.spec.directory});
        assert!(s.spec.identity(&data, "session.get").is_ok());
        s.remember("cfg", "a", Some("w"), None).unwrap();
        assert!(
            session(root.path())
                .remember("cfg", "a", None, None)
                .is_err()
        );
        assert!(
            session(root.path())
                .remember("cfg", "a", Some("w"), None)
                .is_ok()
        );
        s.spec.roots.push("other".into());
        assert!(s.spec.identity(&data, "session.get").is_err());
        assert!(
            s.spec
                .check_roots(&json!({"cwd":s.spec.directory,"additional_roots":["wrong"]}))
                .is_err()
        );
    }
    #[test]
    fn native_binding_survives_reopen_and_rejects_silent_rebinding() {
        let root = tempfile::tempdir().unwrap();
        let open = |id| session(root.path()).remember("cfg", "old", Some(id), None);
        open("ws_a").unwrap();
        open("ws_a").unwrap();
        assert!(open("ws_b").is_err());
        open("ws_a").unwrap();
    }
    #[test]
    fn manifest_is_private_and_removed_on_close() {
        let original = Map::from_iter([(
            "sample".to_owned(),
            json!({"type":"http","url":"http://127.0.0.1:1234/mcp"}),
        )]);
        let plugin = plugin_files(&original).unwrap();
        let path = plugin.path().to_owned();
        assert!(path.join(".cac-plugin/plugin.json").is_file());
        assert!(path.join(".mcp.json").is_file());
        drop(plugin);
        assert!(!path.exists());
    }
}
