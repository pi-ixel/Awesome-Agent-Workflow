use desktop_java_g1::{Files, Language, bounded};
use hyper_lsp_core::Budget;
use std::{fs, path::Path};
fn lang(p: &str) -> Option<Language> {
    Some(if p.ends_with(".java") {
        Language::Java
    } else if p.ends_with(".rs") || p == "Cargo.toml" {
        Language::Rust
    } else {
        Language::Web
    })
}
#[test]
fn indexed_changes() {
    let root = Path::new("target").join(format!("indexed-{}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let path = root.join("A.java");
    let names = vec!["A.java".to_string()];
    let book = std::sync::Mutex::new(bounded::Hints::default());
    book.lock().unwrap().watcher = Some(1);
    let budget = Budget::new(100_000_000);
    let query = |dirty: &Files| {
        let scan = bounded::Scan {
            root: &root,
            session: "session",
            budget: &budget,
            query: "needle",
            dirty,
        };
        let mut rows = vec![];
        scan.visit_indexed(
            &names,
            lang,
            |_| Ok(()),
            |_, item, _| rows.push(item.name),
            Some(&book),
        )
        .unwrap();
        rows
    };
    let clean = Files::new();
    fs::write(&path, "class Old {}").unwrap();
    assert!(query(&clean).is_empty());
    let overlay: Files = [("A.java".into(), "class Needle {}".into())].into();
    assert_eq!(query(&overlay), ["Needle"]);
    assert!(query(&clean).is_empty());
    fs::write(&path, "class Needle {}").unwrap();
    book.lock().unwrap().remove("a.JAVA");
    assert_eq!(query(&clean), ["Needle"]);
    assert!(book.lock().unwrap().shortlist("NEEDLE").contains("A.java"));
    fs::write(&path, "class Old {}").unwrap();
    book.lock().unwrap().clear();
    assert!(query(&clean).is_empty());
    book.lock().unwrap().watcher = None;
    fs::write(&path, "class Needle {}").unwrap();
    assert_eq!(query(&clean), ["Needle"]);
}
