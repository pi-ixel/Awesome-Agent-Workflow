use desktop_java_g1::*;
use hyper_lsp_core::{Budget, Operation, Position};
use hyper_rust_lsp::core::TrustedLibraryTarget;
use std::{fs, path::Path, process::Command};
fn facts(triple: &str, test: bool) -> TrustedLibraryTarget {
    let mut cmd = Command::new("rustc");
    cmd.args(["--print", "cfg", "--target", triple]);
    if test {
        cmd.arg("--test");
    }
    let out = cmd.output().unwrap();
    assert!(out.status.success());
    let s = String::from_utf8(out.stdout).unwrap();
    assert_eq!(s.lines().any(|l| l == "test"), test);
    TrustedLibraryTarget {
        package: "desktop".into(),
        library: "desktop_lib".into(),
        source: format!("fixture rustc --print cfg {triple} test={test}"),
        triple: triple.into(),
        target_os: s
            .lines()
            .find_map(|l| l.strip_prefix("target_os="))
            .unwrap()
            .trim_matches('"')
            .into(),
        windows: s.lines().any(|l| l == "windows"),
        test,
        features: None,
    }
}
#[test]
#[ignore = "requires the fixed AAW 741d0bfa snapshot"]
fn verified_library() {
    let root = Path::new("target/cfg-741d/desktop/src-tauri")
        .canonicalize()
        .unwrap();
    let mut files = Files::new();
    let mut paths = vec!["Cargo.toml".to_string()];
    for entry in fs::read_dir(root.join("src")).unwrap() {
        let e = entry.unwrap();
        if e.file_type().unwrap().is_file() && e.path().extension().is_some_and(|x| x == "rs") {
            paths.push(format!("src/{}", e.file_name().to_str().unwrap()));
        }
    }
    for p in paths {
        let t = fs::read_to_string(root.join(&p)).unwrap();
        files.insert(p, t.into());
    }
    let win = facts("x86_64-pc-windows-msvc", true);
    let linux = facts("x86_64-unknown-linux-gnu", true);
    let budget = Budget::new(100_000_000);
    let mut old = None;
    for (mode, targets) in [
        ("win", vec![win.clone()]),
        ("linux", vec![linux.clone()]),
        ("normal", vec![facts("x86_64-pc-windows-msvc", false)]),
        ("unknown", vec![]),
        ("multiple", vec![win, linux]),
    ] {
        let mut w =
            Workspace::trusted_rust(&root, "session", files.clone(), &budget, &targets).unwrap();
        if let Some(a) = old.take() {
            assert!(w.commit(a).is_err());
        }
        let path = "src/resource_monitor.rs";
        let text = &files[path];
        for (line, key, target, decl) in [
            (529, "collect_groups", path, 238),
            (645, "collect_groups", path, 238),
            (618, "assign_kill_on_close_job", "src/acp_process.rs", 178),
        ] {
            let pos = |p: &str, l: usize| {
                let row = files[p].lines().nth(l - 1).unwrap();
                Position {
                    line: (l - 1) as u32,
                    character: row[..row.find(key).unwrap()].encode_utf16().count() as u32,
                }
            };
            let query = |w: &mut Workspace| {
                w.navigate(path, pos(path, line), text, Operation::Definition)
                    .unwrap()
                    .resolve()
            };
            let a = query(&mut w);
            let (items, complete) = w.candidates(a).unwrap();
            if matches!(mode, "linux" | "normal") {
                assert!(items.is_empty());
                continue;
            }
            assert_eq!(items.len(), 1, "{mode} {line}");
            let (p, i) = &items[0];
            assert_eq!(p, target);
            assert_eq!(i.range.start, pos(target, decl));
            assert_eq!(
                i.range.end.character,
                i.range.start.character + key.len() as u32
            );
            if mode != "win" {
                assert!(!complete);
                assert_eq!(i.confidence, hyper_lsp_core::Confidence::Inferred);
            }
            let a = query(&mut w);
            assert_eq!(
                w.commit(a).unwrap().is_some(),
                mode == "win",
                "{line} {complete} {:?}",
                i.confidence
            );
            if line == 618 {
                old = Some(query(&mut w));
            }
        }
        w.invalidate();
    }
}

#[test]
#[ignore = "requires clean exported b9bed8f8 fixture"]
fn current_snapshot_coverage() {
    let root = Path::new("target/cfg-current/desktop/src-tauri")
        .canonicalize()
        .unwrap();
    let budget = Budget::new(100_000_000);
    let win = facts("x86_64-pc-windows-msvc", true);
    for deep in [false, true] {
        let mut files = Files::new();
        files.insert(
            "Cargo.toml".into(),
            fs::read_to_string(root.join("Cargo.toml")).unwrap().into(),
        );
        let mut dirs = vec![root.join("src")];
        while let Some(dir) = dirs.pop() {
            for e in fs::read_dir(dir).unwrap() {
                let e = e.unwrap();
                let p = e.path();
                let ty = e.file_type().unwrap();
                if deep && ty.is_dir() {
                    dirs.push(p);
                    continue;
                }
                if ty.is_file() && p.extension().is_some_and(|x| x == "rs") {
                    files.insert(
                        p.strip_prefix(&root)
                            .unwrap()
                            .to_str()
                            .unwrap()
                            .replace('\\', "/"),
                        fs::read_to_string(p).unwrap().into(),
                    );
                }
            }
        }
        let path = "src/resource_monitor.rs";
        let text = files[path].clone();
        let pos = Position {
            line: 1105,
            character: text
                .lines()
                .nth(1105)
                .unwrap()
                .find("collect_groups")
                .unwrap() as u32,
        };
        let count = files.len();
        let mut w = Workspace::trusted_rust(&root, "s", files, &budget, std::slice::from_ref(&win))
            .unwrap();
        let a = w
            .navigate(path, pos, text.as_ref(), Operation::Definition)
            .unwrap()
            .resolve();
        let (items, complete) = w.candidates(a).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].0, path);
        assert_eq!(items[0].1.range.start.line, 513);
        let a = w
            .navigate(path, pos, text.as_ref(), Operation::Definition)
            .unwrap()
            .resolve();
        let direct = w.commit(a).unwrap().is_some();
        println!(
            "files={count} deep={deep} confidence={:?} complete={complete} direct={direct}",
            items[0].1.confidence
        );
        assert_eq!(complete, deep);
        assert_eq!(direct, deep);
    }
}
