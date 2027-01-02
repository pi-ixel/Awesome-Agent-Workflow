use crate::session_layout::{SessionIdentity, indexed_sessions};
use crate::storage_preferences::{read_record, write_record};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionMetadata {
    // 老记录没有来源，沿用 ACP。新来源在发布会话身份前落盘。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_id: Option<String>,
    pub archive: Option<Archive>,
    #[serde(default)]
    pub unread: bool,
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listing: Option<Listing>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Listing {
    title: Option<String>,
    updated_at: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListedSession {
    session_id: String,
    #[serde(flatten)]
    listing: Listing,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Archive {
    pub title: String,
    pub updated_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionRecord {
    #[serde(flatten)]
    pub owner: SessionIdentity,
    pub metadata: SessionMetadata,
    pub title: Option<String>,
}

impl SessionRecord {
    /// 手动起的名字优先，其次是归档时和 Agent 给的标题。
    pub(crate) fn display_title(&self) -> Option<String> {
        self.title
            .clone()
            .or_else(|| {
                self.metadata
                    .archive
                    .as_ref()
                    .map(|archive| archive.title.clone())
            })
            .or_else(|| self.metadata.listing.as_ref()?.title.clone())
    }

    pub(crate) fn listed_at(&self) -> Option<String> {
        let listing = self.metadata.listing.as_ref();
        let archive = self.metadata.archive.as_ref();
        listing
            .and_then(|listing| listing.updated_at.clone())
            .or_else(|| archive?.updated_at.clone())
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Unassigned {
    owners: BTreeSet<Source>,
    records: BTreeMap<String, serde_json::Value>,
}

type Source = (String, String, String);
type Titles = BTreeMap<String, Option<String>>;
pub(crate) const TITLE: &str = "manual";

fn root_key(owner: &SessionIdentity) -> String {
    let primary = owner.primary_project().replace('\\', "/");
    let root = if primary.starts_with("//") {
        "//"
    } else if primary.starts_with('/') {
        "/"
    } else {
        ""
    };
    let mut parts = Vec::new();
    for part in primary[root.len()..].split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|part: &&str| !part.ends_with(':')) => {
                parts.pop();
            }
            ".." => {}
            _ => parts.push(part),
        }
    }
    let mut path = format!("{root}{}", parts.join("/"));
    if path.as_bytes().get(1) == Some(&b':') && path.len() == 2 {
        path.push('/');
    }
    if !path.starts_with("//aaw-remote/")
        && (path.starts_with("//") || path.as_bytes().get(1) == Some(&b':'))
    {
        path = path.to_lowercase();
    }
    path
}

fn source(owner: &SessionIdentity) -> Source {
    (
        owner.agent_id.clone(),
        root_key(owner),
        owner.session_id.clone().unwrap_or_default(),
    )
}

fn local_codeagent(agent: &str, root: &str) -> bool {
    agent == "codeagent" && !root.starts_with("//aaw-remote/")
}

fn registration_root(owner: &SessionIdentity) -> String {
    let root = root_key(owner);
    if local_codeagent(&owner.agent_id, &root) {
        return String::new();
    }
    root
}

fn hash(value: &impl Serialize) -> Result<String, String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(value).map_err(|error| error.to_string())?)
    ))
}

fn unassigned_path(data: &Path) -> PathBuf {
    data.join("migration/session-metadata-unassigned.json")
}

fn source_marker(data: &Path, owner: &SessionIdentity) -> Result<PathBuf, String> {
    Ok(data
        .join("runtime/session-deletions/source")
        .join(hash(&source(owner))? + ".json"))
}

pub(crate) fn lock_file(data: &Path, name: &str) -> Result<File, String> {
    let dir = data.join("runtime/locks");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join(name))
        .map_err(|error| error.to_string())
}

fn normal_access(data: &Path) -> Result<File, String> {
    let file = lock_file(data, "session-metadata-migration.lock")?;
    file.lock_shared().map_err(|error| error.to_string())?;
    Ok(file)
}

pub(crate) fn migration_lock(data: &Path) -> Result<File, String> {
    let file = lock_file(data, "session-metadata-migration.lock")?;
    file.lock().map_err(|error| error.to_string())?;
    Ok(file)
}

pub(crate) fn source_lock(data: &Path, owner: &SessionIdentity) -> Result<(File, File), String> {
    let migration = normal_access(data)?;
    let key = hash(&(&owner.agent_id, registration_root(owner)))?;
    let file = lock_file(data, &format!("sessions-{key}.lock"))?;
    file.lock().map_err(|error| error.to_string())?;
    Ok((migration, file))
}

pub(crate) fn mark_source_deleted(data: &Path, owner: &SessionIdentity) -> Result<(), String> {
    if read_record::<Option<SessionIdentity>>(&source_marker(data, owner)?)?.as_ref() == Some(owner)
    {
        return Ok(());
    }
    runtime_metadata(data, owner, "acp", true)?;
    write_record(&source_marker(data, owner)?, owner)
}

// SDK 必须同时核实原生身份和本机唯一归档项。只有明确回执才发布删除标记。
pub(crate) fn sdk_archive(
    data: &Path,
    project: &str,
    id: &str,
) -> Result<(SessionIdentity, PathBuf, PathBuf), String> {
    let target = SessionIdentity::new("codeagent", project, Some(id)).ok_or("缺少会话归属")?;
    let marker = source_marker(data, &target)?;
    let pending = marker.with_extension("pending");
    if let Some(done) = read_record::<Option<SessionIdentity>>(&marker)? {
        if source(&done) != source(&target) {
            return Err("删除标记与目标不符".into());
        }
        return Ok((done, marker, pending));
    }
    let owners = memberships(data, Some("codeagent"))?
        .into_iter()
        .filter(|o| o.session_id == target.session_id)
        .collect::<Vec<_>>();
    let [owner] = owners.as_slice() else {
        return Err("会话归属存在冲突，已保留归档".into());
    };
    let meta: SessionMetadata = read_record(&owner.directory(data).join("metadata.json"))?;
    if source(owner) != source(&target) || meta.archive.is_none() {
        return Err("请先核对项目并归档会话".into());
    }
    Ok((owner.clone(), marker, pending))
}

// 文件删除器只认识 ACP 的目录布局。另一个窗口可能已经登记了 SDK 同名会话。
pub(crate) fn acp_deletion_lock(
    data: &Path,
    session_id: &str,
    cwd: &str,
) -> Result<(File, File), String> {
    let target = SessionIdentity::new("codeagent", cwd, Some(session_id)).ok_or("会话身份无效")?;
    let lock = source_lock(data, &target)?;
    for owner in memberships(data, Some("codeagent"))? {
        if owner.session_id == target.session_id
            && registration_root(&owner) == registration_root(&target)
        {
            runtime_metadata(data, &owner, "acp", true)?;
        }
    }
    Ok(lock)
}

pub(crate) fn deleted(data: &Path, owner: &SessionIdentity) -> Result<bool, String> {
    for marker in [
        source_marker(data, owner)?,
        owner
            .deleted_marker(data)
            .map_err(|error| error.to_string())?,
    ] {
        if marker.try_exists().map_err(|error| error.to_string())? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn memberships(data: &Path, agent: Option<&str>) -> Result<Vec<SessionIdentity>, String> {
    let mut owners = indexed_sessions(data, agent).map_err(|error| error.to_string())?;
    for record in crate::session_recovery::list(data)? {
        if agent.is_none_or(|id| id == record.owner.agent_id) && !owners.contains(&record.owner) {
            owners.push(record.owner);
        }
    }
    Ok(owners)
}

fn record(data: &Path, owner: SessionIdentity) -> Result<SessionRecord, String> {
    let dir = owner.directory(data);
    let titles: Titles = read_record(&dir.join("titles.json"))?;
    Ok(SessionRecord {
        metadata: read_record(&dir.join("metadata.json"))?,
        title: titles.get(TITLE).cloned().flatten(),
        owner,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionRecords {
    records: Vec<SessionRecord>,
    conflicts: BTreeSet<Source>,
    cross_project_agent_ids: &'static [&'static str],
}

impl SessionRecords {
    pub(crate) fn into_records(self) -> Vec<SessionRecord> {
        self.records
    }
}

fn codeagent_display_records(
    data: &Path,
    history: &Path,
    records: &mut Vec<SessionRecord>,
    unassigned: &Unassigned,
    conflicts: &mut BTreeSet<Source>,
) {
    let mut groups = BTreeMap::<String, Vec<usize>>::new();
    for (index, record) in records.iter().enumerate() {
        if local_codeagent(&record.owner.agent_id, &root_key(&record.owner)) {
            groups
                .entry(source(&record.owner).2)
                .or_default()
                .push(index);
        }
    }
    groups.retain(|_, candidates| candidates.len() > 1);
    if groups.is_empty() || !history.is_dir() {
        return;
    }
    let preferences: Titles =
        read_record(&data.join("configuration/preferences.json")).unwrap_or_default();
    let tasks: serde_json::Value = preferences
        .get("aaw-desktop/scheduled-tasks.v1")
        .and_then(Option::as_deref)
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();
    let scheduled: BTreeSet<_> = tasks["runs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|run| {
            let session = &run["session"];
            let owner = SessionIdentity::new(
                session["agentKey"].as_str()?,
                session["workspacePath"].as_str()?,
                Some(session["sessionId"].as_str()?),
            )?;
            local_codeagent(&owner.agent_id, &root_key(&owner)).then_some(owner.session_id?)
        })
        .collect();
    let start = Instant::now();
    let mut hidden = BTreeSet::new();
    for (id, candidates) in groups {
        if start.elapsed() > Duration::from_secs(3) {
            break;
        }
        if candidates.iter().any(|&index| {
            records[index]
                .metadata
                .runtime_id
                .as_deref()
                .unwrap_or("acp")
                != "acp"
        }) || scheduled.contains(&id)
            || id.len() > 128
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            continue;
        }
        let mut verified = Vec::new();
        let mut incomplete = false;
        for &index in &candidates {
            let record = &records[index];
            let primary = record.owner.primary_project();
            let cwd = record.metadata.cwd.as_deref().unwrap_or(primary.as_ref());
            match crate::codeagent_history::resolve(history, &id, cwd, start) {
                Ok(Some(_)) => verified.push(index),
                Ok(None) => {}
                Err(_) => {
                    incomplete = true;
                    break;
                }
            }
        }
        let [winner] = verified.as_slice() else {
            continue;
        };
        if incomplete {
            continue;
        }
        let winner = *winner;
        // 只投影已有且已核验的归属。读取失败或归属不唯一时保留原来的显示。
        if records[winner].title.is_none()
            && read_record::<Titles>(&records[winner].owner.directory(data).join("titles.json"))
                .is_ok_and(|titles| !titles.contains_key(TITLE))
        {
            let mut manual = candidates
                .iter()
                .filter_map(|&index| records[index].title.as_deref());
            let manual_title = manual
                .next()
                .map(|title| manual.all(|other| other == title).then_some(title));
            let legacy = || {
                let mut allow_unscoped = true;
                for row in records
                    .iter()
                    .filter(|row| row.owner.session_id.as_deref() == Some(id.as_str()))
                {
                    if row.owner.agent_id == "codeagent"
                        && !local_codeagent(&row.owner.agent_id, &root_key(&row.owner))
                    {
                        return None;
                    }
                    allow_unscoped &= row.owner.agent_id == "codeagent";
                }
                let mut titles = unassigned.records.iter().filter_map(|(key, value)| {
                    let (agent, title_id) = key.strip_prefix("标题 ").and_then(title_address)?;
                    (title_id == id
                        && agent
                            .as_deref()
                            .map_or(allow_unscoped, |agent| agent == "codeagent"))
                    .then(|| value.as_str())
                    .flatten()
                    .filter(|title| !title.trim().is_empty())
                });
                let title = titles.next()?;
                titles.all(|other| other == title).then_some(title)
            };
            records[winner].title = manual_title.unwrap_or_else(legacy).map(str::to_owned);
        }
        conflicts.remove(&source(&records[winner].owner));
        hidden.extend(candidates.into_iter().filter(|&index| index != winner));
    }
    let mut index = 0;
    records.retain(|_| {
        let keep = !hidden.contains(&index);
        index += 1;
        keep
    });
}

pub(crate) fn read_session_records(
    data: &Path,
    history: Option<&Path>,
) -> Result<SessionRecords, String> {
    let _migration = normal_access(data)?;
    let unassigned: Unassigned = read_record(&unassigned_path(data))?;
    let mut conflicts = unassigned.owners.clone();
    let mut seen = BTreeSet::new();
    let mut records = Vec::new();
    for owner in memberships(data, None)? {
        if deleted(data, &owner)? {
            continue;
        }
        let key = source(&owner);
        if !seen.insert(key.clone()) {
            conflicts.insert(key.clone());
        }
        records.push(record(data, owner.clone()).unwrap_or_else(|error| {
            eprintln!("无法读取会话元数据 {key:?}: {error}");
            let metadata = read_record(&owner.directory(data).join("metadata.json"))
                .unwrap_or_else(|_| SessionMetadata {
                    runtime_id: Some("unknown".into()),
                    ..Default::default()
                });
            SessionRecord {
                owner,
                metadata,
                title: None,
            }
        }));
    }
    if let Some(history) = history {
        codeagent_display_records(data, history, &mut records, &unassigned, &mut conflicts);
    }
    records.retain(|record| !conflicts.contains(&source(&record.owner)));
    Ok(SessionRecords {
        records,
        conflicts,
        cross_project_agent_ids: &["codeagent"],
    })
}

#[tauri::command]
pub async fn session_metadata_list(app: tauri::AppHandle) -> Result<SessionRecords, String> {
    let data = crate::storage_location::data_dir(&app)?;
    let history = app
        .path()
        .home_dir()
        .ok()
        .and_then(|home| crate::codeagent_config::root(&home).ok())
        .map(|dir| dir.join("projects"));
    tauri::async_runtime::spawn_blocking(move || read_session_records(&data, history.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub(crate) enum SessionChange {
    Archive(Option<Archive>),
    Unread(bool),
    Cwd(Option<String>),
    Title(Option<String>),
}

impl SessionChange {
    fn field(&self) -> &'static str {
        match self {
            Self::Archive(_) => "归档",
            Self::Unread(_) => "未读",
            Self::Cwd(_) => "工作目录",
            Self::Title(_) => "标题",
        }
    }
}

// 调用者持有来源锁。不能把已发布但缺少元数据的旧身份重新认领为 SDK。
fn runtime_metadata(
    data: &Path,
    owner: &SessionIdentity,
    runtime_id: &str,
    registered: bool,
) -> Result<SessionMetadata, String> {
    let dir = owner.directory(data);
    let target = dir.join("metadata.json");
    let mut metadata: SessionMetadata = read_record(&target)?;
    if metadata.runtime_id.as_deref().unwrap_or("acp") == runtime_id {
        return Ok(metadata);
    }
    if registered
        || runtime_id != "sdk"
        || target.try_exists().map_err(|error| error.to_string())?
        || dir
            .join("identity.json")
            .try_exists()
            .map_err(|error| error.to_string())?
    {
        return Err("会话来源与当前运行方式不一致，已保留原会话".into());
    }
    metadata.runtime_id = Some(runtime_id.into());
    write_record(&target, &metadata)?;
    Ok(metadata)
}

fn update(
    data: &Path,
    owner: SessionIdentity,
    change: Option<SessionChange>,
    runtime_id: &str,
) -> Result<(), String> {
    if owner.session_id.as_deref().is_none_or(str::is_empty) {
        return Err("缺少会话 ID".into());
    }
    let _lock = source_lock(data, &owner)?;
    if deleted(data, &owner)? {
        return Err("会话已彻底删除".into());
    }
    let key = source(&owner);
    let unassigned: Unassigned = read_record(&unassigned_path(data))?;
    let registered = memberships(data, Some(&owner.agent_id))?;
    let root = registration_root(&owner);
    let existing_codeagent =
        local_codeagent(&owner.agent_id, &key.1) && registered.contains(&owner);
    // 旧登记保留原地址，跨项目互斥用于阻止新增登记。
    if !existing_codeagent
        && (unassigned.owners.contains(&key)
            || registered.iter().any(|other| {
                other != &owner
                    && other.session_id == owner.session_id
                    && registration_root(other) == root
            }))
    {
        return Err("该会话属于其他项目或归属待核对".into());
    }
    runtime_metadata(data, &owner, runtime_id, registered.contains(&owner))?;
    let dir = owner.ensure(data).map_err(|error| error.to_string())?;
    if let Some(change) = change {
        write_change(&dir, change)?;
    }
    Ok(())
}

fn write_change(dir: &Path, change: SessionChange) -> Result<(), String> {
    if let SessionChange::Title(title) = change {
        let target = dir.join("titles.json");
        let mut titles: Titles = read_record(&target)?;
        if titles.get(TITLE) == Some(&title) {
            return Ok(());
        }
        titles.insert(TITLE.into(), title);
        return write_record(&target, &titles);
    }
    let target = dir.join("metadata.json");
    let previous: SessionMetadata = read_record(&target)?;
    let mut metadata = previous.clone();
    match change {
        SessionChange::Archive(value) => metadata.archive = value,
        SessionChange::Unread(value) => metadata.unread = value,
        SessionChange::Cwd(value) => metadata.cwd = value,
        SessionChange::Title(_) => unreachable!(),
    }
    if metadata == previous {
        return Ok(());
    }
    write_record(&target, &metadata)
}

#[tauri::command]
pub async fn session_metadata_update(
    app: tauri::AppHandle,
    owner: SessionIdentity,
    change: Option<SessionChange>,
    runtime_id: Option<String>,
) -> Result<(), String> {
    let data = crate::storage_location::data_dir(&app)?;
    let owner = SessionIdentity::new(&owner.agent_id, &owner.project, owner.session_id.as_deref())
        .ok_or("会话身份无效")?;
    tauri::async_runtime::spawn_blocking(move || {
        update(&data, owner, change, runtime_id.as_deref().unwrap_or("acp"))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn save_listings(
    data: &Path,
    project: SessionIdentity,
    sessions: Vec<ListedSession>,
    runtime_id: &str,
) -> Result<Vec<ListedSession>, String> {
    let _lock = source_lock(data, &project)?;
    let root = registration_root(&project);
    let unassigned: Unassigned = read_record(&unassigned_path(data))?;
    let (mut existing, mut foreign) = (BTreeSet::new(), BTreeSet::new());
    for owner in memberships(data, Some(&project.agent_id))? {
        if registration_root(&owner) != root {
            continue;
        }
        if let Some(id) = owner.session_id {
            if owner.project == project.project {
                existing.insert(id);
            } else {
                foreign.insert(id);
            }
        }
    }
    let is_codeagent = local_codeagent(&project.agent_id, &root_key(&project));
    let mut saved = Vec::new();
    for session in sessions {
        let Some(owner) = SessionIdentity::new(
            &project.agent_id,
            &project.project,
            Some(&session.session_id),
        ) else {
            continue;
        };
        let existing_codeagent = is_codeagent && existing.contains(&session.session_id);
        if deleted(data, &owner)?
            || (!existing_codeagent
                && (foreign.contains(&session.session_id)
                    || unassigned.owners.contains(&source(&owner))))
        {
            continue;
        }
        let result = (|| {
            let target = owner.directory(data).join("metadata.json");
            let mut metadata = runtime_metadata(
                data,
                &owner,
                runtime_id,
                existing.contains(&session.session_id),
            )?;
            let mut listing = metadata.listing.clone().unwrap_or_default();
            let timestamp = |value: &Option<String>| {
                value
                    .as_deref()
                    .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
            };
            let incoming_time = timestamp(&session.listing.updated_at);
            let current_time = timestamp(&listing.updated_at);
            if incoming_time.is_none() || incoming_time >= current_time {
                if session.listing.title.is_some() {
                    listing.title = session.listing.title;
                }
                if incoming_time.is_some() {
                    listing.updated_at = session.listing.updated_at;
                }
            }
            if metadata.listing.as_ref() != Some(&listing) {
                owner.ensure(data).map_err(|error| error.to_string())?;
                metadata.listing = Some(listing.clone());
                write_record(&target, &metadata)?;
            }
            Ok::<_, String>(ListedSession {
                session_id: session.session_id,
                listing,
            })
        })();
        match result {
            Ok(session) => saved.push(session),
            Err(error) => eprintln!("无法保存会话列表元数据: {error}"),
        }
    }
    Ok(saved)
}

#[tauri::command]
pub async fn session_metadata_save_listings(
    app: tauri::AppHandle,
    project: SessionIdentity,
    sessions: Vec<ListedSession>,
    runtime_id: Option<String>,
) -> Result<Vec<ListedSession>, String> {
    let data = crate::storage_location::data_dir(&app)?;
    let project =
        SessionIdentity::new(&project.agent_id, &project.project, None).ok_or("项目身份无效")?;
    tauri::async_runtime::spawn_blocking(move || {
        save_listings(
            &data,
            project,
            sessions,
            runtime_id.as_deref().unwrap_or("acp"),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn session_metadata_relocate_project(
    app: tauri::AppHandle,
    from: String,
    to: String,
) -> Result<(), String> {
    let data = crate::storage_location::data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = migration_lock(&data)?;
        crate::session_layout::relocate_project(&data, &from, &to)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) const LEGACY_KEYS: [&str; 5] = [
    "aaw-desktop/session-project-owners.v1",
    "aaw-desktop/session-working-directories.v1",
    "aaw-desktop/session-unread-replies.v1",
    "aaw-desktop/archived-sessions.v1",
    "aaw-desktop/archived-session-metadata.v1",
];

fn title_address(key: &str) -> Option<(Option<String>, String)> {
    if let Some(id) = key.strip_prefix("aaw-desktop/session-title/") {
        return Some((None, id.into()));
    }
    let key = key.strip_prefix("aaw-desktop/session-title.v2/")?;
    let decoded = percent_encoding::percent_decode_str(key)
        .decode_utf8()
        .ok()?;
    let (agent, id): (String, String) = serde_json::from_str(&decoded).ok()?;
    Some((
        Some(SessionIdentity::new(&agent, ".", Some(&id))?.agent_id),
        id,
    ))
}

fn legacy_archive_key(key: &str) -> Option<(&str, &str, Option<String>)> {
    let mut parts = key.split('\0');
    let project = parts.next()?;
    let id = parts.next()?;
    let agent = parts
        .next()
        .map(|value| {
            percent_encoding::percent_decode_str(value)
                .decode_utf8()
                .map(|agent| agent.into_owned())
        })
        .transpose()
        .ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((project, id, agent))
}

fn add_evidence(evidence: &mut BTreeMap<Source, Vec<SessionIdentity>>, owner: SessionIdentity) {
    let owners = evidence.entry(source(&owner)).or_default();
    if !owners.contains(&owner) {
        owners.push(owner);
    }
}

fn decode_legacy(
    key: &str,
    raw: Option<&String>,
    unassigned: &mut Unassigned,
) -> serde_json::Value {
    let Some(raw) = raw else {
        return serde_json::Value::Null;
    };
    serde_json::from_str(raw).unwrap_or_else(|_| {
        unassigned.records.insert(key.into(), raw.clone().into());
        serde_json::Value::Null
    })
}

/// 旧索引仍供原有消息与 Diff 升级使用，本步骤在这些迁移完成后运行。
pub(crate) fn migrate_legacy(data: &Path, webview: Option<&Titles>) -> Result<usize, String> {
    let marker = data.join("migration/session-metadata-v1.json");
    if marker.try_exists().map_err(|error| error.to_string())? {
        return Ok(0);
    }
    let _preferences = crate::storage_preferences::configuration_lock(data)?;
    let prefs_path = data.join("configuration/preferences.json");
    let titles_path = data.join("configuration/session-titles.json");
    let mut prefs: Titles = read_record(&prefs_path)?;
    let shared_titles: Titles = read_record(&titles_path)?;
    let empty = Titles::new();
    let webview = webview.unwrap_or(&empty);
    let mut unresolved: Unassigned = read_record(&unassigned_path(data))?;
    let values: Vec<_> = LEGACY_KEYS
        .iter()
        .map(|&key| {
            if let (Some(native), Some(web)) = (prefs.get(key), webview.get(key)) {
                if native != web && web.is_some() {
                    unresolved
                        .records
                        .insert(format!("WebView 副本 {key}"), serde_json::json!(web));
                }
            }
            let value = prefs
                .get(key)
                .or_else(|| webview.get(key))
                .and_then(Option::as_ref);
            decode_legacy(key, value, &mut unresolved)
        })
        .collect();
    for (index, value) in values.iter().enumerate() {
        let expected = if index == 2 || index == 3 {
            value.is_array()
        } else {
            value.is_object()
        };
        if !value.is_null() && !expected {
            unresolved
                .records
                .insert(LEGACY_KEYS[index].into(), value.clone());
        }
    }
    let mut evidence = BTreeMap::new();
    let mut registered = BTreeSet::new();
    for owner in memberships(data, None)? {
        add_evidence(&mut evidence, owner);
    }
    if let Some(owners) = values[0].as_object() {
        for (key, project) in owners {
            let owner = (|| {
                let (agent, root, id): Source = serde_json::from_str(key).ok()?;
                let owner = SessionIdentity::new(&agent, project.as_str()?, Some(&id))?;
                (source(&owner) == (agent, root, id)).then_some(owner)
            })();
            match owner {
                Some(owner) => {
                    registered.insert(source(&owner));
                    add_evidence(&mut evidence, owner);
                }
                None => {
                    unresolved
                        .records
                        .insert(format!("归属 {key}"), project.clone());
                }
            }
        }
    }

    let mut changes = Vec::new();
    if let Some(directories) = values[1].as_object() {
        for (key, cwd) in directories {
            let owner = serde_json::from_str::<(String, String, String)>(key)
                .ok()
                .and_then(|(agent, project, id)| SessionIdentity::new(&agent, &project, Some(&id)));
            if let (Some(owner), Some(cwd)) = (owner, cwd.as_str()) {
                add_evidence(&mut evidence, owner.clone());
                changes.push((owner, SessionChange::Cwd(Some(cwd.into()))));
            } else {
                unresolved
                    .records
                    .insert(format!("工作目录 {key}"), cwd.clone());
            }
        }
    }
    if let Some(replies) = values[2].as_array() {
        for (index, reply) in replies.iter().enumerate() {
            let owner = reply.get("agentId").and_then(|agent| {
                SessionIdentity::new(
                    agent.as_str()?,
                    reply.get("project")?.as_str()?,
                    Some(reply.get("sessionId")?.as_str()?),
                )
            });
            if let Some(owner) = owner {
                add_evidence(&mut evidence, owner.clone());
                changes.push((owner, SessionChange::Unread(true)));
            } else {
                unresolved
                    .records
                    .insert(format!("未读 {index}"), reply.clone());
            }
        }
    }
    if let Some(archives) = values[3].as_array() {
        // 先收集带 Agent 的记录，供旧的无 Agent 归档键核对。
        for key in archives.iter().filter_map(serde_json::Value::as_str) {
            if let Some((project, id, Some(agent))) = legacy_archive_key(key) {
                if let Some(owner) = SessionIdentity::new(&agent, project, Some(id)) {
                    add_evidence(&mut evidence, owner);
                }
            }
        }
        for (index, value) in archives.iter().enumerate() {
            let Some(key) = value.as_str() else {
                unresolved
                    .records
                    .insert(format!("归档 {index}"), value.clone());
                continue;
            };
            let snapshot = values[4].get(key);
            let owner = legacy_archive_key(key).and_then(|(project, id, agent)| {
                if let Some(agent) = agent {
                    return SessionIdentity::new(&agent, project, Some(id));
                }
                let project = SessionIdentity::new(".", project, None)?.project;
                let mut candidates = evidence.values().flatten().filter(|owner| {
                    owner.project == project && owner.session_id.as_deref() == Some(id)
                });
                let found = candidates.next()?.clone();
                candidates.next().is_none().then_some(found)
            });
            if let Some(owner) = owner {
                let archive = Archive {
                    title: snapshot
                        .and_then(|entry| entry.get("title"))
                        .and_then(|value| value.as_str())
                        .unwrap_or("会话")
                        .to_owned(),
                    updated_at: snapshot
                        .and_then(|entry| entry.get("updatedAt"))
                        .and_then(|value| value.as_str())
                        .map(str::to_owned),
                };
                changes.push((owner, SessionChange::Archive(Some(archive))));
            } else {
                unresolved.records.insert(
                    format!("归档 {key}"),
                    snapshot.cloned().unwrap_or(serde_json::Value::Null),
                );
            }
        }
    }

    let mut owners = BTreeMap::new();
    for (key, entries) in evidence {
        let mut live = Vec::new();
        for owner in entries {
            if !deleted(data, &owner)? {
                live.push(owner);
            }
        }
        match live.as_slice() {
            [owner] => {
                if registered.contains(&key) && !unresolved.owners.contains(&key) {
                    owner.ensure(data).map_err(|error| error.to_string())?;
                }
                owners.insert(key, owner.clone());
            }
            [] => {}
            _ => {
                unresolved.owners.insert(key.clone());
                unresolved.records.insert(
                    format!("归属冲突 {key:?}"),
                    serde_json::to_value(&live).map_err(|error| error.to_string())?,
                );
            }
        }
    }
    let mut patches = BTreeMap::<(Source, &str), Option<SessionChange>>::new();
    let mut retain_source = false;
    for (owner, change) in changes {
        let key = source(&owner);
        if owners.get(&key) == Some(&owner) && !unresolved.owners.contains(&key) {
            let patch = patches
                .entry((key, change.field()))
                .or_insert_with(|| Some(change.clone()));
            if patch.as_ref() != Some(&change) {
                *patch = None;
                retain_source = true;
            }
        } else if !deleted(data, &owner)? {
            retain_source = true;
        }
    }
    if retain_source {
        for (key, value) in LEGACY_KEYS.iter().zip(&values) {
            if !value.is_null() {
                unresolved.records.insert((*key).into(), value.clone());
            }
        }
    }
    for ((key, _), change) in patches {
        if let Some(change) = change {
            let dir = owners[&key]
                .ensure(data)
                .map_err(|error| error.to_string())?;
            write_change(&dir, change.clone())?;
            let saved: SessionMetadata = read_record(&dir.join("metadata.json"))?;
            let verified = match change {
                SessionChange::Archive(value) => saved.archive == value,
                SessionChange::Unread(value) => saved.unread == value,
                SessionChange::Cwd(value) => saved.cwd == value,
                SessionChange::Title(_) => unreachable!(),
            };
            if !verified {
                return Err("会话元数据迁移核验失败".into());
            }
        }
    }

    let mut titles: BTreeMap<PathBuf, BTreeSet<Option<String>>> = BTreeMap::new();
    for (key, title) in webview
        .iter()
        .chain(shared_titles.iter())
        .filter(|(key, _)| title_address(key).is_some())
    {
        let Some((agent, id)) = title_address(key) else {
            continue;
        };
        let mut candidates = owners.values().filter(|owner| {
            !unresolved.owners.contains(&source(owner))
                && owner.session_id.as_deref() == Some(&id)
                && agent.as_ref().is_none_or(|agent| *agent == owner.agent_id)
        });
        match (candidates.next(), candidates.next()) {
            (Some(owner), None) => {
                titles
                    .entry(owner.directory(data))
                    .or_default()
                    .insert(title.clone());
            }
            _ => {
                unresolved.records.insert(
                    format!("标题 {key}"),
                    serde_json::to_value(title).unwrap_or_default(),
                );
            }
        }
    }
    for owner in owners.into_values() {
        let dir = owner.directory(data);
        let local: Titles = read_record(&dir.join("titles.json"))?;
        if local.contains_key(TITLE) {
            continue;
        }
        let mut values = titles.remove(&dir).unwrap_or_default();
        values.extend(
            local
                .iter()
                .filter(|(key, _)| title_address(key).is_some())
                .map(|(_, title)| title.clone()),
        );
        if values.len() == 1 {
            let title = values.pop_first().flatten();
            owner.ensure(data).map_err(|error| error.to_string())?;
            write_change(&dir, SessionChange::Title(title.clone()))?;
            let saved: Titles = read_record(&dir.join("titles.json"))?;
            if saved.get(TITLE) != Some(&title) {
                return Err("会话标题迁移核验失败".into());
            }
        } else if values.len() > 1 {
            unresolved.records.insert(
                format!("标题冲突 {:?}", source(&owner)),
                serde_json::to_value(&values).map_err(|error| error.to_string())?,
            );
        }
    }
    let count = unresolved.records.len();
    if count != 0 || !unresolved.owners.is_empty() {
        let path = unassigned_path(data);
        write_record(&path, &unresolved)?;
        let verified: Unassigned = read_record(&path)?;
        if verified.records != unresolved.records || verified.owners != unresolved.owners {
            return Err("会话元数据迁移核验失败".into());
        }
    }
    let mut changed = false;
    for key in LEGACY_KEYS {
        changed |= prefs.remove(key).is_some();
    }
    if changed {
        write_record(&prefs_path, &prefs)?;
    }
    if titles_path
        .try_exists()
        .map_err(|error| error.to_string())?
    {
        fs::remove_file(titles_path).map_err(|error| error.to_string())?;
    }
    write_record(&marker, &true)?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn owner(project: &str, id: &str) -> SessionIdentity {
        SessionIdentity::new("agent", project, Some(id)).unwrap()
    }

    #[test]
    fn sdk_delete_requires_verified_archived_owner_and_receipt_blocks_late_writes() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let owner = SessionIdentity::new("codeagent", "D:/project", Some("session")).unwrap();
        let archive = || sdk_archive(data, "D:/project", "session");
        assert!(archive().is_err());
        update(data, owner.clone(), None, "sdk").unwrap();
        assert!(archive().is_err());
        let row = Archive {
            title: "archived".into(),
            updated_at: None,
        };
        update(
            data,
            owner.clone(),
            Some(SessionChange::Archive(Some(row))),
            "sdk",
        )
        .unwrap();
        assert!(sdk_archive(data, "D:/other", "session").is_err());
        let (target, marker, pending) = archive().unwrap();
        assert_eq!(owner, target);
        std::fs::create_dir_all(pending.parent().unwrap()).unwrap();
        File::create_new(&pending).unwrap();
        assert!(!deleted(data, &owner).unwrap());
        assert!(File::create_new(&pending).is_err());
        write_record(&marker, &target).unwrap();
        assert!(deleted(data, &owner).unwrap());
        assert!(update(data, owner, None, "sdk").is_err());
        assert!(archive().is_ok());
    }

    #[test]
    fn runtime_source_survives_restart_and_blocks_cross_mode_writes_and_deletes() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let project = SessionIdentity::new("codeagent", "D:/project", None).unwrap();
        let session = |id| SessionIdentity::new("codeagent", "D:/project", Some(id)).unwrap();
        let row = |id: &str| ListedSession {
            session_id: id.into(),
            listing: Listing {
                title: Some("列表标题".into()),
                updated_at: None,
            },
        };
        let legacy = session("legacy");
        legacy.ensure(data).unwrap();
        assert!(update(data, legacy.clone(), None, "sdk").is_err());
        let listed = save_listings(
            data,
            project.clone(),
            vec![row("legacy"), row("sdk")],
            "sdk",
        )
        .unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].session_id, "sdk");
        assert_eq!(
            record(data, legacy).unwrap().metadata,
            SessionMetadata::default()
        );
        let created = session("created");
        update(
            data,
            created.clone(),
            Some(SessionChange::Cwd(Some("D:/work".into()))),
            "sdk",
        )
        .unwrap();
        update(
            data,
            created.clone(),
            Some(SessionChange::Title(Some("手动".into()))),
            "sdk",
        )
        .unwrap();
        assert!(
            update(
                data,
                created.clone(),
                Some(SessionChange::Title(None)),
                "acp"
            )
            .is_err()
        );
        assert!(
            save_listings(data, project, vec![row("created"), row("sdk")], "acp")
                .unwrap()
                .is_empty()
        );
        let reopened = read_session_records(data, None).unwrap();
        assert_eq!(reopened.records.len(), 3);
        let saved = reopened
            .records
            .iter()
            .find(|entry| entry.owner == created)
            .unwrap();
        assert_eq!(saved.metadata.runtime_id.as_deref(), Some("sdk"));
        assert_eq!(saved.metadata.cwd.as_deref(), Some("D:/work"));
        assert_eq!(saved.title.as_deref(), Some("手动"));
        assert!(saved.metadata.listing.is_none());
        assert!(acp_deletion_lock(data, "created", "D:/work").is_err());
        assert!(acp_deletion_lock(data, "legacy", "D:/project").is_ok());
        assert!(mark_source_deleted(data, &created).is_err());
        assert!(!deleted(data, &created).unwrap());
    }

    #[test]
    fn list_metadata_survives_reopen_without_overwriting_manual_or_newer_fields() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let project = SessionIdentity::new("agent", "D:/AAW", None).unwrap();
        let target = owner("D:/AAW", "session");
        let dir = target.ensure(data).unwrap();
        write_record(&dir.join("metadata.json"), &json!({ "unread": true })).unwrap();
        update(
            data,
            target.clone(),
            Some(SessionChange::Title(Some("手动".into()))),
            "acp",
        )
        .unwrap();
        let newer = "2026-11-28T11:00:00.000Z";
        let listing = |title: Option<&str>, updated_at: Option<&str>| ListedSession {
            session_id: "session".into(),
            listing: Listing {
                title: title.map(str::to_owned),
                updated_at: updated_at.map(str::to_owned),
            },
        };
        save_listings(
            data,
            project.clone(),
            vec![listing(Some("自动"), Some(newer))],
            "acp",
        )
        .unwrap();
        save_listings(
            data,
            project.clone(),
            vec![listing(Some("旧标题"), Some("2026-11-28T10:00:00Z"))],
            "acp",
        )
        .unwrap();
        save_listings(
            data,
            project,
            vec![listing(None, Some("2026-11-28T12:00:00.000Z"))],
            "acp",
        )
        .unwrap();
        let reopened = record(data, target).unwrap();
        assert_eq!(reopened.title.as_deref(), Some("手动"));
        assert!(reopened.metadata.unread);
        let cached = reopened.metadata.listing.unwrap();
        assert_eq!(cached.title.as_deref(), Some("自动"));
        assert_eq!(
            cached.updated_at.as_deref(),
            Some("2026-11-28T12:00:00.000Z")
        );
    }

    #[test]
    fn lists_register_new_sessions_without_recreating_deleted_or_foreign_sessions() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let project = SessionIdentity::new("agent", "D:/AAW", None).unwrap();
        let foreign = owner(
            "//aaw-project/11111111-2222-3333-4444-555555555555/D%3A%2FAAW",
            "foreign",
        );
        foreign.ensure(data).unwrap();
        mark_source_deleted(data, &owner("D:/AAW", "deleted")).unwrap();
        let sessions = ["new", "deleted", "foreign"]
            .into_iter()
            .map(|id| ListedSession {
                session_id: id.into(),
                listing: Listing {
                    title: Some("自动".into()),
                    updated_at: None,
                },
            })
            .collect();
        let saved = save_listings(data, project, sessions, "acp").unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].session_id, "new");
        assert!(!owner("D:/AAW", "deleted").directory(data).exists());
        assert!(!owner("D:/AAW", "foreign").directory(data).exists());
        assert_eq!(memberships(data, Some("agent")).unwrap().len(), 2);
    }

    #[test]
    fn migration_leaves_recovery_only_sessions_unmaterialized() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let recovering = owner("D:/AAW", "recovering");
        crate::session_recovery::save(data, &recovering, crate::session_recovery::Phase::Retained)
            .unwrap();
        assert_eq!(migrate_legacy(data, None).unwrap(), 0);
        assert_eq!(memberships(data, None).unwrap(), vec![recovering.clone()]);
        assert!(update(data, recovering.clone(), None, "sdk").is_err());
        assert!(!recovering.directory(data).exists());
    }

    #[test]
    fn concurrent_cross_runtime_claims_publish_one_source() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let owner = SessionIdentity::new("codeagent", "D:/project", Some("same")).unwrap();
        let project = SessionIdentity::new("codeagent", "D:/project", None).unwrap();
        std::thread::scope(|scope| {
            let acp = scope.spawn(|| update(data, owner.clone(), None, "acp").is_ok());
            let sdk = scope.spawn(|| {
                let row = ListedSession {
                    session_id: "same".into(),
                    listing: Listing::default(),
                };
                !save_listings(data, project, vec![row], "sdk")
                    .unwrap()
                    .is_empty()
            });
            let acp_won = acp.join().unwrap();
            assert_ne!(acp_won, sdk.join().unwrap());
            let saved = record(data, owner.clone()).unwrap();
            assert_eq!(saved.metadata.runtime_id.is_none(), acp_won);
            assert_eq!(saved.metadata.listing.is_none(), acp_won);
        });
    }

    #[test]
    fn sibling_projects_share_the_claim_and_delete_scope() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let single = owner("D:/AAW", "session");
        let group = owner(
            "//aaw-project/11111111-2222-3333-4444-555555555555/D%3A%2FAAW",
            "session",
        );
        std::thread::scope(|scope| {
            let first = scope.spawn(|| update(data, single.clone(), None, "acp"));
            let second = scope.spawn(|| update(data, group.clone(), None, "acp"));
            assert_ne!(
                first.join().unwrap().is_ok(),
                second.join().unwrap().is_ok()
            );
        });
        let records = memberships(data, None).unwrap();
        assert_eq!(records.len(), 1);
        mark_source_deleted(data, &records[0]).unwrap();
        crate::session_recovery::clear_owned_directory(data, &records[0]).unwrap();
        assert!(update(data, single, None, "acp").is_err());
        assert!(update(data, group, None, "acp").is_err());
        assert!(update(data, owner("D:/other", "session"), None, "acp").is_ok());
    }

    #[test]
    fn migration_registers_metadata_only_sessions_and_preserves_conflicting_titles() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let archived = owner("D:/AAW", "archived");
        let group = owner(
            "//aaw-project/11111111-2222-3333-4444-555555555555/D%3A%2FAAW",
            "draft",
        );
        let second = owner("D:/other", "archived");
        second.ensure(data).unwrap();
        let archive_key = "d:/aaw\0archived\0agent";
        let owner_key = serde_json::to_string(&source(&group)).unwrap();
        let cwd_key = serde_json::to_string(&("agent", &archived.project, "archived")).unwrap();
        let prefs = Titles::from([
            (
                LEGACY_KEYS[0].into(),
                Some(json!({ (owner_key): group.project }).to_string()),
            ),
            (
                LEGACY_KEYS[1].into(),
                Some(json!({ (cwd_key): "D:/actual" }).to_string()),
            ),
            (LEGACY_KEYS[2].into(), Some(json!([archived]).to_string())),
            (
                LEGACY_KEYS[3].into(),
                Some(json!([archive_key]).to_string()),
            ),
            (
                LEGACY_KEYS[4].into(),
                Some(json!({ (archive_key): { "title":"手动标题快照" } }).to_string()),
            ),
            ("other".into(), Some("keep".into())),
        ]);
        let prefs_path = data.join("configuration/preferences.json");
        write_record(&prefs_path, &prefs).unwrap();
        let old_title = Titles::from([(
            "aaw-desktop/session-title/archived".into(),
            Some("冲突标题".into()),
        )]);
        write_record(&data.join("configuration/session-titles.json"), &old_title).unwrap();
        assert_eq!(migrate_legacy(data, None).unwrap(), 1);
        let saved = record(data, archived).unwrap();
        assert!(saved.metadata.unread);
        assert_eq!(saved.metadata.cwd.as_deref(), Some("D:/actual"));
        assert_eq!(saved.metadata.archive.unwrap().title, "手动标题快照");
        assert!(saved.title.is_none());
        assert!(group.directory(data).join("identity.json").is_file());
        assert_eq!(
            read_record::<Titles>(&prefs_path).unwrap(),
            Titles::from([("other".into(), Some("keep".into()))])
        );
        assert_eq!(migrate_legacy(data, None).unwrap(), 0);
    }

    #[test]
    fn codeagent_open_and_background_listing_cannot_both_register_the_same_session() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let opened = SessionIdentity::new("codeagent", "D:/opened", Some("session")).unwrap();
        let listed = SessionIdentity::new("codeagent", "D:/listed", None).unwrap();
        let (opened, listed) = std::thread::scope(|scope| {
            let claim = scope.spawn(|| update(data, opened, None, "acp").is_ok());
            let save = scope.spawn(|| {
                let row = ListedSession {
                    session_id: "session".into(),
                    listing: Listing::default(),
                };
                !save_listings(data, listed, vec![row], "acp")
                    .unwrap()
                    .is_empty()
            });
            (claim.join().unwrap(), save.join().unwrap())
        });
        assert_ne!(opened, listed);
        assert_eq!(memberships(data, Some("codeagent")).unwrap().len(), 1);
        for root in ["D:/opened", "D:/listed"] {
            update(data, owner(root, "session"), None, "acp").unwrap();
        }
    }

    #[test]
    fn codeagent_only_projects_verified_existing_history_and_preserves_titles_on_disk() {
        let storage = tempfile::tempdir().unwrap();
        let history = tempfile::tempdir().unwrap();
        let data = storage.path();
        let id = "session-id";
        let correct = SessionIdentity::new("codeagent", "D:/correct", Some(id)).unwrap();
        let wrong = SessionIdentity::new("codeagent", "D:/wrong", Some(id)).unwrap();
        for owner in [&correct, &wrong] {
            owner.ensure(data).unwrap();
        }
        write_record(
            &unassigned_path(data),
            &Unassigned {
                records: BTreeMap::from([(
                    format!("标题 aaw-desktop/session-title/{id}"),
                    json!("旧标题"),
                )]),
                ..Unassigned::default()
            },
        )
        .unwrap();
        let view = || {
            read_session_records(data, Some(history.path()))
                .unwrap()
                .records
        };
        assert_eq!(view().len(), 2);
        let transcript = |cwd: &str| {
            let project = history
                .path()
                .join(crate::codeagent_history::project_slug(cwd));
            fs::create_dir_all(&project).unwrap();
            fs::write(
                project.join(format!("{id}.jsonl")),
                format!(
                    "{}\n",
                    json!({"type":"system", "subtype":"init", "sessionId": id, "cwd": cwd})
                ),
            )
            .unwrap();
        };
        transcript("D:/correct");
        let rows = view();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].owner, correct);
        assert_eq!(rows[0].title.as_deref(), Some("旧标题"));
        assert_eq!(record(data, correct.clone()).unwrap().title, None);
        assert!(wrong.directory(data).join("identity.json").is_file());
        assert_eq!(memberships(data, Some("codeagent")).unwrap().len(), 2);
        update(
            data,
            correct.clone(),
            Some(SessionChange::Title(Some("手动标题".into()))),
            "acp",
        )
        .unwrap();
        assert_eq!(view()[0].title.as_deref(), Some("手动标题"));
        update(
            data,
            correct.clone(),
            Some(SessionChange::Title(None)),
            "acp",
        )
        .unwrap();
        assert_eq!(view()[0].title, None);
        let preferences = Titles::from([(
            "aaw-desktop/scheduled-tasks.v1".into(),
            Some(
                json!({
                    "runs": [{ "session": {
                        "agentKey": "codeagent",
                        "workspacePath": "D:/wrong",
                        "sessionId": id
                    }}]
                })
                .to_string(),
            ),
        )]);
        let preferences_path = data.join("configuration/preferences.json");
        write_record(&preferences_path, &preferences).unwrap();
        assert_eq!(view().len(), 2);
        write_record(&preferences_path, &Titles::new()).unwrap();
        transcript("D:/wrong");
        assert_eq!(view().len(), 2);
    }
}
