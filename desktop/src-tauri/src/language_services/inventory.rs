//! 仅保存经过授权的 URI 和内容指纹，源码随调用释放。
//! 项目切换、撤权和文件变更均推进同一个 epoch。
use super::{Error, Language, Result, uri};
use hyper_lsp_core::Cancellation;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{File, Metadata},
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

// Core 的 WorkspaceFiles::read 不带取消参数。一个 Scope 只在持有 cache 锁时
// 同步查询清单，主根和关联根共用该次请求。读取令牌独立于 cache 锁，撤销不等待 I/O。
#[derive(Default)]
pub(crate) struct ReadControl {
    current: Mutex<Option<(Option<u64>, Cancellation)>>,
}

pub(crate) struct ActiveRead<'a>(&'a ReadControl);

impl Drop for ActiveRead<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.current.lock() {
            *active = None;
        }
    }
}

impl ReadControl {
    pub(crate) fn begin(&self, seq: u64, token: Cancellation) -> Result<ActiveRead<'_>> {
        self.bind(Some(seq), token)
    }

    pub(crate) fn begin_editor(&self, token: Cancellation) -> Result<ActiveRead<'_>> {
        self.bind(None, token)
    }

    fn bind(&self, seq: Option<u64>, token: Cancellation) -> Result<ActiveRead<'_>> {
        let mut active = self.current.lock().map_err(|_| Error::Stale)?;
        if active.is_some() {
            return Err(Error::Stale);
        }
        if token.cancelled() {
            return Err(Error::Cancelled);
        }
        *active = Some((seq, token));
        Ok(ActiveRead(self))
    }

    pub(crate) fn cancel_before(&self, seq: u64) {
        if let Ok(active) = self.current.lock() {
            if let Some((_, token)) = active
                .as_ref()
                .filter(|(id, _)| id.is_some_and(|v| v < seq))
            {
                token.cancel();
            }
        }
    }

    pub(crate) fn current_token(&self) -> Result<Cancellation> {
        self.current
            .lock()
            .map_err(|_| Error::Stale)?
            .as_ref()
            .map(|(_, token)| token.clone())
            .ok_or(Error::Stale)
    }
    fn check(&self) -> Result<()> {
        let active = self.current.lock().map_err(|_| Error::Stale)?;
        let (_, token) = active.as_ref().ok_or(Error::Stale)?;
        if token.cancelled() {
            return Err(Error::Cancelled);
        }
        Ok(())
    }
}

#[derive(Clone)]
struct Entry {
    name: Box<str>,
    language: Language,
    digest: [u8; 32],
    bytes: u64,
}
// A root proof is scoped to one synchronous call on this thread. Nested
// bindings and other threads must independently establish directory identity.
thread_local! {
    static CHECKED_ROOT: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(None) };
}

pub(crate) struct Inventory {
    root: PathBuf,
    entries: BTreeMap<String, Entry>,
    epoch: Arc<AtomicU64>,
    revision: u64,
    reads: Arc<ReadControl>,
    trusted: Option<(u64, Arc<dyn Fn(bool) -> bool + Send + Sync>)>,
}

const CHUNK: usize = 64 * 1024;

// 校验已打开的句柄，防止检查路径和打开文件之间的父目录替换。
#[cfg(windows)]
fn at_path(file: &File, path: &Path, meta: &Metadata) -> bool {
    use std::os::windows::{ffi::OsStrExt, fs::MetadataExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, GetFinalPathNameByHandleW,
    };
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return false;
    }
    let mut buf = vec![0u16; path.as_os_str().encode_wide().count() + 1];
    // SAFETY: file 全程持有句柄，buf 已初始化，长度按 UTF-16 单元传入。
    let len = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
    } as usize;
    len != 0
        && len < buf.len()
        && path
            .as_os_str()
            .encode_wide()
            .eq(buf[..len].iter().copied())
}

#[cfg(unix)]
fn at_path(_file: &File, path: &Path, meta: &Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    path.symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.dev() == meta.dev() && m.ino() == meta.ino())
}

fn open(path: &Path) -> Result<(File, Metadata)> {
    if path.canonicalize().ok().as_deref() != Some(path) {
        return Err(Error::Denied);
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use rustix::fs::OFlags;
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32);
    }
    let file = options.open(path).map_err(|_| Error::Denied)?;
    let meta = file.metadata().map_err(|_| Error::Denied)?;
    if !meta.is_file() || !at_path(&file, path, &meta) {
        return Err(Error::Denied);
    }
    Ok((file, meta))
}

#[cfg(all(test, windows))]
pub(crate) static SOURCE_STREAMS: AtomicU64 = AtomicU64::new(0);

#[cfg(all(test, windows))]
thread_local! {
    pub(crate) static TRACK_READS: std::cell::RefCell<Option<std::collections::BTreeSet<PathBuf>>> =
        const { std::cell::RefCell::new(None) };
}

fn stream(
    path: &Path,
    expected: Option<u64>,
    check: &impl Fn() -> Result<()>,
    mut consume: impl FnMut(&[u8]) -> Result<()>,
) -> Result<([u8; 32], u64)> {
    check()?;
    #[cfg(all(test, windows))]
    SOURCE_STREAMS.fetch_add(1, Ordering::Relaxed);
    #[cfg(all(test, windows))]
    TRACK_READS.with_borrow_mut(|reads| {
        if let Some(paths) = reads { paths.insert(path.to_owned()); }
    });
    let (mut file, initial) = open(path)?;
    if expected.is_some_and(|bytes| bytes != initial.len()) {
        return Err(Error::Stale);
    }
    let mut digest = Sha256::new();
    let mut buffer = [0u8; CHUNK];
    let mut bytes = 0;
    loop {
        check()?;
        let read = match file.read(&mut buffer) {
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) if expected.is_some() => return Err(Error::Invalid),
            Err(_) => return Err(Error::Stale),
        };
        check()?;
        if read == 0 {
            break;
        }
        bytes += read as u64;
        if bytes > initial.len() {
            return Err(Error::Stale);
        }
        consume(&buffer[..read])?;
        digest.update(&buffer[..read]);
    }
    let current = file.metadata().map_err(|_| Error::Stale)?;
    if bytes != initial.len()
        || current.len() != bytes
        || initial.modified().ok() != current.modified().ok()
        || !at_path(&file, path, &current)
        || path.canonicalize().ok().as_deref() != Some(path)
    {
        return Err(Error::Stale);
    }
    check()?;
    Ok((digest.finalize().into(), bytes))
}

fn append(data: &mut Vec<u8>, chunk: &[u8], expected: usize) -> Result<()> {
    if chunk.len() > expected.saturating_sub(data.len()) {
        return Err(Error::Stale);
    }
    if data.capacity() - data.len() < chunk.len() {
        // 按已读量增长，避免首块或提前取消时就预分配整个文件。
        let additional = data
            .len()
            .max(chunk.len())
            .max(CHUNK)
            .min(expected - data.len());
        data.try_reserve_exact(additional)
            .map_err(|_| Error::BudgetExceeded)?;
    }
    data.extend_from_slice(chunk);
    Ok(())
}

impl Inventory {
    pub(crate) fn ready_sources(
        root: &Path,
        files: Vec<(String, (String, [u8; 32], u64))>,
        classify: impl Fn(&str) -> Option<Language>,
        epoch: Arc<AtomicU64>,
        revision: u64,
        reads: Arc<ReadControl>,
        generation: u64,
        current: Arc<dyn Fn(bool) -> bool + Send + Sync>,
    ) -> Result<Self> {
        let mut entries = BTreeMap::new();
        for (name, (confirmed, digest, bytes)) in files {
            let language = match classify(&name) {
                Some(Language::Java) if name.ends_with(".java") => Language::Java,
                Some(Language::Rust) if name.ends_with(".rs") => Language::Rust,
                Some(Language::Web) if !super::project_model(&name) => Language::Web,
                _ => return Err(Error::Denied),
            };
            let key = uri(language, root, &name)?;
            if key != confirmed { return Err(Error::Stale); }
            let entry = Entry { name: name.into(), language, digest, bytes };
            if entries.insert(key, entry).is_some() { return Err(Error::Invalid); }
        }
        let result = Self { root: root.into(), entries, epoch, revision, reads,
            trusted: Some((generation, current)) };
        if !result.valid() { return Err(Error::Stale); }
        Ok(result)
    }

    pub(crate) fn capture(
        root: &Path,
        names: &[String],
        language: impl Fn(&str) -> Option<Language>,
        epoch: Arc<AtomicU64>,
        revision: u64,
        reads: Arc<ReadControl>,
        guard: impl Fn() -> bool,
    ) -> Result<Self> {
        let mut entries = BTreeMap::new();
        for name in names {
            if epoch.load(Ordering::Acquire) != revision {
                return Err(Error::Stale);
            }
            let lang = language(name).ok_or(Error::Denied)?;
            let key = uri(lang, root, name)?;
            let check = || {
                if epoch.load(Ordering::Acquire) != revision {
                    return Err(Error::Stale);
                }
                if !guard() {
                    return Err(Error::Cancelled);
                }
                reads.check()
            };
            let (digest, bytes) = stream(&root.join(name), None, &check, |_| Ok(()))?;
            if entries
                .insert(
                    key,
                    Entry {
                        name: name.as_str().into(),
                        language: lang,
                        digest,
                        bytes,
                    },
                )
                .is_some()
            {
                return Err(Error::Invalid);
            }
        }
        if !guard() || epoch.load(Ordering::Acquire) != revision {
            return Err(Error::Stale);
        }
        reads.check()?;
        Ok(Self {
            root: root.into(),
            entries,
            epoch,
            revision,
            reads,
            trusted: None,
        })
    }

    // Keep rejected resources out of the provider's WorkspaceFiles::visit.
    pub(crate) fn exclude(&mut self, language: Language, name: &str) -> Result<()> {
        self.entries
            .remove(&uri(language, &self.root, name)?)
            .ok_or(Error::Stale)?;
        Ok(())
    }

    pub(crate) fn include_verified(&mut self, prior: &Self) -> Result<()> {
        if self.root != prior.root
            || !Arc::ptr_eq(&self.epoch, &prior.epoch)
            || !self.valid()
            || !prior.valid()
        {
            return Err(Error::Stale);
        }
        self.reads.check()?;
        for (key, entry) in &prior.entries {
            if self.entries.insert(key.clone(), entry.clone()).is_some() {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }

    pub(crate) fn source_bytes(&self, language: Language, name: &str) -> Result<usize> {
        let key = uri(language, &self.root, name)?;
        let entry = self.entries.get(&key).ok_or(Error::Denied)?;
        usize::try_from(entry.bytes).map_err(|_| Error::BudgetExceeded)
    }

    pub(crate) fn has_language(&self, lang: Language) -> bool {
        self.entries.values().any(|e| e.language == lang)
    }
    pub(crate) fn largest_rust_source(&self) -> u64 {
        self.entries
            .values()
            .filter(|e| e.language == Language::Rust && e.name.ends_with(".rs"))
            .map(|e| e.bytes)
            .max()
            .unwrap_or_default()
    }
    pub(crate) fn contains(&self, lang: Language, name: &str) -> bool {
        self.valid()
            && uri(lang, &self.root, name)
                .ok()
                .is_some_and(|u| self.entries.contains_key(&u))
    }
    pub(crate) fn valid(&self) -> bool {
        self.epoch.load(Ordering::Acquire) == self.revision
            && self.trusted.as_ref().is_none_or(|(generation, current)| {
                current(CHECKED_ROOT.get() == Some(*generation))
            })
    }

    // No result escapes until a second identity check. Never reuse the proof
    // between requests. Each stream still verifies its own path and SHA-256.
    pub(crate) fn with_checked_root<T>(&self, run: impl FnOnce() -> T) -> Result<T> {
        let Some((generation, current)) = &self.trusted else { return Ok(run()) };
        let check = || {
            if self.epoch.load(Ordering::Acquire) != self.revision || !current(false) {
                return Err(Error::Stale);
            }
            Ok(())
        };
        struct Restore(Option<u64>);
        impl Drop for Restore {
            fn drop(&mut self) { CHECKED_ROOT.set(self.0); }
        }
        check()?;
        let restore = Restore(CHECKED_ROOT.replace(Some(*generation)));
        let result = run();
        drop(restore);
        check()?;
        Ok(result)
    }
    pub(crate) fn names(&self) -> impl Iterator<Item = &str> {
        self.entries.values().map(|entry| entry.name.as_ref())
    }

    pub(crate) fn enumerate_with(
        &self,
        extra: &Self,
        cancel: &Cancellation,
        visit: &mut dyn FnMut(&str) -> Result<()>,
    ) -> Result<()> {
        let mut additional = extra.entries.keys().peekable();
        let mut emit = |key: &str| {
            if cancel.cancelled() {
                return Err(Error::Cancelled);
            }
            if !extra.valid() || !self.valid() {
                return Err(Error::Stale);
            }
            self.reads.check()?;
            visit(key)
        };
        self.enumerate(cancel, &mut |key| {
            while let Some(next) = additional.next_if(|name| name.as_str() < key) {
                emit(next)?;
            }
            if additional.peek().is_some_and(|name| name.as_str() == key) {
                return Err(Error::Invalid);
            }
            emit(key)
        })?;
        for key in additional {
            emit(key)?;
        }
        Ok(())
    }

    pub(crate) fn enumerate(
        &self,
        cancel: &Cancellation,
        visit: &mut dyn FnMut(&str) -> Result<()>,
    ) -> Result<()> {
        for key in self.entries.keys() {
            if cancel.cancelled() {
                return Err(Error::Cancelled);
            }
            if !self.valid() {
                return Err(Error::Stale);
            }
            self.reads.check()?;
            visit(key)?;
        }
        if !self.valid() {
            return Err(Error::Stale);
        }
        if cancel.cancelled() {
            return Err(Error::Cancelled);
        }
        self.reads.check()
    }
    pub(crate) fn read_uri(&self, key: &str) -> Result<Arc<str>> {
        self.read_or_verify(key, None)
    }
    fn read_or_verify(&self, key: &str, prior: Option<&Arc<str>>) -> Result<Arc<str>> {
        if !self.valid() {
            return Err(Error::Stale);
        }
        let entry = self.entries.get(key).ok_or(Error::Denied)?;
        let path = self.root.join(entry.name.as_ref());
        let check = || {
            if !self.valid() {
                return Err(Error::Stale);
            }
            self.reads.check()
        };
        let expected = usize::try_from(entry.bytes).map_err(|_| Error::BudgetExceeded)?;
        let mut data = Vec::new();
        let (digest, _) = stream(&path, Some(entry.bytes), &check, |chunk| {
            if prior.is_none() {
                append(&mut data, chunk, expected)?;
            }
            Ok(())
        })?;
        // UTF-8 字符允许跨块。String 接管原缓冲区，只有 Core 要求的 Arc<str> 另占一份。
        let text = String::from_utf8(data).map_err(|_| Error::Invalid)?;
        if digest != entry.digest {
            return Err(Error::Stale);
        }
        check()?;
        let text = prior.cloned().unwrap_or_else(|| text.into());
        check()?;
        Ok(text)
    }
    pub(crate) fn read_source(&self, language: Language, name: &str) -> Result<Arc<str>> {
        self.read_uri(&uri(language, &self.root, name)?)
    }
}

// Delivery keeps its original snapshot alive through finish. Charge it across
// every page of this document, independently of Core's extraction leases.
struct ProbeSnapshot {
    key: String,
    text: Arc<str>,
    _source: hyper_lsp_core::Lease,
}

pub(crate) struct ProbeFiles {
    inventory: Arc<Inventory>,
    budget: Arc<hyper_lsp_core::Budget>,
    snapshot: Mutex<Option<ProbeSnapshot>>,
}

impl ProbeFiles {
    pub(crate) fn new(inventory: Arc<Inventory>, budget: Arc<hyper_lsp_core::Budget>) -> Self {
        Self {
            inventory,
            budget,
            snapshot: Mutex::new(None),
        }
    }

    pub(crate) fn with_document<T>(&self, visit: impl FnOnce() -> Result<T>) -> Result<T> {
        struct Reset<'a>(&'a ProbeFiles);
        impl Drop for Reset<'_> {
            fn drop(&mut self) {
                self.0
                    .snapshot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take();
            }
        }
        let _reset = Reset(self);
        visit()
    }
}

impl hyper_lsp_core::shared::WorkspaceFiles for ProbeFiles {
    fn visit(
        &self,
        cancel: &Cancellation,
        visit: &mut dyn FnMut(&str) -> Result<()>,
    ) -> Result<()> {
        self.inventory.enumerate(cancel, visit)
    }
    fn read(&self, key: &str) -> Result<Arc<str>> {
        let mut slot = self.snapshot.lock().map_err(|_| Error::Unavailable)?;
        if !self.inventory.valid() {
            return Err(Error::Stale);
        }
        self.inventory.reads.check()?;
        if let Some(prior) = slot.as_ref() {
            // This manifest serves only single-source DocumentSymbol requests.
            if prior.key != key {
                return Err(Error::Invalid);
            }
            return self.inventory.read_or_verify(key, Some(&prior.text));
        }
        let entry = self.inventory.entries.get(key).ok_or(Error::Denied)?;
        let bytes = usize::try_from(entry.bytes).map_err(|_| Error::BudgetExceeded)?;
        let source = self.budget.reserve(bytes)?;
        let text = {
            let _buffer = self.budget.reserve(bytes)?;
            self.inventory.read_uri(key)?
        };
        *slot = Some(ProbeSnapshot {
            key: key.into(),
            text: text.clone(),
            _source: source,
        });
        Ok(text)
    }
    fn current(&self) -> bool {
        self.inventory.valid()
    }
}

impl hyper_lsp_core::shared::WorkspaceFiles for Inventory {
    fn trusted_epoch(&self) -> Option<u64> {
        let (generation, _) = self.trusted.as_ref()?;
        self.valid().then_some(*generation)
    }
    #[cfg(windows)]
    fn authorized_digest(&self, key: &str, epoch: u64) -> Result<Option<[u8; 32]>> {
        let Some((generation, _)) = &self.trusted else { return Ok(None) };
        self.reads.check()?;
        if epoch != *generation || !self.valid() { return Err(Error::Stale); }
        let entry = self.entries.get(key).ok_or(Error::Denied)?;
        self.reads.check()?;
        if !self.valid() { return Err(Error::Stale); }
        Ok(Some(entry.digest))
    }
    #[cfg(windows)]
    fn confirmed_digest(&self, key: &str) -> Result<Option<[u8; 32]>> {
        if self.trusted.is_none() { return Ok(None); }
        if !self.valid() { return Err(Error::Stale); }
        let entry = self.entries.get(key).ok_or(Error::Denied)?;
        Ok(Some(entry.digest))
    }

    fn visit(
        &self,
        cancel: &Cancellation,
        visit: &mut dyn FnMut(&str) -> Result<()>,
    ) -> Result<()> {
        self.enumerate(cancel, visit)
    }
    fn read(&self, key: &str) -> Result<Arc<str>> {
        self.read_uri(key)
    }
    fn current(&self) -> bool {
        self.valid()
    }
}

#[cfg(windows)]
pub(crate) struct Partition(pub Arc<Inventory>, pub Language, pub u64);

#[cfg(windows)]
impl Partition {
    fn check(&self, key: &str) -> Result<()> {
        if !self.0.valid() { return Err(Error::Stale); }
        self.0.reads.check()?;
        if !self.0.entries.get(key).is_some_and(|e| e.language == self.1) {
            return Err(Error::Denied);
        }
        Ok(())
    }
}

#[cfg(windows)]
impl hyper_lsp_core::shared::WorkspaceFiles for Partition {
    fn current(&self) -> bool { self.0.valid() }
    fn trusted_epoch(&self) -> Option<u64> {
        self.0.trusted_epoch().map(|_| self.2)
    }
    fn authorized_digest(&self, key: &str, epoch: u64) -> Result<Option<[u8; 32]>> {
        if epoch != self.2 { return Err(Error::Stale); }
        self.check(key)?;
        self.0.authorized_digest(key, self.0.trusted_epoch().ok_or(Error::Stale)?)
    }
    fn confirmed_digest(&self, key: &str) -> Result<Option<[u8; 32]>> {
        self.check(key)?;
        self.0.confirmed_digest(key)
    }
    fn read(&self, key: &str) -> Result<Arc<str>> {
        self.check(key)?;
        self.0.read_uri(key)
    }
    fn visit(&self, cancel: &Cancellation, visitor: &mut dyn FnMut(&str) -> Result<()>) -> Result<()> {
        self.0.enumerate(cancel, &mut |key| {
            if self.0.entries[key].language == self.1 { visitor(key)?; }
            Ok(())
        })
    }
}

#[cfg(windows)]
impl Inventory {
    pub(crate) fn symbol_target(&self, lang: Language, key: &str) -> Result<(&str, [u8; 32])> {
        if self.trusted.is_none() || !self.valid() { return Err(Error::Stale); }
        self.reads.check()?;
        let entry = self.entries.get(key).ok_or(Error::Denied)?;
        if entry.language != lang || super::project_model(&entry.name) { return Err(Error::Denied); }
        Ok((&entry.name, entry.digest))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn probe_reuses_one_charged_source_but_rechecks_digest_and_authorization() {
        use hyper_lsp_core::shared::WorkspaceFiles;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let name = "src/main/resources/mapper/Mapper.xml";
        fs::create_dir_all(root.join("src/main/resources/mapper")).unwrap();
        let text = "<mapper/>";
        fs::write(root.join(name), text).unwrap();
        let key = uri(Language::Java, &root, name).unwrap();
        let reads = Arc::new(ReadControl::default());
        let _active = reads.begin(1, Cancellation::default()).unwrap();
        let epoch = Arc::new(AtomicU64::new(1));
        let files = Inventory::capture(
            &root,
            &[name.into()],
            |_| Some(Language::Java),
            epoch.clone(),
            1,
            reads.clone(),
            || true,
        )
        .unwrap();
        let budget = Arc::new(hyper_lsp_core::Budget::new(text.len() * 2));
        let probe = ProbeFiles::new(Arc::new(files), budget.clone());
        let pressure = budget.reserve(1).unwrap();
        assert_eq!(
            probe.with_document(|| probe.read(&key).map(drop)),
            Err(Error::BudgetExceeded)
        );
        drop(pressure);
        assert_eq!(budget.in_use(), 0);
        let result = probe.with_document(|| {
            let first = probe.read(&key)?;
            assert_eq!(budget.in_use(), text.len());
            let _core = budget.reserve(text.len())?;
            assert!(Arc::ptr_eq(&first, &probe.read(&key)?));
            fs::write(root.join(name), "<Mapper/>").unwrap();
            assert_eq!(probe.read(&key), Err(Error::Stale));
            fs::write(root.join(name), text).unwrap();
            epoch.fetch_add(1, Ordering::AcqRel);
            probe.read(&key).map(drop)
        });
        assert_eq!(result, Err(Error::Stale));
        assert_eq!(budget.in_use(), 0);
    }

    #[test]
    fn stream_stops_after_one_chunk_on_cancellation_and_rejects_file_growth() {
        use std::io::Write;
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().canonicalize().unwrap().join("A.java");
        let length = CHUNK * 5;
        fs::write(&path, vec![b'x'; length]).unwrap();
        let reads = ReadControl::default();
        let token = Cancellation::default();
        let _active = reads.begin(1, token.clone()).unwrap();
        let mut data = Vec::new();
        let result = stream(&path, Some(length as u64), &|| reads.check(), |chunk| {
            append(&mut data, chunk, length)?;
            token.cancel();
            Ok(())
        });
        assert_eq!(result, Err(Error::Cancelled));
        assert!(!data.is_empty() && data.len() <= CHUNK);
        assert!(data.capacity() < length);
        let mut changed = false;
        let result = stream(&path, None, &|| Ok(()), |_| {
            if !changed {
                changed = true;
                let mut out = File::options().append(true).open(&path).unwrap();
                out.write_all(b"!").unwrap();
            }
            Ok(())
        });
        assert_eq!(result, Err(Error::Stale));
    }

    #[test]
    fn stream_validates_cross_chunk_utf8_empty_files_and_the_current_path() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let text = format!("{}中文", " ".repeat(CHUNK - 1));
        fs::write(root.join("A.java"), &text).unwrap();
        fs::write(root.join("B.java"), [0xe4, 0xb8]).unwrap();
        fs::write(root.join("C.java"), []).unwrap();
        let reads = Arc::new(ReadControl::default());
        let _active = reads.begin(1, Cancellation::default()).unwrap();
        let files = Inventory::capture(
            &root,
            &["A.java".into(), "B.java".into(), "C.java".into()],
            |_| Some(Language::Java),
            Arc::new(AtomicU64::new(1)),
            1,
            reads.clone(),
            || true,
        )
        .unwrap();
        let read = |name| files.read_source(Language::Java, name);
        assert_eq!(read("A.java").unwrap().as_ref(), text);
        assert_eq!(read("B.java"), Err(Error::Invalid));
        assert_eq!(read("C.java").unwrap().as_ref(), "");
        fs::write(root.join("A.java"), "shorter").unwrap();
        assert_eq!(read("A.java"), Err(Error::Stale));
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            fs::write(outside.path().join("A.java"), text).unwrap();
            fs::remove_file(root.join("A.java")).unwrap();
            std::os::unix::fs::symlink(outside.path().join("A.java"), root.join("A.java")).unwrap();
            let key = files
                .entries
                .keys()
                .find(|k| k.ends_with("/A.java"))
                .unwrap();
            assert_eq!(files.read_uri(key), Err(Error::Denied));
        }
    }

    #[test]
    fn editor_read_ignores_navigation_cancel_but_honors_its_own_token() {
        let reads = ReadControl::default();
        let editor = Cancellation::default();
        let _active = reads.begin_editor(editor.clone()).unwrap();
        reads.cancel_before(u64::MAX);
        assert_eq!(reads.check(), Ok(()));
        editor.cancel();
        assert_eq!(reads.check(), Err(Error::Cancelled));
    }

    #[test]
    fn read_binding_is_scoped_even_on_early_exit_and_skips_newer_requests() {
        let reads = ReadControl::default();
        let token = Cancellation::default();
        let early = || -> Result<()> {
            let _active = reads.begin(2, token.clone())?;
            assert!(reads.begin(2, Cancellation::default()).is_err());
            reads.cancel_before(2);
            reads.check()?;
            token.cancel();
            reads.check()
        };
        assert_eq!(early(), Err(Error::Cancelled));
        assert_eq!(reads.check(), Err(Error::Stale));
        let _active = reads.begin(3, Cancellation::default()).unwrap();
        reads.cancel_before(2);
        assert_eq!(reads.check(), Ok(()));
        reads.cancel_before(4);
        assert_eq!(reads.check(), Err(Error::Cancelled));
    }

    #[test]
    fn sorted_inventory_does_not_keep_source_and_rejects_changed_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let epoch = Arc::new(AtomicU64::new(7));
        let list = vec!["Z.java".to_owned(), "A.java".to_owned()];
        fs::write(root.join("Z.java"), "x".repeat(2_000_001)).unwrap();
        fs::write(root.join("A.java"), "class A{}").unwrap();
        let reads = Arc::new(ReadControl::default());
        let _active = reads.begin(1, Cancellation::default()).unwrap();
        let files = Inventory::capture(
            &root,
            &list,
            |_| Some(Language::Java),
            epoch.clone(),
            7,
            reads.clone(),
            || true,
        )
        .unwrap();
        let cancel = Cancellation::default();
        let mut sorted = Vec::new();
        files
            .enumerate(&cancel, &mut |key| {
                sorted.push(key.to_string());
                Ok(())
            })
            .unwrap();
        assert_eq!(sorted.len(), 2);
        assert!(sorted[0].ends_with("/A.java"));
        assert_eq!(files.read_uri(&sorted[1]).unwrap().len(), 2_000_001);
        assert!(files.has_language(Language::Java));
        assert!(!files.contains(Language::Java, "lost.java"));
        assert_eq!(files.read_uri("file:///other/Z.java"), Err(Error::Denied));
        fs::write(root.join("A.java"), "class B{}").unwrap();
        assert_eq!(
            files.read_source(Language::Java, "A.java"),
            Err(Error::Stale)
        );
        cancel.cancel();
        assert_eq!(
            files.enumerate(&cancel, &mut |_| Ok(())),
            Err(Error::Cancelled)
        );
        epoch.fetch_add(1, Ordering::AcqRel);
        assert_eq!(files.read_uri(&sorted[1]), Err(Error::Stale));
    }
}
