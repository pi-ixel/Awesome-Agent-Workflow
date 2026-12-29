//! Low-priority batches under the same serialized host lock as foreground queries.
//! The caller supplies only authorized saved paths, excluding dirty documents.
use super::*;

struct Source {
    uri: String,
    text: Arc<str>,
}

impl shared::WorkspaceFiles for Source {
    fn visit(&self, c: &Cancellation, f: &mut dyn FnMut(&str) -> Result<()>) -> Result<()> {
        if c.cancelled() {
            return Err(Error::Cancelled);
        }
        f(&self.uri)
    }
    fn read(&self, uri: &str) -> Result<Arc<str>> {
        if self.uri != uri {
            return Err(Error::Denied);
        }
        Ok(self.text.clone())
    }
}

pub(super) fn confirm(path: &Path, text: &str, cancel: &Cancellation) -> Result<()> {
    if path.canonicalize().ok().as_deref() != Some(path) {
        return Err(Error::Stale);
    }
    let mut file = std::fs::File::open(path).map_err(|_| Error::Stale)?;
    let mut chunk = [0u8; 16384];
    for part in text.as_bytes().chunks(chunk.len()) {
        if cancel.cancelled() {
            return Err(Error::Cancelled);
        }
        file.read_exact(&mut chunk[..part.len()])
            .map_err(|_| Error::Stale)?;
        if &chunk[..part.len()] != part {
            return Err(Error::Stale);
        }
    }
    if file.read(&mut chunk[..1]).ok() != Some(0)
        || path.canonicalize().ok().as_deref() != Some(path)
    {
        return Err(Error::Stale);
    }
    Ok(())
}

fn load(path: &Path, budget: &Arc<Budget>, check: &impl Fn() -> Result<()>) -> Result<(Arc<str>, Lease)> {
    let meta = path.symlink_metadata().map_err(|_| Error::Stale)?;
    if !meta.is_file() {
        return Err(Error::Denied);
    }
    let len = usize::try_from(meta.len()).map_err(|_| Error::BudgetExceeded)?;
    let bytes = len
        .checked_add(1)
        .and_then(|n| n.checked_mul(2))
        .ok_or(Error::BudgetExceeded)?;
    let lease = match budget.admit(bytes) {
        Ok(lease) => lease,
        Err(AdmissionFailure::ExceedsCapacity) => return Err(Error::BudgetExceeded),
        Err(AdmissionFailure::Busy) => {
            // A competing lease may have just been released. Never wait while
            // holding the workspace lock; let the foreground cancel this pass.
            std::thread::yield_now();
            check()?;
            budget.reserve(bytes)?
        }
    };
    let text = read(path, len).ok_or(Error::Stale)?;
    Ok((text, lease))
}

impl Domain {
    /// Never install providers, publish source changes, release saved views or
    /// replace a worker in an active runtime. Core's evictable facts stay shared.
    pub fn index_batch(
        &mut self,
        key: &str,
        names: &[String],
        classify: impl Fn(&str) -> Option<Language>,
        budget: &Arc<Budget>,
        cancel: &Cancellation,
        guard: impl Fn() -> bool,
    ) -> Result<Report> {
        self.background(key, names, classify, budget, cancel, guard, false, false)
    }

    /// A clean foreground session may already have hot facts. A resident hit
    /// alone cannot certify the backing store for the saved-file handoff.
    pub(crate) fn index_covered_batch(
        &mut self, key: &str, names: &[String],
        classify: impl Fn(&str) -> Option<Language>, budget: &Arc<Budget>,
        cancel: &Cancellation, guard: impl Fn() -> bool,
    ) -> Result<Report> {
        self.background(key, names, classify, budget, cancel, guard, false, true)
    }

    /// Dedicated background domain. Drop it on error or before the foreground
    /// takes ownership. Reuse the existing 32-file durable commit path.
    pub fn index_saved_batch(
        &mut self,
        key: &str,
        names: &[String],
        classify: impl Fn(&str) -> Option<Language>,
        budget: &Arc<Budget>,
        cancel: &Cancellation,
        guard: impl Fn() -> bool,
    ) -> Result<Report> {
        if self.foreground.load(Ordering::Acquire) {
            return Err(Error::Conflict);
        }
        self.background(key, names, classify, budget, cancel, guard, true, false)
    }

    fn background(
        &mut self,
        key: &str,
        names: &[String],
        classify: impl Fn(&str) -> Option<Language>,
        budget: &Arc<Budget>,
        cancel: &Cancellation,
        guard: impl Fn() -> bool,
        idle: bool,
        verify_hot: bool,
    ) -> Result<Report> {
        let check = || {
            if cancel.cancelled() {
                Err(Error::Cancelled)
            } else if !guard() {
                Err(Error::Stale)
            } else {
                Ok(())
            }
        };
        check()?;
        if !Arc::ptr_eq(&self.owner_budget, budget) {
            return Err(Error::Denied);
        }
        if !self.storage_ready() {
            return Err(Error::Unavailable);
        }
        if names.is_empty()
            || names.len() > 33
            || names.iter().filter(|n| *n != "Cargo.toml").count() > 32
        {
            return Err(Error::Invalid);
        }
        let mut paths = BTreeMap::new();
        let mut plan = Vec::new();
        let mut manifest = None;
        for name in names {
            check()?;
            let lang = classify(name).ok_or(Error::Denied)?;
            let id = source_uri(lang, &self.root, name)?;
            let path = self.root.join(name);
            if paths.insert(id.clone(), path.clone()).is_some() {
                return Err(Error::Invalid);
            }
            if name == "Cargo.toml" {
                manifest = Some(path);
            } else if name.ends_with("/Cargo.toml") {
                return Err(Error::Denied);
            } else {
                plan.push((lang, id, path));
            }
        }
        let before = self.parses();
        let session = self.rt.session(key)?;
        let mut report = Report { persistent: true, ..Report::default() };
        // Only advance planned after a file or a whole saved transaction
        // finishes. On pressure the failed suffix is still in original order.
        let mut attempt = |files: &[(Language, String, PathBuf)], report: &mut Report| {
            check()?;
            let model = manifest.as_ref().filter(|_| files.iter().any(|f| f.0 == Language::Rust));
            let manifest = model.map(|path| load(path, budget, &check).map(|(t, lease)| (path, t, lease))).transpose()?;
            let revision = session.revision();
            let mut batch = Vec::new();
            let mut leases = Vec::new();
            let mut bytes = 0usize;
            for (lang, id, path) in files {
                let lang = *lang;
                check()?;
                if lang == Language::Rust && manifest.is_none() {
                    report.limited = true;
                }
                if idle
                    && !batch.is_empty()
                    && bytes.saturating_add(
                        path.symlink_metadata().map_err(|_| Error::Stale)?.len() as usize
                    ) > 4_000_000
                {
                    let n = batch.len();
                    self.flush_saved(
                        &session,
                        &mut batch,
                        bytes,
                        report,
                        cancel,
                        &guard,
                        Some((key, &paths)),
                    )?;
                    report.planned += n;
                    leases.clear();
                    bytes = 0;
                }
                let (text, lease) = load(path, budget, &check)?;
                check()?;
                if idle {
                    self.install(lang, manifest.as_ref().map(|(_, text, _)| text.as_ref()))?;
                    bytes += text.len();
                    leases.push(lease);
                    batch.push((lang, id.clone(), text));
                    continue;
                }
                let analyzer = match lang {
                    Language::Java => self.java.as_ref().map(|java| {
                        if mapper_path(id) { java.mapper_analysis() } else { java.analysis() }
                    }),
                    Language::Web => self.web.as_ref().map(|a| a.spec()),
                    Language::Rust => self.rust.as_ref().map(|a| a.analysis()),
                };
                let Some(analyzer) = analyzer else {
                    report.planned += 1;
                    report.limited = true;
                    continue;
                };
                // Core prefers resident saved sources over the manifest. Never
                // claim durability for a resident view that no longer matches disk.
                match session.read(key, id) {
                    Ok(snapshot) if snapshot.text != text => return Err(Error::Stale),
                    Ok(_) | Err(Error::Missing) => {}
                    Err(error) => return Err(error),
                }
                let handle = session.handle_with_files(Arc::new(Source {
                    uri: id.clone(),
                    text: text.clone(),
                }));
                check()?;
                let receipts = self.retained().ok_or(Error::Unavailable)?;
                drop(handle.file_facts(key, analyzer, id, cancel)?);
                check()?;
                let retained = self.retained().and_then(|after| after.checked_sub(receipts));
                // The active handle can return live facts despite a failed
                // save. Its stats have no per-write stage. Stop at this file.
                if retained != Some(1) && !self.storage_ready() {
                    report.storage_failure = Some("storage");
                    return Err(Error::Unavailable);
                }
                #[cfg(windows)]
                let proven = retained == Some(1) || (verify_hot && retained == Some(0) && {
                    let hit = handle.host.read_cached_facts(key, analyzer, id, cancel)?;
                    hit.facts.is_some() && hit.snapshot.text == text
                });
                #[cfg(not(windows))]
                let proven = retained == Some(1);
                confirm(path, &text, cancel)?;
                if session.revision() != revision {
                    return Err(Error::Stale);
                }
                report.planned += 1;
                report.analyzed += 1;
                if proven {
                    if verify_hot {
                        use sha2::{Digest, Sha256};
                        report.verified.push((id.clone(), Sha256::digest(text.as_bytes()).into(), text.len() as u64));
                    }
                    report.indexed += 1;
                } else {
                    report.limited = true;
                }
                report.peak = 1;
                report.batches = 1;
            }
            check()?;
            if !batch.is_empty() {
                let n = batch.len();
                self.flush_saved(
                    &session,
                    &mut batch,
                    bytes,
                    report,
                    cancel,
                    &guard,
                    Some((key, &paths)),
                )?;
                report.planned += n;
            }
            if let Some((path, text, _)) = manifest {
                confirm(path, &text, cancel)?;
            }
            check()
        };
        let mut result = attempt(&plan, &mut report);
        if matches!(result, Err(Error::BudgetExceeded)) {
            // Core has tried eviction. Retry independently after dropping the
            // group's leases. Never retry a disk failure or a stale snapshot.
            for file in &plan[report.planned..] {
                result = attempt(std::slice::from_ref(file), &mut report);
                match result {
                    Ok(()) => {}
                    Err(Error::BudgetExceeded) => {
                        check()?;
                        report.deferred_positions.push(report.planned);
                        report.planned += 1;
                        report.memory_deferred += 1;
                        report.limited = true;
                        result = Ok(());
                    }
                    Err(_) => break,
                }
            }
        }
        if report.storage_failure.is_none() {
            result?;
        }
        if !self.storage_ready() || report.storage_failure.is_some() {
            report.planned = plan.len();
            report.storage_failure.get_or_insert("storage");
            report.persistent = false;
            report.limited = true;
        }
        check()?;
        let after = self.parses();
        report.parses = std::array::from_fn(|i| after[i].saturating_sub(before[i]));
        Ok(report)
    }
}
