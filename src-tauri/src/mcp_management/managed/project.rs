//! 生产环境只读取 CodeAgent 原生配置。AAW 项目授权仅提供给进程启动时的临时插件。
use super::*;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

#[cfg(test)]
mod tests;

const AGENT: &str = "codeagent";
const CONFLICT: &str = "同名配置的来源或内容不一致，已保留原配置";
const EXTERNAL: &str = "项目本机配置已在外部修改或移除，无法确认归属";

#[derive(Clone, Deserialize, Serialize, PartialEq)]
struct Receipt {
    // 空指纹只用于刚刚移除且尚待重载的条目。
    fingerprint: Option<String>,
    pending: bool,
}

type Receipts = BTreeMap<String, Receipt>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    name: String,
    source: String,
    configuration: &'static str,
    ownership: &'static str,
    pending_reload: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    issue: Option<String>,
}

#[derive(Serialize)]
pub struct Sync {
    revision: String,
    entries: Vec<Status>,
}

pub(super) fn selection(agent: &str, directory: Option<&str>) -> Result<Option<String>> {
    directory
        .filter(|_| agent == AGENT)
        .map(project_key)
        .transpose()
}

fn project_key(directory: &str) -> Result<String> {
    let path = Path::new(directory);
    if !path.is_absolute() || directory.replace('\\', "/").starts_with("//") || !path.is_dir() {
        return Err("需要当前本机项目目录".into());
    }
    let canonical = path.canonicalize().map_err(io_error)?;
    let path = canonical.to_str().ok_or("项目目录编码无效")?;
    Ok(if cfg!(windows) {
        revision(path.to_lowercase().as_bytes())
    } else {
        revision(path.as_bytes())
    })
}

fn ledger_path(root: &Path, key: &str) -> PathBuf {
    root.join("configuration")
        .join(format!("mcp-local-{key}.json"))
}

fn read_ledger(raw: Option<&[u8]>) -> Result<Receipts> {
    raw.map(|bytes| serde_json::from_slice(bytes).map_err(|_| "项目 MCP 归属记录损坏".to_owned()))
        .transpose()
        .map(Option::unwrap_or_default)
}

fn save_ledger(path: &Path, raw: Option<&[u8]>, data: &Receipts) -> Result<()> {
    if read_ledger(raw)? != *data {
        let bytes = serde_json::to_vec(data).map_err(|_| "无法保存项目 MCP 归属记录")?;
        write(path, raw, &bytes)?;
    }
    Ok(())
}

fn fingerprint(value: &Value) -> String {
    revision(value.to_string().as_bytes())
}

fn local_key(config: &Map<String, Value>, directory: &str, key: &str) -> Result<String> {
    let Some(projects) = config.get("projects") else {
        return Ok(directory.into());
    };
    let mut matches = projects
        .as_object()
        .ok_or("CodeAgent 项目列表格式无效")?
        .keys()
        .filter(|path| path.as_str() == directory || project_key(path).as_deref() == Ok(key));
    let first = matches.next().cloned();
    if matches.next().is_some() {
        return Err("同一项目存在多份本机配置，请核对项目目录".into());
    }
    Ok(first.unwrap_or_else(|| directory.into()))
}

fn local_servers(config: &Map<String, Value>, directory: &str) -> Result<Map<String, Value>> {
    let Some(project) = config.get("projects").and_then(|v| v.get(directory)) else {
        return Ok(Map::new());
    };
    Ok(
        codeagent::servers(project.as_object().ok_or("CodeAgent 项目配置格式无效")?)?
            .cloned()
            .unwrap_or_default(),
    )
}

#[cfg(test)]
fn set_local(
    config: &mut Map<String, Value>,
    directory: &str,
    local: &Map<String, Value>,
) -> Result<()> {
    let projects = config
        .entry("projects")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or(CHANGED)?;
    let project = projects
        .entry(directory)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or(CHANGED)?;
    project.insert("mcpServers".into(), Value::Object(local.clone()));
    Ok(())
}

fn enabled(value: &Value) -> bool {
    value.get("enabled").is_none_or(|v| v == true)
}

fn equivalent(value: &Value, entry: &Entry) -> bool {
    let Some(map) = value.as_object() else {
        return false;
    };
    if !map
        .keys()
        .all(|key| matches!(key.as_str(), "type" | "url" | "headers" | "enabled"))
        || !entry.disabled_tools.is_empty()
        || !entry.definition.headers.is_empty()
        || !enabled(value)
    {
        return false;
    }
    value["type"] == "http"
        && value["url"] == entry.definition.url
        && map
            .get("headers")
            .is_none_or(|v| v == &json!({}) || v == &json!([]))
}

// 只有持久的服务定义可达这里。代理在子进程内按引用读取凭据、逐次核对实时工具权限。
fn local_value(entry: &Entry, key: &str) -> Result<Value> {
    let definition = &entry.definition;
    validate(definition)?;
    if definition.headers.is_empty() && entry.disabled_tools.is_empty() {
        return Ok(json!({"type": "http", "url": definition.url, "enabled": entry.enabled}));
    }
    let program = std::env::current_exe().map_err(io_error)?;
    Ok(json!({
        "type": "stdio", "command": crate::panel_files::display_path(&program),
        "args": ["--aaw-managed-mcp", key, definition.name, definition_binding(definition)?],
        "enabled": entry.enabled,
    }))
}

fn is_private(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    reserved(name)
        || lower.starts_with("aaw-remote-project")
        || lower.starts_with("plugin:")
        || matches!(
            lower.as_str(),
            "aaw-browser" | "aaw-supervisor" | "aaw-task-board" | "aaw-visual"
        )
}

pub(in crate::mcp_management) fn relay_config(
    root: &Path,
    home: &Path,
    directory: &str,
    key: &str,
    name: &str,
    binding: &str,
) -> Result<HttpConfig> {
    if project_key(directory)? != key || is_private(name) {
        return Err(CHANGED.into());
    }
    let (_, data) = read_document(root)?;
    let entry = data
        .entries
        .iter()
        .find(|e| e.is_global_for(AGENT) && e.definition.name == name)
        .ok_or(CHANGED)?;
    if !entry.enabled || !entry.allows(key) || definition_binding(&entry.definition)? != binding {
        return Err(CHANGED.into());
    }
    let expected = local_value(entry, key)?;
    let receipts = read_ledger(read(&ledger_path(root, key))?.as_deref())?;
    let config = codeagent::config(read(&home.join(".cac.json"))?.as_deref())?;
    let local = local_servers(&config, &local_key(&config, directory, key)?)?;
    if expected["type"] != "stdio"
        || local.get(name) != Some(&expected)
        || receipts.get(name).and_then(|r| r.fingerprint.as_deref())
            != Some(fingerprint(&expected).as_str())
    {
        return Err(CHANGED.into());
    }
    connection(&entry.definition)
}

struct Project {
    key: String,
    local: Map<String, Value>,
    project: Map<String, Value>,
    user: Map<String, Value>,
    receipts: Receipts,
    sources: BTreeMap<String, String>,
}

impl Project {
    fn reconcile(&mut self, name: &str, entry: Option<&Entry>) -> Status {
        let local = self.local.get(name);
        let user = self.user.get(name);
        let shared = self.project.get(name);
        let configured = [("local", local), ("project", shared), ("user", user)];
        let mut candidates = configured
            .iter()
            .filter_map(|(scope, item)| item.map(|item| (*scope, item)));
        let first = candidates.next();
        let observed = self.sources.get(name).map(String::as_str);
        let scope = observed
            .or(first.map(|(source, _)| source))
            .unwrap_or("local");
        let matching = configured
            .iter()
            .find(|(s, _)| *s == scope)
            .and_then(|(_, item)| *item);
        let mut status = Status {
            name: name.into(),
            source: scope.into(),
            configuration: match matching {
                Some(v) if !enabled(v) => "disabled",
                Some(_) => "saved",
                None => "unknown",
            },
            ownership: "native",
            pending_reload: false,
            issue: None,
        };
        let conflict = |mut status: Status, issue: &str| {
            status.ownership = "conflict";
            status.issue = Some(issue.into());
            status
        };
        let receipt = self.receipts.get(name);
        if entry.is_none() && receipt.is_none() {
            return status;
        }
        if is_private(name) || !valid_name(name) {
            return conflict(status, "内置或临时工具不支持项目托管");
        }
        if let Some(receipt) = receipt {
            if local.map(fingerprint) != receipt.fingerprint {
                return conflict(status, EXTERNAL);
            }
            if shared.is_some() || user.is_some() || scope != "local" {
                return conflict(status, CONFLICT);
            }
            status.ownership = "managed";
            status.pending_reload = receipt.pending;
        } else if let Some(entry) = entry {
            if !entry.enabled && first.is_none() && observed.is_none() {
                status.ownership = "managed";
                status.configuration = "disabled";
                return status;
            }
            if let Some((origin, value)) = first {
                if origin == scope && candidates.next().is_none() && equivalent(value, entry) {
                    status.ownership = "reused";
                    if !entry.enabled {
                        status.issue =
                            Some("同名原生配置归用户所有，停用托管项不会断开原生服务".into());
                    }
                    return status;
                }
                return conflict(status, CONFLICT);
            }
            if observed.is_some() {
                return conflict(status, "运行服务报告同名配置，无法确认来源，已保留原配置");
            }
        }
        // CodeAgent 的 enabled 只对用户配置生效。停用时收回 local 副本，保留 AAW 原定义。
        let desired = match entry.filter(|entry| entry.enabled) {
            Some(entry) => match local_value(entry, &self.key) {
                Ok(value) => Some(value),
                Err(reason) => return conflict(status, &reason),
            },
            None => None,
        };
        status.ownership = "managed";
        status.configuration = match &desired {
            None if entry.is_some() => "disabled",
            Some(_) => "saved",
            None => "removed",
        };
        if local != desired.as_ref() {
            status.pending_reload = true;
            self.receipts.insert(
                name.into(),
                Receipt {
                    fingerprint: desired.as_ref().map(fingerprint),
                    pending: true,
                },
            );
            if let Some(value) = desired {
                self.local.insert(name.into(), value);
            } else {
                self.local.remove(name);
            }
        }
        status
    }
}

fn receipt_revision(receipts: &Receipts) -> Result<String> {
    serde_json::to_vec(receipts)
        .map(|b| revision(&b))
        .map_err(|_| "无法核对项目 MCP 记录".into())
}

// SDK 只读取原生设置，不在 ~/.cac.json 或项目内写入托管项。
pub fn inventory(
    root: &Path,
    home: &Path,
    directory: &str,
    sources: BTreeMap<String, String>,
    only: Option<&str>,
) -> Result<Sync> {
    let key = project_key(directory)?;
    let config = codeagent::config(read(&home.join(".cac.json"))?.as_deref())?;
    let local = local_servers(&config, &local_key(&config, directory, &key)?)?;
    let shared = codeagent::config(read(&Path::new(directory).join(".mcp.json"))?.as_deref())?;
    let (raw, document) = read_document(root)?;
    let mut scope = Project {
        local,
        project: codeagent::servers(&shared)?.cloned().unwrap_or_default(),
        user: codeagent::servers(&config)?.cloned().unwrap_or_default(),
        receipts: Receipts::new(),
        sources,
        key,
    };
    let names: BTreeSet<String> = scope
        .sources
        .keys()
        .chain(scope.local.keys())
        .chain(scope.user.keys())
        .chain(scope.project.keys())
        .cloned()
        .collect();
    let mut entries = Vec::new();
    for entry in document.entries.iter().filter(|e| e.is_global_for(AGENT)) {
        let name = &entry.definition.name;
        if names.contains(name) {
            continue;
        }
        let enabled = entry.allows(&scope.key);
        if enabled {
            let id = format!("plugin:aaw:{name}");
            if !names.contains(&id) && only.is_none_or(|filter| filter == id || filter == name) {
                entries.push(Status {
                    name: id,
                    source: "dynamic".into(),
                    configuration: "saved",
                    ownership: "managed",
                    pending_reload: false,
                    issue: (scope.sources.get("plugin:aaw:session").map(String::as_str)
                        != Some("dynamic"))
                    .then(|| "当前服务尚未加载项目插件，等待更新".into()),
                });
            }
            continue;
        }
        if only.is_none_or(|id| id == name) {
            entries.push(Status {
                name: name.clone(),
                source: "dynamic".into(),
                configuration: "disabled",
                ownership: "elsewhere",
                pending_reload: false,
                issue: Some("当前项目未启用，请在 MCP 设置中确认".into()),
            });
        }
    }
    for name in names
        .iter()
        .filter(|name| only.is_none_or(|id| id == name.as_str()))
    {
        let mut row = scope.reconcile(name, None);
        if row.source == "dynamic" && name.starts_with("plugin:aaw:") {
            row.ownership = "managed";
            row.configuration = "saved";
        }
        entries.push(row);
    }
    Ok(Sync {
        revision: revision(raw.as_deref().unwrap_or_default()),
        entries,
    })
}
pub(in crate::mcp_management) fn native_names(home: &Path, directory: &str) -> Result<Vec<String>> {
    let key = project_key(directory)?;
    let config = codeagent::config(read(&home.join(".cac.json"))?.as_deref())?;
    let shared = codeagent::config(read(&Path::new(directory).join(".mcp.json"))?.as_deref())?;
    let mut names: Vec<String> = local_servers(&config, &local_key(&config, directory, &key)?)?
        .into_iter()
        .map(|(n, _)| n)
        .collect();
    for source in [&config, &shared] {
        if let Some(servers) = codeagent::servers(source)? {
            names.extend(servers.keys().cloned())
        }
    }
    Ok(names)
}

#[cfg(test)]
pub fn sync(
    root: &Path,
    home: &Path,
    directory: &str,
    sources: BTreeMap<String, String>,
    only: Option<&str>,
) -> Result<Sync> {
    let key = project_key(directory)?;
    let path = home.join(".cac.json");
    let ledger = ledger_path(root, &key);
    let _managed = lock(&root.join("configuration"), ".mcp-servers.lock")?;
    let _native = lock(home, ".aaw-cac-mcp.lock")?;
    let (store, document) = read_document(root)?;
    let before = read(&path)?;
    let mut config = codeagent::config(before.as_deref())?;
    let directory = local_key(&config, directory, &key)?;
    let shared_path = Path::new(&directory).join(".mcp.json");
    let shared_before = read(&shared_path)?;
    let shared = codeagent::config(shared_before.as_deref())?;
    let saved = read(&ledger)?;
    if store.is_none() && saved.is_some() {
        return Err("托管 MCP 文件缺失，已保留项目原配置".into());
    }
    let mut scope = Project {
        local: local_servers(&config, &directory)?,
        project: codeagent::servers(&shared)?.cloned().unwrap_or_default(),
        user: codeagent::servers(&config)?.cloned().unwrap_or_default(),
        receipts: read_ledger(saved.as_deref())?,
        sources,
        key,
    };
    let mut names = BTreeSet::new();
    let mut managed = BTreeMap::new();
    for entry in document.entries.iter().filter(|e| e.is_global_for(AGENT)) {
        let name = entry.definition.name.as_str();
        names.insert(name);
        if managed.insert(name, entry).is_some() {
            return Err("托管 MCP 存在重复名称，无法确认归属".into());
        }
    }
    let before_local = scope.local.clone();
    names.extend(scope.receipts.keys().map(String::as_str));
    names.extend(scope.sources.keys().map(String::as_str));
    names.extend(scope.user.keys().map(String::as_str));
    names.extend(scope.project.keys().map(String::as_str));
    names.extend(scope.local.keys().map(String::as_str));
    let names = names
        .into_iter()
        .filter(|name| only.is_none_or(|single| single == *name))
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let mut entries = Vec::new();
    for name in names {
        let entry = managed.get(name.as_str()).copied();
        let elsewhere = entry
            .and_then(|entry| entry.sdk_project.as_ref())
            .is_some_and(|id| id != &scope.key);
        let mut status = scope.reconcile(&name, entry.filter(|_| !elsewhere));
        if elsewhere && status.configuration == "unknown" && !scope.sources.contains_key(&name) {
            status.ownership = "elsewhere";
        }
        entries.push(status);
    }
    if scope.local != before_local {
        set_local(&mut config, &directory, &scope.local)?;
        let mut bytes =
            serde_json::to_vec_pretty(&config).map_err(|_| "无法编码 CodeAgent 项目配置")?;
        bytes.push(b'\n');
        if read(&shared_path)? != shared_before || project_key(&directory)? != scope.key {
            return Err(CHANGED.into());
        }
        write_with_backup(
            &path,
            before.as_deref(),
            &bytes,
            Some(&home.join(".cac.json.aaw-mcp.bak")),
        )?;
        let result = codeagent::config(read(&path)?.as_deref())?;
        if local_servers(&result, &directory)? != scope.local {
            return Err(CHANGED.into());
        }
    }
    save_ledger(&ledger, saved.as_deref(), &scope.receipts)?;
    Ok(Sync {
        revision: receipt_revision(&scope.receipts)?,
        entries,
    })
}

pub fn confirm(
    root: &Path,
    home: &Path,
    directory: &str,
    expected: &str,
    names: &[String],
) -> Result<()> {
    let key = project_key(directory)?;
    let ledger = ledger_path(root, &key);
    let _managed = lock(&root.join("configuration"), ".mcp-servers.lock")?;
    let _native = lock(home, ".aaw-cac-mcp.lock")?;
    let saved = read(&ledger)?;
    let mut receipts = read_ledger(saved.as_deref())?;
    if receipt_revision(&receipts)? != expected {
        return Err(CHANGED.into());
    }
    let config = codeagent::config(read(&home.join(".cac.json"))?.as_deref())?;
    let local = local_servers(&config, &local_key(&config, directory, &key)?)?;
    for name in names {
        let receipt = receipts.get_mut(name).ok_or(CHANGED)?;
        if !receipt.pending || receipt.fingerprint != local.get(name).map(fingerprint) {
            return Err(CHANGED.into());
        }
        if receipt.fingerprint.is_some() {
            receipt.pending = false;
        } else {
            receipts.remove(name);
        }
    }
    save_ledger(&ledger, saved.as_deref(), &receipts)
}
