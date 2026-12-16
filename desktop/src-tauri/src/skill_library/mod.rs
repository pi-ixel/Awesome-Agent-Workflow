mod catalog;
mod changes;
pub(crate) use changes::copy_tree;
mod cleanup;
mod files;
mod profiles;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

type Result<T> = io::Result<T>;
fn error(message: impl ToString) -> io::Error {
    io::Error::other(message.to_string())
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    CodeAgent,
    ICode,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    provider: Provider,
    profile: Option<String>,
    projects: Vec<PathBuf>,
}

struct Locations {
    codeagent: std::result::Result<PathBuf, &'static str>,
    home: PathBuf,
    chrys: PathBuf,
    trash: PathBuf,
}
impl Locations {
    fn resolve(app: &AppHandle) -> std::result::Result<Self, String> {
        let home = app.path().home_dir().map_err(|e| e.to_string())?;
        let chrys = PathBuf::from(crate::commands::user_data_dir(
            "chrys".into(),
            "skills".into(),
        )?)
        .parent()
        .unwrap()
        .to_owned();
        Ok(Self {
            codeagent: crate::codeagent_config::root(&home),
            home,
            chrys,
            trash: crate::storage_location::data_dir(app)?
                .join("trash")
                .join("skills"),
        })
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    path: PathBuf,
    label: String,
    project: Option<PathBuf>,
    kind: Kind,
    enabled: Option<bool>,
    can_import: bool,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Directory,
    Inline,
    Package,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    source: PathBuf,
    path: PathBuf,
    name: String,
    description: String,
    preview: String,
    real_path: PathBuf,
    revision: String,
    is_link: bool,
    kind: Kind,
    status: String,
    status_label: Option<String>,
    skill_file_path: Option<PathBuf>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    profiles: Vec<String>,
    profile: Option<String>,
    sources: Vec<Source>,
    entries: Vec<Entry>,
    trash: Vec<changes::TrashItem>,
    warnings: Vec<String>,
}
pub(crate) fn optimization_target(
    app: &AppHandle,
    query: &Query,
    path: &Path,
    revision: &str,
) -> std::result::Result<String, String> {
    let loc = Locations::resolve(app)?;
    let catalog = catalog::list(&loc, query).map_err(|e| e.to_string())?;
    let entry = catalog
        .entries
        .iter()
        .find(|entry| entry.path == path && entry.revision == revision)
        .ok_or("技能已经变化，请刷新后重新选择")?;
    if entry.kind != Kind::Directory || entry.is_link || entry.status != "正常" {
        return Err("首版仅支持已启用的本地普通目录技能".into());
    }
    Ok(entry.name.clone())
}
fn children(path: &Path) -> Result<Vec<PathBuf>> {
    match fs::read_dir(path) {
        Ok(entries) => {
            let mut paths = entries
                .map(|e| e.map(|e| e.path()))
                .collect::<Result<Vec<_>>>()?;
            paths.sort();
            Ok(paths)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e),
    }
}
fn basename(path: &Path) -> &str {
    path.file_name().and_then(|s| s.to_str()).unwrap_or("")
}
fn present(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}
fn digest(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}
pub(super) fn candidates(from: &Path) -> Result<Vec<PathBuf>> {
    if !from.is_absolute() || !from.is_dir() {
        return Err(error("请选择技能目录或包含技能的目录"));
    }
    if from.join("SKILL.md").is_file() {
        return Ok(vec![from.to_owned()]);
    }
    Ok(children(from)?
        .into_iter()
        .filter(|p| p.join("SKILL.md").is_file())
        .collect())
}

pub(crate) fn marketplace_skill_name(source: &Path) -> Result<String> {
    let manifest = source.join("SKILL.md");
    if fs::metadata(&manifest)?.len() > 1024 * 1024 {
        return Err(error("技能说明超过长度限制"));
    }
    let metadata = catalog::metadata(&fs::read_to_string(manifest)?)?;
    let name = metadata["name"].as_str().unwrap_or_default();
    if name.is_empty()
        || name.len() > 64
        || name.split('-').any(|part| {
            part.is_empty()
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
        || metadata["description"]
            .as_str()
            .is_none_or(|value| value.trim().is_empty())
    {
        return Err(error("缺少符合 CodeAgent 格式的技能名称或描述"));
    }
    Ok(name.into())
}

pub(crate) fn marketplace_skill_target(home: &Path, name: &str) -> Result<PathBuf> {
    let dir = crate::codeagent_config::root(home).map_err(error)?;
    let target = dir.join("skills");
    for path in [&dir, &target] {
        if present(path)? && (files::is_link_metadata(path) || !path.is_dir()) {
            return Err(error("CodeAgent 用户技能路径不是普通目录"));
        }
    }
    for source in [dir, home.join(".agents"), home.join(".claude")] {
        if present(&source.join("skills").join(name))? {
            return Err(error("CodeAgent 用户技能库存在同名条目"));
        }
    }
    Ok(target)
}

pub(crate) fn marketplace_skill_install(home: &Path, source: &Path) -> Result<String> {
    let name = marketplace_skill_name(source)?;
    if name != basename(source) {
        return Err(error("技能包与预检结果不匹配"));
    }
    let target = marketplace_skill_target(home, &name)?;
    if changes::import(source, &target, Provider::CodeAgent)? != "已导入" {
        return Err(error("CodeAgent 用户技能库存在同名条目"));
    }
    Ok(name)
}

#[tauri::command]
pub async fn skill_library_candidates(from: PathBuf) -> std::result::Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        candidates(&from).map(|items| items.iter().map(|p| basename(p).to_owned()).collect())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn skill_library_toggle(
    app: AppHandle,
    webview: tauri::Webview,
    query: Query,
    action: changes::Toggle,
) -> std::result::Result<changes::ToggleResult, String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以启停技能".into());
    }
    let locations = Locations::resolve(&app)?;
    tauri::async_runtime::spawn_blocking(move || changes::toggle(&locations, &query, action))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}
#[tauri::command]
pub async fn skill_library_list(
    app: AppHandle,
    query: Query,
) -> std::result::Result<Catalog, String> {
    let locations = Locations::resolve(&app)?;
    tauri::async_runtime::spawn_blocking(move || catalog::list(&locations, &query))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn skill_library_change(
    app: AppHandle,
    query: Query,
    action: changes::Action,
) -> std::result::Result<Vec<String>, String> {
    let locations = Locations::resolve(&app)?;
    tauri::async_runtime::spawn_blocking(move || changes::apply(&locations, &query, action))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn skill_library_remove(
    app: AppHandle,
    webview: tauri::Webview,
    query: Query,
    action: changes::Removal,
) -> std::result::Result<Vec<changes::RemovalResult>, String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以删除技能".into());
    }
    let locations = Locations::resolve(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        changes::remove_selected(&locations, &query, action)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn skill_library_cleanup_codeagent(
    app: AppHandle,
    webview: tauri::Webview,
    identity: String,
    version: Option<String>,
) -> std::result::Result<Vec<changes::RemovalResult>, String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以清理内置技能".into());
    }
    let locations = Locations::resolve(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        cleanup::run(&locations, &identity, version.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn skill_library_files(
    app: AppHandle,
    webview: tauri::Webview,
    query: Query,
    skill: files::Selection,
    request: files::Request,
) -> std::result::Result<files::Response, String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以查看技能文件".into());
    }
    let locations = Locations::resolve(&app)?;
    tauri::async_runtime::spawn_blocking(move || files::browse(&locations, &query, &skill, request))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
