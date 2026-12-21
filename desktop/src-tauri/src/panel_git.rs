//! 右栏 Git 只读查询。参数数组调用，输出有界，仓库根与项目范围分离。
pub mod actions;
pub mod history;
use crate::panel_files::{absolute, display_path};
use crate::panel_git_runtime::{checked, git};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
};
use tokio::io::AsyncReadExt;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<(usize, String)>,
    pub path: String,
    pub old_path: Option<String>,
    pub source: String,
    pub status: String,
    #[serde(default)]
    pub added: u64,
    #[serde(default)]
    pub removed: u64,
    #[serde(default)]
    pub stats_unavailable: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub operation: Option<String>,
    pub repo_root: Option<String>,
    pub branch: String,
    pub changes: Vec<Change>,
    pub watch_paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watch_warning: Option<String>,
    pub upstream: Option<String>,
    pub branch_changes: Vec<Change>,
    pub branch_error: Option<String>,
    pub stats_warning: Option<String>,
}

fn operation_at(dir: &Path) -> Option<&'static str> {
    [
        ("rebase-merge", "rebase"),
        ("rebase-apply/rebasing", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ]
    .into_iter()
    .find_map(|(file, name)| dir.join(file).exists().then_some(name))
}
fn within(path: &str, prefix: &str) -> bool {
    prefix.is_empty() || path == prefix || path.starts_with(&format!("{prefix}/"))
}

fn parse_status(text: &str, prefix: &str) -> Result<Vec<Change>, String> {
    let mut tokens = text.split('\0').filter(|s| !s.is_empty());
    let mut changes = Vec::new();
    while let Some(token) = tokens.next() {
        let bytes = token.as_bytes();
        if bytes.len() < 4 || bytes[2] != b' ' {
            return Err("Git 状态格式不完整".into());
        }
        let x = bytes[0] as char;
        let y = bytes[1] as char;
        let path = token[3..].to_string();
        let old = if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            Some(tokens.next().ok_or("Git 重命名记录不完整")?.to_string())
        } else {
            None
        };
        if !within(&path, prefix) && !old.as_ref().is_some_and(|p| within(p, prefix)) {
            continue;
        }
        let conflict = x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D');
        if conflict {
            changes.push(Change {
                path,
                old_path: old,
                source: "conflict".into(),
                status: "冲突".into(),
                ..Default::default()
            });
            continue;
        }
        if x == '?' {
            changes.push(Change {
                path,
                old_path: None,
                source: "untracked".into(),
                status: "未跟踪".into(),
                ..Default::default()
            });
            continue;
        }
        for (code, source) in [(x, "staged"), (y, "unstaged")] {
            if code == ' ' || code == '!' {
                continue;
            }
            let source_old = if matches!(code, 'R' | 'C') {
                old.clone()
            } else {
                None
            };
            if !within(&path, prefix) && !source_old.as_ref().is_some_and(|p| within(p, prefix)) {
                continue;
            }
            let status = match code {
                'A' => "新增",
                'D' => "删除",
                'R' => "重命名",
                'C' => "复制",
                'T' => "类型变化",
                _ => "修改",
            };
            changes.push(Change {
                path: path.clone(),
                old_path: source_old,
                source: source.into(),
                status: status.into(),
                ..Default::default()
            });
        }
    }
    Ok(changes)
}

async fn resolve(project: &str) -> Result<Option<(PathBuf, String)>, String> {
    let project = absolute(project).map_err(|e| format!("项目路径无效：{e}"))?;
    if !project.is_dir() {
        return Err("项目路径必须指向目录".into());
    }
    let result = git(&project, &["rev-parse", "--show-toplevel"]).await?;
    if result.code != 0 {
        if result
            .error
            .to_ascii_lowercase()
            .contains("not a git repository")
        {
            return Ok(None);
        }
        crate::diagnostics::log(
            "warn",
            "git-native",
            "Git 仓库根目录查询失败",
            serde_json::json!({"cwd": display_path(&project), "gitCommand": "rev-parse --show-toplevel", "code": result.code, "error": result.error.chars().take(2048).collect::<String>()}),
        );
        return Err(format!("Git 仓库根目录查询失败：{}", result.error.trim()));
    }
    if result.truncated {
        return Err("Git 仓库根目录输出超出上限".into());
    }
    let root = git_directory(&project, &result.text, "仓库根目录")?;
    let prefix = project
        .strip_prefix(&root)
        .map_err(|_| "所选项目不在解析出的仓库内")?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(Some((root, prefix)))
}

/// Git metadata paths are relative to the command's cwd, not Desktop's cwd.
/// Keep the public filesystem service's absolute-path requirement unchanged.
fn git_directory(cwd: &Path, text: &str, label: &str) -> Result<PathBuf, String> {
    let value = text.trim();
    if value.is_empty() || value.contains(['\n', '\r', '\0']) || value.starts_with("--") {
        return Err(format!("Git {label}返回了无效的目录路径"));
    }
    let returned = Path::new(value);
    #[cfg(windows)]
    if returned.has_root() && !returned.is_absolute() {
        return Err(format!("Git {label}返回了缺少盘符的路径：{value}"));
    }
    let joined = if returned.is_absolute() {
        returned.to_path_buf()
    } else {
        cwd.join(returned)
    };
    let path =
        absolute(&joined.to_string_lossy()).map_err(|e| format!("Git {label}路径解析失败：{e}"))?;
    if !path.is_dir() {
        return Err(format!("Git {label}未指向目录：{value}"));
    }
    Ok(path)
}

fn metadata_watch_paths(
    project: &Path,
    root: &Path,
    outputs: [(&str, Result<String, String>); 2],
) -> (Vec<String>, Option<String>) {
    let mut paths = vec![display_path(project)];
    let mut warnings = Vec::new();
    for (label, result) in outputs {
        match result.and_then(|text| git_directory(root, &text, label)) {
            Ok(path) => {
                let path = display_path(&path);
                if !paths.contains(&path) {
                    paths.push(path);
                }
            }
            Err(error) => warnings.push(error),
        }
    }
    let warning = (!warnings.is_empty()).then(|| {
        let detail = warnings.join("；");
        crate::diagnostics::log("warn", "git-native", "Git 元数据监听降级",
            serde_json::json!({"project": display_path(project), "repoRoot": display_path(root), "error": detail}));
        format!("Git 元数据监听受限：{detail}；可手动刷新")
    });
    (paths, warning)
}

fn parse_numstat(text: &str, source: &str) -> Result<Vec<Change>, String> {
    let mut records = text.split('\0');
    let mut changes = Vec::new();
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        let mut fields = record.splitn(3, '\t');
        let added = fields.next().ok_or("缺少新增统计")?;
        let removed = fields.next().ok_or("缺少删除统计")?;
        let name = fields.next().ok_or("缺少统计路径")?;
        let number = |s: &str| -> Result<u64, String> {
            if s == "-" {
                Ok(0)
            } else {
                s.parse().map_err(|_| "Git 行数统计无效".into())
            }
        };
        let (path, old_path) = if name.is_empty() {
            let old = records.next().ok_or("重命名统计缺少旧路径")?;
            let new = records.next().ok_or("重命名统计缺少新路径")?;
            if old.is_empty() || new.is_empty() {
                return Err("重命名统计缺少路径".into());
            }
            (new.to_string(), Some(old.to_string()))
        } else {
            (name.to_string(), None)
        };
        let added = number(added)?;
        let removed = number(removed)?;
        changes.push(Change {
            status: if old_path.is_some() {
                "重命名"
            } else if added > 0 && removed == 0 {
                "新增"
            } else if removed > 0 && added == 0 {
                "删除"
            } else {
                "修改"
            }
            .into(),
            path,
            old_path,
            source: source.into(),
            added,
            removed,
            stats_unavailable: false,
            cursor: None,
        });
    }
    Ok(changes)
}

async fn line_stats(
    root: &Path,
    source: &str,
    comparison: Option<&str>,
) -> Result<Vec<Change>, String> {
    let mut args = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--numstat",
        "-z",
        "--find-renames",
    ];
    if source == "staged" {
        args.push("--cached");
    }
    if let Some(value) = comparison {
        args.push(value);
    }
    args.push("--");
    let output = checked(root, &args).await?;
    if output.truncated {
        return Err("Git 行数统计超过 2 MiB 上限".into());
    }
    parse_numstat(&output.text, source)
}

async fn upstream(root: &Path) -> Option<String> {
    git(
        root,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ],
    )
    .await
    .ok()
    .filter(|out| out.code == 0)
    .map(|out| out.text.trim().to_string())
}

fn apply_line_stats(
    changes: &mut [Change],
    staged: Result<Vec<Change>, String>,
    unstaged: Result<Vec<Change>, String>,
) -> Option<String> {
    let mut stats = HashMap::new();
    let mut failed = Vec::new();
    let mut warnings = Vec::new();
    for (source, result) in [("staged", staged), ("unstaged", unstaged)] {
        match result {
            Ok(values) => {
                for c in values {
                    stats.insert((source, c.path), (c.added, c.removed));
                }
            }
            Err(error) => {
                failed.push(source);
                warnings.push(format!(
                    "{source}：{}",
                    error.chars().take(1024).collect::<String>()
                ));
            }
        }
    }
    for change in changes {
        let source = if change.source == "conflict" {
            "unstaged"
        } else {
            &change.source
        };
        change.stats_unavailable = failed.contains(&source);
        if let Some(&(added, removed)) = stats.get(&(source, change.path.clone())) {
            change.added = added;
            change.removed = removed;
        }
    }
    (!warnings.is_empty()).then(|| format!("统计暂不可用：{}", warnings.join("；")))
}

#[derive(Debug, Serialize)]
pub struct Branch {
    occupied: bool,
    worktree: Option<String>,
    tracking: Option<[u64; 2]>,
    name: String,
    remote: bool,
    current: bool,
    upstream: Option<String>,
}

// 一次读取所有本地引用，避免逐分支启动 rev-list。运行器固定 LC_ALL=C。
fn branch_tracking(value: &str) -> Option<[u64; 2]> {
    let mut counts = [0, 0];
    for part in value.split(", ").filter(|part| !part.is_empty()) {
        let (kind, count) = part.split_once(' ')?;
        match kind {
            "ahead" => counts[0] = count.parse().ok()?,
            "behind" => counts[1] = count.parse().ok()?,
            _ => return None,
        }
    }
    Some(counts)
}

#[tauri::command]
pub async fn panel_git_branches(project: String) -> Result<Vec<Branch>, String> {
    static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let _permit = READS.acquire().await.map_err(|err| err.to_string())?;
    let Some((root, _)) = resolve(&project).await? else {
        return Err("当前目录不是 Git 仓库".into());
    };
    let out = checked(
        &root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(symref)%00%(worktreepath)%00%(upstream:track,nobracket)",
            "refs/heads",
            "refs/remotes",
        ],
    )
    .await?;
    let mut branches = Vec::new();
    for line in out.text.lines() {
        let mut fields = line.split('\0');
        let invalid = || "无法解析 Git 分支信息".to_owned();
        let reference = fields.next().ok_or_else(invalid)?;
        let (name, remote) = reference
            .strip_prefix("refs/heads/")
            .map(|name| (name, false))
            .or_else(|| {
                reference
                    .strip_prefix("refs/remotes/")
                    .map(|name| (name, true))
            })
            .ok_or_else(invalid)?;
        let current = fields.next().ok_or_else(invalid)? == "*";
        let upstream = fields.next().ok_or_else(invalid)?;
        if fields.next().ok_or_else(invalid)?.is_empty() {
            let path = fields.next().ok_or_else(invalid)?;
            let worktree = (!current && !path.is_empty()).then(|| path.to_owned());
            let counts = fields.next().ok_or_else(invalid)?;
            branches.push(Branch {
                tracking: (!upstream.is_empty()).then(|| branch_tracking(counts)).flatten(),
                occupied: worktree.is_some(),
                worktree,
                name: name.to_owned(),
                remote,
                current,
                upstream: (!upstream.is_empty()).then(|| upstream.to_owned()),
            });
        }
    }
    Ok(branches)
}

#[tauri::command]
pub async fn panel_git_status(project: String) -> Result<Snapshot, String> {
    let Some((root, prefix)) = resolve(&project).await.map_err(|e| {
        crate::panel_git_runtime::query_failure("repository", Path::new(&project), e)
    })?
    else {
        return Ok(Snapshot {
            operation: None,
            repo_root: None,
            branch: String::new(),
            changes: vec![],
            watch_paths: vec![],
            watch_warning: None,
            upstream: None,
            branch_changes: vec![],
            branch_error: None,
            stats_warning: None,
        });
    };
    let (status, branch, upstream) = tokio::join!(
        checked(
            &root,
            &["status", "--porcelain", "-z", "--untracked-files=all"]
        ),
        checked(&root, &["rev-parse", "--abbrev-ref", "HEAD"]),
        upstream(&root)
    );
    let status = status?;
    if status.truncated {
        return Err("Git 状态超过 2 MiB 上限".into());
    }
    let mut changes = parse_status(&status.text, &prefix)
        .map_err(|e| crate::panel_git_runtime::query_failure("status-parse", &root, e))?;
    let branch = branch
        .map(|r| r.text.trim().to_string())
        .unwrap_or_else(|_| "尚无提交".into());
    let stats_for = |source: &'static str| {
        let changes = &changes;
        let root = &root;
        async move {
            if changes.iter().any(|change| change.source == source) {
                line_stats(root, source, None).await
            } else {
                Ok(Vec::new())
            }
        }
    };
    let (staged, unstaged, git_dir, common_dir) = tokio::join!(
        stats_for("staged"),
        stats_for("unstaged"),
        checked(&root, &["rev-parse", "--git-dir"]),
        checked(&root, &["rev-parse", "--git-common-dir"])
    );
    let stats_warning = apply_line_stats(&mut changes, staged, unstaged);
    if let Some(warning) = &stats_warning {
        crate::diagnostics::log(
            "warn",
            "git-native",
            "Git 行数统计降级，保留状态列表",
            serde_json::json!({"stage":"statistics", "cwd":display_path(&root), "error":warning}),
        );
    }
    let (branch_changes, branch_error) = if let Some(base) = &upstream {
        match line_stats(&root, "branch", Some(&format!("{base}...HEAD"))).await {
            Ok(changes) => (
                changes
                    .into_iter()
                    .filter(|c| {
                        within(&c.path, &prefix)
                            || c.old_path.as_ref().is_some_and(|old| within(old, &prefix))
                    })
                    .collect(),
                None,
            ),
            Err(error) => (vec![], Some(error)),
        }
    } else {
        (vec![], None)
    };
    let metadata_text = |result: Result<crate::panel_git_runtime::Output, String>| {
        result.and_then(|out| {
            if out.truncated {
                Err("Git 元数据输出超出上限".into())
            } else {
                Ok(out.text)
            }
        })
    };
    let operation = git_dir
        .as_ref()
        .ok()
        .and_then(|out| git_directory(&root, &out.text, "Git 目录").ok())
        .and_then(|dir| operation_at(&dir))
        .map(str::to_owned);
    let (watch_paths, watch_warning) = metadata_watch_paths(
        &root.join(&prefix),
        &root,
        [
            ("Git 目录", metadata_text(git_dir)),
            ("Git 公共目录", metadata_text(common_dir)),
        ],
    );
    Ok(Snapshot {
        operation,
        repo_root: Some(display_path(&root)),
        branch,
        changes,
        watch_paths,
        watch_warning,
        upstream,
        branch_changes,
        branch_error,
        stats_warning,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub subject: String,
    pub files: Vec<String>,
}

/// 记录之间用 \x1e、字段之间用 \x1f 隔开，文件名按 -z 以 \0 结尾，都不会出现在内容里。
fn parse_commits(text: &str) -> Vec<Commit> {
    text.split('\u{1e}')
        .filter_map(|entry| {
            let mut fields = entry.splitn(3, '\u{1f}');
            let hash = fields.next()?.trim_matches(['\0', '\n']).to_owned();
            let subject = fields.next()?.to_owned();
            let files = fields
                .next()
                .unwrap_or("")
                .split('\0')
                .map(|file| file.trim_matches('\n'))
                .filter(|file| !file.is_empty())
                .map(str::to_owned)
                .collect();
            (!hash.is_empty()).then_some(Commit {
                hash,
                subject,
                files,
            })
        })
        .collect()
}

/// 某个时间之后当前分支上的提交，新的在前，最多 `limit` 条。不是仓库时为空。
#[tauri::command]
pub async fn panel_git_commits_since(
    project: String,
    since: String,
    limit: usize,
) -> Result<Vec<Commit>, String> {
    let since =
        chrono::DateTime::parse_from_rfc3339(&since).map_err(|e| format!("时间无效：{e}"))?;
    let Some((root, prefix)) = resolve(&project).await? else {
        return Ok(vec![]);
    };
    // Git 认不出带小数的秒。
    let since = format!(
        "--since={}",
        since.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    );
    let count = format!("--max-count={}", limit.clamp(1, 100));
    let scope = if prefix.is_empty() {
        "."
    } else {
        prefix.as_str()
    };
    let output = git(
        &root,
        &[
            "log",
            &since,
            &count,
            "--no-merges",
            "--name-only",
            "-z",
            "--format=%x1e%h%x1f%s%x1f",
            "--",
            scope,
        ],
    )
    .await?;
    // 还没有提交的仓库会失败，等同没有提交。
    Ok(if output.code == 0 {
        parse_commits(&output.text)
    } else {
        vec![]
    })
}

fn safe_relative(path: &str) -> Result<(), String> {
    let path = Path::new(path);
    if path.as_os_str().is_empty()
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("Git 文件必须使用仓库内的相对路径".into());
    }
    Ok(())
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<(usize, String)>,
    pub patch: String,
    pub notice: Option<String>,
    pub before_image: Option<String>,
    pub after_image: Option<String>,
    pub before_content: Option<String>,
    pub after_content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub untracked_lines: Option<usize>,
}

#[tauri::command]
pub async fn panel_git_diff(project: String, change: Change) -> Result<Diff, String> {
    let result = panel_git_diff_inner(project.clone(), change).await;
    result.map_err(|e| crate::panel_git_runtime::query_failure("diff", Path::new(&project), e))
}

async fn panel_git_diff_inner(project: String, change: Change) -> Result<Diff, String> {
    let Some((root, prefix)) = resolve(&project).await? else {
        return Err("当前项目不是 Git 仓库".into());
    };
    safe_relative(&change.path)?;
    if let Some(old) = &change.old_path {
        safe_relative(old)?;
    }
    if !within(&change.path, &prefix)
        && !change.old_path.as_ref().is_some_and(|p| within(p, &prefix))
    {
        return Err("该变更不属于当前项目范围".into());
    }
    if change.source == "conflict" {
        return Ok(Diff {
            patch: String::new(),
            notice: Some("文件存在合并冲突，请查看当前文件；第一版不提供冲突编辑器".into()),
            ..Default::default()
        });
    }
    if change.source == "untracked" {
        let path = root.join(&change.path);
        // 不跟随未跟踪软链接读取仓库外内容。
        let meta = tokio::fs::symlink_metadata(&path)
            .await
            .map_err(|e| e.to_string())?;
        if meta.is_symlink() || !meta.is_file() {
            return Ok(Diff {
                patch: String::new(),
                notice: Some("未跟踪链接或目录，请在文件面板查看".into()),
                ..Default::default()
            });
        }
        let file = tokio::fs::File::open(&path)
            .await
            .map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take(1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|e| e.to_string())?;
        if bytes.len() > 1024 * 1024 {
            return Ok(Diff {
                patch: String::new(),
                notice: Some("未跟踪文件超过 1 MiB 预览上限".into()),
                ..Default::default()
            });
        }
        if let Some(url) = crate::panel_git_runtime::image_url(&bytes) {
            return Ok(Diff {
                after_image: Some(url),
                ..Default::default()
            });
        }
        if bytes.contains(&0) {
            return Ok(Diff {
                patch: String::new(),
                notice: Some("二进制文件无法显示文本差异".into()),
                ..Default::default()
            });
        }
        let content = String::from_utf8(bytes).map_err(|_| "文件不是有效 UTF-8 编码")?;
        let lines: Vec<_> = content.lines().collect();
        return Ok(Diff {
            patch: format!(
                "--- /dev/null\n+++ b/{}\n@@ -0,0 +1,{} @@\n{}",
                change.path,
                lines.len(),
                lines.iter().map(|s| format!("+{s}\n")).collect::<String>()
            ),
            notice: if content.is_empty() {
                Some("新文件为空".into())
            } else {
                None
            },
            untracked_lines: Some(lines.len()),
            before_content: Some(String::new()),
            after_content: Some(content),
            ..Default::default()
        });
    }
    if !["staged", "unstaged", "branch"].contains(&change.source.as_str()) {
        return Err("不支持的差异来源".into());
    }
    let mut args = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--find-renames",
        "--unified=3",
    ];
    if change.source == "staged" {
        args.push("--cached");
    }
    let base = if change.source == "branch" {
        let base = upstream(&root).await.ok_or("当前分支没有跟踪上游")?;
        Some(
            checked(&root, &["merge-base", &base, "HEAD"])
                .await?
                .text
                .trim()
                .to_string(),
        )
    } else {
        None
    };
    if let Some(base) = &base {
        args.push(base);
        args.push("HEAD");
    }
    args.push("--");
    args.push(&change.path);
    if let Some(old) = &change.old_path {
        args.push(old);
    }
    let offset = change.cursor.as_ref().map_or(0, |c| c.0);
    let result = crate::panel_git_runtime::checked_page(&root, &args, Some(offset)).await?;
    if let Some((_, expected)) = &change.cursor {
        if expected != &result.fingerprint || result.text.is_empty() {
            return Err("差异已变化，请刷新后重新查看".into());
        }
    }
    if result.truncated || offset > 0 {
        return Ok(Diff {
            next: result
                .truncated
                .then(|| (offset + result.text.len(), result.fingerprint)),
            patch: result.text,
            notice: Some("差异超过 2 MiB，分块显示原始补丁".into()),
            ..Default::default()
        });
    }
    let notice = if result.text.lines().any(|line| {
        (line.starts_with("Binary files ") && line.ends_with(" differ"))
            || line == "GIT binary patch"
    }) {
        use crate::panel_git_runtime::{image_blob, image_url};
        let old = change.old_path.as_deref().unwrap_or(&change.path);
        let (left, right) = match change.source.as_str() {
            "branch" => (base.as_deref().unwrap_or("HEAD"), Some("HEAD")),
            "staged" => ("HEAD", Some("")),
            _ => ("", None),
        };
        let before_image = image_blob(&root, &format!("{left}:{old}")).await;
        let after_image = if let Some(rev) = right {
            image_blob(&root, &format!("{rev}:{}", change.path)).await
        } else {
            let path = root.join(&change.path);
            if path
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024)
                && path.canonicalize().is_ok_and(|p| p.starts_with(&root))
            {
                let mut buf = Vec::new();
                if let Ok(file) = tokio::fs::File::open(path).await {
                    let mut reader = tokio::io::AsyncReadExt::take(file, 1024 * 1024 + 1);
                    tokio::io::AsyncReadExt::read_to_end(&mut reader, &mut buf)
                        .await
                        .map_err(|e| e.to_string())?;
                }
                image_url(&buf)
            } else {
                None
            }
        };
        if before_image.is_some() || after_image.is_some() {
            return Ok(Diff {
                before_image,
                after_image,
                ..Default::default()
            });
        }
        Some("二进制文件无法显示文本差异".into())
    } else if result.text.is_empty() {
        Some("Git 未返回可显示的文本差异".into())
    } else {
        None
    };
    let (before_content, after_content) = if notice.is_some() {
        (None, None)
    } else if let Some((before, after)) = complete_file_patch(&result.text) {
        (Some(before), Some(after))
    } else {
        full_contents(&root, &change, base.as_deref())
            .await
            .unwrap_or((None, None))
    };
    Ok(Diff {
        patch: result.text,
        notice,
        before_content,
        after_content,
        ..Default::default()
    })
}

// For a regular file added or deleted in full, the patch already contains
// the complete blob. Check the actual patch, never the earlier status snapshot.
fn complete_file_patch(patch: &str) -> Option<(String, String)> {
    let (meta, hunk) = patch.split_once("\n@@ ")?;
    let deleted = meta.lines().any(|s| s.starts_with("deleted file mode 100"));
    if !deleted && !meta.lines().any(|s| s.starts_with("new file mode 100")) {
        return None;
    }
    let (range, body) = hunk.split_once(" @@\n")?;
    let (suffix, prefix) = if deleted {
        (range.strip_prefix("-1")?.strip_suffix(" +0,0")?, '-')
    } else {
        (range.strip_prefix("-0,0 +1")?, '+')
    };
    let count = if suffix.is_empty() {
        1
    } else {
        suffix.strip_prefix(',')?.parse::<usize>().ok()?
    };
    if count == 0 || body.contains('\0') || !body.ends_with('\n') {
        return None;
    }
    let mut lines = body.split_inclusive('\n');
    let mut text = String::new();
    for _ in 0..count {
        text.push_str(lines.next()?.strip_prefix(prefix)?);
        if text.len() > 1024 * 1024 {
            return None;
        }
    }
    if let Some(last) = lines.next() {
        if last != "\\ No newline at end of file\n" || lines.next().is_some() {
            return None;
        }
        text.pop();
    }
    Some(if deleted {
        (text, String::new())
    } else {
        (String::new(), text)
    })
}

// Read the usual (existing) blob in one command. Only probe for absence on
// failure; an unreadable object must not be displayed as an empty file.
async fn blob(root: &Path, revision: &str, path: &str) -> Result<String, String> {
    let result = git(root, &["show", &format!("{revision}:{path}")]).await?;
    if result.code != 0 {
        if revision == "HEAD" && git(root, &["rev-parse", "--verify", "HEAD"]).await?.code != 0 {
            return Ok(String::new());
        }
        let entries = if revision.is_empty() {
            checked(root, &["ls-files", "-s", "-z", "--", path]).await?
        } else {
            checked(root, &["ls-tree", "-z", revision, "--", path]).await?
        };
        if entries.text.is_empty() && !entries.truncated {
            return Ok(String::new());
        }
        return Err(result.error);
    }
    if result.truncated || result.text.len() > 1024 * 1024 || result.text.contains('\0') {
        return Err("全文超限或非文本".into());
    }
    Ok(result.text)
}

async fn full_contents(
    root: &Path,
    change: &Change,
    base: Option<&str>,
) -> Result<(Option<String>, Option<String>), String> {
    let old = change.old_path.as_deref().unwrap_or(&change.path);
    let (before, after) = if change.source == "branch" {
        let base = base.ok_or("缺少比较基线")?;
        tokio::try_join!(blob(root, base, old), blob(root, "HEAD", &change.path))?
    } else if change.source == "staged" {
        tokio::try_join!(blob(root, "HEAD", old), blob(root, "", &change.path))?
    } else {
        let before = blob(root, "", old).await?;
        let path = root.join(&change.path);
        let after = match tokio::fs::symlink_metadata(&path).await {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(error.to_string()),
            Ok(meta) => {
                if !meta.is_file() || meta.len() > 1024 * 1024 {
                    return Err("文件不适合全文读取".into());
                }
                let file = tokio::fs::File::open(path)
                    .await
                    .map_err(|e| e.to_string())?;
                let mut bytes = Vec::new();
                file.take(1024 * 1024 + 1)
                    .read_to_end(&mut bytes)
                    .await
                    .map_err(|e| e.to_string())?;
                if bytes.len() > 1024 * 1024 || bytes.contains(&0) {
                    return Err("全文超限或非文本".into());
                }
                String::from_utf8(bytes).map_err(|_| "文件不是 UTF-8")?
            }
        };
        (before, after)
    };
    Ok((Some(before), Some(after)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn complete_patch_preserves_content_and_rejects_partial_or_ambiguous_hunks() {
        let deleted = "diff --git a/f b/f\ndeleted file mode 100644\n--- a/f\n+++ /dev/null\n@@ -1,2 +0,0 @@\n";
        let body = format!("{deleted}--- header\r\n-中文\n\\ No newline at end of file\n");
        assert_eq!(
            complete_file_patch(&body),
            Some(("-- header\r\n中文".into(), String::new()))
        );
        assert_eq!(
            complete_file_patch("new file mode 100755\n@@ -0,0 +1 @@\n++line\n"),
            Some((String::new(), "+line\n".into()))
        );
        for patch in [
            format!("{deleted}-short\n"),
            format!("{deleted}-a\n-b\n-c\n"),
            format!("{deleted}-a\n-b\n@@ -1 +2 @@\n"),
            format!("{deleted}-a\n-b\0\n"),
            format!("{deleted}-a\n-b"),
            "diff --git a/f b/f\n@@ -1 +0,0 @@\n-del\n".into(),
        ] {
            assert!(complete_file_patch(&patch).is_none());
        }
    }

    #[tokio::test]
    async fn statistics_failure_preserves_status_and_diff_fails_independently() {
        let base =
            std::env::temp_dir().join(format!("aaw-git-stat-failure-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        checked(&base, &["init"]).await.unwrap();
        checked(&base, &["config", "user.email", "test@example.com"])
            .await
            .unwrap();
        checked(&base, &["config", "user.name", "Test"])
            .await
            .unwrap();
        std::fs::write(base.join("tracked.txt"), "before\n").unwrap();
        checked(&base, &["add", "."]).await.unwrap();
        checked(&base, &["commit", "-m", "initial"]).await.unwrap();
        std::fs::write(base.join("tracked.txt"), "after\n").unwrap();
        // Status only needs the index/tree metadata; text statistics need the
        // original blob. Temporarily remove it in this isolated test repo.
        let oid = checked(&base, &["rev-parse", "HEAD:tracked.txt"])
            .await
            .unwrap()
            .text
            .trim()
            .to_owned();
        assert!(oid.len() == 40 && oid.bytes().all(|b| b.is_ascii_hexdigit()));
        let object = base.join(".git/objects").join(&oid[..2]).join(&oid[2..]);
        let original = std::fs::read(&object).unwrap();
        std::fs::remove_file(&object).unwrap();
        let project = display_path(&base);
        let snapshot = panel_git_status(project.clone()).await.unwrap();
        assert!(snapshot.stats_warning.is_some());
        let change = snapshot
            .changes
            .iter()
            .find(|c| c.path == "tracked.txt")
            .unwrap();
        assert!(change.stats_unavailable);
        assert!(panel_git_diff(project.clone(), change.clone())
            .await
            .is_err());
        std::fs::write(&object, original).unwrap();
        let recovered = panel_git_status(project).await.unwrap();
        assert!(recovered.stats_warning.is_none());
        let change = recovered
            .changes
            .iter()
            .find(|c| c.path == "tracked.txt")
            .unwrap();
        assert!(!change.stats_unavailable);
        assert_eq!((change.added, change.removed), (1, 1));
    }

    #[tokio::test]
    async fn lists_commits_since_with_files() {
        let base = std::env::temp_dir().join(format!("aaw-git-since-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        checked(&base, &["init"]).await.unwrap();
        checked(&base, &["config", "user.email", "test@example.com"])
            .await
            .unwrap();
        checked(&base, &["config", "user.name", "Test"])
            .await
            .unwrap();
        let project = display_path(&base);
        assert!(panel_git_branches(project.clone())
            .await
            .unwrap()
            .is_empty());
        let long_ago = "2000-01-01T00:00:00Z".to_owned();
        assert!(
            panel_git_commits_since(project.clone(), long_ago.clone(), 5)
                .await
                .unwrap()
                .is_empty()
        );
        std::fs::write(base.join("登录 页.ts"), "a").unwrap();
        std::fs::write(base.join("b.ts"), "b").unwrap();
        checked(&base, &["add", "."]).await.unwrap();
        checked(&base, &["commit", "-m", "修登录页"]).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(2100)).await;
        checked(&base, &["branch", "topic/登录"]).await.unwrap();
        checked(&base, &["update-ref", "refs/remotes/origin/demo", "HEAD"])
            .await
            .unwrap();
        let branches = panel_git_branches(project.clone()).await.unwrap();
        assert_eq!(branches.iter().filter(|b| b.current).count(), 1);
        assert!(branches.iter().any(|b| b.remote && b.name == "origin/demo"));
        assert!(branches.iter().any(|b| !b.remote && b.name == "topic/登录"));
        checked(&base, &["branch", "--set-upstream-to=topic/登录"])
            .await
            .unwrap();
        let between = (chrono::Utc::now() - chrono::Duration::milliseconds(500)).to_rfc3339();
        std::fs::write(base.join("b.ts"), "c").unwrap();
        checked(&base, &["commit", "-am", "再改 b"]).await.unwrap();
        checked(&base, &["branch", "--track", "second", "topic/登录"]).await.unwrap();
        checked(&base, &["branch", "-f", "second", "HEAD"]).await.unwrap();
        let tracked = panel_git_branches(project.clone()).await.unwrap();
        assert_eq!(tracked.iter().find(|b| b.name == "second").unwrap().tracking, Some([1, 0]));
        assert_eq!(tracked.iter().find(|b| b.current).unwrap().tracking, Some([1, 0]));
        let commits = panel_git_commits_since(project.clone(), long_ago, 5)
            .await
            .unwrap();
        assert_eq!(
            commits
                .iter()
                .map(|c| c.subject.as_str())
                .collect::<Vec<_>>(),
            ["再改 b", "修登录页"]
        );
        assert_eq!(commits[0].files, ["b.ts"]);
        assert_eq!(commits[1].files, ["b.ts", "登录 页.ts"]);
        let recent = panel_git_commits_since(project, between, 5).await.unwrap();
        assert_eq!(
            recent
                .iter()
                .map(|c| c.subject.as_str())
                .collect::<Vec<_>>(),
            ["再改 b"]
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn statistics_sources_degrade_independently() {
        let mut changes = parse_status("MM same.txt\0?? new.txt\0", "").unwrap();
        let warning = apply_line_stats(
            &mut changes,
            Err("bad staged stats".into()),
            Ok(vec![Change {
                path: "same.txt".into(),
                added: 7,
                removed: 2,
                ..Default::default()
            }]),
        );
        assert!(warning.unwrap().contains("bad staged stats"));
        assert!(changes[0].stats_unavailable);
        assert!(!changes[1].stats_unavailable);
        assert_eq!((changes[1].added, changes[1].removed), (7, 2));
        assert!(!changes[2].stats_unavailable);
    }

    #[test]
    fn metadata_paths_resolve_against_git_cwd_and_degrade_independently() {
        let base = std::env::temp_dir().join(format!("aaw-git-paths-{}", std::process::id()));
        let project = base.join("中文 project");
        std::fs::create_dir_all(project.join(".git")).unwrap();
        let project = project.canonicalize().unwrap();
        let metadata = project.join(".git").canonicalize().unwrap();
        assert_eq!(
            git_directory(&project, ".git\n", "Git 目录").unwrap(),
            metadata
        );
        assert_eq!(
            git_directory(&project, &display_path(&metadata), "Git 目录").unwrap(),
            metadata
        );
        assert!(git_directory(&project, "--path-format=absolute\n.git", "Git 目录").is_err());
        let (paths, warning) = metadata_watch_paths(
            &project,
            &project,
            [
                ("Git 目录", Ok(".git".into())),
                ("Git 公共目录", Err("模拟旧版命令失败".into())),
            ],
        );
        assert_eq!(paths, vec![display_path(&project), display_path(&metadata)]);
        assert!(warning.unwrap().contains("模拟旧版命令失败"));
        let (paths, warning) = metadata_watch_paths(
            &project,
            &project,
            [
                ("Git 目录", Ok(".git".into())),
                ("Git 公共目录", Ok("./.git".into())),
            ],
        );
        assert_eq!(paths.len(), 2);
        assert!(warning.is_none());
        assert!(base.starts_with(std::env::temp_dir()));
        std::fs::remove_dir_all(base).unwrap();
    }

    #[tokio::test]
    async fn legacy_git_worktree_metadata_and_project_validation() {
        let base = std::env::temp_dir().join(format!("aaw-git-worktree-{}", std::process::id()));
        let repo = base.join("中文 repo");
        let linked = base.join("linked project");
        std::fs::create_dir_all(repo.join("app")).unwrap();
        checked(&repo, &["init"]).await.unwrap();
        checked(&repo, &["config", "user.name", "Panel Test"])
            .await
            .unwrap();
        checked(&repo, &["config", "user.email", "panel@example.invalid"])
            .await
            .unwrap();
        checked(&repo, &["config", "core.autocrlf", "false"])
            .await
            .unwrap();
        std::fs::write(repo.join("app/中文.txt"), "before\n").unwrap();
        checked(&repo, &["add", "."]).await.unwrap();
        checked(&repo, &["commit", "-m", "fixture"]).await.unwrap();
        checked(
            &repo,
            &["worktree", "add", "--detach", &display_path(&linked)],
        )
        .await
        .unwrap();
        std::fs::write(linked.join("app/中文.txt"), "after\nadded\n").unwrap();
        let project = display_path(&linked.join("app"));
        let snapshot = panel_git_status(project.clone()).await.unwrap();
        assert!(
            snapshot.watch_warning.is_none(),
            "{:?}",
            snapshot.watch_warning
        );
        assert_eq!(snapshot.changes.len(), 1);
        assert_eq!(
            (snapshot.changes[0].added, snapshot.changes[0].removed),
            (2, 1)
        );
        let git_dir = checked(&linked, &["rev-parse", "--git-dir"]).await.unwrap();
        let common_dir = checked(&linked, &["rev-parse", "--git-common-dir"])
            .await
            .unwrap();
        for value in [git_dir.text, common_dir.text] {
            let path = git_directory(&linked, &value, "metadata").unwrap();
            assert!(snapshot.watch_paths.contains(&display_path(&path)));
        }
        assert_eq!(snapshot.watch_paths.len(), 3);
        let diff = panel_git_diff(project, snapshot.changes[0].clone())
            .await
            .unwrap();
        assert_eq!(diff.before_content.as_deref(), Some("before\n"));
        assert_eq!(diff.after_content.as_deref(), Some("after\nadded\n"));
        std::fs::remove_file(linked.join("app/中文.txt")).unwrap();
        // The status used for the request still describes a modification.
        let deletion = panel_git_diff(
            display_path(&linked.join("app")),
            snapshot.changes[0].clone(),
        )
        .await
        .unwrap();
        assert!(complete_file_patch(&deletion.patch).is_some());
        assert_eq!(deletion.before_content.as_deref(), Some("before\n"));
        assert_eq!(deletion.after_content.as_deref(), Some(""));
        let non_repo = base.join("not a repo");
        std::fs::create_dir_all(&non_repo).unwrap();
        assert!(panel_git_status(display_path(&non_repo))
            .await
            .unwrap()
            .repo_root
            .is_none());
        assert!(panel_git_status("relative/project".into())
            .await
            .unwrap_err()
            .contains("项目路径无效"));
        assert!(base.starts_with(std::env::temp_dir()));
        std::fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn scoped_status_keeps_cross_boundary_renames_and_both_sources() {
        let changes = parse_status(" M other/no.txt\0MM app/中文 name.ts\0R  other/new.ts\0app/old.ts\0?? app/empty\0UU app/conflict\0", "app").unwrap();
        assert_eq!(changes.len(), 5);
        assert_eq!(changes[0].source, "staged");
        assert_eq!(changes[1].source, "unstaged");
        assert_eq!(changes[2].old_path.as_deref(), Some("app/old.ts"));
        assert_eq!(changes[4].source, "conflict");
        assert!(!within("application/file", "app"));
        let moved_out = parse_status("RM other/new.txt\0app/old.txt\0", "app").unwrap();
        assert_eq!(moved_out.len(), 1);
        assert_eq!(moved_out[0].source, "staged");
        assert!(safe_relative("../outside").is_err());
    }

    #[tokio::test]
    async fn real_repository_handles_subdirectory_unborn_rename_and_binary() {
        let base = std::env::temp_dir().join(format!(
            "aaw-panel-git-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(base.join("app")).unwrap();
        std::fs::create_dir_all(base.join("other")).unwrap();
        checked(&base, &["init"]).await.unwrap();
        checked(&base, &["config", "user.name", "Panel Test"])
            .await
            .unwrap();
        checked(&base, &["config", "user.email", "panel@example.invalid"])
            .await
            .unwrap();
        let project = display_path(&base.join("app"));
        std::fs::write(base.join("app/中文 name.txt"), "before\n").unwrap();
        std::fs::write(base.join("other/hidden.txt"), "other\n").unwrap();
        std::fs::write(base.join("app/empty.txt"), "").unwrap();
        let initial = panel_git_status(project.clone()).await.unwrap();
        assert_eq!(initial.changes.len(), 2);
        assert!(initial
            .changes
            .iter()
            .all(|change| change.source == "untracked"));
        assert!(initial.upstream.is_none());
        checked(&base, &["add", "."]).await.unwrap();
        let staged = panel_git_status(project.clone()).await.unwrap();
        assert!(staged
            .changes
            .iter()
            .all(|change| change.source == "staged"));
        let initial_diff = panel_git_diff(
            project.clone(),
            staged
                .changes
                .iter()
                .find(|c| c.path.ends_with("name.txt"))
                .unwrap()
                .clone(),
        )
        .await
        .unwrap();
        assert!(initial_diff.patch.contains("+before"));
        assert_eq!(initial_diff.before_content.as_deref(), Some(""));
        assert_eq!(initial_diff.after_content.as_deref(), Some("before\n"));
        checked(&base, &["commit", "-m", "fixture"]).await.unwrap();
        checked(&base, &["mv", "app/中文 name.txt", "other/moved.txt"])
            .await
            .unwrap();
        std::fs::write(base.join("app/binary.dat"), [0, 255, 1]).unwrap();
        let updated = panel_git_status(project.clone()).await.unwrap();
        let renamed = updated
            .changes
            .iter()
            .find(|c| c.status == "重命名")
            .unwrap()
            .clone();
        assert_eq!(renamed.old_path.as_deref(), Some("app/中文 name.txt"));
        assert!(panel_git_diff(project.clone(), renamed)
            .await
            .unwrap()
            .patch
            .contains("rename"));
        let binary = updated
            .changes
            .into_iter()
            .find(|c| c.path.ends_with("binary.dat"))
            .unwrap();
        assert!(panel_git_diff(project, binary)
            .await
            .unwrap()
            .notice
            .unwrap()
            .contains("二进制"));
        // 仅清理本测试创建的独立临时仓库。
        assert!(base.starts_with(std::env::temp_dir()));
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn numstat_handles_binary_rename_and_tabs_in_names() {
        let changes = parse_numstat(
            "12\t3\t中文\tname.txt\0-\t-\tpicture.png\00\t0\t\0old.txt\0new.txt\0",
            "branch",
        )
        .unwrap();
        assert_eq!(changes.len(), 3);
        assert_eq!((changes[0].added, changes[0].removed), (12, 3));
        assert_eq!(changes[0].path, "中文\tname.txt");
        assert_eq!(changes[1].added, 0);
        assert_eq!(changes[2].old_path.as_deref(), Some("old.txt"));
        assert_eq!(changes[2].path, "new.txt");
        assert!(parse_numstat("1\t2\t\0old\0", "staged").is_err());
    }

    #[tokio::test]
    async fn staged_worktree_and_diverged_branch_use_separate_baselines() {
        let base = std::env::temp_dir().join(format!(
            "aaw-panel-stats-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&base).unwrap();
        checked(&base, &["init"]).await.unwrap();
        checked(&base, &["symbolic-ref", "HEAD", "refs/heads/main"])
            .await
            .unwrap();
        checked(&base, &["config", "user.name", "Panel Test"])
            .await
            .unwrap();
        checked(&base, &["config", "user.email", "panel@example.invalid"])
            .await
            .unwrap();
        checked(&base, &["config", "core.autocrlf", "false"])
            .await
            .unwrap();
        std::fs::write(base.join("file.txt"), "base\n").unwrap();
        checked(&base, &["add", "."]).await.unwrap();
        checked(&base, &["commit", "-m", "base"]).await.unwrap();
        checked(&base, &["branch", "tracking"]).await.unwrap();
        checked(&base, &["branch", "--set-upstream-to=tracking"])
            .await
            .unwrap();
        std::fs::write(base.join("file.txt"), "base\nlocal\n").unwrap();
        checked(&base, &["commit", "-am", "local"]).await.unwrap();
        checked(&base, &["checkout", "tracking"]).await.unwrap();
        std::fs::write(base.join("upstream-only.txt"), "remote\n").unwrap();
        checked(&base, &["add", "."]).await.unwrap();
        checked(&base, &["commit", "-m", "upstream diverged"])
            .await
            .unwrap();
        checked(&base, &["checkout", "main"]).await.unwrap();
        std::fs::write(base.join("file.txt"), "staged\nlocal\n").unwrap();
        checked(&base, &["add", "."]).await.unwrap();
        std::fs::write(
            base.join("file.txt"),
            "staged\nlocal\nworktree\nBinary files a differ\n",
        )
        .unwrap();
        let project = display_path(&base);
        let snapshot = panel_git_status(project.clone()).await.unwrap();
        let staged = snapshot
            .changes
            .iter()
            .find(|c| c.source == "staged")
            .unwrap();
        let unstaged = snapshot
            .changes
            .iter()
            .find(|c| c.source == "unstaged")
            .unwrap();
        assert_eq!((staged.added, staged.removed), (1, 1));
        assert_eq!((unstaged.added, unstaged.removed), (2, 0));
        assert_eq!(snapshot.branch_changes.len(), 1); // 三点比较不把上游独有提交当作本地删除。
        assert_eq!(snapshot.branch_changes[0].added, 1);
        let diff = panel_git_diff(project.clone(), snapshot.branch_changes[0].clone())
            .await
            .unwrap();
        assert_eq!(diff.before_content.as_deref(), Some("base\n"));
        assert_eq!(diff.after_content.as_deref(), Some("base\nlocal\n"));
        let diff = panel_git_diff(project.clone(), staged.clone())
            .await
            .unwrap();
        assert_eq!(diff.after_content.as_deref(), Some("staged\nlocal\n"));
        let diff = panel_git_diff(project.clone(), unstaged.clone())
            .await
            .unwrap();
        assert_eq!(diff.before_content.as_deref(), Some("staged\nlocal\n"));
        assert!(diff.after_content.unwrap().contains("worktree"));
        assert!(diff.notice.is_none()); // 正文中的二进制提示字样不是 Git 二进制标头。
        checked(&base, &["mv", "file.txt", "renamed.txt"])
            .await
            .unwrap();
        let renamed = panel_git_status(project.clone()).await.unwrap();
        let working = renamed
            .changes
            .iter()
            .find(|c| c.source == "unstaged")
            .unwrap();
        assert!(working.old_path.is_none());
        assert_eq!(
            panel_git_diff(project.clone(), working.clone())
                .await
                .unwrap()
                .before_content
                .as_deref(),
            Some("staged\nlocal\n")
        );
        std::fs::remove_file(base.join("renamed.txt")).unwrap();
        let deleted = panel_git_status(project.clone()).await.unwrap();
        let working = deleted
            .changes
            .iter()
            .find(|c| c.source == "unstaged")
            .unwrap();
        assert_eq!(
            panel_git_diff(project, working.clone())
                .await
                .unwrap()
                .after_content
                .as_deref(),
            Some("")
        );
        for (name, bytes, expected) in [
            ("tail", b"a\nb".as_slice(), Some(2)),
            ("empty", b"".as_slice(), Some(0)),
            ("binary", b"a\0b".as_slice(), None),
            ("large", vec![b'x'; 1024 * 1024 + 1].as_slice(), None),
        ] {
            std::fs::write(base.join(name), bytes).unwrap();
            let project = display_path(&base);
            let listed = panel_git_status(project.clone()).await.unwrap();
            let change = listed.changes.into_iter().find(|c| c.path == name).unwrap();
            assert_eq!(change.source, "untracked");
            assert_eq!(change.added, 0);
            let diff = panel_git_diff(project, change).await.unwrap();
            assert_eq!(diff.untracked_lines, expected);
            if expected.is_none() {
                assert!(diff.notice.is_some());
            }
        }
        assert!(base.starts_with(std::env::temp_dir()));
        std::fs::remove_dir_all(base).unwrap();
    }
}
