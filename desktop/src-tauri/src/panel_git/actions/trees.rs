use super::*;
pub(super) async fn registered(root: &Path, path: &str) -> Result<PathBuf, String> {
    let tree = absolute(path)?;
    let list = run(root, &["worktree", "list", "--porcelain", "-z"]).await?;
    if !list
        .split("\0\0")
        .filter_map(|row| row.split('\0').next()?.strip_prefix("worktree "))
        .any(|p| absolute(p).ok().as_ref() == Some(&tree))
    {
        return Err("该目录未关联当前仓库".into());
    }
    Ok(tree)
}
fn bytes(tree: PathBuf) -> std::io::Result<u64> {
    let mut pending = vec![tree];
    let mut total = 0;
    while let Some(dir) = pending.pop() {
        for file in std::fs::read_dir(dir)? {
            let file = file?;
            if file.file_name() == ".git" {
                continue;
            }
            let meta = file.metadata()?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    continue;
                }
            }
            if meta.is_file() {
                total += meta.len()
            } else if meta.is_dir() {
                pending.push(file.path())
            }
        }
    }
    Ok(total)
}
pub(super) async fn info(root: &Path, path: &str, size: bool) -> Result<Reply, String> {
    let tree = registered(root, path).await?;
    let status = run(&tree, &["status", "--porcelain=v2", "--branch"]).await?;
    let dirty = status.lines().any(|l| !l.starts_with("# "));
    let mut text = if dirty {
        "有未提交变更"
    } else {
        "工作区干净"
    }
    .to_owned();
    if let Some(count) = status.lines().find_map(|l| l.strip_prefix("# branch.ab +")) {
        text.push_str(&format!(
            " · 未推送 {} 项",
            count.split_whitespace().next().unwrap_or("?")
        ))
    } else {
        text.push_str(" · 未设置上游")
    }
    if size {
        let n = tokio::task::spawn_blocking(move || bytes(tree))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        text.push_str(&format!(" · {n} B"));
    }
    Ok(reply(text))
}

pub(super) async fn setup(
    root: &Path,
    path: &str,
    script: &str,
    token: &str,
) -> Result<Reply, String> {
    use std::{
        io::{Seek, Write},
        process::Stdio,
    };
    let tree = registered(root, path).await?;
    let relative = Path::new(script);
    if !script.ends_with(".sh")
        || !relative
            .components()
            .all(|p| matches!(p, std::path::Component::Normal(_)))
    {
        return Err("请指定工作树内的相对 .sh 文件".into());
    }
    let file = tree
        .join(relative)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !file.starts_with(&tree)
        || !file.is_file()
        || file.metadata().map_err(|e| e.to_string())?.len() > 65536
    {
        return Err("脚本必须位于工作树内且不超过 64 KiB".into());
    }
    let text = std::fs::read_to_string(&file)
        .map_err(|e| e.to_string())?
        .replace("\r\n", "\n");
    let expected = digest(&[&tree.to_string_lossy(), script, &text]);
    if token.is_empty() {
        return Ok(Reply {
            text,
            token: expected,
            ..Default::default()
        });
    }
    if token != expected {
        return Err("脚本已变化，请重新预览并授权".into());
    }
    let mut input = tempfile::tempfile().map_err(|e| e.to_string())?;
    input
        .write_all(text.as_bytes())
        .and_then(|_| input.rewind())
        .map_err(|e| e.to_string())?;
    let mut cmd = crate::panel_git_runtime::clone_command().await?;
    cmd.current_dir(tree)
        .args(["-c", "alias.aaw-setup=!sh -s", "aaw-setup"])
        .stdin(Stdio::from(input))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let status = cmd.status().await.map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("初始化脚本执行失败，工作树已保留".into());
    }
    Ok(reply("初始化完成"))
}
