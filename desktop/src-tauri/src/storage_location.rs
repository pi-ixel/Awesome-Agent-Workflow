use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

use crate::storage_preferences::{read_record, write_record};

#[derive(Default, Clone, Serialize, Deserialize)]
struct Location {
    active: Option<PathBuf>,
    pending: Option<Pending>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tool_paths_from: Option<PathBuf>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Pending {
    target: PathBuf,
    revision: String,
}

struct StorageLocation {
    default: PathBuf,
    control: PathBuf,
    state: Mutex<Location>,
    error: Mutex<Option<String>>,
    _lock: File,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageLocationStatus {
    current_path: String,
    pending_path: Option<String>,
    migration_error: Option<String>,
}

impl Location {
    fn normalize(&mut self) -> bool {
        let mut changed = false;
        for slot in [&mut self.active, &mut self.tool_paths_from] {
            if let Some(path) = slot {
                let normalized = strip_verbatim_prefix(path);
                if normalized != *path {
                    *path = normalized;
                    changed = true;
                }
            }
        }
        if let Some(pending) = &mut self.pending {
            let normalized = strip_verbatim_prefix(&pending.target);
            if normalized != pending.target {
                pending.target = normalized;
                changed = true;
            }
        }
        changed
    }
}

/// 去掉 Windows `std::fs::canonicalize()` 产生的 `\\?\` / `\\?\UNC\` 扩展前缀。
/// PowerShell 5.1（`-File`）和 `explorer.exe` 等系统工具拒绝 `\\?\` 路径；
/// 仅剥离标准盘符与 UNC 路径，保留 `\\?\Volume{...}` 等设备路径避免退化为相对路径。
pub(crate) fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let Some(raw) = path.to_str() else {
        return path.to_path_buf();
    };
    if raw.len() >= 8 && raw[..8].eq_ignore_ascii_case(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", &raw[8..]));
    }
    if let Some(local) = raw.strip_prefix(r"\\?\") {
        let bytes = local.as_bytes();
        if bytes.len() >= 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes.len() == 2 || bytes[2] == b'\\' || bytes[2] == b'/')
        {
            return PathBuf::from(local);
        }
    }
    path.to_path_buf()
}

fn text(path: &Path) -> String {
    strip_verbatim_prefix(path).to_string_lossy().into_owned()
}

fn revision() -> String {
    format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    )
}

impl StorageLocation {
    fn status(&self, state: &Location) -> StorageLocationStatus {
        StorageLocationStatus {
            current_path: text(state.active.as_deref().unwrap_or(&self.default)),
            pending_path: state.pending.as_ref().map(|pending| text(&pending.target)),
            migration_error: self.error.lock().unwrap().clone(),
        }
    }
}

pub fn initialize(app: &AppHandle) -> Result<(), String> {
    let default = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(default.join("runtime/locks")).map_err(|e| e.to_string())?;
    let control = default.join("storage-location.json");
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(default.join("runtime/locks/storage-location.lock"))
        .map_err(|e| e.to_string())?;
    let mut error = None;
    if lock.try_lock().is_ok() {
        let mut state: Location = read_record(&control)?;
        let finish_tool_paths = |state: &mut Location| -> Result<(), String> {
            if let Some(from) = state.tool_paths_from.clone() {
                let to = state.active.as_deref().unwrap_or(&default);
                crate::tools::location::remap_after_app_move(&from, to)?;
                let mut next = state.clone();
                next.tool_paths_from = None;
                write_record(&control, &next)?;
                *state = next;
            }
            Ok(())
        };
        let result = (|| {
            if state.normalize() {
                write_record(&control, &state)?;
            }
            crate::tools::uninstall::recover_at(state.active.as_deref().unwrap_or(&default))?;
            finish_tool_paths(&mut state)?;
            if let Some(pending) = &state.pending {
                let from = state.active.as_deref().unwrap_or(&default);
                let sources = managed_paths(app, state.active.as_deref(), &default)?;
                migrate(&sources, pending).map_err(|error| error.to_string())?;
                let next = Location {
                    active: Some(strip_verbatim_prefix(&pending.target)),
                    pending: None,
                    tool_paths_from: Some(strip_verbatim_prefix(from)),
                };
                write_record(&control, &next)?;
                state = next;
                finish_tool_paths(&mut state)?;
            }
            Ok::<_, String>(())
        })();
        if let Err(cause) = result {
            error = Some(format!("存储目录迁移失败：{cause}"));
        } else if let Err(cause) = crate::tools::location::absorb_legacy_home(
            state.active.as_deref().unwrap_or(&default),
        ) {
            // 旧版独立工具库并入数据目录。搬不动就不搬：指针还在，工具继续从原位置
            // 可用，下次启动重试。这里只留痕，因为设置页已经不再展示工具位置。
            eprintln!("旧工具库未能并入数据目录，已继续使用原位置：{cause}");
        }
        lock.unlock().map_err(|e| e.to_string())?;
    }
    lock.lock_shared().map_err(|e| e.to_string())?;
    let mut state: Location = read_record(&control)?;
    state.normalize();
    if state.pending.is_some() && error.is_none() {
        error = Some("请退出其他正在运行的 AAW Desktop 实例，再重启应用完成迁移。".into());
    }
    app.manage(StorageLocation {
        default,
        control,
        state: Mutex::new(state),
        error: Mutex::new(error),
        _lock: lock,
    });
    Ok(())
}

fn active_dir(app: &AppHandle) -> Option<PathBuf> {
    app.try_state::<StorageLocation>().and_then(|location| {
        location
            .state
            .lock()
            .unwrap()
            .active
            .as_deref()
            .map(strip_verbatim_prefix)
    })
}

pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    active_dir(app).map_or_else(
        || app.path().app_local_data_dir().map_err(|e| e.to_string()),
        Ok,
    )
}

/// 子进程仅从 Desktop 自身的存储位置记录读取配置根，不接受命令行或项目指定的位置。
pub(crate) fn managed_mcp_data_dir() -> Result<PathBuf, String> {
    let default = dirs::data_local_dir().ok_or("找不到 Desktop 数据目录")?.join("com.aaw.desktop");
    let mut state: Location = read_record(&default.join("storage-location.json"))?;
    state.normalize();
    Ok(strip_verbatim_prefix(&state.active.unwrap_or(default)))
}

pub(crate) fn migration_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(location) = app.try_state::<StorageLocation>() {
        if let Some(message) = location.error.lock().map_err(|e| e.to_string())?.as_ref() {
            return Err(message.clone());
        }
    }
    if let Some(root) = active_dir(app) {
        if !std::fs::metadata(&root)
            .map_err(|e| format!("无法访问数据目录 {} · {e}", root.display()))?
            .is_dir()
        {
            return Err("配置的数据目录不可用".into());
        }
        return Ok(root);
    }
    data_dir(app)
}

pub fn logs_dir(app: &AppHandle) -> Result<PathBuf, String> {
    active_dir(app)
        .map_or_else(
            || app.path().app_log_dir().map_err(|e| e.to_string()),
            |root| Ok(root.join("logs")),
        )
        .map(|root| root.join("diagnostics"))
}

pub fn updates_dir(app: &AppHandle) -> Result<PathBuf, String> {
    active_dir(app)
        .map_or_else(|| app.path().app_cache_dir().map_err(|e| e.to_string()), Ok)
        .map(|root| root.join("updates"))
}

fn managed_paths(
    app: &AppHandle,
    active: Option<&Path>,
    default: &Path,
) -> Result<Vec<(PathBuf, &'static str)>, String> {
    let root = active.unwrap_or(default);
    if active.is_some() && !root.is_dir() {
        return Err("当前存储目录不可访问".into());
    }
    let mut paths = [
        "configuration",
        "session-snapshots",
        "agents",
        "runtime/session-recovery",
        "runtime/session-deletions",
        "runtime/turn-workspaces",
        "runtime/workspace-baselines",
        "migration",
        "turn-workspaces",
        "session-recovery",
        "session-deletions",
        "conversation",
        "browser-restore",
        "guide",
        "launcher-settings.json",
        "statistics",
        "trash",
        "storage-thresholds.json",
        "supervisor-ledger",
        "agent-cli",
    ]
    .into_iter()
    .map(|name| (root.join(name), name))
    .collect::<Vec<_>>();
    let (logs, cache) = match active {
        Some(root) => (root.join("logs"), root.to_path_buf()),
        None => (
            app.path().app_log_dir().map_err(|e| e.to_string())?,
            app.path().app_cache_dir().map_err(|e| e.to_string())?,
        ),
    };
    paths.push((logs.join("diagnostics"), "logs/diagnostics"));
    paths.push((cache.join("updates"), "updates"));
    // 共用数据根下的默认工具及旧版目录始终复制。外置工具目录由独立位置指针继续引用。
    paths.push((root.join("tools"), "tools"));
    paths.push((root.join(crate::tools::location::DEFAULT_VERSIONS), crate::tools::location::DEFAULT_VERSIONS));
    Ok(paths)
}

fn file_hash(path: &Path) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hash)?;
    Ok(hash.finalize().into())
}

/// 逐文件 SHA-256 核验的复制。工具模块的目录/数据迁移（`tools/location.rs`）
/// 也走这一条：两边对"拷贝完成"的定义必须一致——每个字节都验过。
pub(crate) fn copy_verified(source: &Path, target: &Path) -> io::Result<()> {
    let kind = fs::symlink_metadata(source)?.file_type();
    if kind.is_dir() {
        fs::create_dir_all(target)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_verified(&entry.path(), &target.join(entry.file_name()))?;
        }
    } else if kind.is_file() {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)?;
        io::copy(&mut File::open(source)?, &mut file)?;
        file.sync_all()?;
        if file_hash(source)? != file_hash(target)? {
            return Err(io::Error::other(format!("文件核验失败：{}", text(source))));
        }
    } else {
        return Err(io::Error::other(format!(
            "无法迁移链接或特殊文件：{}",
            text(source)
        )));
    }
    Ok(())
}

const MARKER: &str = ".aaw-storage-migration";

pub(crate) fn same_data(source: &Path, target: &Path) -> io::Result<bool> {
    let source_kind = match fs::symlink_metadata(source) {
        Ok(metadata) => metadata.file_type(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(!target.try_exists()?),
        Err(error) => return Err(error),
    };
    let target_kind = match fs::symlink_metadata(target) {
        Ok(metadata) => metadata.file_type(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    if let Ok(link) = fs::read_link(source) {
        return Ok(fs::read_link(target).is_ok_and(|other| other == link));
    }
    if fs::read_link(target).is_ok() {
        return Ok(false);
    }
    if source_kind.is_dir() && target_kind.is_dir() {
        let entries = fs::read_dir(source)?.collect::<io::Result<Vec<_>>>()?;
        if entries.len() != fs::read_dir(target)?.collect::<io::Result<Vec<_>>>()?.len() {
            return Ok(false);
        }
        for entry in entries {
            if !same_data(&entry.path(), &target.join(entry.file_name()))? {
                return Ok(false);
            }
        }
        return Ok(true);
    }
    Ok(source_kind.is_file() && target_kind.is_file() && file_hash(source)? == file_hash(target)?)
}

fn migrate(sources: &[(PathBuf, &'static str)], pending: &Pending) -> io::Result<()> {
    migrate_with_copy(sources, pending, copy_verified)
}

fn migrate_with_copy(
    sources: &[(PathBuf, &'static str)],
    pending: &Pending,
    copy: impl Fn(&Path, &Path) -> io::Result<()>,
) -> io::Result<()> {
    match fs::symlink_metadata(&pending.target) {
        Ok(metadata) => {
            if metadata.is_dir()
                && fs::read_to_string(pending.target.join(MARKER))
                    .ok()
                    .as_deref()
                    == Some(&pending.revision)
            {
                for (source, name) in sources {
                    if !same_data(source, &pending.target.join(name))? {
                        return Err(io::Error::other(
                            "上次迁移后源数据已变化，请重新选择存储路径",
                        ));
                    }
                }
                return Ok(());
            }
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "目标目录已存在，请重新选择存储路径",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let parent = pending
        .target
        .parent()
        .ok_or_else(|| io::Error::other("目标目录没有父目录"))?;
    let canonical_parent = parent.canonicalize()?;
    for (source, _) in sources {
        if source
            .canonicalize()
            .is_ok_and(|root| canonical_parent.starts_with(root))
        {
            return Err(io::Error::other("目标目录位于当前存储目录内"));
        }
    }
    if strip_verbatim_prefix(&canonical_parent) != strip_verbatim_prefix(parent) {
        return Err(io::Error::other("所选目录的位置已改变，请重新选择"));
    }
    let stage = parent.join(format!(".aaw-storage-{}", revision()));
    fs::create_dir(&stage)?;
    let result = (|| {
        for (source, name) in sources {
            match fs::symlink_metadata(source) {
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            }
            let target = stage.join(name);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            if *name == "trash" {
                crate::skill_library::copy_tree(source, &target)?;
                if !same_data(source, &target)? {
                    return Err(io::Error::other("回收站复制校验失败"));
                }
            } else {
                copy(source, &target)?;
            }
        }
        fs::write(stage.join(MARKER), &pending.revision)?;
        if pending.target.try_exists()? {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "目标目录已存在，请重新选择存储路径",
            ));
        }
        fs::rename(&stage, &pending.target)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&stage);
    }
    result
}

#[tauri::command]
pub fn storage_location_read(app: AppHandle) -> Result<StorageLocationStatus, String> {
    let location = app
        .try_state::<StorageLocation>()
        .ok_or("本机存储路径不可用")?;
    let state = location.state.lock().map_err(|e| e.to_string())?;
    Ok(location.status(&state))
}

fn normalize_user_directory(raw: &Path) -> Result<PathBuf, String> {
    let stripped = strip_verbatim_prefix(raw);
    if !stripped.is_absolute() {
        return Err("请输入绝对目录路径".into());
    }
    let mut normalized = PathBuf::new();
    for component in stripped.components() {
        match component {
            std::path::Component::ParentDir => {
                return Err("目录路径不能包含上级目录（..）".into());
            }
            std::path::Component::CurDir => continue,
            std::path::Component::Normal(segment) => {
                let text = segment.to_string_lossy();
                if text.chars().any(|c| {
                    c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')
                }) || text.ends_with(['.', ' '])
                {
                    return Err("目录路径包含无效字符，请检查后重试".into());
                }
                normalized.push(segment);
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    Ok(normalized)
}

fn plan_scheduled_target(
    parent: &Path,
    current_root: &Path,
    managed_roots: &[PathBuf],
    name: &str,
) -> Result<Option<PathBuf>, String> {
    let parent = normalize_user_directory(parent)?;
    let current = current_root
        .canonicalize()
        .map_err(|e| format!("当前存储目录不可访问：{e}"))?;
    let canonical_managed: Vec<PathBuf> = managed_roots
        .iter()
        .filter_map(|path| path.canonicalize().ok())
        .collect();
    if !parent.exists() {
        let Some(existing) = parent.ancestors().find(|candidate| candidate.exists()) else {
            return Err("找不到目标磁盘或上级目录，请检查路径".into());
        };
        if !existing.is_dir() {
            return Err("目标路径与已有文件冲突，请选择其他目录".into());
        }
        let existing_canonical = existing
            .canonicalize()
            .map_err(|e| format!("无法打开所选目录：{e}"))?;
        let suffix = parent.strip_prefix(existing).unwrap_or(Path::new(""));
        let planned = existing_canonical.join(suffix);
        if planned.starts_with(&current)
            || canonical_managed
                .iter()
                .any(|root| planned.starts_with(root))
        {
            return Err("请选择当前数据目录以外的文件夹".into());
        }
        fs::create_dir_all(&parent).map_err(|e| format!("无法创建所选目录：{e}"))?;
    }
    let canonical_parent = parent
        .canonicalize()
        .map_err(|e| format!("无法打开所选目录：{e}"))?;
    if !canonical_parent.is_dir() {
        return Err("请选择一个目录".into());
    }
    if current == canonical_parent || current == canonical_parent.join(name) {
        return Ok(None);
    }
    if canonical_parent.starts_with(&current)
        || canonical_managed
            .iter()
            .any(|root| canonical_parent.starts_with(root))
    {
        return Err("请选择当前数据目录以外的文件夹".into());
    }
    let normalized_parent = strip_verbatim_prefix(&canonical_parent);
    let mut target = normalized_parent.join(name);
    let mut number = 2;
    while target.try_exists().map_err(|e| e.to_string())? {
        target = normalized_parent.join(format!("{name}-{number}"));
        number += 1;
    }
    Ok(Some(target))
}

#[tauri::command]
pub fn storage_location_schedule(
    app: AppHandle,
    parent: Option<String>,
) -> Result<StorageLocationStatus, String> {
    let location = app
        .try_state::<StorageLocation>()
        .ok_or("本机存储路径不可用")?;
    let writer = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(location.default.join("storage-location-write.lock"))
        .map_err(|e| e.to_string())?;
    writer.lock().map_err(|e| e.to_string())?;
    let mut state = location.state.lock().map_err(|e| e.to_string())?;
    let pending = if let Some(parent) = parent {
        let parent = PathBuf::from(parent.trim());
        let root = state.active.as_deref().unwrap_or(&location.default);
        let managed_roots: Vec<PathBuf> =
            managed_paths(&app, state.active.as_deref(), &location.default)?
                .into_iter()
                .map(|(path, _)| path)
                .collect();
        plan_scheduled_target(&parent, root, &managed_roots, &app.config().identifier)?.map(
            |target| Pending {
                target,
                revision: revision(),
            },
        )
    } else {
        None
    };
    let next = Location {
        active: state.active.as_deref().map(strip_verbatim_prefix),
        pending,
        tool_paths_from: state.tool_paths_from.as_deref().map(strip_verbatim_prefix),
    };
    write_record(&location.control, &next)?;
    *state = next;
    *location.error.lock().map_err(|e| e.to_string())? = None;
    Ok(location.status(&state))
}

#[cfg(all(test, windows, feature = "local-navigation"))]
mod isolated_ui;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_verifies_the_copy_and_never_switches_to_a_stale_retry() {
        let root = std::env::temp_dir().join(format!("aaw-location-test-{}", revision()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let source = root.join("original");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("preferences.json"), b"original configuration").unwrap();
        let statistics = root.join("statistics");
        fs::create_dir(&statistics).unwrap();
        let db = rusqlite::Connection::open(statistics.join("usage.sqlite")).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE usage_fixture (tokens INTEGER);
             INSERT INTO usage_fixture VALUES (410);
             CREATE TABLE usage_config (zone TEXT, enabled_at INTEGER);
             INSERT INTO usage_config VALUES ('Asia/Shanghai', 1234);",
        )
        .unwrap();
        drop(db);
        let sources = [
            (source.clone(), "configuration"),
            (statistics.clone(), "statistics"),
        ];
        let pending = Pending {
            target: root.join("new"),
            revision: revision(),
        };

        for kind in [io::ErrorKind::PermissionDenied, io::ErrorKind::StorageFull] {
            let error = migrate_with_copy(&sources, &pending, |source, target| {
                if source == statistics {
                    return Err(io::Error::new(kind, "injected copy failure"));
                }
                copy_verified(source, target)
            })
            .unwrap_err();
            assert_eq!(error.kind(), kind);
            assert!(!pending.target.exists());
            assert!(statistics.join("usage.sqlite").exists());
            assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        }
        migrate(&sources, &pending).unwrap();
        assert_eq!(
            fs::read(pending.target.join("configuration/preferences.json")).unwrap(),
            b"original configuration"
        );
        assert!(source.join("preferences.json").exists());
        let migrated =
            rusqlite::Connection::open(pending.target.join("statistics/usage.sqlite")).unwrap();
        let tokens: i64 = migrated
            .query_row("SELECT tokens FROM usage_fixture", [], |row| row.get(0))
            .unwrap();
        assert_eq!(tokens, 410);
        let config: (String, i64) = migrated
            .query_row("SELECT zone, enabled_at FROM usage_config", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(config, ("Asia/Shanghai".into(), 1234));
        drop(migrated);
        migrate(&sources, &pending).unwrap();

        fs::write(source.join("preferences.json"), b"changed").unwrap();
        assert!(migrate(&sources, &pending).is_err());
        assert_eq!(
            fs::read(pending.target.join("configuration/preferences.json")).unwrap(),
            b"original configuration"
        );
        let migrated =
            rusqlite::Connection::open(pending.target.join("statistics/usage.sqlite")).unwrap();
        migrated
            .execute("INSERT INTO usage_fixture VALUES (60)", [])
            .unwrap();
        assert_eq!(
            migrated
                .query_row("SELECT sum(tokens) FROM usage_fixture", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            470
        );
        let original = rusqlite::Connection::open(statistics.join("usage.sqlite")).unwrap();
        assert_eq!(
            original
                .query_row("SELECT sum(tokens) FROM usage_fixture", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            410
        );
        drop(original);
        drop(migrated);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn strip_verbatim_prefix_handles_drive_unc_and_device_paths() {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\D:\AAW\com.aaw.desktop")),
            PathBuf::from(r"D:\AAW\com.aaw.desktop")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\d:\")),
            PathBuf::from(r"d:\")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\UNC\fileserver\share\aaw")),
            PathBuf::from(r"\\fileserver\share\aaw")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\unc\fileserver\share\aaw")),
            PathBuf::from(r"\\fileserver\share\aaw")
        );
        let volume = Path::new(r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\aaw");
        assert_eq!(strip_verbatim_prefix(volume), volume);
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"D:\AAW\com.aaw.desktop")),
            PathBuf::from(r"D:\AAW\com.aaw.desktop")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new("/var/lib/aaw")),
            PathBuf::from("/var/lib/aaw")
        );
    }

    #[test]
    fn location_normalize_heals_legacy_verbatim_records() {
        let mut state = Location {
            active: Some(PathBuf::from(r"\\?\D:\Custom\com.aaw.desktop")),
            pending: Some(Pending {
                target: PathBuf::from(r"\\?\E:\Next\com.aaw.desktop"),
                revision: "1-1".into(),
            }),
            tool_paths_from: Some(PathBuf::from(r"\\?\UNC\nas\share\old")),
        };
        assert!(state.normalize());
        assert_eq!(
            state.active.as_deref(),
            Some(Path::new(r"D:\Custom\com.aaw.desktop"))
        );
        assert_eq!(
            state.pending.as_ref().map(|p| p.target.as_path()),
            Some(Path::new(r"E:\Next\com.aaw.desktop"))
        );
        assert_eq!(
            state.tool_paths_from.as_deref(),
            Some(Path::new(r"\\nas\share\old"))
        );
        assert!(!state.normalize());
    }

    #[test]
    fn plan_scheduled_target_strips_verbatim_prefix_and_migrates_cleanly() {
        let sandbox = tempfile::tempdir().unwrap();
        let current = sandbox.path().join("current");
        let chosen = sandbox.path().join("chosen");
        fs::create_dir(&current).unwrap();
        fs::create_dir(&chosen).unwrap();
        fs::write(current.join("preferences.json"), b"ok").unwrap();

        let target = plan_scheduled_target(&chosen, &current, &[], "com.aaw.desktop")
            .unwrap()
            .expect("scheduled target");
        assert!(
            !target.to_string_lossy().starts_with(r"\\?\"),
            "scheduled target leaked verbatim prefix: {}",
            target.display()
        );
        let pending = Pending {
            target: target.clone(),
            revision: revision(),
        };
        migrate(&[(current.clone(), "configuration")], &pending).unwrap();
        assert_eq!(
            fs::read(target.join("configuration/preferences.json")).unwrap(),
            b"ok"
        );

        // 旧版本已持久化的 verbatim pending.target 也能无痛完成迁移。
        let legacy_target = chosen.canonicalize().unwrap().join("com.aaw.desktop-2");
        let legacy_pending = Pending {
            target: legacy_target.clone(),
            revision: revision(),
        };
        migrate(&[(current, "configuration")], &legacy_pending).unwrap();
        assert_eq!(
            fs::read(legacy_target.join("configuration/preferences.json")).unwrap(),
            b"ok"
        );
    }

    #[test]
    fn plan_scheduled_target_auto_creates_missing_parent_and_guards_conflicts() {
        let sandbox = tempfile::tempdir().unwrap();
        let current = sandbox.path().join("current");
        fs::create_dir(&current).unwrap();

        let missing_parent = sandbox.path().join("auto-created").join("nested");
        assert!(!missing_parent.exists());
        let target = plan_scheduled_target(&missing_parent, &current, &[], "com.aaw.desktop")
            .unwrap()
            .expect("scheduled target");
        assert!(missing_parent.is_dir(), "missing parent should be created");
        assert_eq!(
            target,
            strip_verbatim_prefix(&missing_parent.canonicalize().unwrap()).join("com.aaw.desktop")
        );

        // 不能在当前数据目录内自动创建目标目录。
        let inside_current = current.join("nested-inside").join("child");
        assert!(
            plan_scheduled_target(&inside_current, &current, &[], "com.aaw.desktop").is_err()
        );
        assert!(
            !current.join("nested-inside").exists(),
            "must not create directory inside current data root"
        );

        // 已有文件占用的路径与含 `..` 的路径均应被拒绝。
        let occupied = sandbox.path().join("occupied.txt");
        fs::write(&occupied, b"file").unwrap();
        assert!(
            plan_scheduled_target(&occupied.join("sub"), &current, &[], "com.aaw.desktop").is_err()
        );
        assert!(
            plan_scheduled_target(
                &sandbox.path().join("..").join("escape"),
                &current,
                &[],
                "com.aaw.desktop",
            )
            .is_err()
        );
    }
}
