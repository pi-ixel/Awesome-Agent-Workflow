use super::*;
use std::collections::HashSet;

// Indices refer to the exact preview, never an arbitrary patch from the WebView.
fn partial(patch: &str, selected: &[usize]) -> Result<String, String> {
    let lines = selected.iter().copied().collect::<HashSet<_>>();
    let mut out = String::new();
    let mut hunk = String::new();
    let mut has_change = false;
    let mut seen = 0;
    let mut file_count = 0;
    for (i, line) in patch.split_inclusive('\n').enumerate() {
        if line.starts_with("diff --git ") {
            file_count += 1;
        }
        if line.starts_with("@@ ") {
            if has_change {
                out.push_str(&hunk)
            }
            hunk = line.to_owned();
            has_change = false;
        } else if hunk.is_empty() {
            if line.starts_with("new file")
                || line.starts_with("deleted file")
                || line.starts_with("old mode")
                || line.starts_with("rename ")
                || line.starts_with("GIT binary")
            {
                return Err("该类型变更仅支持整文件提交".into());
            }
            if !line.starts_with("index ") {
                out.push_str(line)
            }
        } else if line.starts_with(['+', '-']) {
            if lines.contains(&i) {
                hunk.push_str(line);
                has_change = true;
                seen += 1
            } else if let Some(text) = line.strip_prefix('-') {
                hunk.push(' ');
                hunk.push_str(text)
            }
        } else if line.starts_with('\\') {
            return Err("缺少末尾换行，请整文件提交".into());
        } else {
            hunk.push_str(line)
        }
    }
    if has_change {
        out.push_str(&hunk)
    }
    if seen == 0 || seen != lines.len() || file_count != 1 {
        return Err("请选择单个文件内的有效变更行".into());
    }
    Ok(out)
}

fn stamp(path: &Path) -> Result<Vec<u8>, String> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Sha256::digest(bytes).to_vec()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

// A fresh read-tree discards every cached stat. Commit would then open and
// hash even unchanged files. A one-tree merge keeps matching index entries
// while resetting unrelated staged changes to HEAD in the private copy.
pub(super) async fn seed_index(
    root: &Path,
    original: &Path,
    index: GitIndex<'_>,
    oid: &str,
) -> Result<(), String> {
    if oid.is_empty() {
        invoke(root, &["read-tree", "--empty"], Some(index)).await?;
    } else {
        if original.try_exists().map_err(|e| e.to_string())? {
            std::fs::copy(original, index.path).map_err(|e| e.to_string())?;
        }
        invoke(root, &["read-tree", "-i", "-m", oid], Some(index)).await?;
    }
    Ok(())
}

pub(super) async fn prepare(
    root: &Path,
    prefix: &str,
    files: Vec<Selection>,
    submit: Option<(String, String, bool)>,
) -> Result<Reply, String> {
    if files.is_empty() {
        return Err("请选择要提交的文件".into());
    }
    if submit.is_some() {
        for ident in ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"] {
            if operation(root, &["var", ident], None).await?.code != 0 {
                return Err(
                    "无法确认 Git 提交身份，请检查此仓库的 user.name 和 user.email 后重试".into(),
                );
            }
        }
    }
    let gitdir = git_directory(
        root,
        &run(root, &["rev-parse", "--git-dir"]).await?,
        "仓库目录",
    )?;
    if [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "index.lock",
    ]
    .iter()
    .any(|name| gitdir.join(name).exists())
    {
        return Err("请先完成当前 Git 操作".into());
    }
    let index = gitdir.join("index");
    let original = stamp(&index)?;
    let branch = head(root).await?;
    let base = operation(root, &["rev-parse", "--verify", "--quiet", "HEAD"], None).await?;
    if !matches!(base.code, 0 | 1) {
        return Err("无法确认 HEAD".into());
    }
    let oid = base.text.trim();
    // A preview must not feed its own workspace/metadata watcher. Both
    // read-tree and add/write-tree write files even with optional locks off.
    let preview = submit.is_none();
    let folder = if preview {
        tempfile::tempdir()
    } else {
        tempfile::tempdir_in(&gitdir)
    }
    .map_err(|e| e.to_string())?;
    let objects = if preview {
        let source = git_directory(
            root,
            &run(root, &["rev-parse", "--git-path", "objects"]).await?,
            "对象库",
        )?;
        let objects = folder.path().join("objects");
        let info = objects.join("info");
        std::fs::create_dir_all(&info).map_err(|e| e.to_string())?;
        let alternate = crate::panel_files::display_path(&source);
        std::fs::write(info.join("alternates"), format!("{alternate}\n"))
            .map_err(|e| e.to_string())?;
        Some(objects)
    } else {
        None
    };
    let isolated = |path| {
        Some(GitIndex {
            path,
            objects: objects.as_deref(),
        })
    };
    let temp = folder.path().join("index");
    seed_index(
        root,
        &index,
        GitIndex {
            path: &temp,
            objects: objects.as_deref(),
        },
        oid,
    )
    .await?;
    let mut paths = HashSet::new();
    let mut work = vec![];
    let mut staged = vec![];
    for f in &files {
        safe_relative(&f.path)?;
        if root.join(&f.path).is_dir() {
            return Err("请选择具体的文件".into());
        }
        if f.path.contains('\\') || !within(&f.path, prefix) || !paths.insert(&f.path) {
            return Err("文件越界或重复选择了同一路径，请分别提交已暂存和工作区内容".into());
        }
        if f.staged {
            staged.push(f.path.as_str())
        } else {
            work.push(f.path.as_str())
        }
    }
    let copy = folder.path().join("staged");
    if !staged.is_empty() {
        // write-tree may update cache-tree extensions, even on a preview.
        std::fs::copy(&index, &copy).map_err(|e| e.to_string())?;
        let tree = invoke(root, &["write-tree"], isolated(&copy)).await?;
        let mut args = vec!["restore", "--staged", "--source", tree.trim(), "--"];
        args.extend(&staged);
        invoke(root, &args, isolated(&temp)).await?;
    }
    if !work.is_empty() {
        let mut diff = vec!["diff", "--cached", "--quiet", "--"];
        diff.extend(&work);
        if operation(root, &diff, None).await?.code != 0 {
            return Err("所选工作区文件已有暂存内容，请先单独提交暂存版本".into());
        }
        let mut add = vec!["add", "-A", "--"];
        add.extend(&work);
        invoke(root, &add, isolated(&temp)).await?;
    }
    let patch = invoke(
        root,
        &[
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
        ],
        isolated(&temp),
    )
    .await?;
    if patch.is_empty() {
        return Err("没有可提交的净变更".into());
    }
    let ordered = invoke(
        root,
        &["diff", "--cached", "--name-only", "-z", "--no-renames"],
        isolated(&temp),
    )
    .await?
    .split_terminator(char::from(0))
    .map(str::to_owned)
    .collect::<Vec<_>>();
    let tree = invoke(root, &["write-tree"], isolated(&temp)).await?;
    let token = digest(&[&branch, oid, &tree, &patch, &format!("{original:x?}")]);
    let Some((expected, message, amend)) = submit else {
        return Ok(Reply {
            paths: ordered,
            text: patch,
            head: oid.to_owned(),
            token,
            ..Reply::default()
        });
    };
    if expected != token || stamp(&index)? != original {
        return Err("预览已过期，请重新预览后再提交".into());
    }
    if message.trim().is_empty() {
        return Err("请填写提交信息".into());
    }
    if files.iter().any(|f| f.lines.is_some()) {
        let mut starts = patch
            .match_indices("diff --git ")
            .filter_map(|(i, _)| (i == 0 || patch.as_bytes()[i - 1] == 10).then_some(i))
            .collect::<Vec<_>>();
        if starts.len() != ordered.len() || files.len() != ordered.len() {
            return Err("文件列表已变化，请重新预览".into());
        }
        starts.push(patch.len());
        let mut chosen = String::new();
        let mut offset = 0;
        let mut reset = vec!["restore", "--staged", "--source", oid, "--"];
        for (name, range) in ordered.iter().zip(starts.windows(2)) {
            let section = &patch[range[0]..range[1]];
            let f = files
                .iter()
                .find(|f| &f.path == name)
                .ok_or("预览文件不匹配")?;
            if let Some(indices) = &f.lines {
                reset.push(name);
                if !indices.is_empty() {
                    let local = indices
                        .iter()
                        .map(|i| i.checked_sub(offset).ok_or("变更行不匹配"))
                        .collect::<Result<Vec<_>, _>>()?;
                    chosen.push_str(&partial(section, &local)?);
                }
            }
            offset += section.lines().count();
        }
        if oid.is_empty() || chosen.is_empty() && files.iter().all(|f| f.lines.is_some()) {
            return Err("请选择有效变更行".into());
        }
        invoke(root, &reset, isolated(&temp)).await?;
        if !chosen.is_empty() {
            let path = folder.path().join("selected.patch");
            std::fs::write(&path, chosen).map_err(|e| e.to_string())?;

            invoke(
                root,
                &[
                    "apply",
                    "--cached",
                    "--recount",
                    "--whitespace=nowarn",
                    &crate::panel_files::display_path(&path),
                ],
                isolated(&temp),
            )
            .await?;
        }
    }
    let mut args = vec!["commit", "-m", message.trim()];
    if amend {
        args.push("--amend")
    }
    if stamp(&index)? != original
        || head(root).await? != branch
        || operation(root, &["rev-parse", "--verify", "--quiet", "HEAD"], None)
            .await?
            .text
            .trim()
            != oid
    {
        return Err("提交基线已变化，请重新预览".into());
    }
    invoke(root, &args, isolated(&temp)).await?;
    // Preserve the original index for staged selections, including unselected lines.
    if !work.is_empty() {
        if stamp(&index)? != original {
            return Err("提交已完成，索引被其他程序修改，请检查暂存区".into());
        }
        let mut reset = vec!["reset", "-q", "HEAD", "--"];
        reset.extend(work);
        run(root, &reset)
            .await
            .map_err(|e| format!("已提交，请检查暂存区。{e}"))?;
    }
    Ok(reply("已提交"))
}
