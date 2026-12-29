//! 文件树单次搜索的索引。每个 WebView 独立持有，清空搜索时释放。
use crate::panel_files::{absolute, display_path, identity::DirectoryIdentity};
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
const PAGE_SIZE: usize = 256;

#[derive(serde::Deserialize)]
struct Traversal {
    excluded: Vec<String>,
    dependency: String,
    manifests: Vec<String>,
}

fn policy() -> &'static Traversal {
    static POLICY: std::sync::OnceLock<Traversal> = std::sync::OnceLock::new();
    POLICY.get_or_init(|| {
        serde_json::from_str(include_str!("directoryTraversal.json"))
            .expect("invalid shared directory policy")
    })
}

pub(crate) fn always_excluded(folded: &str) -> bool {
    policy().excluded.iter().any(|name| name == folded)
}

fn descend(parent: &Path, root: bool, folded: &str) -> io::Result<bool> {
    let policy = policy();
    if always_excluded(folded) {
        return Ok(false);
    }
    if folded != policy.dependency.as_str() {
        return Ok(true);
    }
    if root {
        return Ok(false);
    }
    // 仅在碰到同名目录时检查父工程标记，不读取内容或跟随标记链接。
    for marker in &policy.manifests {
        match fs::symlink_metadata(parent.join(marker)) {
            Ok(meta) if !meta.is_dir() => return Ok(false),
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(true)
}

struct IndexedEntry {
    relative: Box<str>,
    // 全小写路径直接复用原文。
    folded: Option<Box<str>>,
    directory: bool,
    #[cfg(aaw_navigation)]
    link: bool,
}

#[derive(Default)]
struct Notices {
    unreadable: bool,
}

impl Notices {
    fn message(&self) -> Option<String> {
        self.unreadable
            .then(|| "部分目录读取失败，搜索结果不完整。".to_owned())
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

pub(crate) fn is_link(entry: &fs::DirEntry, kind: fs::FileType) -> io::Result<bool> {
    if kind.is_symlink() {
        return Ok(true);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        Ok(entry.metadata()?.file_attributes() & REPARSE_POINT != 0)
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

// 只接受从已规范化根和 read_dir 返回的真实名称构成的路径。
// 入队后任意一级都可能变成链接，打开前后及每批发布前重新验证。
fn read_directory(path: &Path) -> io::Result<(DirectoryIdentity, fs::ReadDir)> {
    let guard = DirectoryIdentity::open(path)?;
    let listing = fs::read_dir(path)?;
    guard.check(path)?;
    Ok((guard, listing))
}

fn scan<const BATCH: usize>(search: &Search, root: &Path) -> Result<Notices, String> {
    const { assert!(BATCH > 0) };
    // 共享的语义索引已绑定规范化根，不允许后台任务启动前被换到别处。
    let resolved = absolute(&display_path(root))?;
    #[cfg(aaw_navigation)]
    if search.task.get().is_some()
        && Path::new(&display_path(&resolved)) != Path::new(&display_path(root))
    {
        return Err("搜索根目录已变化".into());
    }
    let root = resolved;
    let mut queue = VecDeque::from([PathBuf::new()]);
    let mut pending = Vec::new();
    let mut last_publish = Instant::now();
    let mut notices = Notices::default();
    while let Some(dir) = queue.pop_front() {
        if search.stopped() {
            return Ok(notices);
        }
        let current = root.join(&dir);
        let (guard, listing) = match read_directory(&current) {
            Ok(listing) => listing,
            Err(error) if dir.as_os_str().is_empty() => {
                return Err(format!("无法读取搜索目录：{error}"));
            }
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
            for entry in listing.by_ref().take(BATCH) {
                if search.stopped() {
                    return Ok(notices);
                }
                let entry = entry.and_then(|entry| {
                    let kind = entry.file_type()?;
                    // 面板仍能搜索链接本身。正文与语义扫描不读取链接目标。
                    let link = is_link(&entry, kind)?;
                    #[cfg(windows)]
                    let directory = {
                        use std::os::windows::fs::FileTypeExt;
                        kind.is_dir() || kind.is_symlink_dir()
                    };
                    #[cfg(not(windows))]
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
            if let Err(error) = guard.check(&current) {
                if dir.as_os_str().is_empty() {
                    return Err(format!("无法读取搜索目录：{error}"));
                }
                notices.unreadable = true;
                break;
            }
            for (name, folded_name, directory, link) in entries {
                if search.stopped() {
                    return Ok(notices);
                }
                if directory && !link {
                    match descend(&current, dir.as_os_str().is_empty(), &folded_name) {
                        Ok(true) => queue.push_back(dir.join(&name)),
                        Ok(false) => {}
                        Err(_) => notices.unreadable = true,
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
                    #[cfg(aaw_navigation)]
                    link,
                });
                if pending.len() >= PAGE_SIZE {
                    publish(search, &mut pending);
                    last_publish = Instant::now();
                }
            }
            if dir.as_os_str().is_empty() || last_publish.elapsed() >= Duration::from_millis(8) {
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
            if !e.directory && !e.link {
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
        self.sources_for(None)
    }
    pub(crate) fn sources_for(&self, opened: Option<&str>) -> Result<Option<Vec<String>>, String> {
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
                .filter(|e| {
                    !e.directory
                        && !e.link
                        && crate::live_navigation::input_language(&e.relative).is_some()
                        && (opened == Some(e.relative.as_ref())
                            || !crate::live_navigation::vendor_bundle(&e.relative))
                })
                .map(|e| e.relative.to_string())
                .collect(),
        ))
    }
}
fn finish_scan(search: &Search, root: &Path) {
    let result = scan::<MAX_DIRECTORY_BATCH>(search, root);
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

    #[cfg(aaw_navigation)]
    #[test]
    fn minified_js_remains_searchable_without_entering_project_semantics() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("vendor")).unwrap();
        let files = ["vendor/app.min.js", "app.js", "app.min.js", "app.min.jsx", "app.min.ts", "admin.js"];
        for name in files {
            fs::write(root.path().join(name), "export const value = 42;").unwrap();
        }
        let search = Search::default();
        finish_scan(&search, root.path());
        let found = page(&search.index.lock().unwrap(), root.path(), "app.min.js", 0).unwrap();
        assert!(found.entries.iter().any(|e| e.relative_path == "app.min.js"));
        let mut offset = 0;
        let mut text_files = Vec::new();
        while let (Some(name), _, _) = search.next_file(&mut offset).unwrap() {
            text_files.push(name);
        }
        assert!(text_files.iter().any(|name| name == "vendor/app.min.js"));
        crate::live_navigation::check_source_masks(|enabled| {
            let mut sources = search.sources().unwrap().unwrap();
            sources.sort();
            if enabled {
                assert_eq!(sources, ["admin.js", "app.js", "app.min.js", "app.min.jsx", "app.min.ts"]);
            } else {
                assert!(sources.is_empty());
            }
        });
    }

    #[test]
    fn project_directories_include_business_names_but_not_dependencies_or_outputs() {
        let root = tempfile::tempdir().unwrap();
        for dir in [
            "src/dist", "src/coverage", "src/node_modules", "ui/node_modules", "node_modules",
            "build", "target", "out", ".git",
        ] {
            let path = root.path().join(dir);
            fs::create_dir_all(&path).unwrap();
            fs::write(path.join("Hit.java"), "class Hit {}").unwrap();
        }
        fs::write(root.path().join("ui/package.json"), "{}").unwrap();
        let search = Search::default();
        finish_scan(&search, root.path());
        let matches = page(&search.index.lock().unwrap(), root.path(), "hit.java", 0).unwrap();
        let mut paths: Vec<_> = matches.entries.into_iter().map(|item| item.relative_path).collect();
        paths.sort();
        assert_eq!(paths, ["src/coverage/Hit.java", "src/dist/Hit.java", "src/node_modules/Hit.java"]);
        #[cfg(aaw_navigation)]
        crate::live_navigation::check_source_masks(|enabled| {
            let mut sources = search.sources().unwrap().unwrap();
            if !enabled {
                assert!(sources.is_empty());
                return;
            }
            sources.sort();
            assert_eq!(sources.pop().as_deref(), Some("ui/package.json"));
            assert_eq!(sources, paths);
        });
    }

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
            #[cfg(aaw_navigation)]
            link: false,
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
                #[cfg(aaw_navigation)]
                link: false,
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
        scan::<MAX_DIRECTORY_BATCH>(&search, root.path()).unwrap();
        assert_eq!(search.index.lock().unwrap().entries.len(), 20_001);
    }

    #[test]
    fn directory_batches_continue_through_the_last_file_and_subdirectory() {
        let root = tempfile::tempdir().unwrap();
        for i in 0..10 {
            let sub = root.path().join(format!("sub{i}"));
            fs::create_dir(&sub).unwrap();
            fs::write(sub.join("nested.java"), "").unwrap();
            fs::write(root.path().join(format!("file{i}.java")), "").unwrap();
        }
        let search = Search::default();
        // 缩小批次，让真实目录枚举跨过多个整批和最后一个不足整批的尾部。
        let notices = scan::<3>(&search, root.path()).unwrap();
        assert!(notices.message().is_none());
        let index = search.index.lock().unwrap();
        let paths = index
            .entries
            .iter()
            .map(|e| e.relative.as_ref())
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(index.entries.len(), 30);
        assert_eq!(paths.len(), 30);
        for i in 0..10 {
            assert!(paths.contains(format!("sub{i}/nested.java").as_str()));
            assert!(paths.contains(format!("file{i}.java").as_str()));
        }
    }

    #[test]
    fn missing_queued_directory_cannot_be_read() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("gone");
        assert!(read_directory(&path).is_err());
        fs::write(&path, "").unwrap();
        assert!(read_directory(&path).is_err());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn skips_links_and_rechecks_queued_paths_before_descent() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as link;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_dir as link;
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().canonicalize().unwrap();
        let root = base.join("project");
        let outside = base.join("outside");
        fs::create_dir_all(outside.join("nested")).unwrap();
        fs::write(outside.join("nested/private.java"), "").unwrap();
        fs::create_dir(&root).unwrap();
        fs::write(root.join("public.java"), "").unwrap();
        let queued = root.join("alias");
        if let Err(error) = link(&outside, &queued) {
            // Windows 无开发者模式或创建符号链接权限时不能构造此夹具。
            #[cfg(windows)]
            if error.raw_os_error() == Some(1314) {
                return;
            }
            panic!("{error}");
        }
        assert!(read_directory(&queued).is_err());
        assert!(read_directory(&queued.join("nested")).is_err());
        link(&root, root.join("loop")).unwrap();
        #[cfg(unix)]
        use std::os::unix::fs::symlink as link_file;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_file as link_file;
        link_file(
            outside.join("nested/private.java"),
            root.join("shortcut.java"),
        )
        .unwrap();
        let search = Search::default();
        finish_scan(&search, &root);
        let index = search.index.lock().unwrap();
        let result = page(&index, &root, "java", 0).unwrap();
        assert!(result.done && result.notice.is_none());
        assert_eq!(result.entries.len(), 2);
        assert_eq!(result.entries[0].relative_path, "public.java");
        assert_eq!(result.entries[1].relative_path, "shortcut.java");
        drop(index);
        #[cfg(aaw_navigation)]
        {
            crate::live_navigation::check_source_masks(|enabled| {
                let sources = search.sources().unwrap().unwrap();
                if enabled {
                    assert_eq!(sources, vec!["public.java"]);
                } else {
                    assert!(sources.is_empty());
                }
            });
            let mut offset = 0;
            assert_eq!(
                search.next_file(&mut offset).unwrap().0.as_deref(),
                Some("public.java")
            );
            assert_eq!(search.next_file(&mut offset).unwrap(), (None, true, false));
        }
    }

    #[test]
    fn deep_source_is_searchable_and_root_failure_is_an_error() {
        let root = tempfile::tempdir().unwrap();
        let deep = root.path().join("a/".repeat(36));
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("Tail.java"), "interface Tail {}").unwrap();
        let search = Search::default();
        finish_scan(&search, root.path());
        let index = search.index.lock().unwrap();
        let result = page(&index, root.path(), "tail.java", 0).unwrap();
        assert_eq!(result.entries.len(), 1);
        assert_eq!(
            result.entries[0].relative_path,
            "a/".repeat(36) + "Tail.java"
        );
        assert!(result.done);
        assert!(result.notice.is_none());
        drop(index);
        #[cfg(aaw_navigation)]
        crate::live_navigation::check_source_masks(|enabled| {
            let sources = search.sources().unwrap().unwrap();
            if enabled {
                assert_eq!(sources, vec!["a/".repeat(36) + "Tail.java"]);
            } else {
                assert!(sources.is_empty());
            }
        });
        let missing = Search::default();
        finish_scan(&missing, &root.path().join("missing"));
        assert!(page(&missing.index.lock().unwrap(), root.path(), "html", 0).is_err());
    }
}
