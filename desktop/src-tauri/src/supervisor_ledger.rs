//! Supervisor 的账本文件：每月一个，一行一条，只追加；没有修改和删除的命令。
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::AppHandle;

static LOCK: Mutex<()> = Mutex::new(());
const MAX_LINE: usize = 256 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerPage {
    lines: Vec<String>,
    has_more: bool,
}

fn directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage_location::data_dir(app)?.join("supervisor-ledger"))
}

/// Supervisor 自己的工作目录：它的对话以这里为工作目录，不属于任何项目。
fn ensure_home(root: &Path) -> Result<String, String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    root.to_str()
        .map(str::to_owned)
        .ok_or_else(|| "目录路径不是有效文本".into())
}

fn append(root: &Path, month: &str, line: &str) -> Result<(), String> {
    if line.len() > MAX_LINE {
        return Err("内容太长".into());
    }
    if line.contains('\n') || serde_json::from_str::<serde_json::Value>(line).is_err() {
        return Err("内容格式不对".into());
    }
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(root.join(format!("{month}.jsonl")))
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::with_capacity(line.len() + 2);
    // 上次写到一半就断开时另起一行，不连累这一条。
    if file.metadata().map_err(|e| e.to_string())?.len() > 0 {
        let mut last = [0];
        file.seek(SeekFrom::End(-1))
            .and_then(|_| file.read_exact(&mut last))
            .map_err(|e| e.to_string())?;
        if last[0] != b'\n' {
            bytes.push(b'\n');
        }
    }
    bytes.extend_from_slice(line.as_bytes());
    bytes.push(b'\n');
    file.write_all(&bytes)
        .and_then(|_| file.sync_data())
        .map_err(|e| e.to_string())
}

/// 最后 `limit` 行，旧的在前。
fn read(root: &Path, limit: usize) -> Result<LedgerPage, String> {
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    let mut files: Vec<PathBuf> = match fs::read_dir(root) {
        Ok(entries) => entries
            .filter_map(|entry| Some(entry.ok()?.path()))
            .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
            .collect(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => vec![],
        Err(error) => return Err(error.to_string()),
    };
    files.sort();
    let mut lines: Vec<String> = vec![];
    while lines.len() <= limit {
        let Some(path) = files.pop() else { break };
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        // 先按新的在前收集，最后整体倒过来。
        lines.extend(
            String::from_utf8_lossy(&bytes)
                .lines()
                .rev()
                .filter(|line| !line.is_empty())
                .take(limit + 1 - lines.len())
                .map(str::to_owned),
        );
    }
    let has_more = lines.len() > limit;
    lines.truncate(limit);
    lines.reverse();
    Ok(LedgerPage { lines, has_more })
}

fn is_thread_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[tauri::command]
pub async fn supervisor_home(app: AppHandle, thread: Option<String>) -> Result<String, String> {
    let mut root = crate::storage_location::data_dir(&app)?.join("supervisor");
    // 每个对话有自己的目录：同一目录的会话会共用工具连接，分不清是谁在调用。
    if let Some(name) = thread {
        if !is_thread_name(&name) {
            return Err("对话的目录名不对".into());
        }
        root = root.join("threads").join(name);
    }
    tauri::async_runtime::spawn_blocking(move || ensure_home(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn supervisor_ledger_append(app: AppHandle, line: String) -> Result<(), String> {
    let root = directory(&app)?;
    let month = chrono::Local::now().format("%Y-%m").to_string();
    tauri::async_runtime::spawn_blocking(move || append(&root, &month, &line))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn supervisor_ledger_read(app: AppHandle, limit: usize) -> Result<LedgerPage, String> {
    let root = directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || read(&root, limit.clamp(1, 100_000)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thread_names_stay_inside_the_home() {
        assert!(is_thread_name("m-3k2f9a"));
        for name in ["", "..", "a/b", "a\\b", "主对话"] {
            assert!(!is_thread_name(name), "{name}");
        }
    }

    #[test]
    fn home_is_created_and_returned() {
        let root = std::env::temp_dir()
            .join(format!("aaw-supervisor-home-{}", std::process::id()))
            .join("supervisor");
        let _ = fs::remove_dir_all(&root);
        assert_eq!(ensure_home(&root).unwrap(), root.to_str().unwrap());
        assert!(root.is_dir());
        // 已经存在时照样返回。
        assert_eq!(ensure_home(&root).unwrap(), root.to_str().unwrap());
        let _ = fs::remove_dir_all(root.parent().unwrap());
    }

    #[test]
    fn appends_and_reads_the_latest_lines() {
        let root = std::env::temp_dir().join(format!("aaw-ledger-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        assert!(read(&root, 5).unwrap().lines.is_empty());
        append(&root, "2026-11", r#"{"id":"1"}"#).unwrap();
        append(&root, "2026-12", r#"{"id":"2"}"#).unwrap();
        // 断电留下的半行不影响后面的。
        OpenOptions::new()
            .append(true)
            .open(root.join("2026-12.jsonl"))
            .unwrap()
            .write_all(br#"{"id":"#)
            .unwrap();
        append(&root, "2026-12", r#"{"id":"3"}"#).unwrap();
        let page = read(&root, 2).unwrap();
        assert_eq!(page.lines, [r#"{"id":"#, r#"{"id":"3"}"#]);
        assert!(page.has_more);
        let all = read(&root, 10).unwrap();
        assert_eq!(all.lines.len(), 4);
        assert_eq!(all.lines[0], r#"{"id":"1"}"#);
        assert!(!all.has_more);
        assert!(append(&root, "2026-12", "{}\n{}").is_err());
        assert!(append(&root, "2026-12", "x").is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
