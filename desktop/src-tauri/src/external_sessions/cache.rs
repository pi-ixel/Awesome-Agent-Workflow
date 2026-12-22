use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tempfile::NamedTempFile;

const CACHE_VERSION: u32 = 1;
const CACHE_REL_PATH: &str = "runtime/external-sessions-cache.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CachedSessionMeta {
    pub path: String,
    pub mtime_ms: u64,
    pub size: u64,
    pub agent_id: String,
    pub project: String,
    pub session_id: String,
    pub cwd: String,
    pub title: String,
    pub updated_at: Option<String>,
    pub total_turns: usize,
    pub context_percent: Option<u8>,
    pub edited_files: Vec<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheFile {
    version: u32,
    entries: HashMap<String, CachedSessionMeta>,
}

pub(crate) struct ExternalSessionCache {
    file_path: PathBuf,
    entries: HashMap<String, CachedSessionMeta>,
    dirty: bool,
}

impl ExternalSessionCache {
    pub(crate) fn load(data_dir: &Path) -> Self {
        let file_path = data_dir.join(CACHE_REL_PATH);
        let entries = fs::read_to_string(&file_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<CacheFile>(&raw).ok())
            .filter(|doc| doc.version == CACHE_VERSION)
            .map(|doc| doc.entries)
            .unwrap_or_default();
        Self {
            file_path,
            entries,
            dirty: false,
        }
    }

    pub(crate) fn get(&self, path: &Path, mtime_ms: u64, size: u64) -> Option<&CachedSessionMeta> {
        let key = path.to_string_lossy();
        let entry = self.entries.get(key.as_ref())?;
        (entry.mtime_ms == mtime_ms && entry.size == size).then_some(entry)
    }

    pub(crate) fn put(&mut self, meta: CachedSessionMeta) {
        self.entries.insert(meta.path.clone(), meta);
        self.dirty = true;
    }

    pub(crate) fn find_path(&self, agent_id: &str, project: &str, session_id: &str) -> Option<PathBuf> {
        self.entries
            .values()
            .find(|entry| {
                entry.agent_id == agent_id
                    && entry.project == project
                    && entry.session_id == session_id
            })
            .map(|entry| PathBuf::from(&entry.path))
    }

    pub(crate) fn prune_missing(&mut self, seen_paths: &std::collections::HashSet<String>) {
        let before = self.entries.len();
        self.entries.retain(|key, _| seen_paths.contains(key));
        if self.entries.len() != before {
            self.dirty = true;
        }
    }

    pub(crate) fn save(&mut self) {
        if !self.dirty {
            return;
        }
        let Some(parent) = self.file_path.parent() else {
            return;
        };
        if fs::create_dir_all(parent).is_err() {
            return;
        }
        let doc = CacheFile {
            version: CACHE_VERSION,
            entries: self.entries.clone(),
        };
        let Ok(payload) = serde_json::to_string(&doc) else {
            return;
        };
        // 使用独立随机临时文件 + persist 避免并发 session_search / session_record_read 写冲突
        if let Ok(mut tmp) = NamedTempFile::new_in(parent) {
            if tmp.write_all(payload.as_bytes()).is_ok() && tmp.flush().is_ok() {
                if tmp.persist(&self.file_path).is_ok() {
                    self.dirty = false;
                }
            }
        }
    }
}

pub(crate) fn file_stamp(meta: &fs::Metadata) -> (u64, u64) {
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    (mtime_ms, meta.len())
}
