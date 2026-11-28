//! 能力优化的整树快照与可恢复替换；不使用技能清单的单文件 revision 代替整树版本。
mod icode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tauri::AppHandle;

type Result<T> = std::result::Result<T, String>;
const MAX_BYTES: u64 = 256 * 1024 * 1024;
const MAX_FILES: usize = 20000;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn segment(value: &str) -> Result<&str> {
    if value.is_empty()
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("无效的优化记录标识".into());
    }
    Ok(value)
}
fn plain(path: &Path) -> Result<()> {
    if !path.is_absolute() {
        return Err("需要绝对路径".into());
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        if matches!(component, Component::ParentDir | Component::CurDir) {
            return Err("路径不能包含相对跳转".into());
        }
        current.push(component);
        let meta = fs::symlink_metadata(&current).map_err(err)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("优化暂不支持链接或重解析目录".into());
            }
        }
        if meta.file_type().is_symlink() {
            return Err("优化暂不支持链接".into());
        }
    }
    Ok(())
}
type Tree = BTreeMap<PathBuf, Option<Vec<u8>>>;
fn tree(path: &Path) -> Result<Tree> {
    plain(path)?;
    fn visit(root: &Path, dir: &Path, files: &mut Tree, total: &mut u64) -> Result<()> {
        for entry in fs::read_dir(dir).map_err(err)? {
            let path = entry.map_err(err)?.path();
            plain(&path)?;
            let meta = fs::symlink_metadata(&path).map_err(err)?;
            if files.len() >= MAX_FILES {
                return Err("目录项超过 20000 个，请缩小材料目录".into());
            }
            if meta.is_dir() {
                files.insert(path.strip_prefix(root).map_err(err)?.to_owned(), None);
                visit(root, &path, files, total)?;
            } else if meta.is_file() {
                *total += meta.len();
                if *total > MAX_BYTES || files.len() >= MAX_FILES {
                    return Err("快照超过 256 MiB 或 20000 个文件，请选择更小的材料目录".into());
                }
                let mut data = Vec::new();
                fs::File::open(&path)
                    .map_err(err)?
                    .take(MAX_BYTES + 1)
                    .read_to_end(&mut data)
                    .map_err(err)?;
                if data.len() as u64 != meta.len() {
                    return Err("文件正在修改，请重试".into());
                }
                files.insert(path.strip_prefix(root).map_err(err)?.to_owned(), Some(data));
            } else {
                return Err("快照包含不支持的文件类型".into());
            }
        }
        Ok(())
    }
    let mut files = BTreeMap::new();
    visit(path, path, &mut files, &mut 0)?;
    Ok(files)
}
fn hash(files: &Tree) -> String {
    let mut digest = Sha256::new();
    for (name, data) in files {
        let name = name.to_string_lossy().replace('\\', "/");
        digest.update((name.len() as u64).to_le_bytes());
        digest.update(name.as_bytes());
        digest.update([u8::from(data.is_some())]);
        if let Some(data) = data {
            digest.update((data.len() as u64).to_le_bytes());
            digest.update(data);
        }
    }
    format!("{:x}", digest.finalize())
}
fn copy(from: &Path, to: &Path) -> Result<String> {
    let files = tree(from)?;
    let digest = hash(&files);
    if to.exists() {
        return Err("快照目标已存在".into());
    }
    fs::create_dir_all(to).map_err(err)?;
    for (path, data) in files {
        let dest = to.join(path);
        if let Some(data) = data {
            fs::create_dir_all(dest.parent().unwrap()).map_err(err)?;
            fs::write(dest, data).map_err(err)?;
        } else {
            fs::create_dir_all(dest).map_err(err)?;
        }
    }
    if hash(&tree(from)?) != digest || hash(&tree(to)?) != digest {
        return Err("快照采集期间目录发生变化，请重试".into());
    }
    Ok(digest)
}
fn atomic(path: &Path, value: &Value) -> Result<()> {
    fs::create_dir_all(path.parent().unwrap()).map_err(err)?;
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(err)?;
    temp.write_all(&serde_json::to_vec(value).map_err(err)?)
        .map_err(err)?;
    temp.as_file().sync_all().map_err(err)?;
    temp.persist(path).map_err(err)?;
    Ok(())
}
fn read(path: &Path) -> Result<Value> {
    serde_json::from_slice(&fs::read(path).map_err(err)?).map_err(err)
}
fn owned(root: &Path, path: &Path) -> Result<()> {
    plain(path)?;
    if !path.starts_with(root) || path == root {
        return Err("路径不属于当前优化任务".into());
    }
    Ok(())
}
fn version(path: &Path, digest: String) -> Value {
    json!({"path":path,"digest":digest})
}
fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key].as_str().ok_or_else(|| format!("缺少 {key}"))
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Action {
    Models {
        provider: String,
    },
    Create {
        query: crate::skill_library::Query,
        skill: Selection,
        material: Option<PathBuf>,
        #[serde(rename = "modelIds")]
        model_ids: Vec<String>,
    },
    Fork {
        id: String,
        from: PathBuf,
        purpose: String,
    },
    Inspect {
        id: String,
        path: PathBuf,
    },
    Artifacts {
        id: String,
        path: PathBuf,
    },
    Diff {
        id: String,
        path: PathBuf,
    },
    Configure {
        id: String,
        role: String,
        #[serde(rename = "modelId")]
        model_id: String,
        skill: Option<PathBuf>,
    },
    Release {
        id: String,
        #[serde(rename = "configurationId")]
        configuration_id: String,
    },
    Apply {
        id: String,
        candidate: Version,
    },
    Restore {
        id: String,
    },
    Load,
    Save {
        id: String,
        value: Value,
    },
}
#[derive(Deserialize)]
pub struct Selection {
    path: PathBuf,
    revision: String,
}
#[derive(Deserialize, Serialize)]
pub struct Version {
    path: PathBuf,
    digest: String,
}

fn recover(root: &Path) -> Result<Value> {
    let path = root.join("snapshot.json");
    let mut record = read(&path)?;
    if let Some(pending) = record.get("pending").cloned() {
        let source = PathBuf::from(field(&record, "original")?);
        let backup = PathBuf::from(field(&pending, "backup")?);
        let stage = PathBuf::from(field(&pending, "stage")?);
        for (path, prefix) in [(&backup, ".aaw-rsi-backup-"), (&stage, ".aaw-rsi-stage-")] {
            if path.parent() != source.parent()
                || !path
                    .file_name()
                    .and_then(|v| v.to_str())
                    .is_some_and(|v| v.starts_with(prefix))
            {
                return Err("替换恢复记录路径无效".into());
            }
        }
        if !source.exists() && backup.exists() {
            fs::rename(&backup, &source).map_err(err)?;
        } else if source.exists() && backup.exists() && !stage.exists() {
            if pending["restore"] == true {
                record.as_object_mut().unwrap().remove("backup");
                record.as_object_mut().unwrap().remove("appliedDigest");
            } else {
                record["backup"] = record["baseline"]["path"].clone();
                record["appliedDigest"] = pending["digest"].clone();
            }
        } else if source.exists() && backup.exists() {
            return Err("替换恢复出现冲突，原目录、备份和候选均已保留".into());
        }
        if stage.exists() {
            plain(&stage)?;
            fs::remove_dir_all(stage).map_err(err)?;
        }
        record.as_object_mut().unwrap().remove("pending");
        atomic(&path, &record)?;
        if let Some(expected) = pending["expected"].as_str() {
            if backup.exists() && tree(&backup).map(|files| hash(&files)).as_deref() == Ok(expected)
            {
                let _ = fs::remove_dir_all(&backup);
            }
        }
    }
    Ok(record)
}
fn replace(root: &Path, candidate: Option<Version>) -> Result<Value> {
    let mut record = recover(root)?;
    let source = PathBuf::from(field(&record, "original")?);
    plain(&source)?;
    let is_apply = candidate.is_some();
    let (from, expected, desired) = if let Some(candidate) = candidate {
        owned(root, &candidate.path)?;
        if record.get("appliedDigest").is_some() {
            return Err("此任务已经应用，请先恢复".into());
        }
        (
            candidate.path,
            field(&record["baseline"], "digest")?.to_owned(),
            candidate.digest,
        )
    } else {
        (
            PathBuf::from(field(&record, "backup")?),
            field(&record, "appliedDigest")?.to_owned(),
            field(&record["baseline"], "digest")?.to_owned(),
        )
    };
    if hash(&tree(&source)?) != expected {
        return Err("原技能目录已在外部修改；已保留候选和报告，请重新对比，不能覆盖".into());
    }
    if hash(&tree(&from)?) != desired {
        return Err("候选或备份已修改，不能应用".into());
    }
    if hash(&tree(Path::new(field(&record["baseline"], "path")?))?)
        != field(&record["baseline"], "digest")?
    {
        return Err("原技能备份已变化，不能应用或恢复".into());
    }
    let parent = source.parent().ok_or("技能目录无父目录")?;
    let stage = parent.join(format!(".aaw-rsi-stage-{}", uuid::Uuid::new_v4()));
    let backup = parent.join(format!(".aaw-rsi-backup-{}", uuid::Uuid::new_v4()));
    copy(&from, &stage)?;
    record["pending"] = json!({"stage":stage,"backup":backup,"digest":desired,"expected":expected,"restore":!is_apply});
    atomic(&root.join("snapshot.json"), &record)?;
    fs::rename(&source, &backup).map_err(err)?;
    if tree(&backup).map(|files| hash(&files)).as_deref() != Ok(expected.as_str()) {
        fs::rename(&backup, &source).map_err(err)?;
        return Err("替换前目录发生变化，已取消".into());
    }
    if let Err(e) = fs::rename(&stage, &source) {
        fs::rename(&backup, &source).map_err(err)?;
        return Err(err(e));
    }
    if is_apply {
        record["backup"] = record["baseline"]["path"].clone();
        record["appliedDigest"] = json!(desired);
    } else {
        record.as_object_mut().unwrap().remove("appliedDigest");
        record.as_object_mut().unwrap().remove("backup");
    }
    record.as_object_mut().unwrap().remove("pending");
    atomic(&root.join("snapshot.json"), &record)?;
    // 完整原版保存在任务快照中；移走短暂的同盘备份，避免技能目录重复扫描到它。
    if tree(&backup).map(|files| hash(&files)).as_deref() == Ok(expected.as_str()) {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(Value::Null)
}

fn execute(base: &Path, action: Action, app: Option<&AppHandle>) -> Result<Value> {
    fs::create_dir_all(base).map_err(err)?;
    plain(base)?;
    let job = |id: &str| -> Result<PathBuf> {
        let root = base.join(segment(id)?);
        owned(base, &root)?;
        Ok(root)
    };
    match action {
        Action::Models { provider } => icode::models(&provider),
        Action::Create {
            query,
            skill,
            material,
            model_ids,
        } => {
            let app = app.ok_or("缺少桌面宿主")?;
            let name = crate::skill_library::optimization_target(
                app,
                &query,
                &skill.path,
                &skill.revision,
            )?;
            let id = uuid::Uuid::new_v4().to_string();
            let root = base.join(&id);
            fs::create_dir(&root).map_err(err)?;
            let baseline = root.join("baseline").join(&name);
            let digest = copy(&skill.path, &baseline)?;
            let input = root.join("material");
            let material_digest = if let Some(material) = material {
                if base.starts_with(&material) {
                    return Err("材料目录不能包含优化数据目录".into());
                }
                copy(&material, &input)?
            } else {
                fs::create_dir(&input).map_err(err)?;
                hash(&tree(&input)?)
            };
            icode::freeze_models(&root, &model_ids)?;
            let snapshot = json!({"id":id,"name":name,"original":skill.path,"baseline":version(&baseline,digest),"material":version(&input,material_digest)});
            atomic(&root.join("snapshot.json"), &snapshot)?;
            Ok(snapshot)
        }
        Action::Fork { id, from, purpose } => {
            if purpose != "candidate" && purpose != "workspace" {
                return Err("未知快照用途".into());
            }
            let root = job(&id)?;
            owned(&root, &from)?;
            let record = recover(&root)?;
            let path = root
                .join(purpose)
                .join(uuid::Uuid::new_v4().to_string())
                .join(if from.join("SKILL.md").exists() {
                    field(&record, "name")?
                } else {
                    "material"
                });
            let digest = copy(&from, &path)?;
            Ok(version(&path, digest))
        }
        Action::Inspect { id, path } => {
            let root = job(&id)?;
            owned(&root, &path)?;
            Ok(version(&path, hash(&tree(&path)?)))
        }
        Action::Artifacts { id, path } => {
            let root = job(&id)?;
            owned(&root, &path)?;
            let files = tree(&path)?;
            let record = recover(&root)?;
            let material = tree(Path::new(field(&record["material"], "path")?))?;
            let deleted: Vec<_> = material
                .iter()
                .filter(|(name, bytes)| {
                    bytes.is_some() && files.get(*name).and_then(Option::as_ref).is_none()
                })
                .map(|(name, _)| name.clone())
                .collect();
            let files: Vec<_> = files
                .into_iter()
                .filter_map(|(path, bytes)| bytes.map(|bytes| (path, bytes)))
                .filter(|(path, bytes)| material.get(path).and_then(Option::as_ref) != Some(bytes))
                .collect();
            let mut total = 0;
            let mut result = vec![];
            let count = files.len() + deleted.len();
            for (path, bytes) in files.into_iter().take(200) {
                let text = if bytes.len() <= 1024 * 1024 && total + bytes.len() <= 2 * 1024 * 1024 {
                    String::from_utf8(bytes)
                        .ok()
                        .filter(|text| !text.contains('\0'))
                } else {
                    None
                };
                if let Some(ref text) = text {
                    total += text.len();
                }
                let notice = if text.is_none() {
                    Some("内容未内联，请在只读工作区查验；图片可使用查看图片工具")
                } else {
                    None
                };
                result.push(json!({"path":path,"text":text,"notice":notice}));
            }
            for path in deleted.into_iter().take(200 - result.len()) {
                result.push(json!({"path":path,"text":null,"notice":"原文件已删除或替换为目录"}));
            }
            if count > 200 {
                result.push(json!({"path":".","text":null,"notice":format!("共 {count} 个变更文件，此处列出前 200 项，其余需在只读工作区按任务需要查验；不能将未核对内容视为通过")}));
            }
            Ok(json!(result))
        }
        Action::Diff { id, path } => {
            let root = job(&id)?;
            owned(&root, &path)?;
            let record = recover(&root)?;
            let before = tree(Path::new(field(&record["baseline"], "path")?))?;
            let after = tree(&path)?;
            let names: std::collections::BTreeSet<_> = before.keys().chain(after.keys()).collect();
            let mut files = vec![];
            for name in names {
                let a = before.get(name).and_then(Option::as_ref);
                let b = after.get(name).and_then(Option::as_ref);
                if a == b {
                    continue;
                }
                let text = |v: Option<&Vec<u8>>| {
                    v.and_then(|v| {
                        if v.len() > 1024 * 1024 || v.contains(&0) {
                            None
                        } else {
                            String::from_utf8(v.clone()).ok()
                        }
                    })
                };
                files.push(json!({"path":name.to_string_lossy().replace('\\',"/"),"before":text(a),"after":text(b),"isBinary":a.is_some_and(|v|text(Some(v)).is_none())||b.is_some_and(|v|text(Some(v)).is_none())}));
            }
            Ok(json!(files))
        }
        Action::Configure {
            id,
            role,
            model_id,
            skill,
        } => {
            let root = job(&id)?;
            if let Some(ref path) = skill {
                owned(&root, path)?;
            }
            icode::configure(&root, &role, &model_id, skill.as_deref())
        }
        Action::Release {
            id,
            configuration_id,
        } => {
            let root = job(&id)?
                .join("processes")
                .join(segment(&configuration_id)?);
            if root.exists() {
                plain(&root)?;
                fs::remove_dir_all(root).map_err(err)?;
            }
            Ok(Value::Null)
        }
        Action::Apply { id, candidate } => replace(&job(&id)?, Some(candidate)),
        Action::Restore { id } => replace(&job(&id)?, None),
        Action::Load => {
            let mut records = vec![];
            for entry in fs::read_dir(base).map_err(err)? {
                let path = entry.map_err(err)?.path();
                if path.is_dir() && path.join("state.json").exists() {
                    let snapshot = recover(&path)?;
                    let mut state = read(&path.join("state.json"))?;
                    state["isApplied"] = json!(snapshot.get("appliedDigest").is_some());
                    records.push(state);
                }
            }
            Ok(json!(records))
        }
        Action::Save { id, value } => {
            let root = job(&id)?;
            atomic(&root.join("state.json"), &value)?;
            Ok(Value::Null)
        }
    }
}

#[tauri::command]
pub async fn optimization_act(
    app: AppHandle,
    webview: tauri::Webview,
    action: Action,
) -> Result<Value> {
    if webview.label() != "main" {
        return Err("只有主窗口可以管理能力优化".into());
    }
    let base = crate::storage_location::data_dir(&app)?.join("optimization");
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(err)?;
        execute(&base, action, Some(&app))
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn artifacts_only_inline_changed_text_and_mark_omissions() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("job");
        let material = root.join("material");
        fs::create_dir_all(&material).unwrap();
        fs::write(material.join(".env"), "UNCHANGED_SECRET").unwrap();
        fs::write(material.join("deleted.txt"), "old").unwrap();
        let workspace = root.join("workspace");
        copy(&material, &workspace).unwrap();
        fs::remove_file(workspace.join("deleted.txt")).unwrap();
        fs::write(workspace.join("output.txt"), "evidence").unwrap();
        fs::write(workspace.join("large.txt"), vec![b'x'; 2 * 1024 * 1024]).unwrap();
        fs::write(workspace.join("binary.bin"), [0, 1]).unwrap();
        atomic(
            &root.join("snapshot.json"),
            &json!({"material":version(&material,hash(&tree(&material).unwrap()))}),
        )
        .unwrap();
        let result = execute(
            temp.path(),
            Action::Artifacts {
                id: "job".into(),
                path: workspace,
            },
            None,
        )
        .unwrap();
        let result = result.as_array().unwrap();
        assert_eq!(result.len(), 4);
        assert!(!result.iter().any(|item| item["path"] == ".env"));
        assert!(result
            .iter()
            .any(|item| item["path"] == "output.txt" && item["text"] == "evidence"));
        for name in ["large.txt", "binary.bin", "deleted.txt"] {
            let item = result.iter().find(|item| item["path"] == name).unwrap();
            assert!(item["text"].is_null());
            assert!(item["notice"].is_string());
        }
    }
    #[test]
    fn whole_tree_and_conflict() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("run");
        fs::create_dir(&root).unwrap();
        let source = temp.path().join("skill");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("SKILL.md"), "old").unwrap();
        fs::write(source.join("script.py"), "v1").unwrap();
        let baseline = root.join("baseline");
        let old = copy(&source, &baseline).unwrap();
        let candidate = root.join("candidate");
        copy(&source, &candidate).unwrap();
        fs::write(candidate.join("script.py"), "v2").unwrap();
        let new = hash(&tree(&candidate).unwrap());
        assert_ne!(old, new);
        atomic(
            &root.join("snapshot.json"),
            &json!({"original":source,"baseline":version(&baseline,old)}),
        )
        .unwrap();
        replace(
            &root,
            Some(Version {
                path: candidate.clone(),
                digest: new.clone(),
            }),
        )
        .unwrap();
        assert_eq!(fs::read(source.join("script.py")).unwrap(), b"v2");
        fs::write(source.join("extra"), "external").unwrap();
        assert!(replace(&root, None).unwrap_err().contains("外部修改"));
        fs::remove_file(source.join("extra")).unwrap();
        replace(&root, None).unwrap();
        assert_eq!(fs::read(source.join("script.py")).unwrap(), b"v1");
        fs::write(source.join("script.py"), "external").unwrap();
        assert!(replace(
            &root,
            Some(Version {
                path: candidate,
                digest: new
            })
        )
        .is_err());
    }
    #[test]
    fn rejects_escapes_and_links() {
        assert!(segment("../other").is_err());
        let t = tempfile::tempdir().unwrap();
        assert!(owned(&t.path().join("one"), t.path()).is_err());
    }
    #[test]
    fn empty_directories_are_part_of_the_version() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        let before = hash(&tree(&source).unwrap());
        fs::create_dir(source.join("assets")).unwrap();
        let after = hash(&tree(&source).unwrap());
        assert_ne!(before, after);
        let copy_path = temp.path().join("copy");
        assert_eq!(copy(&source, &copy_path).unwrap(), after);
        assert!(copy_path.join("assets").is_dir());
    }
    #[test]
    fn recovers_a_crash_between_renames_without_losing_the_source() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("run");
        fs::create_dir(&root).unwrap();
        let source = temp.path().join("skill");
        let backup = temp.path().join(".aaw-rsi-backup-test");
        let stage = temp.path().join(".aaw-rsi-stage-test");
        fs::create_dir(&backup).unwrap();
        fs::write(backup.join("SKILL.md"), "old").unwrap();
        fs::create_dir(&stage).unwrap();
        fs::write(stage.join("SKILL.md"), "new").unwrap();
        atomic(
            &root.join("snapshot.json"),
            &json!({"original":source,"pending":{"backup":backup,"stage":stage,"digest":"new"}}),
        )
        .unwrap();
        recover(&root).unwrap();
        assert_eq!(fs::read(source.join("SKILL.md")).unwrap(), b"old");
        assert!(!stage.exists());
    }
    #[cfg(windows)]
    #[test]
    fn rejects_directory_junctions() {
        let temp = tempfile::tempdir().unwrap();
        let outside = temp.path().join("outside");
        let source = temp.path().join("source");
        fs::create_dir(&outside).unwrap();
        fs::create_dir(&source).unwrap();
        let link = source.join("link");
        let status = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
        assert!(tree(&source).unwrap_err().contains("重解析"));
        fs::remove_dir(link).unwrap();
    }
}
