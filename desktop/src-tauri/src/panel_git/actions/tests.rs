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
