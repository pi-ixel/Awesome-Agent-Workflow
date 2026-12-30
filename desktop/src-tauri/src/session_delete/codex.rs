//! 彻底删除 Codex 会话：只删数据目录 `sessions` 下会话 ID 与工作目录都对得上的 rollout 文件。

use super::guard::{directory_guard, metadata, remove_file, revision_of};
use crate::codeagent_history::path_key;
use std::{
    fs::{self, OpenOptions},
    io::BufReader,
    path::Path,
};

/// 校验 Codex 会话 ID 仅含安全字符，防止路径穿越。
fn is_safe_codex_session_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= 128
        && session_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// 读取 Codex rollout JSONL 头部（最多前 16 行，单行上限 1 MiB），提取 `(session_id, cwd)`。
fn read_codex_rollout_meta(path: &Path) -> Result<Option<(String, String)>, String> {
    use std::io::{BufRead, Read};
    const MAX_LINE_BYTES: u64 = 1024 * 1024;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000).share_mode(3);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(file);
    let mut found_id = String::new();
    let mut found_cwd = String::new();
    for _ in 0..16 {
        let mut buf = Vec::new();
        let n = reader
            .by_ref()
            .take(MAX_LINE_BYTES)
            .read_until(b'\n', &mut buf)
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        let Ok(text) = std::str::from_utf8(&buf) else {
            continue;
        };
        let trimmed = text.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        let kind = value
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let payload = value.get("payload").unwrap_or(&value);
        if kind == "session_meta" {
            if found_id.is_empty() {
                if let Some(id) = payload.get("id").and_then(|v| v.as_str()) {
                    found_id = id.to_string();
                }
            }
            if found_cwd.is_empty() {
                if let Some(c) = payload.get("cwd").and_then(|v| v.as_str()) {
                    found_cwd = c.to_string();
                }
            }
        } else if kind == "turn_context" && found_cwd.is_empty() {
            if let Some(c) = payload.get("cwd").and_then(|v| v.as_str()) {
                found_cwd = c.to_string();
            }
        }
        if !found_id.is_empty() && !found_cwd.is_empty() {
            break;
        }
    }
    if found_id.is_empty() {
        Ok(None)
    } else {
        Ok(Some((found_id, found_cwd)))
    }
}

/// 彻底删除 Codex 数据目录（`CODEX_HOME`，缺省 `~/.codex`）的 `sessions` 下与 `session_id` 及 `cwd` 精确匹配的 rollout 文件。
/// 全链路持 `directory_guard` 防重解析点/符号链接穿越，并以 `revision_of` 防止 TOCTOU 替换；
/// 未命中时静默返回 `Ok(())`（例如会话从未落盘）。
pub(super) fn delete(codex_dir: &Path, session_id: &str, cwd: &str) -> Result<(), String> {
    const MAX_DEPTH: usize = 6;
    const MAX_ENTRIES: usize = 20_000;
    if !is_safe_codex_session_id(session_id) {
        return Err("无效的 Codex 会话 ID".into());
    }
    if cwd.trim().is_empty() {
        return Err("缺少项目工作目录，拒绝删除 Codex 会话".into());
    }
    let Some(codex_meta) = metadata(codex_dir)? else {
        return Ok(());
    };
    if !codex_meta.is_dir() {
        return Err("Codex 配置目录类型不匹配".into());
    }
    let _codex_guard = directory_guard(codex_dir)?;
    let root = codex_dir.join("sessions");
    let Some(root_meta) = metadata(&root)? else {
        return Ok(());
    };
    if !root_meta.is_dir() {
        return Err("Codex 会话目录类型不匹配".into());
    }
    let _root_guard = directory_guard(&root)?;
    let expected_cwd = path_key(cwd);

    let mut stack = vec![(root, 0usize)];
    let mut visited = 0usize;
    let mut matched_files: Vec<(std::path::PathBuf, String)> = Vec::new();
    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_DEPTH {
            continue;
        }
        let _dir_guard = directory_guard(&dir)?;
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err.to_string()),
        };
        for entry in entries {
            visited += 1;
            if visited > MAX_ENTRIES {
                return Err("Codex 会话目录项过多，已中止扫描".into());
            }
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            let Some(meta) = metadata(&path)? else {
                continue;
            };
            if meta.is_dir() {
                if depth < MAX_DEPTH {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.ends_with(".jsonl") || !name.contains(session_id) {
                continue;
            }
            let expected_revision = revision_of(&meta)?;
            if let Some((meta_id, meta_cwd)) = read_codex_rollout_meta(&path)? {
                if meta_id != session_id {
                    continue;
                }
                if meta_cwd.trim().is_empty() || path_key(&meta_cwd) != expected_cwd {
                    return Err("Codex 会话工作目录缺失或与当前项目不匹配，拒绝删除".into());
                }
                matched_files.push((path, expected_revision));
            }
        }
    }

    for (path, expected_revision) in matched_files {
        match remove_file(&path, Some(&expected_revision)) {
            Ok(()) => {}
            Err(err) if metadata(&path)?.is_none() => {
                let _ = err;
            }
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    #[test]
    fn removes_matching_rollout_and_guards_cwd_and_traversal() {
        let root = std::env::temp_dir().join(format!(
            "aaw-codex-delete-{}",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let day_dir = root.join(".codex/sessions/2026/12/20");
        fs::create_dir_all(&day_dir).unwrap();
        let rollout = day_dir.join("rollout-2026-12-20T00-00-00-thr_copy_1.jsonl");
        fs::write(
            &rollout,
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"thr_copy_1\",\"cwd\":\"D:/Repo\"}}\n",
        )
        .unwrap();

        // 1. 路径穿越 ID 与空白 cwd 必须被拒
        assert!(delete(&root.join(".codex"), "../evil", "D:/Repo").is_err());
        assert!(delete(&root.join(".codex"), "thr_copy_1", "   ").is_err());
        assert!(rollout.exists());

        // 2. 缺少 meta_cwd 的 rollout 必须 fail-closed 拒绝删除
        let no_cwd_rollout = day_dir.join("rollout-2026-12-20T00-00-01-thr_nocwd.jsonl");
        fs::write(
            &no_cwd_rollout,
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"thr_nocwd\"}}\n",
        )
        .unwrap();
        assert!(delete(&root.join(".codex"), "thr_nocwd", "D:/Repo").is_err());
        assert!(no_cwd_rollout.exists());

        // 3. cwd 不匹配必须被拒且保留原文件
        assert!(delete(&root.join(".codex"), "thr_copy_1", "D:/OtherRepo").is_err());
        assert!(rollout.exists());

        // 4. id + cwd 精确匹配时成功删除
        delete(&root.join(".codex"), "thr_copy_1", "D:\\repo").unwrap();
        assert!(!rollout.exists());

        // 5. 重复删除不存在的会话幂等返回 Ok
        delete(&root.join(".codex"), "thr_copy_1", "D:/Repo").unwrap();

        fs::remove_dir_all(root).unwrap();
    }
}
