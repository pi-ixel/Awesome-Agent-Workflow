use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
};

fn project_index(project: &Path) -> io::Result<Arc<Mutex<()>>> {
    static LOCKS: OnceLock<Mutex<BTreeMap<PathBuf, Weak<Mutex<()>>>>> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| io::Error::other("项目索引不可用"))?;
    locks.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = locks.get(project).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    let lock = Arc::new(Mutex::new(()));
    locks.insert(project.to_owned(), Arc::downgrade(&lock));
    Ok(lock)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionIdentity {
    pub agent_id: String,
    pub project: String,
    pub session_id: Option<String>,
}

fn legacy_component(value: &str) -> String {
    let prefix: String = value
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(16)
        .collect();
    let hash = format!("{:x}", Sha256::digest(value.as_bytes()));
    format!("{}-{}", prefix, &hash[..32])
}

// 正常 ID 原样展示。保留 ~ 给转义名，避免和用户提供的 ID 冲突。
fn readable(value: &str) -> String {
    let stem = value.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if value.is_empty()
        || value.encode_utf16().count() > 100
        || value.ends_with(['.', ' '])
        || value
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*~"#.contains(c))
        || reserved
    {
        format!("~{}", legacy_component(value))
    } else {
        value.to_owned()
    }
}

fn id_directory(parent: &Path, value: &str) -> PathBuf {
    let regular = parent.join(readable(value));
    #[cfg(windows)]
    {
        let fallback = parent.join(format!("~case-{}", legacy_component(value)));
        if fallback.exists() {
            return fallback;
        }
        if let Ok(actual) = regular.canonicalize() {
            if actual.file_name() != regular.file_name() {
                return fallback;
            }
        }
    }
    regular
}

pub(crate) fn project_key(project: &str) -> String {
    let mut project = project.replace('\\', "/");
    if !project.starts_with("//aaw-remote/")
        && !project.starts_with("//aaw-project/")
        && (project.starts_with("//") || project.as_bytes().get(1) == Some(&b':'))
    {
        project = project.to_lowercase();
    }
    project
}

pub(crate) fn primary_project(project: &str) -> std::borrow::Cow<'_, str> {
    project
        .strip_prefix("//aaw-project/")
        .and_then(|reference| reference.split_once('/'))
        .and_then(|(_, root)| percent_encoding::percent_decode_str(root).decode_utf8().ok())
        .unwrap_or_else(|| project.into())
}

impl SessionIdentity {
    pub(crate) fn from_composer_key(key: &str) -> Option<Self> {
        let key = key
            .strip_prefix("aaw-desktop/draft/")
            .or_else(|| key.strip_prefix("aaw-desktop/prompt-history/"))
            .or_else(|| key.strip_prefix("aaw-desktop/session-projects/"))?;
        let mut parts = key.split('/');
        let version = parts.next()?;
        if !matches!(version, "v2" | "v3") {
            return None;
        }
        let decode = |part: &str| {
            percent_encoding::percent_decode_str(part)
                .decode_utf8()
                .ok()
                .map(|s| s.into_owned())
        };
        let agent = decode(parts.next()?)?;
        let project = decode(parts.next()?)?;
        let session = decode(parts.next()?)?;
        Self::new(
            &agent,
            &project,
            (session != "__new__").then_some(session.as_str()),
        )
    }

    pub(crate) fn new(agent: &str, project: &str, session_id: Option<&str>) -> Option<Self> {
        let agent_id = if agent.starts_with('[') {
            let config: Vec<serde_json::Value> = serde_json::from_str(agent).ok()?;
            config.first()?.as_str()?.to_owned()
        } else {
            agent.to_owned()
        };
        let project = project_key(project);
        if agent_id.is_empty() || project.is_empty() || session_id == Some("") {
            return None;
        }
        Some(Self {
            agent_id,
            project,
            session_id: session_id.map(str::to_owned),
        })
    }

    pub(crate) fn from_scope(scope: &str) -> Option<Self> {
        let parts: Vec<String> = serde_json::from_str(scope).ok()?;
        match parts.as_slice() {
            [agent, project, marker] if marker == "draft" => Self::new(agent, project, None),
            [agent, target] => {
                let (project, id) = target.rsplit_once('#')?;
                if project.contains('#') {
                    return None;
                }
                Self::new(agent, project, Some(id))
            }
            _ => None,
        }
    }

    pub(crate) fn primary_project(&self) -> std::borrow::Cow<'_, str> {
        primary_project(&self.project)
    }

    fn project_directory(&self, data: &Path) -> PathBuf {
        id_directory(&data.join("agents"), &self.agent_id)
            .join("projects")
            .join(format!(
                "{}~{}",
                readable(
                    self.primary_project()
                        .trim_end_matches('/')
                        .rsplit('/')
                        .next()
                        .unwrap_or("project")
                ),
                &format!("{:x}", Sha256::digest(self.project.as_bytes()))[..12]
            ))
    }

    pub(crate) fn directory(&self, data: &Path) -> PathBuf {
        if let Some(target) = crate::session_runtime_store::current(data, self) {
            return self.in_runtime(data, &target);
        }
        self.legacy_directory(data)
    }

    pub(crate) fn legacy_directory(&self, data: &Path) -> PathBuf {
        let project = self.project_directory(data);
        match &self.session_id {
            Some(id) => id_directory(&project.join("sessions"), id),
            None => project.join("draft"),
        }
    }

    pub(crate) fn in_runtime(
        &self,
        data: &Path,
        target: &crate::session_runtime_store::Target,
    ) -> PathBuf {
        let slot = self.runtime_directory(data, target.mode);
        if self.session_id.is_some() {
            slot
        } else {
            slot.join(format!("{:032x}", target.draft_id))
        }
    }

    pub(crate) fn runtime_directory(
        &self,
        data: &Path,
        mode: crate::session_runtime_store::Mode,
    ) -> PathBuf {
        let base = data
            .join("agents/codeagent/runtimes")
            .join(mode.name())
            .join("projects")
            .join(self.project_directory(data).file_name().unwrap());
        match &self.session_id {
            Some(id) => id_directory(&base.join("sessions"), id),
            None => base.join("draft"),
        }
    }

    pub(crate) fn ensure(&self, data: &Path) -> io::Result<PathBuf> {
        let target = crate::session_runtime_store::checked(data, self).map_err(io::Error::other)?;
        self.ensure_at(data, target.as_ref())
    }

    pub(crate) fn ensure_at(
        &self,
        data: &Path,
        target: Option<&crate::session_runtime_store::Target>,
    ) -> io::Result<PathBuf> {
        if self.deleted_marker(data)?.try_exists()?
            || (self.agent_id == "codeagent"
                && self.session_id.is_some()
                && crate::session_metadata::deleted(data, self).map_err(io::Error::other)?)
        {
            return Err(io::Error::other("会话已彻底删除"));
        }
        let directory = target
            .map(|t| self.in_runtime(data, t))
            .unwrap_or_else(|| self.legacy_directory(data));
        let project = if target.is_some() {
            directory.parent().unwrap().parent().unwrap().to_owned()
        } else {
            self.project_directory(data)
        };
        let marker = project.join(".index-pending");
        let index = project.join("sessions-index.json");
        if index.try_exists()?
            && !marker.try_exists()?
            && directory.join("identity.json").try_exists()?
        {
            self.verify(&directory.join("identity.json"))?;
            return Ok(directory);
        }
        let lock = project_index(&project)?;
        let _guard = lock.lock().map_err(|e| io::Error::other(e.to_string()))?;
        let incremental = index.try_exists()? && !marker.try_exists()?;
        let new_identity = !directory.join("identity.json").try_exists()?;
        if new_identity {
            fs::create_dir_all(&project)?;
            fs::File::create(&marker)?.sync_all()?;
        }
        fs::create_dir_all(&directory)?;
        // Windows file publication needs the extended-length physical path as well as
        // opening the temporary file (the LocalAppData alias may itself be redirected).
        let physical = directory.canonicalize()?;
        let path = physical.join("identity.json");
        if !path.try_exists()? {
            let mut temp = tempfile::NamedTempFile::new_in(&physical)?;
            serde_json::to_writer(&mut temp, self)?;
            temp.as_file().sync_all()?;
            if let Err(error) = temp.persist_noclobber(&path) {
                if error.error.kind() != io::ErrorKind::AlreadyExists {
                    return Err(error.error);
                }
            }
        }
        self.verify(&path)?;
        if new_identity && incremental {
            let mut ids: BTreeSet<String> = serde_json::from_reader(fs::File::open(&index)?)?;
            if let Some(id) = &self.session_id {
                ids.insert(id.clone());
                crate::storage_preferences::write_record(&index, &ids).map_err(io::Error::other)?;
            }
            fs::remove_file(marker)?;
        } else if marker.try_exists()? || !index.try_exists()? {
            rebuild_index(&project, self)?;
        }
        Ok(directory)
    }

    fn verify(&self, path: &Path) -> io::Result<()> {
        let actual: Self = serde_json::from_reader(fs::File::open(path)?)?;
        if actual != *self {
            return Err(io::Error::other("会话目录身份不匹配"));
        }
        Ok(())
    }

    pub(crate) fn deleted_marker(&self, data: &Path) -> io::Result<PathBuf> {
        let hash = Sha256::digest(serde_json::to_vec(self)?);
        Ok(data
            .join("runtime/session-deletions/local")
            .join(format!("{hash:x}.json")))
    }
}

fn rebuild_index(project: &Path, owner: &SessionIdentity) -> io::Result<()> {
    let mut ids = BTreeSet::new();
    for dir in children(&project.join("sessions"))? {
        let entry: SessionIdentity = match fs::File::open(dir.join("identity.json")) {
            Ok(file) => serde_json::from_reader(file)?,
            Err(error)
                if error.kind() == io::ErrorKind::NotFound
                    && fs::read_dir(&dir)?.next().is_none() =>
            {
                continue;
            }
            Err(error) => return Err(error),
        };
        if entry
            .session_id
            .as_deref()
            .is_none_or(|id| id_directory(&project.join("sessions"), id) != dir)
            || entry.project != owner.project
            || entry.agent_id != owner.agent_id
        {
            return Err(io::Error::other("项目索引中存在归属不匹配的会话"));
        }
        ids.insert(
            entry
                .session_id
                .ok_or_else(|| io::Error::other("缺少会话 ID"))?,
        );
    }
    let meta = SessionIdentity {
        session_id: None,
        ..owner.clone()
    };
    crate::storage_preferences::write_record(&project.join("project.json"), &meta)
        .map_err(io::Error::other)?;
    crate::storage_preferences::write_record(&project.join("sessions-index.json"), &ids)
        .map_err(io::Error::other)?;
    let pending = project.join(".index-pending");
    if pending.try_exists()? {
        fs::remove_file(pending)?;
    }
    Ok(())
}

pub(crate) fn remove_indexed_directory(data: &Path, owner: &SessionIdentity) -> io::Result<()> {
    let project = owner.project_directory(data);
    if owner.agent_id == "codeagent" && owner.session_id.is_some() {
        for mode in ["acp", "sdk"] {
            let folder = data
                .join("agents/codeagent/runtimes")
                .join(mode)
                .join("projects")
                .join(project.file_name().unwrap());
            remove_from_project(owner, &folder)?;
        }
    }
    remove_from_project(owner, &project)?;
    crate::session_runtime_store::forget(data, owner)
}

fn remove_from_project(owner: &SessionIdentity, project: &Path) -> io::Result<()> {
    let pending = project.join(".index-pending");
    // 原子移出 sessions，索引重建不会看到删除了一半的目录。
    let id = owner
        .session_id
        .as_deref()
        .ok_or_else(|| io::Error::other("缺少会话 ID"))?;
    let staged = project
        .join(".deleting")
        .join(format!("{:x}", Sha256::digest(id.as_bytes())));
    {
        let lock = project_index(&project)?;
        let _guard = lock
            .lock()
            .map_err(|_| io::Error::other("项目索引不可用"))?;
        let index = project.join("sessions-index.json");
        let ids = if pending.try_exists()? {
            None
        } else {
            fs::read(&index)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<BTreeSet<String>>(&bytes).ok())
        };
        let directory = id_directory(&project.join("sessions"), id);
        if directory.try_exists()? {
            fs::create_dir_all(staged.parent().unwrap())?;
            fs::File::create(&pending)?.sync_all()?;
            fs::rename(directory, &staged)?;
        }
        if let Some(mut ids) = ids {
            if ids.remove(id) {
                crate::storage_preferences::write_record(&index, &ids).map_err(io::Error::other)?;
            }
            if pending.try_exists()? {
                fs::remove_file(pending)?;
            }
        } else if project.try_exists()? {
            rebuild_index(project, owner)?;
        }
    }
    if staged.try_exists()? {
        fs::remove_dir_all(staged)?;
    }
    Ok(())
}

pub(crate) fn repair_after_removal(data: &Path, owner: &SessionIdentity) -> io::Result<()> {
    remove_indexed_directory(data, owner)
}

fn children(path: &Path) -> io::Result<Vec<PathBuf>> {
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut paths = Vec::new();
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            paths.push(entry.path());
        }
    }
    Ok(paths)
}

/// 逐项目重命名。每一步都可以在进程中断后按 identity.json 继续。
pub(crate) fn upgrade_directory_names(data: &Path) -> io::Result<()> {
    for agent in children(&data.join("agents"))? {
        for project in children(&agent.join("projects"))? {
            let owner: SessionIdentity =
                serde_json::from_reader(fs::File::open(project.join("project.json"))?)?;
            let target = owner.project_directory(data);
            if project != target {
                let old = data
                    .join("agents")
                    .join(legacy_component(&owner.agent_id))
                    .join("projects")
                    .join(legacy_component(&owner.project));
                if project != old || target.try_exists()? {
                    return Err(io::Error::other("项目目录归属冲突"));
                }
                fs::create_dir_all(target.parent().unwrap())?;
                fs::rename(&project, &target)?;
            }
            for dir in children(&target.join("sessions"))? {
                // 新目录可能正在恢复一条清理日志，此时 identity 会暂时缺失。
                let name = dir.file_name().unwrap_or_default().to_string_lossy();
                if !name.rsplit_once('-').is_some_and(|(_, hash)| {
                    hash.len() == 32 && hash.bytes().all(|b| b.is_ascii_hexdigit())
                }) {
                    continue;
                }
                let entry: SessionIdentity =
                    serde_json::from_reader(fs::File::open(dir.join("identity.json"))?)?;
                if entry.agent_id != owner.agent_id || entry.project != owner.project {
                    return Err(io::Error::other("会话目录归属冲突"));
                }
                let dest = entry.legacy_directory(data);
                if dest != dir {
                    let id = entry
                        .session_id
                        .as_deref()
                        .ok_or_else(|| io::Error::other("缺少 ACP 会话 ID"))?;
                    if dir.file_name() != Some(std::ffi::OsStr::new(&legacy_component(id)))
                        || dest.try_exists()?
                    {
                        return Err(io::Error::other("会话目录已被占用"));
                    }
                    fs::rename(dir, dest)?;
                }
            }
        }
        for path in [agent.join("projects"), agent] {
            if path.try_exists()? && fs::read_dir(&path)?.next().is_none() {
                fs::remove_dir(path)?;
            }
        }
    }
    Ok(())
}

fn stores(mut agents: Vec<PathBuf>) -> Vec<PathBuf> {
    if let Some(base) = agents
        .iter()
        .find(|p| p.file_name() == Some(std::ffi::OsStr::new("codeagent")))
        .cloned()
    {
        for name in ["acp", "sdk"] {
            agents.push(base.join("runtimes").join(name));
        }
    }
    agents
}
fn matches_project(data: &Path, meta: &SessionIdentity, project: &Path) -> bool {
    let base = meta.project_directory(data);
    base == project
        || meta.agent_id == "codeagent"
            && ["acp", "sdk"].iter().any(|mode| {
                data.join("agents/codeagent/runtimes")
                    .join(mode)
                    .join("projects")
                    .join(base.file_name().unwrap())
                    == project
            })
}
pub(crate) fn directories(data: &Path) -> io::Result<Vec<PathBuf>> {
    let mut result = Vec::new();
    for agent in stores(children(&data.join("agents"))?) {
        for project in children(&agent.join("projects"))? {
            let draft = project.join("draft");
            if draft.try_exists()? {
                if draft.join("identity.json").try_exists()? {
                    result.push(draft)
                } else {
                    result.extend(children(&draft)?);
                }
            }

            let index = project.join("sessions-index.json");
            if index.try_exists()? && !project.join(".index-pending").try_exists()? {
                let meta: SessionIdentity =
                    serde_json::from_reader(fs::File::open(project.join("project.json"))?)?;
                if !matches_project(data, &meta, &project) || meta.session_id.is_some() {
                    return Err(io::Error::other("项目索引归属不一致"));
                }
                let ids: BTreeSet<String> = serde_json::from_reader(fs::File::open(index)?)?;
                result.extend(
                    ids.iter()
                        .map(|id| id_directory(&project.join("sessions"), id)),
                );
            } else {
                result.extend(children(&project.join("sessions"))?);
            }
        }
    }
    let mut active = Vec::new();
    for path in result {
        if path.starts_with(data.join("agents/codeagent")) {
            let file = path.join("identity.json");
            if !file.try_exists()? {
                continue;
            }
            let owner: SessionIdentity = serde_json::from_reader(fs::File::open(file)?)?;
            if owner.directory(data) != path {
                continue;
            }
        }
        active.push(path)
    }
    Ok(active)
}

pub(crate) fn identities(data: &Path) -> io::Result<Vec<SessionIdentity>> {
    directories(data)?
        .into_iter()
        .map(|dir| {
            let owner: SessionIdentity =
                serde_json::from_reader(fs::File::open(dir.join("identity.json"))?)?;
            if owner.directory(data) != dir {
                return Err(io::Error::other("会话目录与身份不一致"));
            }
            Ok(owner)
        })
        .collect()
}

/// 正常读取项目级索引，落盘中断时只从受影响的项目恢复可核验的身份。
pub(crate) fn indexed_sessions(
    data: &Path,
    agent: Option<&str>,
) -> io::Result<Vec<SessionIdentity>> {
    let mut result = Vec::new();
    let agents = match agent {
        Some(id) => vec![id_directory(&data.join("agents"), id)],
        None => children(&data.join("agents"))?,
    };
    for agent_dir in stores(agents) {
        for project in children(&agent_dir.join("projects"))? {
            let index = project.join("sessions-index.json");
            let meta: Option<SessionIdentity> = fs::File::open(project.join("project.json"))
                .ok()
                .and_then(|file| serde_json::from_reader(file).ok());
            if let Some(meta) = meta.filter(|owner| {
                matches_project(data, owner, &project)
                    && owner.session_id.is_none()
                    && agent.is_none_or(|id| owner.agent_id == id)
            }) {
                if !project.join(".index-pending").try_exists()? {
                    if let Some(ids) = fs::File::open(&index)
                        .ok()
                        .and_then(|file| serde_json::from_reader::<_, BTreeSet<String>>(file).ok())
                    {
                        result.extend(
                            ids.into_iter()
                                .map(|id| SessionIdentity {
                                    session_id: Some(id),
                                    ..meta.clone()
                                })
                                .filter(|owner| {
                                    owner.agent_id != "codeagent"
                                        || owner.directory(data).starts_with(&project)
                                }),
                        );
                        continue;
                    }
                }
            }
            for directory in children(&project.join("sessions"))? {
                let identity = match fs::File::open(directory.join("identity.json")) {
                    Ok(file) => serde_json::from_reader::<_, SessionIdentity>(file)?,
                    Err(error)
                        if error.kind() == io::ErrorKind::NotFound
                            && fs::read_dir(&directory)?.next().is_none() =>
                    {
                        continue;
                    }
                    Err(error) => return Err(error),
                };
                if identity.agent_id == "codeagent" && identity.directory(data) != directory {
                    continue;
                }
                if identity.directory(data) != directory || identity.session_id.is_none() {
                    return Err(io::Error::other("会话归属与目录不一致"));
                }
                result.push(identity);
            }
        }
    }
    Ok(result)
}

fn display_slash_path(path: &Path) -> String {
    let value = path.to_string_lossy().replace('\\', "/");
    if let Some(unc) = value.strip_prefix("//?/UNC/") {
        return format!("//{unc}");
    }
    value
        .strip_prefix("//?/")
        .unwrap_or(&value)
        .trim_end_matches('/')
        .to_owned()
}

fn comparable_slash_path(value: &str) -> String {
    let normalized = value.replace('\\', "/");
    let stripped = if let Some(unc) = normalized.strip_prefix("//?/UNC/") {
        format!("//{unc}")
    } else {
        normalized
            .strip_prefix("//?/")
            .unwrap_or(&normalized)
            .to_owned()
    };
    let trimmed = stripped.trim_end_matches('/').to_owned();
    if cfg!(windows) && !trimmed.starts_with("//aaw-remote/") {
        trimmed.to_lowercase()
    } else {
        trimmed
    }
}

fn rewrite_project_str(raw: &str, changes: &[(PathBuf, PathBuf)]) -> Option<String> {
    if let Some(rest) = raw.strip_prefix("//aaw-project/") {
        let (id, encoded) = rest.split_once('/')?;
        let decoded = percent_encoding::percent_decode_str(encoded)
            .decode_utf8()
            .ok()?;
        let updated = rewrite_project_str(&decoded, changes)?;
        let reencoded =
            percent_encoding::utf8_percent_encode(&updated, percent_encoding::NON_ALPHANUMERIC);
        return Some(format!("//aaw-project/{id}/{reencoded}"));
    }
    let normalized = raw.replace('\\', "/");
    let value = if let Some(unc) = normalized.strip_prefix("//?/UNC/") {
        format!("//{unc}")
    } else {
        normalized
            .strip_prefix("//?/")
            .unwrap_or(&normalized)
            .trim_end_matches('/')
            .to_owned()
    };
    let key = comparable_slash_path(&value);
    let (source, target) = changes
        .iter()
        .filter(|(from, _)| {
            let from_key = comparable_slash_path(&display_slash_path(from));
            !from_key.is_empty()
                && (key == from_key
                    || key
                        .strip_prefix(&from_key)
                        .is_some_and(|tail| tail.starts_with('/')))
        })
        .max_by_key(|(from, _)| comparable_slash_path(&display_slash_path(from)).len())?;
    let from_len = comparable_slash_path(&display_slash_path(source)).len();
    let next = format!("{}{}", display_slash_path(target), &value[from_len..]);
    (comparable_slash_path(&next) != key).then_some(next)
}

fn move_dir_fallback(source: &Path, target: &Path) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::rename(source, target) {
        Ok(()) => Ok(()),
        Err(_) => {
            crate::storage_location::copy_verified(source, target)?;
            fs::remove_dir_all(source)
        }
    }
}

/// 当受管工具项目目录搬迁或改名（`old -> new`）时，将该目录下的原生会话快照、
/// 标题与元数据整体迁移并重绑到新项目路径下，确保点「继续开发」能直接打开原会话。
pub(crate) fn relocate_project_prefix(
    data: &Path,
    changes: &[(PathBuf, PathBuf)],
) -> Result<(), String> {
    if changes.is_empty() {
        return Ok(());
    }
    let agents_root = data.join("agents");
    if !agents_root.try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    for agent_dir in children(&agents_root).map_err(|e| e.to_string())? {
        for project_dir in children(&agent_dir.join("projects")).map_err(|e| e.to_string())? {
            let old_owner: Option<SessionIdentity> =
                fs::File::open(project_dir.join("project.json"))
                    .ok()
                    .and_then(|file| serde_json::from_reader(file).ok())
                    .or_else(|| {
                        children(&project_dir.join("sessions"))
                            .ok()?
                            .into_iter()
                            .find_map(|dir| {
                                let entry: SessionIdentity = serde_json::from_reader(
                                    fs::File::open(dir.join("identity.json")).ok()?,
                                )
                                .ok()?;
                                Some(SessionIdentity {
                                    session_id: None,
                                    ..entry
                                })
                            })
                    });
            let Some(old_owner) = old_owner else {
                continue;
            };
            let Some(rewritten) = rewrite_project_str(&old_owner.project, changes) else {
                continue;
            };
            let Some(new_owner) = SessionIdentity::new(&old_owner.agent_id, &rewritten, None)
            else {
                continue;
            };
            let target_project_dir = new_owner.project_directory(data);
            if target_project_dir == project_dir {
                continue;
            }
            fs::create_dir_all(target_project_dir.join("sessions")).map_err(|e| e.to_string())?;
            fs::File::create(target_project_dir.join(".index-pending"))
                .and_then(|file| file.sync_all())
                .map_err(|e| e.to_string())?;

            for dir in children(&project_dir.join("sessions")).map_err(|e| e.to_string())? {
                let entry: SessionIdentity = match fs::File::open(dir.join("identity.json")) {
                    Ok(file) => serde_json::from_reader(file).map_err(|e| e.to_string())?,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                    Err(error) => return Err(error.to_string()),
                };
                let Some(session_id) = entry.session_id.as_deref() else {
                    continue;
                };
                let Some(new_entry) =
                    SessionIdentity::new(&new_owner.agent_id, &new_owner.project, Some(session_id))
                else {
                    continue;
                };
                let dest = new_entry.directory(data);
                if !dest.try_exists().map_err(|e| e.to_string())? {
                    move_dir_fallback(&dir, &dest).map_err(|e| e.to_string())?;
                    crate::storage_preferences::write_record(
                        &dest.join("identity.json"),
                        &new_entry,
                    )?;
                    let meta_path = dest.join("metadata.json");
                    if meta_path.try_exists().map_err(|e| e.to_string())? {
                        let mut meta: serde_json::Value =
                            crate::storage_preferences::read_record(&meta_path)?;
                        if let Some(cwd) = meta.get("cwd").and_then(serde_json::Value::as_str) {
                            if let Some(next_cwd) = rewrite_project_str(cwd, changes) {
                                meta["cwd"] = serde_json::Value::String(next_cwd);
                                crate::storage_preferences::write_record(&meta_path, &meta)?;
                            }
                        }
                    }
                } else {
                    fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
                }
            }

            let old_draft = project_dir.join("draft");
            if old_draft.try_exists().map_err(|e| e.to_string())? {
                let new_draft = target_project_dir.join("draft");
                if !new_draft.try_exists().map_err(|e| e.to_string())? {
                    move_dir_fallback(&old_draft, &new_draft).map_err(|e| e.to_string())?;
                    let draft_identity = new_draft.join("identity.json");
                    if draft_identity.try_exists().map_err(|e| e.to_string())? {
                        crate::storage_preferences::write_record(&draft_identity, &new_owner)?;
                    }
                } else {
                    fs::remove_dir_all(&old_draft).map_err(|e| e.to_string())?;
                }
            }

            rebuild_index(&target_project_dir, &new_owner).map_err(|e| e.to_string())?;
            if project_dir.try_exists().map_err(|e| e.to_string())? {
                fs::remove_dir_all(&project_dir).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

pub(crate) fn relocate_project(data: &Path, from: &str, to: &str) -> Result<(), String> {
    if from.trim().is_empty() || to.trim().is_empty() {
        return Ok(());
    }
    relocate_project_prefix(data, &[(PathBuf::from(from), PathBuf::from(to))])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn case_distinct_protocol_ids_keep_independent_directories() {
        let temp = tempfile::tempdir().unwrap();
        let first = SessionIdentity::new("agent", "d:/workspace", Some("ses_AbC")).unwrap();
        let second = SessionIdentity::new("agent", "d:/workspace", Some("ses_abc")).unwrap();
        let a = first.ensure(temp.path()).unwrap();
        let b = second.ensure(temp.path()).unwrap();
        assert_ne!(a, b);
        assert_eq!(first.ensure(temp.path()).unwrap(), a);
        assert_eq!(second.ensure(temp.path()).unwrap(), b);
    }

    #[test]
    fn upgrades_old_project_with_all_files_and_can_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let owner = SessionIdentity::new("native-opencode", "D:/Repo", Some("ses_Ab-2")).unwrap();
        let session = owner.ensure(data).unwrap();
        fs::write(session.join("messages.json"), "history").unwrap();
        let project = owner.project_directory(data);
        let old = data
            .join("agents")
            .join(legacy_component(&owner.agent_id))
            .join("projects")
            .join(legacy_component(&owner.project));
        fs::rename(
            &session,
            session.parent().unwrap().join(legacy_component("ses_Ab-2")),
        )
        .unwrap();
        fs::create_dir_all(old.parent().unwrap()).unwrap();
        fs::rename(project, old).unwrap();
        upgrade_directory_names(data).unwrap();
        upgrade_directory_names(data).unwrap();
        assert_eq!(identities(data).unwrap(), vec![owner]);
        assert_eq!(session.file_name().unwrap(), "ses_Ab-2");
        assert_eq!(
            fs::read_to_string(session.join("messages.json")).unwrap(),
            "history"
        );
    }

    #[test]
    fn interrupted_removal_repairs_project_index_without_removing_neighbor() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let first = SessionIdentity::new("agent", "D:/repo", Some("first")).unwrap();
        let neighbor = SessionIdentity::new("agent", "D:/repo", Some("second")).unwrap();
        first.ensure(data).unwrap();
        neighbor.ensure(data).unwrap();
        let project = first.project_directory(data);
        fs::write(project.join(".index-pending"), "").unwrap();
        fs::remove_dir_all(first.directory(data)).unwrap();
        repair_after_removal(data, &first).unwrap();
        assert_eq!(identities(data).unwrap(), vec![neighbor]);
        let ids: Vec<String> =
            serde_json::from_reader(fs::File::open(project.join("sessions-index.json")).unwrap())
                .unwrap();
        assert_eq!(ids, vec!["second"]);
    }

    #[test]
    fn identity_survives_command_updates_and_separates_projects_and_protocol_ids() {
        let dir = tempfile::tempdir().unwrap();
        let first =
            SessionIdentity::new(r#"["agent","v1.exe"]"#, "D:/Project", Some("../CON")).unwrap();
        let changed =
            SessionIdentity::new(r#"["agent","v2.exe"]"#, "d:/project", Some("../CON")).unwrap();
        assert_eq!(first, changed);
        let published = first.ensure(dir.path()).unwrap();
        assert_eq!(changed.ensure(dir.path()).unwrap(), published);
        assert!(published.starts_with(dir.path().join("agents")));
        assert_ne!(
            SessionIdentity::new("agent", "D:/other", Some("../CON"))
                .unwrap()
                .directory(dir.path()),
            published
        );
        assert_ne!(
            SessionIdentity::new("agent", "D:/Project", Some("../con"))
                .unwrap()
                .directory(dir.path()),
            published
        );
        assert_ne!(
            SessionIdentity::new("agent", "D:/Project", None)
                .unwrap()
                .directory(dir.path()),
            published
        );
        assert_eq!(directories(dir.path()).unwrap(), vec![published]);
    }
}

#[cfg(test)]
mod deletion_tests {
    use super::*;

    #[test]
    fn removes_one_index_entry_without_reading_other_session_identities() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let target = SessionIdentity::new("codeagent", "D:/repo", Some("one")).unwrap();
        let neighbor = SessionIdentity::new("codeagent", "D:/repo", Some("two")).unwrap();
        target.ensure(data).unwrap();
        let neighbor_dir = neighbor.ensure(data).unwrap();
        // 如果重新扫描项目，损坏的邻居身份会使操作失败。
        fs::write(neighbor_dir.join("identity.json"), "{}").unwrap();
        remove_indexed_directory(data, &target).unwrap();
        assert!(!target.directory(data).exists());
        assert!(neighbor_dir.exists());
        let ids: BTreeSet<String> = serde_json::from_slice(
            &fs::read(target.project_directory(data).join("sessions-index.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(ids, BTreeSet::from(["two".to_owned()]));
    }

    #[test]
    fn resumes_staged_deletion_and_repairs_interrupted_index() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let target = SessionIdentity::new("codeagent", "D:/repo", Some("one")).unwrap();
        let neighbor = SessionIdentity::new("codeagent", "D:/repo", Some("two")).unwrap();
        let directory = target.ensure(data).unwrap();
        neighbor.ensure(data).unwrap();
        let project = target.project_directory(data);
        let staging = project.join(".deleting");
        fs::create_dir(&staging).unwrap();
        let staged = staging.join(format!("{:x}", Sha256::digest(b"one")));
        fs::write(project.join(".index-pending"), "").unwrap();
        fs::rename(directory, &staged).unwrap();
        repair_after_removal(data, &target).unwrap();
        assert!(!staged.exists());
        let ids: BTreeSet<String> =
            serde_json::from_slice(&fs::read(project.join("sessions-index.json")).unwrap())
                .unwrap();
        assert_eq!(ids, BTreeSet::from(["two".to_owned()]));
    }
}
