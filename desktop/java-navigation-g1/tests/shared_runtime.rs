#![cfg(windows)]
use desktop_java_g1::{Files, Language::*, domain::Domain, http};
use hyper_lsp_core::{Budget, Cancellation};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Instant,
};
fn tmp() -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "aaw-domain-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&p).unwrap();
    p
}
#[test]
fn saved_restart() {
    let root = tmp();
    let dir = tmp();
    let budget = Arc::new(Budget::new(100_000_000));
    for (i, expected) in [[1, 1, 1], [0, 0, 0], [0, 1, 0]].into_iter().enumerate() {
        let mut domain = Domain::open(&root, "fixture-tree-1", budget.clone(), Some(&dir)).unwrap();
        let manifest = "[package]\nname=\"demo\"\nversion=\"0.1.0\"";
        let session = domain.session("s1").unwrap();
        for (lang, name, src) in [
            (Java, "Item.java", "class Item { void work() {} }"),
            (
                Web,
                "app.ts",
                if i == 2 {
                    "export class Changed {}"
                } else {
                    "export class Item {}"
                },
            ),
            (Rust, "src/lib.rs", "pub fn work() {}"),
        ] {
            let mut files: Files = [(name.to_owned(), src.into())].into();
            if lang == Rust {
                files.insert("Cargo.toml".into(), manifest.into());
            }
            domain.save(lang, &files).unwrap();
            let w = domain
                .bind(lang, "s1", session.clone(), Some(manifest))
                .unwrap();
            let outline = w
                .outline(name, src, None, &|| 1, &Cancellation::default())
                .unwrap()
                .unwrap();
            assert!(!outline.items.is_empty(), "{lang:?}");
        }
        eprintln!(
            "restart={i} parses={:?} stats={:?}",
            domain.parses(),
            domain.stats()
        );
        assert_eq!(domain.parses(), expected);
        if i == 1 {
            assert!(domain.stats().unwrap().0 >= 3)
        }
    }
    assert_eq!(budget.in_use(), 0);
}
fn walk(root: &Path, path: &Path, files: &mut Files) {
    for e in fs::read_dir(path).unwrap() {
        let p = e.unwrap().path();
        assert!(!p.is_symlink() && p.canonicalize().unwrap().starts_with(root));
        if p.is_dir() {
            walk(root, &p, files)
        } else if matches!(
            p.extension().and_then(|v| v.to_str()),
            Some("java" | "ts" | "js" | "vue" | "tsx" | "jsx")
        ) {
            files.insert(
                p.strip_prefix(root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .replace('\\', "/"),
                fs::read_to_string(p).unwrap().into(),
            );
        }
    }
}
#[test]
#[ignore = "requires explicit RuoYi fixture root"]
fn ruoyi() {
    let root = PathBuf::from(std::env::var_os("AAW_RUOYI").unwrap())
        .canonicalize()
        .unwrap();
    let child = std::env::var_os("AAW_V011_CHILD_CACHE");
    let dir = child.as_ref().map(PathBuf::from).unwrap_or_else(tmp);
    let budget = Arc::new(Budget::new(100_000_000));
    let mut baseline = None;
    for i in if child.is_some() { 2..3 } else { 0..2 } {
        let start = Instant::now();
        let mut j = Files::new();
        let mut w = Files::new();
        walk(&root, &root, &mut j);
        j.retain(|name, text| {
            if name.ends_with(".java") {
                true
            } else {
                w.insert(name.clone(), text.clone());
                false
            }
        });
        let read = start.elapsed();
        let mut d =
            Domain::open(&root, "ruoyi-fixture-tree-1", budget.clone(), Some(&dir)).unwrap();
        d.save(Java, &j).unwrap();
        d.save(Web, &w).unwrap();
        let s = d.session("S").unwrap();
        let java = d.bind(Java, "S", s.clone(), None).unwrap();
        let web = d.bind(Web, "S", s, None).unwrap();
        let hydrated = start.elapsed();
        let cancel = Cancellation::default();
        let defs = java.routes_matching(&cancel, "/").unwrap();
        let jt = start.elapsed();
        let calls = web.routes_matching(&cancel, "/").unwrap();
        let wt = start.elapsed();
        eprintln!(
            "run={i} files={}/{} read={read:?} hydrate={:?} java={:?} web={:?} facts={}/{} parses={:?} stats={:?}",
            j.len(),
            w.len(),
            hydrated - read,
            jt - hydrated,
            wt - jt,
            defs.len(),
            calls.len(),
            d.parses(),
            d.stats()
        );
        for (a, b) in [(&defs, &calls), (&calls, &defs)] {
            let r = a
                .iter()
                .find(|r| r.path == "/system/user/list" && r.method == "GET")
                .unwrap();
            let matches = http::matches(r, b);
            assert!(matches.iter().any(|t| http::precise(r, t)));
            eprintln!(
                "origin={} line={} candidates={}",
                r.uri,
                r.range.start.line + 1,
                matches.len()
            );
        }
        assert_eq!((defs.len(), calls.len()), (146, 121));
        let fill = |mut page: http::RoutePage| {
            for r in defs.iter().chain(&calls) {
                page.push(&r.uri, r, None)
            }
            page.finish(false, None).unwrap()
        };
        let (pages, first) = fill(http::RoutePage::new("/", 1, 2));
        assert_eq!(first["total"], 267);
        let mut rows = first["items"].as_array().unwrap().clone();
        assert_eq!(rows.len(), 150);
        assert!(pages.turn("/", 2, 2, 150).is_none());
        rows.extend(
            fill(pages.turn("/", 1, 2, 150).unwrap()).1["items"]
                .as_array()
                .unwrap()
                .iter()
                .cloned(),
        );
        assert_eq!(rows.len(), 267);
        for r in defs.iter().chain(&calls) {
            assert!(rows.iter().any(|v| v["path"] == r.uri
                && v["range"] == serde_json::json!(r.range)
                && v["name"] == format!("{} {}", r.method, r.path)
                && v["route"]["direction"] == serde_json::json!(r.direction)
                && v["route"]["uncertain"] == !http::precise(r, r)));
        }
        if let Some(prev) = baseline.take() {
            assert_eq!(rows, prev)
        }
        baseline = Some(rows);
        if i > 0 {
            assert_eq!(d.parses(), [0, 0, 0]);
            assert_eq!(d.stats().unwrap(), (53, 0, 0));
        }
    }
    if child.is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "ruoyi", "--nocapture"])
            .env("AAW_V011_CHILD_CACHE", &dir)
            .status()
            .unwrap();
        assert!(status.success());
    }
}
#[test]
fn sessions_and_revoke() {
    let root = tmp();
    let dir = tmp();
    let budget = Arc::new(Budget::new(100_000_000));
    let mut d = Domain::open(&root, "scope1", budget.clone(), Some(&dir)).unwrap();
    let saved = "class Item { void run() {} }";
    let edited = "class Item { void draftOnly() {} }";
    d.save(Java, &[("Item.java".to_owned(), saved.into())].into())
        .unwrap();
    let s1 = d.session("one").unwrap();
    let s2 = d.session("two").unwrap();
    let one = d.bind(Java, "one", s1, None).unwrap();
    let two = d.bind(Java, "two", s2, None).unwrap();
    d.edit(Java, "one", "Item.java", 2, edited.into()).unwrap();
    let check = |w: &desktop_java_g1::Workspace, text: &str| {
        w.outline("Item.java", text, None, &|| 1, &Cancellation::default())
            .unwrap()
            .unwrap()
            .items
    };
    assert!(check(&one, edited).iter().any(|v| v["name"] == "draftOnly"));
    assert!(check(&two, saved).iter().any(|v| v["name"] == "run"));
    assert!(
        two.outline("Item.java", edited, None, &|| 1, &Cancellation::default())
            .is_err()
    );
    let cancel = Cancellation::default();
    cancel.cancel();
    assert!(two.routes(&cancel).is_err());
    drop(one);
    drop(two);
    drop(d);
    let mut d = Domain::open(&root, "scope1", budget.clone(), Some(&dir)).unwrap();
    assert!(
        d.save(Java, &[("../Outside.java".to_owned(), saved.into())].into())
            .is_err()
    );
    let s = d.session("two").unwrap();
    let w = d.bind(Java, "two", s, None).unwrap();
    assert!(
        w.outline("Item.java", saved, None, &|| 1, &Cancellation::default())
            .is_err()
    );
    d.save(Java, &[("Item.java".to_owned(), saved.into())].into())
        .unwrap();
    assert!(check(&w, saved).iter().all(|v| v["name"] != "draftOnly"));
    assert_eq!(d.parses(), [0, 0, 0]);
    d.revoke().unwrap();
    assert!(
        w.outline("Item.java", saved, None, &|| 1, &Cancellation::default())
            .is_err()
    );
    assert!(d.session("late").is_err());
}
#[test]
fn saved_change_rejects_issued_definition() {
    let root = tmp();
    let mut d = Domain::open(&root, "scope", Arc::new(Budget::new(100_000_000)), None).unwrap();
    let a = include_str!("../fixture/Caller.java");
    let b = include_str!("../fixture/Api.java");
    d.save(
        Java,
        &[
            ("Caller.java".to_owned(), a.into()),
            ("Api.java".to_owned(), b.into()),
        ]
        .into(),
    )
    .unwrap();
    let s = d.session("test").unwrap();
    let mut w = d.bind(Java, "test", s, None).unwrap();
    let query = |w: &mut desktop_java_g1::Workspace| {
        w.begin(
            "Caller.java",
            hyper_lsp_core::Position {
                line: 0,
                character: a.split("run").next().unwrap().encode_utf16().count() as u32,
            },
            a,
        )
        .unwrap()
        .resolve()
    };
    let answer = query(&mut w);
    assert_eq!(w.commit(answer).unwrap().unwrap().path, "Api.java");
    let late = query(&mut w);
    d.save(
        Java,
        &[("Api.java".to_owned(), format!(" {b}").into())].into(),
    )
    .unwrap();
    assert!(w.commit(late).is_err());
}

#[test]
fn transfer_rechecks_inputs_and_drops_drafts() {
    let root = tmp().canonicalize().unwrap();
    let other = tmp().canonicalize().unwrap();
    let budget = Arc::new(Budget::new(100_000_000));
    let mut d = Domain::open(&root, "bound", budget.clone(), None).unwrap();
    let text = "class Base { void work() {} }";
    let files: Files = [("Base.java".into(), text.into())].into();
    d.save(Java, &files).unwrap();
    let s = d.session("first").unwrap();
    let w = d.bind(Java, "first", s, None).unwrap();
    let outline = |w: &desktop_java_g1::Workspace, text: &str| {
        w.outline("Base.java", text, None, &|| 2, &Cancellation::default())
            .unwrap()
            .unwrap()
            .items
    };
    assert!(!outline(&w, text).is_empty());
    d.edit(Java, "first", "Base.java", 2, "class Draft {}".into())
        .unwrap();
    assert!(!outline(&w, "class Draft {}").is_empty());
    let transfer = d.transfer(&files, "second").unwrap();
    drop(w);
    let (mut d, s) = transfer.resume(&root, &files).unwrap();
    let before = d.parses();
    d.save(Java, &files).unwrap();

    let w = d.bind(Java, "second", s, None).unwrap();
    assert!(!outline(&w, text).is_empty());
    assert_eq!(d.parses(), before);
    assert!(
        w.outline(
            "Base.java",
            "class Draft {}",
            None,
            &|| 2,
            &Cancellation::default()
        )
        .is_err()
    );
    drop(w);
    assert!(
        d.transfer(&files, "third")
            .unwrap()
            .resume(&other, &files)
            .is_none()
    );
}
#[test]
fn abnormal_child() {
    if let Some(dir) = std::env::var_os("AAW_TEST_ABNORMAL_PRIVATE") {
        let path = PathBuf::from(dir);
        let _d = Domain::open(
            &path.join("root"),
            "child",
            Arc::new(Budget::new(100_000_000)),
            Some(&path.join("cache")),
        )
        .unwrap();
        std::process::exit(23)
    }
}
#[test]
fn abnormal_exit_fences_reuse() {
    let dir = tmp();
    let root = dir.join("root");
    let cache = dir.join("cache");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&cache).unwrap();
    let code = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "abnormal_child"])
        .env("AAW_TEST_ABNORMAL_PRIVATE", &dir)
        .status()
        .unwrap();
    assert_eq!(code.code(), Some(23));
    let budget = Arc::new(Budget::new(100_000_000));
    assert!(Domain::open(&root, "child", budget.clone(), Some(&cache)).is_err());
    let cold = Domain::open(&root, "child", budget, None).unwrap();
    assert!(cold.stats().is_err());
}

#[test]
fn linked_routes_only_inside_verified_request() {
    let budget = Arc::new(Budget::new(100_000_000));
    let make = |lang, id: &str, name: &str, text: &str| {
        let mut d = Domain::open(&tmp(), id, budget.clone(), None).unwrap();
        d.save(lang, &[(name.to_owned(), text.into())].into())
            .unwrap();
        let s = d.session("current").unwrap();
        d.bind(lang, "current", s, None).unwrap()
    };
    let js = "import request from '@/utils/request'\nexport function listing() { return request({url: '/demo/list', method: 'get'}) }";
    let a = make(
        Java,
        "main",
        "DemoController.java",
        r#"@RestController
@RequestMapping("/demo")
public class DemoController {
@GetMapping("/list")
public String listing(){return "";}
}"#,
    );
    let b = make(Web, "linked", "demo.js", js);
    let outside = make(Web, "other-tree", "demo.js", js);
    let mut view = http::RouteView::default();
    view.register(&a).unwrap();
    view.register(&b).unwrap();
    let token = Cancellation::default();
    let defs = a.routes(&token).unwrap();
    let mut calls = b.routes(&token).unwrap();
    assert!(!defs[0].compatible(&calls[0]));
    assert_eq!(view.matches(&defs[0], &calls).unwrap().len(), 1);
    assert_eq!(view.matches(&calls[0], &defs).unwrap().len(), 1);
    assert!(
        view.matches(&defs[0], &outside.routes(&token).unwrap())
            .is_err()
    );
    calls[0].revision += 1;
    assert!(view.matches(&defs[0], &calls).is_err());
}

#[test]
#[ignore = "requires explicit RuoYi fixture root"]
fn ruoyi_java_arrows() {
    let root = PathBuf::from(std::env::var_os("AAW_RUOYI").unwrap())
        .canonicalize()
        .unwrap();
    let mut files = Files::new();
    walk(&root, &root, &mut files);
    files.retain(|name, _| name.ends_with(".java"));
    assert!(
        files
            .iter()
            .any(|(k, v)| k.ends_with("/ExcelUtil.java") && v.len() > 60452)
    );
    check_arrows(&root, files, 76, 173);
}

#[test]
fn unrelated_large_java_does_not_suppress_implementation() {
    let files = Files::from([
        ("p/ISysUserService.java".into(), "package p; public interface ISysUserService {\n boolean checkUserNameUnique(String user);\n}".into()),
        ("p/SysUserServiceImpl.java".into(), "package p; public class SysUserServiceImpl implements ISysUserService {\n @Override public boolean checkUserNameUnique(String user){ return true; }\n}".into()),
        ("p/ExcelUtil.java".into(), format!("package p; /*{}*/ class ExcelUtil {{}}", "x".repeat(73018)).into()),
    ]);
    check_arrows(&tmp(), files, 2, 2);
}

fn check_arrows(root: &Path, files: Files, interface: u32, implementation: u32) {
    use hyper_lsp_core::{Position, Range};
    let mut domain = Domain::open(
        root,
        "java-arrows",
        Arc::new(Budget::new(100_000_000)),
        None,
    )
    .unwrap();
    domain.save(Java, &files).unwrap();
    let session = domain.session("S").unwrap();
    let w = domain.bind(Java, "S", session, None).unwrap();
    for (from, to, line, target, down) in [
        (
            "/ISysUserService.java",
            "/SysUserServiceImpl.java",
            interface,
            implementation,
            true,
        ),
        (
            "/SysUserServiceImpl.java",
            "/ISysUserService.java",
            implementation,
            interface,
            false,
        ),
    ] {
        let (name, text) = files.iter().find(|(key, _)| key.ends_with(from)).unwrap();
        let visible = Range {
            start: Position {
                line: line - 1,
                character: 0,
            },
            end: Position { line, character: 0 },
        };
        let links = w
            .outline(name, text, Some(visible), &|| 8, &Cancellation::default())
            .unwrap()
            .unwrap();
        assert!(
            links
                .items
                .iter()
                .any(|r| r["name"] == "checkUserNameUnique"
                    && r["down"] == down
                    && r["relative"].as_str().unwrap().ends_with(to)
                    && r["line"] == target
                    && r["origin"]["start"]["line"] == line - 1),
            "{:?}",
            links.items
        );
        eprintln!("files={} {from}:{line} -> {to}:{target}", files.len());
    }
}
