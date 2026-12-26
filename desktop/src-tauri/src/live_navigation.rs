mod lifecycle;
mod linked;
mod memory;
mod private;
mod settings;
pub(crate) use lifecycle::{composition_will_change, set_local, shutdown, workspace_will_change};
mod text;
// Main-window session binding. Never turn an arbitrary renderer path into a grant.
use crate::{
    language_services::{
        Files, Language, Workspace,
        domain::{Detached, Domain},
    },
    panel_file_search::Search,
    panel_files::display_path,
    session_layout::SessionIdentity,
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
static EDITS: AtomicU64 = AtomicU64::new(0);
const STALE: &str = "会话或文件已变化";
const MAX_BYTES: usize = 6_000_000;
#[derive(Default)]
struct Cache {
    epoch: u64,
    _catalog: Option<Arc<Search>>,
    pending: Vec<String>,
    partial: bool,
    oversized_java: bool,
    proofs: std::collections::BTreeMap<String, [u8; 32]>,
    bytes: u64,
    last_routes: Option<crate::language_services::http::Window>,
    last_symbols: Option<(String, Value)>,
    continuation: Option<(u64, String)>,
    disk: Files,
    dirty: Files,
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
    revoked: std::sync::atomic::AtomicBool,
    inspection: Mutex<Option<(String, Cancellation)>>,
    root: PathBuf,
    links: Vec<PathBuf>,
    data: PathBuf,
    owner: SessionIdentity,
    key: String,
    ticket: String,
    epoch: AtomicU64,
    request: AtomicU64,
    token: Mutex<Option<Cancellation>>,
    catalog: Mutex<std::sync::Weak<Search>>,
    text: Mutex<Option<text::Cursor>>,
    hints: Mutex<crate::language_services::bounded::Hints>,
    cache: Mutex<Cache>,
    handoff: Mutex<std::collections::BTreeMap<PathBuf, Detached>>,
}
fn exceeds_java_limit(name: &str, bytes: u64) -> bool {
    language(name) == Some(Language::Java)
        && bytes > crate::language_services::domain::JAVA_SOURCE_LIMIT as u64
}

pub fn language(name: &str) -> Option<Language> {
    match name.rsplit('.').next()? {
        "java" => Some(Language::Java),
        "ts" | "tsx" | "js" | "jsx" | "vue" => Some(Language::Web),
        "rs" => Some(Language::Rust),
        "toml" if name.rsplit('/').next() == Some("Cargo.toml") => Some(Language::Rust),
        _ => None,
    }
    .filter(|kind| settings::enabled(*kind))
}
fn active() -> Option<Arc<Scope>> {
    ACTIVE.lock().ok()?.clone()
}
#[derive(Clone, Copy)]
enum ReadPlan<'a> {
    Focus(&'a str),
    Document(&'a str),
    All,
    Single(Language),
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
        let path = self.owner.directory(&self.data).join("identity.json");
        let identity: SessionIdentity =
            serde_json::from_reader(std::fs::File::open(path).map_err(|_| "会话身份不可用")?)
                .map_err(|_| "无效身份")?;
        if identity != self.owner
            || self
                .owner
                .deleted_marker(&self.data)
                .map_err(|_| STALE)?
                .try_exists()
                .map_err(|_| STALE)?
            || Path::new(self.owner.primary_project().as_ref())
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
        if let Ok(mut t) = self.token.lock() {
            if let Some(t) = t.take() {
                t.cancel()
            }
        }
        seq
    }
    fn invalidate(&self) {
        self.epoch.fetch_max(next_view(), Ordering::AcqRel);
        self.cancel();
        if let Ok(mut h) = self.handoff.lock() {
            h.clear();
        }
        if let Ok(mut c) = self.catalog.lock() {
            *c = std::sync::Weak::new();
        }
        if let Ok(mut t) = self.text.try_lock() {
            *t = None
        }
        if let Ok(mut cache) = self.cache.try_lock() {
            *cache = Cache::default()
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
        if !active().is_some_and(|a| std::ptr::eq(a.as_ref(), self))
            || self.request.load(Ordering::Acquire) != seq
            || self.epoch.load(Ordering::Acquire) != epoch
            || EDITS.load(Ordering::Acquire) % 2 != 0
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
        seq: u64,
        epoch: u64,
        windows: &Windows,
        plan: ReadPlan<'_>,
    ) -> Result<()> {
        if cache.epoch != epoch {
            *cache = Cache::default();
            let index = if root == self.root {
                self.index()
            } else {
                Search::start(root.into())
            };
            let start = Instant::now();
            let pending = loop {
                self.check(seq, epoch)?;
                if let Some(p) = index.sources()? {
                    break p;
                }
                if start.elapsed() > Duration::from_secs(8) {
                    return Err("文件索引仍在生成".into());
                }
                std::thread::sleep(Duration::from_millis(6));
            };
            let dirty = windows.overlays(root, &self.key, false)?;
            self.check(seq, epoch)?;
            let oversized_java = dirty.iter().any(|(k,t)| exceeds_java_limit(k, t.len() as u64));
            *cache = Cache {
                oversized_java,
                epoch,
                _catalog: Some(index),
                partial: pending.len() + used.1 > 4000,
                pending,
                dirty,
                ..Cache::default()
            };
        }
        if matches!(plan, ReadPlan::All) && cache.partial {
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
            self.check(seq, epoch)?;
            if let Some((domain, _)) = &cache.domain {
                if let Some(key) = files.keys().next() {
                    domain.save(language(key).ok_or(STALE)?, files).map_err(|e| format!("{e:?}"))?;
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
            self.check(seq, epoch)?;
            if cache.disk.contains_key(name) {
                continue;
            }
            let include = match plan {
                ReadPlan::All => true,
                ReadPlan::Document(path) => {
                    name == path
                        || (path.ends_with(".rs")
                            && name.rsplit('/').next() == Some("Cargo.toml")
                            && Path::new(path)
                                .ancestors()
                                .skip(1)
                                .any(|dir| dir.join("Cargo.toml") == Path::new(name)))
                }
                ReadPlan::Routes => language(name) != Some(Language::Rust),
                ReadPlan::Visible(l, cancel) => {
                    if cancel.cancelled() {
                        return Err(STALE.into());
                    }
                    language(name) == Some(l)
                }
                ReadPlan::Single(l) => language(name) == Some(l),
                ReadPlan::Focus(q) => {
                    selected < 32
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
            if cache.disk.len() + staged.len() + used.1 >= 4000 {
                cache.partial = true;
                continue;
            }
            let path = root.join(name);
            if name.contains(['%', ':', '\\', '?', '#'])
                || path.canonicalize().ok().as_ref() != Some(&path)
            {
                cache.partial = true;
                continue;
            }
            let Ok(file) = std::fs::File::open(&path) else {
                cache.partial = true;
                continue;
            };
            let len = file.metadata().map_err(|_| STALE)?.len();
            // Keep oversized overlays as dirty markers. Never expose their saved version.
            if exceeds_java_limit(name, len)
                || cache.dirty.get(name).is_some_and(|t| exceeds_java_limit(name, t.len() as u64))
            {
                cache.oversized_java = true;
                continue;
            }
            if len > 2_000_000 || used.0 + cache.bytes + staged_bytes + len > MAX_BYTES as u64 {
                cache.partial = true;
                continue;
            }
            use std::io::Read;
            let mut text = String::with_capacity(len as usize);
            if file.take(len + 1).read_to_string(&mut text).is_err() {
                cache.partial = true;
                continue;
            }
            if text.len() as u64 != len {
                return Err(STALE.into());
            }
            let text: Arc<str> = text.into();
            cache.last_symbols = None;
            if staged.keys().next().is_some_and(|k| language(k) != language(name)) {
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
        self.check(seq, epoch)?;
        cache.pending = left;
        Ok(())
    }
    fn rebuild_large(&self, cache: &mut Cache, seq: u64, epoch: u64) -> Result<Value> {
        let names = cache._catalog.as_ref().ok_or(STALE)?.sources()?.ok_or(STALE)?;
        self.verify()?;
        self.check(seq, epoch)?;
        let cancel = Cancellation::default();
        {
            let mut slot = self.token.lock().map_err(|_| STALE)?;
            if self.request.load(Ordering::Acquire) != seq { return Err(STALE.into()); }
            *slot = Some(cancel.clone());
        }
        // The settings action owns the snapshot under the cache lock. Drop all
        // resident workers and any transfer before reopening this same grant.
        let dirty = std::mem::take(&mut cache.dirty);
        *cache = Cache::default();
        self.handoff.lock().map_err(|_| STALE)?.remove(&self.root);
        let budget = BUDGET.get_or_init(|| Arc::new(Budget::new(100_000_000)));
        let domain = lifecycle::open_domain(
            &self.data, &self.owner.project, &self.root, &self.root,
            &private::physical(&self.root).unwrap_or_default(), budget.clone(),
            || uuid::Uuid::new_v4().as_u128(),
        )?;
        let report = domain.rebuild_saved(
            &self.key, &names, &dirty, language, budget, &cancel,
            || self.verify().is_ok() && self.check(seq, epoch).is_ok(),
        ).map_err(|e| match e {
            hyper_lsp_core::Error::Cancelled | hyper_lsp_core::Error::Stale => STALE.to_owned(),
            _ => format!("无法完成索引重建：{e:?}"),
        })?;
        self.verify()?;
        self.check(seq,epoch)?;
        Ok(json!({"complete": report.complete(), "indexed": report.indexed,
            "analyzed": report.analyzed, "planned": report.planned,
            "limited": !report.complete(), "persistent":report.persistent}))
    }
    fn query(
        &self,
        seq: u64,
        input: Value,
        windows: &Windows,
        inspection: Option<(u64, Cancellation)>,
    ) -> Result<Value> {
        self.verify()?;
        let epoch = self.epoch.load(Ordering::Acquire);
        let mut cache = self.cache.lock().map_err(|_| STALE)?;
        self.check(seq, epoch)?;
        if matches!(
            input["op"].as_str(),
            Some("routePage" | "routes" | "routeSearch")
        ) && !settings::http()
        {
            return Err("HTTP 导航已关闭".into());
        }
        if input["op"] == "routePage" {
            if input["epoch"].as_u64() != Some(epoch) {
                return Err(STALE.into());
            }
            let page = cache
                .last_routes
                .as_mut()
                .ok_or(STALE)?
                .turn(
                    string(&input, "query")?.trim(),
                    epoch,
                    seq,
                    input["offset"].as_u64().ok_or(STALE)?,
                )
                .ok_or(STALE)?;
            self.verify()?;
            self.check(seq, epoch)?;
            return Ok(page);
        }
        if inspection.is_none() {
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
            Some("documentSymbol" | "outline" | "relations") => Operation::DocumentSymbol,
            Some("implementation") => Operation::Implementation,
            Some("references" | "routes" | "routeSearch") => Operation::References,
            _ => return Err("无效操作".into()),
        };
        let rebuilding = input["op"] == "rebuild";
        let symbols = op == Operation::WorkspaceSymbol;
        let catalog = input["op"] == "routeSearch";
        let routes = catalog || input["op"] == "routes";
        let mut rows = vec![];
        let mut facts = vec![];
        let mut route_reason = None;
        let query = input["query"].as_str().unwrap_or("").trim();
        let filter = crate::language_services::http::Filter::parse(query);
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
                || !cache.partial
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
        if inspection.is_none() {
            cache.continuation = None;
        }
        if !rebuilding && symbols && cache.epoch == epoch {
            if let Some((key, page)) = &cache.last_symbols {
                if !paging && key == query && page["offset"].as_u64().unwrap_or(0) == 0 {
                    let mut page = page.clone();
                    if page["total"].is_number() {
                        page["ticket"] = json!(seq);
                    }
                    self.check(seq, epoch)?;
                    return Ok(page.clone());
                }
            }
        }
        let needle = query.to_lowercase();
        let doc_name;
        // A gutter marker is a hint for this saved file only. Revalidate
        // across all authorized roots on activation, never on initial paint.
        let marker = if catalog && input["markerPath"].is_string() {
            let (root, relative) = self.locate(Path::new(string(&input, "markerPath")?))?;
            if root != &self.root || !matches!(language(&relative), Some(Language::Web | Language::Java)) {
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
            if root != &self.root || language(&relative).is_none() {
                return Err(STALE.into());
            }
            doc_name = relative;
            if input["op"] == "relations" {
                ReadPlan::Visible(
                    language(&doc_name).ok_or(STALE)?,
                    &inspection.as_ref().ok_or(STALE)?.1,
                )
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
            ReadPlan::Single(language(string(&input, "path")?).ok_or(STALE)?)
        };
        let used = cache.related.values().fold((0, 0), |(bytes, count), sub| {
            (bytes + sub.bytes, count + sub.disk.len())
        });
        self.load(&self.root, used, &mut cache, seq, epoch, windows, plan)?;
        if rebuilding && cache.partial {
            return self.rebuild_large(&mut cache,seq,epoch);
        }
        let mut indexed = 0usize;
        if symbols && cache.partial && (matches!(plan, ReadPlan::All) || cache.pending.is_empty()) {
            use sha2::{Digest, Sha256};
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
            // Evict providers and their source snapshots before opening bounded batches.
            cache.workers.clear();
            cache.domain = None;
            cache.disk.clear();
            cache.related.clear();
            cache.bytes = 0;
            cache.last_symbols = None;
            cache.pending = names;
            cache.proofs.clear();
            let mut proofs = std::collections::BTreeMap::new();
            let scan = crate::language_services::bounded::Scan {
                root: &self.root,
                session: &self.key,
                budget: BUDGET.get_or_init(|| Arc::new(Budget::new(100_000_000))),
                dirty: &cache.dirty,
                query,
            };
            let mut total = 0usize;
            scan.visit_indexed(&cache.pending,language,|cancel|{
                if let Some(c)=cancel{*self.token.lock().map_err(|_|STALE)?=Some(c);}
                self.check(seq,epoch)
            },|path,item,text|{
                total+=1;
                if total<=offset || rows.len()>=150{return}
                let dirty=cache.dirty.contains_key(&path);
                if !dirty {proofs.entry(path.clone()).or_insert_with(||<[u8;32]>::from(Sha256::digest(text.as_bytes())));}
                rows.push(json!({"epoch":epoch,"path":display_path(&self.root.join(&path)),"name":item.name,"kind":item.kind,"line":item.range.start.line+1,"range":item.range,"dirty":dirty}));
            },Some(&self.hints))?;
            self.verify()?;
            self.check(seq, epoch)?;
            cache.proofs = proofs;
            let page = json!({"items":rows,"complete":false,"epoch":epoch,"ticket":seq,"offset":offset,"total":total});
            cache.last_symbols = Some((query.into(), page.clone()));
            return Ok(page);
        }
        if op == Operation::Definition && (cache.partial || (cache.oversized_java && language(string(&input, "path")?) == Some(Language::Java))) {
            return Err("覆盖不完整，无法确认唯一目标".into());
        }
        let more = symbols && !cache.pending.is_empty();
        let mut complete =
            marker.is_none() && (!routes || (catalog && cache.dirty.is_empty())) && !cache.partial && !more;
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
                self.load(root, used, sub, seq, epoch, windows, ReadPlan::Routes)?;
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
            if !c.disk.contains_key(&n) && !c.dirty.contains_key(&n) {
                return Err(STALE.into());
            }
            if routes && c.disk.get(&n).map(AsRef::as_ref) != input["source"].as_str() {
                return Err(STALE.into());
            }
            if op == Operation::DocumentSymbol && c.dirty.contains_key(&n) {
                return Err(STALE.into());
            }
            source_name = n;
        }
        let name = source_name;
        let mut route_view = crate::language_services::http::RouteView::default();
        for root in self
            .roots()
            .take(if routes && !catalog { usize::MAX } else { 1 })
        {
            let cache = if root == &self.root {
                &mut *cache
            } else {
                cache.related.get_mut(root).ok_or(STALE)?
            };
            if cache.oversized_java && (symbols || routes || language(&name) == Some(Language::Java)) {
                complete = false;
            }
            if routes && !catalog && !cache.dirty.is_empty() {
                return Err("未保存的路由尚未覆盖".into());
            }
            let mut requested = Vec::new();
            for lang in [Language::Java, Language::Web, Language::Rust] {
                if !settings::enabled(lang)
                    || marker.as_ref().is_some_and(|p| language(p) != Some(lang))
                    || (routes && lang == Language::Rust)
                    || (!routes && !symbols && language(&name) != Some(lang))
                {
                    continue;
                }
                self.check(seq, epoch)?;
                if !cache.workers.iter().any(|(l, _)| *l == lang) {
                    if !cache
                        .disk
                        .keys()
                        .chain(cache.dirty.keys())
                        .any(|k| language(k) == Some(lang))
                    {
                        continue;
                    }
                    if cache.domain.is_none() {
                        // ticket is per binding, never a durable grant. Only opt into
                        // disk when the host supplies a durable grant generation.
                        let prior = self.handoff.lock().map_err(|_| STALE)?.remove(root);
                        let (d, session) = match prior.and_then(|p| p.resume(root, &cache.disk)) {
                            Some(existing) => existing,
                            None => {
                                self.verify()?;
                                let d = lifecycle::open_domain(
                                    &self.data,
                                    &self.owner.project,
                                    &self.root,
                                    root,
                                    &private::physical(&self.root).unwrap_or_default(),
                                    BUDGET
                                        .get_or_init(|| Arc::new(Budget::new(100_000_000)))
                                        .clone(),
                                    || uuid::Uuid::new_v4().as_u128(),
                                )?;
                                self.check(seq, epoch)?;
                                let s = d.session(&self.key).map_err(|e| format!("{e:?}"))?;
                                (d, s)
                            }
                        };
                        for kind in [Language::Java, Language::Web, Language::Rust] {
                            if !settings::enabled(kind) {
                                continue;
                            }
                            let files = cache
                                .disk
                                .iter()
                                .filter(|(k, _)| language(k) == Some(kind))
                                .map(|(k, t)| (k.clone(), t.clone()))
                                .collect();
                            d.save(kind, &files).map_err(|e| format!("{e:?}"))?;
                        }

                        for (file, text) in &cache.dirty {
                            if exceeds_java_limit(file, text.len() as u64) {
                                continue;
                            }
                            if let Some(kind) = language(file).filter(|k| settings::enabled(*k)) {
                                d.edit(kind, &self.key, file, 2, text.clone())
                                    .map_err(|e| format!("{e:?}"))?;
                            }
                        }
                        self.check(seq, epoch)?;
                        cache.domain = Some((d, session));
                    }
                    let (domain, session) = cache.domain.as_mut().ok_or(STALE)?;
                    let w = domain
                        .bind(
                            lang,
                            &self.key,
                            session.clone(),
                            cache.disk.get("Cargo.toml").map(AsRef::as_ref),
                        )
                        .map_err(|e| format!("{e:?}"))?;
                    cache.workers.push((lang, w));
                }
                requested.push(lang);
            }
            // Installing another analyzer advances the shared session revision.
            // Finish installation before issuing any request in this batch.
            for lang in requested {
                self.check(seq, epoch)?;
                if op == Operation::Definition
                    && lang != Language::Java
                    && cache.dirty.keys().any(|p| language(p) == Some(lang))
                {
                    return Err("未保存覆盖尚不完整".into());
                }
                let w = &mut cache
                    .workers
                    .iter_mut()
                    .find(|(l, _)| *l == lang)
                    .unwrap()
                    .1;
                if rebuilding {
                    let cancel = Cancellation::default();
                    *self.token.lock().map_err(|_| STALE)? = Some(cancel.clone());
                    for (path, text) in &cache.disk {
                        if language(path) != Some(lang) || path.ends_with("Cargo.toml") {
                            continue;
                        }
                        self.check(seq, epoch)?;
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
                    route_view.register(w).map_err(|_| STALE)?;
                    let cancel = Cancellation::default();
                    *self.token.lock().map_err(|_| STALE)? = Some(cancel.clone());
                    self.check(seq, epoch)?;
                    let result = if catalog {
                        w.route_facts(&cancel, &filter, 601)
                    } else {
                        w.routes(&cancel).map(|items| (items, None))
                    };
                    self.check(seq, epoch)?;
                    let found = match result {
                        Ok((found, reason)) => {
                            if reason.is_some() {
                                complete = false;
                                route_reason = reason;
                            }
                            found
                        }
                        Err(hyper_lsp_core::Error::Unavailable) if catalog => {
                            complete = false;
                            continue;
                        }
                        Err(_) => return Err(STALE.into()),
                    };
                    for r in found {
                        self.check(seq, epoch)?;
                        if catalog && !filter.accepts(&r) {
                            continue;
                        }
                        let path = w.resolve_path(&r.uri).map_err(|_| STALE)?;
                        if marker.as_ref().is_some_and(|p| p != &path) { continue; }
                        if catalog
                            && (cache.dirty.contains_key(&path) || !cache.disk.contains_key(&path))
                        {
                            complete = false;
                            continue;
                        }
                        facts.push((display_path(&root.join(path)), r))
                    }
                    continue;
                }
                if let Some((generation, cancel)) = &inspection {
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
                    let result = w
                        .outline(
                            &name,
                            input["source"].as_str().ok_or(STALE)?,
                            visible,
                            &current,
                            cancel,
                        )
                        .map_err(|_| STALE)?;
                    self.verify()?;
                    self.check(seq, epoch)?;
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
                        if cache.dirty.contains_key(&target) || !cache.disk.contains_key(&target) {
                            result.reason = Some("dirty".into());
                            continue;
                        }
                        row["path"] = json!(display_path(&root.join(target)));
                        row["epoch"] = json!(epoch);
                        output.push(row);
                    }
                    if visible.is_some() && lang == Language::Java && cache.oversized_java {
                        result.reason = Some("已跳过超过 512 KiB 的 Java 文件，关联结果可能不完整".into());
                        for row in &mut output {
                            row["exact"] = json!(false);
                        }
                    }
                    if visible.is_some() && (cache.partial || !cache.dirty.is_empty()) {
                        result.reason.get_or_insert_with(|| "partial".into());
                    }
                    self.check(seq, epoch)?;
                    if current() == 0 {
                        return Err(STALE.into());
                    }
                    return Ok(
                        json!({"items":output,"epoch":epoch,"view":input["view"],"generation":generation,"complete":result.reason.is_none(),"reason":result.reason}),
                    );
                }
                let pending = if symbols {
                    w.symbols(query)
                } else {
                    let pos: Position =
                        serde_json::from_value(input["position"].clone()).map_err(|_| STALE)?;
                    w.navigate(&name, pos, input["source"].as_str().ok_or(STALE)?, op)
                }
                .map_err(|e| format!("{e:?}"))?;
                *self.token.lock().map_err(|_| STALE)? = Some(pending.cancellation());
                self.check(seq, epoch)?;
                let answer = pending.resolve();
                self.check(seq, epoch)?;
                if op == Operation::Definition {
                    let Some(dest) = w.commit(answer).map_err(|e| format!("{e:?}"))? else {
                        return Ok(Value::Null);
                    };
                    for p in [&name, &dest.path] {
                        if cache.dirty.contains_key(p) {
                            return Err("目标含未保存编辑，请使用候选列表".into());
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
                    self.check(seq, epoch)?;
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
                let (items, full) = w.candidates(answer).map_err(|e| format!("{e:?}"))?;
                complete &= full
                    && !cache
                        .dirty
                        .keys()
                        .any(|p| language(p) == Some(lang) && lang != Language::Java);
                for (path, item) in items {
                    if op == Operation::DocumentSymbol && path != name {
                        return Err(STALE.into());
                    }
                    if cache.dirty.contains_key(&path) {
                        complete = false
                    }
                    let mut row = json!({"epoch":epoch,"path":display_path(&self.root.join(&path)),"name":item.name,"kind":item.kind,"line":item.range.start.line+1,"range":item.range,"dirty":cache.dirty.contains_key(&path)});
                    if op == Operation::DocumentSymbol && lang == Language::Java {
                        row["owner"] = json!(item.detail)
                    }
                    rows.push(row)
                }
            }
        }
        if rebuilding {
            self.verify()?;
            self.check(seq, epoch)?;
            return Ok(
                json!({"complete":complete && indexed>0 && cache.dirty.is_empty(),"indexed":indexed}),
            );
        }
        if catalog {
            let mut window =
                crate::language_services::http::Window::new(query, epoch, seq, complete, facts);
            window.reason = window.reason.or(route_reason);
            let page = window.page();
            self.verify()?;
            self.check(seq, epoch)?;
            cache.last_routes = Some(window);
            return Ok(page);
        }
        if routes {
            let name = string(&input, "path")?;
            use crate::language_services::http;
            let pos: Position =
                serde_json::from_value(input["position"].clone()).map_err(|_| STALE)?;
            let mut hits = vec![];
            let others: Vec<_> = facts
                .iter()
                .filter(|(p, _)| language(p) != language(name))
                .map(|(_, r)| r.clone())
                .collect();
            let paths: std::collections::HashMap<_, _> =
                facts.iter().map(|(p, r)| (&r.uri, p)).collect();
            for (_, a) in facts.iter().filter(|(p, a)| {
                Path::new(p) == Path::new(name)
                    && a.range.start.line <= pos.line
                    && pos.line <= a.range.end.line
            }) {
                for b in route_view.matches(a, &others).map_err(|_| STALE)? {
                    let p = paths.get(&b.uri).ok_or(STALE)?;
                    let exact = http::precise(a, b);
                    hits.push((!exact,json!({"epoch":epoch,"path":p,"name":format!("{} {} · {}",b.method,b.path,if exact{"静态"}else{"候选"}),"kind":"HTTP","line":b.range.start.line+1,"range":b.range,"dirty":false})));
                }
            }
            hits.sort_by_key(|h| h.0);
            for (_, row) in hits {
                if !rows.contains(&row) {
                    rows.push(row)
                }
            }
        }

        self.verify()?;
        self.check(seq, epoch)?;
        let mut page = json!({"items":rows,"complete":complete,"epoch":epoch});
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
    (label == "main" && path == Path::new(&display_path(&s.root))).then(|| s.index())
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
            if id.is_none() || h.watcher == id {
                h.clear();
                h.watcher = None;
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
        EDITS.fetch_add(1, Ordering::AcqRel);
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
            EDITS.fetch_add(1, Ordering::AcqRel);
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
    if input["op"] == "confirm" {
        return tauri::async_runtime::spawn_blocking(move || {
            s.verify()?;
            let epoch = input["epoch"].as_u64().ok_or(STALE)?;
            let seq = s.request.load(Ordering::Acquire);
            s.check(seq, epoch)?;
            let path = Path::new(string(&input, "path")?);
            let (root, name) = s.locate(path)?;
            let guard = s.cache.lock().map_err(|_| STALE)?;
            let cache = if root == &s.root {
                &*guard
            } else {
                guard.related.get(root).ok_or(STALE)?
            };
            let target = root.join(&name);
            if let Some(proof) = cache.proofs.get(&name) {
                use sha2::{Digest, Sha256};
                use std::io::Read;
                if cache.epoch != epoch
                    || cache.dirty.contains_key(&name)
                    || target.canonicalize().ok().as_ref() != Some(&target)
                {
                    return Err(STALE.into());
                }
                let mut bytes = Vec::new();
                std::fs::File::open(&target)
                    .map_err(|_| STALE)?
                    .take(2_000_001)
                    .read_to_end(&mut bytes)
                    .map_err(|_| STALE)?;
                if <[u8; 32]>::from(Sha256::digest(&bytes)) != *proof {
                    return Err(STALE.into());
                }
                s.verify()?;
                s.check(seq, epoch)?;
                return Ok(Value::Bool(true));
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
            s.verify()?;
            s.check(seq, epoch)?;
            Ok(Value::Bool(true))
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
    let inspection = if matches!(input["op"].as_str(), Some("outline" | "relations")) {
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
    } else if input["op"] == "symbolsPage" || input["op"] == "routePage" {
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
    let owner = SessionIdentity::new(
        string(&input, "agent")?,
        string(&input, "project")?,
        Some(string(&input, "id")?),
    )
    .ok_or(STALE)?;
    let raw = string(&input, "root")?;
    let path = Path::new(raw);
    if !path.is_absolute() || raw.starts_with("//") || raw.starts_with(r"\\") || !path.is_dir() {
        return Err(STALE.into());
    }
    let root = path.canonicalize().map_err(|_| STALE)?;
    let key = serde_json::to_string(&owner).map_err(|_| STALE)?;
    let ticket = uuid::Uuid::new_v4().to_string();
    let scope = Scope {
        revoked: Default::default(),
        links: linked::requested(&input, &data, &owner)?,
        root,
        data,
        owner,
        key,
        ticket: ticket.clone(),
        epoch: AtomicU64::new(next_view()),
        inspection: Mutex::default(),
        request: AtomicU64::new(0),
        token: Mutex::new(None),
        catalog: Mutex::default(),
        text: Mutex::default(),
        hints: Mutex::default(),
        cache: Mutex::new(Cache::default()),
        handoff: Mutex::default(),
    };
    LIVE.fetch_add(1, Ordering::AcqRel);
    // Serialize grant validation and the ACTIVE swap with preferences and
    // composer writes. Do not perform any provider work under WRITER.
    let _writer = crate::storage_preferences::WRITER
        .lock()
        .map_err(|_| STALE)?;
    lifecycle::check_project(&scope.data, &scope.owner.project)?;
    scope.verify()?;
    let related: Vec<_> = scope.links.iter().map(|r| display_path(r)).collect();
    let root = display_path(&scope.root);
    let mut slot = ACTIVE.lock().map_err(|_| STALE)?;
    if lifecycle::closing() {
        return Err(STALE.into());
    }
    if let Some(old) = slot.as_ref() {
        if input["previous"] == old.ticket
            && old.data == scope.data
            && old.owner.project == scope.owner.project
            && old.root == scope.root
            && old.links == scope.links
            && old.key != scope.key
            && old.verify().is_ok()
        {
            // Do not wait on in-flight queries while holding ACTIVE.
            if let Ok(mut cache) = old.cache.try_lock() {
                let mut dst = scope.handoff.lock().map_err(|_| STALE)?;
                for root in scope.roots() {
                    let c = if root == &scope.root {
                        &mut *cache
                    } else if let Some(sub) = cache.related.get_mut(root) {
                        sub
                    } else {
                        continue;
                    };
                    c.workers.clear();
                    if let Some((d, session)) = c.domain.take() {
                        if let Ok(next) = d.transfer(&c.disk, &scope.key) {
                            dst.insert(root.clone(), next);
                        }
                        drop(session);
                    }
                }
            }
        }
    }
    let old = slot.replace(Arc::new(scope));
    drop(slot);
    if let Some(old) = old {
        old.invalidate()
    }
    Ok(json!({"root":root,"session":ticket,"related":related}))
}

#[cfg(all(test, windows))]
mod persistence_test;
