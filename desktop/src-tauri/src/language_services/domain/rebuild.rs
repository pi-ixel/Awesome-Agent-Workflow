//! File-local facts for an explicitly requested rebuild larger than the live snapshot.
//! A complete pass never proves cross-file resolution or changes jump eligibility.
use super::*;

mod background;
#[cfg(all(test, windows))]
mod background_test;
use std::{collections::BTreeSet, io::Read};

#[derive(Default, Debug)]
pub struct Report {
    pub parses: [usize; 3],
    pub persistent: bool,
    pub planned: usize,
    pub analyzed: usize,
    pub indexed: usize,
    pub peak: usize,
    pub batches: usize,
    pub limited: bool,
    // Per pass only. A failed standalone attempt never blacklists a file.
    pub memory_deferred: usize,
    pub(crate) deferred_positions: Vec<usize>,
    pub storage_failure: Option<&'static str>,
    // Confirmed disk-backed sources only, in submitted URI order.
    pub(crate) verified: Vec<(String, [u8; 32], u64)>,
}
impl Report {
    pub fn complete(&self) -> bool {
        !self.limited
            && self.planned > 0
            && self.indexed == self.planned
            && self.analyzed == self.planned
    }
}

fn read(path: &Path, len: usize) -> Option<Arc<str>> {
    if path.canonicalize().ok()?.as_path() != path {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let mut text = String::with_capacity(len);
    file.take(len as u64 + 1).read_to_string(&mut text).ok()?;
    if text.len() != len || path.canonicalize().ok()?.as_path() != path {
        return None;
    }
    Some(text.into())
}

impl Domain {
    fn retained(&self) -> Option<u64> {
        #[cfg(windows)]
        {
            self.rt.cache_stats().ok().map(|s| s.hits + s.writes)
        }
        #[cfg(not(windows))]
        {
            None
        }
    }
    // This entry owns a fresh domain and session. Errors drop the entire temporary
    // scope so partial releases cannot migrate into the resident source snapshot.
    pub fn rebuild_saved(
        mut self,
        key: &str,
        names: &[String],
        dirty: &Files,
        classify: impl Fn(&str) -> Option<Language>,
        budget: &Arc<Budget>,
        cancel: &Cancellation,
        guard: impl Fn() -> bool,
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
        let mut report = Report {
            persistent: self.retained().is_some(),
            limited: !dirty.is_empty(),
            ..Default::default()
        };
        let session = self.session(key)?;
        let mut seen = BTreeSet::new();
        let mut manifest = None;
        for name in names {
            if cancel.cancelled() {
                return Err(Error::Cancelled);
            }
            if !seen.insert(name.as_str()) {
                return Err(Error::Invalid);
            }
            if name == "Cargo.toml"
                && classify(name) == Some(Language::Rust)
                && !dirty.contains_key(name)
            {
                let path = self.root.join(name);
                if let Ok(meta) = path.symlink_metadata()
                    && meta.is_file()
                {
                    manifest = read(&path, meta.len() as usize);
                }
            }
        }
        let mut batch = Vec::new();
        let mut bytes = 0;
        let mut leases = Vec::new();
        for name in names {
            if cancel.cancelled() {
                return Err(Error::Cancelled);
            }
            let Some(lang) = classify(name) else {
                report.limited = true;
                continue;
            };
            if name.rsplit('/').next() == Some("Cargo.toml") {
                if name != "Cargo.toml" || manifest.is_none() {
                    report.limited = true;
                }
                continue;
            }
            report.planned += 1;
            if dirty.contains_key(name) {
                continue;
            }
            if lang == Language::Rust && manifest.is_none() {
                report.limited = true;
            }
            let Ok(u) = uri(lang, &self.root, name) else {
                report.limited = true;
                continue;
            };
            let path = self.root.join(name);
            let Ok(meta) = path.symlink_metadata() else {
                report.limited = true;
                continue;
            };
            if !meta.is_file() {
                report.limited = true;
                continue;
            }
            let len = meta.len() as usize;
            if !batch.is_empty() && (batch.len() == 32 || bytes + len > 4_000_000) {
                check()?;
                self.flush_saved(&session, &mut batch, bytes, &mut report, cancel, &guard, None)?;
                leases.clear();
                bytes = 0;
            }
            let lease = budget.reserve(len)?;
            let Some(text) = read(&path, len) else {
                report.limited = true;
                continue;
            };
            self.install(lang, manifest.as_deref())?;
            bytes += len;
            leases.push(lease);
            batch.push((lang, u, text));
        }
        check()?;
        if !batch.is_empty() {
            self.flush_saved(&session, &mut batch, bytes, &mut report, cancel, &guard, None)?;
        }
        check()?;
        if report.persistent && !self.storage_ready() {
            report.persistent = false;
            report.limited = true;
        }
        report.parses = self.parses();
        Ok(report)
    }

    fn flush_saved(
        &self,
        s: &Session,
        batch: &mut Vec<(Language, String, Arc<str>)>,
        bytes: usize,
        report: &mut Report,
        cancel: &Cancellation,
        guard: &impl Fn() -> bool,
        proof: Option<(&str, &BTreeMap<String, PathBuf>)>,
    ) -> Result<()> {
        let before = self.retained();
        let mut keys = Vec::with_capacity(batch.len());
        let saved: Vec<_> = batch
            .drain(..)
            .map(|(lang, uri, text)| {
                keys.push((lang, uri.clone()));
                Change::Saved { uri, text }
            })
            .collect();
        self.rt.apply(&saved)?;
        drop(saved);
        let revision = s.revision();
        let mut count = 0;
        let mut pressure = false;
        for group in keys.chunks(32) {
            if cancel.cancelled() {
                return Err(Error::Cancelled);
            }
            if !guard() {
                return Err(Error::Stale);
            }
            let views = group
                .iter()
                .map(|(lang, u)| {
                    let id = match lang {
                        Language::Java => {
                            let java = self.java.as_ref().ok_or(Error::Invalid)?;
                            if mapper_path(u) { java.mapper_analysis() } else { java.analysis() }
                        }
                        Language::Web => self.web.as_ref().ok_or(Error::Invalid)?.spec(),
                        Language::Rust => self.rust.as_ref().ok_or(Error::Invalid)?.analysis(),
                    };
                    s.view(id, u)
                })
                .collect::<Result<Vec<_>>>()?;
            #[cfg(windows)]
            if report.persistent {
                use shared::BatchStage;
                match s.facts_batch_diagnosed(&views, cancel, 1) {
                    Ok(items) if items.len() == views.len() => count += items.len(),
                    Err(f) if matches!(f.error, Error::Cancelled | Error::Stale | Error::Conflict | Error::Denied) =>
                        return Err(f.error),
                    Err(f) if f.stage != BatchStage::Prepare => {
                        report.storage_failure = Some(match (f.stage, f.error) {
                            (BatchStage::DiskAdmission, Error::BudgetExceeded) => "diskAdmission",
                            (BatchStage::SqliteWrite, _) => "sqliteWrite",
                            _ => "storage",
                        });
                        return Err(Error::Unavailable);
                    }
                    Err(f) if f.error == Error::BudgetExceeded && proof.is_some() => {
                        pressure = true;
                        break;
                    }
                    _ => report.limited = true,
                }
                continue;
            }
            for view in &views {
                match s.facts(view, cancel) {
                    Ok(_) => count += 1,
                    Err(
                        e @ (Error::Cancelled | Error::Stale | Error::Conflict | Error::Denied),
                    ) => return Err(e),
                    Err(_) => report.limited = true,
                }
            }
        }
        if !guard() {
            return Err(Error::Stale);
        }
        if let Some((session, paths)) = proof.filter(|_| !pressure && count == keys.len()) {
            for (_, uri) in &keys {
                if !guard() {
                    return Err(Error::Stale);
                }
                let path = paths.get(uri).ok_or(Error::Denied)?;
                use sha2::{Digest, Sha256};
                let snapshot = s.read(session, uri)?;
                background::confirm(path, &snapshot.text, cancel)?;
                report.verified.push((
                    uri.clone(),
                    Sha256::digest(snapshot.text.as_bytes()).into(),
                    snapshot.text.len() as u64,
                ));
            }
        }
        let uris: Vec<_> = keys.iter().map(|(_, u)| u.as_str()).collect();
        if self.rt.release_saved(s, revision, &uris, cancel)? != bytes {
            return Err(Error::Stale);
        }
        if !guard() {
            return Err(Error::Stale);
        }
        // The rejected transaction has no durable receipts. Release its saved
        // inputs before retrying so a sibling cannot pin the failed file.
        if pressure {
            return Err(Error::BudgetExceeded);
        }
        let kept = before
            .zip(self.retained())
            .map_or(0, |(a, b)| b.saturating_sub(a) as usize);
        report.indexed += kept.min(count);
        report.limited |= kept != count;
        report.analyzed += count;
        report.peak = report.peak.max(keys.len());
        report.batches += 1;
        Ok(())
    }
}
