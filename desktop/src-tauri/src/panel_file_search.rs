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

const MAX_ENTRIES: usize = 20_000;
const MAX_DIRECTORY_ENTRIES: usize = 10_000;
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
    relative: PathBuf,
    folded: String,
    directory: bool,
}

#[derive(Default)]
struct Notices {
    unreadable: bool,
    directory_limit: bool,
    entry_limit: bool,
    depth_limit: bool,
}

impl Notices {
    fn message(&self) -> Option<String> {
        let messages: Vec<_> = [
            (self.unreadable, "部分目录读取失败，搜索结果不完整。"),
            (
                self.directory_limit,
                "部分目录超过 10000 项，搜索结果不完整。",
            ),
            (self.entry_limit, "搜索达到 20000 项上限，结果不完整。"),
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
struct Search {
    cancelled: AtomicBool,
    index: Mutex<Index>,
}

struct SearchResource {
    root: PathBuf,
    search: Arc<Search>,
}

impl Resource for SearchResource {}

impl Drop for SearchResource {
    fn drop(&mut self) {
        self.search.cancelled.store(true, Ordering::Relaxed);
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

fn scan(search: &Search, root: &Path, max_entries: usize) -> Result<Notices, String> {
    let root = absolute(&display_path(root))?;
    let mut queue = VecDeque::from([(PathBuf::new(), 0)]);
    let mut pending = Vec::new();
    let mut last_publish = Instant::now();
    let mut seen = 0;
    let mut notices = Notices::default();
    while let Some((dir, depth)) = queue.pop_front() {
        if search.cancelled.load(Ordering::Relaxed) {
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
        let remaining = max_entries - seen;
        let limit = remaining.min(MAX_DIRECTORY_ENTRIES);
        let mut entries = Vec::new();
        for (position, entry) in listing.enumerate() {
            if search.cancelled.load(Ordering::Relaxed) {
                return Ok(notices);
            }
            if position == MAX_DIRECTORY_ENTRIES {
                notices.directory_limit = true;
                break;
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
        // 和普通文件树一致，同一目录内先列目录，再按名称排序。
        entries.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.1.cmp(&b.1)));
        if entries.len() > limit {
            notices.entry_limit = true;
        }
        for (name, folded_name, directory, link) in entries.into_iter().take(limit) {
            let relative = dir.join(name);
            if directory && !link && !SKIP.contains(&folded_name.as_str()) {
                if depth + 1 < MAX_DEPTH {
                    queue.push_back((relative.clone(), depth + 1));
                } else {
                    notices.depth_limit = true;
                }
            }
            pending.push(IndexedEntry {
                folded: relative_label(&relative).to_lowercase(),
                relative,
                directory,
            });
            seen += 1;
        }
        if seen == max_entries {
            notices.entry_limit |= !queue.is_empty();
            break;
        }
        if depth == 0
            || pending.len() >= PAGE_SIZE
            || last_publish.elapsed() >= Duration::from_millis(8)
        {
            publish(search, &mut pending);
            last_publish = Instant::now();
        }
    }
    publish(search, &mut pending);
    Ok(notices)
}

fn finish_scan(search: &Search, root: &Path) {
    let result = scan(search, root, MAX_ENTRIES);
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
    for entry in &index.entries[next..] {
        next += 1;
        if entry.folded.contains(query) {
            entries.push(Match {
                path: display_path(&root.join(&entry.relative)),
                relative_path: relative_label(&entry.relative),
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
    let search = Arc::new(Search::default());
    let id = webview.resources_table().add(SearchResource {
        root: root.clone(),
        search: search.clone(),
    });
    tauri::async_runtime::spawn_blocking(move || finish_scan(&search, &root));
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
        resource.search.cancelled.store(true, Ordering::Relaxed);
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
            relative: PathBuf::from(name),
            folded: name.to_lowercase(),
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
    fn bounds_results_and_releases_cancelled_resources() {
        let root = tempfile::tempdir().unwrap();
        for name in ["a.html", "b.html", "c.html"] {
            fs::write(root.path().join(name), "").unwrap();
        }
        let search = Arc::new(Search::default());
        let notice = scan(&search, root.path(), 2).unwrap().message().unwrap();
        assert!(notice.contains("上限"));
        assert_eq!(search.index.lock().unwrap().entries.len(), 2);
        let resource = SearchResource {
            root: root.path().into(),
            search: search.clone(),
        };
        drop(resource);
        assert!(search.cancelled.load(Ordering::Relaxed));
        scan(&search, root.path(), 2).unwrap();
        assert_eq!(search.index.lock().unwrap().entries.len(), 2);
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
