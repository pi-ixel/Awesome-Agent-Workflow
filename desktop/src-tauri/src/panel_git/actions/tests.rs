use super::*;
use Action::*;
use std::fs;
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
    assert!(
        act(
            p,
            Commit {
                files: file("a.txt", false, None),
                message: "stale".into(),
                amend: false,
                token: prev.token
            }
        )
        .await
        .is_err()
    );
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
    push(first.token, false).await.unwrap();
    let old = preview().await.unwrap();
    run(remote.path(), &["update-ref", "-d", "refs/heads/main"])
        .await
        .unwrap();
    assert!(push(old.token, true).await.is_err());
    assert!(preview().await.unwrap().remote_oid.is_empty());
    act(
        p,
        Create {
            branch: "topic/one".into(),
        },
    )
    .await
    .unwrap();
    act(
        p,
        Switch {
            branch: "topic/one".into(),
            carry: "safe".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(head(p).await.unwrap(), "topic/one");
    assert!(
        act(
            p,
            Create {
                branch: "--help".into()
            }
        )
        .await
        .is_err()
    );
    let _guard = lock(p).await.unwrap();
    assert!(
        act(
            p,
            Create {
                branch: "nested".into()
            }
        )
        .await
        .is_err()
    );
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
    assert!(
        act(
            p,
            Preview {
                files: file("../outside", false, None)
            }
        )
        .await
        .is_err()
    );
    assert!(
        act(
            p,
            SaveRemote {
                remote: "origin".into(),
                url: "https://secret@example.org/r".into(),
                edit: false
            }
        )
        .await
        .is_err()
    );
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
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(b.rows.len(), 1);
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
    assert!(detail.contains("a.txt"));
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
