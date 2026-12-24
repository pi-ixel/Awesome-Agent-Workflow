use desktop_java_g1::*;
use hyper_lsp_core::Budget;
use std::{fs, path::Path};
fn language(p: &str) -> Option<Language> {
    Some(if p.ends_with(".java") {
        Language::Java
    } else {
        Language::Web
    })
}
#[test]
fn unrelated_late_names_and_overlay() {
    let root = Path::new("target").join(format!("bounded-{}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let mut dirty = Files::new();
    let mut names = vec![];
    for i in 0..4000 {
        let path = format!("n{i}.ts");
        dirty.insert(path.clone(), "// blank".into());
        names.push(path);
    }
    for (path, text) in [
        ("tail.ts", "export function Quasar() {}"),
        ("other.ts", "export function Quasar() {}"),
        ("hidden.ts", "export function Quasar() {}"),
        ("other.java", "class Quasar {}"),
    ] {
        fs::write(root.join(path), text).unwrap();
        names.push(path.into());
    }
    dirty.insert("hidden.ts".into(), "export function stop() {}".into());
    let budget = Budget::new(100_000_000);
    let scan = bounded::Scan {
        root: &root,
        session: "s",
        budget: &budget,
        dirty: &dirty,
        query: "Quasar",
    };
    let mut results = vec![];
    let batches = std::sync::atomic::AtomicUsize::new(0);
    scan.visit(
        &names,
        language,
        |c| {
            if c.is_some() {
                batches.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
            Ok(())
        },
        |path, item, _| {
            assert_eq!(item.name, "Quasar");
            results.push(path)
        },
    )
    .unwrap();
    results.sort();
    assert_eq!(results, ["other.java", "other.ts", "tail.ts"]);
    assert!(batches.load(std::sync::atomic::Ordering::Relaxed) >= 17);
    assert_eq!(budget.in_use(), 0);
    assert!(
        scan.visit(
            &names,
            language,
            |c| if c.is_some() {
                Err("stale".into())
            } else {
                Ok(())
            },
            |_, _, _| panic!()
        )
        .is_err()
    );
    assert_eq!(budget.in_use(), 0);
}

#[test]
fn provider_pages() {
    let root = Path::new("fixture").canonicalize().unwrap();
    let dirty: Files = (0..251)
        .map(|i| {
            (
                format!("u{i}.ts"),
                format!("export function Quasar{i}() {{}}").into(),
            )
        })
        .collect();
    let names = dirty.keys().cloned().collect::<Vec<_>>();
    let budget = Budget::new(100_000_000);
    let scan = bounded::Scan {
        root: &root,
        session: "s",
        budget: &budget,
        dirty: &dirty,
        query: "Quasar",
    };
    let mut results = std::collections::BTreeSet::new();
    scan.visit(
        &names,
        language,
        |_| Ok(()),
        |path, _, _| {
            results.insert(path);
        },
    )
    .unwrap();
    assert_eq!(results.len(), 251);
}
