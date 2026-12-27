//! 只读取当前项目主根到已授权文件父目录的规则，不接受调用者指定的规则文件名。
use crate::{
    panel_text::target, session_layout::primary_project, storage_preferences::configuration_lock,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::Path,
};
use tauri::Manager;

const DENIED: &str = "无法安全读取当前项目规则";
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Config,
    Exclusions,
}

#[derive(Serialize)]
pub(crate) struct Rule {
    directory: String,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    file: Option<&'static str>,
}

#[cfg(windows)]
fn open(path: &Path, _parent: Option<&File>, directory: bool) -> io::Result<File> {
    use std::os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
        GetFileInformationByHandle, GetFinalPathNameByHandleW,
    };
    let deny = || io::Error::new(io::ErrorKind::PermissionDenied, DENIED);
    // 上层目录句柄保留到读取完成，不共享删除。规则文件额外拒绝并发写入。
    let file = fs::OpenOptions::new()
        .read(true)
        .share_mode(if directory {
            FILE_SHARE_READ | FILE_SHARE_WRITE
        } else {
            FILE_SHARE_READ
        })
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = file.metadata()?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !(if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        })
    {
        return Err(deny());
    }
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file 持有有效句柄，info 为栈上可写结构。
    if !directory
        && (unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1)
    {
        return Err(deny());
    }
    let mut buf = vec![0u16; 32768];
    // SAFETY: 缓冲区长度与传入 Win32 的 UTF-16 单元数一致。
    let len = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
    } as usize;
    if len == 0
        || len >= buf.len()
        || Path::new(&std::ffi::OsString::from_wide(&buf[..len])) != path
    {
        return Err(deny());
    }
    Ok(file)
}

#[cfg(not(windows))]
fn open(path: &Path, parent: Option<&File>, directory: bool) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, openat};
    use std::os::unix::fs::MetadataExt;
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let flags = if directory {
        flags | OFlags::DIRECTORY
    } else {
        flags
    };
    let deny = || io::Error::new(io::ErrorKind::PermissionDenied, DENIED);
    let fd = match parent {
        Some(dir) => openat(
            dir,
            path.file_name().ok_or_else(deny)?,
            flags,
            Mode::empty(),
        )?,
        None => rustix::fs::open(path, flags, Mode::empty())?,
    };
    let file = File::from(fd);
    let meta = file.metadata()?;
    let current = path.symlink_metadata()?;
    if meta.dev() != current.dev()
        || meta.ino() != current.ino()
        || (!directory && (!meta.is_file() || meta.nlink() != 1))
    {
        return Err(deny());
    }
    Ok(file)
}

// Keep a handle to prevent file ID reuse, without blocking saves during rule reads.
#[cfg(windows)]
fn source_identity(path: &Path, _parent: Option<&File>) -> Result<(File, (u32, u32, u32))> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
        GetFileInformationByHandle,
    };
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| DENIED)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns the handle and info is writable for the duration of the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || info.nNumberOfLinks != 1
        || !file.metadata().map_err(|_| DENIED)?.is_file()
    {
        return Err(DENIED.into());
    }
    Ok((
        file,
        (
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
        ),
    ))
}

#[cfg(not(windows))]
fn source_identity(path: &Path, parent: Option<&File>) -> Result<(File, (u64, u64))> {
    use std::os::unix::fs::MetadataExt;
    let file = open(path, parent, false).map_err(|_| DENIED)?;
    let meta = file.metadata().map_err(|_| DENIED)?;
    Ok((file, (meta.dev(), meta.ino())))
}

fn read_rule(reader: &mut impl Read, check: impl Fn() -> Result<()>) -> Result<String> {
    // Don't reserve based on an untrusted length. Read through to EOF, and
    // recheck permission between chunks without pinning the configuration.
    let mut content = Vec::new();
    let mut chunk = [0; 64 * 1024];
    loop {
        check()?;
        let n = reader.read(&mut chunk).map_err(|_| DENIED)?;
        if n == 0 {
            return String::from_utf8(content).map_err(|_| DENIED.into());
        }
        if chunk[..n].contains(&0) {
            return Err(DENIED.into());
        }
        content.try_reserve(n).map_err(|_| DENIED)?;
        content.extend_from_slice(&chunk[..n]);
    }
}

fn read(data: &Path, project: &str, path: &str, kind: Kind) -> Result<Vec<Rule>> {
    let authorized = || {
        let _lock = configuration_lock(data)?;
        target(data, project, path)
    };
    let dest = authorized()?;
    let verify = || {
        if authorized()? != dest {
            return Err(DENIED.into());
        }
        Ok(())
    };
    let primary = primary_project(project);
    let raw = Path::new(primary.as_ref());
    let rel = Path::new(path).strip_prefix(raw).map_err(|_| DENIED)?;
    let meta = raw.symlink_metadata().map_err(|_| DENIED)?;
    if !meta.is_dir() || meta.is_symlink() {
        return Err(DENIED.into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(DENIED.into());
        }
    }
    let root = raw.canonicalize().map_err(|_| DENIED)?;
    if root.join(rel) != dest {
        return Err(DENIED.into());
    }
    // Check identity, not contents: unsaved edits to an existing file are valid.
    let source = match kind {
        Kind::Config => None,
        Kind::Exclusions => Some(source_identity(&dest, None)?),
    };
    let mut dirs = Vec::<File>::new();
    let mut rules = Vec::new();
    let names: &[&'static str] = match kind {
        Kind::Config => &[".editorconfig"],
        Kind::Exclusions => &[".gitignore", ".aiignore"],
    };
    let mut current = root.clone();
    let mut parts = rel.parent().ok_or(DENIED)?.components();
    loop {
        verify()?;
        let dir = open(&current, dirs.last(), true).map_err(|_| DENIED)?;
        let relative = current
            .strip_prefix(&root)
            .map_err(|_| DENIED)?
            .to_str()
            .ok_or(DENIED)?;
        for &name in names {
            let candidate = current.join(name);
            match candidate.symlink_metadata() {
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Ok(meta) if meta.is_file() && !meta.is_symlink() => {}
                _ => return Err(DENIED.into()),
            }
            let mut file = open(&candidate, Some(&dir), false).map_err(|_| DENIED)?;
            let before = file.metadata().map_err(|_| DENIED)?;
            let content = read_rule(&mut file, verify)?;
            let after = file.metadata().map_err(|_| DENIED)?;
            if before.len() != content.len() as u64
                || after.len() != before.len()
                || before.modified().map_err(|_| DENIED)? != after.modified().map_err(|_| DENIED)?
            {
                return Err(DENIED.into());
            }
            rules.push(Rule {
                directory: relative.replace('\\', "/"),
                content,
                file: matches!(kind, Kind::Exclusions).then_some(name),
            });
        }
        dirs.push(dir);
        let Some(part) = parts.next() else {
            break;
        };
        current.push(part);
    }
    verify()?;
    if let Some((_held, original)) = source {
        let (_current, identity) = source_identity(&dest, dirs.last())?;
        if identity != original {
            return Err(DENIED.into());
        }
    }
    Ok(rules)
}

#[tauri::command]
pub(crate) async fn editor_rules(
    window: tauri::Webview,
    project: String,
    path: String,
    kind: Kind,
) -> Result<Vec<Rule>> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    let data = crate::storage_location::data_dir(window.app_handle())?;
    tauri::async_runtime::spawn_blocking(move || read(&data, &project, &path, kind))
        .await
        .map_err(|_| DENIED)?
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn rules_check_revocation_between_reads_and_keep_utf8_across_chunks() {
        let text = format!("{}中\n[*]\nindent_size=4", "#".repeat(65_535));
        let mut reader = text.as_bytes();
        assert_eq!(read_rule(&mut reader, || Ok(())).unwrap(), text);
        let mut reader = text.as_bytes();
        let revoked = std::cell::Cell::new(false);
        assert!(
            read_rule(&mut reader, || {
                if revoked.replace(true) {
                    Err(DENIED.into())
                } else {
                    Ok(())
                }
            })
            .is_err()
        );
        assert!(!reader.is_empty());
        let mut binary = std::io::repeat(0);
        assert!(read_rule(&mut binary, || Ok(())).is_err());
    }
    fn grant(data: &Path, root: &str, other: &str, removed: bool) {
        let key = crate::session_layout::project_key(root);
        let doc = json!({"version":1,"favorites":[],"recent":[{"path":root}],
            "projectFolders":{(key):{"relatedPaths":[other]}},
            "removedProjects":if removed {json!([{"path":root}])} else {json!([])}});
        crate::storage_preferences::write_record(
            &data.join("configuration/preferences.json"),
            &json!({"aaw-desktop/workspace/v1":doc.to_string()}),
        )
        .unwrap();
    }
    #[test]
    fn editor_rules_main_root_order_and_revocation() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let root = data.join("workspace");
        let other = data.join("related");
        let folder = root.join("src/app");
        fs::create_dir_all(&folder).unwrap();
        fs::create_dir(&other).unwrap();
        let file = folder.join("A.java");
        let outside = other.join("B.java");
        fs::write(&file, "class A{}").unwrap();
        fs::write(&outside, "class B{}").unwrap();
        let project = root.to_str().unwrap();
        let path = file.to_str().unwrap();
        grant(data, project, other.to_str().unwrap(), false);
        assert!(read(data, project, path, Kind::Config).unwrap().is_empty());
        fs::write(root.join(".editorconfig"), "root=true").unwrap();
        fs::write(folder.join(".editorconfig"), "[*]\nindent_size=2").unwrap();
        fs::write(root.join(".gitignore"), "src/**").unwrap();
        fs::write(folder.join(".aiignore"), "A.java").unwrap();
        let rules = read(data, project, path, Kind::Config).unwrap();
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0].directory, "");
        assert_eq!(rules[1].directory, "src/app");
        assert_eq!(rules[1].file, None);
        assert_eq!(rules[1].content, "[*]\nindent_size=2");
        assert!(read(data, project, outside.to_str().unwrap(), Kind::Config).is_err());
        let inner = folder.join(".editorconfig");
        fs::write(&inner, [255u8]).unwrap();
        assert!(read(data, project, path, Kind::Config).is_err());
        fs::remove_file(&inner).unwrap();
        fs::hard_link(&outside, &inner).unwrap();
        assert!(read(data, project, path, Kind::Config).is_err());
        fs::remove_file(&inner).unwrap();
        assert_eq!(read(data, project, path, Kind::Config).unwrap().len(), 1);
        let rules = read(data, project, path, Kind::Exclusions).unwrap();
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0].file, Some(".gitignore"));
        assert_eq!(rules[1].file, Some(".aiignore"));
        assert!(read(data, project, outside.to_str().unwrap(), Kind::Exclusions).is_err());
        // A source replaced after the first check cannot be sent on retry.
        fs::remove_file(&file).unwrap();
        assert!(read(data, project, path, Kind::Exclusions).is_err());
        fs::hard_link(&outside, &file).unwrap();
        assert!(read(data, project, path, Kind::Exclusions).is_err());
        assert!(read(data, project, path, Kind::Config).is_ok());
        fs::remove_file(&file).unwrap();
        fs::write(&file, "class A{}").unwrap();
        assert!(read(data, project, path, Kind::Exclusions).is_ok());
        fs::write(folder.join(".aiignore"), [255u8]).unwrap();
        assert!(read(data, project, path, Kind::Exclusions).is_err());
        fs::write(folder.join(".aiignore"), "A.java").unwrap();
        fs::hard_link(&outside, root.join(".aiignore")).unwrap();
        assert!(read(data, project, path, Kind::Exclusions).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("src/.editorconfig")).unwrap();
            assert!(read(data, project, path, Kind::Config).is_err());
        }
        grant(data, project, other.to_str().unwrap(), true);
        assert!(read(data, project, path, Kind::Config).is_err());
    }
}
