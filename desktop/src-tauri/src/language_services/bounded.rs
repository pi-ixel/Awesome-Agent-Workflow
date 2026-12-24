//! Candidate-only recovery for catalogs larger than the resident snapshot.
//! Never exposes a workspace for definition or claims global completeness.
use super::{Files, Language, Workspace};
use hyper_lsp_core::{Budget, Cancellation, Item};
use std::{io::Read, path::Path, sync::Arc};
const COUNT: usize = 256;
const BYTES: usize = 4_000_000;
// Query accelerator only. Never supplies locations or proves completeness.
// Unknown encodings and escaped identifiers fall back to the provider.
#[derive(Clone, Copy, Default)]
struct Mark([u64; 8]);
impl Mark {
    fn make(bytes: &[u8]) -> Self {
        let mut m = Self::default();
        for w in bytes.windows(3) {
            let k = (w[0].to_ascii_lowercase() as usize * 113
                + w[1].to_ascii_lowercase() as usize * 37
                + w[2].to_ascii_lowercase() as usize)
                & 511;
            m.0[k / 64] |= 1 << (k % 64);
        }
        m
    }
    fn possible(&self, q: Self) -> bool {
        self.0.iter().zip(q.0).all(|(a, b)| a & b == b)
    }
}
#[derive(Default)]
pub struct Hints {
    pub watcher: Option<u64>,
    entries: std::collections::HashMap<String, Mark>,
}
impl Hints {
    pub fn clear(&mut self) {
        self.entries.clear();
    }
    pub fn remove(&mut self, name: &str) {
        self.entries.remove(name);
        if !name.is_ascii() {
            self.clear();
            return;
        }
        // Also forget aliases on case-insensitive filesystems and removed subtrees.
        self.entries.retain(|p, _| {
            !(p.eq_ignore_ascii_case(name)
                || (p.as_bytes().get(name.len()) == Some(&b'/')
                    && p.get(..name.len())
                        .is_some_and(|head| head.eq_ignore_ascii_case(name))))
        });
    }
    pub fn shortlist(&self, q: &str) -> std::collections::HashSet<String> {
        if self.watcher.is_none() || !q.is_ascii() || q.len() < 3 {
            return Default::default();
        }
        let mask = Mark::make(q.as_bytes());
        self.entries
            .iter()
            .filter(|(_, m)| m.possible(mask))
            .take(16)
            .map(|(p, _)| p.clone())
            .collect()
    }
    fn record(&mut self, name: &str, text: &str) {
        if self.watcher.is_none()
            || self.entries.len() >= 12000
            || name.len() > 256
            || text.len() > 16384
            || !text.is_ascii()
            || text.contains('\\')
        {
            return;
        }
        self.entries
            .insert(name.to_string(), Mark::make(text.as_bytes()));
    }
}
pub struct Scan<'a> {
    pub root: &'a Path,
    pub session: &'a str,
    pub budget: &'a Budget,
    pub dirty: &'a Files,
    pub query: &'a str,
}
fn safe_name(name: &str) -> bool {
    !name.contains(['%', '?', ':', '#', '\\', '\0'])
        && name
            .split('/')
            .all(|p| !matches!(p, "" | "." | "..") && !p.ends_with([' ', '.']))
}
impl Scan<'_> {
    pub fn visit(
        &self,
        names: &[String],
        classify: fn(&str) -> Option<Language>,
        check: impl Fn(Option<Cancellation>) -> Result<(), String> + Sync,
        emit: impl FnMut(String, Item, &str),
    ) -> Result<(), String> {
        self.visit_indexed(names, classify, check, emit, None)
    }
    pub fn visit_indexed(
        &self,
        names: &[String],
        classify: fn(&str) -> Option<Language>,
        check: impl Fn(Option<Cancellation>) -> Result<(), String> + Sync,
        mut emit: impl FnMut(String, Item, &str),
        book: Option<&std::sync::Mutex<Hints>>,
    ) -> Result<(), String> {
        let watcher = book.and_then(|b| b.lock().ok()?.watcher);
        let book = book.filter(|_| watcher.is_some());
        let key = Mark::make(self.query.as_bytes());
        let filter = book.filter(|_| self.query.is_ascii() && self.query.len() >= 3);
        let mut keep = vec![true; names.len()];
        if let Some(book) = filter {
            let b = book.lock().map_err(|_| "index")?;
            if b.watcher == watcher {
                for (i, name) in names.iter().enumerate() {
                    if !self.dirty.contains_key(name) && classify(name) != Some(Language::Rust) {
                        if let Some(m) = b.entries.get(name) {
                            keep[i] = m.possible(key)
                        }
                    }
                }
            }
        }
        for lang in [Language::Java, Language::Web, Language::Rust] {
            let mut files = Files::new();
            let mut bytes = 0;
            let mut flush = |files: &mut Files, prefix: &str| -> Result<(), String> {
                if files.is_empty() {
                    return Ok(());
                }
                check(None)?;
                let batch = std::mem::take(files);
                let mut w = Workspace::for_language(
                    lang,
                    &self.root.join(prefix),
                    self.session,
                    batch.clone(),
                    self.budget,
                )
                .map_err(|e| format!("{e:?}"))?;
                let mut cursor = None;
                for _ in 0..32 {
                    let mut p = w.symbols(self.query).map_err(|e| format!("{e:?}"))?;
                    p.request.cursor = cursor.clone();
                    check(Some(p.cancellation()))?;
                    let answer = p.resolve();
                    check(None)?;
                    let next = answer.page.next_cursor.clone();
                    let (items, _) = w.candidates(answer).map_err(|e| format!("{e:?}"))?;
                    for (path, item) in items {
                        if let Some(t) = batch.get(&path) {
                            emit(format!("{prefix}{path}"), item, t)
                        }
                    }
                    if next.is_none() || next == cursor {
                        break;
                    }
                    cursor = next;
                }
                Ok(())
            };
            if lang == Language::Rust {
                // Only the complete authorized inventory defines absence. Never walk the
                // disk to discover modules, or hand arbitrary 256-file slices to Rust.
                let inventory: std::collections::HashSet<_> =
                    names.iter().map(String::as_str).collect();
                for manifest in names
                    .iter()
                    .filter(|n| n.as_str() == "Cargo.toml" || n.ends_with("/Cargo.toml"))
                {
                    check(None)?;
                    if !safe_name(manifest) {
                        continue;
                    }
                    let prefix = manifest.strip_suffix("Cargo.toml").unwrap();
                    let base = self.root.join(prefix);
                    if base.canonicalize().ok().as_ref() != Some(&base) {
                        continue;
                    }
                    let inputs = hyper_rust_lsp::bounded_crate(COUNT, BYTES, |rel, cap| {
                        use hyper_lsp_core::Error;
                        check(None).map_err(|_| Error::Stale)?;
                        let name = format!("{prefix}{rel}");
                        if !safe_name(&name) {
                            return Err(Error::Denied);
                        }
                        if !inventory.contains(name.as_str()) {
                            return Ok(None);
                        }
                        let cap = cap.min(2_000_000);
                        if let Some(text) = self.dirty.get(&name) {
                            if text.len() > cap {
                                return Err(Error::BudgetExceeded);
                            }
                            return Ok(Some(text.clone()));
                        }
                        let path = self.root.join(&name);
                        if path.canonicalize().map_err(|_| Error::Stale)? != path {
                            return Err(Error::Denied);
                        }
                        let mut file = std::fs::File::open(&path).map_err(|_| Error::Stale)?;
                        let meta = file.metadata().map_err(|_| Error::Stale)?;
                        if !meta.is_file() || meta.len() > cap as u64 {
                            return Err(Error::BudgetExceeded);
                        }
                        check(None).map_err(|_| Error::Stale)?;
                        let mut data = vec![0; meta.len() as usize];
                        file.read_exact(&mut data).map_err(|_| Error::Stale)?;
                        let after = file.metadata().map_err(|_| Error::Stale)?;
                        if file.read(&mut [0]).map_err(|_| Error::Stale)? != 0
                            || after.modified().ok() != meta.modified().ok()
                            || path.canonicalize().ok().as_ref() != Some(&path)
                        {
                            return Err(Error::Stale);
                        }
                        check(None).map_err(|_| Error::Stale)?;
                        Ok(Some(
                            String::from_utf8(data).map_err(|_| Error::Invalid)?.into(),
                        ))
                    });
                    check(None)?;
                    // The enclosing overflow page is always Partial. Never publish
                    // truncated input on unsupported targets, cfg or budget failure.
                    if matches!(
                        inputs,
                        Err(hyper_lsp_core::Error::Stale | hyper_lsp_core::Error::Cancelled)
                    ) {
                        return Err("Rust 快照已失效".into());
                    }
                    if let Ok(inputs) = inputs {
                        let mut package = inputs.into_iter().collect::<Files>();
                        flush(&mut package, prefix)?;
                    }
                }
                continue;
            }
            let selected: Vec<_> = names
                .iter()
                .enumerate()
                .filter(|(at, name)| keep[*at] && classify(name) == Some(lang) && safe_name(name))
                .map(|(_, name)| name)
                .collect();
            let open = |name: &String| {
                if self.dirty.contains_key(name) {
                    return None;
                }
                let path = self.root.join(name);
                if path.canonicalize().ok().as_ref() != Some(&path) {
                    return None;
                }
                let file = std::fs::File::open(path).ok()?;
                let meta = file.metadata().ok()?;
                (meta.is_file() && meta.len() <= 2_000_000).then_some((file, meta.len()))
            };
            // Overlap path checks and opens only. Ordered delivery keeps batch
            // boundaries deterministic and a single reader enforces the byte cap.
            std::thread::scope(|pool| -> Result<(), String> {
                let mut lanes = Vec::new();
                if selected.len() >= 128 {
                    let (open, guard, paths) = (&open, &check, &selected);
                    for lane in 0..3 {
                        let (tx, rx) = std::sync::mpsc::sync_channel(2);
                        std::thread::Builder::new()
                            .spawn_scoped(pool, move || {
                                for name in paths.iter().skip(lane).step_by(3) {
                                    if guard(None).is_err() || tx.send(open(name)).is_err() {
                                        break;
                                    }
                                }
                            })
                            .map_err(|e| e.to_string())?;
                        lanes.push(rx);
                    }
                }
                // Early exit drops receivers before joining workers.
                for (at, &name) in selected.iter().enumerate() {
                    check(None)?;
                    let opened = if lanes.is_empty() {
                        open(name)
                    } else {
                        lanes[at % lanes.len()].recv().map_err(|_| "cancelled")?
                    };
                    if files.len() == COUNT || bytes > BYTES - 2_000_000 {
                        flush(&mut files, "")?;
                        bytes = 0;
                    }
                    let text = if let Some(t) = self.dirty.get(name) {
                        if t.len() > 2_000_000 {
                            continue;
                        }
                        t.clone()
                    } else {
                        let Some((file, len)) = opened else { continue };
                        let mut t = String::new();
                        if file.take(len + 1).read_to_string(&mut t).is_err()
                            || t.len() as u64 != len
                        {
                            continue;
                        }
                        if let Some(book) = book {
                            let mut b = book.lock().map_err(|_| "index")?;
                            check(None)?;
                            if b.watcher == watcher {
                                b.record(name, &t);
                            }
                            if b.watcher == watcher
                                && filter.is_some()
                                && b.entries.get(name).is_some_and(|m| !m.possible(key))
                            {
                                continue;
                            }
                        }
                        Arc::from(t)
                    };
                    bytes += text.len();
                    files.insert(name.clone(), text);
                }
                Ok(())
            })?;
            flush(&mut files, "")?;
        }
        Ok(())
    }
}
