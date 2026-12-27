//! Compile the production lifecycle module against a narrow stand-in for Tauri.
//! The runtime, Session, domain retirement and project membership checks are real.
use desktop_java_g1::domain::Domain;
use hyper_lsp_core::{Budget, shared::Session};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
mod language_services {
    pub use desktop_java_g1::grants;
}
mod storage_preferences {
    use super::*;
    pub fn read_record(path: &Path) -> Result<BTreeMap<String, Option<String>>> {
        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())
    }
}
type Result<T> = std::result::Result<T, String>;
const STALE: &str = "stale";
static SERIAL: Mutex<()> = Mutex::new(());
static ACTIVE: Mutex<Option<Arc<Scope>>> = Mutex::new(None);
fn released() -> bool {
    ACTIVE.lock().unwrap().is_none()
}
#[derive(Default)]
struct Cache {
    domain: Option<(Domain, Arc<Session>)>,
    related: BTreeMap<PathBuf, Cache>,
}
struct Scope {
    data: PathBuf,
    project: String,
    links: Vec<PathBuf>,
    revoked: AtomicBool,
    cache: Mutex<Cache>,
    cancelled: AtomicBool,
}
impl Scope {
    fn fence_reads(&self) {
        self.cancelled.store(true, Ordering::Release)
    }
    fn invalidate(&self) {
        self.fence_reads()
    }
}
impl Drop for Scope {
    fn drop(&mut self) {
        if self.revoked.load(Ordering::Acquire) {
            lifecycle::retire(self, true)
        }
    }
}
#[path = "../../src-tauri/src/live_navigation/lifecycle.rs"]
mod lifecycle;
#[test]
fn last_reader_and_exit() {
    let _serial = SERIAL.lock().unwrap();
    let root = std::env::temp_dir().join(format!(
        "aaw-hook-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(root.join("configuration")).unwrap();
    let project = "d:/demo";
    let prior =
        r#"{"version":1,"recent":[{"path":"D:/demo"}],"favorites":[],"removedProjects":[]}"#;
    let removed =
        r#"{"version":1,"recent":[],"favorites":[],"removedProjects":[{"path":"D:/demo"}]}"#;
    let prefs = |value: &str| {
        std::fs::write(
            root.join("configuration/preferences.json"),
            serde_json::json!({"aaw-desktop/workspace/v1":value}).to_string(),
        )
        .unwrap()
    };
    let attach = || {
        let d = Domain::open(&root, "test", Arc::new(Budget::new(100_000_000)), None).unwrap();
        let s = d.session("current").unwrap();
        let grant = Arc::new(Scope {
            data: root.clone(),
            project: project.into(),
            links: vec![root.join("related")],
            revoked: AtomicBool::new(false),
            cancelled: AtomicBool::new(false),
            cache: Mutex::new(Cache {
                domain: Some((d, s.clone())),
                ..Default::default()
            }),
        });
        *ACTIVE.lock().unwrap() = Some(grant.clone());
        (grant, s)
    };
    prefs(prior);
    assert!(lifecycle::check_project(&root, project).is_ok());
    let (live, s) = attach();
    let lock = live.cache.lock().unwrap();
    lifecycle::workspace_will_change(&root, Some(prior), Some(removed));
    assert!(released());
    assert!(live.cancelled.load(Ordering::Acquire));
    drop(lock);
    drop(live);
    assert_eq!(s.handle().revision(), u64::MAX);
    prefs(removed);
    assert!(lifecycle::check_project(&root, project).is_err());
    prefs(prior);
    let (live, _s) = attach();
    // Changing conversations does not change this grant. A changed project
    // folder set must revoke both the main and related roots.
    lifecycle::workspace_will_change(&root, Some(prior), Some(prior));
    assert!(!released());
    let changed = r#"{"version":1,"recent":[{"path":"D:/demo"}],"favorites":[],"removedProjects":[],"projectFolders":{"d:/demo":{"relatedPaths":["d:/other"]}}}"#;
    lifecycle::workspace_will_change(&root, Some(prior), Some(changed));
    assert!(released());
    drop(live);
    let (live, _s) = attach();
    lifecycle::shutdown();
    assert!(released() && lifecycle::closing());
    assert!(live.cache.lock().unwrap().domain.is_none());
    assert!(lifecycle::check_project(&root, project).is_err());
}
#[test]
fn native_policy_restart_and_disable() {
    let _serial = SERIAL.lock().unwrap();
    use desktop_java_g1::{Files, Language::Java};
    use hyper_lsp_core::Cancellation;
    let base = std::env::temp_dir().join(format!(
        "aaw-native-policy-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let root = base.join("project");
    let home = base.join("private");
    for path in [&root, &home, &base.join("configuration")] {
        std::fs::create_dir_all(path).unwrap();
    }
    let doc = r#"{"version":1,"recent":[{"path":"D:/demo"}],"favorites":[],"removedProjects":[]}"#;
    std::fs::write(
        base.join("configuration/preferences.json"),
        serde_json::json!({"aaw-desktop/workspace/v1":doc}).to_string(),
    )
    .unwrap();
    let budget = Arc::new(Budget::new(100_000_000));
    let src = "class Item { void work() {} }";
    std::fs::write(root.join("Item.java"), src).unwrap();
    for (i, accept, expected) in [
        (1, false, 1),
        (2, true, 1),
        (3, true, 0),
        (4, false, 1),
        (5, true, 1),
    ] {
        assert_eq!(lifecycle::policy(&base, Some(&home), accept), accept);
        let mut d = lifecycle::open_domain(
            &base,
            "d:/demo",
            &root,
            &root,
            "volume/file",
            budget.clone(),
            || i,
        )
        .unwrap();
        let text = std::fs::read_to_string(root.join("Item.java")).unwrap();
        let files: Files = [("Item.java".into(), text.into())].into();
        d.save(Java, &files).unwrap();
        let w = d.bind(Java, "a", d.session("a").unwrap(), None).unwrap();
        assert!(
            !w.outline("Item.java", src, None, &|| 1, &Cancellation::default())
                .unwrap()
                .unwrap()
                .items
                .is_empty()
        );
        assert_eq!(d.parses()[0], expected);
        if expected == 0 {
            assert!(d.stats().unwrap().0 > 0)
        }
        drop(w);
        drop(d);
        lifecycle::finish_registry();
    }
}
#[path = "../../src-tauri/src/live_navigation/private.rs"]
mod private;
#[cfg(windows)]
#[test]
fn owner_directory_is_rechecked() {
    let base = std::env::temp_dir().join(format!("aaw-owner-{}", std::process::id()));
    std::fs::create_dir_all(&base).unwrap();
    assert!(private::home(&base, &base.join("else"), true).is_none());
    let home = private::home(&base, &base, true).unwrap();
    assert_eq!(Some(home.clone()), private::home(&base, &base, false));
    assert_ne!(
        private::physical(&base).unwrap(),
        private::physical(&home).unwrap()
    );
    let other = base.join("untrusted");
    std::fs::create_dir_all(other.join("navigation-v1")).unwrap();
    assert!(private::home(&other, &other, true).is_none());
}
#[path = "../../src-tauri/src/live_navigation/memory.rs"]
mod memory;
#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
fn resident_tree_snapshot() {
    assert!(memory::tree_pws().is_some_and(|n| n > 0))
}
