use super::Ledger;
use hyper_lsp_core::index::Index;
use serde_json::json;
use std::fs;
use tempfile::tempdir;

fn workspace(related: &[&str]) -> String {
    json!({
        "version": 1, "recent": [], "favorites": ["a", "b"], "removedProjects": [],
        "projectFolders": {"a": {"relatedPaths": related}}
    })
    .to_string()
}

#[test]
fn changed_membership_retires_the_idle_generation_only() {
    let home = tempdir().unwrap();
    let root = tempdir().unwrap();
    let other = tempdir().unwrap();
    let mut ledger = Ledger::open(Some(home.path())).unwrap();
    let before = workspace(&[]);
    let after = workspace(&["D:/library"]);
    let a = ledger
        .authorized("a", Some(&before), root.path(), "one", || 1)
        .unwrap();
    let b = ledger
        .authorized("b", Some(&before), other.path(), "two", || 2)
        .unwrap();
    let stale = ledger.directory(&a, root.path()).unwrap();
    let kept = ledger.directory(&b, other.path()).unwrap();
    drop(Index::open(&stale, &a).unwrap());
    drop(Index::open(&kept, &b).unwrap());
    fs::write(stale.join("other.txt"), b"keep").unwrap();
    ledger.finish().unwrap();

    let mut ledger = Ledger::open(Some(home.path())).unwrap();
    ledger.transition(Some(&before), Some(&after));
    ledger.purge_retired().unwrap();
    assert!(!stale.join("index-v1.sqlite").exists());
    assert_eq!(fs::read(stale.join("other.txt")).unwrap(), b"keep");
    assert!(kept.join("index-v1.sqlite").is_file());
    assert_eq!(
        ledger.authorized("b", Some(&after), other.path(), "two", || 3).unwrap(),
        b
    );
}
