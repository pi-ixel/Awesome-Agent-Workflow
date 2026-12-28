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

#[test]
fn replacement_and_failed_revalidation_do_not_strand_previous_databases() {
    let home = tempdir().unwrap();
    let root = tempdir().unwrap();
    let project = workspace(&[]);
    let mut ledger = Ledger::open(Some(home.path())).unwrap();
    let first = ledger
        .authorized("a", Some(&project), root.path(), "original", || 1)
        .unwrap();
    let stale = ledger.directory(&first, root.path()).unwrap();
    drop(Index::open(&stale, &first).unwrap());

    let next = ledger
        .authorized("a", Some(&project), root.path(), "replaced", || 2)
        .unwrap();
    let kept = ledger.directory(&next, root.path()).unwrap();
    drop(Index::open(&kept, &next).unwrap());
    ledger.purge_retired().unwrap();
    assert!(!stale.join("index-v1.sqlite").exists());
    assert!(kept.join("index-v1.sqlite").is_file());

    assert!(ledger.authorized("a", None, root.path(), "replaced", || 3).is_err());
    ledger.purge_retired().unwrap();
    assert!(!kept.join("index-v1.sqlite").exists());
}

#[test]
fn retry_busy_retirement_after_restart_without_touching_live_or_unmarked_indexes() {
    let home = tempdir().unwrap();
    let root = tempdir().unwrap();
    let project = workspace(&[]);
    let mut ledger = Ledger::open(Some(home.path())).unwrap();
    let first = ledger
        .authorized("a", Some(&project), root.path(), "one", || 1)
        .unwrap();
    let busy = ledger.directory(&first, root.path()).unwrap();
    let reader = Index::open(&busy, &first).unwrap();
    ledger.revoke("a");
    assert!(ledger.purge_retired().is_err());
    assert!(busy.join("index-v1.sqlite").is_file());

    let second = ledger
        .authorized("a", Some(&project), root.path(), "one", || 2)
        .unwrap();
    let current = ledger.directory(&second, root.path()).unwrap();
    drop(Index::open(&current, &second).unwrap());
    let unrelated = home.path().join("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    drop(Index::open(&unrelated, "not-managed").unwrap());
    ledger.finish().unwrap();

    let mut restarted = Ledger::open(Some(home.path())).unwrap();
    assert!(restarted.purge_retired().is_err(), "the first database is still locked");
    drop(reader);
    restarted.purge_retired().unwrap();
    assert!(!busy.join("index-v1.sqlite").exists());
    assert!(current.join("index-v1.sqlite").is_file());
    assert!(unrelated.join("index-v1.sqlite").is_file());
    assert_eq!(
        restarted.authorized("a", Some(&project), root.path(), "one", || 3).unwrap(),
        second
    );
}

#[test]
fn clean_v1_keeps_its_live_generation_and_never_adopts_an_unmarked_directory() {
    let home = tempdir().unwrap();
    let root = tempdir().unwrap();
    let project = workspace(&[]);
    let token = format!("{:032x}", 42);
    let payload = json!({
        "a": {
            "identity": [root.path().canonicalize().unwrap(), "one", {"relatedPaths": []}],
            "generation": &token
        }
    });
    fs::write(home.path().join("grants-v1"), format!("{payload}\nclean-v1")).unwrap();
    let mut ledger = Ledger::open(Some(home.path())).unwrap();
    let current = ledger
        .authorized("a", Some(&project), root.path(), "one", || 2)
        .unwrap();
    assert_eq!(current, token);
    let unrelated = home.path().join(&token);
    drop(Index::open(&unrelated, "unknown").unwrap());
    assert!(ledger.directory(&current, root.path()).is_err());
    assert!(!unrelated.join("registered-v1").exists());
    ledger.revoke("a");
    assert!(ledger.purge_retired().is_err());
    assert!(unrelated.join("index-v1.sqlite").is_file());
}

#[test]
fn a_new_live_grant_protects_its_database_on_every_busy_retry() {
    let home = tempdir().unwrap();
    let root = tempdir().unwrap();
    let project = workspace(&[]);
    let mut ledger = Ledger::open(Some(home.path())).unwrap();
    let old = ledger.authorized("a", Some(&project), root.path(), "first", || 17).unwrap();
    let dir = ledger.directory(&old, root.path()).unwrap();
    let hold = Index::open(&dir, &old).unwrap();
    ledger.revoke("a");
    assert!(ledger.purge_retired().is_err());

    // Even a stale or duplicated nonce must never turn an old pending deletion
    // back into a current project's index.
    assert!(ledger.authorized("a", Some(&project), root.path(), "new", || 17).is_err());
    let fresh = ledger.authorized("a", Some(&project), root.path(), "new", || 18).unwrap();
    let current = ledger.directory(&fresh, root.path()).unwrap();
    drop(Index::open(&current, &fresh).unwrap());
    assert!(ledger.authorized("b", Some(&project), root.path(), "new", || 18).is_err());
    drop(hold);
    ledger.purge_retired().unwrap();
    assert!(!dir.join("index-v1.sqlite").exists());
    assert!(current.join("index-v1.sqlite").is_file());
}

const PHYSICAL: &str = "12345678000000000000000a0000000000000001";
const OLD: u128 = 0x12345678_4321_4321_8321_123456789abc;

fn interrupted(home: &std::path::Path, root: &std::path::Path) -> (String, String, String) {
    let project = super::key(root.to_str().unwrap());
    let snapshot = json!({
        "version": 1, "recent": [{"path": &project}], "favorites": [], "removedProjects": [],
    }).to_string();
    let mut ledger = Ledger::open(Some(home)).unwrap();
    let token = ledger.authorized(&project, Some(&snapshot), root, PHYSICAL, || OLD).unwrap();
    let dir = ledger.directory(&token, root).unwrap();
    drop(Index::open(&dir, &token).unwrap());
    ledger.finish().unwrap();
    let file = home.join("grants-v1");
    let raw = fs::read_to_string(&file).unwrap();
    let payload = raw.strip_suffix("\nclean-v1").unwrap().to_owned();
    fs::write(file, &payload).unwrap();
    (project, snapshot, payload)
}

#[test]
fn uncommitted_ledger_archives_once_and_reauthorizes_without_reusing_old_grants() {
    for suffix in ["", "\n", "\nclean-", "\nclean-v"] {
        let home = tempdir().unwrap();
        let root = tempdir().unwrap();
        let (project, snapshot, payload) = interrupted(home.path(), root.path());
        let bytes = payload + suffix;
        let file = home.path().join("grants-v1");
        let archive = home.path().join("grants-v1.uncommitted");
        fs::write(&file, &bytes).unwrap();
        let mut ledger = Ledger::open(Some(home.path())).unwrap();
        assert_eq!(fs::read_to_string(&archive).unwrap(), bytes);
        assert!(Ledger::open(Some(home.path())).is_err());
        let token = ledger.authorized(&project, Some(&snapshot), root.path(), PHYSICAL, || 77).unwrap();
        assert_eq!(token, format!("{:032x}", 77));
        ledger.purge_retired().unwrap();
        assert!(!home.path().join(format!("{OLD:032x}/index-v1.sqlite")).exists());
        ledger.finish().unwrap();
        // Crash after syncing the archive, before truncating the input.
        fs::write(&file, &bytes).unwrap();
        Ledger::open(Some(home.path())).unwrap().finish().unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "{}\nclean-v1");
        assert_eq!(fs::read_to_string(archive).unwrap(), bytes);
    }
}

#[test]
fn uncommitted_ledger_refuses_ambiguous_bytes_links_and_failed_backups() {
    let home = tempdir().unwrap();
    let root = tempdir().unwrap();
    let (_, _, payload) = interrupted(home.path(), root.path());
    let file = home.path().join("grants-v1");
    let archive = home.path().join("grants-v1.uncommitted");
    let reject = |raw: &str| {
        fs::write(&file, raw).unwrap();
        assert!(Ledger::open(Some(home.path())).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), raw);
    };
    for raw in ["{}", "{}\ncle", "{", &payload[..payload.len() - 1],
        &(payload.clone() + "\nother"), &payload.replace(PHYSICAL, "foreign")] {
        reject(raw);
    }
    assert!(!archive.exists());
    let alias = home.path().join("foreign");
    fs::hard_link(&file, &alias).unwrap();
    reject(&payload);
    fs::remove_file(&alias).unwrap();
    assert!(!archive.exists());
    fs::create_dir(&archive).unwrap();
    reject(&payload);
    fs::remove_dir(&archive).unwrap();
    fs::write(&archive, "different").unwrap();
    reject(&payload);
    assert_eq!(fs::read_to_string(&archive).unwrap(), "different");
    fs::remove_file(&archive).unwrap();
    fs::write(&alias, &payload).unwrap();
    fs::hard_link(&alias, &archive).unwrap();
    reject(&payload);
    fs::remove_file(&archive).unwrap();
    fs::remove_file(home.path().join(format!("{OLD:032x}/registered-v1"))).unwrap();
    reject(&payload);
    assert!(!archive.exists());
}
