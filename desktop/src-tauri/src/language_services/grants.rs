//! Native-only grant generations. No IPC endpoint issues or restores one.
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
};

mod interrupted;
#[cfg(all(test, windows))]
mod retirement;

fn key(raw: &str) -> String {
    let p = raw.replace('\\', "/");
    if p.starts_with("//aaw-project/") {
        p
    } else if p.as_bytes().get(1) == Some(&b':') {
        p.to_lowercase()
    } else {
        p
    }
}
// Workspace state only invalidates grants. Membership alone can never mint one.
fn membership(snapshot: Option<&str>, project: &str) -> Option<Value> {
    let doc: Value = serde_json::from_str(snapshot?).ok()?;
    if doc["version"] != 1 || project.starts_with("//aaw-remote/") {
        return None;
    }
    let same = |p: &Value| p.as_str().is_some_and(|p| key(p) == project);
    let listed = doc["recent"].as_array()?.iter().any(|v| same(&v["path"]))
        || doc["favorites"].as_array()?.iter().any(same);
    if !listed
        || doc["removedProjects"]
            .as_array()?
            .iter()
            .any(|v| same(&v["path"]))
    {
        return None;
    }
    let folders = match doc.get("projectFolders") {
        None => Value::Null,
        Some(v) => v.as_object()?.get(project).cloned().unwrap_or(Value::Null),
    };
    Some(folders)
}
pub fn removed(snapshot: Option<&str>, project: &str) -> bool {
    snapshot
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .is_some_and(|doc| {
            doc["removedProjects"].as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|r| r["path"].as_str().is_some_and(|p| key(p) == project))
            })
        })
}
pub fn changed(old: Option<&str>, new: Option<&str>, project: &str) -> bool {
    if old == new {
        return false;
    }
    let before = membership(old, project);
    let after = membership(new, project);
    before.is_none() || before != after
}
pub struct Ledger {
    file: File,
    records: BTreeMap<String, Value>,
    home: PathBuf,
    // Retry a busy retired database only after the last reader drops.
    retired: std::collections::BTreeSet<String>,
    #[cfg(windows)]
    rediscover_retired: bool,
}
fn invalid() -> io::Error {
    io::Error::other("invalid or unclean navigation grant registry")
}
impl Ledger {
    // Only a host-verified private, local directory is eligible. No directory
    // creation or fall back to data_dir, temp, or the workspace in this layer.
    // Another instance cannot edit a locked ledger. A durable fence still
    // prevents it from blessing old grants on shutdown.
    pub fn fence(home: &Path) -> io::Result<()> {
        let path = home.join("revoked-v1");
        if path.is_symlink() {
            return Err(invalid());
        }
        let marker = interrupted::open(&path, File::options().create(true).write(true))?;
        marker.set_len(1)?;
        marker.sync_all()
    }
    pub fn current(&self) -> bool {
        let marker = self.home.join("revoked-v1");
        !marker.is_symlink()
            && match marker.metadata() {
                Ok(meta) => meta.len() == 0,
                Err(err) => err.kind() == io::ErrorKind::NotFound,
            }
    }
    pub fn open(private: Option<&Path>) -> io::Result<Self> {
        let home = private.ok_or_else(invalid)?;
        if !home.is_absolute() || !home.is_dir() || home.is_symlink() {
            return Err(invalid());
        }
        let home = home.canonicalize()?;
        let path = home.join("grants-v1");
        if path.is_symlink() {
            return Err(invalid());
        }
        let mut file = interrupted::open(
            &path,
            File::options().read(true).write(true).create(true).truncate(false),
        )?;
        file.try_lock().map_err(|_| invalid())?;
        if file.metadata()?.len() > 1_048_576 {
            return Err(invalid());
        }
        let mut raw = String::new();
        file.read_to_string(&mut raw)?;
        #[cfg(windows)]
        let _backup;
        let records = if raw.is_empty() {
            BTreeMap::new()
        } else if let Some(payload) = raw.strip_suffix("\nclean-v1") {
            serde_json::from_str(payload).map_err(|_| invalid())?
        } else {
            #[cfg(not(windows))]
            return Err(invalid());
            #[cfg(windows)]
            {
                // Keep the synced archive handle pinned through truncation.
                _backup = interrupted::archive(&home, &raw)?;
                BTreeMap::new()
            }
        };
        // A crash from this point leaves no reusable record, including if saving
        // changed preferences failed mid-flight. Exit must explicitly call finish.
        file.set_len(0)?;
        file.sync_all()?;
        let mut ledger = Self {
            file,
            records,
            home,
            retired: Default::default(),
            #[cfg(windows)]
            rediscover_retired: true,
        };
        if !ledger.current() {
            ledger.records.clear();
            let marker = ledger.home.join("revoked-v1");
            if marker.is_symlink() {
                return Err(invalid());
            }
            let marker = interrupted::open(&marker, File::options().write(true))?;
            marker.set_len(0)?;
            marker.sync_all()?;
        }
        Ok(ledger)
    }
    // Only called after native workspace authorization. Never accept identities
    // from a renderer. physical_id must include root + worktree file identity.
    pub fn authorized(
        &mut self,
        project: &str,
        snapshot: Option<&str>,
        root: &Path,
        physical_id: &str,
        new_generation: impl FnOnce() -> u128,
    ) -> io::Result<String> {
        // Failed revalidation must not leave a reusable grant behind.
        if !self.current() {
            return Err(invalid());
        }
        let previous = self.retire(project);
        let canonical = root.canonicalize()?;
        if physical_id.is_empty()
            || !canonical.is_dir()
            || self.home.starts_with(&canonical)
            || canonical.starts_with(&self.home)
        {
            return Err(invalid());
        }
        let member = membership(snapshot, project).ok_or_else(invalid)?;
        let identity = json!([canonical.to_str().ok_or_else(invalid)?, physical_id, member]);
        if let Some(prev) = previous {
            if prev["identity"] == identity {
                let token = prev["generation"].as_str().ok_or_else(invalid)?;
                if token.len() != 32 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
                    return Err(invalid());
                }
                let token = token.to_owned();
                self.retired.remove(&token);
                self.records.insert(project.into(), prev);
                return Ok(token);
            }
        }
        let token = format!("{:032x}", new_generation());
        // Only the exact identity match above can reopen a generation. A fresh
        // grant must not inherit a retired, active or orphaned directory.
        if self.home.join(&token).try_exists()?
            || self.retired.iter().any(|key| key.eq_ignore_ascii_case(&token))
            || self.records.values().any(|entry| {
                entry["generation"]
                    .as_str()
                    .is_some_and(|key| key.eq_ignore_ascii_case(&token))
            })
        {
            return Err(invalid());
        }
        self.records.insert(
            project.into(),
            json!({"identity":identity,"generation":token}),
        );
        Ok(token)
    }
    pub fn directory(&self, generation: &str, root: &Path) -> io::Result<PathBuf> {
        if generation.len() != 32 || !generation.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(invalid());
        }
        let canonical = root.canonicalize()?;
        if self.home.starts_with(&canonical) || canonical.starts_with(&self.home) {
            return Err(invalid());
        }
        if !self
            .records
            .values()
            .any(|entry| entry["generation"] == generation)
        {
            return Err(invalid());
        }
        let path = self.home.join(generation);
        let fresh = !path.try_exists()?;
        if fresh {
            fs::create_dir(&path)?;
        }
        if !path.symlink_metadata()?.is_dir() || path.canonicalize()? != path {
            return Err(invalid());
        }
        // An existing directory must already carry its exact marker. Otherwise
        // a stale record could make an unrelated database eligible for eviction.
        if fresh {
            let marker = path.join("registered-v1");
            let mut file = File::options().create_new(true).write(true).open(&marker)?;
            file.write_all(generation.as_bytes())?;
            file.sync_all()?;
        }
        if !Self::marked(&path, generation)? {
            return Err(invalid());
        }
        Ok(path)
    }
    // Quota membership lasts beyond revocation. It never grants access.
    fn marked(path: &Path, key: &str) -> io::Result<bool> {
        let marker = path.join("registered-v1");
        if !marker.try_exists()? {
            return Ok(false);
        }
        let meta = marker.symlink_metadata()?;
        if !meta.is_file() || meta.len() != 32 || marker.canonicalize()? != marker {
            return Err(invalid());
        }
        let mut file = interrupted::open(&marker, File::options().read(true))?;
        let mut bytes = [0; 32];
        file.read_exact(&mut bytes)?;
        Ok(bytes.as_slice() == key.as_bytes())
    }
    pub fn registered(&self) -> io::Result<Vec<PathBuf>> {
        let mut dirs = Vec::new();
        for row in fs::read_dir(&self.home)? {
            let row = row?;
            let Ok(name) = row.file_name().into_string() else {
                continue;
            };
            if name.len() != 32 || !name.bytes().all(|c| c.is_ascii_hexdigit()) {
                continue;
            }
            let dir = row.path();
            if !row.file_type()?.is_dir() || dir.canonicalize()? != dir {
                return Err(invalid());
            }
            if Self::marked(&dir, &name)? {
                dirs.push(dir)
            }
        }
        Ok(dirs)
    }
    #[cfg(windows)]
    pub fn trim(&self, limit: u64) -> io::Result<u64> {
        hyper_lsp_core::index::trim_caches(&self.registered()?, limit).map_err(|_| invalid())
    }
    pub fn transition(&mut self, old: Option<&str>, new: Option<&str>) {
        self.records.retain(|project, entry| {
            if !changed(old, new, project) {
                return true;
            }
            // An inactive project has no live domain to retire this generation.
            // Losing membership or changing its configured roots also rotates it.
            if let Some(key) = entry["generation"].as_str() {
                self.retired.insert(key.to_owned());
            }
            false
        });
    }
    fn retire(&mut self, project: &str) -> Option<Value> {
        let entry = self.records.remove(project)?;
        if let Some(key) = entry["generation"].as_str() {
            self.retired.insert(key.to_owned());
        }
        Some(entry)
    }
    pub fn revoke(&mut self, project: &str) {
        drop(self.retire(project));
    }
    pub fn purge_retired(&mut self) -> io::Result<()> {
        if !self.current() {
            return Err(invalid());
        }
        #[cfg(windows)]
        let live: std::collections::BTreeSet<_> = self
            .records
            .values()
            .map(|entry| {
                let key = entry["generation"].as_str().ok_or_else(invalid)?;
                if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(invalid());
                }
                Ok(key.to_ascii_lowercase())
            })
            .collect::<io::Result<_>>()?;
        #[cfg(windows)]
        if self.rediscover_retired {
            // grants-v1 deliberately loses its reusable grants on an unclean exit.
            // A registered-v1 marker survives both that and a busy database at
            // clean shutdown. It proves quota membership, never authorization.
            for dir in self.registered()? {
                let key = dir.file_name().and_then(|s| s.to_str()).ok_or_else(invalid)?;
                if !live.contains(&key.to_ascii_lowercase())
                    && dir.join("index-v1.sqlite").try_exists()?
                {
                    self.retired.insert(key.to_owned());
                }
            }
            self.rediscover_retired = false;
        }
        #[cfg(windows)]
        for key in std::mem::take(&mut self.retired) {
            // Never pass a renderer path, a shared generation or an unregistered
            // directory to Core. Core further checks the lock and SQLite schema.
            if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit())
                || live.contains(&key.to_ascii_lowercase())
            {
                self.retired.insert(key);
                continue;
            }
            let dir = self.home.join(&key);
            let removed = (|| -> io::Result<bool> {
                if !dir.try_exists()? {
                    return Ok(true);
                }
                if !dir.symlink_metadata()?.is_dir() || dir.canonicalize()? != dir
                    || !Self::marked(&dir, &key)?
                {
                    return Err(invalid());
                }
                hyper_lsp_core::index::trim_caches(std::slice::from_ref(&dir), 0)
                    .map_err(|_| invalid())?;
                Ok(!dir.join("index-v1.sqlite").try_exists()?)
            })();
            if !matches!(removed, Ok(true)) {
                self.retired.insert(key);
            }
        }
        if self.retired.is_empty() { Ok(()) } else { Err(invalid()) }
    }
    pub fn finish(mut self) -> io::Result<()> {
        if !self.current() {
            return Err(invalid());
        }
        let bytes = serde_json::to_vec(&self.records).map_err(|_| invalid())?;
        if bytes.len() > 1_048_560 {
            return Err(invalid());
        }
        self.file.rewind()?;
        self.file.write_all(&bytes)?;
        self.file.sync_all()?;
        self.file.write_all(b"\nclean-v1")?;
        self.file.sync_all()
    }
}
pub fn listed(snapshot: Option<&str>, project: &str) -> bool {
    membership(snapshot, project).is_some()
}
