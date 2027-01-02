use crate::ops_service::OpsHost;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tauri::Manager;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Default)]
pub struct PresentationHost(Mutex<HashMap<EditorKey, Editor>>);

#[derive(Clone, Eq, Hash, PartialEq)]
enum EditorKey {
    Local(PathBuf),
    Remote { connection_id: String, path: String },
}

enum EditorSource {
    Local { path: PathBuf, create: bool },
    Remote { filename: String, bytes: Vec<u8> },
}

struct Editor {
    child: Child,
    session: tempfile::TempDir,
    executable: PathBuf,
    url: String,
    read_only: bool,
    leases: HashSet<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorHandle {
    url: String,
    lease: String,
    read_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    executable: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_file: Option<PathBuf>,
}

impl Editor {
    fn lease(&mut self) -> Result<EditorHandle, String> {
        let lease = Uuid::new_v4().to_string();
        let session_file =
            (!self.read_only).then(|| self.session.path().join(format!("turn-{lease}.json")));
        if let Some(path) = &session_file {
            let url = tauri::Url::parse(&self.url).map_err(|error| error.to_string())?;
            let port = url.port().ok_or("PPTX 工作进程地址缺少端口")?;
            std::fs::write(
                path,
                serde_json::json!({
                    "addr": format!("127.0.0.1:{port}"),
                    "token": lease,
                })
                .to_string(),
            )
            .map_err(|error| error.to_string())?;
        }
        self.leases.insert(lease.clone());
        Ok(EditorHandle {
            url: self.url.clone(),
            lease,
            read_only: self.read_only,
            executable: (!self.read_only).then(|| self.executable.clone()),
            session_file,
        })
    }
}

fn dev_directory(root: &Path) -> Result<PathBuf, String> {
    match std::fs::read_to_string(root.join("current")) {
        Ok(id) if id.len() == 64 && id.bytes().all(|c| c.is_ascii_hexdigit()) => Ok(root.join(id)),
        Ok(_) => Err("PPTX 开发构建标识无效，请重新构建".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(root.to_owned()),
        Err(e) => Err(e.to_string()),
    }
}

fn executable(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let name = if cfg!(windows) {
        "aaw-slides.exe"
    } else {
        "aaw-slides"
    };
    let dir = if cfg!(debug_assertions) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../prototypes/presentation/target/desktop-dist");
        dev_directory(&root)?
    } else {
        app.path()
            .resource_dir()
            .map_err(|error| error.to_string())?
            .join("presentation")
    };
    let executable = dir.join(name);
    if executable.is_file() {
        Ok(executable)
    } else {
        Err("PPTX 编辑器资源缺失，请重新构建或修复安装".into())
    }
}

fn is_pptx(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("pptx"))
}

#[tauri::command]
pub async fn presentation_open(
    webview: tauri::Webview,
    host: tauri::State<'_, PresentationHost>,
    path: PathBuf,
    create_draft: Option<bool>,
) -> Result<EditorHandle, String> {
    if webview.label() != "main" || !path.is_absolute() || !is_pptx(&path) {
        return Err("请选择本机 PPTX 文件".into());
    }
    let create = create_draft.unwrap_or(false);
    let exists = path.try_exists().map_err(|e| e.to_string())?;
    if create && exists {
        return Err("新建目标已存在，请改用另一个文件名".into());
    }
    let path = if !exists {
        let name = path.file_name().ok_or("缺少新建文件名")?;
        let parent = tokio::fs::canonicalize(path.parent().ok_or("缺少新建目录")?)
            .await
            .map_err(|e| e.to_string())?;
        parent.join(name)
    } else {
        let path = tokio::fs::canonicalize(path)
            .await
            .map_err(|e| e.to_string())?;
        if !is_pptx(&path) || !path.is_file() {
            return Err("请选择本机 PPTX 文件".into());
        }
        path
    };
    let key = EditorKey::Local(path.clone());
    if !create && !exists {
        return existing_editor(&mut *host.0.lock().await, &key)?
            .ok_or_else(|| "找不到本机 PPTX 文件".into());
    }
    open_editor(&webview, &host, key, EditorSource::Local { path, create }).await
}

const MAX_REMOTE_PPTX_BYTES: usize = 32 * 1024 * 1024;

#[tauri::command]
pub async fn presentation_open_remote(
    webview: tauri::Webview,
    host: tauri::State<'_, PresentationHost>,
    ops: tauri::State<'_, OpsHost>,
    generation: u64,
    connection_id: String,
    remote_path: String,
) -> Result<EditorHandle, String> {
    let filename = remote_path.rsplit('/').next().unwrap_or_default();
    if webview.label() != "main" || !remote_path.starts_with('/') || !is_pptx(Path::new(filename)) {
        return Err("请选择远程 PPTX 文件".into());
    }
    let key = EditorKey::Remote {
        connection_id: connection_id.clone(),
        path: remote_path.clone(),
    };
    if let Some(handle) = existing_editor(&mut *host.0.lock().await, &key)? {
        return Ok(handle);
    }
    let data = ops
        .request_native(
            generation,
            "project/fs-binary",
            serde_json::json!({
                "connectionId": connection_id,
                "path": remote_path,
                "maxBytes": MAX_REMOTE_PPTX_BYTES,
            }),
        )
        .await?;
    let count = data["bytes"]
        .as_u64()
        .and_then(|v| usize::try_from(v).ok())
        .filter(|&count| (1..=MAX_REMOTE_PPTX_BYTES).contains(&count))
        .ok_or("远程 PPTX 大小无效")?;
    let encoded = data["base64"]
        .as_str()
        .filter(|value| value.len() == count.div_ceil(3) * 4)
        .ok_or("远程 PPTX 下载不完整")?;
    let bytes = STANDARD.decode(encoded).map_err(|_| "远程 PPTX 数据无效")?;
    if bytes.len() != count {
        return Err("远程 PPTX 下载不完整".into());
    }
    open_editor(
        &webview,
        &host,
        key,
        EditorSource::Remote {
            filename: filename.to_owned(),
            bytes,
        },
    )
    .await
}

fn existing_editor(
    editors: &mut HashMap<EditorKey, Editor>,
    key: &EditorKey,
) -> Result<Option<EditorHandle>, String> {
    if let Some(editor) = editors.get_mut(key) {
        if editor
            .child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_none()
        {
            return editor.lease().map(Some);
        }
    }
    Ok(None)
}

async fn open_editor(
    webview: &tauri::Webview,
    host: &PresentationHost,
    key: EditorKey,
    source: EditorSource,
) -> Result<EditorHandle, String> {
    let origin = webview.url().map_err(|e| e.to_string())?;
    let origin = format!(
        "{}://{}{}",
        origin.scheme(),
        origin.host_str().ok_or("Desktop 窗口来源无效")?,
        origin
            .port()
            .map_or_else(String::new, |port| format!(":{port}"))
    );
    let mut editors = host.0.lock().await;
    if let Some(handle) = existing_editor(&mut editors, &key)? {
        return Ok(handle);
    }
    let executable = executable(webview.app_handle())?;
    let session = tempfile::Builder::new()
        .prefix("aaw-presentation-")
        .tempdir()
        .map_err(|e| e.to_string())?;
    let (path, remote_filename, create) = match source {
        EditorSource::Local { path, create } => (path, None, create),
        EditorSource::Remote { filename, bytes } => {
            let path = session.path().join("remote.pptx");
            tokio::fs::write(&path, bytes)
                .await
                .map_err(|e| e.to_string())?;
            (path, Some(filename), false)
        }
    };
    let stderr =
        std::fs::File::create(session.path().join("editor.log")).map_err(|e| e.to_string())?;
    let mut command = Command::new(&executable);
    command
        .arg(if create { "create" } else { "serve" })
        .arg(&path)
        .arg("--session")
        .arg(session.path().join("session.json"))
        .arg("--desktop-origin")
        .arg(origin)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr)
        .kill_on_drop(true);
    if let Some(filename) = &remote_filename {
        command
            .arg("--read-only")
            .arg("--display-name")
            .arg(filename);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().ok_or("PPTX 编辑器无法返回本地地址")?;
    let line = tokio::time::timeout(
        Duration::from_secs(30),
        BufReader::new(stdout).lines().next_line(),
    )
    .await
    .map_err(|_| "PPTX 编辑器启动超时")?
    .map_err(|e| e.to_string())?;
    let Some(url) = line else {
        let error = std::fs::read_to_string(session.path().join("editor.log")).unwrap_or_default();
        return Err(format!("PPTX 编辑器启动失败。{}", error.trim()));
    };
    let address = tauri::Url::parse(&url).map_err(|_| "PPTX 编辑器返回了无效地址")?;
    if address.scheme() != "http"
        || address.host_str() != Some("127.0.0.1")
        || address.port().is_none()
        || address.path() != "/"
        || !address
            .fragment()
            .is_some_and(|token| Uuid::parse_str(token).is_ok())
    {
        return Err("PPTX 编辑器返回了无效地址".into());
    }
    let mut editor = Editor {
        child,
        session,
        executable,
        url,
        read_only: remote_filename.is_some(),
        leases: HashSet::new(),
    };
    let handle = editor.lease()?;
    editors.insert(key, editor);
    Ok(handle)
}

#[tauri::command]
pub async fn presentation_release(
    host: tauri::State<'_, PresentationHost>,
    lease: String,
) -> Result<(), String> {
    let mut editors = host.0.lock().await;
    let Some((path, editor)) = editors
        .iter_mut()
        .find(|(_, editor)| editor.leases.contains(&lease))
    else {
        return Ok(());
    };
    if !editor.read_only {
        let descriptor = editor.session.path().join(format!("turn-{lease}.json"));
        match std::fs::remove_file(descriptor) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    editor.leases.remove(&lease);
    if editor.leases.is_empty() {
        let path = path.clone();
        if let Some(mut editor) = editors.remove(&path) {
            drop(editor.child.stdin.take());
            let _ = tokio::time::timeout(Duration::from_secs(2), editor.child.wait()).await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_build_reuses_one_directory_until_the_next_publication() {
        let stage = tempfile::tempdir().unwrap();
        let root = stage.path();
        let pointer = root.join("current");
        assert_eq!(dev_directory(root).unwrap(), root);
        let first = "a".repeat(64);
        std::fs::write(&pointer, &first).unwrap();
        let active = dev_directory(root).unwrap();
        assert_eq!(active, root.join(&first));
        assert_eq!(dev_directory(root).unwrap(), active);
        let next = "b".repeat(64);
        std::fs::write(&pointer, &next).unwrap();
        assert_eq!(dev_directory(root).unwrap(), root.join(next));
        assert_eq!(active, root.join(first));
        for invalid in ["", "../old", &"g".repeat(64)] {
            std::fs::write(&pointer, invalid).unwrap();
            assert!(dev_directory(root).is_err());
        }
    }
}
