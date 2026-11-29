use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::Manager;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

const FILE_LIMIT: usize = 32 * 1024 * 1024;
const SNAPSHOT_LIMIT: usize = 128 * 1024 * 1024;
static WRITES: Mutex<()> = Mutex::new(());

fn format(path: &str) -> Result<&str, String> {
    Path::new(path)
        .extension()
        .and_then(|part| part.to_str())
        .filter(|part| {
            ["docx", "xlsx", "pptx", "pdf"]
                .iter()
                .any(|ext| part.eq_ignore_ascii_case(ext))
        })
        .ok_or_else(|| "不支持的 Office 文件格式".into())
}

fn read(path: &Path, limit: usize) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    let file = std::fs::File::open(path)?;
    file.take(limit as u64 + 1).read_to_end(&mut data)?;
    if data.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "文件超过 Office 本机处理上限",
        ));
    }
    Ok(data)
}

fn revision(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn runtime(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../office-runtime");
        if node_path(&folder).is_file() {
            return Ok(folder);
        }
    }
    app.path()
        .resource_dir()
        .map(|path| path.join("office-runtime"))
        .map_err(|error| error.to_string())
}

fn node_path(root: &Path) -> PathBuf {
    root.join("node_modules/node/bin")
        .join(if cfg!(windows) { "node.exe" } else { "node" })
}

async fn collect(mut stream: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    (&mut stream)
        .take(limit as u64 + 1)
        .read_to_end(&mut output)
        .await
        .map_err(|error| error.to_string())?;
    if output.len() > limit {
        return Err("Office 转换结果超过处理上限".into());
    }
    Ok(output)
}

async fn exchange(app: &tauri::AppHandle, request: Value) -> Result<Value, String> {
    let root = runtime(app)?;
    let mut command = tokio::process::Command::new(node_path(&root));
    command
        .arg(root.join("exchange.mjs"))
        .current_dir(&root)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|error| format!("本机 Office 转换运行时不可用：{error}"))?;
    let mut stdin = child.stdin.take().ok_or("无法打开 Office 转换输入")?;
    let stdout = child.stdout.take().ok_or("无法打开 Office 转换输出")?;
    let stderr = child.stderr.take().ok_or("无法打开 Office 转换错误输出")?;
    let message = serde_json::to_vec(&request).map_err(|error| error.to_string())?;
    let source_size = request["sourceBytes"].as_str().map_or(0, str::len);
    if message.len() > SNAPSHOT_LIMIT + source_size {
        return Err("Office 草稿超过转换上限".into());
    }
    let (_, (status, output, errors)) = tokio::time::timeout(Duration::from_secs(90), async {
        tokio::try_join!(
            async move {
                stdin
                    .write_all(&message)
                    .await
                    .map_err(|error| error.to_string())?;
                drop(stdin);
                Ok(())
            },
            async {
                tokio::try_join!(
                    async { child.wait().await.map_err(|error| error.to_string()) },
                    collect(stdout, SNAPSHOT_LIMIT),
                    collect(stderr, 128 * 1024),
                )
            }
        )
    })
    .await
    .map_err(|_| "Office 转换超时".to_string())??;
    if !status.success() {
        return Err(format!(
            "Office 转换进程异常退出：{}",
            String::from_utf8_lossy(&errors)
                .chars()
                .take(400)
                .collect::<String>()
        ));
    }
    let result: Value =
        serde_json::from_slice(&output).map_err(|error| format!("Office 转换响应无效：{error}"))?;
    if let Some(error) = result["error"].as_str() {
        return Err(error.to_owned());
    }
    Ok(result)
}

fn decode_bytes(encoded: &str) -> Result<Vec<u8>, String> {
    if encoded.len() > FILE_LIMIT.div_ceil(3) * 4 {
        return Err("Office 文件超过 32 MiB".into());
    }
    let data = STANDARD
        .decode(encoded)
        .map_err(|_| "无效的 Office 文件数据")?;
    if data.len() > FILE_LIMIT {
        return Err("Office 文件超过 32 MiB".into());
    }
    Ok(data)
}

#[tauri::command]
pub(crate) async fn office_import(
    app: tauri::AppHandle,
    path: String,
    remote_bytes: Option<String>,
) -> Result<Value, String> {
    let kind = format(&path)?.to_ascii_lowercase();
    let name = path.rsplit(['/', '\\']).next().unwrap_or(&path).to_owned();
    let input = tauri::async_runtime::spawn_blocking(move || match remote_bytes {
        Some(encoded) => decode_bytes(&encoded),
        None => read(Path::new(&path), FILE_LIMIT).map_err(|error| error.to_string()),
    })
    .await
    .map_err(|error| error.to_string())??;
    let mut result = exchange(
        &app,
        json!({
            "action": "import", "format": kind, "name": name, "bytes": STANDARD.encode(&input),
        }),
    )
    .await?;
    result["revision"] = json!(revision(&input));
    Ok(result)
}

fn commit_file(path: &Path, expected: Option<&str>, bytes: &[u8]) -> Result<bool, String> {
    let _guard = WRITES.lock().map_err(|error| error.to_string())?;
    let parent = path.parent().ok_or("无效的文档位置")?;
    let mut staging = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    staging
        .write_all(bytes)
        .map_err(|error| error.to_string())?;
    staging
        .as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    match expected {
        Some(expected) => {
            let Ok(metadata) = std::fs::symlink_metadata(path) else {
                return Ok(false);
            };
            if !metadata.is_file()
                || metadata.file_type().is_symlink()
                || revision(&read(path, FILE_LIMIT).map_err(|error| error.to_string())?) != expected
            {
                return Ok(false);
            }
            staging
                .as_file()
                .set_permissions(metadata.permissions())
                .map_err(|error| error.to_string())?;
            staging.persist(path).map_err(|error| error.to_string())?;
        }
        None => match staging.persist_noclobber(path) {
            Ok(_) => {}
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                return Ok(false);
            }
            Err(error) => return Err(error.to_string()),
        },
    }
    Ok(true)
}

#[tauri::command]
pub(crate) async fn office_export(
    app: tauri::AppHandle,
    source: String,
    destination: String,
    expected: Option<String>,
    snapshot: Value,
) -> Result<Value, String> {
    let kind = format(&source)?.to_ascii_lowercase();
    if !format(&destination)?.eq_ignore_ascii_case(&kind) || (kind == "pdf" && expected.is_some()) {
        return Err("请另存为相同格式的文件".into());
    }
    let source_bytes = if kind == "docx" {
        tauri::async_runtime::spawn_blocking(move || match read(Path::new(&source), FILE_LIMIT) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        })
        .await
        .map_err(|error| error.to_string())??
    } else {
        None
    };
    if kind == "docx"
        && expected.as_deref().is_some_and(|expected| {
            source_bytes
                .as_ref()
                .is_none_or(|bytes| revision(bytes) != expected)
        })
    {
        return Ok(json!({ "kind": "conflict" }));
    }
    let mut result = exchange(
        &app,
        json!({
            "action": "export", "format": kind, "snapshot": snapshot,
            "sourceBytes": source_bytes.map(|bytes| STANDARD.encode(bytes)),
        }),
    )
    .await?;
    if result["kind"] != "exported" {
        return Ok(result);
    }
    let bytes = decode_bytes(
        result["bytes"]
            .take()
            .as_str()
            .ok_or("Office 转换未返回文件")?,
    )?;
    let path = PathBuf::from(destination);
    tauri::async_runtime::spawn_blocking(move || {
        if !commit_file(&path, expected.as_deref(), &bytes)? {
            return Ok(json!({ "kind": "conflict" }));
        }
        Ok(json!({ "kind": "saved", "revision": revision(&bytes) }))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn draft_path(app: &tauri::AppHandle, key: &str) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|dir| {
            dir.join("office-drafts")
                .join(format!("{}.json", revision(key.as_bytes())))
        })
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn office_draft(
    app: tauri::AppHandle,
    key: String,
    action: String,
    data: Option<String>,
) -> Result<Option<String>, String> {
    let path = draft_path(&app, &key)?;
    tauri::async_runtime::spawn_blocking(move || {
        match action.as_str() {
            "read" => {
                if !path.is_file() {
                    return Ok(None);
                }
                return String::from_utf8(
                    read(&path, SNAPSHOT_LIMIT).map_err(|error| error.to_string())?,
                )
                .map(Some)
                .map_err(|error| error.to_string());
            }
            "save" => {
                let data = data.ok_or("缺少 Office 草稿")?;
                if data.len() > SNAPSHOT_LIMIT {
                    return Err("Office 草稿超过保存上限".into());
                }
                let parent = path.parent().ok_or("Office 草稿目录不可用")?;
                std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                let mut staging =
                    tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
                staging
                    .write_all(data.as_bytes())
                    .map_err(|error| error.to_string())?;
                staging
                    .as_file()
                    .sync_all()
                    .map_err(|error| error.to_string())?;
                staging.persist(path).map_err(|error| error.to_string())?;
            }
            "discard" => match std::fs::remove_file(path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            },
            _ => return Err("无效的 Office 草稿操作".into()),
        }
        Ok(None)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn office_write_checks_the_original_and_never_replaces_another_copy() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("report.docx");
        std::fs::write(&path, b"external").unwrap();
        assert!(!commit_file(&path, Some(&revision(b"old")), b"edit").unwrap());
        assert!(!commit_file(&path, None, b"copy").unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"external");
        assert!(commit_file(&path, Some(&revision(b"external")), b"edit").unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"edit");
    }
}
