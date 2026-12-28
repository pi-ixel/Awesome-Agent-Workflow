//! 普通编辑器的内存覆盖层。只绑定本次项目授权，绝不写入保存版索引。
use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone)]
struct Draft {
    root: PathBuf,
    name: String,
    version: u64,
    text: Arc<str>,
}

#[derive(Default)]
pub(super) struct Drafts {
    revision: u64,
    entries: BTreeMap<String, Draft>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Update {
    path: String,
    doc_id: String,
    buffer_version: u64,
    text: String,
}

#[derive(serde::Deserialize)]
struct Batch {
    revision: u64,
    alive: Vec<String>,
    changes: Vec<Update>,
}

impl Scope {
    pub(super) fn draft_matches(&self, root: &Path, name: &str, request: &Value) -> Result<bool> {
        let drafts = self.drafts.lock().map_err(|_| STALE)?;
        let doc_id = string(request, "docId")?;
        let version = request["bufferVersion"].as_u64().ok_or(STALE)?;
        Ok(drafts.entries.get(doc_id).is_some_and(|d| {
            d.root == root
                && d.name == name
                && d.version == version
                && Some(d.text.as_ref()) == request["text"].as_str()
        }))
    }
    pub(super) fn synchronize(&self, input: Value) -> Result<Value> {
        self.verify()?;
        let batch: Batch = serde_json::from_value(input).map_err(|_| STALE)?;
        let alive: BTreeSet<_> = batch.alive.iter().collect();
        if batch.revision == 0 || alive.len() != batch.alive.len() {
            return Err(STALE.into());
        }
        let mut updates = BTreeMap::new();
        for doc in batch.changes {
            let (root, name) = self.locate(Path::new(&doc.path))?;
            if doc.doc_id.is_empty()
                || doc.buffer_version == 0
                || doc.text.contains('\0')
                || !alive.contains(&doc.doc_id)
                || updates.contains_key(&doc.doc_id)
                || name.contains([':', '%', '?', '#'])
                || name
                    .split('/')
                    .any(|p| p.eq_ignore_ascii_case(".git") || p.ends_with([' ', '.']))
                || !root.join(&name).is_file()
            {
                return Err(STALE.into());
            }
            updates.insert(
                doc.doc_id,
                Draft {
                    root: root.clone(),
                    name,
                    version: doc.buffer_version,
                    text: doc.text.into(),
                },
            );
        }
        self.verify()?;
        let mut state = self.drafts.lock().map_err(|_| STALE)?;
        if state.revision >= batch.revision {
            return Err(STALE.into());
        }
        let mut next = state.entries.clone();
        next.retain(|id, _| alive.contains(id));
        for (id, update) in updates {
            if let Some(previous) = next.get(&id) {
                if previous.root != update.root
                    || previous.name != update.name
                    || previous.version > update.version
                    || (previous.version == update.version && previous.text != update.text)
                {
                    return Err(STALE.into());
                }
            }
            next.insert(id, update);
        }
        let mut paths = BTreeSet::new();
        if next.len() != alive.len()
            || next
                .values()
                .any(|d| !paths.insert(project_key(&display_path(&d.root.join(&d.name)))))
        {
            return Err(STALE.into());
        }
        let single = next.iter().next().filter(|(id, doc)| {
            next.len() == 1
                && (state.entries.is_empty()
                    || (state.entries.len() == 1 && state.entries.contains_key(*id)))
                && doc.root == self.root
                && doc.name.ends_with(".rs")
                && self.links.is_empty()
        });
        let closing = state.entries.values().next().filter(|doc| {
            next.is_empty() && state.entries.len() == 1 && doc.root == self.root
                && doc.name.ends_with(".rs") && self.links.is_empty()
        });
        // Old results and cursors always expire, even if the saved facts survive.
        self.reset_cache(true, |cache, previous, epoch| Cache {
            saved_rust: if let Some(doc) = closing {
                SavedRust::advance(self, cache, previous, epoch, doc, true)
            } else {
                single.and_then(|(_, doc)| SavedRust::advance(self, cache, previous, epoch, doc, false))
            },
            ..Cache::default()
        });
        state.entries = next;
        state.revision = batch.revision;
        Ok(json!(batch.revision))
    }

    pub(super) fn overlays(
        &self,
        windows: &Windows,
        root: &Path,
        all_text: bool,
    ) -> Result<(Files, BTreeSet<String>)> {
        let mut dirty = windows.overlays(root, &self.key, all_text)?;
        let mut editor = BTreeSet::new();
        let state = self.drafts.lock().map_err(|_| STALE)?;
        for doc in state.entries.values() {
            if doc.root != root || (!all_text && input_language(&doc.name).is_none()) {
                continue;
            }
            let path = root.join(&doc.name);
            if path.canonicalize().ok().as_ref() != Some(&path) || dirty.contains_key(&doc.name) {
                return Err("草稿路径或归属已变化".into());
            }
            dirty.insert(doc.name.clone(), doc.text.clone());
            editor.insert(doc.name.clone());
        }
        Ok((dirty, editor))
    }
}

// This is a one-use handoff, never an alternate source of query answers. Only
// Core owns facts and its lease. No old worker, cursor or disk proof survives.
pub(super) struct SavedRust {
    epoch: u64,
    overlay: Option<i64>,
    name: String,
    disk: Files,
    pub(super) domain: Domain,
    session: Arc<hyper_lsp_core::shared::Session>,
}

impl SavedRust {
    fn advance(scope: &Scope, old: Cache, previous: u64, epoch: u64, doc: &Draft, closing: bool) -> Option<Self> {
        if old.epoch != previous
            || old.inventory.is_some()
            || old.partial
            || !old.related.is_empty()
            || !old.disk.contains_key(&doc.name)
            || old.disk.keys().any(|n| input_language(n) != Some(Language::Rust))
            || old.dirty.keys().any(|n| n != &doc.name || !old.editor.contains(n))
        {
            return None;
        }
        let (domain, session) = old.domain?;
        if !domain.memory_only() && std::env::var("Q106_AB").unwrap()=="old" {
            eprintln!("AB_DURABLE dropped");
            return None;
        }
        if !domain.memory_only() && (!domain.storage_ready() || scope.indexing.collecting()) {
            return None;
        }
        if closing {
            use hyper_lsp_core::HostServices;
            // Retire the old attachment now. The new session has no draft, and
            // cannot serve queries until load has verified the complete disk set.
            if !old.pending.is_empty() || old.dirty.len() != 1
                || scope.revoked.load(Ordering::Acquire)
                || scope.epoch.load(Ordering::Acquire) != epoch
            {
                return None;
            }
            let clean = session.replace_clean(session.revision(), &Cancellation::default()).ok()?;
            return Some(Self {
                epoch, overlay: None, name: doc.name.clone(), disk: old.disk, domain, session: clean,
            });
        }
        // Fresh domains apply overlays at 2. Advance independently of UI versions.
        let version = old.overlay_version.max(2).checked_add(1)?;
        domain.edit(Language::Rust, &scope.key, &doc.name, version, doc.text.clone()).ok()?;
        Some(Self { epoch, overlay: Some(version), name: doc.name.clone(), disk: old.disk, domain, session })
    }

    pub(super) fn needs_siblings(&self, epoch: u64, name: &str) -> bool {
        self.epoch == epoch
            && self.name == name
            && self.disk.keys().any(|p| p != name && p.ends_with(".rs"))
    }

    pub(super) fn restore(self, scope: &Scope, cache: &mut Cache, epoch: u64) {
        if epoch == self.epoch
            && cache.epoch == epoch
            && cache.inventory.is_none()
            && !cache.partial
            && match self.overlay {
                Some(_) => cache.dirty.len() == 1 && cache.editor.contains(&self.name),
                None => cache.pending.is_empty() && cache.dirty.is_empty() && cache.editor.is_empty(),
            }
            && cache.disk == self.disk
            // A matching snapshot does not authorize reuse of a disk-backed
            // runtime. Recheck the same grant as a fresh open, including the
            // physical root, private directory and current generation.
            && (self.domain.memory_only() || lifecycle::can_resume(scope, &self.domain))
            && scope.epoch.load(Ordering::Acquire) == epoch
        {
            // Core still owns the original Arcs. Drop the identical temporary
            // reads now, rather than keeping two resident copies of the project.
            cache.disk = self.disk;
            cache.overlay_version = self.overlay.unwrap_or_default();
            eprintln!("AB_DURABLE resumed");
        cache.domain = Some((self.domain, self.session));
        }
    }
}
