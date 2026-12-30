//! 收件目录：外部程序运行 `aaw trigger <名称>` 时把事件写在这里（写法见 mailbox.rs）。
//!
//! 不开端口：目录只有当前用户能写，浏览器里的网页也碰不到。AAW 没打开时
//! 事件留在目录里，下次打开再处理。目录存在与否就是这个名称有没有启用。
use std::io;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::mailbox::is_name;
use super::store::Item;

pub fn root() -> io::Result<PathBuf> {
    crate::instance_dir::instance_dir().map(|instance| super::mailbox::root(&instance))
}

/// 目录和启用中的名称保持一致，其余的收走。
pub fn sync(root: &Path, names: &[&str]) -> io::Result<()> {
    if names.is_empty() && !root.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(root)?;
    for entry in std::fs::read_dir(root)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_name(&name) && !names.iter().any(|kept| kept.eq_ignore_ascii_case(&name)) {
            std::fs::remove_dir_all(entry.path())?;
        }
    }
    for name in names.iter().filter(|name| is_name(name)) {
        std::fs::create_dir_all(root.join(name))?;
    }
    Ok(())
}

/// 收件目录里等着的事件，按到达顺序。
pub fn collect(folder: &Path) -> io::Result<Vec<(PathBuf, Option<Item>)>> {
    let mut paths: Vec<_> = std::fs::read_dir(folder)?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    paths.sort();
    paths.truncate(200);
    Ok(paths
        .into_iter()
        .map(|path| {
            let item = std::fs::read(&path).ok().and_then(|bytes| {
                let value: Value = serde_json::from_slice(&bytes).ok()?;
                Some(Item {
                    id: path.file_stem()?.to_str()?.to_owned(),
                    title: value.get("title")?.as_str()?.to_owned(),
                    data: value.get("data").cloned().unwrap_or(Value::Null),
                })
            });
            (path, item)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::mailbox::deliver;
    use super::*;

    #[test]
    fn delivers_only_to_enabled_names() {
        let root = tempfile::tempdir().unwrap();
        assert!(deliver(root.path(), "build", None, "").unwrap_err().contains("没有启用"));
        sync(root.path(), &["build", "deploy"]).unwrap();
        deliver(root.path(), "build", Some("失败"), "日志第一行").unwrap();
        deliver(root.path(), "build", None, r#"{"title":"构建 42","log":"x"}"#).unwrap();
        deliver(root.path(), "build", None, "").unwrap();
        let items: Vec<_> = collect(&root.path().join("build")).unwrap().into_iter().filter_map(|(_, item)| item).collect();
        assert_eq!(items.len(), 3);
        let find = |title: &str| items.iter().find(|item| item.title == title).unwrap();
        assert_eq!(find("失败").data, json!({"text": "日志第一行"}));
        assert_eq!(find("构建 42").data["log"], "x");
        assert_eq!(find("build").data, Value::Null);

        sync(root.path(), &["deploy"]).unwrap();
        assert!(!root.path().join("build").exists() && root.path().join("deploy").exists());
    }

    #[test]
    fn names_cannot_leave_the_inbox() {
        let root = tempfile::tempdir().unwrap();
        for name in ["..", "a/b", "a\\b", "", "名称"] {
            assert!(deliver(root.path(), name, None, "").is_err());
        }
    }
}
