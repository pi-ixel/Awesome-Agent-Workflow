use desktop_java_g1::grants::{Ledger, changed, removed};
use serde_json::json;
use std::{fs, path::PathBuf};
const ID: &str = "//aaw-project/12345678-1111-4444-8888-123456789abc/D%3A%2Frepo";
fn dir() -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "aaw-grant-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&p).unwrap();
    p
}
fn state(present: bool, related: &str) -> String {
    let mut s = json!({"version":1,"recent":[],"favorites":[],"removedProjects":[],"projectFolders":{(ID):{"relatedPaths":[related]}}});
    s[if present { "recent" } else { "removedProjects" }] = json!([{"path":ID}]);
    s.to_string()
}
#[test]
fn rejects_untrusted_and_busy() {
    let home = dir();
    let root = dir();
    assert!(Ledger::open(None).is_err());
    assert!(Ledger::open(Some(&home.join("missing"))).is_err());
    let mut l = Ledger::open(Some(&home)).unwrap();
    assert!(Ledger::open(Some(&home)).is_err());
    let good = state(true, "D:/lib");
    for s in [
        None,
        Some("broken"),
        Some("{}"),
        Some(state(false, "D:/lib").as_str()),
    ] {
        assert!(l.authorized(ID, s, &root, "root", || 1).is_err());
    }
    assert!(l.authorized(ID, Some(&good), &home, "root", || 1).is_err());
    assert!(l.authorized(ID, Some(&good), &root, "", || 1).is_err());
    assert!(
        l.authorized("D:/repo", Some(&good), &root, "ok", || 1)
            .is_err()
    );
}
#[test]
fn clean_reopen_retains_authorized_generation_only() {
    let home = dir();
    let root = dir();
    let mut l = Ledger::open(Some(&home)).unwrap();
    let good = state(true, "D:/lib");
    let id = l
        .authorized(ID, Some(&good), &root, "file-a", || 1)
        .unwrap();
    l.finish().unwrap();
    let mut l = Ledger::open(Some(&home)).unwrap();
    assert_eq!(
        l.authorized(ID, Some(&good), &root, "file-a", || 2)
            .unwrap(),
        id
    );
    let b = l
        .authorized(ID, Some(&good), &root, "file-b", || 3)
        .unwrap();
    assert_ne!(id, b);
    let c = l
        .authorized(ID, Some(&good), &dir(), "file-b", || 4)
        .unwrap();
    assert_ne!(b, c);
    l.revoke(ID);
    assert_ne!(
        c,
        l.authorized(ID, Some(&good), &root, "file-b", || 5)
            .unwrap()
    );
}
#[test]
fn removal_readd_and_related_change_rotate() {
    let home = dir();
    let root = dir();
    let good = state(true, "D:/lib");
    let deleted = state(false, "D:/lib");
    let other = state(true, "D:/other");
    let mut l = Ledger::open(Some(&home)).unwrap();
    let old = l.authorized(ID, Some(&good), &root, "a", || 1).unwrap();
    assert!(removed(Some(&deleted), ID));
    assert!(changed(Some(&good), Some(&deleted), ID));
    l.transition(Some(&good), Some(&deleted));
    l.transition(Some(&deleted), Some(&good));
    let new = l.authorized(ID, Some(&good), &root, "a", || 2).unwrap();
    assert_ne!(old, new);
    l.transition(Some(&good), Some(&other));
    l.transition(Some(&other), Some(&good));
    assert_ne!(
        l.authorized(ID, Some(&good), &root, "a", || 3).unwrap(),
        new
    );
}
#[test]
fn unclean_or_corrupt_cannot_recover_generation() {
    let home = dir();
    let root = dir();
    let good = state(true, "D:/lib");
    let mut l = Ledger::open(Some(&home)).unwrap();
    let a = l.authorized(ID, Some(&good), &root, "a", || 1).unwrap();
    l.finish().unwrap();
    drop(Ledger::open(Some(&home)).unwrap());
    let mut l = Ledger::open(Some(&home)).unwrap();
    assert_ne!(l.authorized(ID, Some(&good), &root, "a", || 2).unwrap(), a);
    drop(l);
    fs::write(home.join("grants-v1"), b"damaged").unwrap();
    assert!(Ledger::open(Some(&home)).is_err());
}
#[test]
fn ordinary_paths_and_metadata_only_updates() {
    let before = json!({"version":1,"recent":[{"path":"D:\\Repo","openedAt":"yesterday"}],"favorites":[],"removedProjects":[]});
    let mut after = before.clone();
    after["recent"][0]["openedAt"] = json!("today");
    assert!(!changed(
        Some(&before.to_string()),
        Some(&after.to_string()),
        "d:/repo"
    ));
    after["recent"] = json!([]);
    assert!(changed(
        Some(&before.to_string()),
        Some(&after.to_string()),
        "d:/repo"
    ));
}
#[test]
fn missing_membership_invalidates_previous_generation() {
    let home = dir();
    let root = dir();
    let mut l = Ledger::open(Some(&home)).unwrap();
    let good = state(true, "D:/lib");
    let first = l.authorized(ID, Some(&good), &root, "root", || 1).unwrap();
    assert!(l.authorized(ID, None, &root, "root", || 2).is_err());
    l.finish().unwrap();
    let mut reopened = Ledger::open(Some(&home)).unwrap();
    assert_ne!(
        first,
        reopened
            .authorized(ID, Some(&good), &root, "root", || 3)
            .unwrap()
    );
}

#[test]
fn second_writer_fences_clean_exit() {
    let home = dir();
    let root = dir();
    let good = state(true, "D:/lib");
    let mut one = Ledger::open(Some(&home)).unwrap();
    let generation = one.authorized(ID, Some(&good), &root, "id", || 1).unwrap();
    Ledger::fence(&home).unwrap();
    assert!(!one.current());
    assert!(one.finish().is_err());
    let mut two = Ledger::open(Some(&home)).unwrap();
    assert_ne!(
        generation,
        two.authorized(ID, Some(&good), &root, "id", || 2).unwrap()
    );
}

#[cfg(windows)]
#[test]
fn quota_sees_all_registered_generations_without_reauthorizing_them() {
    use hyper_lsp_core::index::Index;
    let home = dir();
    let root = dir();
    let mut ledger = Ledger::open(Some(&home)).unwrap();
    let good = state(true, "D:/lib");
    let token = ledger
        .authorized(ID, Some(&good), &root, "a", || 1)
        .unwrap();
    let first = ledger.directory(&token, &root).unwrap();
    drop(Index::open(&first, "a").unwrap());
    ledger.revoke(ID);
    let token = ledger
        .authorized(ID, Some(&good), &root, "b", || 2)
        .unwrap();
    let second = ledger.directory(&token, &root).unwrap();
    let live = Index::open(&second, "b").unwrap();
    let unregistered = home.join("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    drop(Index::open(&unregistered, "unknown").unwrap());
    assert_eq!(ledger.registered().unwrap().len(), 2);
    assert!(ledger.trim(0).is_err());
    assert!(!first.join("index-v1.sqlite").exists());
    assert!(second.join("index-v1.sqlite").exists());
    assert!(unregistered.join("index-v1.sqlite").exists());
    drop(live);
    drop(ledger);
    let mut cold = Ledger::open(Some(&home)).unwrap();
    assert_eq!(cold.registered().unwrap().len(), 2);
    assert_ne!(
        cold.authorized(ID, Some(&good), &root, "b", || 3).unwrap(),
        token
    );
}
