//! 项目源码保存。文件授权只跟随已打开的项目，与聊天和代码智能开关无关。
use crate::{
    panel_files::TEXT_WRITES,
    session_layout::{primary_project, project_key},
    storage_preferences::{configuration_lock, read_record},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tauri::Manager;

const DENIED: &str = "文件不在已授权的本地项目内";
const CONFLICT: &str = "文件已变化，未覆盖磁盘内容";
const INVALID: &str = "只允许保存 UTF-8 文本";

fn local_path(name: &str) -> Result<&Path, String> {
    let path = Path::new(name);
    if !path.is_absolute()
        || name.replace('\\', "/").starts_with("//")
        || path.components().any(|c| match c {
            Component::ParentDir => true,
            Component::Normal(n) => n.to_string_lossy().contains(':'),
            _ => false,
        })
    {
        return Err(DENIED.into());
    }
    Ok(path)
}

pub(crate) fn target(data: &Path, project: &str, name: &str) -> Result<PathBuf, String> {
    let entries: BTreeMap<String, Option<String>> =
        read_record(&data.join("configuration/preferences.json"))?;
    let workspace: Value = serde_json::from_str(
        entries
            .get("aaw-desktop/workspace/v1")
            .and_then(Option::as_deref)
            .ok_or(DENIED)?,
    )
    .map_err(|_| DENIED)?;
    let key = project_key(project);
    let matches = |p: &Value| p.as_str().is_some_and(|s| project_key(s) == key);
    if workspace["version"] != 1
        || key.starts_with("//aaw-remote/")
        || workspace["removedProjects"]
            .as_array()
            .ok_or(DENIED)?
            .iter()
            .any(|e| matches(&e["path"]))
        || !(workspace["recent"]
            .as_array()
            .ok_or(DENIED)?
            .iter()
            .any(|e| matches(&e["path"]))
            || workspace["favorites"]
                .as_array()
                .ok_or(DENIED)?
                .iter()
                .any(matches))
    {
        return Err(DENIED.into());
    }
    let primary = primary_project(project);
    let other = workspace["projectFolders"][&key]["relatedPaths"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str);
    let requested = local_path(name)?;
    for folder in std::iter::once(primary.as_ref()).chain(other) {
        let root = local_path(folder)?;
        let Ok(relative) = requested.strip_prefix(root) else {
            continue;
        };
        if relative.as_os_str().is_empty() {
            continue;
        }
        let mut current = root.canonicalize().map_err(|_| DENIED)?;
        for part in relative.components() {
            if part.as_os_str().eq_ignore_ascii_case(".git") {
                return Err(DENIED.into());
            }
            current.push(part);
            let meta = current.symlink_metadata().map_err(|_| CONFLICT)?;
            if meta.is_symlink() {
                return Err(DENIED.into());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err(DENIED.into());
                }
            }
        }
        if !current.is_file() || current.canonicalize().map_err(|_| CONFLICT)? != current {
            return Err(DENIED.into());
        }
        return Ok(current);
    }
    Err(DENIED.into())
}

// 逐块校验编码和基线，避免为两次校验分别创建整份字符串。
fn baseline(path: &Path) -> Result<([u8; 32], fs::Permissions), String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let perms = file.metadata().map_err(|e| e.to_string())?.permissions();
    if perms.readonly() {
        return Err("文件为只读，无法保存".into());
    }
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 32768];
    let mut carry = 0;
    loop {
        let n = file.read(&mut buf[carry..]).map_err(|e| e.to_string())?;
        if n == 0 {
            if carry != 0 {
                return Err(INVALID.into());
            }
            break;
        }
        let end = carry + n;
        if buf[..end].contains(&0) {
            return Err(INVALID.into());
        }
        hasher.update(&buf[carry..end]);
        carry = match std::str::from_utf8(&buf[..end]) {
            Ok(_) => 0,
            Err(e) if e.error_len().is_none() => {
                buf.copy_within(e.valid_up_to()..end, 0);
                end - e.valid_up_to()
            }
            Err(_) => return Err(INVALID.into()),
        };
    }
    Ok((hasher.finalize().into(), perms))
}

fn save(
    data: &Path,
    root: &str,
    path: &str,
    expected: &str,
    contents: &str,
    before_commit: impl FnOnce(),
) -> Result<(), String> {
    if contents.contains('\0') {
        return Err(INVALID.into());
    }
    let _guard = TEXT_WRITES.lock().map_err(|e| e.to_string())?;
    let dest = {
        let _configuration = configuration_lock(data)?;
        target(data, root, path)?
    };
    let (digest, permissions) = baseline(&dest)?;
    // 外部冲突的覆盖确认只更新 expected，任何请求都不能跳过版本比较。
    if digest[..] != Sha256::digest(expected.as_bytes())[..] {
        return Err(CONFLICT.into());
    }
    let mut draft = tempfile::Builder::new()
        .prefix(".aaw-edit-")
        .suffix(".tmp")
        .tempfile_in(dest.parent().ok_or(DENIED)?)
        .map_err(|e| e.to_string())?;
    draft
        .write_all(contents.as_bytes())
        .map_err(|e| e.to_string())?;
    draft
        .as_file()
        .set_permissions(permissions.clone())
        .map_err(|e| e.to_string())?;
    draft.as_file().sync_all().map_err(|e| e.to_string())?;
    before_commit();
    // 覆盖确认仅针对本次保存开始时的版本，写入期间发生的新变化仍需暂停。
    let _configuration = configuration_lock(data)?;
    if target(data, root, path)? != dest || baseline(&dest)? != (digest, permissions) {
        return Err(CONFLICT.into());
    }
    #[cfg(aaw_navigation)]
    let _editing = crate::live_navigation::editing(path, true);
    draft.persist(&dest).map_err(|e| e.error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn panel_save_text(
    window: tauri::Webview,
    root: String,
    path: String,
    expected: String,
    contents: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    let data = crate::storage_location::data_dir(window.app_handle())?;
    tauri::async_runtime::spawn_blocking(move || {
        save(&data, &root, &path, &expected, &contents, || {})
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn workspace(data: &Path, root: &str, removed: bool) {
        let doc = json!({"version":1,"favorites":[],"recent":[{"path":root}],"removedProjects":if removed {json!([{"path":root}])} else {json!([])}});
        crate::storage_preferences::write_record(
            &data.join("configuration/preferences.json"),
            &json!({"aaw-desktop/workspace/v1":doc.to_string()}),
        )
        .unwrap()
    }
    #[test]
    fn save_project_source_requires_current_grant_and_baseline() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let dir = data.join("project");
        fs::create_dir(&dir).unwrap();
        let root = dir.to_str().unwrap();
        let file = dir.join("Test.java");
        let path = file.to_str().unwrap();
        let source = format!("{}中😀\r\n{}", "x".repeat(32767), "y".repeat(2_000_001));
        fs::write(path, &source).unwrap();
        assert!(save(data, root, path, &source, "a", || {}).is_err());
        workspace(data, root, false);
        assert_eq!(
            save(data, root, path, "old", "a", || {}).unwrap_err(),
            CONFLICT
        );
        save(data, root, path, &source, "\u{feff}代码\r\n", || {}).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "\u{feff}代码\r\n");
        assert!(
            save(data, root, path, "\u{feff}代码\r\n", "a", || fs::write(
                path, "external"
            )
            .unwrap())
            .is_err()
        );
        assert!(
            save(data, root, path, "external", "a", || workspace(
                data, root, true
            ))
            .is_err()
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "external");
        assert_eq!(dir.read_dir().unwrap().count(), 1);
    }
    #[test]
    fn reject_outside_deleted_and_binary_targets_even_on_overwrite() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let dir = data.join("project");
        fs::create_dir(&dir).unwrap();
        let root = dir.to_str().unwrap();
        workspace(data, root, false);
        let file = dir.join("src.rs");
        let path = file.to_str().unwrap();
        let outside = data.join("other.rs");
        fs::write(&outside, "outside").unwrap();
        assert!(save(data, root, outside.to_str().unwrap(), "outside", "a", || {}).is_err());
        assert!(
            save(
                data,
                root,
                dir.join("../other.rs").to_str().unwrap(),
                "outside",
                "a",
                || {}
            )
            .is_err()
        );
        assert_eq!(fs::read_to_string(outside).unwrap(), "outside");
        for b in [b"x\0".as_slice(), b"\xff", b"\xc3"] {
            fs::write(path, b).unwrap();
            assert_eq!(save(data, root, path, "", "a", || {}).unwrap_err(), INVALID);
        }
        fs::write(path, "txt").unwrap();
        assert!(
            save(data, root, path, "txt", "a", || fs::remove_file(path)
                .unwrap())
            .is_err()
        );
        assert!(!file.exists());
    }

    #[test]
    fn q106_save_matrix() {
        let tmp=tempfile::tempdir().unwrap();
        let data=tmp.path();
        let dir=data.join("project");
        fs::create_dir(&dir).unwrap();
        let root=dir.to_str().unwrap();
        workspace(data,root,false);
        let file=dir.join("Test.java");
        let path=file.to_str().unwrap();
        let source="\u{feff}一😀\r\n二\n三\r\n";
        let after=source.replace("二","修改");
        fs::write(path,source).unwrap();
        save(data,root,path,source,&after,||{}).unwrap();
        assert_eq!(fs::read(path).unwrap(),after.as_bytes());
        eprintln!("Q106 UTF8 BOM mixed ends and non-BMP exact");
        let result=save(data,root,path,&after,"old",||{
            let mut p=fs::metadata(path).unwrap().permissions();
            p.set_readonly(true);
            fs::set_permissions(path,p).unwrap();
        });
        let mut permissions=fs::metadata(path).unwrap().permissions();
        assert!(permissions.readonly());
        permissions.set_readonly(false);
        fs::set_permissions(path,permissions).unwrap();
        assert!(result.is_err());
        assert_eq!(fs::read(path).unwrap(),after.as_bytes());
        eprintln!("Q106 attribute change refused and bytes intact");
        let nested=dir.join("original");
        let moved=dir.join("moved");
        fs::create_dir(&nested).unwrap();
        let f=nested.join("X.java");
        fs::write(&f,"before").unwrap();
        let mut renamed=false;
        let result=save(data,root,f.to_str().unwrap(),"before","stale",||{
            renamed=fs::rename(&nested,&moved).is_ok();
            if renamed {
                fs::create_dir(&nested).unwrap();
                fs::write(&f,"independent").unwrap();
            } else {fs::write(&f,"changed").unwrap();}
        });
        assert!(result.is_err());
        if renamed {assert_eq!(fs::read_to_string(moved.join("X.java")).unwrap(),"before");}
        assert_eq!(fs::read_to_string(&f).unwrap(),if renamed {"independent"} else {"changed"});
        eprintln!("Q106 parent moved={renamed}, stale save refused");
        let mut unsupported=Vec::new();
        for (encoding,before,end) in [
            ("UTF16LE",vec![255,254,45,78,13,0,10,0],vec![255,254,45,78,65,0,13,0,10,0]),
            ("UTF16BE",vec![254,255,78,45,0,13,0,10],vec![254,255,78,45,0,65,0,13,0,10]),
            ("GB18030",vec![214,208,13,10],vec![214,208,65,13,10])
        ] {
            fs::write(path,&before).unwrap();
            let result=save(data,root,path,"中\r\n","中A\r\n",||{});
            let bytes=fs::read(path).unwrap();
            eprintln!("Q106 encoding={encoding} accepted={} unchanged={}",result.is_ok(),bytes==before);
            if result.is_err(){assert_eq!(bytes,before);unsupported.push(encoding);}
            else {assert_eq!(bytes,end);}
        }
        assert!(unsupported.is_empty(),"unsupported {unsupported:?}");
    }
}
