use desktop_java_g1::*;
use hyper_lsp_core::{Budget, Error, Position};
use std::path::Path;
const A: &str = include_str!("../fixture/Caller.java");
const B: &str = include_str!("../fixture/Api.java");
fn files() -> Files {
    [
        ("Caller.java".into(), A.into()),
        ("Api.java".into(), B.into()),
    ]
    .into()
}
fn ws() -> Workspace {
    Workspace::attach(
        Path::new("fixture"),
        "s1",
        files(),
        &Budget::new(100_000_000),
    )
    .unwrap()
}
fn query(w: &mut Workspace) -> Pending {
    w.begin(
        "Caller.java",
        Position {
            line: 0,
            character: A.split("run").next().unwrap().encode_utf16().count() as u32,
        },
        A,
    )
    .unwrap()
}
fn read(w: &mut Workspace) -> Option<Destination> {
    let p = query(w);
    w.commit(p.resolve()).unwrap()
}
#[test]
fn utf16() {
    let t = read(&mut ws()).unwrap();
    assert_eq!(t.path, "Api.java");
    assert_eq!(
        t.range.start.character,
        B.split("run").next().unwrap().encode_utf16().count() as u32
    );
    assert_eq!(t.range.end.character, t.range.start.character + 3)
}
#[test]
fn new_buffer_before_worker_attach_and_session_isolation() {
    let mut w = ws();
    let mut base = files();
    base.remove("Api.java");
    w.reconcile(base).unwrap();
    w.overlay("s1", "Api.java", Some((2, B.into()))).unwrap();
    assert!(read(&mut w).is_some());
    w.activate("s2").unwrap();
    assert!(read(&mut w).is_none());
    w.activate("s1").unwrap();
    w.overlay("s1", "Api.java", None).unwrap();
    assert!(read(&mut w).is_none());
}
#[test]
fn changes_after_resolution_and_aba() {
    let mut w = ws();
    let page = query(&mut w).resolve();
    w.overlay("s1", "Api.java", Some((2, format!("\n{B}").into())))
        .unwrap();
    assert!(matches!(w.commit(page), Err(Error::Stale)));
    assert_eq!(read(&mut w).unwrap().range.start.line, 1);
    let page = query(&mut w).resolve();
    w.overlay("s1", "Api.java", None).unwrap();
    w.overlay("s1", "Api.java", Some((2, B.into()))).unwrap();
    assert!(w.commit(page).is_err());
    let page = query(&mut w).resolve();
    w.activate("s2").unwrap();
    w.activate("s1").unwrap();
    assert!(w.commit(page).is_err());
}
#[test]
fn roots_permission_and_cancellation() {
    let mut w = ws();
    let mut other = Workspace::attach(
        Path::new("fixture/treeB"),
        "s1",
        files(),
        &Budget::new(100_000_000),
    )
    .unwrap();
    assert!(other.commit(query(&mut w).resolve()).is_err());
    for bad in [
        "../Api.java",
        "C:/bad.java",
        "file:///Api.java",
        "%2e%2e/Api.java",
    ] {
        assert!(
            w.begin(
                bad,
                Position {
                    line: 0,
                    character: 0
                },
                A
            )
            .is_err()
        )
    }
    let p = query(&mut w);
    w.cancel();
    assert!(w.commit(p.resolve()).is_err());
    let page = query(&mut w).resolve();
    w.invalidate();
    assert!(w.commit(page).is_err());
    assert!(
        w.begin(
            "Caller.java",
            Position {
                line: 0,
                character: 0
            },
            A
        )
        .is_err()
    )
}
#[test]
fn pending_keeps_lease_until_worker_returns() {
    let b = Budget::new(20_000_000);
    let mut w = Workspace::attach(Path::new("fixture"), "s1", files(), &b).unwrap();
    let p = query(&mut w);
    drop(w);
    assert!(b.reserve(1).is_err());
    p.resolve();
    assert_eq!(b.in_use(), 0);
}
#[test]
fn source_overlay_and_latest_request_only() {
    let mut w = ws();
    let first = query(&mut w);
    let second = query(&mut w);
    assert!(w.commit(first.resolve()).is_err());
    assert!(w.commit(second.resolve()).unwrap().is_some());
    let edited = format!("\n{A}");
    w.overlay("s1", "Caller.java", Some((3, edited.clone().into())))
        .unwrap();
    let mut pos = Position {
        line: 0,
        character: A.split("run").next().unwrap().encode_utf16().count() as u32,
    };
    assert!(w.begin("Caller.java", pos, A).is_err());
    pos.line = 1;
    let reply = w.begin("Caller.java", pos, &edited).unwrap().resolve();
    assert_eq!(w.commit(reply).unwrap().unwrap().path, "Api.java");
    w.release_session("s1");
    assert!(w.begin("Caller.java", pos, &edited).is_err());
}
#[test]
fn linked_git_worktrees_do_not_share_results() {
    use std::{fs, process::Command, time::SystemTime};
    let dir = Path::new("target").join(format!(
        "trees-{}",
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .current_dir(&dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    git(&["init", "--bare", "fixture.git"]);
    for name in ["left", "right"] {
        git(&[
            "--git-dir=fixture.git",
            "worktree",
            "add",
            "--orphan",
            "-b",
            name,
            name,
        ]);
    }
    let budget = Budget::new(40_000_000);
    let attach = |name: &str, api: String| {
        let root = dir.join(name);
        fs::write(root.join("Caller.java"), A).unwrap();
        fs::write(root.join("Api.java"), &api).unwrap();
        let mut base = files();
        base.insert("Api.java".into(), api.into());
        Workspace::attach(&root, "s1", base, &budget).unwrap()
    };
    let mut left = attach("left", B.into());
    let mut right = attach("right", format!("\n{B}"));
    assert_eq!(read(&mut left).unwrap().range.start.line, 0);
    assert_eq!(read(&mut right).unwrap().range.start.line, 1);
    assert!(right.commit(query(&mut left).resolve()).is_err());
}
#[test]
fn lost_event_blocks_delivery_until_reconciled() {
    let mut w = ws();
    let stale = query(&mut w).resolve();
    w.invalidate();
    let mut base = files();
    base.insert("Api.java".into(), format!("\n{B}").into());
    w.reconcile(base).unwrap();
    assert!(matches!(w.commit(stale), Err(Error::Stale)));
    assert_eq!(read(&mut w).unwrap().range.start.line, 1);
}
