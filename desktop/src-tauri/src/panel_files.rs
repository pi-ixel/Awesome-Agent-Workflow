//! 右栏只读文件服务：逐层目录、有界预览，以及按消费者释放的原生监听。
pub(crate) mod identity;
use identity::DirectoryIdentity;
use base64::{Engine, engine::general_purpose::STANDARD};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{Emitter, Manager, Resource, ResourceId, Webview};

pub fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", unc)
    } else {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
    }
}

pub fn absolute(path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("需要明确的绝对路径".into());
    }
    path.canonicalize()
        .map_err(|e| format!("无法访问 {}：{e}", path.display()))
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FileManagerAction {
    OpenDocument,
    OpenDirectory,
    Reveal,
}

fn file_manager_target(path: &str, action: FileManagerAction) -> Result<PathBuf, String> {
    let input = Path::new(path);
    if !input.is_absolute() {
        return Err("需要明确的绝对路径".into());
    }
    if matches!(action, FileManagerAction::OpenDocument) {
        let target = absolute(path)?;
        let supported = |p: &Path| {
            p.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    ["docx", "xlsx", "pptx", "pdf"]
                        .iter()
                        .any(|item| ext.eq_ignore_ascii_case(item))
                })
        };
        if !target.is_file() || !supported(input) || !supported(&target) {
            return Err("此文件不支持使用系统默认应用打开".into());
        }
        return Ok(PathBuf::from(display_path(&target)));
    }
    std::fs::symlink_metadata(input)
        .map_err(|error| format!("无法访问 {}：{error}", input.display()))?;
    // 定位的是用户点击的条目，不能 canonicalize 后改为定位链接指向的目标。
    let resolved = std::path::absolute(input).map_err(|error| error.to_string())?;
    if matches!(action, FileManagerAction::OpenDirectory) && !resolved.is_dir() {
        return Err("只能在文件管理器中打开目录".into());
    }
    // 系统 Shell 使用普通本地或 UNC 路径，不携带扩展前缀。
    Ok(PathBuf::from(display_path(&resolved)))
}

#[tauri::command]
pub async fn panel_open_file_manager(
    path: String,
    action: FileManagerAction,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = file_manager_target(&path, action)?;
        match action {
            FileManagerAction::OpenDirectory | FileManagerAction::OpenDocument => {
                tauri_plugin_opener::open_path(target, None::<&str>)
            }
            FileManagerAction::Reveal => tauri_plugin_opener::reveal_item_in_dir(target),
        }
        .map_err(|error| format!("文件管理器操作失败：{error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub directory: bool,
    pub symlink: bool,
}

#[tauri::command]
pub async fn panel_stat(path: String) -> Result<Entry, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let resolved = absolute(&path)?;
        let meta = std::fs::metadata(&resolved).map_err(|e| e.to_string())?;
        Ok(Entry {
            name: resolved
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into(),
            path: display_path(&resolved),
            directory: meta.is_dir(),
            symlink: std::fs::symlink_metadata(path).is_ok_and(|m| m.is_symlink()),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Directory {
    entries: Vec<Entry>,
    truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    cursor: Option<ResourceId>,
}

const DIRECTORY_PAGE: usize = 1024;
struct DirectoryReader {
    root: PathBuf,
    guard: DirectoryIdentity,
    listing: Mutex<std::iter::Peekable<std::fs::ReadDir>>,
}
impl Resource for DirectoryReader {}
impl DirectoryReader {
    fn open(path: &str) -> Result<Self, String> {
        let root = absolute(path)?;
        let guard = DirectoryIdentity::open(&root).map_err(|e| e.to_string())?;
        let listing = std::fs::read_dir(&root).map_err(|e| e.to_string())?;
        Ok(Self { root, guard, listing: Mutex::new(listing.peekable()) })
    }

    fn page(&self, path: &str, size: usize) -> Result<(Vec<Entry>, bool), String> {
        let check = || {
            if absolute(path)? != self.root {
                return Err("目录已变化".to_string());
            }
            self.guard.check(&self.root).map_err(|e| e.to_string())
        };
        check()?;
        let mut listing = self.listing.lock().map_err(|_| "目录读取已失效")?;
        let mut entries = Vec::new();
        for entry in listing.by_ref().take(size) {
            let entry = entry.map_err(|e| e.to_string())?;
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            let symlink = crate::panel_file_search::is_link(&entry, kind).map_err(|e| e.to_string())?;
            #[cfg(windows)]
            let directory = {
                use std::os::windows::fs::FileTypeExt;
                kind.is_dir() || kind.is_symlink_dir()
            };
            #[cfg(not(windows))]
            let directory = kind.is_dir();
            entries.push(Entry {
                path: display_path(&entry.path()),
                name: entry.file_name().to_string_lossy().into(),
                directory,
                symlink,
            });
        }
        let more = listing.peek().is_some();
        check()?;
        Ok((entries, more))
    }
}

// 新宿主一次只取一页。游标只属于发起的 WebView，关闭、异常和末页均释放。
#[tauri::command]
pub async fn panel_directory(
    webview: Webview,
    path: String,
    paged: Option<bool>,
    cursor: Option<ResourceId>,
    close: Option<bool>,
) -> Result<Directory, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(id) = cursor {
            let reader = webview.resources_table().get::<DirectoryReader>(id).map_err(|e| e.to_string())?;
            let result = if close == Some(true) {
                Ok((Vec::new(), false))
            } else {
                reader.page(&path, DIRECTORY_PAGE)
            };
            if !matches!(&result, Ok((_, true))) {
                let _ = webview.resources_table().take::<DirectoryReader>(id);
            }
            let (entries, more) = result?;
            return Ok(Directory { entries, truncated: false, cursor: more.then_some(id) });
        }
        let reader = DirectoryReader::open(&path)?;
        let (mut entries, more) = reader.page(&path, if paged == Some(true) { DIRECTORY_PAGE } else { usize::MAX })?;
        if !more {
            entries.sort_by_cached_key(|e| (!e.directory, e.name.to_lowercase()));
        }
        let cursor = more.then(|| webview.resources_table().add(reader));
        Ok(Directory { entries, truncated: false, cursor })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    kind: &'static str,
    content: String,
    mime: String,
    bytes: u64,
}

fn read_preview(path: &str) -> Result<Preview, String> {
    let path = absolute(path)?;
    let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() {
        return Err("请选择文件，目录请在文件树中打开".into());
    }
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let mime = match ext.as_str() {
        "png" | "apng" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => "",
    };
    let limit = if mime.is_empty() {
        256 * 1024
    } else {
        4 * 1024 * 1024
    };
    if metadata.len() > limit {
        return Err(if mime.is_empty() {
            "文件超过 256 KiB 预览上限，请使用其他编辑器查看"
        } else {
            "图片超过 4 MiB 预览上限"
        }
        .into());
    }
    if [
        "pdf", "doc", "docx", "xls", "xlsx", "xlsm", "ppt", "pptx", "mp4", "mp3", "wav", "zip",
        "exe",
    ]
    .contains(&ext.as_str())
    {
        return Err("第一版暂不支持该格式的预览，可复制路径使用其他应用打开".into());
    }
    let mut bytes = Vec::new();
    // 文件可能在 stat 后增长，读取本身也必须有界。
    (&mut file)
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit {
        return Err("文件在读取时超过预览上限，请使用其他编辑器查看".into());
    }
    if !mime.is_empty() {
        return Ok(Preview {
            kind: "image",
            content: STANDARD.encode(&bytes),
            mime: mime.into(),
            bytes: bytes.len() as u64,
        });
    }
    if bytes.contains(&0) {
        return Err("该文件为二进制或非 UTF-8 编码，暂不支持预览".into());
    }
    let content = String::from_utf8(bytes)
        .map_err(|_| "文件不是有效 UTF-8 编码，暂不支持预览".to_string())?;
    Ok(Preview {
        kind: "text",
        content,
        mime: String::new(),
        bytes: metadata.len(),
    })
}

// 保存串行检查基线，先写同目录临时文件再替换，避免写入失败截断原文。
pub(crate) static TEXT_WRITES: Mutex<()> = Mutex::new(());
static MARKDOWN_SAVE_ID: AtomicU64 = AtomicU64::new(1);
fn save_markdown(path: &str, expected: &str, contents: &str, force: bool) -> Result<(), String> {
    use std::io::Write;
    let _lock = TEXT_WRITES.lock().map_err(|e| e.to_string())?;
    let ext = Path::new(path)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    if ext != "md" && ext != "markdown" {
        return Err("仅支持保存 Markdown 文件".into());
    }
    if contents.len() > 256 * 1024 || contents.contains('\0') {
        return Err("Markdown 超过 256 KiB 编辑上限或包含无效文本".into());
    }
    let target = absolute(path)?;
    let original = read_preview(path)?;
    if original.kind != "text" {
        return Err("只允许保存 UTF-8 文本".into());
    }
    if !force && original.content != expected {
        return Err("文件已变化，请重新载入或明确选择覆盖保存".into());
    }
    let permissions = std::fs::metadata(&target)
        .map_err(|e| e.to_string())?
        .permissions();
    if permissions.readonly() {
        return Err("文件为只读，无法保存".into());
    }
    let temp = target.with_file_name(format!(
        ".aaw-edit-{}-{}.tmp",
        std::process::id(),
        MARKDOWN_SAVE_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(|e| e.to_string())?;
    let result = (|| {
        file.write_all(contents.as_bytes())
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::set_permissions(&temp, permissions).map_err(|e| e.to_string())?;
        // 写入期间磁盘也可能变化，替换前再次校验；显式覆盖仍尊重文件存在性。
        let latest = read_preview(path)?;
        if !force && latest.content != expected {
            return Err("文件已变化，保存未覆盖磁盘内容".into());
        }
        std::fs::rename(&temp, &target).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}
#[tauri::command]
pub async fn panel_save_markdown(
    path: String,
    expected: String,
    contents: String,
    force: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save_markdown(&path, &expected, &contents, force))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn panel_preview(path: String) -> Result<Preview, String> {
    tauri::async_runtime::spawn_blocking(move || read_preview(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Default)]
pub struct PanelWatchers(Mutex<HashMap<u64, RecommendedWatcher>>);
impl PanelWatchers {
    #[cfg(aaw_navigation)]
    pub(crate) fn count(&self) -> usize {
        self.0.lock().unwrap().len()
    }

    pub fn clear(&self) {
        if let Ok(mut watchers) = self.0.lock() {
            watchers.clear();
            #[cfg(aaw_navigation)]
            crate::live_navigation::watch_end(None);
        }
    }
}
static NEXT_WATCH: AtomicU64 = AtomicU64::new(1);
#[derive(Deserialize)]
pub struct WatchPath {
    path: String,
    recursive: bool,
}
#[derive(Clone, Serialize)]
pub struct WatchEvent {
    id: u64,
    error: Option<String>,
}

#[tauri::command]
pub fn panel_watch(
    app: tauri::AppHandle,
    state: tauri::State<PanelWatchers>,
    paths: Vec<WatchPath>,
) -> Result<u64, String> {
    if paths.is_empty() || paths.len() > 256 {
        return Err("监听目录数量必须在 1～256 之间".into());
    }
    let id = NEXT_WATCH.fetch_add(1, Ordering::Relaxed);
    let mut last_emit: Option<std::time::Instant> = None;
    let mut watcher =
        notify::recommended_watcher(move |event: notify::Result<notify::Event>| match event {
            Ok(event) if !matches!(event.kind, notify::EventKind::Access(_)) => {
                #[cfg(aaw_navigation)]
                crate::live_navigation::changed(if event.need_rescan() {
                    &[]
                } else {
                    &event.paths
                });
                if last_emit
                    .is_none_or(|time| time.elapsed() >= std::time::Duration::from_millis(80))
                {
                    last_emit = Some(std::time::Instant::now());
                    let _ = app.emit("aaw://panel-files-changed", WatchEvent { id, error: None });
                }
            }
            Err(error) => {
                #[cfg(aaw_navigation)]
                {
                    crate::live_navigation::watch_end(Some(id));
                    crate::live_navigation::changed(&[]);
                }
                let _ = app.emit(
                    "aaw://panel-files-changed",
                    WatchEvent {
                        id,
                        error: Some(error.to_string()),
                    },
                );
            }
            _ => {}
        })
        .map_err(|e| e.to_string())?;
    #[cfg(aaw_navigation)]
    let mut recursive = Vec::new();
    for target in paths {
        let path = absolute(&target.path)?;
        watcher
            .watch(
                &path,
                if target.recursive {
                    RecursiveMode::Recursive
                } else {
                    RecursiveMode::NonRecursive
                },
            )
            .map_err(|e| format!("监听 {} 失败：{e}", path.display()))?;
        #[cfg(aaw_navigation)]
        if target.recursive {
            recursive.push(path)
        }
    }
    let mut registered = state.0.lock().map_err(|e| e.to_string())?;
    registered.insert(id, watcher);
    #[cfg(aaw_navigation)]
    for path in recursive {
        crate::live_navigation::watch_start(&path, id);
    }
    Ok(id)
}

#[tauri::command]
pub fn panel_unwatch(state: tauri::State<PanelWatchers>, id: u64) -> Result<(), String> {
    let mut registered = state.0.lock().map_err(|e| e.to_string())?;
    #[cfg(aaw_navigation)]
    crate::live_navigation::watch_end(Some(id));
    registered.remove(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directory_pages_reject_replacement_at_the_same_canonical_path() {
        let base = tempfile::tempdir().unwrap();
        let dir = base.path().join("active");
        let path = dir.to_str().unwrap();
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("First.java"), "").unwrap();
        std::fs::write(dir.join("Tail.java"), "").unwrap();
        let reader = DirectoryReader::open(path).unwrap();
        assert!(reader.page(path, 1).unwrap().1);
        let original = absolute(path).unwrap();
        match std::fs::rename(&dir, base.path().join("old")) {
            Ok(()) => {}
            // Some Windows filesystems exclude renames while FindFirstFile is open.
            #[cfg(windows)]
            Err(e) if e.raw_os_error() == Some(32) => return,
            Err(e) => panic!("{e}"),
        }
        std::fs::create_dir(&dir).unwrap();
        assert_eq!(absolute(path).unwrap(), original);
        assert!(reader.page(path, 1).is_err());
    }

    #[test]
    fn directory_pages_keep_the_tail_previewable_and_reject_a_changed_root() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().to_str().unwrap();
        for i in 0..10_001 {
            std::fs::write(temp.path().join(format!("S{i:05}.java")), "class Source {}").unwrap();
        }
        let reader = DirectoryReader::open(path).unwrap();
        let mut names = std::collections::BTreeSet::new();
        let mut last = String::new();
        loop {
            let (entries, more) = reader.page(path, DIRECTORY_PAGE).unwrap();
            assert!(entries.len() <= DIRECTORY_PAGE);
            for e in entries {
                assert!(names.insert(e.name));
                last = e.path;
            }
            if !more {
                break;
            }
        }
        assert_eq!(names.len(), 10_001);
        assert!(names.contains("S10000.java"));
        assert_eq!(read_preview(&last).unwrap().content, "class Source {}");
        let other = tempfile::tempdir().unwrap();
        assert!(reader.page(other.path().to_str().unwrap(), DIRECTORY_PAGE).is_err());
    }

    #[test]
    fn file_manager_opens_only_directories_and_reveals_both_files_and_directories() {
        let root = std::env::temp_dir().join(format!("aaw-file-manager-{}", std::process::id()));
        let directory = root.join("中文 项目");
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("测试 文件.txt");
        std::fs::write(&file, "内容").unwrap();
        for action in [FileManagerAction::OpenDirectory, FileManagerAction::Reveal] {
            let target = file_manager_target(directory.to_str().unwrap(), action).unwrap();
            assert_eq!(
                target,
                PathBuf::from(display_path(&std::path::absolute(&directory).unwrap()))
            );
        }
        let target =
            file_manager_target(file.to_str().unwrap(), FileManagerAction::Reveal).unwrap();
        assert!(target.is_file());
        assert!(
            file_manager_target(file.to_str().unwrap(), FileManagerAction::OpenDirectory)
                .unwrap_err()
                .contains("只能")
        );
        assert!(
            file_manager_target(
                root.join("missing").to_str().unwrap(),
                FileManagerAction::Reveal
            )
            .is_err()
        );
        for invalid in ["relative/file.txt", "https://example.test", ""] {
            assert!(file_manager_target(invalid, FileManagerAction::Reveal).is_err());
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let forward = file.to_string_lossy().replace('\\', "/");
            let extended = file.canonicalize().unwrap();
            assert_eq!(
                file_manager_target(&forward, FileManagerAction::Reveal).unwrap(),
                target
            );
            let from_extended =
                file_manager_target(extended.to_str().unwrap(), FileManagerAction::Reveal).unwrap();
            assert_eq!(from_extended, PathBuf::from(display_path(&extended)));
            // 临时目录可能使用 RUNNER~1 等短路径；规范化后按文件身份比较。
            assert_eq!(
                from_extended.canonicalize().unwrap(),
                target.canonicalize().unwrap()
            );
            assert_eq!(
                display_path(Path::new(r"\\?\UNC\server\share\中文 文件.txt")),
                r"\\server\share\中文 文件.txt"
            );
            let link = root.join("项目联接");
            let status = std::process::Command::new("cmd.exe")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(&link)
                .arg(&directory)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(0x0800_0000)
                .status()
                .unwrap();
            assert!(status.success());
            assert_eq!(
                file_manager_target(link.to_str().unwrap(), FileManagerAction::Reveal).unwrap(),
                link
            );
            std::fs::remove_dir(&link).unwrap();
        }
        assert!(serde_json::from_str::<FileManagerAction>("\"file\"").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn system_document_open_requires_a_supported_regular_file() {
        let root = tempfile::tempdir().unwrap();
        for ext in ["docx", "XLSX", "pptx", "pdf", "exe", "lnk"] {
            let path = root.path().join(format!("报告.{ext}"));
            std::fs::write(&path, b"sample").unwrap();
            let result =
                file_manager_target(path.to_str().unwrap(), FileManagerAction::OpenDocument);
            assert_eq!(result.is_ok(), !matches!(ext, "exe" | "lnk"));
        }
        let directory = root.path().join("directory.pdf");
        std::fs::create_dir(&directory).unwrap();
        assert!(
            file_manager_target(directory.to_str().unwrap(), FileManagerAction::OpenDocument)
                .is_err()
        );
    }

    #[test]
    fn markdown_save_checks_conflicts_and_keeps_utf8_bytes() {
        let root = std::env::temp_dir().join(format!("aaw-md-save-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("document.md");
        std::fs::write(&path, "\u{feff}原文\r\n").unwrap();
        let name = path.to_str().unwrap();
        assert!(
            save_markdown(name, "旧版本", "错误覆盖", false)
                .unwrap_err()
                .contains("文件已变化")
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "\u{feff}原文\r\n");
        save_markdown(name, "\u{feff}原文\r\n", "\u{feff}新文\r\n", false).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "\u{feff}新文\r\n");
        save_markdown(name, "旧版本", "明确覆盖\n", true).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "明确覆盖\n");
        assert!(save_markdown(name, "明确覆盖\n", &"x".repeat(256 * 1024 + 1), false).is_err());
        let bad = root.join("not-markdown.txt");
        std::fs::write(&bad, "original").unwrap();
        assert!(save_markdown(bad.to_str().unwrap(), "original", "changed", false).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn preview_is_bounded_and_rejects_binary() {
        let root = std::env::temp_dir().join(format!("aaw-preview-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("sample.txt");
        std::fs::write(&path, "你好\n").unwrap();
        assert_eq!(
            read_preview(path.to_str().unwrap()).unwrap().content,
            "你好\n"
        );
        std::fs::write(&path, vec![b'a'; 256 * 1024 + 1]).unwrap();
        assert!(
            read_preview(path.to_str().unwrap())
                .unwrap_err()
                .contains("上限")
        );
        std::fs::write(&path, [0u8, 1]).unwrap();
        assert!(read_preview(path.to_str().unwrap()).is_err());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
