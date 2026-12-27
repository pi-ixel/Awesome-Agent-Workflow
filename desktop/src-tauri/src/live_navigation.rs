mod drafts;
mod environment;
mod lifecycle;
mod linked;
mod memory;
mod private;
mod route_pages;
mod settings;
pub(crate) use lifecycle::{set_local, shutdown, workspace_will_change};
mod text;
// 主窗口只能绑定已登记项目，不信任前端传入的任意路径。
use crate::{
    language_services::{
        Files, Language, Workspace,
        domain::Domain,
        inventory::{Inventory, ReadControl},
        maven_model, project_model, web_model,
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
    saved_rust: Option<drafts::SavedRust>,
    overlay_version: i64,
    epoch: u64,
    _catalog: Option<Arc<Search>>,
    pending: Vec<String>,
    partial: bool,
    inventory: Option<Arc<Inventory>>,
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
    fn saved(&self, name: &str) -> bool {
        self.disk.contains_key(name)
            || self
                .inventory
                .as_ref()
                .is_some_and(|i| input_language(name).is_some_and(|l| i.contains(l, name)))
    }

    fn read(&self, name: &str) -> Result<Arc<str>> {
        if let Some(t) = self.dirty.get(name).or_else(|| self.disk.get(name)) {
            return Ok(t.clone());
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
            .any(|n| language(n) == Some(lang))
    }
}

// Keep model inputs out of source selection, symbol scans, hints and rebuild counts.
pub(crate) fn input_language(name: &str) -> Option<Language> {
    if maven_model(name) {
        settings::enabled(Language::Java).then_some(Language::Java)
    } else if web_model(name) {
        settings::enabled(Language::Web).then_some(Language::Web)
    } else {
        language(name)
    }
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
        let epoch = next_view();
        let previous = self.epoch.fetch_max(epoch, Ordering::AcqRel);
        if let Ok(reques
