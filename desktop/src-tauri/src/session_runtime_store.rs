//! 原生 ID 始终不变。交接记录只含落盘位置和校验信息，最后一次原子发布才改变读写归属。
use crate::{
    session_layout::SessionIdentity,
    storage_preferences::{read_record, write_record},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, String>;
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Acp,
    Sdk,
}
impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Self::Acp => "acp",
            Self::Sdk => "sdk",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Target {
    pub mode: Mode,
    pub draft_id: u128,
    revision: u64,
    baseline: BTreeMap<String, String>,
}
fn marker(data: &Path, owner: &SessionIdentity) -> PathBuf {
    let digest = Sha256::digest(serde_json::to_vec(owner).expect("字符串身份"));
    data.join("agents/codeagent/coordination")
        .join(format!("{digest:x}.json"))
}
pub(crate) fn checked(data: &Path, owner: &SessionIdentity) -> Result<Option<Target>> {
    if owner.agent_id != "codeagent" {
        return Ok(None);
    }
    read_record(&marker(data, owner))
}
pub(crate) fn current(data: &Path, owner: &SessionIdentity) -> Option<Target> {
    checked(data, owner).ok().flatten()
}
pub(crate) fn forget(data: &Path, owner: &SessionIdentity) -> io::Result<()> {
    if owner.agent_id != "codeagent" {
        return Ok(());
    }
    match fs::remove_file(marker(data, owner)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        r => r,
    }
}

const TRANSFER: &[&str] = &[
    "composer.json",
    "attachments/draft-images.json",
    "queue.json",
    "metadata.json",
    "titles.json",
];
fn digest(path: &Path) -> Result<String> {
    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(String::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash).map_err(|e| e.to_string())?;
    Ok(format!("{:x}", hash.finalize()))
}

fn publish_file(source: &Path, dest: &Path, expected: &str) -> Result<()> {
    if expected.is_empty() {
        if dest.try_exists().map_err(|e| e.to_string())? {
            fs::remove_file(dest).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let parent = dest.parent().ok_or("会话文件无父目录")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    let mut file = fs::File::open(source).map_err(|e| e.to_string())?;
    io::copy(&mut file, &mut staged).map_err(|e| e.to_string())?;
    staged.as_file().sync_all().map_err(|e| e.to_string())?;
    if digest(staged.path())? != expected {
        return Err("交接期间原记录已变化，请重试".into());
    }
    staged.persist(dest).map_err(|e| e.to_string())?;
    Ok(())
}

fn receipt_path(data: &Path, slot: &Target) -> PathBuf {
    data.join("agents/codeagent/coordination/created")
        .join(format!("{:032x}.json", slot.draft_id))
}

fn remember_created(data: &Path, slot: &Target, id: &str, mode: Mode) -> Result<()> {
    let receipt = receipt_path(data, slot);
    if let Some(existing) = read_record::<Option<serde_json::Value>>(&receipt)? {
        if existing["sessionId"] != id {
            return Err("草稿已关联另一条会话，请先核对原会话".into());
        }
        return Ok(());
    }
    write_record(&receipt, &serde_json::json!({"sessionId":id,"mode":mode}))
}

// 调用方持有项目写锁。崩溃后重试时，已复制且与源相同的文件直接跳过。
pub(crate) fn activate(data: &Path, owner: &SessionIdentity, mode: Mode) -> Result<()> {
    if owner.agent_id != "codeagent" {
        return Ok(());
    }
    let previous = checked(data, owner)?;
    if crate::session_metadata::deleted(data, owner)? {
        return Err("会话已彻底删除".into());
    }
    // 已取得原生 ID 的草稿保留原回执。再次打开空白会话时分配新槽，避免覆盖旧映射。
    let claimed = if let (None, Some(slot)) = (&owner.session_id, &previous) {
        receipt_path(data, slot)
            .try_exists()
            .map_err(|e| e.to_string())?
    } else {
        false
    };
    if !claimed && previous.as_ref().is_some_and(|p| p.mode == mode) {
        return Ok(());
    }
    let source = owner.directory(data);
    let mut next = previous.unwrap_or_else(|| Target {
        mode,
        draft_id: uuid::Uuid::new_v4().as_u128(),
        revision: 0,
        baseline: BTreeMap::new(),
    });
    if claimed {
        next.draft_id = uuid::Uuid::new_v4().as_u128();
        next.baseline.clear();
    }
    next.mode = mode;
    next.revision += 1;
    let dest = owner.in_runtime(data, &next);
    let mut copies = Vec::new();
    for &file in TRANSFER {
        let a = digest(&source.join(file))?;
        let b = digest(&dest.join(file))?;
        let last = next.baseline.get(file).map(String::as_str).unwrap_or("");
        if a != b && b != last && !b.is_empty() {
            return Err(format!(
                "两侧的 {file} 均有独立修改，已保留两份，请先核对再切换"
            ));
        }
        if a != b {
            copies.push((file, a.clone()));
        }
        next.baseline.insert(file.into(), a);
    }
    owner
        .ensure_at(data, Some(&next))
        .map_err(|e| e.to_string())?;
    for (file, hash) in copies {
        publish_file(&source.join(file), &dest.join(file), &hash)?
    }
    for (file, hash) in &next.baseline {
        if digest(&source.join(file))? != *hash || digest(&dest.join(file))? != *hash {
            return Err("交接时会话发生变化，请重试".into());
        }
    }
    write_record(&marker(data, owner), &next)
}

#[tauri::command]
pub(crate) async fn session_runtime_activate(
    app: tauri::AppHandle,
    agent_id: String,
    project: String,
    session_id: Option<String>,
    mode: Mode,
    created: Option<bool>,
) -> Result<()> {
    let data = crate::storage_location::data_dir(&app)?;
    if agent_id != "codeagent" {
        return Err("该 Agent 不支持跨运行方式存储".into());
    }
    let owner =
        SessionIdentity::new(&agent_id, &project, session_id.as_deref()).ok_or("会话身份无效")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = crate::session_metadata::source_lock(&data, &owner)?;
        let _text = crate::storage_preferences::WRITER
            .lock()
            .map_err(|e| e.to_string())?;
        let _snap = crate::session_snapshots::WRITER
            .lock()
            .map_err(|e| e.to_string())?;
        let _image = crate::session_snapshots::IMAGE_DRAFT_WRITER
            .lock()
            .map_err(|e| e.to_string())?;
        if created == Some(true)
            && let Some(id) = &owner.session_id
        {
            let draft =
                SessionIdentity::new("codeagent", &owner.project, None).ok_or("草稿身份无效")?;
            if let Some(slot) = checked(&data, &draft)? {
                remember_created(&data, &slot, id, mode)?;
            }
        }
        activate(&data, &owner, mode)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn switch_preserves_user_state_without_copying_transcript_and_cleans_both() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let owner = SessionIdentity::new("codeagent", "D:/A", Some("same")).unwrap();
        let legacy = owner.ensure(data).unwrap();
        fs::write(legacy.join("titles.json"), "{}").unwrap();
        activate(data, &owner, Mode::Acp).unwrap();
        let acp = owner.directory(data);
        fs::write(acp.join("messages.json"), "local history").unwrap();
        fs::write(acp.join("composer.json"), "first").unwrap();
        activate(data, &owner, Mode::Sdk).unwrap();
        let sdk = owner.directory(data);
        assert_ne!(sdk, acp);
        assert!(legacy.exists());
        assert!(!sdk.join("messages.json").exists());
        assert_eq!(fs::read(sdk.join("composer.json")).unwrap(), b"first");
        assert_eq!(
            crate::session_layout::indexed_sessions(data, Some("codeagent")).unwrap(),
            vec![owner.clone()]
        );
        assert_eq!(
            crate::session_layout::directories(data).unwrap(),
            vec![sdk.clone()]
        );
        fs::remove_file(sdk.join("composer.json")).unwrap();
        activate(data, &owner, Mode::Acp).unwrap();
        assert!(!acp.join("composer.json").exists());
        crate::session_layout::remove_indexed_directory(data, &owner).unwrap();
        assert!(!legacy.exists() && !acp.exists() && !sdk.exists());
    }
    #[test]
    fn completed_draft_receipt_cannot_be_overwritten_by_a_later_draft() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let owner = SessionIdentity::new("codeagent", "D:/A", None).unwrap();
        activate(data, &owner, Mode::Sdk).unwrap();
        let first = checked(data, &owner).unwrap().unwrap();
        remember_created(data, &first, "one", Mode::Sdk).unwrap();
        remember_created(data, &first, "one", Mode::Sdk).unwrap();
        assert!(remember_created(data, &first, "two", Mode::Sdk).is_err());
        activate(data, &owner, Mode::Sdk).unwrap();
        let second = checked(data, &owner).unwrap().unwrap();
        assert_ne!(first.draft_id, second.draft_id);
        remember_created(data, &second, "two", Mode::Sdk).unwrap();
        assert!(receipt_path(data, &first).is_file());
    }
    #[test]
    fn drafts_use_stable_identity_and_divergent_edits_do_not_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let owner = SessionIdentity::new("codeagent", "D:/A", None).unwrap();
        activate(data, &owner, Mode::Acp).unwrap();
        let a = owner.directory(data);
        fs::write(a.join("composer.json"), "a").unwrap();
        fs::create_dir_all(a.join("attachments")).unwrap();
        fs::write(a.join("attachments/draft-images.json"), "image").unwrap();
        activate(data, &owner, Mode::Sdk).unwrap();
        let b = owner.directory(data);
        assert_eq!(a.file_name(), b.file_name());
        assert_eq!(
            fs::read(b.join("attachments/draft-images.json")).unwrap(),
            b"image"
        );
        fs::write(a.join("composer.json"), "a2").unwrap();
        fs::write(b.join("composer.json"), "b2").unwrap();
        assert!(activate(data, &owner, Mode::Acp).is_err());
        assert_eq!(owner.directory(data), b);
        assert_eq!(fs::read(a.join("composer.json")).unwrap(), b"a2");
    }
}
