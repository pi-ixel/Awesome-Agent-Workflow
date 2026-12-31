use super::*;
use std::sync::atomic::AtomicU8;

static FLAGS: AtomicU8 = AtomicU8::new(0);
static CHOICE: Mutex<()> = Mutex::new(());
pub(super) fn running() -> bool {
    FLAGS.load(Ordering::Acquire) & 7 != 0
}
pub(super) fn set_mask(mask: u8) -> bool {
    FLAGS.swap(mask, Ordering::AcqRel) != mask
}
fn bit(lang: Language) -> u8 {
    match lang {
        Language::Java => 1,
        Language::Web => 2,
        Language::Rust => 4,
    }
}
pub(super) fn enabled(lang: Language) -> bool {
    FLAGS.load(Ordering::Acquire) & bit(lang) != 0
}
pub(super) fn http() -> bool {
    FLAGS.load(Ordering::Acquire) & 11 == 11
}

pub(super) async fn dispatch(view: tauri::Webview, input: Value) -> Result<Value> {
    if let Some(isolated) = view.try_state::<IsolatedData>() {
        // Only the native test shell may use its own disposable profile.
        if !cfg!(test) || input["action"] != "flags" {
            return Err(STALE.into());
        }
        let data = crate::storage_location::strip_verbatim_prefix(&isolated.0);
        let app = view.app_handle().clone();
        if crate::storage_location::data_dir(&app)? != data {
            return Err(STALE.into());
        }
        lifecycle::set_local(&data);
        return tauri::async_runtime::spawn_blocking(move || apply(app, data.clone(), data, input))
            .await
            .map_err(|e| e.to_string())?;
    }
    let app = view.app_handle().clone();
    let data = crate::storage_location::data_dir(&app)?;
    let local = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || apply(app, data, local, input))
        .await
        .map_err(|e| e.to_string())?
}
fn apply(app: tauri::AppHandle, data: PathBuf, local: PathBuf, input: Value) -> Result<Value> {
    let _choice = CHOICE.lock().map_err(|_| STALE)?;
    let op = input["action"].as_str().ok_or(STALE)?;
    let writer = crate::storage_preferences::WRITER
        .lock()
        .map_err(|_| STALE)?;
    if lifecycle::closing() || crate::storage_location::data_dir(&app)? != data {
        return Err(STALE.into());
    }
    let scope = active().filter(|s| s.data == data && s.verify().is_ok());
    let mut reset = false;
    match op {
        "flags" => {
            let mask = input["mask"].as_u64().filter(|n| *n < 16).ok_or(STALE)? as u8;
            reset = set_mask(mask);
        }
        "clear" => {
            let s = scope
                .as_ref()
                .filter(|s| input["session"] == s.ticket)
                .ok_or(STALE)?;
            s.fence_reads();
            reset = true;
        }
        "status" => {}
        _ => return Err(STALE.into()),
    }
    drop(writer);

    let mut loaded = 0u8;
    let mut stats: Option<(u64, u64, u64)> = None;
    let mut files = 0;
    let mut parses = None;
    let mut persistent = false;
    let mut storage_error = None;
    let mut allowed = false;
    if let Some(s) = scope {
        if reset {
            // Revoke independent editor reads before waiting on the analyzer lock.
            s.fence_reads();
            let mut c = s.cache.lock().map_err(|_| STALE)?;
            if !active().is_some_and(|a| Arc::ptr_eq(&a, &s)) {
                return Err(STALE.into());
            }
            let cleared = if op == "clear" {
                lifecycle::clear(&s, &mut c)
            } else {
                Ok(())
            };
            *c = Cache::default();
            drop(c);
            s.invalidate();
            cleared?;
        }
        s.verify()?;
        let c = s.cache.lock().map_err(|_| STALE)?;
        if running() {
            storage_error = lifecycle::storage_error(&s);
            allowed = lifecycle::permitted(&data) && storage_error.is_none();
        }
        for (lang, _) in &c.workers {
            loaded |= bit(*lang)
        }
        files = c.disk.len();
        #[cfg(windows)]
        if let Some((d, _)) = &c.domain {
            stats = d.stats().ok()
        }
        if let Some((d, _)) = &c.domain {
            persistent = d.storage_ready();
            if !persistent {
                storage_error = Some(lifecycle::UNAVAILABLE);
                allowed = false;
            }
            parses = Some(d.parses())
        }
        if !active().is_some_and(|a| Arc::ptr_eq(&a, &s)) {
            return Err(STALE.into());
        }
    }
    let supported = cfg!(windows) && lifecycle::profile_local(&data) == Some(local.as_path());
    let index_path = supported
        .then(|| display_path(&local.join("navigation-v1")));
    Ok(
        json!({"indexPath":index_path,"persistent":persistent,"storageError":storage_error,
            "allowed":allowed,"quotaFailed":lifecycle::quota_failed(),"mask":FLAGS.load(Ordering::Acquire),"loaded":loaded,"files":files,"stats":stats,"parses":parses,"treeBytes":memory::tree_pws(),"used":BUDGET.get().map_or(0,|b|b.in_use()),"supported":supported}),
    )
}

#[cfg(test)]
pub(crate) fn check_source_masks(check: impl Fn(bool)) {
    // Serialize explicit startup states for the file scanner tests. Other
    // navigation tests that change language flags run in isolated processes.
    let _choice = CHOICE.lock().unwrap();
    struct Restore(u8);
    impl Drop for Restore {
        fn drop(&mut self) {
            set_mask(self.0);
        }
    }
    let _restore = Restore(FLAGS.load(Ordering::Acquire));
    set_mask(0);
    check(false);
    set_mask(bit(Language::Java) | bit(Language::Web));
    check(true);
}
