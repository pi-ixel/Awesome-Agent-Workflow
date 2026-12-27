use desktop_java_g1::{Files, Language, bounded};
use hyper_lsp_core::Budget;
use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicUsize, Ordering},
};
fn fixture() -> Files {
    let mut f = Files::new();
    f.insert(
        "Cargo.toml".into(),
        "[package]\nname='scope'\nversion='0.1.0'\nedition='2021'\n".into(),
    );
    f.insert("src/lib.rs".into(), "pub mod tail;".into());
    for i in 0..254 {
        f.insert(format!("src/dummy{i}.rs"), "pub struct Crossing;".into());
    }
    f.insert("src/tail.rs".into(), "pub struct Crossing;".into());
    f
}
type Row = (String, u32, u32);
fn scan(root: &Path, names: Vec<String>, dirty: &Files, revoke: usize) -> Result<Vec<Row>, String> {
    let budget = Budget::new(100_000_000);
    let mut rows = vec![];
    let n = AtomicUsize::new(0);
    let w = bounded::Scan {
        root,
        session: "s",
        budget: &budget,
        dirty,
        query: "Crossing",
    };
    let result = w.visit(
        &names,
        |_| Some(Language::Rust),
        |_| {
            if n.fetch_add(1, Ordering::Relaxed) >= revoke {
                Err("stale".to_string())
            } else {
                Ok(())
            }
        },
        |p, i, _| rows.push((p, i.range.start.character, i.range.end.character)),
    );
    assert_eq!(budget.in_use(), 0);
    result?;
    rows.sort();
    Ok(rows)
}
fn memory(f: &Files) -> Vec<Row> {
    scan(
        &Path::new("fixture").canonicalize().unwrap(),
        f.keys().cloned().collect(),
        f,
        usize::MAX,
    )
    .unwrap()
}
#[test]
fn crossing_257() {
    let mut f = fixture();
    assert_eq!(f.len(), 257);
    assert_eq!(f.keys().last().unwrap(), "src/tail.rs");
    let mut original = f.clone();
    for i in 0..254 {
        original.insert(format!("src/dummy{i}.rs"), "// filler".into());
    }
    assert_eq!(memory(&original), [("src/tail.rs".into(), 11, 19)]);
    assert_eq!(memory(&f), [("src/tail.rs".into(), 11, 19)]);
    f.insert("src/lib.rs".into(), "pub mod dummy0; pub mod tail;".into());
    assert_eq!(
        memory(&f),
        [
            ("src/dummy0.rs".into(), 11, 19),
            ("src/tail.rs".into(), 11, 19)
        ]
    );
}
#[test]
fn unsupported_and_budget() {
    let mut f = fixture();
    for decl in [
        "pub mod absent; pub mod tail;",
        "#[cfg(test)] pub mod tail;",
        "#[path=\"../bad.rs\"] pub mod tail;",
    ] {
        f.insert("src/lib.rs".into(), decl.into());
        assert!(memory(&f).is_empty(), "{decl}");
    }
    let mut f = fixture();
    f.insert("src/tail/mod.rs".into(), "pub struct Crossing;".into());
    assert!(memory(&f).is_empty());
    let mut f = fixture();
    f.remove("Cargo.toml");
    assert!(memory(&f).is_empty());
    let mut f = fixture();
    let mut lib = "pub mod tail;".to_owned();
    for i in 0..254 {
        lib.push_str(&format!("pub mod dummy{i};"));
    }
    f.insert("src/lib.rs".into(), lib.into());
    let rows = memory(&f);
    assert_eq!(rows.len(), 255);
    assert_eq!(rows.last(), Some(&("src/tail.rs".into(), 11, 19)));
    let mut f = fixture();
    f.insert(
        "src/tail.rs".into(),
        ("pub struct Crossing;".to_owned() + &" ".repeat(2_000_001)).into(),
    );
    assert_eq!(memory(&f), [("src/tail.rs".into(), 11, 19)]);
}
#[test]
fn disk_nested_overlay_epoch() {
    let dir = Path::new("target").join(format!("rust-closure-{}", std::process::id()));
    fs::create_dir_all(dir.join("pkg/src")).unwrap();
    let root = dir.canonicalize().unwrap();
    let f = fixture();
    for (p, t) in &f {
        if !p.contains("dummy") {
            fs::write(root.join("pkg").join(p), t.as_bytes()).unwrap();
        }
    }
    let names: Vec<_> = f.keys().map(|p| format!("pkg/{p}")).collect();
    let clean = Files::new();
    let overlay: Files = [("pkg/src/tail.rs".into(), "pub struct Edited;".into())].into();
    assert_eq!(
        scan(&root, names.clone(), &clean, usize::MAX).unwrap(),
        [("pkg/src/tail.rs".into(), 11, 19)]
    );
    assert!(
        scan(&root, names.clone(), &overlay, usize::MAX)
            .unwrap()
            .is_empty()
    );
    assert!(scan(&root, names.clone(), &clean, 6).is_err());
    let mut limited = names;
    limited.pop();
    assert!(scan(&root, limited, &clean, usize::MAX).unwrap().is_empty());
}
#[test]
fn revoked_file_and_escape() {
    let dir = Path::new("target").join(format!("rust-revoke-{}", std::process::id()));
    fs::create_dir_all(dir.join("src")).unwrap();
    let root = dir.canonicalize().unwrap();
    let mut f = fixture();
    let names: Vec<_> = f.keys().cloned().collect();
    f.remove("src/tail.rs");
    assert!(scan(&root, names, &f, usize::MAX).is_err());
    let unsafe_names: Files = fixture()
        .into_iter()
        .map(|(k, v)| (format!("../{k}"), v))
        .collect();
    assert!(memory(&unsafe_names).is_empty());
}
