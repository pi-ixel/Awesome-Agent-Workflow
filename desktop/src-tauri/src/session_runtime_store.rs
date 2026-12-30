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
    // Windows 的临时文件和替换目标都要使用带长路径前缀的物理目录。
    let physical = parent.canonicalize().map_err(|e| e.to_string())?;
    let dest = physical.join(dest.file_name().ok_or("缺少会话文件名")?);
    let mut staged = tempfile::NamedTempFile::new_in(&physical).map_err(|e| e.to_string())?;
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Decision {
    token: String,
    use_target: bool,
}

#[derive(Serialize)]
pub(crate) struct Draft {
    text: BTreeMap<String, Option<String>>,
    images: BTreeMap<String, Vec<serde_json::Value>>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Activation {
    Conflict {
        token: String,
        current: Draft,
        target: Draft,
    },
    Selected {
        draft: Draft,
        undo: String,
    },
    Ready,
}

const TEXT: &str = "composer.json";
const IMAGES: &str = "attachments/draft-images.json";

fn drafts(dir: &Path, owner: &SessionIdentity) -> Result<Draft> {
    let text: BTreeMap<String, Option<String>> = read_record(&dir.join(TEXT))?;
    let images: BTreeMap<String, Vec<serde_json::Value>> = read_record(&dir.join(IMAGES))?;
    if text
        .keys()
        .chain(images.keys())
        .any(|k| SessionIdentity::from_composer_key(k).as_ref() != Some(owner))
    {
        return Err("草稿归属无法核实，请先检查会话数据".into());
    }
    Ok(Draft { text, images })
}

type Hashes = BTreeMap<String, String>;

fn draft_token(
    owner: &SessionIdentity,
    revision: u64,
    mode: Mode,
    a: &Hashes,
    b: &Hashes,
) -> String {
    let identity = serde_json::to_vec(&(owner, revision, mode, a, b)).expect("可序列化的交接信息");
    format!("{:x}", Sha256::digest(identity))
}

#[cfg(test)]
pub(crate) fn activate(data: &Path, owner: &SessionIdentity, mode: Mode) -> Result<()> {
    match transfer(data, owner, mode, None)? {
        Activation::Conflict { .. } => Err("两侧均有草稿".into()),
        _ => Ok(()),
    }
}

// 同一把写锁只覆盖快照核验和提交。等待用户选择期间不持锁。
fn transfer(
    data: &Path,
    owner: &SessionIdentity,
    mode: Mode,
    decision: Option<Decision>,
) -> Result<Activation> {
    if owner.agent_id != "codeagent" {
        return Ok(Activation::Ready);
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
        if decision.is_some() {
            return Err("会话归属已变化，请重新切换".into());
        }
        return Ok(Activation::Ready);
    }
    let source = owner.directory(data);
    let old_mode = previous.as_ref().map(|p| p.mode).unwrap_or(mode);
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
    let hashes = |dir: &Path| -> Result<Hashes> {
        TRANSFER
            .iter()
            .map(|&f| Ok((f.to_string(), digest(&dir.join(f))?)))
            .collect()
    };
    let current = hashes(&source)?;
    let target = hashes(&dest)?;
    let token = draft_token(owner, next.revision, mode, &current, &target);
    if decision.as_ref().is_some_and(|d| d.token != token) {
        return Err("选择期间草稿或会话已变化，请重新核对".into());
    }
    let mut copies = Vec::new();
    let mut divergent = false;
    let is_draft = |f: &str| matches!(f, TEXT | IMAGES);
    for &file in TRANSFER {
        let a = &current[file];
        let b = &target[file];
        let last = next.baseline.get(file).map(String::as_str).unwrap_or("");
        if a != b && b != last && (!b.is_empty() || dest.join("identity.json").is_file()) {
            if !is_draft(file) {
                return Err(format!(
                    "两侧的 {file} 均有独立修改，已保留两份，请先核对再切换"
                ));
            }
            divergent = true;
        }
    }
    // 文字、引用与图片一同选择，禁止将两份草稿的附件拼在一起。
    let mut result = Activation::Ready;
    let keep_target = decision.as_ref().is_some_and(|d| d.use_target);
    if divergent || keep_target {
        let mut a = drafts(&source, owner)?;
        let mut b = drafts(&dest, owner)?;
        // 同文件可能还含输入历史和目录关系。选择草稿不能覆盖这些独立变化。
        let extra = |d: &Draft| {
            d.text
                .iter()
                .filter(|(k, _)| !k.starts_with("aaw-desktop/draft/"))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect::<BTreeMap<_, _>>()
        };
        if extra(&a) != extra(&b) {
            return Err("两侧的输入历史或目录关系不一致，已保留两份，请先核对".into());
        }
        a.text.retain(|k, _| k.starts_with("aaw-desktop/draft/"));
        b.text.retain(|k, _| k.starts_with("aaw-desktop/draft/"));
        if decision.is_none() {
            return Ok(Activation::Conflict {
                token,
                current: a,
                target: b,
            });
        }
        if divergent {
            let other = if keep_target { &a } else { &b };
            write_record(
                &dest.join("draft-conflicts").join(format!("{token}.json")),
                other,
            )?;
        }
        if keep_target {
            for key in a.text.into_keys() {
                b.text.entry(key).or_default();
            }
            for key in a.images.into_keys() {
                b.images.entry(key).or_default();
            }
            let mut after = target.clone();
            for &f in TRANSFER {
                if !is_draft(f) {
                    after.insert(f.into(), current[f].clone());
                }
            }
            let undo = draft_token(owner, next.revision + 1, old_mode, &after, &current);
            result = Activation::Selected { draft: b, undo };
        }
    }
    for &file in TRANSFER {
        if current[file] != target[file] && !(is_draft(file) && keep_target) {
            copies.push((file, current[file].clone()));
        }
    }
    next.baseline = current;
    owner
        .ensure_at(data, Some(&next))
        .map_err(|e| e.to_string())?;
    for (file, hash) in copies {
        publish_file(&source.join(file), &dest.join(file), &hash)?
    }
    for (file, hash) in &next.baseline {
        let expected = if keep_target && is_draft(file) {
            &target[file]
        } else {
            hash
        };
        if digest(&source.join(file))? != *hash || digest(&dest.join(file))? != *expected {
            return Err("交接时会话发生变化，请重试".into());
        }
    }
    write_record(&marker(data, owner), &next)?;
    Ok(result)
}

#[tauri::command]
pub(crate) async fn session_runtime_activate(
    app: tauri::AppHandle,
    agent_id: String,
    project: String,
    session_id: Option<String>,
    mode: Mode,
    created: Option<bool>,
    decision: Option<Decision>,
) -> Result<Activation> {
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
        transfer(&data, &owner, mode, decision)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_app_data_path_preserves_the_draft_across_runtime_handoffs() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("profile".repeat(18)).join("aaw-desktop");
        let owner = SessionIdentity::new("codeagent", "D:/A", None).unwrap();
        let original = owner.ensure(&data).unwrap();
        fs::write(original.join("composer.json"), "draft").unwrap();
        for mode in [Mode::Sdk, Mode::Acp] {
            activate(&data, &owner, mode).unwrap();
            let path = owner.directory(&data).join("composer.json");
            assert!(path.as_os_str().len() > 260);
            assert_eq!(fs::read(path).unwrap(), b"draft");
        }
    }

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
    fn choosing_a_draft_rechecks_both_versions_and_preserves_attachment_ownership() {
        let key = "aaw-desktop/draft/v3/codeagent/d%3A%2Fa/__new__";
        for use_target in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let data = tmp.path();
            let owner = SessionIdentity::new("codeagent", "D:/A", None).unwrap();
            activate(data, &owner, Mode::Acp).unwrap();
            let a = owner.directory(data);
            let save = |dir: &Path, text: &str| {
                write_record(&dir.join(TEXT), &serde_json::json!({(key):text})).unwrap()
            };
            save(&a, "shared");
            activate(data, &owner, Mode::Sdk).unwrap();
            let b = owner.directory(data);
            save(&a, "acp");
            write_record(
                &a.join(IMAGES),
                &serde_json::json!({(key):[{"name":"a.png"}]}),
            )
            .unwrap();
            save(&b, "sdk");
            let ask = || {
                let Activation::Conflict {
                    token,
                    current,
                    target,
                } = transfer(data, &owner, Mode::Acp, None).unwrap()
                else {
                    panic!("没有保留选择")
                };
                assert!(current.images.is_empty());
                assert_eq!(target.images[key][0]["name"], "a.png");
                token
            };
            let stale = ask();
            assert_eq!(owner.directory(data), b);
            save(&b, "sdk new");
            assert!(
                transfer(
                    data,
                    &owner,
                    Mode::Acp,
                    Some(Decision {
                        token: stale,
                        use_target
                    })
                )
                .is_err()
            );
            let token = ask();
            let chosen = transfer(
                data,
                &owner,
                Mode::Acp,
                Some(Decision {
                    token: token.clone(),
                    use_target,
                }),
            )
            .unwrap();
            assert_eq!(owner.directory(data), a);
            assert!(
                a.join("draft-conflicts")
                    .join(format!("{token}.json"))
                    .exists()
            );
            let draft = drafts(&a, &owner).unwrap();
            if use_target {
                assert_eq!(draft.text[key].as_deref(), Some("acp"));
                let Activation::Selected { undo, draft } = chosen else {
                    panic!("未返回缓存更新")
                };
                assert_eq!(draft.images[key][0]["name"], "a.png");
                transfer(
                    data,
                    &owner,
                    Mode::Sdk,
                    Some(Decision {
                        token: undo,
                        use_target: true,
                    }),
                )
                .unwrap();
                assert_eq!(
                    drafts(&b, &owner).unwrap().text[key].as_deref(),
                    Some("sdk new")
                );
            } else {
                assert_eq!(draft.text[key].as_deref(), Some("sdk new"));
                assert!(draft.images.is_empty());
            }
        }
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
