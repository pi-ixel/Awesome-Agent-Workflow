mod candidate_excerpt;
mod indexing;
mod drafts;
mod environment;
mod lifecycle;
mod linked;
mod mapper;
mod memory;
use mapper::navigation_language;
mod private;
mod route_pages;
mod settings;
#[cfg(test)]
pub(crate) use settings::check_source_masks;
pub(crate) use lifecycle::{set_profile, shutdown, workspace_will_change};
mod text;
// 主窗口只能绑定已登记项目，不信任前端传入的任意路径。
use crate::{
    language_services::{
        Files, Language, Workspace,
        domain::Domain,
        inventory::{Inventory, ReadControl},
        mapper_path, maven_model, project_model, web_model,
    },
    panel_file_search::Search,
    panel_files::display_path,
    session_layout::{primary_project, project_key},
    text_window::Windows,
};
use hyper_lsp_core::{Budget, Cancellation, Operation, Position};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::Manager;
type Result<T> = std::result::Result<T, String>;
fn shared_budget() -> &'static Arc<Budget> {
    BUDGET.get_or_init(|| Arc::new(Budget::new(200_000_000)))
}
static BUDGET: std::sync::OnceLock<Arc<Budget>> = std::sync::OnceLock::new();
static LIVE: AtomicU64 = AtomicU64::new(0);
impl Drop for Scope {
    fn drop(&mut self) {
        if self.revoked.load(Ordering::Acquire) {
            lifecycle::retire(self, true);
        }
        LIVE.fetch_sub(1, Ordering::AcqRel);
    }
}
pub fn query_cold() -> bool {
    active().is_some_and(|s| {
        s.cache
            .lock()
            .is_ok_and(|c| c._catalog.is_none() && c.disk.is_empty() && c.workers.is_empty())
            && s.hints.lock().is_ok_and(|h| h.watcher.is_some())
            && BUDGET.get().is_none_or(|b| b.in_use() == 0)
    })
}
pub fn released() -> bool {
    active().is_none()
        && LIVE.load(Ordering::Acquire) == 0
        && BUDGET.get().is_none_or(|b| b.in_use() == 0)
}
pub struct IsolatedData(pub PathBuf);
static ACTIVE: Mutex<Option<Arc<Scope>>> = Mutex::new(None);
// Text saves and window edits have distinct locks and can overlap.
// Keep the read fence up until the last writer leaves, in either order.
static ACTIVE_WRITERS: AtomicU64 = AtomicU64::new(0);
const STALE: &str = "会话或文件已变化";
const MAX_BYTES: usize = 6_000_000;
#[derive(Default)]
struct Cache {
    prepared_saved: bool,
    // A symbol manifest excludes deferred XML. Never use it for navigation or rebuild.
    symbols_only: bool,
    indexer: Option<Domain>,
    saved_rust: Option<drafts::SavedRust>,
    overlay_version: i64,
    epoch: u64,
    _catalog: Option<Arc<Search>>,
    pending: Vec<String>,
    opened_bundle: Option<String>,
    deferred: bool,
    partial: bool,
    inventory: Option<Arc<Inventory>>,
    mapper_sources: Option<Arc<Inventory>>,
    deferred_mappers: Vec<String>,
    mapper_incomplete: bool,
    manifest_has_java_source: bool,
    manifest_has_web_source: bool,
    largest_rust_source: u64,
    proofs: std::collections::BTreeMap<String, [u8; 32]>,
    bytes: u64,
    last_routes: Option<route_pages::Window>,
    last_symbols: Option<(String, Value)>,
    last_candidates: Option<Value>,
    continuation: Option<(u64, String)>,
    disk: Files,
    dirty: Files,
    editor: std::collections::BTreeSet<String>,
    related: std::collections::BTreeMap<PathBuf, Cache>,
    workers: Vec<(Language, Workspace)>,
    domain: Option<(Domain, Arc<hyper_lsp_core::shared::Session>)>,
}
// 视图代次独立于 H1 快照版本，切换会话或重新打开也不会复用。
static NEXT_VIEW: AtomicU64 = AtomicU64::new(1);
fn next_view() -> u64 {
    NEXT_VIEW.fetch_add(1, Ordering::AcqRel)
}
struct Scope {
    indexing: indexing::Task,
    revoked: std::sync::atomic::AtomicBool,
    inspection: Mutex<Option<(String, Cancellation)>>,
    editor_requests: Mutex<std::collections::BTreeMap<String, Cancellation>>,
    editor_cursors: crate::language_services::Continuations,
    root: PathBuf,
    links: Vec<PathBuf>,
    data: PathBuf,
    project: String,
    key: String,
    ticket: String,
    epoch: Arc<AtomicU64>,
    request: AtomicU64,
    reads: Arc<ReadControl>,
    token: Mutex<Option<Cancellation>>,
    catalog: Mutex<std::sync::Weak<Search>>,
    text: Mutex<Option<text::Cursor>>,
    drafts: Mutex<drafts::Drafts>,
    hints: Mutex<crate::language_services::bounded::Hints>,
    cache: Mutex<Cache>,
}
impl Cache {
    fn prepared(&self) -> bool {
        self.prepared_saved || self.symbols_only
    }
    fn saved(&self, name: &str) -> bool {
        self.disk.contains_key(name)
            || (mapper_path(name)
                && self
                    .mapper_sources
                    .as_ref()
                    .is_some_and(|i| i.contains(Language::Java, name)))
            || self
                .inventory
                .as_ref()
                .is_some_and(|i| input_language(name).is_some_and(|l| i.contains(l, name)))
    }

    fn read(&self, name: &str) -> Result<Arc<str>> {
        if let Some(t) = self.dirty.get(name).or_else(|| self.disk.get(name)) {
            return Ok(t.clone());
        }
        if mapper_path(name) {
            return self
                .mapper_sources
                .as_ref()
                .ok_or(STALE)?
                .read_source(Language::Java, name)
                .map_err(query_error);
        }
        self.inventory
            .as_ref()
            .ok_or(STALE)?
            .read_source(input_language(name).ok_or(STALE)?, name)
            .map_err(|_| STALE.to_owned())
    }
    fn has_language(&self, lang: Language) -> bool {
        self.inventory.as_ref().is_some_and(|i| match lang {
            Language::Java => self.manifest_has_java_source,
            Language::Web => self.manifest_has_web_source,
            _ => i.has_language(lang),
        }) || self
            .disk
            .keys()
            .chain(self.dirty.keys())
            .any(|n| navigation_language(n) == Some(lang))
    }
}

// Keep model inputs out of source selection, symbol scans, hints and rebuild counts.
pub(crate) fn input_language(name: &str) -> Option<Language> {
    if maven_model(name) {
        settings::enabled(Language::Java).then_some(Language::Java)
    } else if web_model(name) {
        settings::enabled(Language::Web).then_some(Language::Web)
    } else {
        navigation_language(name)
    }
}

// A project indexing convention only. Keep ordinary *.min.js and directly
// opened vendor documents eligible for normal language admission.
pub(crate) fn vendor_bundle(name: &str) -> bool {
    name.ends_with(".min.js") && name.split('/').any(|part| part == "vendor")
}

pub fn language(name: &str) -> Option<Language> {
    match name.rsplit_once('.')?.1 {
        "java" => Some(Language::Java),
        "ts" | "tsx" | "js" | "jsx" | "vue" => Some(Language::Web),
        "rs" => Some(Language::Rust),
        "toml" if name.rsplit('/').next() == Some("Cargo.toml") => Some(Language::Rust),
        _ => None,
    }
    .filter(|kind| settings::enabled(*kind))
}
fn candidate_request(input: &Value) -> bool {
    matches!(
        input["op"].as_str(),
        Some("implementation" | "references" | "documentSymbol" | "typeDefinition" | "hover")
    ) || (input["op"] == "definition" && input["includeCandidates"] == true)
}

fn query_error(error: hyper_lsp_core::Error) -> String {
    use hyper_lsp_core::Error;
    match error {
        Error::Stale | Error::Conflict => STALE.into(),
        Error::BudgetExceeded => "语言服务的分析空间不足，查询未完成".into(),
        Error::Cancelled => "查询已取消".into(),
        Error::Denied => "无权读取语言服务所需的文件".into(),
        Error::Missing => "语言服务所需的文件不可用".into(),
        Error::Invalid | Error::Unavailable => "语言服务未能完成查询".into(),
    }
}

fn active() -> Option<Arc<Scope>> {
    ACTIVE.lock().ok()?.clone()
}
// 仅原生编辑入口能选择独立的取消令牌。IPC 数字票据始终属于普通导航。
#[derive(Clone, Copy)]
enum QueryLane<'a> {
    Navigation(u64),
    Editor(&'a Cancellation),
}

#[derive(Clone, Copy)]
enum ReadPlan<'a> {
    Focus(&'a str),
    Document(&'a str),
    All,
    Single(Language),
    Mapper,
    MapperView(&'a str),
    Visible(Language, &'a Cancellation),
    Routes,
}
impl Scope {
    fn verify(&self) -> Result<()> {
        if lifecycle::closing()
            || self.revoked.load(Ordering::Acquire)
            || lifecycle::fenced(&self.data)
        {
            return Err(STALE.into());
        }
        lifecycle::check_project(&self.data, &self.project)?;
        if Path::new(primary_project(&self.project).as_ref())
            .canonicalize()
            .ok()
            .as_ref()
            != Some(&self.root)
        {
            return Err(STALE.into());
        }
        self.verify_links()
    }
    fn cancel(&self) -> u64 {
        if let Ok(mut inspection) = self.inspection.lock() {
            if let Some((_, cancel)) = inspection.take() {
                cancel.cancel()
            }
        }
        let seq = self.request.fetch_add(1, Ordering::AcqRel) + 1;
        self.reads.cancel_before(seq);
        if let Ok(mut t) = self.token.lock() {
            if let Some(t) = t.take() {
                t.cancel()
            }
        }
        seq
    }
    // 先使清单与在途请求失效，不能等待调用方可能仍持有的分析缓存锁。
    // 撤权时保留 domain，最后一位读取者退出后再清理其持久化授权。
    fn fence_reads(&self) -> (u64, u64) {
        self.fence(false)
    }
    fn fence(&self, draft_only: bool) -> (u64, u64) {
        // Serialize a saved-index handover against its coverage callback. Revocation
        // and filesystem changes always invalidate, even while this lock is held.
        let change = draft_only.then(|| self.indexing.draft_fence()).flatten();
        let epoch = next_view();
        let previous = self.epoch.fetch_max(epoch, Ordering::AcqRel);
        if change.is_none() || !self.indexing.advance_saved(self, previous, epoch) {
            if let Ok(mut c) = self.catalog.lock() {
                *c = std::sync::Weak::new();
            }
            self.indexing.invalidate();
        }
        drop(change);
        if let Ok(requests) = self.editor_requests.lock() {
            for cancel in requests.values() {
                cancel.cancel()
            }
            self.editor_cursors.clear();
        }
        self.cancel();
        (previous, epoch)
    }
    fn invalidate(&self) {
        self.reset_cache(false, |_, _, _| Cache::default());
    }
    fn reset_cache(&self, draft_only: bool, reset: impl FnOnce(Cache, u64, u64) -> Cache) {
        let (previous, epoch) = if draft_only { self.fence(true) } else { self.fence_reads() };
        if let Ok(mut t) = self.text.try_lock() {
            *t = None
        }
        if let Ok(mut cache) = self.cache.try_lock() {
            let old = std::mem::take(&mut *cache);
            if previous < epoch && self.epoch.load(Ordering::Acquire) == epoch {
                *cache = reset(old, previous, epoch);
            }
        }
    }
    fn index(&self) -> Arc<Search> {
        let mut cache = self.catalog.lock().unwrap();
        if let Some(search) = cache.upgrade() {
            return search;
        }
        let search = Search::start(self.root.clone());
        *cache = Arc::downgrade(&search);
        search
    }
    fn check(&self, seq: u64, epoch: u64) -> Result<()> {
        self.check_lane(QueryLane::Navigation(seq), epoch)
    }
    fn check_lane(&self, lane: QueryLane<'_>, epoch: u64) -> Result<()> {
        let cancelled = match lane {
            QueryLane::Navigation(seq) => self.request.load(Ordering::Acquire) != seq,
            QueryLane::Editor(token) => token.cancelled(),
        };
        if !active().is_some_and(|a| std::ptr::eq(a.as_ref(), self))
            || cancelled
            || self.revoked.load(Ordering::Acquire)
            || self.epoch.load(Ordering::Acquire) != epoch
            || ACTIVE_WRITERS.load(Ordering::Acquire) != 0
        {
            return Err(STALE.into());
        }
        Ok(())
    }
    fn load(
        &self,
        root: &Path,
        used: (u64, usize),
        cache: &mut Cache,
        lane: QueryLane<'_>,
        epoch: u64,
        windows: &Windows,
        plan: ReadPlan<'_>,
    ) -> Result<()> {
        let mapping = matches!(plan, ReadPlan::Mapper | ReadPlan::MapperView(_));
        if cache.prepared() {
            // The background pass cannot inspect live window overlays.
            // Refuse handoff on any unpublished text or a different generation.
            if cache.epoch != epoch || root != self.root
                || !cache.inventory.as_ref().is_some_and(|i| i.valid())
                || !self.overlays(windows, root, false)?.0.is_empty()
            {
                *cache = Cache::default();
            }
        }
        if cache.epoch != epoch {
            let opened_bundle = cache.opened_bundle.take();
            *cache = Cache { opened_bundle, ..Cache::default() };
            let index = if root == self.root {
                self.index()
            } else {
                Search::start(root.into())
            };
            let mut recheck = Instant::now();
            let mut pending = loop {
                self.check_lane(lane, epoch)?;
                if let Some(p) = index.sources_for(cache.opened_bundle.as_deref())? {
                    break p;
                }
                if recheck.elapsed() > Duration::from_secs(1) {
                    self.verify()?;
                    recheck = Instant::now();
                }
                std::thread::sleep(Duration::from_millis(6));
            };
            let deferred = root == self.root && self.indexing.omit_deferred(self, &mut pending)?;
            let (mut dirty, mut editor) = self.overlays(windows, root, false)?;
            // A text draft under an ignored directory cannot extend the model manifest.
            dirty.retain(|name, _| {
                !mapper_path(name) && (!(project_model(name) || vendor_bundle(name)) || pending.contains(name))
            });
            editor.retain(|name| dirty.contains_key(name));
            self.check_lane(lane, epoch)?;
            // These are residency thresholds only. The manifest names every
            // authorized input, including the tail, before any provider binds.
            let mut total = used.0;
            let mut largest_rust_source = 0;
            let mut streamed = pending.len() + used.1 > 4000;
            for name in &pending {
                if streamed {
                    break;
                }
                self.check_lane(lane, epoch)?;
                let path = root.join(name);
                let meta = path.symlink_metadata().map_err(|_| STALE)?;
                if !meta.is_file() {
                    return Err(STALE.into());
                }
                if name.ends_with(".rs") {
                    largest_rust_source = largest_rust_source.max(meta.len());
                }
                total = total.saturating_add(meta.len());
                streamed = total > MAX_BYTES as u64 || meta.len() > 2_000_000;
            }
            // Account for resource sizes above, but don't attach or parse XML
            // until a Java definition or a Mapper document actually needs it.
            let mut deferred_mappers = Vec::new();
            pending.retain(|name| {
                if !mapper_path(name) {
                    return true;
                }
                if root == self.root {
                    deferred_mappers.push(name.clone());
                }
                false
            });
            let inventory = if streamed {
                Some(Arc::new(
                    Inventory::capture(
                        root,
                        &pending,
                        input_language,
                        self.epoch.clone(),
                        epoch,
                        self.reads.clone(),
                        || self.check_lane(lane, epoch).is_ok(),
                    )
                    .map_err(|e| format!("无法核实工作区清单：{e:?}"))?,
                ))
            } else {
                None
            };
            self.check_lane(lane, epoch)?;
            if let Some(files) = &inventory {
                largest_rust_source = files.largest_rust_source();
            }
            for (name, text) in &dirty {
                if name.ends_with(".rs") {
                    largest_rust_source = largest_rust_source.max(text.len() as u64);
                }
            }
            *cache = Cache {
                opened_bundle: cache.opened_bundle.take(),
                deferred,
                largest_rust_source,
                inventory,
                deferred_mappers,
                epoch,
                _catalog: Some(index),
                manifest_has_java_source: streamed
                    && pending
                        .iter()
                        .any(|n| navigation_language(n) == Some(Language::Java)),
                manifest_has_web_source: streamed
                    && pending.iter().any(|n| language(n) == Some(Language::Web)),
                pending: if streamed { Vec::new() } else { pending },
                dirty,
                editor,
                ..Cache::default()
            };
        }
        if mapping && !cache.deferred_mappers.is_empty() {
            self.activate_mappers(cache, lane, epoch, windows)?;
        }
        if cache.inventory.is_some() || (matches!(plan, ReadPlan::All) && cache.partial) {
            return Ok(());
        }
        if cache.pending.is_empty() {
            return Ok(());
        }
        // Keep the shared list unchanged until the whole batch is valid. Cancellation
        // may leave a prefix already charged to disk, never an unaccounted hole.
        let mut left = Vec::new();
        let mut selected = 0;
        let mut staged = Files::new();
        let mut staged_bytes = 0;
        let publish = |files: &mut Files, disk: &mut Files, bytes: &mut u64| -> Result<()> {
            self.check_lane(lane, epoch)?;
            if let Some((domain, _)) = &cache.domain {
                if let Some(key) = files.keys().next() {
                    domain
                        .save(input_language(key).ok_or(STALE)?, files)
                        .map_err(|e| format!("{e:?}"))?;
                }
            }
            *bytes += files.values().map(|s| s.len() as u64).sum::<u64>();
            disk.extend(std::mem::take(files));
            Ok(())
        };
        let shortlist = match plan {
            ReadPlan::Focus(q) if cache.partial && root == self.root => {
                self.hints.lock().map_err(|_| STALE)?.shortlist(q)
            }
            _ => Default::default(),
        };
        for name in &cache.pending {
            self.check_lane(lane, epoch)?;
            if cache.disk.contains_key(name) {
                continue;
            }
            let include = match plan {
                ReadPlan::All => !project_model(name),
                ReadPlan::Document(path) => {
                    name == path
                        || (path.ends_with(".rs")
                            && name.rsplit('/').next() == Some("Cargo.toml")
                            && Path::new(path)
                                .ancestors()
                                .skip(1)
                                .any(|dir| dir.join("Cargo.toml") == Path::new(name)))
                }
                ReadPlan::Routes => {
                    matches!(input_language(name), Some(Language::Java | Language::Web))
                }
                ReadPlan::Visible(l, cancel) => {
                    if cancel.cancelled() {
                        return Err(STALE.into());
                    }
                    input_language(name) == Some(l)
                }
                ReadPlan::MapperView(path) => name == path || mapper_path(name),
                ReadPlan::Mapper => input_language(name) == Some(Language::Java),
                ReadPlan::Single(l) => input_language(name) == Some(l),
                ReadPlan::Focus(q) => {
                    !project_model(name)
                        && selected < 32
                        && (cache.dirty.contains_key(name)
                            || shortlist.contains(name)
                            || name
                                .rsplit('/')
                                .next()
                                .unwrap_or(name)
                                .to_lowercase()
                                .contains(q))
                }
            };
            if !include {
                left.push(name.clone());
                continue;
            }
            selected += 1;
            let path = root.join(name);
            if name.contains(['%', ':', '\\', '?', '#'])
                || path.canonicalize().ok().as_ref() != Some(&path)
            {
                if project_model(name) {
                    return Err(STALE.into());
                }
                cache.partial = true;
                continue;
            }
            if mapper_path(name) {
                let files = cache.mapper_sources.as_ref().ok_or(STALE)?;
                let size = files
                    .source_bytes(Language::Java, name)
                    .map_err(query_error)?;
                if (used.0 + cache.bytes + staged_bytes).saturating_add(size as u64)
                    > MAX_BYTES as u64
                {
                    self.invalidate();
                    return Err(STALE.into());
                }
                let text = files
                    .read_source(Language::Java, name)
                    .map_err(query_error)?;
                publish(&mut staged, &mut cache.disk, &mut cache.bytes)?;
                staged_bytes = 0;
                staged.insert(name.clone(), text);
                publish(&mut staged, &mut cache.disk, &mut cache.bytes)?;
                continue;
            }
            let Ok(file) = std::fs::File::open(&path) else {
                if project_model(name) {
                    return Err(STALE.into());
                }
                cache.partial = true;
                continue;
            };
            let len = file.metadata().map_err(|_| STALE)?.len();
            if (name.ends_with(".rs") && len > cache.largest_rust_source)
                || used.0 + cache.bytes + staged_bytes + len > MAX_BYTES as u64
            {
                // File grew since admission. A fresh snapshot must switch to a manifest.
                self.invalidate();
                return Err(STALE.into());
            }
            use std::io::Read;
            let mut text = String::with_capacity(len as usize);
            if file.take(len + 1).read_to_string(&mut text).is_err() {
                if project_model(name) {
                    return Err(STALE.into());
                }
                cache.partial = true;
                continue;
            }
            if text.len() as u64 != len {
                return Err(STALE.into());
            }
            let text: Arc<str> = text.into();
            cache.last_symbols = None;
            if staged
                .keys()
                .next()
                .is_some_and(|k| input_language(k) != input_language(name))
            {
                publish(&mut staged, &mut cache.disk, &mut cache.bytes)?;
                staged_bytes = 0;
            }
            staged_bytes += len;
            staged.insert(name.clone(), text);
            if staged.len() == 32 {
                publish(&mut staged, &mut cache.disk, &mut cache.bytes)?;
                staged_bytes = 0;
            }
        }
        publish(&mut staged, &mut cache.disk, &mut cache.bytes)?;
        self.check_lane(lane, epoch)?;
        cache.pending = left;
        Ok(())
    }
    fn rebuild_large(&self, cache: &mut Cache, seq: u64, epoch: u64) -> Result<Value> {
        let mut names = cache
            ._catalog
            .as_ref()
            .ok_or(STALE)?
            .sources()?
            .ok_or(STALE)?;
        names.retain(|n| !project_model(n));
        self.verify()?;
        self.check(seq, epoch)?;
        let cancel = Cancellation::default();
        {
            let mut slot = self.token.lock().map_err(|_| STALE)?;
            if self.request.load(Ordering::Acquire) != seq {
                return Err(STALE.into());
            }
            *slot = Some(cancel.clone());
        }
        // 设置操作持有缓存锁，重新打开当前项目之前先释放常驻分析器。
        let mut dirty = std::mem::take(&mut cache.dirty);
        dirty.retain(|n, _| !project_model(n));
        *cache = Cache::default();
        let budget = shared_budget();
        let domain = lifecycle::open_domain(self, &self.root, budget.clone())?;
        let domain_was_memory = domain.memory_only();
        let report = domain
            .rebuild_saved(&self.key, &names, &dirty, navigation_language, budget, &cancel, || {
                self.verify().is_ok() && self.check(seq, epoch).is_ok()
            })
            .map_err(|e| match e {
                hyper_lsp_core::Error::Cancelled | hyper_lsp_core::Error::Stale => STALE.to_owned(),
                _ => format!("无法完成索引重建：{e:?}"),
            })?;
        self.verify()?;
        self.check(seq, epoch)?;
        if !report.persistent && !domain_was_memory {
            return Err(lifecycle::UNAVAILABLE.into());
        }
        Ok(
            json!({"complete": report.complete(), "indexed": report.indexed,
            "analyzed": report.analyzed, "planned": report.planned,
            "limited": !report.complete(), "persistent":report.persistent}),
        )
    }
    fn with_editor<T>(&self, id: &str, run: impl FnOnce(&Cancellation) -> Result<T>) -> Result<T> {
        let token = Cancellation::default();
        {
            let mut requests = self.editor_requests.lock().map_err(|_| STALE)?;
            if requests.contains_key(id) {
                return Err(STALE.into());
            }
            requests.insert(id.to_owned(), token.clone());
        }
        let result = run(&token);
        let mut requests = self.editor_requests.lock().map_err(|_| STALE)?;
        requests.remove(id);
        if result.is_err() || token.cancelled() {
            self.editor_cursors.cancel(id);
        }
        if token.cancelled() {
            return Err(STALE.into());
        }
        result
    }
    fn cancel_editor(&self, id: &str) -> Result<()> {
        let requests = self.editor_requests.lock().map_err(|_| STALE)?;
        if let Some(token) = requests.get(id) {
            token.cancel();
        }
        self.editor_cursors.cancel(id);
        Ok(())
    }
    fn editor_query(&self, seq: u64, input: Value, windows: &Windows) -> Result<Value> {
        if input["op"] == "editorCapabilities" {
            return self.query(seq, input, windows, None);
        }
        let id = string(&input["request"], "requestId")?.to_owned();
        self.with_editor(&id, |_| self.query(seq, input, windows, None))
    }
    fn confirm(&self, seq: u64, input: &Value) -> Result<Value> {
        match input["op"].as_str() {
            Some("editorConfirm") => self.with_editor(string(input, "id")?, |token| {
                self.confirm_file(QueryLane::Editor(token), input)
            }),
            Some("confirm") => self.confirm_file(QueryLane::Navigation(seq), input),
            _ => Err(STALE.into()),
        }
    }
    fn confirm_file(&self, lane: QueryLane<'_>, input: &Value) -> Result<Value> {
        self.indexing.check_saved(self)?;
        self.verify()?;
        let epoch = input["epoch"].as_u64().ok_or(STALE)?;
        self.check_lane(lane, epoch)?;
        let mut excerpt = match input.get("preview") {
            Some(value) if matches!(lane, QueryLane::Navigation(_)) => {
                let point: Position = serde_json::from_value(value.clone()).map_err(|_| STALE)?;
                Some(candidate_excerpt::Excerpt::new(point.line as usize, point.character as usize))
            }
            Some(_) => return Err(STALE.into()),
            None => None,
        };
        let deliver = |excerpt: Option<candidate_excerpt::Excerpt>| -> Result<Value> {
            let Some(window) = excerpt else { return Ok(Value::Bool(true)); };
            let (text, first, column) = window.finish().map_err(|_| STALE)?;
            self.verify()?;
            self.check_lane(lane, epoch)?;
            Ok(json!({"text":text, "first":first, "column":column, "epoch":epoch}))
        };
        let path = Path::new(string(input, "path")?);
        let (root, name) = self.locate(path)?;
        if project_model(&name) {
            return Err(STALE.into());
        }
        if matches!(lane, QueryLane::Editor(_)) && (root != &self.root || language(&name).is_none())
        {
            return Err(STALE.into());
        }
        let guard = self.cache.lock().map_err(|_| STALE)?;
        let _reading = match lane {
            QueryLane::Navigation(seq) => self.reads.begin(seq, Cancellation::default()),
            QueryLane::Editor(token) => self.reads.begin_editor(token.clone()),
        }
        .map_err(|_| STALE)?;
        self.check_lane(lane, epoch)?;
        let cache = if root == &self.root {
            &*guard
        } else {
            guard.related.get(root).ok_or(STALE)?
        };
        let target = root.join(&name);
        if cache.epoch == epoch && cache.editor.contains(&name) && cache.dirty.contains_key(&name) {
            self.verify()?;
            self.check_lane(lane, epoch)?;
            if let Some(window) = &mut excerpt {
                window.feed(cache.dirty.get(&name).ok_or(STALE)?.as_bytes()).map_err(|_| STALE)?;
            }
            return deliver(excerpt);
        }
        // 符号搜索可以在同一代次重新采集证明，不能用它替代编辑请求读取的正文。
        let proof = match lane {
            QueryLane::Navigation(_) => cache.proofs.get(&name),
            QueryLane::Editor(_) => None,
        };
        if let Some(proof) = proof {
            use sha2::{Digest, Sha256};
            use std::io::Read;
            if cache.epoch != epoch
                || cache.dirty.contains_key(&name)
                || target.canonicalize().ok().as_ref() != Some(&target)
            {
                return Err(STALE.into());
            }
            let mut reader = std::fs::File::open(&target).map_err(|_| STALE)?;
            let mut digest = Sha256::new();
            let mut bytes = [0; 64 * 1024];
            loop {
                self.check_lane(lane, epoch)?;
                let n = reader.read(&mut bytes).map_err(|_| STALE)?;
                if n == 0 {
                    break;
                }
                digest.update(&bytes[..n]);
                if let Some(window) = &mut excerpt {
                    window.feed(&bytes[..n]).map_err(|_| STALE)?;
                }
            }
            if <[u8; 32]>::from(digest.finalize()) != *proof
                || target.canonicalize().ok().as_ref() != Some(&target)
            {
                return Err(STALE.into());
            }
            self.verify()?;
            self.check_lane(lane, epoch)?;
            return deliver(excerpt);
        }
        if cache.inventory.is_some() && cache.epoch == epoch && !cache.dirty.contains_key(&name) {
            let source = cache.read(&name)?;
            if let Some(window) = &mut excerpt {
                window.feed(source.as_bytes()).map_err(|_| STALE)?;
            }
            self.verify()?;
            self.check_lane(lane, epoch)?;
            return deliver(excerpt);
        }
        let expected = cache.disk.get(&name).ok_or(STALE)?;
        if cache.epoch != epoch
            || cache.dirty.contains_key(&name)
            || target.canonicalize().ok().as_ref() != Some(&target)
            || target.metadata().map_err(|_| STALE)?.len() != expected.len() as u64
            || std::fs::read_to_string(target).ok().as_deref() != Some(expected.as_ref())
        {
            return Err(STALE.into());
        }
        self.verify()?;
        self.check_lane(lane, epoch)?;
        if let Some(window) = &mut excerpt {
            window.feed(expected.as_bytes()).map_err(|_| STALE)?;
        }
        deliver(excerpt)
    }
    fn query(
        &self,
        seq: u64,
        input: Value,
        windows: &Windows,
        inspection: Option<(u64, Cancellation)>,
    ) -> Result<Value> {
        if !settings::running() {
            return Err(STALE.into());
        }
        let _foreground = self.indexing.foreground();
        self.indexing.check_saved(self)?;
        self.verify()?;
        let epoch = self.epoch.load(Ordering::Acquire);
        let mut cache = self.cache.lock().map_err(|_| STALE)?;
        if cache.symbols_only && !matches!(input["op"].as_str(),
            Some("symbols" | "symbolsFirst" | "symbolsPage" | "symbolsRest"))
            || cache.prepared() && !cache.inventory.as_ref().is_some_and(|i| i.valid())
        {
            *cache = Cache::default();
        }
        let opened = input["path"].as_str().filter(|p| p.ends_with(".min.js"))
            .and_then(|p| self.locate(Path::new(p)).ok())
            .filter(|(root, name)| *root == &self.root && vendor_bundle(name))
            .map(|(_, name)| name);
        if cache.opened_bundle != opened {
            *cache = Cache { opened_bundle: opened, ..Cache::default() };
        }
        let proof = cache.inventory.clone().filter(|_| cache.prepared());
        let run = || self.query_snapshot(seq, input, windows, inspection, epoch, cache);
        let Some(proof) = proof else { return run() };
        let result = proof.with_checked_root(run).map_err(|_| STALE)?;
        self.verify()?;
        result
    }

    fn query_snapshot(
        &self,
        seq: u64,
        mut input: Value,
        windows: &Windows,
        inspection: Option<(u64, Cancellation)>,
        epoch: u64,
        mut cache: std::sync::MutexGuard<'_, Cache>,
    ) -> Result<Value> {
        let mapper_hover = input["op"] == "mapperHover";
        let editing = mapper_hover || matches!(input["op"].as_str(), Some("editor" | "editorCapabilities"));
        let read_token = if mapper_hover || input["op"] == "editor" {
            let id = string(&input["request"], "requestId")?;
            self.editor_requests
                .lock()
                .map_err(|_| STALE)?
                .get(id)
                .cloned()
                .ok_or(STALE)?
        } else {
            inspection
                .as_ref()
                .map(|(_, token)| token.clone())
                .unwrap_or_default()
        };
        let (lane, _reading) = if editing {
            (
                QueryLane::Editor(&read_token),
                self.reads
                    .begin_editor(read_token.clone())
                    .map_err(|_| STALE)?,
            )
        } else {
            (
                QueryLane::Navigation(seq),
                self.reads
                    .begin(seq, read_token.clone())
                    .map_err(|_| STALE)?,
            )
        };
        self.check_lane(lane, epoch)?;
        if matches!(
            input["op"].as_str(),
            Some("routePage" | "routes" | "routeSearch")
        ) && !settings::http()
        {
            return Err("HTTP 导航已关闭".into());
        }
        let replay = route_pages::resume(self, &mut input, &cache, epoch, seq)?;
        if inspection.is_none() && !editing {
            cache.last_routes = None;
        }
        if inspection
            .as_ref()
            .is_some_and(|(_, token)| token.cancelled())
        {
            return Err(STALE.into());
        }
        let op = match input["op"].as_str() {
            Some("rebuild" | "symbols" | "symbolsFirst" | "symbolsRest" | "symbolsPage") => {
                Operation::WorkspaceSymbol
            }
            Some("definition") => Operation::Definition,
            Some("typeDefinition") => Operation::TypeDefinition,
            Some("hover" | "mapperHover") => Operation::Hover,
            Some(
                "documentSymbol" | "outline" | "relations" | "mapperOrigins" | "editor"
                | "editorCapabilities",
            ) => Operation::DocumentSymbol,
            Some("implementation") => Operation::Implementation,
            Some("references" | "routes" | "routeSearch") => Operation::References,
            _ => return Err("无效操作".into()),
        };
        let candidate = candidate_request(&input);
        let list_definitions = candidate && op == Operation::Definition;
        let mut definition_reason = None;
        let mut adjacent = None;
        let candidate_offset = if candidate && input.get("offset").is_some() {
            let prior = cache.last_candidates.as_ref().ok_or(STALE)?;
            let at = input["offset"].as_u64().ok_or(STALE)?;
            if cache.epoch != epoch
                || input["epoch"].as_u64() != Some(epoch)
                || prior["epoch"].as_u64() != Some(epoch)
                || prior["ticket"].as_u64() != Some(seq)
                || prior["op"] != input["op"]
                || prior["path"] != input["path"]
                || prior["position"] != input["position"]
                || (prior["next"].as_u64() != Some(at) && prior["previous"].as_u64() != Some(at))
            {
                return Err(STALE.into());
            }
            usize::try_from(at).map_err(|_| STALE)?
        } else {
            0
        };
        let rebuilding = input["op"] == "rebuild";
        let symbols = op == Operation::WorkspaceSymbol;
        let catalog = input["op"] == "routeSearch";
        let routes = catalog || input["op"] == "routes";
        let mut rows = vec![];
        let query = input["query"].as_str().unwrap_or("").trim();
        if !rebuilding && (symbols || catalog) && (query.is_empty() || query.len() > 512) {
            return Err("无效搜索条件".into());
        }
        if input["op"] == "symbolsRest" && input["epoch"].as_u64() != Some(epoch) {
            return Err(STALE.into());
        }
        if input["op"] == "symbolsRest"
            && !cache
                .continuation
                .as_ref()
                .is_some_and(|(ticket, original)| *ticket == seq && original == query)
        {
            return Err(STALE.into());
        }
        let paging = input["op"] == "symbolsPage";
        let offset = if paging {
            let (key, previous) = cache.last_symbols.as_ref().ok_or(STALE)?;
            if cache.epoch != epoch
                || input["epoch"].as_u64() != Some(epoch)
                || key != query
                || previous["ticket"].as_u64() != Some(seq)
            {
                return Err(STALE.into());
            }
            let at = input["offset"].as_u64().ok_or(STALE)?;
            let old = previous["offset"].as_u64().ok_or(STALE)?;
            if at.abs_diff(old) != 150 || at >= previous["total"].as_u64().ok_or(STALE)? {
                return Err(STALE.into());
            }
            at as usize
        } else {
            0
        };
        if inspection.is_none() && !editing {
            cache.continuation = None;
        }
        if !rebuilding && symbols && cache.epoch == epoch {
            if let Some((key, page)) = &cache.last_symbols {
                if !paging && key == query && page["offset"].as_u64().unwrap_or(0) == 0 {
                    let mut page = page.clone();
                    if page["total"].is_number() {
                        page["ticket"] = json!(seq);
                    }
                    self.check_lane(lane, epoch)?;
                    cache.last_symbols = Some((query.into(), page.clone()));
                    return Ok(page);
                }
            }
        }
        let needle = query.to_lowercase();
        let doc_name;
        // A gutter marker is a hint for this saved file only. Revalidate
        // across all authorized roots on activation, never on initial paint.
        let marker = if catalog && input["markerPath"].is_string() {
            let (root, relative) = self.locate(Path::new(string(&input, "markerPath")?))?;
            if root != &self.root
                || !matches!(language(&relative), Some(Language::Web | Language::Java))
            {
                return Err(STALE.into());
            }
            Some(relative)
        } else {
            None
        };
        let plan = if let Some(path) = &marker {
            ReadPlan::Document(path)
        } else if op == Operation::DocumentSymbol {
            let (root, relative) = self.locate(Path::new(string(&input, "path")?))?;
            if root != &self.root
                || navigation_language(&relative).is_none()
                || (mapper_path(&relative)
                    && input["op"] != "documentSymbol"
                    && input["op"] != "mapperOrigins")
            {
                return Err(STALE.into());
            }
            doc_name = relative;
            if input["op"] == "mapperOrigins" {
                if navigation_language(&doc_name) != Some(Language::Java) || inspection.is_none() {
                    return Err(STALE.into());
                }
                ReadPlan::MapperView(&doc_name)
            } else if mapper_path(&doc_name) {
                ReadPlan::Mapper
            } else if input["op"] == "editor" {
                ReadPlan::Single(language(&doc_name).ok_or(STALE)?)
            } else if input["op"] == "relations" {
                ReadPlan::Visible(
                    language(&doc_name).ok_or(STALE)?,
                    &inspection.as_ref().ok_or(STALE)?.1,
                )
            } else if cache
                .saved_rust
                .as_ref()
                .is_some_and(|saved| saved.needs_siblings(epoch, &doc_name))
            {
                // The first outline would otherwise consume the one-use handoff
                // after checking only this document and its Cargo manifests.
                ReadPlan::Visible(Language::Rust, &read_token)
            } else {
                ReadPlan::Document(&doc_name)
            }
        } else if input["op"] == "symbolsFirst" {
            ReadPlan::Focus(&needle)
        } else if symbols {
            ReadPlan::All
        } else if routes {
            ReadPlan::Routes
        } else {
            let (_, relative) = self.locate(Path::new(string(&input, "path")?))?;
            if mapper_hover && (!mapper_path(&relative) || input["epoch"].as_u64() != Some(epoch)) {
                return Err(STALE.into());
            }
            if mapper_path(&relative) && !mapper_hover && op != Operation::Definition {
                return Err(STALE.into());
            }
            match navigation_language(&relative).ok_or(STALE)? {
                Language::Java if mapper_hover || op == Operation::Definition => ReadPlan::Mapper,
                lang => ReadPlan::Single(lang),
            }
        };
        let used = cache.related.values().fold((0, 0), |(bytes, count), sub| {
            (bytes + sub.bytes, count + sub.disk.len())
        });
        // Always enumerate and verify the current disk inputs before reattaching Core.
        let saved = cache.saved_rust.take();
        self.load(&self.root, used, &mut cache, lane, epoch, windows, plan)?;
        if let Some(saved) = saved {
            self.check_lane(lane, epoch)?;
            saved.restore(self, &mut cache, epoch);
        }
        if rebuilding && (cache.partial || cache.inventory.is_some()
            || !cache.deferred_mappers.is_empty() || cache.mapper_sources.is_some()
            || cache.mapper_incomplete) {
            return self.rebuild_large(&mut cache, seq, epoch);
        }
        let mut indexed = 0usize;
        let pending_sources = symbols && cache.pending.iter().any(|n| !project_model(n));
        if !rebuilding
            && symbols
            && (cache.inventory.is_some() || matches!(plan, ReadPlan::All) || !pending_sources)
        {
            use sha2::{Digest, Sha256};
            #[cfg(windows)]
            if cache.prepared() && cache.dirty.is_empty() && cache.editor.is_empty()
                && cache.mapper_sources.is_none() && !cache.partial && !cache.workers.is_empty()
                && !cache.mapper_incomplete
                && [Language::Java, Language::Web, Language::Rust].into_iter().all(|lang| {
                    cache.has_language(lang) == cache.workers.iter().any(|(l, _)| *l == lang)
                })
                && self.indexing.ready(epoch)
            {
                let inventory = cache.inventory.as_ref().ok_or(STALE)?;
                let cancel = read_token.clone();
                *self.token.lock().map_err(|_| STALE)? = Some(cancel.clone());
                self.check_lane(lane, epoch)?;
                let mut proofs = std::collections::BTreeMap::new();
                let mut total = 0usize;
                let mut complete = true;
                let mut fallback = false;
                for (lang, worker) in &cache.workers {
                    let result = worker.saved_symbols(query, &cancel, |item| {
                        if cancel.cancelled() { return Err(hyper_lsp_core::Error::Cancelled); }
                        let (name, digest) = inventory.symbol_target(*lang, &item.uri)?;
                        total += 1;
                        if total > offset && rows.len() < 150 {
                            proofs.insert(name.to_owned(), digest);
                            rows.push(json!({"epoch":epoch,"path":display_path(&self.root.join(name)),
                                "name":item.name,"kind":item.kind,"line":item.range.start.line+1,
                                "range":item.range,"dirty":false,"draft":false}));
                        }
                        Ok(())
                    });
                    match result {
                        Ok(full) => complete &= full,
                        Err(hyper_lsp_core::Error::Unavailable | hyper_lsp_core::Error::BudgetExceeded) => {
                            fallback = true;
                            break;
                        }
                        Err(e) => return Err(query_error(e)),
                    }
                }
                self.verify()?;
                self.check_lane(lane, epoch)?;
                if cancel.cancelled() || !inventory.valid() || !self.indexing.ready(epoch) {
                    return Err(STALE.into());
                }
                if !fallback {
                    let page = json!({"items":rows,"complete":complete,"epoch":epoch,"ticket":seq,
                        "offset":offset,"total":total,"coverage":{"shared":true}});
                    cache.proofs = proofs;
                    cache.last_symbols = Some((query.into(), page.clone()));
                    return Ok(page);
                }
                rows.clear();
            }
            let mut names = cache
                ._catalog
                .as_ref()
                .ok_or(STALE)?
                .sources()?
                .ok_or(STALE)?;
            for path in cache.dirty.keys() {
                if !names.contains(path) {
                    names.push(path.clone());
                }
            }
            // A small project may still have thousands of matching symbols.
            // Paging is independent of the residency decision. Keep the editor
            // binding intact so search cannot invalidate an open completion.
            cache.last_symbols = None;
            cache.proofs.clear();
            let mut proofs = std::collections::BTreeMap::new();
            let scan = crate::language_services::bounded::Scan {
                root: &self.root,
                session: &self.key,
                budget: shared_budget(),
                dirty: &cache.dirty,
                query,
            };
            let mut total = 0usize;
            let report=scan.visit_indexed(&names,language,|cancel|{
                if let Some(c)=cancel{*self.token.lock().map_err(|_|STALE)?=Some(c);}
                self.check_lane(lane,epoch)
            },|path,item,text|{
                total+=1;
                if total<=offset || rows.len()>=150{return}
                let draft=cache.editor.contains(&path);
                let dirty=cache.dirty.contains_key(&path) && !draft;
                if !dirty && !draft {proofs.entry(path.clone()).or_insert_with(||<[u8;32]>::from(Sha256::digest(text.as_bytes())));}
                rows.push(json!({"epoch":epoch,"path":display_path(&self.root.join(&path)),"name":item.name,"kind":item.kind,"line":item.range.start.line+1,"range":item.range,"dirty":dirty,"draft":draft}));
            },Some(&self.hints))?;
            self.verify()?;
            self.check_lane(lane, epoch)?;
            cache.proofs = proofs;
            let complete = !cache.partial && !cache.deferred
                && report.skipped_files == 0
                && report.skipped_crates == 0
                && report.partial_batches == 0
                && report.budget_failures == 0;
            let page = json!({"items":rows,"complete":complete,"epoch":epoch,"ticket":seq,"offset":offset,"total":total,
                "coverage":{"batches":report.batches,"skippedFiles":report.skipped_files,"skippedCrates":report.skipped_crates,
                    "partialBatches":report.partial_batches,"budgetFailures":report.budget_failures,
                    "peakEstimateBytes":report.peak_estimate,"overTargetBatches":report.over_target_batches}});
            cache.last_symbols = Some((query.into(), page.clone()));
            return Ok(page);
        }
        if op == Operation::Definition && !list_definitions && cache.partial {
            return Err("覆盖不完整，无法确认唯一目标".into());
        }
        let more = pending_sources && cache.inventory.is_none();
        let mut complete = marker.is_none() && !cache.partial && !more
            && (!cache.deferred || matches!(op, Operation::DocumentSymbol | Operation::Definition));
        let source = if symbols || catalog {
            None
        } else {
            Some(Path::new(string(&input, "path")?))
        };
        let mut source_name = String::new();
        if routes && !catalog {
            let mut used = (
                cache.disk.values().map(|v| v.len() as u64).sum::<u64>(),
                cache.disk.len(),
            );
            for root in &self.links {
                let sub = cache.related.entry(root.clone()).or_default();
                self.load(root, used, sub, lane, epoch, windows, ReadPlan::Routes)?;
                used.0 += sub.disk.values().map(|v| v.len() as u64).sum::<u64>();
                used.1 += sub.disk.len();
            }
        }
        if let Some(path) = source {
            let (r, n) = self.locate(path)?;
            let c = if r == &self.root {
                &*cache
            } else if routes {
                cache.related.get(r).ok_or(STALE)?
            } else {
                return Err(STALE.into());
            };
            if project_model(&n) || (!c.saved(&n) && !c.dirty.contains_key(&n)) {
                return Err(STALE.into());
            }
            if routes && Some(c.read(&n)?.as_ref()) != input["source"].as_str() {
                return Err(STALE.into());
            }
            if op == Operation::DocumentSymbol && c.dirty.contains_key(&n) && !c.editor.contains(&n)
            {
                return Err(STALE.into());
            }
            source_name = n;
        }
        let name = source_name;
        for root in self
            .roots()
            .take(if routes && !catalog { usize::MAX } else { 1 })
        {
            let cache = if root == &self.root {
                &mut *cache
            } else {
                cache.related.get_mut(root).ok_or(STALE)?
            };
            let mut requested = Vec::new();
            for lang in [Language::Java, Language::Web, Language::Rust] {
                if !settings::enabled(lang)
                    || marker.as_ref().is_some_and(|p| language(p) != Some(lang))
                    || (routes && lang == Language::Rust)
                    || (!routes && !symbols && navigation_language(&name) != Some(lang))
                {
                    continue;
                }
                self.check_lane(lane, epoch)?;
                if !cache.workers.iter().any(|(l, _)| *l == lang) {
                    if !cache.has_language(lang) {
                        continue;
                    }
                    if cache.domain.is_none() {
                        // ticket is per binding, never a durable grant. Only opt into
                        // disk when the host supplies a durable grant generation.
                        self.verify()?;
                        cache.indexer.take();
                        let mut d = lifecycle::open_domain(
                            self,
                            root,
                            shared_budget().clone(),
                        )?;
                        self.check_lane(lane, epoch)?;
                        let session = d.session(&self.key).map_err(|e| format!("{e:?}"))?;
                        // A resident read plan loads only the requested language.
                        // Register other pending analyzers before any worker binds.
                        // The background pass cannot install one into a live session.
                        if root == &self.root && cache.inventory.is_none() && self.indexing.collecting() {
                            for kind in [Language::Java, Language::Web] {
                                if settings::enabled(kind)
                                    && cache.pending.iter().any(|n| navigation_language(n) == Some(kind))
                                {
                                    // An optional analyzer failure leaves that batch Partial.
                                    let _ = d.install(kind, None);
                                }
                            }
                        }
                        for kind in [Language::Java, Language::Web, Language::Rust] {
                            if !settings::enabled(kind) || !cache.has_language(kind) {
                                continue;
                            }
                            if cache.inventory.is_some() {
                                let manifest =
                                    if kind == Language::Rust && cache.saved("Cargo.toml") {
                                        Some(cache.read("Cargo.toml")?)
                                    } else {
                                        None
                                    };
                                d.install(kind, manifest.as_deref())
                                    .map_err(|e| format!("{e:?}"))?;
                            }
                            let files = cache
                                .disk
                                .iter()
                                .filter(|(k, _)| input_language(k) == Some(kind))
                                .map(|(k, t)| (k.clone(), t.clone()))
                                .collect();
                            d.save(kind, &files).map_err(|e| format!("{e:?}"))?;
                        }

                        for (file, text) in &cache.dirty {
                            if let Some(kind) =
                                input_language(file).filter(|k| settings::enabled(*k))
                            {
                                d.edit(kind, &self.key, file, 2, text.clone())
                                    .map_err(|e| format!("{e:?}"))?;
                            }
                        }
                        self.check_lane(lane, epoch)?;
                        cache.domain = Some((d, session));
                    }
                    let (domain, session) = cache.domain.as_mut().ok_or(STALE)?;
                    let mut w = domain
                        .bind_snapshot(
                            lang,
                            &self.key,
                            session.clone(),
                            cache.disk.get("Cargo.toml").map(AsRef::as_ref),
                            mapper::manifest(lang, &cache.inventory, &cache.mapper_sources),
                        )
                        .map_err(|e| format!("{e:?}"))?;
                    #[cfg(windows)]
                    if lang == Language::Java && cache.inventory.is_none()
                        && cache.dirty.is_empty() && !cache.partial && !cache.deferred
                        && let ReadPlan::Visible(Language::Java, cancel) = plan
                        && domain.storage_ready()
                    {
                        domain.prepare_java_relations(session, &cache.disk, cancel).map_err(query_error)?;
                    }
                    w.continuations = self.editor_cursors.clone();
                    cache.workers.push((lang, w));
                }
                requested.push(lang);
            }
            // Installing another analyzer advances the shared session revision.
            // Finish installation before issuing any request in this batch.
            for lang in requested {
                self.check_lane(lane, epoch)?;
                if op == Operation::Definition {
                    if lang == Language::Java
                        && (cache.mapper_incomplete || !cache.deferred_mappers.is_empty())
                    {
                        if !list_definitions {
                            return Err("Mapper 符号查询不完整".into());
                        }
                        complete = false;
                        definition_reason = Some("Mapper 符号查询不完整".to_owned());
                    }
                    if cache.partial {
                        definition_reason = Some("工作区文件未能全部读取".to_owned());
                    }
                    if cache
                        .dirty
                        .keys()
                        .any(|p| input_language(p) == Some(lang) && !cache.editor.contains(p))
                    {
                        if !list_definitions {
                            return Err("未保存覆盖尚不完整".into());
                        }
                        complete = false;
                        definition_reason = Some("未保存覆盖尚不完整".to_owned());
                    }
                }
                let w = &cache.workers.iter().find(|(l, _)| *l == lang).unwrap().1;
                if rebuilding {
                    let cancel = Cancellation::default();
                    *self.token.lock().map_err(|_| STALE)? = Some(cancel.clone());
                    for (path, text) in &cache.disk {
                        if language(path) != Some(lang) || path.ends_with("Cargo.toml") {
                            continue;
                        }
                        self.check_lane(lane, epoch)?;
                        if cache.dirty.contains_key(path) {
                            complete = false;
                            continue;
                        }
                        match w.outline(
                            path,
                            text,
                            None,
                            &|| self.epoch.load(Ordering::Acquire),
                            &cancel,
                        ) {
                            Ok(Some(_)) => indexed += 1,
                            _ => complete = false,
                        }
                    }
                    continue;
                }
                if routes {
                    continue;
                }
                if mapper_hover {
                    let page = mapper::hover(cache, w, &name, &input, &read_token, epoch, root)?;
                    self.verify()?;
                    self.check_lane(lane, epoch)?;
                    return Ok(page);
                }
                if editing {
                    let mut result = if input["op"] == "editorCapabilities" {
                        w.capabilities()
                    } else {
                        let req = &input["request"];
                        if req["path"] != input["path"]
                            || (cache.editor.contains(&name)
                                && !self.draft_matches(root, &name, req)?)
                        {
                            return Err(STALE.into());
                        }
                        let current = || {
                            if self.check_lane(lane, epoch).is_ok() {
                                epoch
                            } else {
                                0
                            }
                        };
                        let worker = &mut cache
                            .workers
                            .iter_mut()
                            .find(|(l, _)| *l == lang)
                            .ok_or(STALE)?
                            .1;
                        worker.assist(&name, req, &current, &read_token, display_path)
                    }
                    .map_err(|e| format!("编辑请求未完成：{e:?}"))?;
                    self.verify()?;
                    self.check_lane(lane, epoch)?;
                    // The provider only sees successfully admitted inputs. Its coverage
                    // does not certify files omitted by the host or missing overlays.
                    if input["op"] == "editor" && input["request"]["action"]["op"] != "format" {
                        let missing_draft = cache
                            .dirty
                            .keys()
                            .any(|p| input_language(p) == Some(lang) && !cache.editor.contains(p));
                        if cache.partial || cache.deferred || missing_draft {
                            let mut reasons = Vec::new();
                            if cache.partial {
                                reasons.push("工作区文件未能全部读取");
                            }
                            if cache.deferred {
                                reasons.push("部分文件暂时超出分析内存预算");
                            }
                            if missing_draft {
                                reasons.push("未保存覆盖尚不完整");
                            }
                            if let Some(reason) = result["reason"].as_str() {
                                reasons.push(reason);
                            }
                            let reason = reasons.join("。");
                            result["reason"] = json!(reason);
                            result["complete"] = json!(false);
                        }
                    }
                    result["epoch"] = json!(epoch);
                    return Ok(result);
                }

                if let Some((generation, cancel)) = &inspection {
                    if input["op"] == "mapperOrigins" {
                        let page = mapper::origins(cache, w, &name, &input, cancel, epoch, root)?;
                        self.verify()?;
                        self.check_lane(lane, epoch)?;
                        if cancel.cancelled() {
                            return Err(STALE.into());
                        }
                        return Ok(page);
                    }
                    let visible = if input["op"] == "relations" {
                        Some(serde_json::from_value(input["visible"].clone()).map_err(|_| STALE)?)
                    } else {
                        None
                    };
                    let current = || {
                        if self.epoch.load(Ordering::Acquire) == epoch && !cancel.cancelled() {
                            *generation
                        } else {
                            0
                        }
                    };
                    if current() == 0 {
                        return Err(STALE.into());
                    }
                    let window = if input.get("offset").is_some() {
                        if input["epoch"].as_u64() != Some(epoch) {
                            return Err(STALE.into());
                        }
                        crate::language_services::outline::OutlineWindow {
                            offset: usize::try_from(input["offset"].as_u64().ok_or(STALE)?)
                                .map_err(|_| STALE)?,
                            down: if visible.is_some() {
                                Some(input["down"].as_bool().ok_or(STALE)?)
                            } else {
                                None
                            },
                        }
                    } else {
                        Default::default()
                    };
                    let offset = window.offset;
                    let result = w
                        .outline_window(
                            &name,
                            input["source"].as_str().ok_or(STALE)?,
                            visible,
                            &current,
                            cancel,
                            window,
                            |p| {
                                cache.editor.contains(p)
                                    || (!cache.dirty.contains_key(p) && cache.saved(p))
                            },
                        )
                        .map_err(query_error)?;
                    self.verify()?;
                    self.check_lane(lane, epoch)?;
                    if current() == 0 {
                        return Err(STALE.into());
                    }
                    let Some(mut result) = result else {
                        return Ok(
                            json!({"unsupported":true,"items":[],"complete":false,"epoch":epoch,"view":input["view"]}),
                        );
                    };
                    let mut output = vec![];
                    for mut row in result.items {
                        let target = if visible.is_some() {
                            string(&row, "relative")?.to_string()
                        } else {
                            name.clone()
                        };
                        if !cache.editor.contains(&target)
                            && (cache.dirty.contains_key(&target) || !cache.saved(&target))
                        {
                            result.reason = Some("dirty".into());
                            continue;
                        }
                        row["draft"] = json!(cache.editor.contains(&target));
                        row["path"] = json!(display_path(&root.join(target)));
                        row["epoch"] = json!(epoch);
                        output.push(row);
                    }
                    if visible.is_some()
                        && (cache.partial || cache.deferred || cache.dirty.len() != cache.editor.len())
                    {
                        result.reason.get_or_insert_with(|| "partial".into());
                    }
                    self.check_lane(lane, epoch)?;
                    if current() == 0 {
                        return Err(STALE.into());
                    }
                    let mut page = json!({
                        "items":output, "epoch":epoch, "view":input["view"], "generation":generation,
                        "complete":result.reason.is_none(), "reason":result.reason, "offset":offset
                    });
                    if let Some(at) = result.previous {
                        page["previousOffset"] = json!(at);
                    }
                    if let Some(at) = result.next {
                        page["nextOffset"] = json!(at);
                    }
                    return Ok(page);
                }
                let w = &mut cache
                    .workers
                    .iter_mut()
                    .find(|(l, _)| *l == lang)
                    .ok_or(STALE)?
                    .1;
                let pending = if symbols {
                    w.symbols(query)
                } else {
                    let pos: Position =
                        serde_json::from_value(input["position"].clone()).map_err(|_| STALE)?;
                    w.navigate(&name, pos, input["source"].as_str().ok_or(STALE)?, op)
                }
                .map_err(|e| format!("{e:?}"))?;
                *self.token.lock().map_err(|_| STALE)? = Some(pending.cancellation());
                self.check_lane(lane, epoch)?;
                let answer = if candidate {
                    let (answer, previous, next) = pending
                        .resolve_page(candidate_offset)
                        .map_err(query_error)?;
                    adjacent = Some((previous, next));
                    answer
                } else {
                    pending.resolve()
                };
                self.check_lane(lane, epoch)?;
                // The legacy API still returns a single destination or null. New
                // callers may inspect the same checked page when direct() refuses.
                if op == Operation::Definition
                    && (!list_definitions
                        || (complete && input.get("offset").is_none() && answer.allows_direct()))
                {
                    let Some(dest) = w.commit(answer).map_err(query_error)? else {
                        return Ok(Value::Null);
                    };
                    for p in [&name, &dest.path] {
                        if cache.editor.contains(p) {
                            continue;
                        }
                        if cache.dirty.contains_key(p) {
                            return Err("目标含未保存编辑，请使用候选列表".into());
                        }
                        if cache.inventory.is_some() {
                            cache.read(p)?;
                            continue;
                        }
                        let file = self.root.join(p);
                        if file.canonicalize().ok().as_ref() != Some(&file)
                            || std::fs::read_to_string(file).ok().as_deref()
                                != cache.disk.get(p).map(AsRef::as_ref)
                        {
                            return Err(STALE.into());
                        }
                    }
                    self.verify()?;
                    self.check_lane(lane, epoch)?;
                    return Ok(
                        json!({"path":display_path(&self.root.join(dest.path)),"range":dest.range,"text":dest.text.as_ref()}),
                    );
                }
                if op == Operation::DocumentSymbol
                    && !matches!(
                        answer.status(),
                        hyper_lsp_core::Status::Ok | hyper_lsp_core::Status::Partial
                    )
                {
                    return Err(STALE.into());
                }
                if matches!(op, Operation::TypeDefinition | Operation::Definition) {
                    if let Some(reason) = answer.reason() {
                        definition_reason = Some(match definition_reason.take() {
                            Some(scope) => format!("{scope}。{reason}"),
                            None => reason.to_owned(),
                        });
                    }
                }
                let (items, full) = w.candidates(answer).map_err(|e| format!("{e:?}"))?;
                complete &= full
                    && !cache
                        .dirty
                        .keys()
                        .any(|p| input_language(p) == Some(lang) && !cache.editor.contains(p));
                for (path, item) in items {
                    if matches!(op, Operation::DocumentSymbol | Operation::Hover) && path != name {
                        return Err(STALE.into());
                    }
                    if cache.dirty.contains_key(&path) && !cache.editor.contains(&path) {
                        complete = false
                    }
                    let draft = cache.editor.contains(&path);
                    let mut row = json!({"epoch":epoch,"path":display_path(&self.root.join(&path)),"name":item.name,"kind":item.kind,"line":item.range.start.line+1,"range":item.range,"dirty":cache.dirty.contains_key(&path) && !draft,"draft":draft});
                    if matches!(
                        op,
                        Operation::Implementation
                            | Operation::TypeDefinition
                            | Operation::Definition
                    ) {
                        row["exact"] = json!(item.confidence == hyper_lsp_core::Confidence::Exact);
                    }
                    if op == Operation::Hover {
                        row["summary"] = json!(item.detail);
                        row["exact"] = json!(item.confidence == hyper_lsp_core::Confidence::Exact);
                    } else if op == Operation::DocumentSymbol && lang == Language::Java {
                        row["owner"] = json!(item.detail)
                    }
                    rows.push(row)
                }
            }
        }
        if rebuilding {
            self.verify()?;
            self.check_lane(lane, epoch)?;
            if cache.domain.as_ref().is_some_and(|(d, _)| !d.memory_only() && !d.storage_ready()) {
                return Err(lifecycle::UNAVAILABLE.into());
            }
            return Ok(
                json!({"complete":complete && indexed>0 && cache.dirty.is_empty(),"indexed":indexed,
                    "persistent":cache.domain.as_ref().is_some_and(|(d, _)| d.storage_ready())}),
            );
        }
        if routes {
            return route_pages::scan(
                self,
                &mut cache,
                &input,
                marker.as_deref(),
                replay,
                epoch,
                seq,
                complete,
            );
        }
        self.verify()?;
        self.check_lane(lane, epoch)?;
        let mut page = json!({"items":rows,"complete":complete,"epoch":epoch});
        if op == Operation::TypeDefinition || list_definitions {
            if adjacent.is_none() {
                return Err(STALE.into());
            }
            page["status"] = json!(if complete { "ok" } else { "partial" });
            if !complete && definition_reason.is_none() {
                definition_reason = Some("定义的工作区覆盖不完整".into());
            }
            page["reason"] = json!(definition_reason);
        }
        if let Some((previous, next)) = adjacent {
            page["ticket"] = json!(seq);
            page["offset"] = json!(candidate_offset);
            if let Some(at) = previous {
                page["previousOffset"] = json!(at);
            }
            if let Some(at) = next {
                page["nextOffset"] = json!(at);
            }
            // 跨页只保留原查询身份与相邻页位置，源码和候选仍需按当前快照重新复核。
            cache.last_candidates = Some(json!({
                "op": input["op"], "path": input["path"], "position": input["position"],
                "epoch": epoch, "ticket": seq, "previous": previous, "next": next
            }));
        }
        if more {
            cache.continuation = Some((seq, query.into()));
            page["continuation"] = json!(seq)
        } else if symbols {
            cache.last_symbols = Some((query.into(), page.clone()))
        }
        Ok(page)
    }
}
pub fn catalog(label: &str, path: &Path) -> Option<Arc<Search>> {
    let s = active()?;
    if label != "main" || path != Path::new(&display_path(&s.root)) { return None; }
    s.indexing.check_saved(&s).ok()?;
    Some(s.index())
}
// Cache only exclusion hints while the existing recursive root watcher owns the lease.
pub fn watch_start(path: &Path, id: u64) {
    if let Some(s) = active() {
        if path == s.root || path == Path::new(&display_path(&s.root)) {
            if let Ok(mut h) = s.hints.lock() {
                h.clear();
                h.watcher = Some(id);
            }
        }
    }
}
pub fn watch_end(id: Option<u64>) {
    if let Some(s) = active() {
        if let Ok(mut h) = s.hints.lock() {
            if h.watcher.is_some() && (id.is_none() || h.watcher == id) {
                // Reverse the ready lease before releasing exclusion hints. An
                // unrelated view's unwatch must not cancel the current scope.
                s.invalidate();
                h.clear();
                h.watcher = None;
            } else if id.is_none() {
                h.clear();
            }
        }
    }
}
impl Scope {
    fn forget(&self, paths: &[PathBuf]) {
        if let Ok(mut h) = self.hints.lock() {
            // Bump the revision under the same lock used to publish a file mark.
            self.invalidate();
            if paths.is_empty() {
                h.clear();
                return;
            }
            for p in paths {
                let Ok(rel) = p
                    .strip_prefix(&self.root)
                    .or_else(|_| p.strip_prefix(display_path(&self.root)))
                else {
                    h.clear();
                    return;
                };
                let Some(rel) = rel.to_str() else {
                    h.clear();
                    return;
                };
                let name = rel.replace('\\', "/");
                if name.is_empty() {
                    h.clear();
                    return;
                }
                h.remove(&name);
            }
        } else {
            self.invalidate()
        }
    }
}
pub fn changed(paths: &[PathBuf]) {
    if let Some(s) = active() {
        if paths.is_empty()
            || paths.iter().any(|p| {
                s.roots()
                    .any(|r| p.starts_with(r) || p.starts_with(display_path(r)))
            })
        {
            s.forget(paths)
        }
    }
}
pub struct Editing {
    pub owner: Option<String>,
    mutating: bool,
}
pub fn editing(path: &str, mutating: bool) -> Editing {
    let s = active().filter(|s| {
        s.roots()
            .any(|r| Path::new(path).starts_with(display_path(r)))
    });
    if mutating {
        ACTIVE_WRITERS.fetch_add(1, Ordering::AcqRel);
        if let Some(s) = &s {
            s.forget(&[PathBuf::from(path)])
        }
    }
    Editing {
        owner: s.map(|s| s.key.clone()),
        mutating,
    }
}
impl Drop for Editing {
    fn drop(&mut self) {
        if self.mutating {
            ACTIVE_WRITERS.fetch_sub(1, Ordering::AcqRel);
        }
    }
}
fn string<'a>(input: &'a Value, key: &str) -> Result<&'a str> {
    input[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少身份".into())
}
pub async fn dispatch(view: tauri::Webview, input: Value) -> Result<Value> {
    if view.label() != "main" {
        return Err("仅主窗口可用".into());
    }
    if input["op"] == "settings" {
        return settings::dispatch(view, input).await;
    }
    if input["op"] == "bind" {
        let data = match view.try_state::<IsolatedData>() {
            Some(dir) => dir.0.clone(),
            None => crate::storage_location::data_dir(view.app_handle())?,
        };
        return tauri::async_runtime::spawn_blocking(move || bind(data, input))
            .await
            .map_err(|e| e.to_string())?;
    }
    let s = active().ok_or(STALE)?;
    if input["session"] != s.ticket || input["root"] != display_path(&s.root) {
        return Err(STALE.into());
    }
    match input["op"].as_str() {
        Some(op @ ("indexStart" | "indexStatus" | "indexCancel")) => {
            let notify = input["subscription"]
                .as_str()
                .and_then(|id| uuid::Uuid::parse_str(id).ok())
                .map(|id| (view.app_handle().clone(), id.to_string()));
            return indexing::dispatch(&s, op, notify);
        }
        Some("drafts") => {
            return tauri::async_runtime::spawn_blocking(move || s.synchronize(input))
                .await
                .map_err(|e| e.to_string())?;
        }
        Some("environment") => {
            let app = view.app_handle().clone();
            return tauri::async_runtime::spawn_blocking(move || {
                environment::inspect(app, s, input)
            })
            .await
            .map_err(|_| STALE.to_owned())?;
        }
        Some("release") => {
            let mut slot = ACTIVE.lock().map_err(|_| STALE)?;
            if slot.as_ref().is_some_and(|a| Arc::ptr_eq(a, &s)) {
                slot.take();
                s.invalidate()
            }
            return Ok(Value::Null);
        }
        Some("cancel") => {
            s.cancel();
            return Ok(Value::Null);
        }
        Some("invalidate") => {
            s.invalidate();
            return Ok(Value::Null);
        }
        _ => {}
    }
    if matches!(
        input["op"].as_str(),
        Some("text" | "textPage" | "textConfirm" | "textClose")
    ) {
        let seq = if input["op"] == "text" {
            s.cancel()
        } else {
            s.request.load(Ordering::Acquire)
        };
        return tauri::async_runtime::spawn_blocking(move || {
            s.text_query(seq, input, &view.state::<Windows>())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    if input["op"] == "location" {
        return tauri::async_runtime::spawn_blocking(move || {
            let epoch = s.epoch.load(Ordering::Acquire);
            let seq = s.request.load(Ordering::Acquire);
            s.verify()?;
            let (root, name) = s.locate(Path::new(string(&input, "path")?))?;
            if name.contains([':', '%', '?', '#'])
                || name
                    .split('/')
                    .any(|v| v.eq_ignore_ascii_case(".git") || v.ends_with([' ', '.']))
            {
                return Err(STALE.into());
            }
            let file = root.join(&name);
            if !file.is_file() {
                return Err(STALE.into());
            }
            s.verify()?;
            s.check(seq, epoch)?;
            Ok(json!(display_path(&file)))
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    if matches!(input["op"].as_str(), Some("confirm" | "editorConfirm")) {
        let seq = s.request.load(Ordering::Acquire);
        return tauri::async_runtime::spawn_blocking(move || s.confirm(seq, &input))
            .await
            .map_err(|e| e.to_string())?;
    }
    if input["op"] == "editorCancel" {
        let id = string(&input, "id")?;
        s.cancel_editor(id)?;
        return Ok(Value::Null);
    }
    if matches!(input["op"].as_str(), Some("editor" | "editorCapabilities" | "mapperHover")) {
        let seq = s.request.load(Ordering::Acquire);
        return tauri::async_runtime::spawn_blocking(move || {
            s.editor_query(seq, input, &view.state::<Windows>())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    if input["op"] == "cancelView" {
        let mut active = s.inspection.lock().map_err(|_| STALE)?;
        if active.as_ref().is_some_and(|(id, _)| input["view"] == *id) {
            if let Some((_, cancel)) = active.take() {
                cancel.cancel()
            }
        }
        return Ok(Value::Null);
    }
    let inspection = if matches!(
        input["op"].as_str(),
        Some("outline" | "relations" | "mapperOrigins")
    ) {
        let id = string(&input, "view")?.to_string();
        let token = Cancellation::default();
        let mut active = s.inspection.lock().map_err(|_| STALE)?;
        if let Some((_, old)) = active.replace((id, token.clone())) {
            old.cancel()
        }
        Some((next_view(), token))
    } else {
        None
    };
    let seq = if inspection.is_some() {
        s.request.load(Ordering::Acquire)
    } else if input["op"] == "symbolsPage"
        || input["op"] == "routePage"
        || (candidate_request(&input) && input.get("offset").is_some())
    {
        input["ticket"].as_u64().ok_or(STALE)?
    } else if input["op"] == "symbolsRest" {
        input["continuation"].as_u64().ok_or(STALE)?
    } else {
        s.cancel()
    };
    tauri::async_runtime::spawn_blocking(move || {
        s.query(seq, input, &view.state::<Windows>(), inspection)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn bind(data: PathBuf, input: Value) -> Result<Value> {
    let project = project_key(string(&input, "project")?);
    lifecycle::check_project(&data, &project)?;
    let raw = string(&input, "root")?;
    let path = Path::new(raw);
    if !path.is_absolute() || raw.starts_with("//") || raw.starts_with(r"\\") || !path.is_dir() {
        return Err(STALE.into());
    }
    let root = path.canonicalize().map_err(|_| STALE)?;
    let key = serde_json::to_string(&("project-v1", &project)).map_err(|_| STALE)?;
    let ticket = uuid::Uuid::new_v4().to_string();
    let scope = Scope {
        indexing: Default::default(),
        revoked: Default::default(),
        links: linked::requested(&input, &data, &project)?,
        root,
        data,
        project,
        key,
        ticket: ticket.clone(),
        epoch: Arc::new(AtomicU64::new(next_view())),
        inspection: Mutex::default(),
        editor_requests: Mutex::default(),
        editor_cursors: Default::default(),
        request: AtomicU64::new(0),
        reads: Arc::default(),
        token: Mutex::new(None),
        catalog: Mutex::default(),
        text: Mutex::default(),
        drafts: Mutex::default(),
        hints: Mutex::default(),
        cache: Mutex::new(Cache::default()),
    };
    LIVE.fetch_add(1, Ordering::AcqRel);
    // 项目校验、切换授权和写入工作区共用写锁。持锁期间不运行语言分析。
    let _writer = crate::storage_preferences::WRITER
        .lock()
        .map_err(|_| STALE)?;
    scope.verify()?;
    let related: Vec<_> = scope.links.iter().map(|r| display_path(r)).collect();
    let root = display_path(&scope.root);
    let mut slot = ACTIVE.lock().map_err(|_| STALE)?;
    if lifecycle::closing() {
        return Err(STALE.into());
    }
    let old = slot.replace(Arc::new(scope));
    drop(slot);
    if let Some(old) = old {
        old.invalidate()
    }
    Ok(json!({"root":root,"session":ticket,"related":related}))
}

#[cfg(all(test, windows))]
mod definition_test;
#[cfg(all(test, windows))]
mod maven_test;
#[cfg(all(test, windows))]
mod persistence_test;
#[cfg(all(test, windows))]
mod ruoyi_test;
#[cfg(all(test, windows))]
mod web_model_test;
