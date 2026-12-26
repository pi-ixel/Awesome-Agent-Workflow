//! 编辑器崩溃草稿。宿主只接受工作区和文件，绝不接受草稿文件路径。
use crate::{storage_location::data_dir, storage_preferences::configuration_lock};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, String>;
const UNSAFE: &str = "恢复目录不安全，已停止访问";
const INVALID: &str = "恢复记录版本不兼容或已损坏，已保留原件";
const CHANGED: &str = "恢复草稿已在另一个窗口更新，未覆盖";
const IO: &str = "无法读取或保存恢复草稿，请检查存储位置与权限";

#[derive(Serialize, Deserialize)]
pub(crate) struct Record {
    token: String,
    payload: String,
}
#[derive(Serialize, Deserialize)]
struct Envelope {
    format: u32,
    key: String,
    record: Record,
}

fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn check(path: &Path, directory: bool, private: bool) -> Result<bool> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(IO.into()),
    };
    if link(&meta) || (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
        return Err(UNSAFE.into());
    }
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::MetadataExt;
        if meta.mode() & 0o077 != 0 || (!directory && meta.nlink() != 1) {
            return Err(UNSAFE.into());
        }
    }
    #[cfg(not(unix))]
    let _ = private;
    Ok(true)
}

fn directory(data: &Path, create: bool) -> Result<PathBuf> {
    if !check(data, true, false)? {
        return Err(IO.into());
    }
    let config = data.join("configuration");
    let folder = config.join("editor-recovery-v1");
    for path in [&config, &folder] {
        if !check(path, true, path == &folder)? && create {
            let builder = fs::DirBuilder::new();
            #[cfg(unix)]
            let builder = {
                use std::os::unix::fs::DirBuilderExt;
                let mut builder = builder;
                builder.mode(0o700);
                builder
            };
            builder.create(path).map_err(|_| IO)?;
            if !check(path, true, path == &folder)? {
                return Err(UNSAFE.into());
            }
        }
    }
    Ok(folder)
}

// 所有磁盘键均由授权后的目标生成。绑定工作区，避免同名文件串用恢复记录。
fn key(workspace: &str, target: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    hash.update(workspace.as_bytes());
    hash.update([0]);
    hash.update(target.to_str().ok_or(UNSAFE)?.as_bytes());
    Ok(format!("{:x}", hash.finalize()))
}

#[cfg(windows)]
fn protect(bytes: Vec<u8>) -> Result<Vec<u8>> {
    u32::try_from(bytes.len()).map_err(|_| IO)?;
    crate::tools::native::protect(&bytes).map_err(|_| IO.into())
}
#[cfg(windows)]
fn unprotect(bytes: Vec<u8>) -> Result<Vec<u8>> {
    u32::try_from(bytes.len()).map_err(|_| INVALID)?;
    crate::tools::native::unprotect(&bytes).map_err(|_| INVALID.into())
}
#[cfg(not(windows))]
fn protect(bytes: Vec<u8>) -> Result<Vec<u8>> {
    Ok(bytes)
}
#[cfg(not(windows))]
fn unprotect(bytes: Vec<u8>) -> Result<Vec<u8>> {
    Ok(bytes)
}

fn read(data: &Path, key: &str) -> Result<Option<Record>> {
    let file = directory(data, false)?.join(key);
    if !check(&file, false, true)? {
        return Ok(None);
    }
    let bytes = unprotect(fs::read(file).map_err(|_| IO)?)?;
    let entry: Envelope = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    if entry.format != 1 || entry.key != key || entry.record.token.is_empty() {
        return Err(INVALID.into());
    }
    Ok(Some(entry.record))
}

// 调用者必须持有 configuration_lock。校验和更新都在同一个跨实例锁内。
fn write(
    data: &Path,
    key: &str,
    expected: Option<String>,
    payload: Option<String>,
) -> Result<Option<String>> {
    let current = read(data, key)?;
    if current.as_ref().map(|entry| &entry.token) != expected.as_ref() {
        return Err(CHANGED.into());
    }
    if current.is_none() && payload.is_none() {
        return Ok(None);
    }
    let folder = directory(data, true)?;
    let file = folder.join(key);
    let result = if let Some(payload) = payload {
        let token = uuid::Uuid::new_v4().to_string();
        let entry = Envelope {
            format: 1,
            key: key.to_string(),
            record: Record {
                token: token.clone(),
                payload,
            },
        };
        let data_bytes = protect(serde_json::to_vec(&entry).map_err(|_| IO)?)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&folder).map_err(|_| IO)?;
        tmp.write_all(&data_bytes).map_err(|_| IO)?;
        tmp.as_file().sync_all().map_err(|_| IO)?;
        directory(data, false)?;
        if check(&file, false, true)? != current.is_some() {
            return Err(CHANGED.into());
        }
        if current.is_some() {
            tmp.persist(&file).map_err(|_| IO)?;
        } else {
            tmp.persist_noclobber(&file).map_err(|_| IO)?;
        }
        Some(token)
    } else {
        if !check(&file, false, true)? {
            return Err(CHANGED.into());
        }
        fs::remove_file(file).map_err(|_| IO)?;
        None
    };
    #[cfg(unix)]
    fs::File::open(folder)
        .and_then(|dir| dir.sync_all())
        .map_err(|_| IO)?;
    Ok(result)
}

fn authorized<T>(
    app: tauri::AppHandle,
    workspace: String,
    name: String,
    action: impl FnOnce(&Path, &str) -> Result<T>,
) -> Result<T> {
    let data = data_dir(&app).map_err(|_| IO)?;
    directory(&data, false)?;
    for parent in ["runtime", "runtime/locks"] {
        check(&data.join(parent), true, false)?;
    }
    check(&data.join("runtime/locks/configuration.lock"), false, false)?;
    let _guard = configuration_lock(&data).map_err(|_| IO)?;
    let target = crate::panel_text::target(&data, &workspace, &name)
        .map_err(|_| "文件已移除或未获授权，已保留原恢复记录")?;
    action(&data, &key(&workspace, &target)?)
}

#[tauri::command]
pub(crate) async fn editor_recovery_read(
    app: tauri::AppHandle,
    window: tauri::Webview,
    workspace: String,
    name: String,
) -> Result<Option<Record>> {
    if window.label() != "main" {
        return Err(UNSAFE.into());
    }
    tauri::async_runtime::spawn_blocking(move || authorized(app, workspace, name, read))
        .await
        .map_err(|_| IO)?
}

#[tauri::command]
pub(crate) async fn editor_recovery_write(
    app: tauri::AppHandle,
    window: tauri::Webview,
    workspace: String,
    name: String,
    expected_token: Option<String>,
    payload: Option<String>,
) -> Result<Option<String>> {
    if window.label() != "main" {
        return Err(UNSAFE.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        authorized(app, workspace, name, |data, key| {
            write(data, key, expected_token, payload)
        })
    })
    .await
    .map_err(|_| IO)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_later_version_and_rejects_invalid_envelopes() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let k = key("project", Path::new("src/文件.java")).unwrap();
        assert_ne!(k, key("another", Path::new("src/文件.java")).unwrap());
        assert!(read(data, &k).unwrap().is_none());
        let first = write(data, &k, None, Some("旧".into())).unwrap();
        assert!(write(data, &k, None, Some("冲突".into())).is_err());
        let next = write(data, &k, first.clone(), Some("新内容".into())).unwrap();
        assert!(write(data, &k, first, None).is_err());
        assert_eq!(read(data, &k).unwrap().unwrap().payload, "新内容");
        let file = directory(data, false).unwrap().join(&k);
        #[cfg(windows)]
        assert!(
            !fs::read(&file)
                .unwrap()
                .windows("新内容".len())
                .any(|s| s == "新内容".as_bytes())
        );
        write(data, &k, next, None).unwrap();
        assert!(!file.exists());
        fs::write(&file, b"unknown").unwrap();
        assert!(write(data, &k, None, Some("新".into())).is_err());
        assert_eq!(fs::read(file).unwrap(), b"unknown");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_linked_folder_and_record() {
        use std::os::unix::fs::symlink;
        let data = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let folder = directory(data.path(), true).unwrap();
        symlink(outside.path().join("other"), folder.join("key")).unwrap();
        assert!(read(data.path(), "key").is_err());
        fs::remove_dir_all(&folder).unwrap();
        symlink(outside.path(), folder).unwrap();
        assert!(write(data.path(), "key", None, Some("内容".into())).is_err());
        assert!(!outside.path().join("key").exists());
    }
}
