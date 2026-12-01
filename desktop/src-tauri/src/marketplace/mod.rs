//! AgentCenter 市场。目录授权和预检草稿绑定到当前 WebView 的市场会话。
mod http;
mod package;

use crate::{mcp_management, skill_library};
use http::Account;
use package::{McpPackage, SkillPackage};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Manager, Resource, ResourceId, Webview};

type Result<T> = std::result::Result<T, Failure>;

#[derive(Clone, Debug, Serialize)]
pub struct Failure {
    code: &'static str,
    message: &'static str,
}

impl Failure {
    fn new(code: &'static str, message: &'static str) -> Self {
        Self { code, message }
    }
    fn login() -> Self {
        Self::new("login", "需要企业市场授权，授权恢复后可重试")
    }
    fn unavailable() -> Self {
        Self::new("unavailable", "企业市场暂不可用，请重试")
    }
    fn invalid() -> Self {
        Self::new("invalid", "企业市场返回了无法识别的数据")
    }
    fn stale() -> Self {
        Self::new("stale", "市场条目或预检已变化，请重新打开详情")
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Skill,
    Mcp,
}

#[derive(Clone, Serialize)]
struct Entry {
    id: String,
    name: String,
    version: String,
    publisher: String,
    description: String,
}

#[derive(Serialize)]
pub struct Page {
    entries: Vec<Entry>,
    more: bool,
}

#[derive(Clone)]
enum Candidate {
    Skill,
    Mcp(std::result::Result<std::sync::Arc<McpPackage>, Failure>),
}

#[derive(Clone)]
struct Selection {
    entry: Entry,
    candidate: Candidate,
}

#[derive(Serialize)]
pub struct Detail {
    entry: Entry,
    content: String,
    incompatible: Option<&'static str>,
}

enum Install {
    Skill(SkillPackage),
    Mcp(mcp_management::MarketplaceImportPlan),
}

struct Draft {
    id: u32,
    created: Instant,
    install: Install,
}

#[derive(Default)]
struct State {
    account: Option<[u8; 32]>,
    keyword: String,
    visible: HashMap<String, Entry>,
    selected: Option<Selection>,
    draft: Option<Draft>,
    sequence: u32,
}

impl State {
    fn use_account(&mut self, account: &Account) {
        if self.account != Some(account.key) {
            let sequence = self.sequence;
            *self = Self {
                account: Some(account.key),
                sequence,
                ..Self::default()
            };
        }
    }
}

struct Session {
    kind: Kind,
    state: Mutex<State>,
}

impl Resource for Session {}

#[derive(Serialize)]
pub struct Preview {
    id: u32,
    target: String,
    files: Vec<String>,
    endpoint: Option<String>,
    credentials: Vec<String>,
}

fn valid_key(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.+".contains(&b))
}

fn root(webview: &Webview) -> Result<(PathBuf, PathBuf)> {
    let app = webview.app_handle();
    let home = app
        .path()
        .home_dir()
        .map_err(|_| Failure::new("storage", "无法定位 CodeAgent 用户目录"))?;
    let data = crate::storage_location::data_dir(app)
        .map_err(|_| Failure::new("storage", "无法定位 Desktop 数据目录"))?;
    Ok((home, data))
}

fn session(webview: &Webview, id: ResourceId) -> Result<std::sync::Arc<Session>> {
    webview
        .resources_table()
        .get(id)
        .map_err(|_| Failure::stale())
}

#[tauri::command]
pub fn marketplace_open(webview: Webview, kind: Kind) -> ResourceId {
    webview.resources_table().add(Session {
        kind,
        state: Mutex::new(State::default()),
    })
}

#[tauri::command]
pub fn marketplace_close(webview: Webview, id: ResourceId) {
    let _ = webview.resources_table().take::<Session>(id);
}

#[tauri::command]
pub async fn marketplace_list(
    webview: Webview,
    id: ResourceId,
    keyword: String,
    page: u32,
) -> Result<Page> {
    let session = session(&webview, id)?;
    let account = Account::load()?;
    if keyword.chars().count() > 120 || page == 0 {
        return Err(Failure::invalid());
    }
    {
        let mut state = session.state.lock().unwrap();
        state.use_account(&account);
        if page == 1 {
            state.keyword = keyword.clone();
            state.visible.clear();
            state.selected = None;
            state.draft = None;
        } else if state.keyword != keyword || state.visible.is_empty() {
            return Err(Failure::stale());
        }
    }
    let page = http::list(&account, session.kind, &keyword, page).await?;
    let mut state = session.state.lock().unwrap();
    if state.account != Some(account.key) || state.keyword != keyword {
        return Err(Failure::stale());
    }
    state.visible.extend(
        page.entries
            .iter()
            .map(|entry| (entry.id.clone(), entry.clone())),
    );
    Ok(page)
}

#[tauri::command]
pub async fn marketplace_detail(webview: Webview, id: ResourceId, item: String) -> Result<Detail> {
    let session = session(&webview, id)?;
    let account = Account::load()?;
    let listed = {
        let mut state = session.state.lock().unwrap();
        state.use_account(&account);
        let listed = state
            .visible
            .get(&item)
            .cloned()
            .ok_or_else(Failure::stale)?;
        state.selected = None;
        state.draft = None;
        listed
    };
    let data = http::detail(&account, session.kind, &item, &listed.version).await?;
    let mut entry = http::entry(session.kind, &data)?;
    let compatible = valid_key(&entry.version);
    if entry.id != item || (!listed.version.is_empty() && listed.version != entry.version) {
        return Err(Failure::stale());
    }
    if entry.publisher.is_empty() {
        entry.publisher = listed.publisher;
    }
    let candidate = match session.kind {
        Kind::Skill => Candidate::Skill,
        Kind::Mcp => Candidate::Mcp(package::normalize_mcp(&data).map(std::sync::Arc::new)),
    };
    let incompatible = if !compatible {
        Some("该条目缺少可确认的发布版本")
    } else if let Candidate::Mcp(Err(error)) = &candidate {
        Some(error.message)
    } else {
        None
    };
    let content = http::string(&data, &["content", "readme", "description"], 32_768);
    let mut state = session.state.lock().unwrap();
    if state.account != Some(account.key) || !state.visible.contains_key(&item) {
        return Err(Failure::stale());
    }
    state.selected = Some(Selection {
        entry: entry.clone(),
        candidate,
    });
    Ok(Detail {
        entry,
        content,
        incompatible,
    })
}

fn prepare_install(
    home: &Path,
    data: &Path,
    mcp: Option<&McpPackage>,
    zip: Option<Vec<u8>>,
) -> Result<(Install, Preview)> {
    let mut preview = Preview {
        id: 0,
        target: String::new(),
        files: vec![],
        endpoint: None,
        credentials: vec![],
    };
    let install = if let Some(zip) = zip {
        let skill = package::unpack(zip)?;
        let target = skill_library::marketplace_skill_target(home, &skill.name)
            .map_err(|_| Failure::new("conflict", "CodeAgent 中已有同名技能，或目标目录不可用"))?;
        preview.target = target.join(&skill.name).to_string_lossy().into_owned();
        preview.files.clone_from(&skill.files);
        Install::Skill(skill)
    } else {
        let mcp = mcp.ok_or_else(Failure::invalid)?;
        let plan = mcp_management::marketplace_mcp_preview(home, data, mcp.definition.clone())
            .map_err(|_| Failure::new("conflict", "CodeAgent 已有同名 MCP，或本地配置不可用"))?;
        preview.target = "CodeAgent · Managed MCP（导入后禁用）".into();
        preview.endpoint = Some(mcp.endpoint.clone());
        preview.credentials.clone_from(&mcp.credentials);
        Install::Mcp(plan)
    };
    Ok((install, preview))
}

#[tauri::command]
pub async fn marketplace_prepare(
    webview: Webview,
    id: ResourceId,
    item: String,
    version: String,
) -> Result<Preview> {
    let session = session(&webview, id)?;
    let account = Account::load()?;
    let selection = {
        let mut state = session.state.lock().unwrap();
        state.use_account(&account);
        state.draft = None;
        state
            .selected
            .as_ref()
            .filter(|row| row.entry.id == item && row.entry.version == version)
            .cloned()
            .ok_or_else(Failure::stale)?
    };
    if !valid_key(&version) {
        return Err(Failure::invalid());
    }
    let (home, data) = root(&webview)?;
    let (mcp, zip) = match selection.candidate {
        Candidate::Skill => (None, Some(http::download(&account, &item, &version).await?)),
        Candidate::Mcp(candidate) => (Some(candidate?), None),
    };
    let (install, mut preview) = tauri::async_runtime::spawn_blocking(move || {
        prepare_install(&home, &data, mcp.as_deref(), zip)
    })
    .await
    .map_err(|_| Failure::unavailable())??;
    let mut state = session.state.lock().unwrap();
    if state.account != Some(account.key)
        || !state
            .selected
            .as_ref()
            .is_some_and(|row| row.entry.id == item && row.entry.version == version)
    {
        return Err(Failure::stale());
    }
    state.sequence = state.sequence.wrapping_add(1);
    preview.id = state.sequence;
    state.draft = Some(Draft {
        id: preview.id,
        created: Instant::now(),
        install,
    });
    Ok(preview)
}

#[tauri::command]
pub async fn marketplace_install(webview: Webview, id: ResourceId, draft: u32) -> Result<String> {
    let session = session(&webview, id)?;
    let (home, data) = root(&webview)?;
    let install = {
        let account = Account::load()?;
        let mut state = session.state.lock().unwrap();
        state.use_account(&account);
        if !state.draft.as_ref().is_some_and(|d| d.id == draft) {
            return Err(Failure::stale());
        }
        let draft = state.draft.take().ok_or_else(Failure::stale)?;
        if draft.created.elapsed() > Duration::from_secs(600) {
            return Err(Failure::stale());
        }
        draft.install
    };
    tauri::async_runtime::spawn_blocking(move || match install {
        Install::Skill(skill) => skill_library::marketplace_skill_install(&home, &skill.source)
            .map_err(|_| Failure::new("conflict", "技能目标已变化或写入失败，请重新预检")),
        Install::Mcp(plan) => mcp_management::marketplace_mcp_install(&home, &data, plan)
            .map_err(|_| Failure::new("conflict", "MCP 配置已变化或写入失败，请重新预检")),
    })
    .await
    .map_err(|_| Failure::unavailable())?
}

#[tauri::command]
pub fn marketplace_discard(webview: Webview, id: ResourceId, draft: u32) {
    if let Ok(session) = session(&webview, id) {
        let mut state = session.state.lock().unwrap();
        if state.draft.as_ref().is_some_and(|d| d.id == draft) {
            state.draft = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn mcp_preview_leaves_local_state_alone_and_install_is_disabled() {
        let fixture = tempfile::tempdir().unwrap();
        let store = fixture.path().join("store");
        let package = package::normalize_mcp(&json!({
            "config": {"remote": [{"type":"streamableHttp","name":"market-example","url":"https://example.com/mcp"}]}
        })).unwrap();
        let (install, preview) =
            prepare_install(fixture.path(), &store, Some(&package), None).unwrap();
        assert_eq!(preview.endpoint.as_deref(), Some("https://example.com/mcp"));
        assert!(!store.exists());
        let Install::Mcp(plan) = install else {
            panic!("MCP 预检应返回 MCP 草稿")
        };
        assert_eq!(
            mcp_management::marketplace_mcp_install(fixture.path(), &store, plan).unwrap(),
            "market-example"
        );
        let state: serde_json::Value = serde_json::from_slice(
            &fs::read(store.join("configuration/mcp-servers.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(state["entries"][0]["enabled"], false);
        assert_eq!(state["entries"][0]["agentId"], "codeagent");
        assert!(prepare_install(fixture.path(), &store, Some(&package), None).is_err());
    }

    #[test]
    fn user_level_native_conflict_is_rechecked_on_commit() {
        let fixture = tempfile::tempdir().unwrap();
        let store = fixture.path().join("store");
        let package = package::normalize_mcp(&json!({
            "config": {"remote": [{"type":"streamableHttp","name":"market-example","url":"https://example.com/mcp"}]}
        })).unwrap();
        let plan = mcp_management::marketplace_mcp_preview(
            fixture.path(),
            &store,
            package.definition.clone(),
        )
        .unwrap();
        fs::write(
            fixture.path().join(".cac.json"),
            br#"{"mcpServers":{"market-example":{"url":"https://example.org/mcp"}}}"#,
        )
        .unwrap();
        assert!(mcp_management::marketplace_mcp_install(fixture.path(), &store, plan).is_err());
        assert!(
            mcp_management::marketplace_mcp_preview(fixture.path(), &store, package.definition)
                .is_err()
        );
        assert!(!store.exists());
    }
}
