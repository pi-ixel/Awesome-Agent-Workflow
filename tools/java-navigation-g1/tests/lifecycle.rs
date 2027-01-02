//! Compile the production lifecycle module against a narrow stand-in for Tauri.
//! The runtime, Session, domain retirement and project membership checks are real.
use language_services::domain::Domain;
use hyper_lsp_core::{Budget, shared::Session};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
// Only the UI preference mask and per-process nonce source are stand-ins.
// Generation comparison, private directories, grants and retirement use production code.
mod settings {
    static MASK: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
    pub fn running() -> bool {
        MASK.load(super::Ordering::Acquire) != 0
    }
    pub fn set_mask(mask: u8) {
        MASK.store(mask, super::Ordering::Release);
    }
}
mod uuid {
    pub struct Uuid(u128);
    impl Uuid {
        pub fn new_v4() -> Self {
            static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
            Self(NEXT.fetch_add(1, super::Ordering::Relaxed) as u128)
        }
        pub fn as_u128(&self) -> u128 {
            self.0
        }
    }
}
// Compile both production modules in one crate, as Desktop does. This keeps
// the generation check private to its crate, including in the fixture.
#[allow(dead_code)]
#[path = "../../../src-tauri/src/language_services/mod.rs"]
mod language_services;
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
struct SavedRust {
    domain: Domain,
}
#[derive(Default)]
struct Cache {
    saved_rust: Option<SavedRust>,
    domain: Option<(Domain, Arc<Session>)>,
    related: BTreeMap<PathBuf, Cache>,
}
struct Scope {
    root: PathBuf,
    ticket: String,
    data: PathBuf,
    project: String,
    links: Vec<PathBuf>,
    revoked: AtomicBool,
    cache: Mutex<Cache>,
    cancelled: AtomicBool,
}
impl Scope {
    fn verify(&self) -> Result<()> {
        if self.revoked.load(Ordering::Acquire)
            || lifecycle::fenced(&self.data)
            || !self.root.is_dir()
        {
            return Err(STALE.into());
        }
        lifecycle::check_project(&self.data, &self.project)
    }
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
#[path = "../../../src-tauri/src/live_navigation/lifecycle.rs"]
mod lifecycle;
#[test]
fn last_reader_and_exit() {
    // Shutdown intentionally cannot be reversed within a process.
    const CHILD: &str = "AAW_G1_EXIT_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "last_reader_and_exit", "--nocapture"])
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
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
            root: root.clone(),
            ticket: uuid::Uuid::new_v4().as_u128().to_string(),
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
#[cfg(windows)]
#[test]
fn native_policy_restart_and_disable() {
    let _serial = SERIAL.lock().unwrap();
    use language_services::{Files, Language::Java};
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
    for path in [&root, &base.join("configuration")] {
        std::fs::create_dir_all(path).unwrap();
    }
    let home = private::home(&base, &base, true).unwrap();
    let project = root.to_str().unwrap().replace('\\', "/").to_lowercase();
    let doc = serde_json::json!({"version":1,"recent":[{"path":project}],"favorites":[],"removedProjects":[]}).to_string();
    let root = root.canonicalize().unwrap();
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
        // Memory-only access must not silently purge an authorized store.
        (5, true, 0),
        // The explicit clear below must prevent reuse even with identical bytes.
        (6, true, 1),
    ] {
        assert_eq!(lifecycle::policy(&base, Some(&home), accept), accept);
        let scope = Arc::new(Scope {
            data: base.clone(),
            project: project.clone(),
            root: root.clone(),
            ticket: format!("policy-{i}"),
            links: vec![],
            revoked: AtomicBool::new(false),
            cancelled: AtomicBool::new(false),
            cache: Mutex::default(),
        });
        *ACTIVE.lock().unwrap() = Some(scope.clone());
        let mut d = lifecycle::open_domain(&scope, &root, budget.clone()).unwrap();
        assert_eq!(d.storage_ready(), accept);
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
        if i == 5 {
            lifecycle::clear(&scope, &mut scope.cache.lock().unwrap()).unwrap();
        }
        ACTIVE.lock().unwrap().take();
        lifecycle::finish_registry();
    }
}
#[path = "../../../src-tauri/src/live_navigation/private.rs"]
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
#[path = "../../../src-tauri/src/live_navigation/memory.rs"]
mod memory;
#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
fn resident_tree_snapshot() {
    assert!(memory::tree_pws().is_some_and(|n| n > 0))
}
