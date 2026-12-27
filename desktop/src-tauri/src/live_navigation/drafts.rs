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
        state.entries = next;
        state.revision = batch.revision;
        // 与在途查询共用代次栅栏，提交后的确认操作无法复用切换前的结果。
        self.invalidate();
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
