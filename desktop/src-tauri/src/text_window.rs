//! 预览按偏移读取。编辑时才建立磁盘快照，补丁始终使用原文件字节坐标。
use crate::{ops_service::OpsHost, panel_files::absolute};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tempfile::{NamedTempFile, TempDir};

const BLOCK: usize = 8192;
const CONFLICT: &str = "原文件已变化，未覆盖原件。请另存或放弃修改后重新加载";
type Result<T> = std::result::Result<T, String>;
fn err(e: io::Error) -> String {
    e.to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    generation: u64,
    connection_id: String,
    remote_path: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Action {
    Read {
        offset: u64,
        #[serde(default)]
        navigation: bool,
    },
    Begin { version: String },
    Edit { start: u64, end: u64, text: String },
    Undo,
    Save { destination: Option<String> },
    Discard,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chunk {
    offset: u64,
    bytes: u64,
    version: String,
    content: String,
    dirty: bool,
    edits: Vec<(u64, u64, String)>,
}

#[derive(Default)]
pub struct Windows {
    drafts: Mutex<HashMap<String, Arc<Mutex<Draft>>>>,
    gate: tokio::sync::Mutex<()>,
}
struct Draft {
    #[cfg(aaw_navigation)]
    owner: Option<String>,
    original: File,
    dir: TempDir,
    digest: [u8; 32],
    version: String,
    path: Option<PathBuf>,
    count: u64,
}
fn version(file: &File) -> Result<(u64, String)> {
    let m = file.metadata().map_err(err)?;
    if !m.is_file() {
        return Err("请选择普通文件".into());
    }
    Ok((
        m.len(),
        format!("{}:{:?}", m.len(), m.modified().map_err(err)?),
    ))
}
fn read(file: &mut File, offset: u64) -> Result<Chunk> {
    read_window(file, offset, false)
}

fn read_window(file: &mut File, offset: u64, navigation: bool) -> Result<Chunk> {
    let (bytes, version) = version(file)?;
    // Only the initial local navigation read may include a full small preview.
    let limit = if navigation && offset == 0 && bytes <= 256 * 1024 {
        bytes as usize
    } else {
        BLOCK + 128
    };
    file.seek(SeekFrom::Start(offset)).map_err(err)?;
    let mut buf = Vec::with_capacity(limit);
    file.take(limit as u64)
        .read_to_end(&mut buf)
        .map_err(err)?;
    if version != self::version(file)?.1 {
        return Err(CONFLICT.into());
    }
    Ok(Chunk {
        offset,
        bytes,
        version,
        content: STANDARD.encode(buf),
        dirty: false,
        edits: vec![],
    })
}
fn hash_copy(source: &mut File, mut out: impl Write) -> Result<[u8; 32]> {
    source.rewind().map_err(err)?;
    let mut h = Sha256::new();
    let mut buf = [0; 32768];
    loop {
        let n = source.read(&mut buf).map_err(err)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        out.write_all(&buf[..n]).map_err(err)?;
    }
    Ok(h.finalize().into())
}
impl Draft {
    fn local(path: &str, expected: String) -> Result<Self> {
        let path = absolute(path)?;
        let mut source = File::open(&path).map_err(err)?;
        if version(&source)?.1 != expected {
            return Err(CONFLICT.into());
        }
        let mut original = tempfile::tempfile().map_err(err)?;
        let digest = hash_copy(&mut source, &mut original)?;
        if version(&source)?.1 != expected {
            return Err(CONFLICT.into());
        }
        Ok(Self {
            original,
            dir: tempfile::tempdir().map_err(err)?,
            digest,
            version: expected,
            path: Some(path),
            count: 0,
            #[cfg(aaw_navigation)]
            owner: None,
        })
    }
    fn log(&self, n: u64) -> PathBuf {
        self.dir.path().join(format!("edit-{n}"))
    }
    fn patch(&self, start: u64) -> PathBuf {
        self.dir.path().join(format!("at-{start:020}"))
    }
    fn edit(&mut self, start: u64, end: u64, text: String) -> Result<()> {
        if start >= end
            || end - start > (BLOCK + 128) as u64
            || text.len() > 32768
            || text.contains('\0')
        {
            return Err("编辑块超出限制".into());
        }
        let mut old = vec![0; (end - start) as usize];
        self.original.seek(SeekFrom::Start(start)).map_err(err)?;
        self.original.read_exact(&mut old).map_err(err)?;
        if old.contains(&0) || std::str::from_utf8(&old).is_err() {
            return Err("只能编辑 UTF-8 文本".into());
        }
        let mut index = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(self.dir.path().join("index"))
            .map_err(err)?;
        if start % BLOCK as u64 > 128 {
            return Err("无效分块位置".into());
        }
        index
            .seek(SeekFrom::Start(start / BLOCK as u64))
            .map_err(err)?;
        index
            .write_all(&[(start % BLOCK as u64) as u8 + 1])
            .map_err(err)?;
        let key = self.patch(start);
        let prev = match std::fs::read_to_string(&key) {
            Ok(s) => Some(s),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(err(e)),
        };
        std::fs::write(
            self.log(self.count),
            serde_json::to_vec(&(start, prev)).map_err(|e| e.to_string())?,
        )
        .map_err(err)?;
        let mut tmp = NamedTempFile::new_in(self.dir.path()).map_err(err)?;
        write!(tmp, "{end}\n{text}").map_err(err)?;
        tmp.persist(key).map_err(|e| err(e.error))?;
        self.count += 1;
        Ok(())
    }
    fn undo(&mut self) -> Result<u64> {
        let n = self.count.checked_sub(1).ok_or("没有可撤销的编辑")?;
        let (start, prev): (u64, Option<String>) =
            serde_json::from_slice(&std::fs::read(self.log(n)).map_err(err)?)
                .map_err(|e| e.to_string())?;
        if let Some(s) = prev {
            std::fs::write(self.patch(start), s).map_err(err)?
        } else {
            std::fs::remove_file(self.patch(start)).map_err(err)?
        }
        self.count = n;
        Ok(start)
    }
    fn chunk(&mut self, offset: u64) -> Result<Chunk> {
        let mut r = read(&mut self.original, offset)?;
        r.version = self.version.clone();
        r.dirty = self.count > 0;
        if self.count > 0 {
            let mut index = File::open(self.dir.path().join("index")).map_err(err)?;
            index
                .seek(SeekFrom::Start(offset / BLOCK as u64))
                .map_err(err)?;
            let mut delta = [0];
            if index.read(&mut delta).map_err(err)? == 1 && delta[0] != 0 {
                let start = offset + u64::from(delta[0] - 1);
                if let Some((end, text)) = self.revision(start)? {
                    r.edits.push((start, end, text));
                }
            }
        }
        Ok(r)
    }
    fn revision(&self, start: u64) -> Result<Option<(u64, String)>> {
        let v = match std::fs::read_to_string(self.patch(start)) {
            Ok(v) => v,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(err(e)),
        };
        let (end, text) = v.split_once('\n').ok_or("无效修改")?;
        Ok(Some((
            end.parse().map_err(|_| "无效偏移")?,
            text.to_owned(),
        )))
    }
    fn write_contents(&mut self, mut tmp: impl Write) -> Result<()> {
        self.original.rewind().map_err(err)?;
        let mut pos = 0;
        let len = self.original.metadata().map_err(err)?.len();
        let index = io::BufReader::new(File::open(self.dir.path().join("index")).map_err(err)?);
        for (block, delta) in index.bytes().enumerate() {
            let delta = delta.map_err(err)?;
            if delta == 0 {
                continue;
            }
            let start = (block * BLOCK) as u64 + u64::from(delta - 1);
            let Some((end, text)) = self.revision(start)? else {
                continue;
            };
            if start < pos {
                return Err("编辑范围重叠".into());
            }
            let n = io::copy(&mut (&mut self.original).take(start - pos), &mut tmp).map_err(err)?;
            if n != start - pos {
                return Err("原始快照不完整".into());
            }
            tmp.write_all(text.as_bytes()).map_err(err)?;
            pos = end;
            self.original.seek(SeekFrom::Start(pos)).map_err(err)?;
        }
        if io::copy(&mut self.original, &mut tmp).map_err(err)? != len - pos {
            return Err("原始快照不完整".into());
        }
        Ok(())
    }
    fn save(&mut self, destination: Option<String>) -> Result<()> {
        let copy = destination.is_some();
        let path = destination
            .map(PathBuf::from)
            .or_else(|| self.path.clone())
            .ok_or("远程文件请另存到本机")?;
        if !path.is_absolute() {
            return Err("请选择绝对路径".into());
        }
        let mut tmp = NamedTempFile::new_in(path.parent().ok_or("无效位置")?).map_err(err)?;
        self.write_contents(&mut tmp)?;
        tmp.as_file().sync_all().map_err(err)?;
        if copy {
            tmp.persist_noclobber(path).map_err(|e| err(e.error))?;
        } else {
            let mut current = File::open(&path).map_err(err)?;
            let perms = current.metadata().map_err(err)?.permissions();
            if perms.readonly() {
                return Err("文件为只读".into());
            }
            #[cfg(not(windows))]
            tmp.as_file().set_permissions(perms).map_err(err)?;
            if version(&current)?.1 != self.version
                || hash_copy(&mut current, io::sink())? != self.digest
                || version(&File::open(&path).map_err(err)?)?.1 != self.version
            {
                return Err(CONFLICT.into());
            }
            drop(current);
            tmp.persist(path)
                .map_err(|e| format!("替换失败: {}", e.error))?;
        }
        Ok(())
    }
}

async fn remote_chunk(ops: &OpsHost, r: &Remote, offset: u64, size: usize) -> Result<Chunk> {
    let data = ops
        .request_native(
            r.generation,
            "project/fs-binary",
            serde_json::json!({
              "connectionId":r.connection_id,"path":r.remote_path,"offset":offset,"maxBytes":size
            }),
        )
        .await?;
    let bytes = data["total"]
        .as_u64()
        .ok_or("远程服务需要更新以读取分段文件")?;
    let content = data["base64"].as_str().ok_or("远程读取失败")?;
    if content.len() > (size.div_ceil(3) * 4) {
        return Err("远程分段超出限制".into());
    }
    Ok(Chunk {
        offset,
        bytes,
        version: format!("{}:{}", bytes, data["modified"]),
        content: content.to_string(),
        dirty: false,
        edits: vec![],
    })
}
async fn snapshot(ops: &OpsHost, r: &Remote, expected: String) -> Result<Draft> {
    let mut original = tempfile::tempfile().map_err(err)?;
    let mut offset = 0;
    loop {
        let part = remote_chunk(ops, r, offset, 32768).await?;
        if part.version != expected {
            return Err(CONFLICT.into());
        }
        let data = STANDARD.decode(part.content).map_err(|e| e.to_string())?;
        if data.len() as u64 != (part.bytes - offset).min(32768) {
            return Err("远程数据不完整".into());
        }
        original.write_all(&data).map_err(err)?;
        offset += data.len() as u64;
        if offset == part.bytes {
            break;
        }
    }
    Ok(Draft {
        original,
        dir: tempfile::tempdir().map_err(err)?,
        digest: [0; 32],
        version: expected,
        path: None,
        count: 0,
        #[cfg(aaw_navigation)]
        owner: None,
    })
}
#[tauri::command]
pub async fn panel_window(
    webview: tauri::Webview,
    windows: tauri::State<'_, Windows>,
    ops: tauri::State<'_, OpsHost>,
    path: String,
    remote: Option<Remote>,
    action: Action,
) -> Result<Option<Chunk>> {
    if webview.label() != "main" {
        return Err("仅主窗口可访问文件".into());
    }
    let _guard = windows.gate.lock().await;
    #[cfg(aaw_navigation)]
    let _revision = crate::live_navigation::editing(&path, !matches!(action, Action::Read { .. }));
    let key = path.clone();
    let entry = windows.drafts.lock().unwrap().get(&key).cloned();
    if matches!(action, Action::Discard) {
        windows.drafts.lock().unwrap().remove(&key);
        return Ok(None);
    }
    if entry.is_none() {
        if let Action::Read { offset, navigation } = action {
            if let Some(r) = remote {
                return remote_chunk(&ops, &r, offset, BLOCK + 128).await.map(Some);
            }
            return tauri::async_runtime::spawn_blocking(move || {
                let mut f = File::open(absolute(&path)?).map_err(err)?;
                read_window(&mut f, offset, navigation).map(Some)
            })
            .await
            .map_err(|e| e.to_string())?;
        }
        if let Action::Begin { version } = action {
            let draft = if let Some(r) = remote {
                snapshot(&ops, &r, version).await?
            } else {
                tauri::async_runtime::spawn_blocking(move || Draft::local(&path, version))
                    .await
                    .map_err(|e| e.to_string())??
            };
            #[cfg(aaw_navigation)]
            let draft = Draft {
                owner: _revision.owner.clone(),
                ..draft
            };
            windows
                .drafts
                .lock()
                .unwrap()
                .insert(key, Arc::new(Mutex::new(draft)));
            return Ok(None);
        }
    }
    let draft = entry.ok_or("请先开始编辑")?;
    let save = matches!(action, Action::Save { .. });
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut d = draft.lock().map_err(|e| e.to_string())?;
        match action {
            Action::Read { offset, .. } => d.chunk(offset).map(Some),
            Action::Begin { version } => {
                if version == d.version {
                    Ok(None)
                } else {
                    Err(CONFLICT.into())
                }
            }
            Action::Edit { start, end, text } => {
                d.edit(start, end, text)?;
                Ok(None)
            }
            Action::Undo => {
                let start = d.undo()?;
                d.chunk(start / BLOCK as u64 * BLOCK as u64).map(Some)
            }
            Action::Save { destination } => {
                d.save(destination)?;
                Ok(None)
            }
            Action::Discard => unreachable!(),
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    if save {
        windows.drafts.lock().unwrap().remove(&key);
    }
    Ok(result)
}

#[cfg(aaw_navigation)]
impl Windows {
    pub(crate) fn overlays(
        &self,
        root: &std::path::Path,
        owner: &str,
        all_text: bool,
    ) -> Result<crate::language_services::Files> {
        let entries = self.drafts.lock().map_err(|_| "编辑器不可用")?.clone();
        let mut files = crate::language_services::Files::new();
        for (path, draft) in entries {
            let path = PathBuf::from(path);
            let Ok(rel) = path.strip_prefix(crate::panel_files::display_path(root)) else {
                continue;
            };
            let name = rel.to_str().ok_or("无效路径")?.replace('\\', "/");
            if !all_text && crate::live_navigation::input_language(&name).is_none() {
                continue;
            }
            let mut draft = draft.lock().map_err(|_| "草稿不可用")?;
            if draft.count == 0 {
                continue;
            }
            if draft.owner.is_none() {
                return Err("无法确认草稿归属".into());
            }
            if draft.owner.as_deref() != Some(owner) {
                continue;
            }
            let mut text = Vec::new();
            draft.write_contents(&mut text)?;
            files.insert(
                name,
                String::from_utf8(text).map_err(|_| "不支持的编码")?.into(),
            );
        }
        Ok(files)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_read_preserves_default_windows_and_large_file_bounds() -> Result<()> {
        let mut file = tempfile::tempfile().map_err(err)?;
        for size in [38_873, 256 * 1024, 256 * 1024 + 1] {
            file.set_len(size).map_err(err)?;
            let standard = read(&mut file, 0)?;
            let first = read_window(&mut file, 0, true)?;
            let later = read_window(&mut file, 1, true)?;
            assert_eq!(standard.content, later.content);
            assert_eq!(first.version, standard.version);
            let expected = if size <= 256 * 1024 { size as usize } else { BLOCK + 128 };
            assert_eq!(STANDARD.decode(first.content).unwrap().len(), expected);
            assert_eq!(STANDARD.decode(standard.content).unwrap().len(), BLOCK + 128);
        }
        Ok(())
    }

    #[test]
    fn window_large_files_and_end_seek() -> Result<()> {
        let mut file = tempfile::tempfile().map_err(err)?;
        for mb in [100_u64, 1024] {
            let len = mb * 1024 * 1024;
            file.set_len(len).map_err(err)?;
            file.rewind().map_err(err)?;
            file.write_all("示例".as_bytes()).map_err(err)?;
            let started = std::time::Instant::now();
            let chunk = read(&mut file, 0)?;
            let first = started.elapsed();
            assert_eq!(chunk.bytes, len);
            assert!(chunk.content.len() <= ((BLOCK + 128).div_ceil(3)) * 4);
            let mut samples = vec![];
            for i in 0..200 {
                let t = std::time::Instant::now();
                let part = read(&mut file, len - (i + 1) * BLOCK as u64)?;
                samples.push(t.elapsed());
                assert_eq!(part.bytes, len);
            }
            samples.sort();
            println!(
                "{mb}MiB Rust read + base64 first={first:?}, P95={:?}",
                samples[189]
            );
        }
        Ok(())
    }
    #[test]
    fn edits_undo_and_atomic_save() -> Result<()> {
        let dir = tempfile::tempdir().map_err(err)?;
        let path = dir.path().join("draft.md");
        let body = "A".repeat(BLOCK * 40);
        std::fs::write(&path, &body).map_err(err)?;
        let v = version(&File::open(&path).map_err(err)?)?.1;
        let mut draft = Draft::local(path.to_str().unwrap(), v)?;
        draft.edit(0, 1, "中文".into())?;
        draft.edit(0, 1, "撤销".into())?;
        assert_eq!(draft.undo()?, 0);
        let off = BLOCK as u64 * 31;
        draft.edit(off, off + 1, "B".into())?;
        assert_eq!(draft.chunk(off)?.edits[0].2, "B");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), body);
        draft.save(None)?;
        assert_eq!(
            std::fs::read_to_string(path).unwrap(),
            format!(
                "中文{}B{}",
                &body[1..off as usize],
                &body[off as usize + 1..]
            )
        );
        Ok(())
    }
    #[test]
    fn conflict_keeps_copy_and_original() -> Result<()> {
        let dir = tempfile::tempdir().map_err(err)?;
        let path = dir.path().join("a.log");
        std::fs::write(&path, "abc").map_err(err)?;
        let v = version(&File::open(&path).map_err(err)?)?.1;
        let mut draft = Draft::local(path.to_str().unwrap(), v)?;
        draft.edit(0, 1, "改".into())?;
        std::fs::write(&path, "xyz").map_err(err)?;
        assert!(draft.save(None).is_err());
        assert!(
            draft
                .save(Some(path.to_string_lossy().into_owned()))
                .is_err()
        );
        let copy = dir.path().join("copy.log");
        draft.save(Some(copy.to_string_lossy().into_owned()))?;
        assert_eq!(std::fs::read_to_string(path).unwrap(), "xyz");
        assert_eq!(std::fs::read_to_string(copy).unwrap(), "改bc");
        Ok(())
    }
}
