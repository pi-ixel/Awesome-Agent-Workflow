use super::*;
use crate::language_services::grants::{self, Ledger};
use std::sync::atomic::AtomicBool;
// The native migration lock pins the active preferences path for the process.
static PROFILE: std::sync::OnceLock<(PathBuf, PathBuf)> = std::sync::OnceLock::new();
pub(crate) fn set_profile(data: &Path, local: &Path) {
    let _ = PROFILE.set((data.to_owned(), local.to_owned()));
}
pub(crate) fn set_local(data: &Path) {
    set_profile(data, data);
}
pub(super) fn profile_local(data: &Path) -> Option<&'static Path> {
    let (active, local) = PROFILE.get()?;
    (active.as_path() == data).then_some(local.as_path())
}
fn index_home(data: &Path, create: bool) -> Option<PathBuf> {
    // The private index stays at the OS local profile, never the migration
    // target. The latter can be removable, remote or shared.
    let local = profile_local(data)?;
    private::home(local, local, create)
}
fn inactive_change(data: &Path, edit: impl FnOnce(&mut Ledger)) {
    if let Some(home) = index_home(data, false)
        && home.join("grants-v1").exists()
    {
        match Ledger::open(Some(&home)) {
            Ok(mut offline) => {
                edit(&mut offline);
                if offline.purge_retired().is_err() {
                    eprintln!("navigation: retired index cleanup incomplete");
                }
                let _ = offline.finish();
            }
            Err(_) => {
                let _ = Ledger::fence(&home);
            }
        }
    }
}
static QUOTA_FAILED: AtomicBool = AtomicBool::new(false);
pub(super) fn quota_failed() -> bool {
    QUOTA_FAILED.load(Ordering::Acquire)
}
fn maintain(ledger: &Ledger) -> bool {
    #[cfg(windows)]
    let ok = ledger.trim(hyper_lsp_core::index::GLOBAL_BYTES).is_ok();
    #[cfg(not(windows))]
    let ok = false;
    QUOTA_FAILED.store(!ok, Ordering::Release);
    ok
}
static EXITING: AtomicBool = AtomicBool::new(false);
// Created lazily for an authorized primary root. Never supplied by a renderer.
static REGISTRY: Mutex<Option<(PathBuf, Ledger)>> = Mutex::new(None);
pub(super) fn closing() -> bool {
    EXITING.load(Ordering::Acquire)
}
pub(super) fn check_project(data: &Path, project: &str) -> Result<()> {
    if closing() {
        return Err(STALE.into());
    }
    let prefs: std::collections::BTreeMap<String, Option<String>> =
        crate::storage_preferences::read_record(&data.join("configuration/preferences.json"))?;
    if !grants::listed(
        prefs
            .get("aaw-desktop/workspace/v1")
            .and_then(Option::as_deref),
        project,
    ) {
        return Err(STALE.into());
    }
    Ok(())
}
fn revoke_cached(c: &Cache) -> bool {
    let live = c.domain.as_ref().is_none_or(|(domain, _)| domain.revoke().is_ok());
    let pending = c.saved_rust.as_ref().is_none_or(|saved| saved.domain.revoke().is_ok());
    live && pending
}
fn release_domains(c: &mut Cache, revoke: bool) {
    for related in c.related.values_mut() {
        release_domains(related, revoke)
    }
    if revoke && !revoke_cached(c) {
        eprintln!("navigation: revoked domain cleanup incomplete");
    }
    *c = Cache::default();
}
pub(super) fn retire(s: &Scope, revoke: bool) {
    // ACTIVE is already detached. Never hold the dispatch lock while waiting for
    // a reader, which must observe the failed ticket before returning.
    s.fence_reads();
    if let Ok(mut cache) = s.cache.lock() {
        release_domains(&mut cache, revoke)
    }
    s.invalidate();
    if revoke
        && let Ok(mut slot) = REGISTRY.lock()
        && let Some((dir, ledger)) = slot.as_mut()
        && *dir == s.data && ledger.purge_retired().is_err()
    {
        eprintln!("navigation: retired index cleanup incomplete");
    }
}
fn revoke_matching(data: &Path, affected: impl FnOnce(&Scope) -> bool) {
    let Ok(mut slot) = ACTIVE.lock() else { return };
    let Some(scope) = slot.as_ref() else { return };
    if scope.data != data || !affected(scope) {
        return;
    }
    // 在新授权可绑定之前停止旧清单和编辑请求。释放域必须在派发锁之外。
    scope.revoked.store(true, Ordering::Release);
    scope.fence_reads();
    let old = slot.take();
    drop(slot);
    drop(old);
}
pub(crate) fn workspace_will_change(data: &Path, before: Option<&str>, after: Option<&str>) {
    if before == after {
        return;
    }
    revoke_matching(data, |s| {
        grants::changed(before, after, &s.project)
            && (grants::removed(after, &s.project)
                || grants::listed(before, &s.project)
                || !s.links.is_empty())
    });
    if let Ok(mut slot) = REGISTRY.lock()
        && let Some((dir, registry)) = slot.as_mut()
        && dir.as_path() == data
    {
        registry.transition(before, after);
        let _ = registry.purge_retired();
    } else {
        inactive_change(data, |l| l.transition(before, after));
    }
}
pub(crate) fn shutdown() {
    EXITING.store(true, Ordering::Release);
    let scope = ACTIVE.lock().ok().and_then(|mut slot| slot.take());
    if let Some(old) = scope {
        retire(&old, false)
    }
    finish_registry();
}
pub(super) fn finish_registry() {
    if let Ok(mut slot) = REGISTRY.lock()
        && let Some((_, mut ledger)) = slot.take()
        && released()
    {
        if ledger.purge_retired().is_err() | !maintain(&ledger) {
            eprintln!("navigation: cache disk maintenance incomplete")
        }
        if ledger.finish().is_err() {
            eprintln!("navigation: grant registry not committed")
        }
    }
}
// Caller serializes changes with workspace writes and new bindings.
pub(super) fn fenced(data: &Path) -> bool {
    REGISTRY.lock().map_or(true, |slot| {
        slot.as_ref()
            .is_some_and(|(dir, ledger)| dir == data && !ledger.current())
    })
}
pub(super) fn permitted(data: &Path) -> bool {
    REGISTRY.lock().is_ok_and(|slot| {
        slot.as_ref()
            .is_some_and(|(dir, l)| dir == data && l.current())
    })
}
pub(super) const OPEN_BUSY: &str = "本地索引初始化资源暂时不足";
pub(super) const UNAVAILABLE: &str = "无法使用本地索引。请检查本机应用目录下 navigation-v1 的访问权限、磁盘空间和其他正在使用该目录的实例。";
const CLEANUP: &str = "无法完成本地索引清理。请关闭其他实例并检查索引目录权限。";
static FAILURE: Mutex<Option<(String, &'static str)>> = Mutex::new(None);

pub(super) fn storage_error(scope: &Scope) -> Option<&'static str> {
    FAILURE.lock().ok()?.as_ref().filter(|(ticket, _)| ticket == &scope.ticket).map(|(_, msg)| *msg)
}

fn track<T>(scope: &Scope, result: Result<T>, message: &'static str) -> Result<T> {
    if let Ok(mut failure) = FAILURE.lock() {
        *failure = result.as_ref().is_err_and(|e| e != OPEN_BUSY)
            .then(|| (scope.ticket.clone(), message));
    }
    result
}

fn register<'a>(
    slot: &'a mut Option<(PathBuf, Ledger)>,
    data: &Path,
) -> Result<&'a mut Ledger> {
    let home = index_home(data, true).ok_or(UNAVAILABLE)?;
    if slot.is_none() {
        let ledger = Ledger::open(Some(&home)).map_err(|_| UNAVAILABLE)?;
        *slot = Some((data.to_owned(), ledger));
    }
    let (dir, ledger) = slot.as_mut().ok_or(UNAVAILABLE)?;
    if dir != data || !ledger.current() {
        return Err(UNAVAILABLE.into());
    }
    Ok(ledger)
}

pub(super) fn clear(scope: &Scope, cache: &mut Cache) -> Result<()> {
    let result = (|| {
        scope.verify()?;
        let mut slot = REGISTRY.lock().map_err(|_| STALE)?;
        let ledger = register(&mut slot, &scope.data)?;
        if !ACTIVE.lock().map_err(|_| STALE)?.as_ref().is_some_and(|s| s.ticket == scope.ticket) {
            return Err(STALE.into());
        }
        ledger.revoke(&scope.project);
        let old = std::mem::take(cache);
        let revoked = revoke_cached(&old);
        drop(old);
        if ledger.purge_retired().is_err() || !revoked {
            return Err(CLEANUP.into());
        }
        Ok(())
    })();
    track(scope, result, CLEANUP)
}

// Only isolated native control tests deliberately opt out of disk persistence.
#[cfg(all(windows, test))]
static MEMORY_CONTROL: AtomicBool = AtomicBool::new(false);
#[cfg(all(windows, test))]
pub(super) fn policy(data: &Path, home: Option<&Path>, accept: bool) -> bool {
    set_local(data);
    settings::set_mask(15);
    MEMORY_CONTROL.store(!accept, Ordering::Release);
    accept && home.is_some() && home == private::home(data, data, false).as_deref()
}

pub(super) fn open_domain(
    scope: &Scope,
    root: &Path,
    budget: Arc<Budget>,
) -> Result<Domain> {
    scope.verify()?;
    if !settings::running() {
        return Err(STALE.into());
    }
    let nonce = uuid::Uuid::new_v4().as_u128();
    let transient = root != scope.root;
    #[cfg(all(windows, test))]
    let transient = transient || MEMORY_CONTROL.load(Ordering::Acquire);
    if transient {
        return Domain::open(root, &format!("{nonce:032x}"), budget, None)
            .map_err(|e| format!("{e:?}"));
    }
    with_grant(scope, root, nonce, |generation, path| {
        // Managed open can fail before the first SQLite write. Only a new
        // budget denial warrants a lease retry. Never open a memory-only store.
        let before = budget.denials();
        let domain = Domain::open(root, generation, budget.clone(), Some(path)).map_err(|e| {
            if e == hyper_lsp_core::Error::BudgetExceeded && budget.denials() != before {
                OPEN_BUSY
            } else {
                UNAVAILABLE
            }
        })?;
        if !domain.storage_ready() {
            return Err(UNAVAILABLE.into());
        }
        Ok(domain)
    })
}

pub(super) fn can_resume(scope: &Scope, domain: &Domain) -> bool {
    scope.verify().is_ok() && with_grant(scope, &scope.root, uuid::Uuid::new_v4().as_u128(),
        |generation, _| Ok(domain.belongs_to(generation))).unwrap_or(false)
}

fn with_grant<T>(
    scope: &Scope,
    root: &Path,
    nonce: u128,
    use_grant: impl FnOnce(&str, &Path) -> Result<T>,
) -> Result<T> {
    let result = (|| {
        let mut guard = REGISTRY.lock().map_err(|_| STALE)?;
        if !ACTIVE.lock().map_err(|_| STALE)?.as_ref().is_some_and(|s| s.ticket == scope.ticket) || !settings::running() {
            return Err(STALE.into());
        }
        let physical = private::physical(root).ok_or(UNAVAILABLE)?;
        let ledger = register(&mut guard, &scope.data)?;
        let prefs: std::collections::BTreeMap<String, Option<String>> =
            crate::storage_preferences::read_record(&scope.data.join("configuration/preferences.json"))?;
        let snapshot = prefs.get("aaw-desktop/workspace/v1").and_then(Option::as_deref);
        let generation = ledger
            .authorized(&scope.project, snapshot, root, &physical, || nonce)
            .map_err(|_| UNAVAILABLE)?;
        let path = ledger.directory(&generation, root).map_err(|_| UNAVAILABLE)?;
        if !maintain(ledger) {
            return Err(UNAVAILABLE.into());
        }
        use_grant(&generation, &path)
    })();
    track(scope, result, UNAVAILABLE)
}
