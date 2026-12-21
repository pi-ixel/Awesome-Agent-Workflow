use super::{absolute, git_directory, resolve, safe_relative, within};
use crate::panel_git_runtime::{GitIndex, operation};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Weak},
};
use tokio::sync::Mutex;

mod cloning;
mod commit;
mod recovery;
mod trees;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    FileChange {
        mode: String,
        path: String,
        reference: String,
        token: String,
    },
    FromCommit {
        mode: String,
        target: String,
        name: String,
        root: String,
    },
    PushUrl {
        remote: String,
        url: String,
    },
    AssistWorkspace {
        release: Option<String>,
    },
    CloneStatus {
        job: String,
        cancel: bool,
    },
    CloneBranches {
        url: String,
    },
    CloneRepo {
        job: Option<String>,
        url: String,
        name: String,
        branch: String,
    },
    Worktrees,
    WorktreeSetup {
        path: String,
        script: String,
        token: String,
    },
    WorktreeInfo {
        path: String,
        size: bool,
    },
    WorktreeTarget {
        root: String,
        branch: String,
    },
    WorktreeAdd {
        #[serde(default)]
        start: String,
        root: String,
        branch: String,
    },
    WorktreeRemove {
        path: String,
    },
    Reset {
        mode: String,
        target: String,
        backup: bool,
        token: String,
    },
    Stashes,
    StashSave {
        message: String,
        untracked: bool,
    },
    Stash {
        step: String,
        id: String,
    },
    Conflict {
        path: String,
    },
    Unresolve { path: String, token: String },
    Resolve {
        path: String,
        token: String,
        content: String,
    },
    Integrate {
        mode: String,
        target: String,
    },
    Resume {
        operation: String,
        step: String,
    },
    Init,
    Remotes,
    RemoteAddress {
        remote: String,
        push: bool,
        step: String,
        url: String,
    },
    SaveRemote {
        remote: String,
        url: String,
        edit: bool,
    },
    RemoveRemote {
        remote: String,
    },
    Fetch {
        remote: String,
        prune: bool,
    },
    Pull {
        remote: String,
        branch: String,
        strategy: String,
        #[serde(default, rename = "noCommit")]
        no_commit: bool,
        #[serde(default, rename = "noVerify")]
        no_verify: bool,
    },
    PreviewPush {
        remote: String,
        branch: String,
    },
    Push {
        remote: String,
        branch: String,
        token: String,
        force: bool,
    },
    Create {
        branch: String,
        start: Option<String>,
    },
    Switch {
        branch: String,
        source: Option<String>,
        carry: String,
    },
    Rename {
        branch: String,
        name: String,
    },
    Delete {
        branch: String,
        #[serde(default)]
        token: String,
    },
    Upstream {
        branch: String,
        upstream: String,
    },
    Compare {
        branch: String,
    },
    Preview {
        files: Vec<Selection>,
    },
    Commit {
        files: Vec<Selection>,
        message: String,
        amend: bool,
        token: String,
    },
}

#[derive(Deserialize)]
pub struct Selection {
    path: String,
    staged: bool,
    lines: Option<Vec<usize>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CommandRecord {
    command: String,
    ms: u64,
    exit_code: i32,
    detail: String,
}

// A request-local trail, never shared between projects or concurrent reads.
tokio::task_local! {
    static TRAIL: std::cell::RefCell<Vec<CommandRecord>>;
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    commands: Vec<CommandRecord>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    paths: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    partial_remotes: Vec<String>,
    text: String,
    token: String,
    head: String,
    remote_oid: String,
    set_upstream: bool,
}
fn reply(text: impl Into<String>) -> Reply {
    Reply {
        text: text.into(),
        ..Reply::default()
    }
}

fn digest(parts: &[&str]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    format!("{:x}", hash.finalize())
}
fn valid(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.starts_with('-')
        || value.contains("..")
        || value.contains("@{")
        || value
            .chars()
            .any(|c| c.is_control() || " ~^:?*[\\:".contains(c))
    {
        Err("无效的分支或远程名称".into())
    } else {
        Ok(())
    }
}
fn url_ok(url: &str) -> Result<(), String> {
    let valid_url = url.starts_with("https://")
        || url.starts_with("ssh://")
        || url.split_once(':').is_some_and(|(host, path)| {
            host.contains('@') && !host.contains('/') && !path.starts_with(':')
        });
    if !valid_url
        || url.starts_with('-')
        || url.contains("::")
        || url.chars().any(char::is_whitespace)
        || url.starts_with("https://") && url.contains('@')
        || url.starts_with("ssh://")
            && url.contains('@')
            && url.split('@').next().unwrap_or("").contains(":")
            && url[6..].split('@').next().unwrap_or("").contains(":")
    {
        return Err("请使用 HTTPS 或 SSH 地址，不要嵌入密码或令牌".into());
    }
    Ok(())
}
async fn invoke(root: &Path, args: &[&str], index: Option<GitIndex<'_>>) -> Result<String, String> {
    let started = std::time::Instant::now();
    let out = operation(root, args, index).await?;
    // Only mutation verbs, never argv, hook text, commit messages or patch content.
    if matches!(
        args[0],
        "push"
            | "pull"
            | "fetch"
            | "commit"
            | "reset"
            | "switch"
            | "rebase"
            | "merge"
            | "revert"
            | "cherry-pick"
            | "restore"
            | "add"
            | "init"
            | "tag"
            | "update-ref"
    ) || matches!(
        args,
        ["branch", "-d" | "-m", ..]
            | ["stash", "push" | "apply" | "pop" | "drop", ..]
            | ["remote", "add" | "remove" | "set-url", ..]
            | ["worktree", "add" | "remove", ..]
    ) {
        let _ = TRAIL.try_with(|trail| {
            let mut trail = trail.borrow_mut();
            if trail.len() < 30 {
                trail.push(CommandRecord {
                    command: format!("git {}", args[0]),
                    ms: started.elapsed().as_millis() as u64,
                    exit_code: out.code,
                    detail: format!(
                        "标准输出 {} 行，诊断输出 {} 行",
                        out.text.lines().count(),
                        out.error.lines().count()
                    ),
                });
            }
        });
    }
    if out.code != 0 {
        let detail = out
            .error
            .lines()
            .filter(|line| {
                !line.contains("://")
                    && !line.contains('@')
                    && !line.to_ascii_lowercase().contains("token")
            })
            .take(4)
            .collect::<Vec<_>>()
            .join("\n");
        return Err(format!(
            "Git {} 失败（{}） {}",
            args[0],
            out.code,
            detail.chars().take(500).collect::<String>()
        ));
    }
    if out.truncated {
        return Err("Git 输出超过 2 MiB，请缩小范围后再试".into());
    }
    Ok(out.text)
}
async fn run(root: &Path, args: &[&str]) -> Result<String, String> {
    invoke(root, args, None).await
}
async fn head(root: &Path) -> Result<String, String> {
    let branch = run(root, &["symbolic-ref", "HEAD"]).await?;
    let name = branch
        .trim()
        .strip_prefix("refs/heads/")
        .ok_or("请先切换到本地分支")?;
    valid(name)?;
    Ok(name.to_owned())
}
// 临时保存前先确认目标。仅在本地分支不存在时使用 --track 创建跟踪分支。
async fn switch_args<'a>(
    root: &Path,
    branch: &'a str,
    remote: &'a str,
    source: Option<&str>,
) -> Result<Vec<&'a str>, String> {
    let short = branch.split_once('/').map_or(branch, |(_, name)| name);
    let exact = format!("refs/heads/{branch}");
    let local = format!("refs/heads/{short}");
    let refs = run(root, &[
        "for-each-ref",
        "--format=%(refname)%09%(upstream)%09%(HEAD)%09%(if)%(worktreepath)%(then)busy%(end)%09%(symref)",
        &exact, remote, &local,
    ]).await?;
    let find = |name: &str| {
        refs.lines()
            .map(|line| line.split('\t').collect::<Vec<_>>())
            .find(|fields| fields[0] == name)
    };
    let exact_row = find(&exact);
    if source.is_none() && exact_row.is_some() && find(remote).is_some() {
        return Err("存在同名本地和远程分支，请在分支列表中选择".into());
    }
    let (name, fields) = if let Some(fields) = exact_row.filter(|_| source != Some("remote")) {
        (branch, fields)
    } else {
        if source == Some("local")
            || short == branch
            || find(remote).is_none_or(|row| row.get(4) != Some(&""))
        {
            return Err("未找到目标分支，请刷新分支列表".into());
        }
        valid(short)?;
        let Some(fields) = find(&local) else {
            return Ok(vec!["switch", "--track", "-c", short, remote]);
        };
        if !fields[1].is_empty() && fields[1] != remote {
            return Err(format!(
                "本地分支 {short} 已跟踪其他分支，请直接选择本地分支或另建分支"
            ));
        }
        (short, fields)
    };
    if fields[2] == "*" {
        return Ok(Vec::new());
    }
    if fields[3] == "busy" {
        return Err(format!(
            "分支 {name} 已在其他工作树中使用，请打开对应工作树"
        ));
    }
    Ok(vec!["switch", "--no-guess", name])
}

async fn push_preview(root: &Path, remote: &str, branch: &str) -> Result<Reply, String> {
    valid(remote)?;
    valid(branch)?;
    let local = head(root).await?;
    // 远程跟踪引用被清理后，上游配置仍可能存在。
    let tracking = run(
        root,
        &[
            "for-each-ref",
            "--format=%(upstream)",
            &format!("refs/heads/{local}"),
        ],
    )
    .await?;
    let oid = run(root, &["rev-parse", "--verify", "HEAD"]).await?;
    let url = run(root, &["remote", "get-url", "--push", "--all", remote]).await?;
    if url.lines().count() != 1 || url.trim().starts_with('-') {
        return Err("请仅配置一个推送地址".into());
    }
    let dest = format!("refs/heads/{branch}");
    let result = run(root, &["ls-remote", "--refs", url.trim(), &dest]).await?;
    let remote_oid = result.split_whitespace().next().unwrap_or("");
    let range = if remote_oid.is_empty() {
        oid.trim().to_owned()
    } else {
        format!("{remote_oid}..{}", oid.trim())
    };
    let mut text = run(
        root,
        &["log", "--format=%h %s", "--name-status", &range, "--"],
    )
    .await
    .map_err(|_| "无法读取远程基线，请先获取远程更新")?;
    if !remote_oid.is_empty() && remote_oid != oid.trim() {
        let reverse = format!("{}..{remote_oid}", oid.trim());
        let lost = run(root, &["log", "--oneline", "--name-status", &reverse, "--"]).await?;
        if !lost.is_empty() {
            text.push_str(&format!(
                "\n强推将移除以下远端独有提交及其变更（原引用 {remote_oid}）\n{lost}"
            ));
        }
    }
    Ok(Reply {
        text,
        token: digest(&[&local, &oid, remote, &url, &dest, remote_oid, &tracking]),
        set_upstream: tracking.trim().is_empty(),
        head: local,
        remote_oid: remote_oid.to_owned(),
        ..Reply::default()
    })
}

async fn lock(root: &Path) -> Result<tokio::sync::OwnedMutexGuard<()>, String> {
    type Locks = HashMap<PathBuf, Weak<Mutex<()>>>;
    static LOCKS: std::sync::LazyLock<Mutex<Locks>> = std::sync::LazyLock::new(Mutex::default);
    let dir = run(root, &["rev-parse", "--git-common-dir"]).await?;
    let key = git_directory(root, &dir, "公共目录")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let mut locks = LOCKS.lock().await;
    locks.retain(|_, v| v.strong_count() > 0);
    let guard = locks.get(&key).and_then(Weak::upgrade).unwrap_or_default();
    locks.insert(key, Arc::downgrade(&guard));
    drop(locks);
    // 写操作遇到冲突就立即返回，避免稍后执行过期请求。
    guard
        .try_lock_owned()
        .map_err(|_| "仓库正在执行另一项 Git 操作，请稍后重试".into())
}
#[tauri::command]
pub async fn panel_git_action(project: String, action: Action) -> Result<Reply, String> {
    TRAIL
        .scope(Default::default(), async move {
            let mut result = execute_action(project, action).await?;
            result.commands = TRAIL.with(|trail| trail.take());
            Ok(result)
        })
        .await
}

async fn remote_heads(parent: &Path, url: &str) -> Result<String, String> {
    let text = run(parent, &["ls-remote", "--heads", "--", url])
        .await
        .map_err(|_| "无法读取远程分支，请检查仓库地址、网络或访问权限".to_owned())?;
    Ok(text
        .lines()
        .filter_map(|line| line.split_once("\trefs/heads/").map(|(_, name)| name))
        .collect::<Vec<_>>()
        .join("\n"))
}

fn pull_flags(
    strategy: &str,
    no_commit: bool,
    no_verify: bool,
) -> Result<Vec<&'static str>, String> {
    let mut args = vec!["--no-edit"];
    match strategy {
        "merge" => args.push("--no-rebase"),
        "rebase" if !no_commit => args.push("--rebase"),
        "ff-only" => args.push("--ff-only"),
        "no-ff" => args.extend(["--no-rebase", "--no-ff"]),
        "squash" => args.extend(["--no-rebase", "--squash"]),
        "default" => {}
        _ => return Err("无效的拉取选项".into()),
    }
    if no_commit {
        args.push("--no-commit");
    }
    if no_verify {
        args.push("--no-verify");
    }
    Ok(args)
}

async fn execute_action(project: String, action: Action) -> Result<Reply, String> {
    if let Action::AssistWorkspace { release } = action {
        static DIRS: std::sync::LazyLock<
            std::sync::Mutex<std::collections::HashMap<String, tempfile::TempDir>>,
        > = std::sync::LazyLock::new(Default::default);
        let mut dirs = DIRS.lock().map_err(|_| "无法访问临时目录")?;
        if let Some(token) = release {
            let dir = dirs.remove(&token).ok_or("临时目录已失效")?;
            drop(dirs);
            dir.close().map_err(|e| e.to_string())?;
            return Ok(reply(""));
        }
        if dirs.len() >= 16 {
            return Err("请等待其他辅助任务完成".into());
        }
        let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        let mut result = reply(dir.path().to_string_lossy());
        result.token = uuid::Uuid::new_v4().to_string();
        dirs.insert(result.token.clone(), dir);
        return Ok(result);
    }
    if let Action::CloneStatus { job, cancel } = action {
        return cloning::status(&project, job, cancel).await;
    }
    if let Action::CloneBranches { url } = action {
        url_ok(&url)?;
        return Ok(reply(remote_heads(&absolute(&project)?, &url).await?));
    }
    if let Action::CloneRepo {
        url,
        name,
        branch,
        job,
    } = action
    {
        url_ok(&url)?;
        let parent = absolute(&project)?;
        if name.is_empty()
            || name.starts_with('-')
            || name.ends_with(['.', ' '])
            || name.contains(['/', '\\', ':'])
            || name.chars().any(char::is_control)
        {
            return Err("无效的目录名".into());
        }
        let target = parent.join(&name);
        if target.symlink_metadata().is_ok() {
            return Err("目标目录已存在".into());
        }
        let mut args = vec!["clone", "--progress"];
        if !branch.is_empty() {
            valid(&branch)?;
            args.extend(["--branch", &branch]);
        }
        args.extend(["--", &url, "repo"]);
        cloning::start(&project, &parent, &target, job, &args).await?;
        return Ok(reply(target.to_string_lossy().trim_start_matches(r"\\?\")));
    }
    if matches!(action, Action::Init) {
        let dir = absolute(&project).map_err(|e| e.to_string())?;
        if resolve(&project).await?.is_some() {
            return Err("当前项目已在仓库中".into());
        }
        run(&dir, &["init"]).await?;
        return Ok(reply("已初始化 Git 仓库"));
    }
    let (root, prefix) = resolve(&project).await?.ok_or("当前项目不是 Git 仓库")?;
    use Action::*;
    // 提交预览使用独立的索引和对象库，写入前会重新校验预览令牌。
    // Automatic reads from one view must not take the shared repository write lock.
    let _guard = match &action {
        Worktrees | WorktreeTarget { .. } | WorktreeInfo { .. } | Stashes | Remotes => None,
        RemoteAddress { step, .. } if matches!(step.as_str(), "list" | "test") => None,
        Stash { step, .. } if step == "preview" => None,
        Compare { .. } | Conflict { .. } | PreviewPush { .. } => None,
        Delete { token, .. } | Reset { token, .. } | FileChange { token, .. }
            if token.is_empty() =>
        {
            None
        }
        Preview { .. } => None,
        _ => Some(lock(&root).await?),
    };
    let preview_tree = matches!(&action, WorktreeTarget { .. });
    let action = if let FromCommit {
        mode,
        target,
        name,
        root: base,
    } = action
    {
        super::history::oid(&target)?;
        if run(&root, &["cat-file", "-t", &target]).await?.trim() != "commit" {
            return Err("请选择提交".into());
        }
        if mode == "detach" {
            run(&root, &["switch", "--detach", &target]).await?;
            return Ok(reply("已检出提交，当前为分离 HEAD"));
        }
        valid(&name)?;
        match mode.as_str() {
            "branch" | "tag" => {
                run(&root, &[&mode, &name, &target]).await?;
                return Ok(reply(if mode == "tag" {
                    "已创建标签"
                } else {
                    "已创建分支"
                }));
            }
            "worktree" => WorktreeAdd {
                start: target,
                root: base,
                branch: name,
            },
            _ => return Err("不支持的提交操作".into()),
        }
    } else {
        action
    };
    match action {
        FileChange {
            mode,
            path,
            reference,
            token,
        } => {
            safe_relative(&path)?;
            let file = if prefix.is_empty() {
                path
            } else {
                format!("{prefix}/{path}")
            };
            let mut args = vec![
                "--literal-pathspecs",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
            ];
            let base = match mode.as_str() {
                "head" => "HEAD".to_string(),
                "commit" => {
                    super::history::oid(&reference)?;
                    reference
                }
                "branch" => {
                    valid(&reference)?;
                    let local = format!("refs/heads/{reference}");
                    if run(&root, &["rev-parse", "--verify", &local]).await.is_ok() {
                        local
                    } else {
                        format!("refs/remotes/{reference}")
                    }
                }
                "discard" => String::new(),
                _ => return Err("未知文件操作".into()),
            };
            if !base.is_empty() {
                args.push(&base);
            }
            args.extend(["--", &file]);
            let patch = run(&root, &args).await?;
            if mode != "discard" || patch.is_empty() {
                return Ok(reply(patch));
            }
            let abs = root.join(&file);
            if !abs.symlink_metadata().is_ok_and(|m| m.is_file())
                || !abs.canonicalize().is_ok_and(|p| p.starts_with(&root))
            {
                return Err("仅支持普通文件".into());
            }
            let index = run(
                &root,
                &["--literal-pathspecs", "ls-files", "--stage", "--", &file],
            )
            .await?;
            if index.lines().count() != 1 || !index.starts_with("100") || !index.contains(" 0\t") {
                return Err("文件未跟踪或存在冲突".into());
            }
            let blob = run(&root, &["hash-object", "--no-filters", "--", &file]).await?;
            let expected = digest(&[&file, &index, &blob, &patch]);
            if token.is_empty() {
                return Ok(Reply {
                    token: expected,
                    ..reply(patch)
                });
            }
            if token != expected {
                return Err("文件已变化，请重新预览".into());
            }
            run(
                &root,
                &["--literal-pathspecs", "restore", "--worktree", "--", &file],
            )
            .await?;
            return Ok(reply("已撤销工作区修改"));
        }
        FromCommit { .. } => unreachable!(),
        AssistWorkspace { .. }
        | CloneBranches { .. }
        | CloneStatus { .. }
        | CloneRepo { .. }
        | Init => unreachable!(),
        WorktreeInfo { path, size } => return trees::info(&root, &path, size).await,
        WorktreeSetup {
            path,
            script,
            token,
        } => return trees::setup(&root, &path, &script, &token).await,
        Worktrees => {
            return Ok(reply(
                run(&root, &["worktree", "list", "--porcelain", "-z"]).await?,
            ));
        }
        WorktreeAdd { .. } | WorktreeTarget { .. } => {
            let (base, branch, start) = match action {
                WorktreeAdd {
                    root,
                    branch,
                    start,
                } => (root, branch, start),
                WorktreeTarget { root, branch } => (root, branch, String::new()),
                _ => unreachable!(),
            };
            let start = if start.is_empty() {
                "HEAD"
            } else {
                valid(&start)?;
                &start
            };
            valid(&branch)?;
            run(&root, &["check-ref-format", "--branch", &branch]).await?;
            let target = format!("refs/heads/{branch}");
            let exists = run(&root, &["for-each-ref", "--format=%(refname)", &target]).await?;
            if exists.lines().any(|name| name == target) {
                return Err("本地分支已存在，请填写新分支名称或打开已有工作树".into());
            }
            let base = if base.is_empty() {
                let path = dirs::data_local_dir()
                    .ok_or("找不到本地数据目录")?
                    .join("AAW/worktrees");
                if preview_tree && !path.exists() {
                    path
                } else {
                    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
                    path.canonicalize().map_err(|e| e.to_string())?
                }
            } else {
                absolute(&base)?
            };
            let common = git_directory(
                &root,
                &run(&root, &["rev-parse", "--git-common-dir"]).await?,
                "公共目录",
            )?;
            let group = base.join(&digest(&[&common.to_string_lossy()])[..16]);
            if !preview_tree && !group.exists() {
                std::fs::create_dir(&group).map_err(|e| e.to_string())?;
            }
            if (group.exists() || !preview_tree)
                && group.canonicalize().map_err(|e| e.to_string())? != group
            {
                return Err("工作树目录不可重定向".into());
            }
            let name: String = branch
                .chars()
                .map(|c| if c.is_alphanumeric() { c } else { '-' })
                .take(40)
                .collect();
            let target = group.join(format!("wt-{}-{}", name, &digest(&[&branch])[..10]));
            if target.symlink_metadata().is_ok() {
                return Err("工作树目录已存在".into());
            }
            let path = target
                .to_str()
                .ok_or("无效路径")?
                .trim_start_matches(r"\\?\");
            if preview_tree {
                return Ok(reply(path));
            }
            run(
                &root,
                &["worktree", "add", "-b", &branch, "--", path, start],
            )
            .await?;
            return Ok(reply(path));
        }
        WorktreeRemove { path } => {
            let tree = trees::registered(&root, &path).await?;
            let git_dir = git_directory(
                &tree,
                &run(&tree, &["rev-parse", "--git-dir"]).await?,
                "工作树 Git 目录",
            )?;
            if super::operation_at(&git_dir).is_some()
                || ["index.lock", "sequencer", "rebase-apply"]
                    .iter()
                    .any(|name| git_dir.join(name).exists())
            {
                return Err("工作树中有未完成的 Git 操作，请先继续或中止".into());
            }
            if tree == root
                || !tree.join(".git").is_file()
                || !run(
                    &tree,
                    &[
                        "status",
                        "--porcelain",
                        "--ignored",
                        "--untracked-files=all",
                    ],
                )
                .await?
                .is_empty()
            {
                return Err("不能移除当前工作树或含本地文件的工作树".into());
            }
            run(&root, &["worktree", "remove", "--", &path]).await?;
            return Ok(reply("已移除工作树"));
        }
        Reset {
            mode,
            target,
            backup,
            token,
        } => return recovery::reset(&root, &mode, &target, backup, &token).await,
        Stashes => {
            return Ok(reply(
                run(&root, &["stash", "list", "--format=%H %ct %gs"]).await?,
            ));
        }
        StashSave { message, untracked } => {
            let mut args = vec!["stash", "push"];
            if untracked {
                args.push("--include-untracked")
            }
            if !message.trim().is_empty() {
                args.extend(["-m", message.trim()])
            }
            return Ok(reply(run(&root, &args).await?));
        }
        Stash { step, id } => return recovery::stash(&root, &step, &id).await,
        Unresolve {path,token} => return recovery::unresolve(&root,&prefix,&path,&token).await,
        Conflict { path } => return recovery::conflict(&root, &prefix, &path, None).await,
        Resolve {
            path,
            token,
            content,
        } => return recovery::conflict(&root, &prefix, &path, Some((token, content))).await,
        Integrate { mode, target } => {
            valid(&target)?;
            let target = run(
                &root,
                &["rev-parse", "--verify", &format!("{target}^{{commit}}")],
            )
            .await?;
            let args = match mode.as_str() {
                "merge" => vec!["merge", "--no-edit", target.trim()],
                "rebase" => vec!["rebase", target.trim()],
                "cherry-pick" => vec!["cherry-pick", target.trim()],
                "revert" => vec!["revert", "--no-edit", target.trim()],
                _ => return Err("不支持的操作".into()),
            };
            run(&root, &args).await?;
        }
        Resume { operation, step } => {
            let dir = git_directory(
                &root,
                &run(&root, &["rev-parse", "--git-dir"]).await?,
                "Git 目录",
            )?;
            if super::operation_at(&dir) != Some(operation.as_str()) {
                return Err("Git 操作已变化，请刷新".into());
            }
            let flag = match step.as_str() {
                "abort" => "--abort",
                "continue" => "--continue",
                "skip" if operation != "merge" => "--skip",
                _ => return Err("不支持此步骤".into()),
            };
            run(&root, &[&operation, flag]).await?;
        }
        PushUrl { remote, url } => {
            valid(&remote)?;
            url_ok(&url)?;
            run(&root, &["remote", "set-url", "--push", &remote, &url]).await?;
            return Ok(reply("已更新推送地址"));
        }
        RemoteAddress {
            remote,
            push,
            step,
            url,
        } => {
            valid(&remote)?;
            let key = format!("remote.{}.{}", remote, if push { "pushurl" } else { "url" });
            let mut args = vec!["remote", "get-url", "--all"];
            if push {
                args.push("--push")
            }
            args.push(&remote);
            let urls = run(&root, &args).await?;
            match step.as_str() {
                "test" => {
                    run(&root, &["ls-remote", "--symref", "--", &remote, "HEAD"]).await?;
                    return Ok(reply("远程连接测试成功"));
                }
                "list" => {
                    return Ok(reply(
                        urls.lines()
                            .map(|u| {
                                if url_ok(u).is_ok() && !u.contains(['?', '#']) {
                                    u
                                } else {
                                    "地址已隐藏"
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("\n"),
                    ));
                }
                "add" => {
                    url_ok(&url)?;
                    if urls.lines().any(|entry| entry == url) {
                        return Err("远程地址已存在".into());
                    }
                    run(&root, &["config", "--local", "--add", &key, &url]).await?;
                }
                "remove" => {
                    url_ok(&url)?;
                    let configured = run(&root, &["config", "--local", "--get-all", &key]).await?;
                    if !configured.lines().any(|s| s == url)
                        || (!push && configured.lines().all(|s| s == url))
                    {
                        return Err("至少保留一个拉取地址，或请刷新地址列表".into());
                    }
                    run(
                        &root,
                        &[
                            "config",
                            "--local",
                            "--fixed-value",
                            "--unset-all",
                            &key,
                            &url,
                        ],
                    )
                    .await?;
                }
                _ => return Err("未知地址操作".into()),
            }
            return Ok(reply("已更新远程地址"));
        }
        Remotes => {
            let list = run(&root, &["remote"]).await?;
            if list.trim().is_empty() {
                return Ok(reply(""));
            }
            // 仅有部分克隆规则的配置不是可拉取、推送的远程仓库。
            let config = run(&root, &["config", "--name-only", "--null", "--list"]).await?;
            let keys = config.split('\0').collect::<std::collections::HashSet<_>>();
            let mut result = reply("");
            let mut names = Vec::new();
            for name in list.lines() {
                let has = |key: &str| keys.contains(format!("remote.{name}.{key}").as_str());
                if !has("url") && !has("pushurl") && (has("promisor") || has("partialclonefilter"))
                {
                    result.partial_remotes.push(
                        if name.contains("://")
                            && (url_ok(name).is_err() || name.contains(['?', '#']))
                        {
                            "地址已隐藏".into()
                        } else {
                            name.to_owned()
                        },
                    );
                } else {
                    names.push(name)
                }
            }
            result.text = names.join("\n");
            return Ok(result);
        }
        SaveRemote { remote, url, edit } => {
            valid(&remote)?;
            url_ok(&url)?;
            let sub = if edit { "set-url" } else { "add" };
            run(&root, &["remote", sub, &remote, &url]).await?;
        }
        RemoveRemote { remote } => {
            valid(&remote)?;
            run(&root, &["remote", "remove", &remote]).await?;
        }
        Fetch { remote, prune } => {
            valid(&remote)?;
            run(&root, &["remote", "get-url", &remote]).await?;
            run(
                &root,
                &[
                    "fetch",
                    if prune { "--prune" } else { "--no-prune" },
                    &remote,
                ],
            )
            .await?;
        }
        Pull {
            remote,
            branch,
            strategy,
            no_commit,
            no_verify,
        } => {
            valid(&remote)?;
            valid(&branch)?;
            run(&root, &["remote", "get-url", &remote]).await?;
            let mut args = vec!["pull"];
            args.extend(pull_flags(&strategy, no_commit, no_verify)?);
            args.extend([remote.as_str(), branch.as_str()]);
            run(&root, &args).await?;
        }
        PreviewPush { remote, branch } => return push_preview(&root, &remote, &branch).await,
        Push {
            remote,
            branch,
            token,
            force,
        } => {
            let preview = push_preview(&root, &remote, &branch).await?;
            if preview.token != token {
                return Err("本地或远程分支已变化，请重新预览".into());
            }
            let dest = format!("refs/heads/{branch}");
            let spec = format!("refs/heads/{}:{dest}", preview.head);
            let lease = format!("--force-with-lease={dest}:{}", preview.remote_oid);
            let mut args = vec!["push"];
            if preview.set_upstream {
                args.push("--set-upstream");
            }
            if force {
                args.push(&lease)
            }
            args.extend([remote.as_str(), spec.as_str()]);
            run(&root, &args).await?;
        }
        Create { branch, start } => {
            valid(&branch)?;
            if let Some(start) = start {
                valid(&start)?;
                if !start.starts_with("refs/heads/") && !start.starts_with("refs/remotes/") {
                    return Err("无效的起始分支".into());
                }
                run(&root, &["branch", &branch, &start]).await?;
            } else {
                run(&root, &["branch", &branch]).await?;
            }
        }
        Switch {
            branch,
            carry,
            source,
        } => {
            valid(&branch)?;
            if !["safe", "smart", "stash"].contains(&carry.as_str()) || branch == "-" {
                return Err("无效的切换参数".into());
            }
            let remote = format!("refs/remotes/{branch}");
            if !matches!(source.as_deref(), None | Some("local" | "remote")) {
                return Err("无效的分支来源".into());
            }
            let args = switch_args(&root, &branch, &remote, source.as_deref()).await?;
            if args.is_empty() {
                return Ok(reply("已在目标分支"));
            }
            let mut saved = None;
            if carry == "stash" || carry == "smart" {
                let before = run(&root, &["stash", "list", "-1", "--format=%H"]).await?;
                run(&root, &["stash", "push", "-u", "-m", "AAW switch"]).await?;
                let after = run(&root, &["stash", "list", "-1", "--format=%H"]).await?;
                if after != before {
                    saved = Some(after)
                }
            }
            if let Err(e) = run(&root, &args).await {
                return Err(if saved.is_some() {
                    format!("{e}；修改已临时保存")
                } else {
                    e
                });
            }
            if let Some(id) = saved.filter(|_| carry == "smart") {
                run(&root, &["stash", "apply", "--index", id.trim()])
                    .await
                    .map_err(|e| format!("切换成功，恢复失败，已保留临时保存记录。{e}"))?;
                return Ok(reply("已切换并恢复修改，临时记录已保留"));
            }
        }
        Rename { branch, name } => {
            valid(&branch)?;
            valid(&name)?;
            if !run(
                &root,
                &[
                    "for-each-ref",
                    "--format=%(worktreepath)",
                    &format!("refs/heads/{branch}"),
                ],
            )
            .await?
            .trim()
            .is_empty()
                && run(&root, &["branch", "--show-current"]).await?.trim() != branch
            {
                return Err("分支正由其他工作树使用".into());
            }
            run(&root, &["branch", "-m", &branch, &name]).await?;
        }
        Delete { branch, token } => {
            valid(&branch)?;
            let reference = format!("refs/heads/{branch}");
            let tip = run(&root, &["rev-parse", "--verify", &reference]).await?;
            let current = run(&root, &["rev-parse", "--verify", "HEAD"]).await?;
            let expected = digest(&[&reference, &tip, &current, &head(&root).await?]);
            if token.is_empty() {
                let range = format!("{}..{}", current.trim(), tip.trim());
                let log = run(&root, &["log", "--oneline", "--name-status", &range, "--"]).await?;
                let impact = if log.is_empty() {
                    "无独有提交"
                } else {
                    &log
                };
                return Ok(Reply {
                    token: expected,
                    text: format!(
                        "删除分支 {branch} · {}\n相对 HEAD 的独有提交与文件\n{impact}\n恢复时可从上述提交重新创建分支",
                        tip.trim()
                    ),
                    ..Reply::default()
                });
            }
            if token != expected {
                return Err("分支预览已过期，请重新核对".into());
            }
            run(&root, &["branch", "-d", &branch]).await?;
        }
        Upstream { branch, upstream } => {
            valid(&branch)?;
            valid(&upstream)?;
            run(&root, &["branch", "--set-upstream-to", &upstream, &branch]).await?;
        }
        Compare { branch } => {
            valid(&branch)?;
            return Ok(reply(
                run(
                    &root,
                    &[
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--no-color",
                        "--raw",
                        "--numstat",
                        "-z",
                        "--no-renames",
                        "HEAD",
                        &branch,
                        "--",
                    ],
                )
                .await?,
            ));
        }
        Preview { files } => return commit::prepare(&root, &prefix, files, None).await,
        Commit {
            files,
            token,
            message,
            amend,
        } => return commit::prepare(&root, &prefix, files, Some((token, message, amend))).await,
    }
    Ok(reply("Git 操作完成"))
}

#[cfg(test)]
mod tests;
