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
        #[cfg(test)]
        probe("batch",format_args!("rev={} old={} next={} single={}",batch.revision,state.entries.len(),next.len(),single.is_some()));
        // Old results and cursors always expire, even if the saved facts survive.
        self.reset_cache(|cache, previous, epoch| Cache {
            saved_rust: single.and_then(|(_, doc)| {
                SavedRust::advance(self, cache, previous, epoch, doc)
            }),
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
    version: i64,
    name: String,
    disk: Files,
    domain: Domain,
    session: Arc<hyper_lsp_core::shared::Session>,
}

impl SavedRust {
    fn advance(scope: &Scope, old: Cache, previous: u64, epoch: u64, doc: &Draft) -> Option<Self> {
        #[cfg(test)]
        probe("advance",format_args!("epoch={epoch} prev_ok={} inventory={} partial={} related={} found={} mixed={} other_drafts={} domain={} memory={}",old.epoch==previous,old.inventory.is_some(),old.partial,old.related.len(),old.disk.contains_key(&doc.name),old.disk.keys().any(|n| input_language(n)!=Some(Language::Rust)),old.dirty.keys().any(|n|n!=&doc.name||!old.editor.contains(n)),old.domain.is_some(),old.domain.as_ref().is_some_and(|(d,_)|d.memory_only())));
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
        if !domain.memory_only() {
            return None;
        }
        // Fresh domains apply overlays at 2. Advance independently of UI versions.
        let version = old.overlay_version.max(2).checked_add(1)?;
        domain.edit(Language::Rust, &scope.key, &doc.name, version, doc.text.clone()).ok()?;
        Some(Self { epoch, version, name: doc.name.clone(), disk: old.disk, domain, session })
    }

    pub(super) fn restore(self, cache: &mut Cache, epoch: u64) {
        #[cfg(test)]
        {
            let changed = cache.disk.iter().filter(|(n,t)| self.disk.get(*n).is_some_and(|old| old != *t)).count();
            let added = cache.disk.keys().filter(|n| !self.disk.contains_key(*n)).count();
            let missing = self.disk.keys().filter(|n| !cache.disk.contains_key(*n)).count();
            probe("restore_attempt",format_args!("epoch={epoch} pair={} inventory={} partial={} draft={} expected={} changed={changed} added={added} missing={missing} pending={} parses={}",epoch==self.epoch&&cache.epoch==epoch,cache.inventory.is_some(),cache.partial,cache.dirty.len(),cache.editor.contains(&self.name),cache.pending.len(),self.domain.parses()[2]));
        }
        if epoch == self.epoch
            && cache.epoch == epoch
            && cache.inventory.is_none()
            && !cache.partial
            && cache.dirty.len() == 1
            && cache.editor.contains(&self.name)
            && cache.disk == self.disk
        {
            // Core still owns the original Arcs. Drop the identical temporary
            // reads now, rather than keeping two resident copies of the project.
            cache.disk = self.disk;
            cache.overlay_version = self.version;
            cache.domain = Some((self.domain, self.session));
        }
    }
}
