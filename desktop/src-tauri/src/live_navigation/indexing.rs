//! One cancellable pass per bound workspace. A file count is not a semantic verdict.
use super::*;
#[cfg(windows)]
pub(super) mod coverage;
use std::sync::{TryLockError, atomic::AtomicBool};

#[derive(Default)]
pub(super) struct Task(Mutex<Option<Arc<Pass>>>, AtomicU64, Mutex<()>);

// Register before looking for an in-flight token. A worker about to acquire
// the cache may not have installed its token yet.
pub(super) struct Foreground<'a>(&'a AtomicU64);
impl Drop for Foreground<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}
struct Pass {
    #[cfg(windows)]
    retry_scan: bool,
    #[cfg(windows)]
    coverage: Mutex<Option<coverage::Lease>>,
    // Own the same directory listing while coverage is active. No source text or query proofs.
    catalog: Mutex<Option<Arc<Search>>>,
    epoch: AtomicU64,
    notify: Option<(tauri::AppHandle, String)>,
    started: Instant,
    stopped: AtomicBool,
    batch: Mutex<Option<Cancellation>>,
    state: Mutex<State>,
}
struct State {
    phase: &'static str,
    catalog_epoch: Option<u64>,
    mapper_candidates: usize,
    deferred: std::collections::BTreeSet<String>,
    planned: usize,
    analyzed: usize,
    indexed: usize,
    database_bytes: Option<u64>,
    elapsed: Option<u64>,
    error: Option<String>,
}
impl State {
    fn new(phase: &'static str) -> Self {
        Self {
            phase,
            catalog_epoch: None,
            mapper_candidates: 0,
            deferred: Default::default(),
            planned: 0,
            analyzed: 0,
            indexed: 0,
            database_bytes: None,
            elapsed: None,
            error: None,
        }
    }
    fn value(&self, elapsed: u64) -> Value {
        json!({"phase":self.phase, "catalogEpoch":self.catalog_epoch, "mapperCandidates":self.mapper_candidates, "planned":self.planned, "analyzed":self.analyzed,
            "memoryDeferred":self.deferred.len(), "indexed":self.indexed, "databaseBytes":self.database_bytes, "elapsedMs":self.elapsed.unwrap_or(elapsed), "error":self.error})
    }
}
impl Task {
    #[cfg(windows)]
    pub(super) fn ready(&self, epoch: u64) -> bool {
        self.0.lock().is_ok_and(|slot| slot.as_ref().is_some_and(|pass| {
            pass.epoch.load(Ordering::Acquire) == epoch && !pass.stopped.load(Ordering::Acquire)
                && pass.state.lock().is_ok_and(|s| s.phase == "ready")
        }))
    }

    pub(super) fn collecting(&self) -> bool {
        self.0.lock().is_ok_and(|slot| slot.as_ref().is_some_and(|pass| {
            pass.state.lock().is_ok_and(|s| matches!(s.phase, "scanning" | "indexing"))
        }))
    }
    // A completion can be signalled before its callback runs. The foreground
    // must not reuse a saved listing from that interval, even without polling.
    pub(super) fn check_saved(&self, scope: &Scope) -> Result<()> {
        #[cfg(windows)]
        {
            let _lifecycle = self.2.lock().map_err(|_| STALE)?;
            let active = self.0.lock().map_err(|_| STALE)?.clone();
            if let Some(pass) = active
                && pass.current(scope)
                && pass.pinned()?
                && !pass.covered(scope)
            {
                scope.forget(&[]);
                return Err(STALE.into());
            }
        }
        #[cfg(not(windows))]
        let _ = scope;
        Ok(())
    }

    // The existing watch fences these omissions just like the saved listing.
    // Never carry them into another workspace, process or disk revision.
    pub(super) fn omit_deferred(&self, scope: &Scope, pending: &mut Vec<String>) -> Result<bool> {
        let Some(pass) = self.0.lock().map_err(|_| STALE)?.clone() else { return Ok(false) };
        if !pass.current(scope) { return Ok(false); }
        let state = pass.state.lock().map_err(|_| STALE)?;
        if state.deferred.is_empty() { return Ok(false); }
        pending.retain(|name| !state.deferred.contains(name));
        Ok(true)
    }

    pub(super) fn draft_fence(&self) -> Option<std::sync::MutexGuard<'_, ()>> {
        self.2.lock().ok()
    }

    // Only the saved-file progress survives. Never keep a query proof, dirty
    // document, continuation or editor ticket on the previous request epoch.
    pub(super) fn advance_saved(&self, scope: &Scope, before: u64, epoch: u64) -> bool {
        #[cfg(not(windows))]
        { let _ = (scope, before, epoch); false }
        #[cfg(windows)]
        {
            let Some(pass) = self.0.lock().ok().and_then(|p| p.clone()) else { return false };
            if before >= epoch || pass.stopped.load(Ordering::Acquire)
                || !settings::running() || scope.revoked.load(Ordering::Acquire)
                || !pass.state.lock().is_ok_and(|s| {
                    matches!(s.phase, "ready" | "partial")
                        && s.planned > 0 && s.planned == s.indexed + s.deferred.len() && s.indexed == s.analyzed
                })
                || !pass.covered(scope)
            { return false; }
            pass.epoch.compare_exchange(before, epoch, Ordering::AcqRel, Ordering::Acquire).is_ok()
                && pass.current(scope)
        }
    }
    pub(super) fn invalidate(&self) {
        use tauri::Emitter;
        let pass = self.0.lock().ok().and_then(|slot| slot.clone());
        // No project path, grant or source content crosses this event boundary.
        if let Some(pass) = pass
            && pass.stop("invalidated")
            && let Some((app, id)) = &pass.notify
        {
            let _ = app.emit_to("main", "navigation-index-invalidated", id);
        }
    }
    pub(super) fn foreground(&self) -> Foreground<'_> {
        self.1.fetch_add(1, Ordering::AcqRel);
        // Pair admission with the worker's busy check before taking a query epoch.
        let _admission = self.2.lock().ok();
        if let Ok(slot) = self.0.lock()
            && let Some(pass) = &*slot
        {
            pass.interrupt();
        }
        Foreground(&self.1)
    }
    fn busy(&self) -> bool {
        self.1.load(Ordering::Acquire) != 0
    }
}

impl Pass {
    #[cfg(windows)]
    fn pinned(&self) -> Result<bool> {
        Ok(self.catalog.lock().map_err(|_| STALE)?.is_some())
    }
    #[cfg(windows)]
    fn covered(&self, scope: &Scope) -> bool {
        self.coverage.lock().is_ok_and(|slot| slot.as_ref().is_some_and(|c| c.valid(&scope.root)))
    }
    fn elapsed(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }
    fn interrupt(&self) {
        if let Ok(slot) = self.batch.lock()
            && let Some(token) = &*slot
        {
            token.cancel();
        }
    }
    fn stop(&self, phase: &'static str) -> bool {
        self.stopped.store(true, Ordering::Release);
        if let Ok(mut listing) = self.catalog.lock() { listing.take(); }
        #[cfg(windows)]
        if let Ok(mut monitor) = self.coverage.lock() { monitor.take(); }
        self.interrupt();
        if let Ok(mut state) = self.state.lock() {
            if state.phase == "cancelled" {
                return false;
            }
            state.phase = phase;
            state.elapsed.get_or_insert_with(|| self.elapsed());
            state.error = None;
            return true;
        }
        false
    }
    fn current(&self, scope: &Scope) -> bool {
        !self.stopped.load(Ordering::Acquire)
            && scope.epoch.load(Ordering::Acquire) == self.epoch.load(Ordering::Acquire)
            && settings::running()
            && !scope.revoked.load(Ordering::Acquire)
            && !lifecycle::closing()
    }
    fn check(&self, scope: &Scope) -> Result<()> {
        if !self.current(scope) || !active().is_some_and(|s| std::ptr::eq(s.as_ref(), scope)) {
            return Err(STALE.into());
        }
        scope.verify()
    }
    fn wait_for_release(&self, scope: &Scope, held: usize) -> Result<bool> {
        let budget = shared_budget();
        let until = Instant::now() + Duration::from_millis(500);
        while budget.in_use() >= held && Instant::now() < until {
            self.check(scope)?;
            std::thread::sleep(Duration::from_millis(8));
        }
        Ok(budget.in_use() < held)
    }
    fn run(self: &Arc<Self>, scope: &Arc<Scope>) -> Result<bool> {
        self.check(scope)?;
        // A foreground catalog can predate acquisition of the coverage lease.
        let search = loop {
            let guard = scope.indexing.2.lock().map_err(|_| STALE)?;
            if !self.current(scope) { return Err(STALE.into()); }
            if scope.indexing.busy() {
                drop(guard);
                std::thread::sleep(Duration::from_millis(8));
                continue;
            }
            let mut hints = scope.hints.lock().map_err(|_| STALE)?;
            let mut slot = scope.catalog.lock().map_err(|_| STALE)?;
            if !self.current(scope) { return Err(STALE.into()); }
            if slot.strong_count() != 0 {
                // Invalidate only pre-lease query proofs. Document overlays
                // belong to scope.drafts and remain available across epochs.
                let epoch = next_view();
                scope.epoch.compare_exchange(self.epoch.load(Ordering::Acquire), epoch,
                    Ordering::AcqRel, Ordering::Acquire).map_err(|_| STALE)?;
                self.epoch.store(epoch, Ordering::Release);
            }
            hints.clear();
            let fresh = Search::start(scope.root.clone());
            *slot = Arc::downgrade(&fresh);
            break fresh;
        };
        let mut names = loop {
            if !self.current(scope) {
                return Err(STALE.into());
            }
            if let Some(list) = search.sources()? {
                break list;
            }
            std::thread::sleep(Duration::from_millis(15));
        };
        // Only the root Cargo model is admitted by the background batch.
        // Unproven trees retain their existing query plan.
        let covered = names.iter().all(|n| project_model(n) || mapper_path(n)
            || (language(n).is_some() && !n.ends_with("/Cargo.toml")));
        let models: Vec<_> = names.iter().filter(|n| covered
            && (project_model(n) || n.as_str() == "Cargo.toml")).cloned().collect();
        let mut receipts = covered.then(Vec::new);
        let mapper_candidates = names.iter().filter(|name| mapper_path(name)).count();
        let manifest = names.iter().any(|n| n == "Cargo.toml") && settings::enabled(Language::Rust);
        names.retain(|n| {
            !project_model(n) && navigation_language(n).is_some() && n.rsplit('/').next() != Some("Cargo.toml")
        });
        {
            let mut state = self.state.lock().map_err(|_| STALE)?;
            if !self.current(scope) {
                return Err(STALE.into());
            }
            state.catalog_epoch = Some(self.epoch.load(Ordering::Acquire));
            state.planned = names.len();
            state.mapper_candidates = mapper_candidates;
            state.phase = "indexing";
        }
        let key = uuid::Uuid::new_v4().to_string();
        let budget = shared_budget();
        // A saved Mapper fact proves indexing, not a unique semantic match.
        let mut complete = true;
        let mut held_at_failure = 0;
        let mut index_group = |group: &[String], retry: bool| -> Result<usize> {
            let mut retried_open = false;
            let mut paths = group.to_vec();
            if manifest && paths.iter().any(|p| language(p) == Some(Language::Rust)) {
                paths.push("Cargo.toml".into());
            }
            loop {
                if !self.current(scope) {
                    return Err(STALE.into());
                }
                std::thread::yield_now();
                let mut cache = match scope.cache.try_lock() {
                    Ok(cache) if !scope.indexing.busy() && ACTIVE_WRITERS.load(Ordering::Acquire) == 0 => cache,
                    Err(TryLockError::Poisoned(_)) => return Err(STALE.into()),
                    other => {
                        drop(other);
                        std::thread::sleep(Duration::from_millis(8));
                        continue;
                    }
                };
                self.check(scope)?;
                if cache.epoch != 0 && cache.epoch != self.epoch.load(Ordering::Acquire) {
                    *cache = Cache::default();
                }
                if cache.saved_rust.is_some() {
                    return Err("等待编辑器完成磁盘版本交接".into());
                }
                let cancel = Cancellation::default();
                *self.batch.lock().map_err(|_| STALE)? = Some(cancel.clone());
                if scope.indexing.busy() {
                    self.batch.lock().map_err(|_| STALE)?.take();
                    drop(cache);
                    std::thread::yield_now();
                    continue;
                }
                let valid = || self.current(scope) && ACTIVE_WRITERS.load(Ordering::Acquire) == 0;
                let verify_hot = receipts.is_some() && cache.dirty.is_empty() && cache.editor.is_empty();
                let held = budget.in_use();
                let result = if let Some((domain, _)) = &mut cache.domain {
                    if verify_hot {
                        domain.index_covered_batch(&key, &paths, navigation_language, budget, &cancel, valid)
                    } else {
                        receipts = None;
                        domain.index_batch(&key, &paths, navigation_language, budget, &cancel, valid)
                    }
                } else {
                    if cache.indexer.is_none() {
                        match lifecycle::open_domain(scope, &scope.root, budget.clone()) {
                            Ok(domain) => cache.indexer = Some(domain),
                            Err(e) => {
                                self.batch.lock().map_err(|_| STALE)?.take();
                                drop(cache);
                                if !retried_open && e == lifecycle::OPEN_BUSY && held > 0
                                    && self.wait_for_release(scope, held)?
                                {
                                    retried_open = true;
                                    continue;
                                }
                                return Err(e);
                            }
                        }
                    }
                    cache
                        .indexer
                        .as_mut()
                        .ok_or(STALE)?
                        .index_saved_batch(&key, &paths, navigation_language, budget, &cancel, valid)
                };
                self.batch.lock().map_err(|_| STALE)?.take();
                #[cfg(windows)]
                let bytes = cache.domain.as_ref().map(|(d, _)| d)
                    .or(cache.indexer.as_ref()).and_then(Domain::database_bytes);
                if let Ok(report) = &result && (retry || !report.deferred_positions.is_empty()) {
                    let mut state = self.state.lock().map_err(|_| STALE)?;
                    if retry {
                        for name in group { state.deferred.remove(name); }
                    }
                    for &at in &report.deferred_positions {
                        state.deferred.insert(group.get(at).ok_or(STALE)?.clone());
                    }
                    // A foreground manifest built before this rejection cannot
                    // be reused for a supposedly complete candidate page.
                    if cache.epoch != 0 { *cache = Cache::default(); }
                }
                if result.is_err() {
                    cache.indexer.take();
                }
                drop(cache);
                self.check(scope)?;
                if cancel.cancelled() && result.is_err() {
                    std::thread::sleep(Duration::from_millis(12));
                    continue;
                }
                let report = result.map_err(|e| format!("本地索引未完成：{e:?}"))?;
                // A memory omission is provisional until the isolated retry.
                // Missing Rust models and unproven writes remain partial.
                complete &= report.persistent && report.planned == group.len()
                    && (report.complete() || (!retry && report.memory_deferred > 0
                        && report.analyzed == report.indexed
                        && report.indexed + report.memory_deferred == group.len()
                        && (manifest || !group.iter().any(|n| n.ends_with(".rs")))));
                if !complete || report.verified.len() != group.len() {
                    receipts = None;
                } else if let Some(saved) = &mut receipts {
                    saved.extend(group.iter().cloned().zip(report.verified));
                }
                let mut state = self.state.lock().map_err(|_| STALE)?;
                #[cfg(windows)]
                { state.database_bytes = bytes; }
                state.indexed += report.indexed;
                state.analyzed += report.analyzed;
                if let Some(reason) = report.storage_failure {
                    return Err(reason.to_owned());
                }
                return Ok(if report.memory_deferred == 0 { 0 } else { held });
            }
        };
        for group in names.chunks(32) {
            held_at_failure = held_at_failure.max(index_group(group, false)?);
        }
        // Leave the cache unlocked. Revisit only failed paths, once, after
        // competing leases actually shrink. Never loop on a large source.
        if held_at_failure > 0 && self.wait_for_release(scope, held_at_failure)? {
            let pending: Vec<_> = self.state.lock().map_err(|_| STALE)?
                .deferred.iter().cloned().collect();
            for group in pending.chunks(32) {
                index_group(group, true)?;
            }
        }
        complete &= self.state.lock().map_err(|_| STALE)?.deferred.is_empty();
        self.check(scope)?;
        #[cfg(windows)]
        if !names.is_empty() && self.covered(scope) {
            let mut listing = self.catalog.lock().map_err(|_| STALE)?;
            if !self.current(scope) { return Err(STALE.into()); }
            *listing = Some(search.clone());
            drop(listing);
            if complete && let Some(files) = receipts
                && files.len() == names.len()
                && self.state.lock().is_ok_and(|s| s.planned == files.len()
                    && s.indexed == s.planned && s.analyzed == s.planned)
            {
                self.prepare_sources(scope, files, models, search);
            }
        }
        Ok(complete)
    }
}

#[cfg(windows)]
impl Pass {
    fn prepare_sources(
        self: &Arc<Self>,
        scope: &Arc<Scope>,
        files: Vec<(String, (String, [u8; 32], u64))>,
        models: Vec<String>,
        search: Arc<Search>,
    ) {
        let Ok(mut cache) = scope.cache.try_lock() else { return };
        let epoch = self.epoch.load(Ordering::Acquire);
        if cache.epoch != 0 && cache.epoch != epoch { return; }
        // A resident foreground session already has saved text. Adding a
        // manifest to it makes Java reconcile every resident file per query.
        // Only hand off an existing session if it was streaming from disk.
        if cache.domain.is_some() && (cache.inventory.is_none() || !cache.disk.is_empty()
            || !cache.pending.is_empty() || cache.workers.iter().any(|(l, _)| *l != Language::Java))
        { return; }
        if !cache.dirty.is_empty() || !cache.editor.is_empty() || cache.partial
            || cache.continuation.is_some() || !scope.editor_cursors.is_empty()
            || !cache.related.is_empty()
            || cache.saved_rust.is_some() || self.check(scope).is_err()
            || scope.indexing.busy() || !self.covered(scope) { return; }
        if files.iter().any(|(n, _)| n.ends_with(".rs"))
            && !models.iter().any(|n| n == "Cargo.toml") { return; }
        let mut idle = cache.indexer.take();
        let token = Cancellation::default();
        let Ok(_read) = scope.reads.begin_editor(token.clone()) else { return };
        let Ok(mut batch) = self.batch.lock() else { return };
        *batch = Some(token.clone());
        drop(batch);
        let weak = Arc::downgrade(scope);
        let job = Arc::downgrade(self);
        let current = Arc::new(move |checked: bool| {
            let (Some(root), Some(pass)) = (weak.upgrade(), job.upgrade()) else { return false };
            pass.current(&root)
                && ACTIVE_WRITERS.load(Ordering::Acquire) == 0
                && pass.coverage.lock().is_ok_and(|slot| {
                    slot.as_ref().is_some_and(|lease| {
                        if checked { lease.uninterrupted() } else { lease.valid(&root.root) }
                    })
                })
        });
        let has_java = files.iter().any(|(n, _)| language(n) == Some(Language::Java));
        let largest = files.iter().filter(|(n, _)| n.ends_with(".rs")).map(|(_, (_, _, size))| *size).max();
        // Match the existing symbol scope. XML remains available to activate_mappers.
        let mut deferred = Vec::new();
        let mut files = files;
        files.retain(|(name, _)| {
            if !mapper_path(name) { return true; }
            deferred.push(name.clone());
            false
        });
        let has_web = files.iter().any(|(n, _)| language(n) == Some(Language::Web));
        let prepare = || -> hyper_lsp_core::Result<_> {
            if scope.indexing.busy() { return Err(hyper_lsp_core::Error::Cancelled); }
            let mut inventory = Inventory::ready_sources(&scope.root, files, language, scope.epoch.clone(),
                epoch, scope.reads.clone(), next_view(), current)?;
            // Models have no saved source receipts. Verify their bytes under the
            // same live lease before the provider sees any prepared manifest.
            if !models.is_empty() {
                let extra = Inventory::capture(&scope.root, &models, input_language,
                    scope.epoch.clone(), epoch, scope.reads.clone(),
                    || !token.cancelled() && inventory.valid())?;
                inventory.include_verified(&extra)?;
            }
            let inventory = Arc::new(inventory);
            let (domain, session) = match cache.domain.as_mut() {
                Some((domain, session)) => (domain, session.clone()),
                None => {
                    let domain = idle.as_mut().ok_or(hyper_lsp_core::Error::Unavailable)?;
                    let session = domain.session(&scope.key)?;
                    (domain, session)
                }
            };
            let workers = inventory.with_checked_root(|| -> hyper_lsp_core::Result<_> {
                let mut workers = Vec::new();
                for (lang, present) in [(Language::Java, has_java), (Language::Web, has_web),
                        (Language::Rust, largest.is_some())] {
                    if !present { continue; }
                    let files = crate::language_services::inventory::Partition(inventory.clone(), lang, next_view());
                    let mut worker = domain.bind_prepared(lang, &scope.key, session.clone(),
                        None, Some(Arc::new(files)), Some(&token))?;
                    worker.continuations = scope.editor_cursors.clone();
                    workers.push((lang, worker));
                }
                if workers.is_empty() { return Err(hyper_lsp_core::Error::Unavailable); }
                Ok(workers)
            })??;
            Ok((inventory, session, workers))
        };
        let result = prepare();
        if let Ok(mut batch) = self.batch.lock() { batch.take(); }
        if let Ok((inventory, session, workers)) = result
            && !token.cancelled()
            && !scope.indexing.busy()
            && self.check(scope).is_ok()
            && inventory.valid()
        {
            // Keep active-session proofs and history. The
            // cache mutex serializes publication with readers and cancellation.
            if cache.domain.is_none() {
                let Some(domain) = idle else { return };
                cache.domain = Some((domain, session));
            }
            cache.last_symbols = None;
            cache.workers = workers;
            cache.largest_rust_source = largest.unwrap_or_default();
            cache.deferred_mappers = deferred;
            cache.symbols_only = !cache.deferred_mappers.is_empty();
            cache.prepared_saved = !cache.symbols_only;
            cache.epoch = epoch;
            cache._catalog = Some(search);
            cache.inventory = Some(inventory);
            cache.manifest_has_java_source = has_java;
            cache.manifest_has_web_source = has_web;
        }
    }
}

// Called under the dispatch lock. An interrupted enumeration may finish, but
// its entries can never seed the replacement pass or a foreground proof.
fn start(
    scope: &Arc<Scope>,
    notify: Option<(tauri::AppHandle, String)>,
    started: Instant,
    drain: Option<Arc<Search>>,
) -> Result<Arc<Pass>> {
    let pass = Arc::new(Pass {
        #[cfg(windows)]
        coverage: Mutex::default(),
        catalog: Mutex::default(),
        epoch: AtomicU64::new(scope.epoch.load(Ordering::Acquire)),
        notify,
        started,
        #[cfg(windows)]
        retry_scan: drain.is_none(),
        stopped: AtomicBool::new(false),
        batch: Mutex::default(),
        state: Mutex::new(State::new("scanning")),
    });
    let owner = scope.clone();
    let job = pass.clone();
    std::thread::Builder::new()
        .name("local-index".into())
        .spawn(move || worker(owner, job, drain))
        .map_err(|_| "无法启动索引任务")?;
    Ok(pass)
}

fn worker(scope: Arc<Scope>, pass: Arc<Pass>, drain: Option<Arc<Search>>) {
    #[cfg(not(windows))]
    drop(drain);
    #[cfg(windows)]
    let result = (|| {
        pass.check(&scope)?;
        if let Some(discarded) = drain {
            while discarded.sources()?.is_none() {
                if !pass.current(&scope) { return Err(STALE.into()); }
                std::thread::sleep(Duration::from_millis(15));
            }
            pass.check(&scope)?;
        }
        let lease = coverage::arm(&scope, &pass)
            .map_err(|e| format!("监听不可用，无法确认索引状态：{e}"))?;
        {
            let mut guard = pass.coverage.lock().map_err(|_| STALE)?;
            if !pass.current(&scope) { return Err(STALE.to_string()); }
            *guard = Some(lease);
        }
        let result = pass.run(&scope)?;
        if !pass.covered(&scope) {
            coverage::disconnect(&scope, &pass);
            return Err(STALE.to_string());
        }
        Ok(result)
    })();
    #[cfg(not(windows))]
    let result = pass.run(&scope);
    if let Ok(mut cache) = scope.cache.lock()
        && let Ok(slot) = scope.indexing.0.lock()
        && slot.as_ref().is_some_and(|p| Arc::ptr_eq(p, &pass))
    {
        cache.indexer.take();
    }
    if let Ok(mut state) = pass.state.lock() {
        state.elapsed.get_or_insert_with(|| pass.elapsed());
        if !pass.current(&scope) {
            if state.phase != "cancelled" {
                state.phase = "invalidated";
            }
        } else {
            state.phase = match result {
                Ok(true) if state.planned == 0 => "idle",
                Ok(true) if state.indexed == state.planned && state.analyzed == state.planned => {
                    "ready"
                }
                Ok(_) => "partial",
                Err(reason) => {
                    state.error = Some(reason);
                    "failed"
                }
            };
        }
    }
}

pub(super) fn dispatch(
    scope: &Arc<Scope>,
    op: &str,
    notify: Option<(tauri::AppHandle, String)>,
) -> Result<Value> {
    if !active().is_some_and(|s| Arc::ptr_eq(&s, scope)) || !settings::running() {
        return Err(STALE.into());
    }
    let _dispatch = scope.indexing.2.lock().map_err(|_| STALE)?;
    #[cfg(windows)]
    {
        let active = scope.indexing.0.lock().map_err(|_| STALE)?.clone();
        if let Some(p) = active
            && p.current(scope)
            && p.state.lock().is_ok_and(|s| matches!(s.phase, "partial" | "ready"))
            && !p.covered(scope)
        {
            scope.forget(&[]);
        }
    }
    let mut slot = scope.indexing.0.lock().map_err(|_| STALE)?;
    if op == "indexStart"
        && !slot.as_ref().is_some_and(|p| {
            p.current(scope)
                && p.state
                    .lock()
                    .is_ok_and(|s| matches!(s.phase, "scanning" | "indexing" | "ready")
                        || (s.phase == "partial" && !s.deferred.is_empty()))
        })
    {
        *slot = Some(start(scope, notify, Instant::now(), None)?);
    }
    let Some(pass) = slot.as_ref() else {
        return Ok(State::new("idle").value(0));
    };
    if op == "indexCancel" {
        pass.stop("cancelled");
    } else if !pass.current(scope) {
        pass.stop("invalidated");
    }
    let state = pass.state.lock().map_err(|_| STALE)?;
    Ok(state.value(pass.elapsed()))
}
