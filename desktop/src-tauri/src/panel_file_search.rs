//! 文件树单次搜索的索引。每个 WebView 独立持有，清空搜索时释放。
use crate::panel_files::{absolute, display_path};
use serde::Serialize;
use std::{
    collections::VecDeque,
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Manager, Resource, ResourceId, Webview};

// 分批排序超大目录，限制临时内存；批次和读取游标都不是搜索上限。
const MAX_DIRECTORY_BATCH: usize = 10_000;
const SCAN_SLICE: usize = 8192;
const MAX_DEPTH: usize = 24;
const PAGE_SIZE: usize = 256;
const SKIP: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".next",
    ".nuxt",
    ".cache",
    ".idea",
    ".venv",
    "__pycache__",
    "build",
    "coverage",
    "dist",
    "node_modules",
    "out",
    "target",
    "venv",
];

struct IndexedEntry {
    relative: Box<str>,
    // 全小写路径直接复用原文。
    folded: Option<Box<str>>,
    directory: bool,
}

#[derive(Default)]
struct Notices {
    unreadable: bool,
    depth_limit: bool,
}

impl Notices {
    fn message(&self) -> Option<String> {
        let messages: Vec<_> = [
            (self.unreadable, "部分目录读取失败，搜索结果不完整。"),
            (self.depth_limit, "部分目录超过 24 层，搜索结果不完整。"),
        ]
        .into_iter()
        .filter_map(|(show, message)| show.then_some(message))
        .collect();
        (!messages.is_empty()).then(|| messages.join(" "))
    }
}

#[derive(Default)]
struct Index {
    entries: Vec<IndexedEntry>,
    done: bool,
    notice: Option<String>,
    error: Option<String>,
}

#[derive(Default)]
pub(crate) struct Search {
    #[cfg(aaw_navigation)]
    task: std::sync::OnceLock<std::sync::Weak<Search>>,
    cancelled: AtomicBool,
    index: Mutex<Index>,
}

impl Search {
    fn stopped(&self) -> bool {
        #[cfg(aaw_navigation)]
        if self.task.get().is_some_and(|weak| weak.strong_count() <= 1) {
            return true;
        }
        self.cancelled.load(Ordering::Relaxed)
    }
}
struct SearchResource {
    shared: bool,
    root: PathBuf,
    search: Arc<Search>,
}

impl Resource for SearchResource {}

impl Drop for SearchResource {
    fn drop(&mut self) {
        if !self.shared {
            self.search.cancelled.store(true, Ordering::Relaxed);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Match {
    path: String,
    relative_path: String,
    directory: bool,
}

#[derive(Serialize)]
pub struct SearchPage {
    entries: Vec<Match>,
    next: usize,
    more: bool,
    done: bool,
    notice: Option<String>,
}

fn relative_label(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn is_link(entry: &fs::DirEntry, kind: fs::FileType) -> io::Result<bool> {
    if kind.is_symlink() {
        return Ok(true);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        Ok(kind.is_dir() && entry.metadata()?.file_attributes() & REPARSE_POINT != 0)
    }
    #[cfg(not(windows))]
    {
        let _ = entry;
        Ok(false)
    }
}

fn publish(search: &Search, pending: &mut Vec<IndexedEntry>) {
    if !pending.is_empty() {
        search.index.lock().unwrap().entries.append(pending);
    }
}

fn scan(search: &Search, root: &Path) -> Result<Notices, String> {
    let root = absolute(&display_path(root))?;
    let mut queue = VecDeque::from([(PathBuf::new(), 0)]);
    let mut pending = Vec::new();
    let mut last_publish = Instant::now();
    let mut notices = Notices::default();
    while let Some((dir, depth)) = queue.pop_front() {
        if search.stopped() {
            return Ok(notices);
        }
        let listing = match fs::read_dir(root.join(&dir)) {
            Ok(listing) => listing,
            Err(error) if depth == 0 => return Err(format!("无法读取搜索目录：{error}")),
            Err(_) => {
                notices.unreadable = true;
                continue;
            }
        };
        let mut listing = listing.peekable();
        let mut prefix = relative_label(&dir);
        if !prefix.is_empty() {
            prefix.push('/');
        }
        let folded_prefix = prefix.to_lowercase();
        while listing.peek().is_some() {
            let mut entries = Vec::new();
            for entry in listing.by_ref().take(MAX_DIRECTORY_BATCH) {
                if search.stopped() {
                    return Ok(notices);
                }
                let entry = entry.and_then(|entry| {
                    let kind = entry.file_type()?;
                    let link = is_link(&entry, kind)?;
                    let directory = kind.is_dir() || (link && entry.path().is_dir());
                    let name = entry.file_name();
                    let folded_name = name.to_string_lossy().to_lowercase();
                    Ok((name, folded_name, directory, link))
                });
                match entry {
                    Ok(entry) => entries.push(entry),
                    Err(_) => notices.unreadable = true,
                }
            }
            // 普通目录保持文件树顺序，超大目录按批次增量发布。
            entries.sort_unstable_by(|a, b| b.2.cmp(&a.2).then_with(|| a.1.cmp(&b.1)));
            if search.stopped() {
                return Ok(notices);
            }
            for (name, folded_name, directory, link) in entries {
                if directory && !link && !SKIP.contains(&folded_name.as_str()) {
                    if depth + 1 < MAX_DEPTH {
                        queue.push_back((dir.join(&name), depth + 1));
                    } else {
                        notices.depth_limit = true;
                    }
                }
                let name = name.to_string_lossy();
                let folded = (prefix != folded_prefix || *name != folded_name).then(|| {
                    [folded_prefix.as_str(), &folded_name]
                        .concat()
                        .into_boxed_str()
                });
                pending.push(IndexedEntry {
                    relative: [prefix.as_str(), &name].concat().into_boxed_str(),
                    folded,
                    directory,
                });
                if pending.len() >= PAGE_SIZE {
                    publish(search, &mut pending);
                    last_publish = Instant::now();
                }
            }
            if depth == 0 || last_publish.elapsed() >= Duration::from_millis(8) {
                publish(search, &mut pending);
                last_publish = Instant::now();
            }
        }
    }
    publish(search, &mut pending);
    Ok(notices)
}

#[cfg(aaw_navigation)]
impl Search {
    pub(crate) fn start(root: PathBuf) -> Arc<Self> {
        let search = Arc::new(Self::default());
        let _ = search.task.set(Arc::downgrade(&search));
        let task = search.clone();
        tauri::async_runtime::spawn_blocking(move || finish_scan(&task, &root));
        search
    }
    pub(crate) fn next_file(&self, at: &mut usize) -> Result<(Option<String>, bool, bool), String> {
        let index = self.index.lock().map_err(|_| "文件索引不可用")?;
        while let Some(e) = index.entries.get(*at) {
            *at += 1;
            if !e.directory {
                return Ok((Some(e.relative.to_string()), false, false));
            }
        }
        Ok((
            None,
            index.done,
            index.notice.is_some() || index.error.is_some(),
        ))
    }
    pub(crate) fn sources(&self) -> Result<Option<Vec<String>>, String> {
        let index = self.index.lock().map_err(|_| "文件索引不可用")?;
        if !index.done {
            return Ok(None);
        }
        if index.notice.is_some() || index.error.is_some() {
            return Err("文件列表不完整".into());
        }
        Ok(Some(
            index
                .entries
                .iter()
                .filter(|e| !e.directory && crate::live_navigation::language(&e.relative).is_some())
                .map(|e| e.relative.to_string())
                .collect(),
        ))
    }
}
fn finish_scan(search: &Search, root: &Path) {
    let result = scan(search, root);
    let mut index = search.index.lock().unwrap();
    match result {
        Ok(notices) => index.notice = notices.message(),
        Err(error) => index.error = Some(error),
    }
    index.done = true;
}

fn page(index: &Index, root: &Path, query: &str, cursor: usize) -> Result<SearchPage, String> {
    if let Some(error) = &index.error {
        return Err(error.clone());
    }
    let mut next = cursor.min(index.entries.len());
    let mut entries = Vec::new();
    // 稀疏查询也按游标分片，避免长时间持锁阻塞索引发布和取消。
    for entry in index.entries[next..].iter().take(SCAN_SLICE) {
        next += 1;
        if entry
            .folded
            .as_deref()
            .unwrap_or(&entry.relative)
            .contains(query)
        {
            entries.push(Match {
                path: display_path(
                    &root.join(entry.relative.replace('/', std::path::MAIN_SEPARATOR_STR)),
                ),
                relative_path: entry.relative.to_string(),
                directory: entry.directory,
            });
            if entries.len() == PAGE_SIZE {
                break;
            }
        }
    }
    let more = next < index.entries.len();
    Ok(SearchPage {
        entries,
        next,
        more,
        done: index.done && !more,
        notice: index.notice.clone(),
    })
}

#[tauri::command]
pub fn panel_file_search_start(webview: Webview, path: String) -> Result<ResourceId, String> {
    let root = PathBuf::from(path);
    if !root.is_absolute() {
        return Err("需要明确的绝对路径".into());
    }
    #[cfg(aaw_navigation)]
    let shared = crate::live_navigation::catalog(webview.label(), &root);
    #[cfg(not(aaw_navigation))]
    let shared: Option<Arc<Search>> = None;
    let start = shared.is_none();
    let search = shared.unwrap_or_default();
    let id = webview.resources_table().add(SearchResource {
        shared: !start,
        root: root.clone(),
        search: search.clone(),
    });
    if start {
        tauri::async_runtime::spawn_blocking(move || finish_scan(&search, &root));
    }
    Ok(id)
}

#[tauri::command]
pub async fn panel_file_search_page(
    webview: Webview,
    id: ResourceId,
    query: String,
    cursor: usize,
) -> Result<SearchPage, String> {
    if query.is_empty() {
        return Err("需要搜索关键词".into());
    }
    let resource = webview
        .resources_table()
        .get::<SearchResource>(id)
        .map_err(|e| e.to_string())?;
    let index = resource.search.index.lock().unwrap();
    page(&index, &resource.root, &query, cursor)
}

#[tauri::command]
pub fn panel_file_search_stop(webview: Webview, id: ResourceId) {
    if let Ok(resource) = webview.resources_table().take::<SearchResource>(id) {
        if !resource.shared {
            resource.search.cancelled.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_matches_relative_paths_and_skips_nested_dependencies() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join("only-in-root");
        fs::create_dir_all(root.join("Web/Docs")).unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("Web/Docs/Demo.HTML"), "").unwrap();
        fs::write(root.join("node_modules/hidden.html"), "").unwrap();
        let search = Search::default();
        finish_scan(&search, &root);
        let index = search.index.lock().unwrap();
        let result = page(&index, &root, "web/docs", 0).unwrap();
        assert!(result.done);
        assert!(result.notice.is_none());
        assert_eq!(result.entries.len(), 2);
        assert!(result.entries[0].directory);
        assert_eq!(result.entries[1].relative_path, "Web/Docs/Demo.HTML");
        assert_eq!(
            Path::new(&result.entries[1].path),
            root.join("Web/Docs/Demo.HTML")
        );
        assert_eq!(page(&index, &root, "html", 0).unwrap().entries.len(), 1);
        assert!(
            page(&index, &root, "only-in-root", 0)
                .unwrap()
                .entries
                .is_empty()
        );
    }

    #[test]
    fn advancing_cursor_only_reads_new_entries_and_new_keywords_can_restart() {
        let search = Search::default();
        let root = Path::new(".");
        let sample = |name: &str| IndexedEntry {
            relative: name.into(),
            folded: None,
            directory: false,
        };
        publish(&search, &mut vec![sample("a.html"), sample("b.ts")]);
        let initial = page(&search.index.lock().unwrap(), root, "html", 0).unwrap();
        assert_eq!(initial.entries.len(), 1);
        assert!(!initial.done);
        publish(
            &search,
            &mut (0..=PAGE_SIZE)
                .map(|i| sample(&format!("{i}.html")))
                .collect(),
        );
        let mut index = search.index.lock().unwrap();
        index.done = true;
        let middle = page(&index, root, "html", initial.next).unwrap();
        assert_eq!(middle.entries.len(), PAGE_SIZE);
        assert!(middle.more);
        let last = page(&index, root, "html", middle.next).unwrap();
        assert_eq!(last.entries.len(), 1);
        assert!(last.done);
        assert_eq!(
            page(&index, root, ".ts", 0).unwrap().entries[0].relative_path,
            "b.ts"
        );
    }

    #[test]
    fn beyond_twenty_thousand_entries_and_cancel() {
        let root = tempfile::tempdir().unwrap();
        let search = Arc::new(Search::default());
        let mut entries = (0..20_001)
            .map(|i| IndexedEntry {
                relative: format!("{i}.ts").into_boxed_str(),
                folded: None,
                directory: false,
            })
            .collect();
        publish(&search, &mut entries);
        finish_scan(&search, root.path());
        let index = search.index.lock().unwrap();
        let mut cursor = 0;
        loop {
            let result = page(&index, root.path(), "20000.ts", cursor).unwrap();
            assert!(result.next > cursor && result.next - cursor <= SCAN_SLICE);
            cursor = result.next;
            if result.done {
                assert_eq!(result.entries[0].relative_path, "20000.ts");
                assert!(result.notice.is_none());
                break;
            }
            assert!(result.more && result.entries.is_empty());
        }
        drop(index);
        drop(SearchResource {
            shared: true,
            root: root.path().into(),
            search: search.clone(),
        });
        assert!(!search.cancelled.load(Ordering::Relaxed));
        let resource = SearchResource {
            shared: false,
            root: root.path().into(),
            search: search.clone(),
        };
        drop(resource);
        assert!(search.cancelled.load(Ordering::Relaxed));
        fs::write(root.path().join("later.ts"), "").unwrap();
        scan(&search, root.path()).unwrap();
        assert_eq!(search.index.lock().unwrap().entries.len(), 20_001);
    }

    #[test]
    fn depth_limit_keeps_visible_directories_and_root_failure_is_an_error() {
        let root = tempfile::tempdir().unwrap();
        let deep = root.path().join("a/".repeat(MAX_DEPTH));
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("too-deep.html"), "").unwrap();
        let search = Search::default();
        finish_scan(&search, root.path());
        let index = search.index.lock().unwrap();
        let result = page(&index, root.path(), "html", 0).unwrap();
        assert!(result.entries.is_empty());
        assert!(result.done);
        assert!(result.notice.unwrap().contains("24"));
        let missing = Search::default();
        finish_scan(&missing, &root.path().join("missing"));
        assert!(page(&missing.index.lock().unwrap(), root.path(), "html", 0).is_err());
    }
}
