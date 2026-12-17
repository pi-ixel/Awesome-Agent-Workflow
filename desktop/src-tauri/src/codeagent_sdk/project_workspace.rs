//! 项目级 CodeAgent 工作区。服务实例只共享目录映射，不共享会话权限。
use super::*;
use crate::storage_preferences::{read_record, write_record};
use scope::{Scope, field, key, workspace_id, wrong};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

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
        let value = json!({"project":key(&self.spec.project),"directory":key(&self.spec.directory),"roots":self.roots(),"workspace":workspace,"parent":parent});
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
        if !lock(&service.migrations).insert(record.to_string()) {
            return;
        }
        let marker = self.mapping(service).with_extension("migrated");
        let current = current.to_owned();
        let data = self.data.to_owned();
        let directory = PathBuf::from(&self.spec.directory);
        tokio::task::spawn_blocking(move || {
            if std::fs::read_to_string(&marker).ok().as_deref() == record["workspace"].as_str() {
                return;
            }
            if let Err(error) = migrate_siblings(&data, &config, &directory, &current, &record)
                .and_then(|_| std::fs::write(marker, record["workspace"].as_str().unwrap()))
            {
                eprintln!("CodeAgent 项目会话补绑未完成，打开时可重试：{error}");
            }
        });
    }
    pub(super) fn require_owner(&self, sid: &str) -> Result<()> {
        let owners = project_sessions(self.data, &self.spec.project)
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
        if binding.as_deref() == Some(id) {
            return Ok(true);
        }
        let info = self.workspace_info(service, id).await?;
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
        if let Some(id) = binding.as_ref() {
            return Ok(ProjectBinding::Matched(id.clone()));
        }
        let stored = read_record::<Value>(&self.mapping(service))?;
        if let Some(id) = workspace_id(&stored, "id") {
            match self.workspace_info(service, id).await {
                Ok(info) if self.spec.check_roots(&info).is_ok() => {
                    *binding = Some(id.to_owned());
                    return Ok(ProjectBinding::Matched(id.to_owned()));
                }
                Ok(_) => {}
                Err(e) if e == "SDK_REJECTED CodeAgent HTTP 404（workspaces.get）" => {}
                Err(e) => return Err(e),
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

fn project_sessions(data: &Path, project: &str) -> std::io::Result<HashSet<String>> {
    let owners = crate::session_layout::indexed_sessions(data, Some("codeagent"))?;
    let mut sessions = HashMap::new();
    for owner in owners {
        let primary = key(&owner.primary_project());
        if let Some(sid) = owner.session_id {
            sessions
                .entry(sid)
                .or_insert_with(HashSet::new)
                .insert((primary, owner.project));
        }
    }
    let primary = key(project);
    Ok(sessions
        .into_iter()
        .filter_map(|(sid, projects)| {
            (projects.len() == 1 && projects.iter().any(|(owner, _)| owner == &primary))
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
) -> std::io::Result<()> {
    let workspace = record["workspace"].as_str().unwrap();
    let config_path = Path::new(config);
    let sources = binding::legacy_sources(config_path, record["directory"].as_str().unwrap())?;
    let mut remaining = project_sessions(data, record["project"].as_str().unwrap())?;
    remaining.remove(current);
    // 先完成所有空闲会话，再仅重试暂时无法独占的文件。中断后重跑会跳过已绑定项。
    let bind = |sid: &str| -> std::io::Result<()> {
        let path = identity_path(data, config, sid);
        let Some(mut tx) = binding::Pending::begin(config_path, directory, sid, path.clone())?
        else {
            return Ok(());
        };
        if sources.contains(&tx.previous) {
            let mut after = record.clone();
            if let Some(prior) =
                read_record::<Option<Value>>(&path).map_err(std::io::Error::other)?
            {
                after["parent"] = prior["parent"].clone();
            } else {
                // 后台不请求会话详情，首次打开时再从 SDK 确定是否为 Fork。
                after.as_object_mut().unwrap().remove("parent");
            }
            tx.stage(workspace, &after)?;
            tx.commit()?;
        }
        Ok(())
    };
    for delay in [0, 150, 400, 1000, 2000] {
        if remaining.is_empty() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(delay));
        remaining.retain(|sid| bind(sid).is_err());
    }
    if remaining.is_empty() {
        Ok(())
    } else {
        Err(std::io::Error::other("仍有会话被占用或记录不匹配"))
    }
}
