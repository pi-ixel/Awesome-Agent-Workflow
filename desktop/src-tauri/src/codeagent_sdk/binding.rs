//! CodeAgent 旧多目录会话的补绑事务。每条会话独立备份、提交或回滚。
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[cfg(test)]
#[path = "verification/binding.rs"]
mod tests;
use crate::codeagent_history::{MAX_FILE, project_slug};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};

pub(super) struct Target<'a> {
    pub root: &'a Path,
    pub project: &'a Path,
    pub sid: &'a str,
    pub identity: &'a Path,
}
fn check(ok: bool) -> io::Result<()> {
    ok.then_some(())
        .ok_or_else(|| io::Error::other("工作区、会话身份或文件版本不一致"))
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
        let home = self.root;
        check(
            self.project.is_absolute()
                && self.identity.is_absolute()
                && home.is_absolute()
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
        let source = if source.try_exists()? {
            source
        } else {
            crate::codeagent_history::resolve(
                &home.join(".cac/projects"),
                self.sid,
                cwd,
                std::time::Instant::now(),
            )
            .map_err(io::Error::other)?
            .unwrap_or(source)
        };
        let journal = self.identity.with_extension("binding");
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
    // 工作区由服务创建，再核对其持久记录，防止仅内存中存在同名工作区。
    fn check_persisted(&self, workspace: &str, after: &Value) -> io::Result<()> {
        use crate::codeagent_history::path_key;
        let file = self.root.join(".cac/state/codeagent-server.jsonl");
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
    fn validate_header(&self, header: &Header<'_>) -> io::Result<()> {
        check(
            header.kind == "system"
                && header.subtype == "init"
                && crate::codeagent_history::path_key(&header.cwd)
                    == crate::codeagent_history::path_key(self.project.to_str().unwrap())
                && header.id == self.sid,
        )
    }
    #[cfg(test)]
    pub fn stage(&self, workspace: &str, before: Option<&[u8]>, after: &Value) -> io::Result<()> {
        self.stage_from("default", workspace, before, after)
    }
    fn stage_from(
        &self,
        previous: &str,
        workspace: &str,
        before: Option<&[u8]>,
        after: &Value,
    ) -> io::Result<()> {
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
        self.validate_header(&header)?;
        check(header.workspace == previous && previous != workspace && data.ends_with(b"\n"))?;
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
        let staging = tempfile::tempdir_in(dir.parent().unwrap())?;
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
        let retired = tempfile::tempdir_in(dir.parent().unwrap())?;
        fs::rename(&dir, retired.path().join("complete"))
    }
    pub fn commit(&self) -> io::Result<()> {
        let (path, dir) = self.files()?;
        let journal: Value = serde_json::from_slice(&fs::read(dir.join("progress"))?)?;
        let record = held(self.identity)?.1;
        check(journal["new"] == hash(&held(&path)?.1) && journal["newRecord"] == hash(&record))?;
        let current: Value = serde_json::from_slice(&record)?;
        self.check_persisted(
            current["workspace"]
                .as_str()
                .ok_or(io::ErrorKind::InvalidData)?,
            &current,
        )?;
        write(&dir.join("committed"), b"ok")?;
        self.recover()
    }
}

// 原生目录、工作区实体和会话头按实际结构识别，补丁版本号不决定文件格式。
pub(super) fn supported(config: &Path) -> bool {
    config.file_name().is_some_and(|n| n == ".cac")
}

pub(super) fn legacy_sources(
    config: &Path,
    directory: &str,
) -> io::Result<std::collections::HashSet<String>> {
    let state = fs::read_to_string(config.join("state/codeagent-server.jsonl"))?;
    let mut ids = std::collections::HashSet::from([String::from("default")]);
    let mut seen = std::collections::HashSet::new();
    for line in state
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|s| !s.trim().is_empty())
    {
        let item: Value = serde_json::from_str(line)?;
        if let Some(id) = super::scope::workspace_id(&item, "id") {
            check(seen.insert(id.to_owned()))?;
            if super::project_workspace::empty_for(&item, directory) {
                ids.insert(id.to_owned());
            }
        }
    }
    Ok(ids)
}

// 同 cwd 的创建接口可能始终返回旧单目录工作区。仅在受管服务退出后追加
// 新实体，不能原地扩大其他会话的权限。重启核验前的失败会回滚本次追加。
pub(super) struct WorkspaceUpdate {
    pub(super) id: String,
    file: PathBuf,
    backup: Option<tempfile::TempDir>,
    written: String,
}

impl WorkspaceUpdate {
    pub(super) fn append(
        config: &Path,
        directory: &str,
        roots: &[String],
        empty: &str,
    ) -> io::Result<Self> {
        use crate::codeagent_history::path_key;
        let parent = config.join("state");
        let file = parent.join("codeagent-server.jsonl");
        for path in [config, &parent, &file] {
            let meta = fs::symlink_metadata(path)?;
            check(!meta.is_symlink())?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                check(meta.file_attributes() & 0x400 == 0)?;
            }
        }
        let (_guard, mut data) = held(&file)?;
        let mut ids = std::collections::HashSet::new();
        let mut found = false;
        let mut highest = 0;
        let cwd = path_key(directory);
        check(!roots.is_empty())?;
        for line in std::str::from_utf8(&data)
            .map_err(io::Error::other)?
            .trim_start_matches('\u{feff}')
            .lines()
            .filter(|s| !s.trim().is_empty())
        {
            let item: Value = serde_json::from_str(line)?;
            let id = item["id"].as_str().ok_or(io::ErrorKind::InvalidData)?;
            let number = id
                .strip_prefix("ws_")
                .and_then(|n| n.parse::<u64>().ok())
                .ok_or(io::ErrorKind::InvalidData)?;
            check(ids.insert(number))?;
            highest = highest.max(number);
            if id == empty || item["cwd"].as_str().is_some_and(|dir| path_key(dir) == cwd) {
                check(
                    id == empty
                        && item["cwd"].as_str().is_some_and(|dir| path_key(dir) == cwd)
                        && item
                            .get("directory")
                            .is_none_or(|d| d.as_str().is_some_and(|dir| path_key(dir) == cwd))
                        && item["additional_roots"] == json!([]),
                )?;
                found = true;
            }
        }
        check(found)?;
        let id = format!(
            "ws_{}",
            highest.checked_add(1).ok_or(io::ErrorKind::InvalidData)?
        );
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let entry = json!({
            "id":id,"cwd":directory,"directory":directory,"additional_roots":roots,
            "env":{},"permission_policy":{"mode":"default"},"created_at":now,"updated_at":now,
        });
        let backup = tempfile::Builder::new()
            .prefix(".aaw-binding-")
            .tempdir_in(parent)?;
        let original = backup.path().join("original");
        write(&original, &data)?;
        check(fs::read(&original)? == data)?;
        if !data.ends_with(b"\n") {
            data.push(b'\n');
        }
        serde_json::to_writer(&mut data, &entry)?;
        data.push(b'\n');
        let written = hash(&data);
        write(&file, &data)?;
        Ok(Self {
            id,
            file,
            backup: Some(backup),
            written,
        })
    }

    pub(super) fn commit(&mut self) -> io::Result<()> {
        check(hash(&held(&self.file)?.1) == self.written)?;
        self.backup = None;
        Ok(())
    }

    fn restore(&self, backup: &Path) -> io::Result<()> {
        let (_guard, data) = held(&self.file)?;
        check(hash(&data) == self.written)?;
        write(&self.file, &fs::read(backup.join("original"))?)
    }
}

impl Drop for WorkspaceUpdate {
    fn drop(&mut self) {
        if let Some(backup) = self.backup.take()
            && self.restore(backup.path()).is_err()
        {
            let _ = backup.keep();
            eprintln!("工作区记录已变化，保留本次备份和外部修改");
        }
    }
}

pub(super) struct Pending {
    pub(super) previous: String,
    home: PathBuf,
    project: PathBuf,
    sid: String,
    identity: PathBuf,
    _lock: fs::File,
    armed: bool,
}
impl Pending {
    // 与后台迁移同时点击同一会话时，短暂让出执行权。格式、身份错误直接返回。
    pub(super) async fn begin_open(
        config: &Path,
        project: &Path,
        sid: &str,
        identity: PathBuf,
    ) -> io::Result<Option<Self>> {
        for ms in [30, 70, 150, 300, 600] {
            match Self::begin(config, project, sid, identity.clone()) {
                Err(e)
                    if e.kind() == io::ErrorKind::WouldBlock
                        || (cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33))) =>
                {
                    tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
                }
                result => return result,
            }
        }
        Self::begin(config, project, sid, identity)
    }

    fn target(&self) -> Target<'_> {
        Target {
            root: &self.home,
            project: &self.project,
            sid: &self.sid,
            identity: &self.identity,
        }
    }
    pub fn begin(
        config: &Path,
        project: &Path,
        sid: &str,
        identity: PathBuf,
    ) -> io::Result<Option<Self>> {
        check(config.file_name().is_some_and(|n| n == ".cac"))?;
        let home = config
            .parent()
            .ok_or(io::ErrorKind::InvalidData)?
            .to_owned();
        fs::create_dir_all(identity.parent().ok_or(io::ErrorKind::InvalidData)?)?;
        let guard = fs::File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(identity.with_extension("lock"))?;
        guard.try_lock().map_err(io::Error::from)?;
        let mut pending = Self {
            previous: String::new(),
            home,
            project: project.to_owned(),
            sid: sid.into(),
            identity,
            _lock: guard,
            armed: false,
        };
        let target = pending.target();
        target.recover()?;
        let (path, _) = target.files()?;
        if !path.try_exists()? {
            return Ok(None);
        }
        let mut line = Vec::new();
        use std::io::BufRead;
        io::BufReader::new(fs::File::open(path)?)
            .take(MAX_FILE)
            .read_until(b'\n', &mut line)?;
        let raw = line.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&line);
        let Ok(header) = serde_json::from_slice::<Header<'_>>(raw) else {
            return Ok(None);
        };
        target.validate_header(&header)?;
        let id = header.workspace;
        if id != "default"
            && !(id.starts_with("ws_")
                && id.len() > 3
                && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        {
            return Ok(None);
        }
        pending.previous = id.to_owned();
        Ok(Some(pending))
    }
    pub fn stage(&mut self, workspace: &str, record: &Value) -> io::Result<()> {
        let prior = self
            .identity
            .try_exists()?
            .then(|| fs::read(&self.identity))
            .transpose()?;
        if let Some(bytes) = &prior {
            let mut previous: Value = serde_json::from_slice(bytes)?;
            check(
                previous["workspace"].is_null()
                    || previous["workspace"] == "default"
                    || previous["workspace"] == self.previous
                    || previous["workspace"] == workspace,
            )?;
            if previous["workspace"] != workspace && previous["roots"] == json!([]) {
                previous["roots"] = record["roots"].clone();
            }
            previous["workspace"] = json!(workspace);
            previous
                .as_object_mut()
                .ok_or(io::ErrorKind::InvalidData)?
                .remove("projectWorkspace");
            check(&previous == record)?;
        }
        self.armed = true;
        self.target()
            .stage_from(&self.previous, workspace, prior.as_deref(), record)
    }
    pub fn commit(&mut self) -> io::Result<()> {
        self.target().commit()?;
        self.armed = false;
        Ok(())
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        if self.armed && self.target().recover().is_err() {
            eprintln!("CodeAgent 关联目录核验未完成，保留备份和外部修改，等待重新打开");
        }
    }
}
