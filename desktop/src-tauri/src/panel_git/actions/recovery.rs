use super::*;
pub(super) async fn conflict(
    root: &Path,
    prefix: &str,
    path: &str,
    save: Option<(String, String)>,
) -> Result<Reply, String> {
    safe_relative(path)?;
    if !within(path, prefix) {
        return Err("冲突路径不属于当前项目".into());
    }
    let file = root.join(path);
    let metadata = file.symlink_metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file()
        || metadata.len() > 2097152
        || file.canonicalize().map_err(|e| e.to_string())? != file
    {
        return Err("仅支持项目内 2 MiB 以内的普通文本".into());
    }
    let stages = run(root, &["ls-files", "-u", "-z", "--", path]).await?;
    if stages.is_empty() || stages.split_terminator('\0').any(|s| !s.starts_with("100")) {
        return Err("文件冲突状态已变化或类型不支持".into());
    }
    let side = |n: u8| format!(":{n}:{path}");
    let left = run(root, &["show", &side(2)]).await?;
    let right = run(root, &["show", &side(3)]).await?;
    let current = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
    if [&left, &right, &current].iter().any(|s| s.contains('\0')) {
        return Err("无法编辑二进制冲突".into());
    }
    let token = digest(&[path, &stages, &current]);
    if let Some((expected, content)) = save {
        if expected != token {
            return Err("冲突文件已变化，请重新加载".into());
        }
        if content.len() > 2097152 || content.contains('\0') {
            return Err("结果不是有效文本或超长".into());
        }
        let gitdir = git_directory(
            root,
            &run(root, &["rev-parse", "--git-dir"]).await?,
            "Git 目录",
        )?;
        if gitdir.join("index.lock").exists() {
            return Err("索引被锁定".into());
        }
        if std::fs::read(&file).map_err(|e| e.to_string())? != current.as_bytes() {
            return Err("文件已变化".into());
        }
        std::fs::write(file, content).map_err(|e| e.to_string())?;
        run(root, &["add", "--", path])
            .await
            .map_err(|e| format!("结果已写入，标记解决失败：{e}"))?;
        return Ok(reply("已标记解决"));
    }
    Ok(Reply {
        text: serde_json::json!({"left":left,"right":right,"current":current}).to_string(),
        token,
        ..Reply::default()
    })
}

pub(super) async fn stash(root: &Path, step: &str, id: &str) -> Result<Reply, String> {
    let locate = || async {
        let list = run(root, &["stash", "list", "--format=%H"]).await?;
        list.lines()
            .position(|s| s == id)
            .map(|n| format!("stash@{{{n}}}"))
            .ok_or_else(|| "临时保存记录已变化，请刷新".to_string())
    };
    locate().await?;
    match step {
        "preview" => {
            return Ok(reply(
                run(
                    root,
                    &[
                        "stash",
                        "show",
                        "-p",
                        "--include-untracked",
                        "--src-prefix=a/",
                        "--dst-prefix=b/",
                        "--no-ext-diff",
                        "--no-textconv",
                        id,
                    ],
                )
                .await?,
            ));
        }
        "apply" | "pop" => {
            run(root, &["stash", "apply", id]).await?;
        }
        "drop" => {}
        _ => return Err("未知临时保存操作".into()),
    }
    if step != "apply" {
        let entry = locate().await?;
        run(root, &["stash", "drop", &entry]).await?;
    }
    Ok(reply("临时保存操作完成"))
}

pub(super) async fn reset(
    root: &Path,
    mode: &str,
    target: &str,
    backup: bool,
    expected: &str,
) -> Result<Reply, String> {
    valid(target)?;
    let flag = match mode {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "hard" => "--hard",
        _ => return Err("回退方式无效".into()),
    };
    let dir = git_directory(
        root,
        &run(root, &["rev-parse", "--git-dir"]).await?,
        "Git 目录",
    )?;
    if super::super::operation_at(&dir).is_some()
        || dir.join("index.lock").exists()
        || dir.join("sequencer").exists()
    {
        return Err("Git 操作或索引锁尚未释放".into());
    }
    let dest = run(
        root,
        &["rev-parse", "--verify", &format!("{target}^{{commit}}")],
    )
    .await?;
    let dest = dest.trim();
    let branch = head(root).await?;
    let old = run(root, &["rev-parse", "HEAD"]).await?;
    let status = run(root, &["status", "--porcelain=v1", "-uall"]).await?;
    let changes = run(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--binary",
            "HEAD",
            "--",
        ],
    )
    .await?;
    let cached = run(
        root,
        &[
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--binary",
            "--",
        ],
    )
    .await?;
    let token = digest(&[
        &branch,
        &old,
        dest,
        mode,
        if backup { "backup" } else { "no" },
        &status,
        &changes,
        &cached,
    ]);
    if expected.is_empty() {
        let log = run(root, &["log", "--oneline", &format!("{dest}..HEAD"), "--"]).await?;
        let files = run(root, &["diff", "--name-status", dest, "HEAD", "--"]).await?;
        return Ok(Reply {
            token,
            text: format!("{branch} {} → {dest}\n{log}{files}{status}", old.trim()),
            ..Reply::default()
        });
    }
    if expected != token {
        return Err("预览已过期，请重新核对".into());
    }
    let mut note = String::new();
    if mode == "hard" && backup {
        let name = format!(
            "aaw-backup/{}-{}",
            chrono::Utc::now().timestamp_millis(),
            &token[..8]
        );
        run(root, &["branch", &name, old.trim()]).await?;
        note = format!("，备份分支 {name}");
        if !status.is_empty() {
            run(root, &["stash", "push", "--include-untracked", "-m", &name]).await?;
            if !run(root, &["status", "--porcelain=v1", "-uall"])
                .await?
                .is_empty()
            {
                return Err(format!("工作区仍有修改，未回退。已创建备份 {name}"));
            }
            note.push_str("，已临时保存本地修改");
        }
    }
    if run(root, &["rev-parse", "HEAD"]).await? != old || head(root).await? != branch {
        return Err(format!("分支已变化，未回退{note}"));
    }
    run(root, &["reset", flag, dest, "--"])
        .await
        .map_err(|e| format!("{e}{note}"))?;
    Ok(reply(format!("已回退至 {}{note}", &dest[..8])))
}
