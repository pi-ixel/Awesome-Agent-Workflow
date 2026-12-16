//! 隔离目录内验证旧多目录补绑。没有通过 W02、W03 的版本不向正式 Desktop 编译此写入路径。
use super::*;
use std::{fs, path::Path};
use tempfile::TempDir;

// 模拟 CLI 接口落盘的独立样本，Desktop 不负责分配工作区 ID。
fn state_sample(root: &TempDir, project: &Path, roots: &Value, id: &str) -> PathBuf {
    let file = root.path().join(".cac/state/codeagent-server.jsonl");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(
        &file,
        format!(
            "{}\n",
            json!({"id":id,"cwd":project,"directory":project,"additional_roots":roots})
        ),
    )
    .unwrap();
    file
}

#[test]
fn isolated_header_is_the_only_change_until_verified() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().join("A");
    let b = root.path().join("B");
    for path in [&cwd, &b] {
        fs::create_dir(path).unwrap();
    }
    let dir = root
        .path()
        .join(".cac/projects")
        .join(crate::codeagent_history::project_slug(
            cwd.to_str().unwrap(),
        ));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("original.jsonl");
    let identity = root.path().join("identity.json");
    let bytes = format!(
        "\u{feff}{{\"type\":\"system\",\"subtype\":\"init\",\"sessionId\":\"original\",\"cwd\":{},\"workspaceID\" : \"default\",\"extra\":\"中文\"}}\r\n{{\"type\":\"user\",\"workspaceID\":\"default\"}}\r\n",
        json!(cwd)
    );
    fs::write(&path, &bytes).unwrap();
    fs::write(&identity, b"{\"workspace\":null}").unwrap();
    let before = fs::read(&identity).unwrap();
    let after = json!({"workspace":"ws_42","roots":[b],"parent":"parent"});
    let target = Target {
        root: &root,
        project: &cwd,
        sid: "original",
        identity: &identity,
    };
    for (id, roots) in [("ws_99", json!([b])), ("ws_42", json!([]))] {
        state_sample(&root, &cwd, &roots, id);
        assert!(
            target.stage("ws_42", Some(&before), &after).is_err(),
            "工作区 ID 或关联目录未落盘"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
    }
    let state = state_sample(&root, &cwd, &json!([b]), "ws_42");
    let original_state = fs::read(&state).unwrap();
    target.stage("ws_42", Some(&before), &after).unwrap();
    assert_eq!(fs::read(&state).unwrap(), original_state);
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        bytes.replacen("\"default\"", "\"ws_42\"", 1)
    );
    assert_eq!(fs::read(&identity).unwrap(), after.to_string().as_bytes());
    target.recover().unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
    assert_eq!(fs::read(&identity).unwrap(), before);
    target.stage("ws_42", Some(&before), &after).unwrap();
    target.commit().unwrap();
    target.recover().unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        bytes.replacen("\"default\"", "\"ws_42\"", 1)
    );
}

#[test]
fn occupied_corrupt_or_aliased_history_cannot_be_rebound() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().join("A");
    fs::create_dir(&cwd).unwrap();
    let identity = root.path().join("identity.json");
    let target = Target {
        root: &root,
        project: &cwd,
        sid: "original",
        identity: &identity,
    };
    let (path, dir) = target.files().unwrap();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let good = format!(
        "{}\n",
        json!({"type":"system","subtype":"init","sessionId":"original","cwd":cwd,"workspaceID":"default"})
    );
    let after = json!({"workspace":"ws_42","roots":[root.path().join("B")]});
    state_sample(&root, &cwd, &after["roots"], "ws_42");
    for bad in [
        good.replace("original", "other"),
        good.replace(&json!(cwd).to_string(), "\"other\""),
        good.replace("\"workspaceID\":", "\"workspaceID\":\"x\",\"workspaceID\":"),
        good.repeat(2),
        format!("{good}{{"),
    ] {
        fs::write(&path, &bad).unwrap();
        assert!(target.stage("ws_42", None, &after).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), bad);
    }
    fs::write(&path, &good).unwrap();
    let (guard, _) = held(&path).unwrap();
    assert!(target.stage("ws_42", None, &after).is_err());
    drop(guard);
    assert!(target.stage("ws_42", Some(b"changed"), &after).is_err());
    fs::hard_link(&path, root.path().join("alias")).unwrap();
    assert!(
        target.stage("ws_42", None, &after).is_err(),
        "多个路径指向同一会话"
    );
    assert!(!dir.exists());
    assert!(!identity.exists());
    assert_eq!(fs::read_to_string(&path).unwrap(), good);
}

#[test]
fn interruption_never_overwrites_an_external_append_or_new_identity() {
    for change in [
        "backup",
        "header",
        "record",
        "append",
        "identity",
        "committed",
        "corrupt",
    ] {
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().join("A");
        fs::create_dir(&cwd).unwrap();
        let identity = root.path().join("identity.json");
        let target = Target {
            root: &root,
            project: &cwd,
            sid: "original",
            identity: &identity,
        };
        let (path, dir) = target.files().unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let good = format!(
            "{}\n",
            json!({"type":"system","subtype":"init","sessionId":"original","cwd":cwd,"workspaceID":"default"})
        );
        fs::write(&path, &good).unwrap();
        let after = json!({"workspace":"ws_42","roots":[root.path().join("B")]});
        state_sample(&root, &cwd, &after["roots"], "ws_42");
        target.stage("ws_42", None, &after).unwrap();
        if change == "backup" {
            fs::write(&path, &good).unwrap();
        }
        if matches!(change, "backup" | "header") {
            fs::remove_file(&identity).unwrap();
        }
        if change == "append" {
            fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .unwrap()
                .write_all(b"{}\n")
                .unwrap();
        }
        if change == "identity" {
            fs::write(&identity, b"{\"new\":1}").unwrap();
        }
        if change == "committed" {
            fs::write(dir.join("committed"), b"ok").unwrap();
        }
        if change == "corrupt" {
            fs::write(dir.join("history"), b"bad").unwrap();
        }
        let snapshot = || (fs::read(&path).unwrap(), fs::read(&identity).ok());
        let before = snapshot();
        if matches!(change, "append" | "identity" | "corrupt") {
            assert!(target.recover().is_err());
            assert_eq!(snapshot(), before);
            assert!(dir.exists());
        } else {
            target.recover().unwrap();
            target.recover().unwrap();
            assert_eq!(
                snapshot(),
                if change == "committed" {
                    before
                } else {
                    (good.into_bytes(), None)
                }
            );
            assert!(!dir.exists());
        }
    }
}

use crate::codeagent_history::{MAX_FILE, project_slug};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};

pub(super) struct Target<'a> {
    pub root: &'a TempDir,
    pub project: &'a Path,
    pub sid: &'a str,
    pub identity: &'a Path,
}
fn check(ok: bool) -> io::Result<()> {
    ok.then_some(())
        .ok_or_else(|| io::Error::other("隔离样本、身份或文件版本不一致"))
}
fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

#[derive(Deserialize)]
struct Header<'a> {
    #[serde(rename = "type")]
    kind: String,
    subtype: String,
    #[serde(rename = "sessionId")]
    id: String,
    cwd: String,
    #[serde(rename = "workspaceID", borrow)]
    workspace: &'a str,
}
fn write(path: &Path, data: &[u8]) -> io::Result<()> {
    let parent = path.parent().unwrap();
    fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(data)?;
    temp.as_file().sync_all()?;
    // Windows 上 std::fs::rename 能在旧文件仍处于独占读写保护时完成替换。
    fs::rename(temp.into_temp_path(), path)?;
    Ok(())
}
fn held(path: &Path) -> io::Result<(fs::File, Vec<u8>)> {
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.custom_flags(0x0020_0000).share_mode(4);
    }
    let file = opts.open(path)?;
    file.try_lock().map_err(io::Error::from)?;
    let metadata = file.metadata()?;
    check(metadata.is_file() && !metadata.permissions().readonly())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        check(metadata.nlink() == 1)?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file 在整个调用中持有句柄，info 为可写的栈上结构。
        check(
            unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } != 0
                && info.nNumberOfLinks == 1,
        )?;
    }
    let mut data = vec![];
    (&file).take(MAX_FILE + 1).read_to_end(&mut data)?;
    check(data.len() as u64 <= MAX_FILE)?;
    Ok((file, data))
}

impl Target<'_> {
    fn files(&self) -> io::Result<(PathBuf, PathBuf)> {
        let home = self.root.path();
        check(
            self.project.parent() == Some(home)
                && self.identity.starts_with(home)
                && !self
                    .identity
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
                && !self.sid.is_empty()
                && self
                    .sid
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')),
        )?;
        let cwd = self.project.to_str().unwrap();
        let source = home
            .join(".cac/projects")
            .join(project_slug(cwd))
            .join(format!("{}.jsonl", self.sid));
        let journal = home.join(format!("binding-{}", hash(self.sid.as_bytes())));
        for path in [&source, &journal, &self.identity.to_owned()] {
            for p in path.ancestors().take_while(|p| *p != home) {
                match fs::symlink_metadata(p) {
                    Ok(m) => {
                        check(!m.is_symlink())?;
                        #[cfg(windows)]
                        {
                            use std::os::windows::fs::MetadataExt;
                            check(m.file_attributes() & 0x400 == 0)?;
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e),
                }
            }
        }
        Ok((source, journal))
    }
    // 接口回读后退出隔离服务，额外检查它写入的持久记录，防止仅内存中存在同名工作区。
    fn check_persisted(&self, workspace: &str, after: &Value) -> io::Result<()> {
        use crate::codeagent_history::path_key;
        let file = self.root.path().join(".cac/state/codeagent-server.jsonl");
        let data = fs::read_to_string(file)?;
        let mut matched = false;
        let project = path_key(self.project.to_str().unwrap());
        let roots = |values: &Value| -> io::Result<Vec<String>> {
            let mut names = Vec::new();
            for item in values.as_array().ok_or(io::ErrorKind::InvalidData)? {
                names.push(path_key(item.as_str().ok_or(io::ErrorKind::InvalidData)?));
            }
            names.sort();
            check(!names.is_empty())?;
            Ok(names)
        };
        for line in data
            .trim_start_matches('\u{feff}')
            .lines()
            .filter(|s| !s.trim().is_empty())
        {
            let entry: Value = serde_json::from_str(line)?;
            if entry["id"] != workspace {
                continue;
            }
            check(
                !matched
                    && entry["cwd"]
                        .as_str()
                        .is_some_and(|s| path_key(s) == project)
                    && entry
                        .get("directory")
                        .is_none_or(|d| d.as_str().is_some_and(|s| path_key(s) == project))
                    && roots(&entry["additional_roots"])? == roots(&after["roots"])?,
            )?;
            matched = true;
        }
        check(matched)
    }
    pub fn stage(&self, workspace: &str, before: Option<&[u8]>, after: &Value) -> io::Result<()> {
        self.check_persisted(workspace, after)?;
        let (path, dir) = self.files()?;
        check(
            !dir.exists()
                && workspace.starts_with("ws_")
                && workspace.len() > 3
                && workspace
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
                && after["workspace"] == workspace,
        )?;
        let (_file, data) = held(&path)?;
        let content = data.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&data);
        let mut lines = content.split_inclusive(|b| *b == b'\n');
        let header: Header =
            serde_json::from_slice(lines.next().ok_or(io::ErrorKind::InvalidData)?)?;
        check(
            header.kind == "system"
                && header.subtype == "init"
                && header.cwd == self.project.to_str().unwrap()
                && header.id == self.sid
                && header.workspace == "default"
                && data.ends_with(b"\n"),
        )?;
        for line in lines {
            let row: Value = serde_json::from_slice(line)?;
            check(row.is_object() && !(row["type"] == "system" && row["subtype"] == "init"))?;
        }
        // 反序列化借用原始字符串，精确定位值。禁止全局替换或重排 JSON。
        let offset = header.workspace.as_ptr() as usize - data.as_ptr() as usize;
        let mut updated = data.clone();
        updated.splice(offset..offset + header.workspace.len(), workspace.bytes());
        let current = self
            .identity
            .try_exists()?
            .then(|| held(self.identity))
            .transpose()?;
        check(current.as_ref().map(|(_, v)| v.as_slice()) == before)?;
        let identity = serde_json::to_vec(after)?;
        let staging = tempfile::tempdir_in(self.root.path())?;
        let backup = staging.path().join("history");
        write(&backup, &data)?;
        check(fs::read(&backup)? == data)?;
        if let Some(old) = before {
            let copy = staging.path().join("identity");
            write(&copy, old)?;
            check(fs::read(copy)? == old)?;
        }
        let journal = json!({"old":hash(&data),"new":hash(&updated),"oldRecord":before.map(hash),"newRecord":hash(&identity)});
        write(
            &staging.path().join("progress"),
            &serde_json::to_vec(&journal)?,
        )?;
        fs::rename(staging.path(), &dir)?;
        write(&path, &updated)?;
        write(self.identity, &identity)
    }
    pub fn recover(&self) -> io::Result<()> {
        let (path, dir) = self.files()?;
        if !dir.try_exists()? {
            return Ok(());
        }
        if dir.join("committed").try_exists()? {
            check(fs::read(dir.join("committed"))? == b"ok")?;
        } else {
            let journal: Value = serde_json::from_slice(&fs::read(dir.join("progress"))?)?;
            let original = fs::read(dir.join("history"))?;
            let previous = (!journal["oldRecord"].is_null())
                .then(|| fs::read(dir.join("identity")))
                .transpose()?;
            check(
                hash(&original) == journal["old"]
                    && json!(previous.as_deref().map(hash)) == journal["oldRecord"],
            )?;
            let (_guard, data) = held(&path)?;
            let record = self
                .identity
                .try_exists()?
                .then(|| held(self.identity))
                .transpose()?;
            let current = record.as_ref().map(|(_, v)| v.as_slice());
            // 先确认两个文件都属于本次事务，任何一份被追加或改过都不覆盖。
            check(
                (data == original || journal["new"] == hash(&data))
                    && (current == previous.as_deref()
                        || current.is_some_and(|bytes| journal["newRecord"] == hash(bytes))),
            )?;
            if data != original {
                write(&path, &original)?;
            }
            if current != previous.as_deref() {
                if let Some(old) = previous {
                    write(self.identity, &old)?;
                } else {
                    fs::remove_file(self.identity)?;
                }
            }
        }
        // 先把完整日志移出可恢复位置，清理中断也不会把已提交的记录回滚。
        let retired = tempfile::tempdir_in(self.root.path())?;
        fs::rename(dir, retired.path().join("complete"))
    }
    pub fn commit(&self) -> io::Result<()> {
        let (path, dir) = self.files()?;
        let journal: Value = serde_json::from_slice(&fs::read(dir.join("progress"))?)?;
        check(
            journal["new"] == hash(&held(&path)?.1)
                && journal["newRecord"] == hash(&held(self.identity)?.1),
        )?;
        write(&dir.join("committed"), b"ok")?;
        self.recover()
    }
}
