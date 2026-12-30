//! 项目级 CodeAgent 工作区。服务实例只共享目录映射，不共享会话权限。
use super::*;
use crate::storage_preferences::{read_record, write_record};
use scope::{Scope, field, key, workspace_id, wrong};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub(super) const MISSING: &str = "SDK_REJECTED CodeAgent HTTP 404（workspaces.get）";

pub(super) type Slot = Arc<tokio::sync::Mutex<Option<String>>>;

pub(super) struct Project<'a> {
    pub spec: &'a Scope,
    pub data: &'a Path,
}

fn identity_path(data: &Path, config: &str, id: &str) -> PathBuf {
    let hash = Sha256::digest(format!("{}\0{id}", key(config)));
    data.join("agents/codeagent/runtimes/sdk/identities")
        .join(format!("{hash:x}.json"))
}

impl Project<'_> {
    fn mapping(&self, service: &Service) -> PathBuf {
        let identity = json!([
            key(&service.discovery.config_directory()),
            key(&self.spec.project),
            key(&self.spec.directory),
            self.roots()
        ]);
        let hash = Sha256::digest(identity.to_string());
        self.data
            .join("agents/codeagent/runtimes/sdk/workspaces")
            .join(format!("{hash:x}.json"))
    }

    fn slot(&self, service: &Service) -> Slot {
        lock(&service.projects)
            .entry(self.mapping(service))
            .or_default()
            .clone()
    }

    fn remember(&self, service: &Service, binding: &mut Option<String>, id: &str) -> Result<()> {
        write_record(&self.mapping(service), &json!({"id":id}))?;
        lock(&service.missing_workspaces).remove(id);
        *binding = Some(id.to_owned());
        Ok(())
    }

    fn roots(&self) -> Vec<String> {
        let mut roots: Vec<_> = self.spec.roots.iter().map(|root| key(root)).collect();
        roots.sort();
        roots
    }

    pub(super) fn identity_record(
        &self,
        config: &str,
        id: &str,
        workspace: Option<&str>,
        parent: Option<&str>,
    ) -> (PathBuf, Value) {
        let value = json!({"project":key(&self.spec.project),"directory":key(&self.spec.directory),"workspace":workspace,"parent":parent});
        (identity_path(self.data, config, id), value)
    }

    // 只在首条会话完成交接后调度，不持有会话的插件、授权或连接。
    pub(super) fn migrate(
        &self,
        service: &Arc<Service>,
        workspace: Option<&str>,
        current: Option<&str>,
    ) {
        let (Some(id), Some(current)) = (workspace, current) else {
            return;
        };
        let config = service.discovery.config_directory();
        if self.spec.roots.is_empty() || !binding::supported(Path::new(&config)) {
            return;
        }
        let (_, record) = self.identity_record(&config, current, Some(id), None);
        let roots = self.roots();
        let task = format!("{}|{id}", self.mapping(service).display());
        if !lock(&service.migrations).insert(task.clone()) {
            return;
        }
        let missing = lock(&service.missing_workspaces).clone();
        let marker = self.mapping(service).with_extension("v2.migrated");
        let live = Arc::downgrade(service);
        let current = current.to_owned();
        let data = self.data.to_owned();
        let directory = PathBuf::from(&self.spec.directory);
        tokio::task::spawn_blocking(move || {
            if std::fs::read_to_string(&marker).ok().as_deref() == record["workspace"].as_str() {
                return;
            }
            if let Err(error) = migrate_siblings(
                &data, &config, &directory, &current, &record, &roots, &missing, &live,
            )
            .and_then(|_| std::fs::write(marker, record["workspace"].as_str().unwrap()))
            {
                if let Some(service) = live.upgrade() {
                    lock(&service.migrations).remove(&task);
                    eprintln!(
                        "CodeAgent 项目 {} 补绑未完成，下次打开时重试：{error}",
                        directory.display()
                    );
                }
            }
        });
    }
    // 已交接的会话直接用项目映射。未提交的事务必须先从备份恢复。
    pub(super) async fn known_session(
        &self,
        service: &Arc<Service>,
        path: &Path,
    ) -> Result<Option<String>> {
        if path.with_extension("binding").exists() {
            return Ok(None);
        }
        let Some(identity) = read_record::<Option<Value>>(path)? else {
            return Ok(None);
        };
        let Some(id) = workspace_id(&identity, "workspace") else {
            return Ok(None);
        };
        let slot = self.slot(service);
        let cached = slot.lock().await.clone();
        let mapped = match cached {
            Some(value) => value,
            None => {
                let record = read_record::<Value>(&self.mapping(service))?;
                let Some(value) = workspace_id(&record, "id") else {
                    return Ok(None);
                };
                value.to_owned()
            }
        };
        if id == mapped && self.already_bound(service, id).await? {
            Ok(Some(mapped))
        } else {
            Ok(None)
        }
    }
    pub(super) fn owns_workspace(&self, config: &Path, id: &str) -> bool {
        project_sessions(self.data, &self.spec.project, None)
            .and_then(|owners| {
                binding::exclusively_owned(config, &self.spec.directory, id, &owners)
            })
            .unwrap_or(false)
    }
    pub(super) fn require_owner(&self, sid: &str) -> Result<()> {
        let owners = project_sessions(self.data, &self.spec.project, Some(sid))
            .map_err(|_| invalid("无法读取原会话项目索引"))?;
        owners
            .contains(sid)
            .then_some(())
            .ok_or_else(|| invalid("无法确认旧会话所属项目，已保留原连接"))
    }

    // 已补绑的会话只比较工作区 ID。首次从原生会话恢复时也能建立项目映射。
    pub(super) async fn already_bound(&self, service: &Arc<Service>, id: &str) -> Result<bool> {
        if id == "default" {
            return Ok(false);
        }
        let slot = self.slot(service);
        let mut binding = slot.lock().await;
        if binding
            .as_ref()
            .is_some_and(|id| lock(&service.missing_workspaces).contains(id))
        {
            *binding = None;
        }
        if binding.as_deref() == Some(id) {
            return Ok(true);
        }
        let Some(info) = self.existing(service, id).await? else {
            return Ok(false);
        };
        if self.is_empty_binding(&info) {
            return Ok(false);
        }
        self.spec.check_roots(&info)?;
        if binding.is_some() {
            return Err(wrong());
        }
        self.remember(service, &mut binding, id)?;
        Ok(true)
    }

    // 只有工作区接口明确返回 404 才能解除旧绑定。会话 404、超时和鉴权失败原样返回。
    async fn existing(&self, service: &Arc<Service>, id: &str) -> Result<Option<Value>> {
        let result = if lock(&service.missing_workspaces).contains(id) {
            Err(MISSING.to_owned())
        } else {
            self.workspace_info(service, id).await
        };
        match result {
            Err(e) if e == MISSING => {
                let path = self.mapping(service);
                if workspace_id(&read_record::<Value>(&path)?, "id") == Some(id) {
                    write_record(&path, &Value::Null)?;
                }
                Ok(None)
            }
            result => result.map(Some),
        }
    }

    async fn workspace_info(&self, service: &Arc<Service>, id: &str) -> Result<Value> {
        let result = service
            .request(
                "workspaces.get",
                Map::from_iter([("workspaceId".into(), json!(id))]),
            )
            .await?;
        if workspace_id(&result, "id") != Some(id) {
            return Err(wrong());
        }
        Ok(result)
    }

    pub(super) async fn verify_workspace(
        &self,
        service: &Arc<Service>,
        native: Option<&str>,
    ) -> Result<()> {
        let Some(id) = native else { return Ok(()) };
        if self.spec.roots.is_empty() {
            return self
                .spec
                .check_roots(&self.workspace_info(service, id).await?);
        }
        self.already_bound(service, id)
            .await?
            .then_some(())
            .ok_or_else(wrong)
    }

    // 只有服务明确返回同一主目录和空数组，才可判为旧单目录绑定。
    fn is_empty_binding(&self, info: &Value) -> bool {
        empty_for(info, &self.spec.directory)
    }

    pub(super) async fn empty_binding(&self, service: &Arc<Service>, id: &str) -> Result<bool> {
        let info = self.workspace_info(service, id).await?;
        Ok(self.is_empty_binding(&info))
    }

    // 同一服务并发新建会话时，后一条复用前一条的绑定。
    pub(super) async fn resolve_project_binding(
        &self,
        service: &Arc<Service>,
    ) -> Result<ProjectBinding> {
        let slot = self.slot(service);
        let mut binding = slot.lock().await;
        if binding
            .as_ref()
            .is_some_and(|id| lock(&service.missing_workspaces).contains(id))
        {
            *binding = None;
        }
        if let Some(id) = binding.as_ref() {
            return Ok(ProjectBinding::Matched(id.clone()));
        }
        let stored = read_record::<Value>(&self.mapping(service))?;
        if let Some(id) = workspace_id(&stored, "id") {
            if let Some(info) = self.existing(service, id).await?
                && self.spec.check_roots(&info).is_ok()
            {
                *binding = Some(id.to_owned());
                return Ok(ProjectBinding::Matched(id.to_owned()));
            }
        }
        let result = self.find_or_create_workspace(service).await?;
        if let ProjectBinding::Matched(id) = &result {
            self.remember(service, &mut binding, id)?;
        }
        Ok(result)
    }

    async fn find_or_create_workspace(&self, service: &Arc<Service>) -> Result<ProjectBinding> {
        let mut params = Map::from_iter([("cwd".into(), json!(self.spec.directory))]);
        let mut cursors = HashSet::new();
        let id = loop {
            let page = service.request("workspaces.list", params.clone()).await?;
            let entries = page["data"].as_array().ok_or_else(wrong)?;
            for row in entries {
                // 列表可能只有摘要。跳过已知不符的目录，候选工作区都按 ID 回读一次。
                if field(row, "cwd").is_some_and(|cwd| key(cwd) != key(&self.spec.directory))
                    || (row.get("cwd").is_some()
                        && row.get("additional_roots").is_some()
                        && self.spec.check_roots(row).is_err())
                {
                    continue;
                }
                let id = workspace_id(row, "id").ok_or_else(wrong)?;
                let info = self.workspace_info(service, id).await?;
                if self.spec.check_roots(&info).is_ok() {
                    return Ok(ProjectBinding::Matched(id.to_owned()));
                }
            }
            if !page["next_cursor"].is_null() {
                let cursor = field(&page, "next_cursor").ok_or_else(wrong)?;
                if !cursors.insert(cursor.to_owned()) {
                    return Err(wrong());
                }
                params.insert("cursor".into(), json!(cursor));
                continue;
            }
            // 同 cwd 的 POST 也可能返回已有实体。不能仅凭创建成功就认领。
            let created = service
                .request(
                    "workspaces.create",
                    Map::from_iter([
                        ("cwd".into(), json!(self.spec.directory)),
                        ("additional_roots".into(), json!(self.spec.roots)),
                        ("permission_policy".into(), json!({"mode":"default"})),
                    ]),
                )
                .await?;
            let id = workspace_id(&created, "id").ok_or_else(wrong)?;
            if self.is_empty_binding(&created) && self.empty_binding(service, id).await? {
                return Ok(ProjectBinding::Empty(id.to_owned()));
            }
            self.spec.check_roots(&created)?;
            break id.to_owned();
        };
        self.spec
            .check_roots(&self.workspace_info(service, &id).await?)?;
        Ok(ProjectBinding::Matched(id))
    }
}

pub(super) enum ProjectBinding {
    Matched(String),
    Empty(String),
}

pub(super) fn empty_for(info: &Value, directory: &str) -> bool {
    field(info, "cwd").is_some_and(|cwd| key(cwd) == key(directory))
        && info
            .get("directory")
            .is_none_or(|d| d.as_str().is_some_and(|s| key(s) == key(directory)))
        && info["additional_roots"]
            .as_array()
            .is_some_and(Vec::is_empty)
}

// #766 F1。侧栏索引可能含其他项目留下的空登记。切换模式只交接草稿，
// 消息快照可能仍在旧目录或另一运行目录。这里只查文件元数据，不读历史。
fn has_message_snapshot(
    data: &Path,
    owner: &crate::session_layout::SessionIdentity,
) -> std::io::Result<bool> {
    use crate::session_runtime_store::Mode;
    let directories = std::iter::once(owner.legacy_directory(data)).chain(
        [Mode::Acp, Mode::Sdk]
            .into_iter()
            .map(|mode| owner.runtime_directory(data, mode)),
    );
    for dir in directories {
        match std::fs::metadata(dir.join("messages.json")) {
            Ok(meta) if meta.is_file() => return Ok(true),
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(false)
}

fn project_sessions(
    data: &Path,
    project: &str,
    current: Option<&str>,
) -> std::io::Result<HashSet<String>> {
    let owners = crate::session_layout::indexed_sessions(data, Some("codeagent"))?;
    let primary = key(project);
    // 其他项目只核对与本项目重名的会话，避免探测无关项目的历史目录。
    let candidates: HashSet<_> = owners
        .iter()
        .filter(|owner| key(&owner.primary_project()) == primary)
        .filter_map(|owner| owner.session_id.clone())
        .collect();
    let mut sessions = HashMap::new();
    for owner in owners {
        if !owner
            .session_id
            .as_ref()
            .is_some_and(|sid| candidates.contains(sid))
            || !has_message_snapshot(data, &owner)?
        {
            continue;
        }
        let primary = key(&owner.primary_project());
        if let Some(sid) = owner.session_id {
            sessions
                .entry(sid)
                .or_insert_with(HashSet::new)
                .insert((primary, owner.project));
        }
    }
    // 删除后重加或升级前有同主目录的多个引用时，按当前会话所属的项目索引分批。
    let mut refs: HashSet<_> = sessions
        .values()
        .flatten()
        .filter(|(root, _)| root == &primary)
        .map(|(_, project)| project.clone())
        .collect();
    if refs.len() > 1 {
        let selected = current
            .and_then(|id| sessions.get(id))
            .filter(|owners| owners.len() == 1)
            .and_then(|owners| owners.iter().next())
            .filter(|(root, _)| root == &primary)
            .ok_or_else(|| std::io::Error::other("同一主目录存在多个项目，无法确认迁移范围"))?;
        refs.retain(|project| project == &selected.1);
    }
    Ok(sessions
        .into_iter()
        .filter_map(|(sid, projects)| {
            (projects.len() == 1
                && projects
                    .iter()
                    .any(|(owner, project)| owner == &primary && refs.contains(project)))
            .then_some(sid)
        })
        .collect())
}

fn migrate_siblings(
    data: &Path,
    config: &str,
    directory: &Path,
    current: &str,
    record: &Value,
    roots: &[String],
    missing: &HashSet<String>,
    live: &std::sync::Weak<Service>,
) -> std::io::Result<()> {
    let workspace = record["workspace"].as_str().unwrap();
    let config_path = Path::new(config);
    let state = binding::WorkspaceSnapshot::load(config_path, directory, workspace, roots)?;
    let mut remaining = project_sessions(data, record["project"].as_str().unwrap(), Some(current))?;
    remaining.remove(current);
    // 先完成所有空闲会话，再仅重试暂时无法独占的文件。中断后重跑会跳过已绑定项。
    let bind = |sid: &str| -> std::io::Result<()> {
        let path = identity_path(data, config, sid);
        let Some(mut tx) = binding::Pending::begin(config_path, directory, sid, path.clone())?
        else {
            return Err(std::io::Error::other("缺少会话文件或会话头无效"));
        };
        if state.sources.contains(&tx.previous) || missing.contains(&tx.previous) {
            let mut after = record.clone();
            if let Some(prior) =
                read_record::<Option<Value>>(&path).map_err(std::io::Error::other)?
            {
                after["parent"] = prior["parent"].clone();
            } else {
                // 后台不请求会话详情，首次打开时再从 SDK 确定是否为 Fork。
                after.as_object_mut().unwrap().remove("parent");
            }
            tx.stage(&state, &after)?;
            tx.commit()?;
        } else if tx.previous != workspace {
            return Err(std::io::Error::other("原会话引用了其他工作区"));
        }
        Ok(())
    };
    let mut failure = None;
    let mut delay = 100;
    while !remaining.is_empty() {
        if live.strong_count() == 0 {
            return Err(std::io::Error::other("服务已退出"));
        }
        remaining.retain(|sid| match bind(sid) {
            Ok(()) => false,
            Err(e) if binding::occupied(&e) => true,
            Err(e) => {
                failure = Some(e);
                false
            }
        });
        if !remaining.is_empty() {
            std::thread::sleep(Duration::from_millis(delay));
            delay = (delay * 2).min(2000);
        }
    }
    failure.map_or(Ok(()), Err)
}
