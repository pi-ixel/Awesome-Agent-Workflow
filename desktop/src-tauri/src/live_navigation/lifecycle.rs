use super::*;
use crate::language_services::grants::{self, Ledger};
use std::sync::atomic::AtomicBool;
static LOCAL: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
pub(crate) fn set_local(data: &Path) {
    let _ = LOCAL.set(data.to_owned());
}
fn inactive_change(data: &Path, edit: impl FnOnce(&mut Ledger)) {
    if let Some(local) = LOCAL.get()
        && let Some(home) = super::private::home(data, local, false)
        && home.join("grants-v1").exists()
    {
        match Ledger::open(Some(&home)) {
            Ok(mut offline) => {
                edit(&mut offline);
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
// Only the native consent handler installs a ledger.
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
    if grants::removed(
        prefs
            .get("aaw-desktop/workspace/v1")
            .and_then(Option::as_deref),
        project,
    ) {
        return Err(STALE.into());
    }
    Ok(())
}
fn release_domains(c: &mut Cache, revoke: bool) {
    for related in c.related.values_mut() {
        release_domains(related, revoke)
    }
    if revoke
        && let Some((domain, _)) = &c.domain
        && domain.revoke().is_err()
    {
        eprintln!("navigation: revoked domain cleanup incomplete");
    }
    *c = Cache::default();
}
pub(super) fn retire(s: &Scope, revoke: bool) {
    // ACTIVE is already detached. Never hold the dispatch lock while waiting for
    // a reader, which must observe the failed ticket before returning.
    s.cancel();
    if let Ok(mut pending) = s.handoff.lock() {
        if revoke {
            for d in pending.values() {
                if d.revoke().is_err() {
                    eprintln!("navigation: detached domain cleanup incomplete")
                }
            }
        }
        pending.clear();
    }
    if let Ok(mut cache) = s.cache.lock() {
        release_domains(&mut cache, revoke)
    }
    s.invalidate();
}
fn revoke_matching(data: &Path, affected: impl FnOnce(&Scope) -> bool) {
    let old = if let Ok(mut slot) = ACTIVE.lock() {
        if slot.as_ref().is_some_and(|s| s.data == data && affected(s)) {
            slot.take()
        } else {
            None
        }
    } else {
        None
    };
    // Do not wait on a running worker while holding storage's WRITER.
    // The old ticket is already unreachable. Drop revokes both cache and handoff
    // after the last in-flight reference releases its read locks.
    if let Some(old) = old {
        old.revoked.store(true, Ordering::Release);
        old.cancel();
    }
}
pub(crate) fn workspace_will_change(data: &Path, before: Option<&str>, after: Option<&str>) {
    if before == after {
        return;
    }
    if let Ok(mut slot) = REGISTRY.lock()
        && let Some((dir, registry)) = slot.as_mut()
        && dir.as_path() == data
    {
        registry.transition(before, after);
    } else {
        inactive_change(data, |l| l.transition(before, after));
    }
    revoke_matching(data, |s| {
        grants::changed(before, after, &s.owner.project)
            && (grants::removed(after, &s.owner.project)
                || grants::listed(before, &s.owner.project)
                || !s.links.is_empty())
    });
}
pub(crate) fn composition_will_change(data: &Path, owner: &SessionIdentity) {
    if let Ok(mut slot) = REGISTRY.lock()
        && let Some((dir, registry)) = slot.as_mut()
        && dir.as_path() == data
    {
        registry.revoke(&owner.project);
    } else {
        inactive_change(data, |l| l.revoke(&owner.project));
    }
    revoke_matching(data, |s| s.owner == *owner && !s.links.is_empty());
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
        && let Some((_, ledger)) = slot.take()
        && released()
    {
        if !maintain(&ledger) {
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
pub(super) fn forget(data: &Path, project: &str) {
    if let Ok(mut slot) = REGISTRY.lock()
        && let Some((dir, l)) = slot.as_mut()
        && dir == data
    {
        l.revoke(project)
    }
}
pub(super) fn policy(data: &Path, private: Option<&Path>, accept: bool) -> bool {
    let Ok(mut slot) = REGISTRY.lock() else {
        return false;
    };
    if !accept {
        // Discard the disarmed ledger. No clean marker even if Core cleanup fails.
        slot.take();
        if let Some(home) = private.filter(|p| p.join("grants-v1").exists()) {
            if Ledger::open(Some(home)).is_err() {
                let _ = Ledger::fence(home);
            }
        }
        return false;
    }
    if slot
        .as_ref()
        .is_some_and(|(dir, l)| dir == data && l.current())
    {
        return true;
    }
    slot.take();
    if let Ok(l) = Ledger::open(private) {
        *slot = Some((data.to_owned(), l));
        true
    } else {
        false
    }
}
pub(super) fn open_domain(
    data: &Path,
    project: &str,
    primary: &Path,
    root: &Path,
    physical: &str,
    budget: Arc<Budget>,
    random: impl FnOnce() -> u128,
) -> Result<Domain> {
    let nonce = random();
    let durable = (|| {
        let mut guard = REGISTRY.lock().ok()?;
        let (dir, ledger) = guard.as_mut()?;
        if dir != data || physical.is_empty() || primary != root {
            return None;
        }
        let prefs: std::collections::BTreeMap<String, Option<String>> =
            crate::storage_preferences::read_record(&data.join("configuration/preferences.json"))
                .ok()?;
        let snapshot = prefs
            .get("aaw-desktop/workspace/v1")
            .and_then(Option::as_deref);
        let generation = ledger
            .authorized(project, snapshot, primary, physical, || nonce)
            .ok()?;
        let path = ledger.directory(&generation, root).ok()?;
        if !maintain(ledger) {
            return None;
        }
        Some((generation, path))
    })();
    if let Some((generation, path)) = durable {
        if let Ok(domain) = Domain::open(root, &generation, budget.clone(), Some(&path)) {
            return Ok(domain);
        }
    }
    Domain::open(root, &format!("{nonce:032x}"), budget, None).map_err(|e| format!("{e:?}"))
}
