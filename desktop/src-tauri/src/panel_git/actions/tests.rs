use super::*;
use std::fs;
use Action::*;
async fn repo() -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path();
    for args in [
        &["init", "-b", "main"][..],
        &["config", "user.email", "test@example.org"],
        &["config", "user.name", "Test"],
        &["config", "core.autocrlf", "false"],
    ] {
        run(p, args).await.unwrap();
    }
    fs::write(p.join("a.txt"), "one\ntwo\nthree\n").unwrap();
    fs::write(p.join("b.txt"), "old\n").unwrap();
    run(p, &["add", "."]).await.unwrap();
    run(p, &["commit", "-m", "initial"]).await.unwrap();
    tmp
}
fn file(path: &str, staged: bool, lines: Option<Vec<usize>>) -> Vec<Selection> {
    vec![Selection {
        path: path.into(),
        staged,
        lines,
    }]
}
async fn act(dir: &Path, action: Action) -> Result<Reply, String> {
    panel_git_action(dir.to_string_lossy().into(), action).await
}
#[tokio::test]
async fn branch_comparison_reports_exact_paths_counts_and_binary_changes() {
    let tmp = repo().await;
    let p = tmp.path();
    run(p, &["branch", "before"]).await.unwrap();
    fs::write(p.join("a.txt"), "one\n").unwrap();
    fs::write(p.join("new image.bin"), [0, 1, 0]).unwrap();
    run(p, &["add", "."]).await.unwrap();
    run(p, &["commit", "-m", "change"]).await.unwrap();
    let result = act(
        p,
        Compare {
            branch: "refs/heads/before".into(),
        },
    )
    .await
    .unwrap();
    assert!(result.text.contains(" M\0a.txt\0"));
    assert!(result.text.contains(" D\0new image.bin\0"));
    assert!(result.text.contains("2\t0\ta.txt\0"));
    assert!(result.text.contains("-\t-\tnew image.bin\0"));
}

#[tokio::test]
async fn panel_lists_survive_a_busy_repo_while_concurrent_writes_are_rejected() {
    let tmp = repo().await;
    let p = tmp.path();
    run(
        p,
        &["remote", "add", "origin", "https://example.org/repo.git"],
    )
    .await
    .unwrap();
    let _guard = lock(p).await.unwrap();
    let (first, second, remotes, stashes) = tokio::join!(
        act(p, Worktrees),
        act(p, Worktrees),
        act(p, Remotes),
        act(p, Stashes)
    );
    assert!(first.unwrap().text.contains("branch refs/heads/main"));
    assert!(second.unwrap().text.contains("branch refs/heads/main"));
    assert_eq!(remotes.unwrap().text.trim(), "origin");
    let address = RemoteAddress {
        remote: "origin".into(),
        push: false,
        step: "list".into(),
        url: String::new(),
    };
    assert_eq!(
        act(p, address).await.unwrap().text,
        "https://example.org/repo.git"
    );
    let info = WorktreeInfo {
        path: p.to_string_lossy().into_owned(),
        size: false,
    };
    assert!(act(p, info).await.unwrap().text.contains("工作区干净"));
    assert!(stashes.unwrap().text.is_empty());
    assert!(matches!(
        act(p, Create { branch: "must-not-run".into(), start: None }).await,
        Err(message) if message.contains("另一项 Git 操作")
    ));
}

#[tokio::test]
async fn repeated_previews_do_not_write_the_watched_index_or_object_store() {
    let tmp = repo().await;
    let p = tmp.path();
    let index = p.join(".git/index");
    let before = fs::read(&index).unwrap();
    fs::write(p.join("a.txt"), "preview-only blob\n").unwrap();
    let oid = run(p, &["hash-object", "a.txt"]).await.unwrap();
    let preview = || {
        act(
            p,
            Preview {
                files: file("a.txt", false, None),
            },
        )
    };
    let (first, other) = tokio::join!(preview(), preview());
    let first = first.unwrap();
    assert_eq!(first.token, other.unwrap().token);
    assert!(first.text.contains("preview-only blob"));
    assert_eq!(first.token, preview().await.unwrap().token);
    assert_eq!(before, fs::read(index).unwrap());
    assert_ne!(
        operation(p, &["cat-file", "-e", oid.trim()], None)
            .await
            .unwrap()
            .code,
        0
    );
}

#[tokio::test]
async fn missing_identity_allows_preview_but_leaves_index_and_worktree_untouched() {
    let tmp = repo().await;
    let root = tmp.path();
    run(root, &["config", "user.name", ""]).await.unwrap();
    fs::write(root.join("a.txt"), "draft").unwrap();
    let head = run(root, &["rev-parse", "HEAD"]).await.unwrap();
    let before = fs::read(root.join(".git/index")).unwrap();
    let preview = act(
        root,
        Preview {
            files: file("a.txt", false, None),
        },
    )
    .await
    .unwrap();
    let result = act(
        root,
        Commit {
            files: file("a.txt", false, None),
            token: preview.token,
            message: "test".into(),
            amend: false,
        },
    )
    .await;
    let error = result.err().expect("invalid identity must stop commit");
    assert!(
        error.contains("user.name") && error.contains("user.email"),
        "{error}"
    );
    assert_eq!(head, run(root, &["rev-parse", "HEAD"]).await.unwrap());
    assert_eq!(before, fs::read(root.join(".git/index")).unwrap());
    assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "draft");
}

#[tokio::test]
async fn commit_index_keeps_unchanged_stats_but_not_unrelated_staged_edits() {
    let tmp = repo().await;
    let root = tmp.path();
    fs::write(root.join("a.txt"), "unrelated\n").unwrap();
    run(root, &["add", "a.txt"]).await.unwrap();
    let path = tmp.path().join("test-index");
    let index = || GitIndex {
        path: &path,
        objects: None,
    };
    commit::seed_index(root, &root.join(".git/index"), index(), "HEAD")
        .await
        .unwrap();
    let args = &["ls-files", "--debug", "--", "b.txt"];
    let cached = run(root, args).await.unwrap();
    assert!(!cached.contains("ctime: 0:0"));
    assert_eq!(invoke(root, args, Some(index())).await.unwrap(), cached);
    assert!(
        invoke(root, &["diff", "--cached", "--name-only"], Some(index()))
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        run(root, &["diff", "--cached", "--name-only"])
            .await
            .unwrap()
            .trim(),
        "a.txt"
    );
}

#[tokio::test]
async fn partial_and_stale() {
    let tmp = repo().await;
    let p = tmp.path();
    fs::write(p.join("b.txt"), "staged\n").unwrap();
    run(p, &["add", "b.txt"]).await.unwrap();
    fs::write(p.join("b.txt"), "work\n").unwrap();
    fs::write(p.join("a.txt"), "ONE\ntwo\nTHREE\n").unwrap();
    let preview = act(
        p,
        Preview {
            files: file("a.txt", false, None),
        },
    )
    .await
    .unwrap();
    let lines = preview
        .text
        .lines()
        .enumerate()
        .filter_map(|(i, s)| matches!(s, "-one" | "+ONE").then_some(i))
        .collect();
    act(
        p,
        Commit {
            files: file("a.txt", false, Some(lines)),
            message: "partial".into(),
            amend: false,
            token: preview.token,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        run(p, &["show", "HEAD:a.txt"]).await.unwrap(),
        "ONE\ntwo\nthree\n"
    );
    assert_eq!(run(p, &["show", ":b.txt"]).await.unwrap(), "staged\n");
    assert_eq!(run(p, &["show", "HEAD:b.txt"]).await.unwrap(), "old\n");
    assert_eq!(
        fs::read_to_string(p.join("a.txt")).unwrap(),
        "ONE\ntwo\nTHREE\n"
    );
    let pre = act(
        p,
        Preview {
            files: file("b.txt", true, None),
        },
    )
    .await
    .unwrap();
    act(
        p,
        Commit {
            files: file("b.txt", true, None),
            message: "staged".into(),
            amend: false,
            token: pre.token,
        },
    )
    .await
    .unwrap();
    assert_eq!(run(p, &["show", "HEAD:b.txt"]).await.unwrap(), "staged\n");
    assert_eq!(fs::read_to_string(p.join("b.txt")).unwrap(), "work\n");
    let prev = act(
        p,
        Preview {
            files: file("a.txt", false, None),
        },
    )
    .await
    .unwrap();
    fs::write(p.join("a.txt"), "newer\n").unwrap();
    assert!(act(
        p,
        Commit {
            files: file("a.txt", false, None),
            message: "stale".into(),
            amend: false,
            token: prev.token
        }
    )
    .await
    .is_err());
}
#[tokio::test]
async fn push_lease() {
    let tmp = repo().await;
    let p = tmp.path();
    let remote = tempfile::tempdir().unwrap();
    run(remote.path(), &["init", "--bare"]).await.unwrap();
    run(
        p,
        &["remote", "add", "origin", remote.path().to_str().unwrap()],
    )
    .await
    .unwrap();
    let preview = || {
        act(
            p,
            PreviewPush {
                remote: "origin".into(),
                branch: "main".into(),
            },
        )
    };
    let push = |token, force| {
        act(
            p,
            Push {
                remote: "origin".into(),
                branch: "main".into(),
                token,
                force,
            },
        )
    };
    let first = preview().await.unwrap();
    assert!(first.remote_oid.is_empty());
    // 清理远程跟踪引用后仍需保留已有的上游配置。
    run(p, &["config", "branch.main.remote", "origin"])
        .await
        .unwrap();
    run(p, &["config", "branch.main.merge", "refs/heads/other"])
        .await
        .unwrap();
    assert!(push(first.token, false).await.is_err());
    let retry = preview().await.unwrap();
    assert!(!retry.set_upstream);
    push(retry.token, false).await.unwrap();
    assert_eq!(
        run(p, &["config", "branch.main.merge"])
            .await
            .unwrap()
            .trim(),
        "refs/heads/other"
    );
    run(p, &["branch", "--unset-upstream"]).await.unwrap();
    run(remote.path(), &["update-ref", "-d", "refs/heads/main"])
        .await
        .unwrap();
    let first = preview().await.unwrap();
    assert!(first.set_upstream && first.remote_oid.is_empty());
    let pushed = serde_json::to_value(push(first.token, false).await.unwrap()).unwrap();
    assert_eq!(pushed["commands"][0]["command"], "git push");
    assert_eq!(pushed["commands"][0]["exitCode"], 0);
    assert!(pushed["commands"][0]["ms"].is_number());
    assert!(!pushed["commands"]
        .to_string()
        .contains(remote.path().to_str().unwrap()));
    fs::write(p.join("b.txt"), "remote only").unwrap();
    run(p, &["commit", "-am", "published-only"]).await.unwrap();
    push(preview().await.unwrap().token, false).await.unwrap();
    run(p, &["reset", "--hard", "HEAD~1"]).await.unwrap();
    let old = preview().await.unwrap();
    assert!(old.text.contains("published-only") && old.text.contains("b.txt"));
    run(remote.path(), &["update-ref", "-d", "refs/heads/main"])
        .await
        .unwrap();
    assert!(push(old.token, true).await.is_err());
    assert!(preview().await.unwrap().remote_oid.is_empty());
    act(
        p,
        Create {
            start: None,
            branch: "topic/one".into(),
        },
    )
    .await
    .unwrap();
    act(
        p,
        Switch {
            source: None,
            branch: "topic/one".into(),
            carry: "safe".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(head(p).await.unwrap(), "topic/one");
    let old = run(p, &["rev-parse", "HEAD"]).await.unwrap();
    run(p, &["branch", "base"]).await.unwrap();
    run(p, &["commit", "--allow-empty", "-m", "later"]).await.unwrap();
    act(p, Create {
        branch: "from-base".into(),
        start: Some("refs/heads/base".into()),
    }).await.unwrap();
    assert_eq!(run(p, &["rev-parse", "from-base"]).await.unwrap(), old);
    assert_eq!(head(p).await.unwrap(), "topic/one");
    assert!(act(
        p,
        Create {
            start: None,
            branch: "--help".into()
        }
    )
    .await
    .is_err());
    let _guard = lock(p).await.unwrap();
    assert!(act(
        p,
        Create {
            start: None,
            branch: "nested".into()
        }
    )
    .await
    .is_err());
}

#[tokio::test]
async fn first_commit_and_rejection() {
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path();
    act(p, Init).await.unwrap();
    run(p, &["config", "user.email", "test@example.org"])
        .await
        .unwrap();
    run(p, &["config", "user.name", "Test"]).await.unwrap();
    fs::write(p.join("用户 说明.md"), "hello").unwrap();
    let data = || file("用户 说明.md", false, None);
    let pre = act(p, Preview { files: data() }).await.unwrap();
    act(
        p,
        Commit {
            files: data(),
            message: "init".into(),
            token: pre.token,
            amend: false,
        },
    )
    .await
    .unwrap();
    assert!(run(p, &["status", "--porcelain"]).await.unwrap().is_empty());
    assert!(act(
        p,
        Preview {
            files: file("../outside", false, None)
        }
    )
    .await
    .is_err());
    assert!(act(
        p,
        SaveRemote {
            remote: "origin".into(),
            url: "https://secret@example.org/r".into(),
            edit: false
        }
    )
    .await
    .is_err());
    act(
        p,
        SaveRemote {
            remote: "origin".into(),
            url: "git@example.org:team/demo.git".into(),
            edit: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(act(p, Remotes).await.unwrap().text.trim(), "origin");
    act(
        p,
        RemoveRemote {
            remote: "origin".into(),
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn history_page_boundary() {
    use crate::panel_git::history::*;
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let tmp = repo().await;
    let mut child = Command::new("git")
        .current_dir(tmp.path())
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    for i in 0..200 {
        writeln!(
            input,
            "commit refs/heads/main\ncommitter Test <test@example.org> {} +0000\ndata 4\nstep",
            1800000000 + i
        )
        .unwrap();
        if i == 0 {
            writeln!(input, "from refs/heads/main^0").unwrap();
        }
        writeln!(input).unwrap();
    }
    drop(input);
    assert!(child.wait().unwrap().success());
    let project = crate::panel_files::display_path(tmp.path());
    let start = std::time::Instant::now();
    let a = panel_git_history(project.clone(), Query::default())
        .await
        .unwrap();
    eprintln!("history 200 rows: {:?}", start.elapsed());
    assert_eq!(a.rows.len(), 200);
    let b = panel_git_history(
        project,
        Query {
            offset: 200,
            lanes: a.lanes.clone(),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(b.rows.len(), 1);
    assert_eq!(a.lanes[0].0, b.rows[0].hash);
    assert_eq!(a.rows[199].graph.color, b.rows[0].graph.color);
    assert_eq!(a.rows[199].graph.edges[0].1, b.rows[0].graph.col);
    assert!(b.lanes.is_empty());
    assert_eq!(a.rows[199].parents, [b.rows[0].hash.clone()]);
    assert_eq!(b.rows[0].subject, "initial");
}

#[tokio::test]
async fn history_find_merge() {
    use crate::panel_git::history::*;
    let tmp = repo().await;
    let p = tmp.path();
    for args in [
        &["switch", "-c", "topic"][..],
        &["commit", "--allow-empty", "-m", "side"],
        &["switch", "main"],
        &["merge", "--no-ff", "topic", "-m", "merge topic"],
    ] {
        run(p, args).await.unwrap();
    }
    let page = panel_git_history(
        crate::panel_files::display_path(p),
        Query {
            search: "merge topic".into(),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(page.rows.len(), 1);
    let row = &page.rows[0];
    assert_eq!(row.parents.len(), 2);
    assert!(row.refs.contains("main"));
    assert_eq!(row.author, "Test");
    assert!(row.time > 0);
}

#[tokio::test]
async fn trace_line_to_change() {
    use crate::panel_git::history::*;
    let tmp = repo().await;
    let p = tmp.path();
    let project = crate::panel_files::display_path(p);
    let old = run(p, &["rev-parse", "HEAD"])
        .await
        .unwrap()
        .trim()
        .to_owned();
    fs::write(p.join("a.txt"), "one\nchanged\nthree\n").unwrap();
    run(p, &["commit", "-am", "update line"]).await.unwrap();
    let q = Query {
        path: "a.txt".into(),
        branch: "main".into(),
        author: "Test".into(),
        since: "2020-01-01".into(),
        ..Default::default()
    };
    let page = panel_git_history(project.clone(), q).await.unwrap();
    assert_eq!(page.rows.len(), 2);
    let hash = page.rows[0].hash.clone();
    let blame = panel_git_inspect(
        project.clone(),
        Inspect::Blame {
            path: "a.txt".into(),
            hash: hash.clone(),
        },
    )
    .await
    .unwrap();
    assert!(blame.lines().any(|l| l.starts_with(&format!("{hash} 2 2"))));
    let detail = panel_git_inspect(project.clone(), Inspect::Detail { hash: hash.clone() })
        .await
        .unwrap();
    assert!(detail.starts_with(&format!("{hash}\0{old}\0")));
    assert!(detail.contains(" M\0a.txt\0"));
    assert!(detail.contains("\ta.txt\0"));
    let initial = panel_git_inspect(
        project.clone(),
        Inspect::FilePatch {
            path: "a.txt".into(),
            hash: old.clone(),
        },
    )
    .await
    .unwrap();
    assert!(initial.contains("+two"));
    assert!(!initial.contains("b/b.txt"));
    let change = panel_git_inspect(
        project.clone(),
        Inspect::FilePatch {
            path: "a.txt".into(),
            hash: hash.clone(),
        },
    )
    .await
    .unwrap();
    assert!(change.contains("-two\n+changed"));
    let patch = panel_git_inspect(
        project,
        Inspect::Compare {
            base: old,
            target: Some(hash),
            path: "a.txt".into(),
        },
    )
    .await
    .unwrap();
    assert!(patch.contains("-two\n+changed"));
}

#[tokio::test]
async fn history_hash_is_a_single_result() {
    use crate::panel_git::history::*;
    let tmp = repo().await;
    let p = tmp.path();
    run(p, &["commit", "--allow-empty", "-m", "latest"])
        .await
        .unwrap();
    let id = run(p, &["rev-parse", "HEAD"]).await.unwrap();
    let page = panel_git_history(
        crate::panel_files::display_path(p),
        Query {
            branch: id[..10].into(),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.rows[0].hash, id.trim());
}

#[tokio::test]
async fn worktree_blame_marks_uncommitted_lines() {
    use crate::panel_git::history::*;
    let tmp = repo().await;
    let id = run(tmp.path(), &["rev-parse", "HEAD"]).await.unwrap();
    fs::write(tmp.path().join("a.txt"), "inserted\none\ntwo\nthree\n").unwrap();
    let raw = panel_git_inspect(
        crate::panel_files::display_path(tmp.path()),
        Inspect::Blame {
            path: "a.txt".into(),
            hash: String::new(),
        },
    )
    .await
    .unwrap();
    assert!(raw.starts_with(&format!("{} 1 1", "0".repeat(id.trim().len()))));
    assert!(raw.contains(&format!("{} 1 2", id.trim())));
}

async fn conflicting_repo() -> tempfile::TempDir {
    let tmp = repo().await;
    let p = tmp.path();
    for (branch, content) in [("topic", "incoming\n"), ("main", "local\n")] {
        if branch == "topic" {
            run(p, &["switch", "-c", branch]).await.unwrap();
        } else {
            run(p, &["switch", branch]).await.unwrap();
        }
        fs::write(p.join("a.txt"), content).unwrap();
        run(p, &["commit", "-am", branch]).await.unwrap();
    }
    tmp
}
#[tokio::test]
async fn reopen_conflicting_merge_then_abort() {
    let tmp = conflicting_repo().await;
    let project = crate::panel_files::display_path(tmp.path());
    assert!(panel_git_action(
        project.clone(),
        Integrate {
            mode: "merge".into(),
            target: "topic".into()
        }
    )
    .await
    .is_err());
    let state = super::super::panel_git_status(project.clone())
        .await
        .unwrap();
    assert_eq!(state.operation.as_deref(), Some("merge"));
    assert!(state.changes.iter().any(|v| v.source == "conflict"));
    panel_git_action(
        project.clone(),
        Resume {
            operation: "merge".into(),
            step: "abort".into(),
        },
    )
    .await
    .unwrap();
    assert!(super::super::panel_git_status(project)
        .await
        .unwrap()
        .operation
        .is_none());
    assert_eq!(
        fs::read_to_string(tmp.path().join("a.txt")).unwrap(),
        "local\n"
    );
}

#[tokio::test]
async fn resolve_conflict_after_external_edit() {
    let tmp = conflicting_repo().await;
    let project = crate::panel_files::display_path(tmp.path());
    let run_action = |a| panel_git_action(project.clone(), a);
    assert!(run_action(Integrate {
        mode: "merge".into(),
        target: "topic".into()
    })
    .await
    .is_err());
    let read = || {
        run_action(Conflict {
            path: "a.txt".into(),
        })
    };
    let save = |token| {
        run_action(Resolve {
            path: "a.txt".into(),
            token,
            content: "merged\n".into(),
        })
    };
    let first = read().await.unwrap();
    let payload: serde_json::Value = serde_json::from_str(&first.text).unwrap();
    assert_eq!(payload["base"], "one\ntwo\nthree\n");
    assert!(first.text.contains("incoming"));
    assert!(first.text.contains("local"));
    fs::write(tmp.path().join("a.txt"), "outside\n").unwrap();
    assert!(save(first.token).await.is_err());
    assert_eq!(
        fs::read_to_string(tmp.path().join("a.txt")).unwrap(),
        "outside\n"
    );
    save(read().await.unwrap().token).await.unwrap();
    run_action(Resume {
        operation: "merge".into(),
        step: "continue".into(),
    })
    .await
    .unwrap();
    assert_eq!(
        run(tmp.path(), &["show", "HEAD:a.txt"]).await.unwrap(),
        "merged\n"
    );
}

#[tokio::test]
async fn stash_pop_conflict_keeps_the_record() {
    let tmp = repo().await;
    let p = tmp.path();
    let act = |a| panel_git_action(crate::panel_files::display_path(p), a);
    fs::write(p.join("a.txt"), "saved\n").unwrap();
    fs::write(p.join("new.txt"), "extra").unwrap();
    act(StashSave {
        message: "note".into(),
        untracked: true,
    })
    .await
    .unwrap();
    assert!(!p.join("new.txt").exists());
    let list = act(Stashes).await.unwrap();
    let mut fields = list.text.trim_end().splitn(3, ' ');
    assert_eq!(fields.next().unwrap().len(), 40);
    assert!(fields.next().unwrap().parse::<u64>().unwrap() > 0);
    assert!(fields.next().unwrap().ends_with(": note"));
    let id = list.text.split_whitespace().next().unwrap().to_string();
    let op = |step: &str| {
        act(Stash {
            step: step.into(),
            id: id.clone(),
        })
    };
    assert!(op("preview").await.unwrap().text.contains("saved"));
    fs::write(p.join("a.txt"), "other\n").unwrap();
    run(p, &["commit", "-am", "other"]).await.unwrap();
    assert!(op("pop").await.is_err());
    assert!(act(Stashes).await.unwrap().text.contains(&id));
}

#[tokio::test]
async fn hard_reset_respects_foreign_lock_and_preserves_backup() {
    let tmp = repo().await;
    let p = tmp.path();
    let base = run(p, &["rev-parse", "HEAD"])
        .await
        .unwrap()
        .trim()
        .to_string();
    run(p, &["commit", "--allow-empty", "-m", "new"])
        .await
        .unwrap();
    let before = run(p, &["rev-parse", "HEAD"])
        .await
        .unwrap()
        .trim()
        .to_string();
    fs::write(p.join("a.txt"), "unsaved\n").unwrap();
    let act = |token: String| {
        panel_git_action(
            crate::panel_files::display_path(p),
            Reset {
                target: base.clone(),
                mode: "hard".into(),
                backup: true,
                token,
            },
        )
    };
    let preview = act(String::new()).await.unwrap();
    assert!(preview.text.starts_with("reset-v1\0"));
    assert!(preview.text.contains("a.txt"));
    assert!(preview.text.ends_with('\0'));
    let lock = p.join(".git/index.lock");
    fs::write(&lock, "foreign").unwrap();
    assert!(act(preview.token.clone()).await.is_err());
    assert_eq!(fs::read_to_string(&lock).unwrap(), "foreign");
    fs::remove_file(lock).unwrap();
    act(preview.token).await.unwrap();
    assert_eq!(run(p, &["rev-parse", "HEAD"]).await.unwrap().trim(), base);
    assert_eq!(
        run(p, &["rev-parse", "stash^1"]).await.unwrap().trim(),
        before
    );
    assert_eq!(run(p, &["show", "stash:a.txt"]).await.unwrap(), "unsaved\n");
}

#[tokio::test]
async fn managed_tree_isolated_and_dirty_removal_refused() {
    let tmp = repo().await;
    let root = tempfile::tempdir().unwrap();
    let create = |branch: &str| WorktreeAdd {
        start: String::new(),
        root: root.path().display().to_string(),
        branch: branch.into(),
    };
    assert!(act(tmp.path(), create("../escape")).await.is_err());
    let tree = act(tmp.path(), create("feature/test")).await.unwrap().text;
    assert!(act(tmp.path(), Worktrees)
        .await
        .unwrap()
        .text
        .contains("refs/heads/feature/test"));
    assert_eq!(head(tmp.path()).await.unwrap().trim(), "main");
    fs::write(Path::new(&tree).join("draft"), "keep").unwrap();
    assert!(act(tmp.path(), WorktreeRemove { path: tree.clone() })
        .await
        .is_err());
    assert!(Path::new(&tree).join("draft").exists());
}

#[tokio::test]
async fn clone_rejects_credentials_and_existing_destination() {
    let parent = tempfile::tempdir().unwrap();
    let clone = |url: &str| CloneRepo {
        url: url.into(),
        branch: "main".into(),
        name: "existing".into(),
        job: None,
    };
    assert!(
        act(parent.path(), clone("https://user:secret@example.org/a"))
            .await
            .is_err()
    );
    assert!(!parent.path().join("existing").exists());
    fs::create_dir(parent.path().join("existing")).unwrap();
    assert!(act(parent.path(), clone("https://example.invalid/test"))
        .await
        .err()
        .unwrap()
        .contains("已存在"));
}

#[tokio::test]
async fn remote_push_address_does_not_replace_fetch_address() {
    let repo = repo().await;
    let p = repo.path();
    act(
        p,
        SaveRemote {
            remote: "origin".into(),
            url: "https://example.org/main".into(),
            edit: false,
        },
    )
    .await
    .unwrap();
    act(
        p,
        PushUrl {
            remote: "origin".into(),
            url: "ssh://git@example.org/fork".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        run(p, &["remote", "get-url", "origin"])
            .await
            .unwrap()
            .trim(),
        "https://example.org/main"
    );
    assert_eq!(
        run(p, &["remote", "get-url", "--push", "origin"])
            .await
            .unwrap()
            .trim(),
        "ssh://git@example.org/fork"
    );
}

#[tokio::test]
async fn clone_progress_and_cancel_stalled_transport() {
    let tmp = tempfile::tempdir().unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ssh://git@{}/fixture", listener.local_addr().unwrap());
    let path = tmp.path().to_owned();
    let began = std::time::Instant::now();
    let mut task = tokio::spawn(async move {
        act(
            &path,
            CloneRepo {
                url,
                branch: String::new(),
                name: "target".into(),
                job: Some("testcancel".into()),
            },
        )
        .await
    });
    let log = |phase: &str| {
        use std::io::Write;
        let _ = writeln!(std::io::stderr(), "fixture-clone {phase} ms={}", began.elapsed().as_millis());
    };
    log("bound");
    let _connection = tokio::select! {
        result = &mut task => {
            log("early-end");
            panic!("clone ended before transport: {:?}", result.map(|reply| reply.map(|_| ())));
        }
        result = tokio::time::timeout(std::time::Duration::from_secs(8), listener.accept()) => {
            if result.is_err() {
                log("accept-timeout");
                panic!("accept timed out, clone finished={}", task.is_finished());
            }
            result.unwrap().unwrap()
        }
    };
    log("accepted");
    let check = |cancel| CloneStatus {
        job: "testcancel".into(),
        cancel,
    };
    assert!(!act(tmp.path(), check(false)).await.unwrap().text.is_empty());
    act(tmp.path(), check(true)).await.unwrap();
    log("cancel");
    let result = tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
    log("joined");
    assert!(result.err().unwrap().contains("取消"));
    assert!(!tmp.path().join("target").exists());
}

#[tokio::test]
async fn tree_details_are_scoped_and_size_is_optional() {
    let tmp = repo().await;
    let base = tempfile::tempdir().unwrap();
    let path = act(
        tmp.path(),
        WorktreeAdd {
            start: String::new(),
            root: base.path().display().to_string(),
            branch: "topic".into(),
        },
    )
    .await
    .unwrap()
    .text;
    let inspect = |path: String, size| WorktreeInfo { path, size };
    assert!(
        act(tmp.path(), inspect(base.path().display().to_string(), true))
            .await
            .is_err()
    );
    let clean = act(tmp.path(), inspect(path.clone(), false)).await.unwrap();
    assert_eq!(clean.text, "工作区干净 · 未设置上游");
    std::fs::write(Path::new(&path).join("draft"), "abc").unwrap();
    let dirty = act(tmp.path(), inspect(path, true)).await.unwrap();
    assert_eq!(dirty.text, "有未提交变更 · 未设置上游 · 21 B");
}

#[tokio::test]
async fn worktree_setup_needs_exact_preview_and_explicit_consent() {
    let tmp = repo().await;
    let base = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let path = act(
        root,
        WorktreeAdd {
            start: String::new(),
            root: base.path().display().to_string(),
            branch: "setup".into(),
        },
    )
    .await
    .unwrap()
    .text;
    let tree = Path::new(&path);
    let script = tree.join("setup.sh");
    std::fs::write(&script, "echo ok > installed").unwrap();
    let action = |token: String| WorktreeSetup {
        path: path.clone(),
        script: "setup.sh".into(),
        token,
    };
    let preview = act(root, action(String::new())).await.unwrap();
    assert!(!tree.join("installed").exists());
    assert_eq!(preview.text, "echo ok > installed");
    std::fs::write(&script, "echo changed > installed").unwrap();
    assert!(act(root, action(preview.token)).await.is_err());
    assert!(!tree.join("installed").exists());
    let approved = act(root, action(String::new())).await.unwrap();
    act(root, action(approved.token)).await.unwrap();
    assert!(tree.join("installed").exists());
}

#[tokio::test]
async fn remote_addresses_test_connection_add_and_remove_exact_value() {
    let tmp = repo().await;
    let p = tmp.path();
    run(p, &["remote", "add", "origin", p.to_str().unwrap()])
        .await
        .unwrap();
    let call = |step: &str, url: &str| RemoteAddress {
        remote: "origin".into(),
        push: false,
        step: step.into(),
        url: url.into(),
    };
    assert!(act(p, call("test", ""))
        .await
        .unwrap()
        .text
        .contains("成功"));
    let url = "https://example.org/a+b.git";
    act(p, call("add", url)).await.unwrap();
    assert!(act(p, call("add", url)).await.is_err());
    assert!(act(p, call("list", "")).await.unwrap().text.contains(url));
    act(p, call("remove", url)).await.unwrap();
    assert_eq!(
        run(p, &["remote", "get-url", "--all", "origin"])
            .await
            .unwrap()
            .lines()
            .count(),
        1
    );
    assert!(act(p, call("remove", p.to_str().unwrap())).await.is_err());
}

#[tokio::test]
async fn assistant_uses_disposable_empty_directory() {
    let handle = panel_git_action(String::new(), AssistWorkspace { release: None })
        .await
        .unwrap();
    let dir = std::path::PathBuf::from(&handle.text);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    assert!(panel_git_action(
        String::new(),
        AssistWorkspace {
            release: Some(handle.text)
        }
    )
    .await
    .is_err());
    assert!(dir.exists());
    panel_git_action(
        String::new(),
        AssistWorkspace {
            release: Some(handle.token),
        },
    )
    .await
    .unwrap();
    assert!(!dir.exists());
}

#[tokio::test]
async fn linked_branch_is_occupied() {
    let tmp = repo().await;
    let base = tempfile::tempdir().unwrap();
    let project = tmp.path().to_string_lossy().to_string();
    panel_git_action(
        project.clone(),
        WorktreeAdd {
            start: String::new(),
            root: base.path().to_string_lossy().to_string(),
            branch: "linked".into(),
        },
    )
    .await
    .unwrap();
    let rows = crate::panel_git::panel_git_branches(project).await.unwrap();
    assert!(rows.iter().any(|b| b.name == "linked" && b.occupied && b.worktree.is_some()));
    assert!(rows.iter().any(|b| b.current && !b.occupied));
}

#[tokio::test]
async fn history_image_reads_commit_and_parent_only() {
    use crate::panel_git::history::*;
    let tmp = repo().await;
    let p = tmp.path();
    let project = crate::panel_files::display_path(p);
    for version in ["one", "two"] {
        fs::write(p.join("icon.webp"), format!("RIFF0000WEBP{version}")).unwrap();
        run(p, &["add", "icon.webp"]).await.unwrap();
        run(p, &["commit", "-m", version]).await.unwrap();
    }
    fs::write(p.join("icon.webp"), "different").unwrap();
    let hash = run(p, &["rev-parse", "HEAD"]).await.unwrap().trim().to_owned();
    for (parent, version) in [(true, "one"), (false, "two")] {
        let request = Inspect::FileImage { hash: hash.clone(), path: "icon.webp".into(), parent };
        let actual = panel_git_inspect(project.clone(), request).await.unwrap();
        assert_eq!(actual, crate::panel_git_runtime::image_url(format!("RIFF0000WEBP{version}").as_bytes()).unwrap());
    }
}

#[tokio::test]
async fn history_targets_selected_commit() {
    let tmp = repo().await;
    let dir = tmp.path();
    let hash = run(dir, &["rev-parse", "HEAD"])
        .await
        .unwrap()
        .trim()
        .to_string();
    run(dir, &["commit", "--allow-empty", "-m", "later"])
        .await
        .unwrap();
    let base = tempfile::tempdir().unwrap();
    for (mode, name) in [
        ("branch", "old"),
        ("tag", "v1"),
        ("worktree", "wt"),
        ("detach", ""),
    ] {
        let result = panel_git_action(
            dir.to_string_lossy().into(),
            FromCommit {
                mode: mode.into(),
                name: name.into(),
                target: hash.clone(),
                root: base.path().to_string_lossy().into(),
            },
        )
        .await
        .unwrap();
        if mode == "worktree" {
            assert!(Path::new(&result.text).join("a.txt").exists());
        }
        assert_eq!(
            run(
                dir,
                &["rev-parse", if name.is_empty() { "HEAD" } else { name }]
            )
            .await
            .unwrap()
            .trim(),
            hash
        );
    }
    assert!(run(dir, &["branch", "--show-current"])
        .await
        .unwrap()
        .trim()
        .is_empty());
}

#[tokio::test]
async fn compare_and_discard_preserves_index() {
    let tmp = repo().await;
    let dir = tmp.path();
    let path = dir.join("a.txt");
    std::fs::write(&path, "staged").unwrap();
    run(dir, &["add", "a.txt"]).await.unwrap();
    std::fs::write(&path, "draft").unwrap();
    let call = |mode: &str, token: String| {
        panel_git_action(
            dir.to_string_lossy().into(),
            FileChange {
                mode: mode.into(),
                path: "a.txt".into(),
                reference: "".into(),
                token,
            },
        )
    };
    assert!(call("head", String::new())
        .await
        .unwrap()
        .text
        .contains("+draft"));
    let preview = call("discard", String::new()).await.unwrap();
    std::fs::write(&path, "new").unwrap();
    assert!(call("discard", preview.token).await.is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
    let preview = call("discard", String::new()).await.unwrap();
    call("discard", preview.token).await.unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "staged");
}

#[tokio::test]
async fn image_index_and_worktree_are_distinct() {
    let tmp = repo().await;
    let dir = tmp.path();
    let file = dir.join("sample.png");
    std::fs::write(&file, b"\x89PNG\r\n\x1a\n\0index").unwrap();
    run(dir, &["add", "sample.png"]).await.unwrap();
    std::fs::write(&file, b"\x89PNG\r\n\x1a\n\0draft").unwrap();
    let project = dir.to_string_lossy().to_string();
    let changes = crate::panel_git::panel_git_status(project.clone())
        .await
        .unwrap()
        .changes;
    let mut sides = Vec::new();
    for change in changes {
        let d = crate::panel_git::panel_git_diff(project.clone(), change)
            .await
            .unwrap();
        assert!(d
            .after_image
            .as_ref()
            .unwrap()
            .starts_with("data:image/png;base64,"));
        sides.push((d.before_image, d.after_image));
    }
    assert_eq!(sides.len(), 2);
    sides.sort_by_key(|s| s.0.is_some());
    assert_eq!(sides[0].1, sides[1].0);
    assert_ne!(sides[0].1, sides[1].1);
}

#[tokio::test]
async fn multi_partial_preserves_staged_and_unstaged_remainders() {
    let tmp = repo().await;
    let p = tmp.path();
    fs::write(p.join("a.txt"), "one\ntwo\nthree\nalpha\nleft\n").unwrap();
    fs::write(p.join("b.txt"), "old\nbeta\nremain\n").unwrap();
    run(p, &["add", "b.txt"]).await.unwrap();
    fs::write(p.join("b.txt"), "work\n").unwrap();
    let mut files = file("b.txt", true, None);
    files.extend(file("a.txt", false, None));
    let pre = act(p, Preview { files }).await.unwrap();
    let row = |s: &str| pre.text.lines().position(|l| l == s).unwrap();
    let mut files = file("b.txt", true, Some(vec![row("+beta")]));
    files.extend(file("a.txt", false, Some(vec![row("+alpha")])));
    act(
        p,
        Commit {
            files,
            token: pre.token,
            message: "two".into(),
            amend: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        run(p, &["show", "HEAD:a.txt"]).await.unwrap(),
        "one\ntwo\nthree\nalpha\n"
    );
    assert_eq!(
        run(p, &["show", "HEAD:b.txt"]).await.unwrap(),
        "old\nbeta\n"
    );
    assert_eq!(
        run(p, &["show", ":b.txt"]).await.unwrap(),
        "old\nbeta\nremain\n"
    );
    assert_eq!(fs::read_to_string(p.join("b.txt")).unwrap(), "work\n");
    assert_eq!(
        fs::read_to_string(p.join("a.txt")).unwrap(),
        "one\ntwo\nthree\nalpha\nleft\n"
    );
}

#[tokio::test]
async fn rejected_hook_preserves_index_and_draft_for_retry() {
    let tmp = repo().await;
    let p = tmp.path();
    fs::write(p.join("a.txt"), "draft\n").unwrap();
    fs::write(p.join("b.txt"), "staged\n").unwrap();
    run(p, &["add", "b.txt"]).await.unwrap();
    let hook = p.join(".git/hooks/pre-commit");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    run(p, &["config", "core.hooksPath", ".git/hooks"])
        .await
        .unwrap();
    fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let preview = act(
        p,
        Preview {
            files: file("a.txt", false, None),
        },
    )
    .await
    .unwrap();
    let commit = || Commit {
        files: file("a.txt", false, None),
        token: preview.token.clone(),
        message: "test".into(),
        amend: false,
    };
    assert!(act(p, commit()).await.is_err());
    assert_eq!(
        run(p, &["show", "HEAD:a.txt"]).await.unwrap(),
        "one\ntwo\nthree\n"
    );
    assert_eq!(run(p, &["show", ":b.txt"]).await.unwrap(), "staged\n");
    assert_eq!(fs::read_to_string(p.join("a.txt")).unwrap(), "draft\n");
    fs::remove_file(&hook).unwrap();
    act(p, commit()).await.unwrap();
    assert_eq!(run(p, &["show", "HEAD:a.txt"]).await.unwrap(), "draft\n");
}

#[tokio::test]
async fn large_diff_continuation_is_lossless_and_bound_to_preview() {
    use crate::panel_git::{panel_git_diff, panel_git_status};
    let tmp = repo().await;
    let p = tmp.path();
    let project = p.to_string_lossy().to_string();
    let path = p.join("a.txt");
    fs::write(&path, format!("{}last\n", "汉字".repeat(370000))).unwrap();
    let mut change = panel_git_status(project.clone())
        .await
        .unwrap()
        .changes
        .remove(0);
    let first = panel_git_diff(project.clone(), change.clone())
        .await
        .unwrap();
    assert!(first.patch.len() <= 2097152);
    change.cursor = Some(first.next.unwrap());
    let second = panel_git_diff(project.clone(), change.clone())
        .await
        .unwrap();
    assert!(second.next.is_none());
    assert!(format!("{}{}", first.patch, second.patch)
        .contains(&format!("+{}last\n", "汉字".repeat(370000))));
    fs::write(path, "changed\n").unwrap();
    assert!(panel_git_diff(project, change).await.is_err());
}

#[tokio::test]
async fn clean_tree_with_pending_merge_cannot_be_removed() {
    let tmp = repo().await;
    let base = tempfile::tempdir().unwrap();
    let tree = act(
        tmp.path(),
        WorktreeAdd {
            start: String::new(),
            root: base.path().display().to_string(),
            branch: "work".into(),
        },
    )
    .await
    .unwrap()
    .text;
    let work = Path::new(&tree);
    run(tmp.path(), &["commit", "--allow-empty", "-m", "next"])
        .await
        .unwrap();
    run(work, &["merge", "--no-ff", "--no-commit", "main"])
        .await
        .unwrap();
    let snapshot = crate::panel_git::panel_git_status(tree.clone())
        .await
        .unwrap();
    assert_eq!(snapshot.operation.as_deref(), Some("merge"));
    assert!(snapshot.changes.is_empty());
    assert!(act(tmp.path(), WorktreeRemove { path: tree.clone() })
        .await
        .is_err());
    act(
        work,
        Resume {
            operation: "merge".into(),
            step: "abort".into(),
        },
    )
    .await
    .unwrap();
    act(tmp.path(), WorktreeRemove { path: tree.clone() })
        .await
        .unwrap();
    assert!(!work.exists());
}

#[tokio::test]
async fn branch_removal_requires_current_impact() {
    let tmp = repo().await;
    let p = tmp.path();
    run(p, &["branch", "topic"]).await.unwrap();
    let delete = |token: &str| {
        serde_json::from_value(serde_json::json!({"kind":"delete","branch":"topic","token":token}))
            .unwrap()
    };
    let preview = act(p, delete("")).await.unwrap();
    assert!(preview.text.contains("topic") && !preview.token.is_empty());
    fs::write(p.join("b.txt"), "next").unwrap();
    run(p, &["commit", "-am", "next"]).await.unwrap();
    assert!(act(p, delete(&preview.token)).await.is_err());
    run(p, &["rev-parse", "--verify", "refs/heads/topic"])
        .await
        .unwrap();
    let next = act(p, delete("")).await.unwrap();
    act(p, delete(&next.token)).await.unwrap();
    assert!(run(p, &["rev-parse", "--verify", "refs/heads/topic"])
        .await
        .is_err());
}

#[tokio::test]
async fn remote_heads_are_read_only_and_only_return_branches() {
    let tmp = repo().await;
    run(tmp.path(), &["tag", "not-a-branch"]).await.unwrap();
    run(tmp.path(), &["branch", "feature/test"]).await.unwrap();
    let names = remote_heads(tmp.path(), ".").await.unwrap();
    assert_eq!(names, "feature/test\nmain");
    assert!(act(tmp.path(), CloneBranches { url: "-bad".into() }).await.is_err());
    assert!(run(tmp.path(), &["status", "--porcelain"]).await.unwrap().is_empty());
}
#[test]
fn pull_options_only_allow_compatible_flags() {
    assert_eq!(pull_flags("ff-only", false, true).unwrap(), ["--no-edit","--ff-only","--no-verify"]);
    assert!(pull_flags("rebase", true, false).is_err());
    assert!(pull_flags("--force", false, false).is_err());
    assert!(pull_flags("squash", true, false).unwrap().contains(&"--squash"));
}

#[tokio::test]
async fn remote_metadata_and_worktree_preview_are_read_only() {
    let tmp = repo().await;
    let p = tmp.path();
    run(
        p,
        &["remote", "add", "origin", "https://example.org/demo.git"],
    )
    .await
    .unwrap();
    run(p, &["config", "remote.origin.promisor", "true"])
        .await
        .unwrap();
    let special = "ssh://git@example.org:443/repo";
    run(
        p,
        &[
            "config",
            &format!("remote.{special}.partialclonefilter"),
            "blob:none",
        ],
    )
    .await
    .unwrap();
    let list = act(p, Remotes).await.unwrap();
    assert_eq!(list.text.trim(), "origin");
    assert_eq!(list.partial_remotes, vec![special]);
    let base = tempfile::tempdir().unwrap();
    let root = base.path().display().to_string();
    let branch = "feature/preview".to_string();
    let preview = act(
        p,
        WorktreeTarget {
            root: root.clone(),
            branch: branch.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(base.path().read_dir().unwrap().count(), 0);
    run(p, &["branch", "start"]).await.unwrap();
    run(p, &["commit", "--allow-empty", "-m", "later"])
        .await
        .unwrap();
    let made = act(
        p,
        WorktreeAdd {
            root,
            branch,
            start: "refs/heads/start".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(made.text, preview.text);
    let other = tempfile::tempdir().unwrap();
    assert!(
        act(
            p,
            WorktreeTarget {
                root: other.path().display().to_string(),
                branch: "main".into(),
            }
        )
        .await
        .is_err()
    );
    assert_eq!(
        run(p, &["rev-parse", "start"]).await.unwrap(),
        run(p, &["rev-parse", "feature/preview"]).await.unwrap()
    );
}

#[tokio::test]
async fn switching_remote_branches_reuses_only_matching_local_tracking_branches() {
    let tmp = repo().await;
    let p = tmp.path();
    run(p, &["remote", "add", "origin", "."]).await.unwrap();
    run(p, &["update-ref", "refs/remotes/origin/feature/ui", "HEAD"])
        .await
        .unwrap();
    let switch = |name: &str, carry: &str| {
        act(
            p,
            Switch {
                source: None,
                branch: name.into(),
                carry: carry.into(),
            },
        )
    };
    run(p, &["update-ref", "refs/remotes/origin/main", "HEAD"])
        .await
        .unwrap();
    switch("origin/main", "safe").await.unwrap();
    switch("origin/feature/ui", "safe").await.unwrap();
    assert_eq!(head(p).await.unwrap(), "feature/ui");
    run(p, &["commit", "--allow-empty", "-m", "local"])
        .await
        .unwrap();
    let tip = run(p, &["rev-parse", "HEAD"]).await.unwrap();
    switch("origin/main", "safe").await.unwrap();
    assert_eq!(head(p).await.unwrap(), "main");
    assert!(
        run(
            p,
            &["for-each-ref", "--format=%(upstream)", "refs/heads/main"]
        )
        .await
        .unwrap()
        .trim()
        .is_empty()
    );
    switch("origin/feature/ui", "safe").await.unwrap();
    assert_eq!(run(p, &["rev-parse", "HEAD"]).await.unwrap(), tip);
    run(p, &["update-ref", "refs/remotes/other/feature/ui", "HEAD"])
        .await
        .unwrap();
    fs::write(p.join("a.txt"), "mine").unwrap();
    let linked = tempfile::tempdir().unwrap();
    run(
        p,
        &["worktree", "add", linked.path().to_str().unwrap(), "main"],
    )
    .await
    .unwrap();
    assert!(
        switch("origin/main", "stash")
            .await
            .err()
            .unwrap()
            .contains("工作树")
    );
    switch("origin/feature/ui", "stash").await.unwrap();
    assert!(switch("other/feature/ui", "stash").await.is_err());
    assert!(switch("origin/gone", "smart").await.is_err());
    assert_eq!(fs::read_to_string(p.join("a.txt")).unwrap(), "mine");
    assert!(act(p, Stashes).await.unwrap().text.is_empty());
}

#[tokio::test]
async fn inspection_does_not_compete_for_the_mutation_lock() {
    let tmp = repo().await;
    let p = tmp.path();
    fs::write(p.join("a.txt"), "mine").unwrap();
    act(
        p,
        StashSave {
            message: "read".into(),
            untracked: false,
        },
    )
    .await
    .unwrap();
    let id = act(p, Stashes)
        .await
        .unwrap()
        .text
        .split_whitespace()
        .next()
        .unwrap()
        .to_string();
    let _guard = lock(p).await.unwrap();
    assert!(
        act(
            p,
            Stash {
                step: "preview".into(),
                id: id.clone()
            }
        )
        .await
        .unwrap()
        .text
        .contains("mine")
    );
    assert!(
        act(
            p,
            Stash {
                step: "drop".into(),
                id
            }
        )
        .await
        .is_err()
    );
    fs::write(p.join("a.txt"), "preview").unwrap();
    let preview = act(
        p,
        Preview {
            files: file("a.txt", false, None),
        },
    )
    .await
    .unwrap();
    assert!(preview.text.contains("preview"));
    assert!(
        act(
            p,
            Commit {
                files: file("a.txt", false, None),
                message: "blocked".into(),
                amend: false,
                token: preview.token
            }
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn switching_preserves_branch_namespace_and_stale_local_selection_never_creates() {
    let tmp = repo().await;
    let p = tmp.path();
    run(p, &["remote", "add", "origin", "."]).await.unwrap();
    run(p, &["update-ref", "refs/remotes/origin/main", "HEAD"])
        .await
        .unwrap();
    run(p, &["branch", "origin/main"]).await.unwrap();
    let pick = |source: Option<&str>| {
        act(
            p,
            Switch {
                branch: "origin/main".into(),
                source: source.map(str::to_owned),
                carry: "safe".into(),
            },
        )
    };
    assert!(pick(None).await.is_err());
    pick(Some("local")).await.unwrap();
    assert_eq!(head(p).await.unwrap(), "origin/main");
    pick(Some("remote")).await.unwrap();
    assert_eq!(head(p).await.unwrap(), "main");
    run(p, &["branch", "-d", "origin/main"]).await.unwrap();
    assert!(pick(Some("local")).await.is_err());
    run(p, &["update-ref", "refs/remotes/origin/修复/一", "HEAD"])
        .await
        .unwrap();
    fs::write(p.join("a.txt"), "edit\n").unwrap();
    act(
        p,
        Switch {
            branch: "origin/修复/一".into(),
            source: Some("remote".into()),
            carry: "smart".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(head(p).await.unwrap(), "修复/一");
    assert_eq!(fs::read_to_string(p.join("a.txt")).unwrap().trim(), "edit");
}

#[tokio::test]
async fn undo_conflict_requires_unchanged_result() {
    let tmp = conflicting_repo().await;
    let act = |a| panel_git_action(crate::panel_files::display_path(tmp.path()), a);
    assert!(act(Integrate { mode:"merge".into(),target:"topic".into() }).await.is_err());
    let read = act(Conflict {path:"a.txt".into()}).await.unwrap();
    let result=act(Resolve { path:"a.txt".into(),token:read.token,content:"resolved\n".into() }).await.unwrap();
    assert!(!result.token.is_empty());
    let undo=|| act(Unresolve {path:"a.txt".into(),token:result.token.clone()});
    fs::write(tmp.path().join("a.txt"),"outside").unwrap();
    assert!(undo().await.is_err());
    assert_eq!(fs::read_to_string(tmp.path().join("a.txt")).unwrap(),"outside");
    fs::write(tmp.path().join("a.txt"),"resolved\n").unwrap();
    undo().await.unwrap();
    assert!(act(Conflict {path:"a.txt".into()}).await.is_ok());
}
