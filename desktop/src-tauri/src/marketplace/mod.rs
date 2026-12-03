//! AgentCenter 市场。目录授权和预检草稿绑定到当前 WebView 的市场会话。
#[cfg(windows)]
mod credentials;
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
    #[serde(skip)]
    manual_configuration: Option<Box<ManualMcpConfiguration>>,
}

impl Failure {
    fn new(code: &'static str, message: &'static str) -> Self {
        Self {
            code,
            message,
            manual_configuration: None,
        }
    }
    fn login() -> Self {
        Self::new("login", "需要企业市场授权，授权恢复后可重试")
    }
    fn codeagent_login() -> Self {
        Self::new("codeagent_login", "请先登录 CodeAgent，然后重试")
    }
    #[cfg(windows)]
    fn codeagent_unreadable() -> Self {
        Self::new("codeagent_login", "无法读取 CodeAgent 登录态，请重新登录后重试")
    }
    fn account_changed() -> Self {
        Self::new("account_changed", "市场登录态已变化，正在重新加载")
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
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    name: String,
    version: String,
    publisher: String,
    description: String,
    tags: Vec<String>,
    categories: Vec<String>,
    downloads: Option<u64>,
    rating: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    entries: Vec<Entry>,
    more: bool,
    total: Option<u64>,
    page_size: u32,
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
#[serde(rename_all = "camelCase")]
pub struct Detail {
    entry: Entry,
    content: String,
    incompatible: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    manual_configuration: Option<Box<ManualMcpConfiguration>>,
}

#[derive(Clone, Debug, Serialize)]
struct ManualMcpConfiguration {
    name: String,
    headers: Vec<String>,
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
    account_generation: u64,
    list_request: u64,
    visible: HashMap<String, Entry>,
    selected: Option<Selection>,
    draft: Option<Draft>,
    sequence: u32,
}

impl State {
    fn use_account(&mut self, key: Option<[u8; 32]>) -> bool {
        if self.account != key {
            let was_authorized = self.account.is_some();
            *self = Self {
                account: key,
                account_generation: self.account_generation.wrapping_add(1),
                sequence: self.sequence,
                ..Self::default()
            };
            return was_authorized;
        }
        false
    }

    fn check_account(&self, generation: u64) -> Result<()> {
        if self.account_generation == generation {
            Ok(())
        } else {
            Err(Failure::account_changed())
        }
    }
}

struct Session {
    kind: Kind,
    authentication: tokio::sync::Mutex<()>,
    state: Mutex<State>,
}

impl Session {
    async fn account(&self, webview: &Webview) -> Result<(Account, u64)> {
        let _authentication = self.authentication.lock().await;
        let account = Account::load(webview).await;
        let mut state = self.state.lock().unwrap();
        let changed = state.use_account(account.as_ref().ok().map(|account| account.key));
        let account = account?;
        if changed {
            return Err(Failure::account_changed());
        }
        Ok((account, state.account_generation))
    }
}

impl Resource for Session {}

#[derive(Serialize)]
pub struct Preview {
    id: u32,
    target: String,
    files: Vec<String>,
    endpoint: Option<String>,
    command: Option<Vec<String>>,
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
        authentication: tokio::sync::Mutex::new(()),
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
    if keyword.chars().count() > 120 || page == 0 {
        return Err(Failure::invalid());
    }
    let session = session(&webview, id)?;
    let (account, generation) = session.account(&webview).await?;
    let request = {
        let mut state = session.state.lock().unwrap();
        state.check_account(generation)?;
        state.list_request = state.list_request.wrapping_add(1);
        state.list_request
    };
    let page = http::list(&account, session.kind, &keyword, page).await;
    let mut state = session.state.lock().unwrap();
    state.check_account(generation)?;
    if state.list_request != request {
        return Err(Failure::stale());
    }
    let page = page?;
    state.visible = page
        .entries
        .iter()
        .map(|entry| (entry.id.clone(), entry.clone()))
        .collect();
    state.selected = None;
    state.draft = None;
    Ok(page)
}

#[tauri::command]
pub async fn marketplace_detail(webview: Webview, id: ResourceId, item: String) -> Result<Detail> {
    let session = session(&webview, id)?;
    let (account, generation) = session.account(&webview).await?;
    let (listed, request) = {
        let mut state = session.state.lock().unwrap();
        state.check_account(generation)?;
        let listed = state
            .visible
            .get(&item)
            .cloned()
            .ok_or_else(Failure::stale)?;
        state.selected = None;
        state.draft = None;
        (listed, state.list_request)
    };
    let data = http::detail(&account, session.kind, &item, &listed.version).await;
    let mut state = session.state.lock().unwrap();
    state.check_account(generation)?;
    if state.list_request != request || !state.visible.contains_key(&item) {
        return Err(Failure::stale());
    }
    let data = data?;
    let mut entry = http::entry(session.kind, &data)?;
    let compatible = valid_key(&entry.version);
    if entry.id != item || (!listed.version.is_empty() && listed.version != entry.version) {
        return Err(Failure::stale());
    }
    if entry.publisher.is_empty() {
        entry.publisher = listed.publisher;
    }
    if entry.tags.is_empty() {
        entry.tags = listed.tags;
    }
    if entry.categories.is_empty() {
        entry.categories = listed.categories;
    }
    entry.downloads = entry.downloads.or(listed.downloads);
    entry.rating = entry.rating.or(listed.rating);
    let candidate = match session.kind {
        Kind::Skill => Candidate::Skill,
        Kind::Mcp => Candidate::Mcp(package::normalize_mcp(&data).map(std::sync::Arc::new)),
    };
    let (incompatible, manual_configuration) = if !compatible {
        (Some("该条目缺少可确认的发布版本"), None)
    } else if let Candidate::Mcp(Err(error)) = &candidate {
        (Some(error.message), error.manual_configuration.clone())
    } else {
        (None, None)
    };
    let content = http::string(&data, &["content", "readme", "description"], 32_768);
    state.selected = Some(Selection {
        entry: entry.clone(),
        candidate,
    });
    Ok(Detail {
        entry,
        content,
        incompatible,
        manual_configuration,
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
        command: None,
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
        match &mcp.definition {
            mcp_management::MarketplaceDefinition::Http(_) => {
                preview.target = "CodeAgent · Managed MCP（导入后禁用）".into();
                preview.endpoint.clone_from(&mcp.endpoint);
            }
            mcp_management::MarketplaceDefinition::Stdio { command, args, .. } => {
                preview.target = "CodeAgent · 原生 stdio MCP（导入后禁用）".into();
                preview.command = Some(
                    std::iter::once(command.clone())
                        .chain(args.iter().cloned())
                        .collect(),
                );
            }
        }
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
    let (account, generation) = session.account(&webview).await?;
    let selection = {
        let mut state = session.state.lock().unwrap();
        state.check_account(generation)?;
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
        Candidate::Skill => {
            let package = http::download(&account, &item, &version).await;
            session.state.lock().unwrap().check_account(generation)?;
            (None, Some(package?))
        }
        Candidate::Mcp(candidate) => (Some(candidate?), None),
    };
    let (install, mut preview) = tauri::async_runtime::spawn_blocking(move || {
        prepare_install(&home, &data, mcp.as_deref(), zip)
    })
    .await
    .map_err(|_| Failure::unavailable())??;
    let mut state = session.state.lock().unwrap();
    state.check_account(generation)?;
    if !state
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
    let (_, generation) = session.account(&webview).await?;
    let install = {
        let mut state = session.state.lock().unwrap();
        state.check_account(generation)?;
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
    fn changed_login_invalidates_catalog_and_rejects_late_responses() {
        let mut state = State::default();
        assert!(!state.use_account(Some([1; 32])));
        let original = state.account_generation;
        state.list_request = 2;
        state.sequence = 9;
        assert!(!state.use_account(Some([1; 32])));
        assert!(state.check_account(original).is_ok());
        assert!(state.use_account(Some([2; 32])));
        assert_eq!(state.list_request, 0);
        assert_eq!(state.sequence, 9);
        assert_eq!(
            state.check_account(original).unwrap_err().code,
            "account_changed"
        );
        assert!(state.use_account(None));
        assert!(!state.use_account(Some([1; 32])));
        assert!(state.check_account(original).is_err());
    }

    #[test]
    fn http_mcp_with_credentials_is_imported_disabled() {
        let fixture = tempfile::tempdir().unwrap();
        let store = fixture.path().join("store");
        let package = package::normalize_mcp(&json!({
            "config": {"remote": [{
                "type": "streamableHttp",
                "name": "market-example",
                "url": "http://example.invalid/mcp",
                "headers": {"Authorization": "Bearer market-test-value"}
            }]}
        }))
        .unwrap();
        let (install, preview) =
            prepare_install(fixture.path(), &store, Some(&package), None).unwrap();
        assert_eq!(
            preview.endpoint.as_deref(),
            Some("http://example.invalid/mcp")
        );
        assert_eq!(preview.credentials, ["authorization"]);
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
        assert!(!state.to_string().contains("market-test-value"));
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

    #[test]
    fn marketplace_stdio_preview_and_commit_write_only_disabled_native_configuration() {
        for (runner, args) in [
            ("uvx", vec!["test-server"]),
            ("npx", vec!["-y", "test-server"]),
        ] {
            let fixture = tempfile::tempdir().unwrap();
            let store = fixture.path().join("store");
            let cac = fixture.path().join(".cac.json");
            let value = json!({"config": {
                "name": "market-example",
                (runner): {"command": runner, "args": args, "env": {"TOKEN": "discard-me"}}
            }});
            let package = package::normalize_mcp(&value).unwrap();
            let (install, preview) =
                prepare_install(fixture.path(), &store, Some(&package), None).unwrap();
            assert!(!cac.exists());
            assert!(!store.exists());
            assert_eq!(preview.credentials, ["TOKEN"]);
            assert_eq!(preview.command.as_ref().unwrap()[0], runner);
            assert_eq!(preview.endpoint, None);
            let Install::Mcp(plan) = install else {
                panic!("应该返回 MCP 草稿")
            };
            fs::write(&cac, r#"{"mcpServers":{"existing":{"command":"node"}}}"#).unwrap();
            assert!(mcp_management::marketplace_mcp_install(fixture.path(), &store, plan).is_err());
            let (Install::Mcp(plan), _) =
                prepare_install(fixture.path(), &store, Some(&package), None).unwrap()
            else {
                panic!("应该返回 MCP 草稿")
            };
            assert_eq!(
                mcp_management::marketplace_mcp_install(fixture.path(), &store, plan).unwrap(),
                "market-example"
            );
            let saved = fs::read_to_string(&cac).unwrap();
            let config: serde_json::Value = serde_json::from_str(&saved).unwrap();
            let entry = &config["mcpServers"]["market-example"];
            assert_eq!(entry["command"], runner);
            assert_eq!(entry["args"], json!(args));
            assert_eq!(entry["enabled"], false);
            assert!(entry["env"].is_null());
            assert!(!saved.contains("discard-me"));
            assert!(!store.exists());
            assert!(prepare_install(fixture.path(), &store, Some(&package), None).is_err());
        }
    }
}
