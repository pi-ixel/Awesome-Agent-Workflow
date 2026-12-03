use super::{Failure, ManualMcpConfiguration, Result, http::string};
use crate::{
    mcp_management::{MarketplaceDefinition, display_url, has_credential_query},
    skill_library,
};
use reqwest::{Url, header::HeaderName};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::{self, Cursor, Read},
    path::{Path, PathBuf},
};
use tempfile::TempDir;
use zip::ZipArchive;

const MAX_ENTRIES: usize = 2_000;
const MAX_EXPANDED_BYTES: u64 = 200 * 1024 * 1024;

pub(super) struct SkillPackage {
    _temporary: TempDir,
    pub source: PathBuf,
    pub name: String,
    pub files: Vec<String>,
}

fn invalid_package() -> Failure {
    Failure::new("incompatible", "技能包格式不兼容或超出解压限制")
}

fn path(raw: &[u8], directory: bool) -> Result<PathBuf> {
    let raw = std::str::from_utf8(raw).map_err(|_| invalid_package())?;
    let path = if directory {
        raw.strip_suffix('/').unwrap_or(raw)
    } else {
        raw
    };
    if path.len() > 512 || path.split('/').count() > 32 {
        return Err(invalid_package());
    }
    let mut result = PathBuf::new();
    for part in path.split('/') {
        let base = part
            .split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || "\\:<>\"|?*".contains(c))
            || matches!(
                base.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || ((base.starts_with("COM") || base.starts_with("LPT"))
                && base.get(3..).is_some_and(|n| {
                    matches!(
                        n,
                        "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                }))
        {
            return Err(invalid_package());
        }
        result.push(part);
    }
    Ok(result)
}

pub(super) fn unpack(bytes: Vec<u8>) -> Result<SkillPackage> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid_package())?;
    if archive.len() > MAX_ENTRIES {
        return Err(invalid_package());
    }
    let temporary = tempfile::Builder::new()
        .prefix("aaw-market-skill-")
        .tempdir()
        .map_err(|_| Failure::new("storage", "无法暂存技能包"))?;
    let unpacked = temporary.path().join("unpacked");
    fs::create_dir(&unpacked).map_err(|_| Failure::new("storage", "无法暂存技能包"))?;
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut manifest = None;
    let mut remaining = MAX_EXPANDED_BYTES;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|_| invalid_package())?;
        if entry.is_symlink() || entry.encrypted() || (!entry.is_dir() && !entry.is_file()) {
            return Err(invalid_package());
        }
        let relative = path(entry.name_raw(), entry.is_dir())?;
        if !seen.insert(relative.to_string_lossy().to_lowercase()) {
            return Err(invalid_package());
        }
        let target = unpacked.join(&relative);
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|_| invalid_package())?;
            continue;
        }
        if entry.size() > remaining {
            return Err(invalid_package());
        }
        fs::create_dir_all(target.parent().ok_or_else(invalid_package)?)
            .map_err(|_| invalid_package())?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|_| invalid_package())?;
        let copied = io::copy(&mut (&mut entry).take(remaining + 1), &mut file)
            .map_err(|_| invalid_package())?;
        remaining = remaining.checked_sub(copied).ok_or_else(invalid_package)?;
        if relative.file_name().is_some_and(|name| name == "SKILL.md") {
            if relative.components().count() > 2 || manifest.replace(relative.clone()).is_some() {
                return Err(invalid_package());
            }
        }
        files.push(relative);
    }
    let manifest = manifest
        .ok_or_else(|| Failure::new("incompatible", "技能包缺少可供 CodeAgent 识别的 SKILL.md"))?;
    let prefix = manifest.parent().unwrap_or_else(|| Path::new(""));
    if files.iter().any(|file| !file.starts_with(prefix)) {
        return Err(invalid_package());
    }
    let selected = unpacked.join(prefix);
    let name = skill_library::marketplace_skill_name(&selected)
        .map_err(|_| Failure::new("incompatible", "技能包的 SKILL.md 不符合 CodeAgent 格式"))?;
    let ready = temporary.path().join("ready");
    let source = ready.join(&name);
    fs::create_dir(&ready)
        .and_then(|()| fs::rename(selected, &source))
        .map_err(|_| Failure::new("storage", "无法准备技能安装目录"))?;
    let mut files: Vec<_> = files
        .into_iter()
        .map(|file| {
            file.strip_prefix(prefix)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/")
        })
        .collect();
    files.sort();
    Ok(SkillPackage {
        _temporary: temporary,
        source,
        name,
        files,
    })
}

pub(super) struct McpPackage {
    pub definition: MarketplaceDefinition,
    pub endpoint: Option<String>,
    pub credentials: Vec<String>,
}

fn incompatible_mcp() -> Failure {
    Failure::new(
        "incompatible",
        "市场 MCP 的 Streamable HTTP 配置格式不受支持",
    )
}

fn normalize_stdio(config: &Value) -> Result<McpPackage> {
    let invalid = || {
        Failure::new(
            "incompatible",
            "市场 MCP 的 uvx/npx 命令、参数或凭据字段格式不受支持",
        )
    };
    let (runner, stdio) = match (
        config.get("uvx").filter(|v| !v.is_null()),
        config.get("npx").filter(|v| !v.is_null()),
    ) {
        (Some(stdio), None) => ("uvx", stdio),
        (None, Some(stdio)) => ("npx", stdio),
        (Some(_), Some(_)) => {
            return Err(Failure::new(
                "incompatible",
                "此条目提供多种 stdio 启动方式，请在本地 MCP 管理中选择并添加",
            ));
        }
        (None, None) => {
            return Err(Failure::new(
                "incompatible",
                "此条目未提供 Streamable HTTP、uvx 或 npx 配置",
            ));
        }
    };
    let name = string(config, &["name"], 128);
    let command = stdio["command"]
        .as_str()
        .filter(|command| {
            *command == runner
                || command.strip_suffix(".cmd") == Some(runner)
                || command.strip_suffix(".exe") == Some(runner)
        })
        .ok_or_else(invalid)?;
    let args = stdio["args"]
        .as_array()
        .filter(|args| !args.is_empty() && args.len() <= 64)
        .ok_or_else(invalid)?
        .iter()
        .map(|arg| {
            arg.as_str()
                .filter(|arg| arg.len() <= 4096 && !arg.chars().any(char::is_control))
                .map(str::to_owned)
                .ok_or_else(invalid)
        })
        .collect::<Result<Vec<_>>>()?;
    let credentials = if stdio["env"].is_null() {
        Vec::new()
    } else {
        stdio["env"]
            .as_object()
            .filter(|env| env.len() <= 32)
            .ok_or_else(invalid)?
            .keys()
            .map(|key| {
                if key.is_empty()
                    || key.len() > 128
                    || key.contains('=')
                    || key.chars().any(char::is_control)
                {
                    return Err(invalid());
                }
                Ok(key.clone())
            })
            .collect::<Result<Vec<_>>>()?
    };
    if name.is_empty() {
        return Err(invalid());
    }
    Ok(McpPackage {
        definition: MarketplaceDefinition::Stdio {
            name,
            command: command.to_owned(),
            args,
        },
        endpoint: None,
        credentials,
    })
}

fn remote_stdio(remote: &Value, name: &str) -> Result<McpPackage> {
    let invalid = || {
        Failure::new(
            "incompatible",
            "市场 MCP 的启动命令无法安全拆分，请在本地选择并填写程序和参数",
        )
    };
    let command = remote["command"]
        .as_str()
        .filter(|s| s.len() <= 4096)
        .ok_or_else(invalid)?;
    if command
        .chars()
        .any(|c| c.is_control() || "&|<>;`$%^!".contains(c))
    {
        return Err(invalid());
    }
    let mut tokens = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut quoted_word_closed = false;
    for c in command.chars() {
        match (quote, c) {
            (Some(delimiter), c) if delimiter == c => {
                if word.ends_with('\\') || word.is_empty() {
                    return Err(invalid());
                }
                quote = None;
                quoted_word_closed = true;
            }
            (None, '\'' | '"') if word.is_empty() => quote = Some(c),
            (None, '\'' | '"') => return Err(invalid()),
            (None, ' ') if !word.is_empty() => {
                tokens.push(std::mem::take(&mut word));
                quoted_word_closed = false;
            }
            (None, ' ') => {}
            (None, _) if quoted_word_closed => return Err(invalid()),
            _ => word.push(c),
        }
    }
    if quote.is_some() {
        return Err(invalid());
    }
    if !word.is_empty() {
        tokens.push(word);
    }
    let (runner, args) = tokens.split_first().ok_or_else(invalid)?;
    let program = runner
        .strip_suffix(".exe")
        .or_else(|| runner.strip_suffix(".cmd"))
        .unwrap_or(runner);
    if !matches!(program, "uvx" | "npx") {
        return Err(invalid());
    }
    let args = if args.is_empty() {
        remote["args"].clone()
    } else if remote["args"].is_null() {
        json!(args)
    } else {
        return Err(invalid());
    };
    let invokes_shell = args
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .any(|arg| {
            let flag = arg.split('=').next().unwrap_or_default();
            matches!(
                flag,
                "-c" | "--call" | "--shell" | "--shell-mode" | "--script-shell"
            ) || flag.starts_with("-c") && !flag.starts_with("--")
        });
    if invokes_shell {
        return Err(invalid());
    }
    normalize_stdio(
        &json!({"name":name, (program): {"command": runner, "args": args, "env": remote["env"]}}),
    )
}

pub(super) fn normalize_mcp(data: &Value) -> Result<McpPackage> {
    let config = &data["config"];
    let remote = match config["remote"].as_array().map(Vec::as_slice) {
        Some([remote]) => remote,
        Some([]) => return normalize_stdio(config),
        None if config["remote"].is_null() => return normalize_stdio(config),
        _ => {
            return Err(Failure::new(
                "incompatible",
                "市场 MCP 需要且仅能提供一个远程连接配置",
            ));
        }
    };
    let name = string(remote, &["name"], 128);
    let name = if name.is_empty() {
        let configured = string(config, &["name"], 128);
        if configured.is_empty() {
            string(data, &["name"], 128)
        } else {
            configured
        }
    } else {
        name
    };
    let http = (!remote["url"].is_null()
        || (remote["command"].is_null()
            && matches!(
                remote["type"].as_str(),
                Some("streamableHttp" | "streamable-http" | "http")
            )))
    .then(|| normalize_http(data, remote, &name));
    let structured = ["uvx", "npx"]
        .iter()
        .filter(|key| !config[*key].is_null())
        .count();
    let stdio = if structured > 0 {
        let parsed = normalize_stdio(config);
        if structured > 1 {
            return parsed;
        }
        Some(parsed.or_else(|error| {
            if remote["command"].is_null() {
                Err(error)
            } else {
                remote_stdio(remote, &name)
            }
        }))
    } else {
        (!remote["command"].is_null()).then(|| remote_stdio(remote, &name))
    };
    match (http, stdio) {
        (Some(Ok(_)), Some(Ok(_))) => Err(Failure::new(
            "incompatible",
            "此条目提供多种连接方式，请在本地 MCP 管理中选择并添加",
        )),
        (Some(Ok(package)), _) | (_, Some(Ok(package))) => Ok(package),
        (Some(Err(error)), _) | (_, Some(Err(error))) => Err(error),
        _ => Err(incompatible_mcp()),
    }
}

fn selected_server(remote: &Value, name: &str) -> Result<Value> {
    let invalid = || {
        Failure::new(
            "incompatible",
            "市场 MCP 的请求头声明无法匹配唯一服务配置，请在本地 MCP 管理中配置",
        )
    };
    let configuration = match &remote["config"] {
        Value::String(text) if text.len() <= 65_536 => {
            serde_json::from_str(text).map_err(|_| invalid())?
        }
        value => value.clone(),
    };
    let servers = configuration["mcpServers"]
        .as_object()
        .ok_or_else(invalid)?;
    servers
        .get(name)
        .or_else(|| {
            (servers.len() == 1)
                .then(|| servers.values().next())
                .flatten()
        })
        .filter(|server| {
            server.is_object()
                && match (server["url"].as_str(), remote["url"].as_str()) {
                    (Some(nested), Some(outer)) => {
                        nested == outer
                            || Url::parse(nested)
                                .ok()
                                .zip(Url::parse(outer).ok())
                                .is_some_and(|(nested, outer)| nested == outer)
                    }
                    _ => true,
                }
        })
        .cloned()
        .ok_or_else(invalid)
}

fn normalize_headers(remote: &Value, name: &str) -> Result<Vec<(String, &'static str)>> {
    if remote["headers"].is_null() {
        return Ok(vec![]);
    }
    let headers = remote["headers"]
        .as_object()
        .filter(|h| h.len() <= 32)
        .ok_or_else(incompatible_mcp)?;
    let mut nested = None;
    let mut output = Vec::new();
    let mut names = HashSet::new();
    for (header, value) in headers {
        if header.len() > 128 {
            return Err(incompatible_mcp());
        }
        let key = HeaderName::from_bytes(header.as_bytes()).map_err(|_| incompatible_mcp())?;
        if matches!(
            key.as_str(),
            "content-type"
                | "accept"
                | "host"
                | "connection"
                | "content-length"
                | "transfer-encoding"
                | "keep-alive"
                | "te"
                | "trailer"
                | "upgrade"
                | "proxy-authorization"
                | "proxy-connection"
                | "proxy-authenticate"
                | "mcp-protocol-version"
                | "mcp-session-id"
                | "last-event-id"
        ) {
            continue;
        }
        if !names.insert(key.clone()) {
            return Err(incompatible_mcp());
        }
        let value = if value["type"].as_str() == Some("string") {
            if nested.is_none() {
                nested = Some(selected_server(remote, name)?);
            }
            let mut matches = nested
                .as_ref()
                .and_then(|value| value["headers"].as_object())
                .into_iter()
                .flatten()
                .filter(|(header, _)| header.eq_ignore_ascii_case(key.as_str()));
            let value = matches.next().and_then(|(_, value)| value.as_str());
            if matches.next().is_some() {
                return Err(incompatible_mcp());
            }
            value
        } else {
            value.as_str()
        }
        .ok_or_else(|| {
            Failure::new(
                "incompatible",
                "市场 MCP 缺少与请求头声明匹配的配置，请在本地 MCP 管理中配置",
            )
        })?;
        // 市场值只用于识别前缀，实际请求头一律读取本地凭据。
        let prefix = if value.starts_with("Bearer ") {
            "Bearer "
        } else if value.starts_with("Basic ") {
            "Basic "
        } else {
            ""
        };
        output.push((key.to_string(), prefix));
    }
    Ok(output)
}

fn normalize_http(data: &Value, remote: &Value, name: &str) -> Result<McpPackage> {
    if !matches!(
        remote["type"].as_str(),
        Some("streamableHttp" | "streamable-http" | "http")
    ) || name.is_empty()
    {
        return Err(incompatible_mcp());
    }
    let endpoint = remote["url"]
        .as_str()
        .filter(|s| s.len() <= 2048)
        .unwrap_or_default();
    let url = Url::parse(endpoint).ok();
    let has_sensitive_query = url.as_ref().is_some_and(has_credential_query)
        || (url.is_none()
            && endpoint.split_once('?').is_some_and(|(_, query)| {
                let mut diagnostic_url = Url::parse("https://example.invalid").expect("固定 URL");
                diagnostic_url.set_query(Some(query.split('#').next().unwrap_or_default()));
                has_credential_query(&diagnostic_url)
            }));
    if has_sensitive_query {
        return Err(Failure::new(
            "incompatible",
            "此 MCP 将凭据放在地址查询参数中，当前 Managed MCP 仅支持通过请求头配置凭据",
        ));
    }
    let headers = normalize_headers(remote, name);
    let is_template = ["{", "}", "<", ">", "服务器地址", "粘贴到这里"]
        .iter()
        .any(|marker| endpoint.contains(marker))
        || endpoint
            .split_once("__")
            .is_some_and(|(_, tail)| tail.contains("__"));
    let Some(url) = url.filter(|_| !is_template && display_url(endpoint).is_some()) else {
        let mut error = Failure::new(
            "incompatible",
            "该 MCP 地址需在本地手动填写，请输入实际的 HTTP 或 HTTPS 服务地址",
        );
        error.manual_configuration = Some(Box::new(ManualMcpConfiguration {
            name: name.to_owned(),
            headers: headers
                .unwrap_or_default()
                .into_iter()
                .map(|(name, _)| name)
                .collect(),
        }));
        return Err(error);
    };
    let mut references = Vec::new();
    let mut credentials = Vec::new();
    for (key, prefix) in headers? {
        if url.scheme() != "https" {
            return Err(Failure::new(
                "incompatible",
                "需要凭据的市场 MCP 必须使用 HTTPS 地址",
            ));
        }
        let reference = format!("aaw/agentcenter/mcp/{name}/{key}");
        references.push(
            json!({ "name": key, "source": "system", "reference": reference, "prefix": prefix }),
        );
        credentials.push(key);
    }
    let definition = serde_json::from_value(json!({
        "name": name,
        "transport": "http",
        "url": url.as_str(),
        "description": string(data, &["description"], 1024),
        "headers": references,
    }))
    .map_err(|_| incompatible_mcp())?;
    Ok(McpPackage {
        definition: MarketplaceDefinition::Http(definition),
        endpoint: Some(url.to_string()),
        credentials,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn archive_paths_stay_within_the_temporary_tree() {
        for item in [
            "/absolute",
            "../escape",
            "a/../escape",
            "C:/drive",
            "foo\\file",
            "NUL",
            "x/COM1.txt",
        ] {
            assert!(path(item.as_bytes(), false).is_err());
        }
        assert_eq!(
            path(b"skill/references/info.md", false).unwrap(),
            PathBuf::from("skill/references/info.md")
        );
    }

    #[test]
    fn real_zip_requires_one_skill_manifest_and_stages_using_its_name() {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        writer.start_file("market-id/SKILL.md", options).unwrap();
        writer
            .write_all(b"---\nname: sample-skill\ndescription: Sample skill\n---\nInstructions")
            .unwrap();
        writer
            .start_file("market-id/references/example.md", options)
            .unwrap();
        writer.write_all(b"Reference").unwrap();
        let staged = unpack(writer.finish().unwrap().into_inner()).unwrap();
        assert_eq!(staged.name, "sample-skill");
        assert_eq!(staged.files, ["SKILL.md", "references/example.md"]);
        assert!(staged.source.join("SKILL.md").is_file());
        let home = tempfile::tempdir().unwrap();
        let dest = skill_library::marketplace_skill_target(home.path(), &staged.name).unwrap();
        assert!(!dest.exists());
        assert_eq!(
            skill_library::marketplace_skill_install(home.path(), &staged.source).unwrap(),
            "sample-skill"
        );
        assert!(dest.join("sample-skill/SKILL.md").is_file());
        assert!(skill_library::marketplace_skill_install(home.path(), &staged.source).is_err());
    }

    #[test]
    fn mcp_discards_values_and_rejects_multiple_connections_or_credentials_over_http() {
        let remote = json!({"name": "samples", "type": "streamableHttp", "url": "https://example.com/mcp", "headers": {"Authorization": "Bearer hidden-value"}});
        let mapped = normalize_mcp(&json!({"config":{"remote":[remote.clone()]}})).unwrap();
        assert_eq!(mapped.credentials, ["authorization"]);
        let MarketplaceDefinition::Http(definition) = mapped.definition else {
            panic!("应返回 HTTP 配置")
        };
        assert!(
            !serde_json::to_string(&definition)
                .unwrap()
                .contains("hidden-value")
        );
        assert!(
            normalize_mcp(&json!({"config":{"remote":[remote.clone(), remote.clone()]}})).is_err()
        );
        let mut http = remote;
        http["url"] = json!("http://example.com/mcp");
        assert!(normalize_mcp(&json!({"config":{"remote":[http]}})).is_err());
    }

    #[test]
    fn mcp_resolves_declared_headers_in_the_matching_nested_server() {
        let mut remote = json!({
            "name": "agentspace", "type": "streamableHttp", "url": "https://example.com/mcp?workspace=demo",
            "headers": {
                "X-AUTH-TOKEN": {"type":"string"}, "X-AGENTSPACE-SPACE-ID": {"type":"string"},
                "X-HW-ID": "upstream-local-id", "Host": "ignored.example.com"
            },
            "config": {"mcpServers": {
                "another": {"headers": {"X-AUTH-TOKEN": "Basic __WRONG__"}},
                "agentspace": {"headers": {
                    "x-auth-token": "Bearer __X_AUTH_TOKEN__", "X-AGENTSPACE-SPACE-ID": "{{SPACE}}",
                    "Cookie": "__UNDECLARED__"
                }}
            }}
        });
        remote["config"] = json!(remote["config"].to_string());
        let mapped = normalize_mcp(&json!({"config":{"remote":[remote.clone()]}})).unwrap();
        assert_eq!(
            mapped.endpoint.as_deref(),
            Some("https://example.com/mcp?workspace=demo")
        );
        assert_eq!(
            mapped.credentials,
            ["x-agentspace-space-id", "x-auth-token", "x-hw-id"]
        );
        let MarketplaceDefinition::Http(definition) = mapped.definition else {
            panic!("应返回 HTTP 配置")
        };
        let serialized = serde_json::to_string(&definition).unwrap();
        assert!(serialized.contains("Bearer "));
        for value in [
            "upstream-local-id",
            "__X_AUTH_TOKEN__",
            "__UNDECLARED__",
            "ignored.example.com",
            "Basic ",
        ] {
            assert!(!serialized.contains(value));
        }
        remote["name"] = json!("missing");
        assert!(normalize_mcp(&json!({"config":{"remote":[remote]}})).is_err());
    }

    #[test]
    fn mcp_classifies_remote_commands_and_reports_conflicting_transports() {
        let mut remote = json!({"name":"sample", "type":"http", "command":"uvx --from sample-tool sample-tool --label \"demo label\""});
        let mapped = normalize_mcp(&json!({"config":{"remote":[remote.clone()]}})).unwrap();
        let MarketplaceDefinition::Stdio { command, args, .. } = mapped.definition else {
            panic!("应返回 stdio 配置")
        };
        assert_eq!(command, "uvx");
        assert_eq!(
            args,
            [
                "--from",
                "sample-tool",
                "sample-tool",
                "--label",
                "demo label"
            ]
        );
        remote["url"] = json!("https://example.com/mcp");
        let error = normalize_mcp(&json!({"config":{"remote":[remote]}}))
            .err()
            .unwrap();
        assert!(error.message.contains("多种连接方式"));
        for raw in [
            "npx sample && other",
            "npx --call sample",
            "uvx \"broken",
            "uvx \"mixed\"word",
        ] {
            let value = json!({"config":{"remote":[{"name":"sample", "command":raw}]}});
            assert!(normalize_mcp(&value).is_err());
        }
        let structured_args = json!({"config":{"remote":[{"name":"sample", "command":"npx", "args":["--call", "sample"]}]}});
        assert!(normalize_mcp(&structured_args).is_err());
    }

    #[test]
    fn mcp_template_returns_only_manual_fields_and_sensitive_queries_remain_blocked() {
        let mut remote = json!({"name":"sample", "type":"http", "url":"https://{{server}}/mcp", "headers":{"X-HW-ID":"private-id"}});
        let error = normalize_mcp(&json!({"config":{"remote":[remote.clone()]}}))
            .err()
            .unwrap();
        assert!(error.message.contains("手动填写"));
        let draft = serde_json::to_value(error.manual_configuration.unwrap()).unwrap();
        assert_eq!(draft, json!({"name":"sample", "headers":["x-hw-id"]}));
        for url in [
            "http://服务器地址:18610/mcp/?token=把管理员给你的TOKEN粘贴到这里",
            "https://{{server}}/mcp?%74oken=unshown",
        ] {
            remote["url"] = json!(url);
            let error = normalize_mcp(&json!({"config":{"remote":[remote.clone()]}}))
                .err()
                .unwrap();
            assert!(error.message.contains("查询参数"));
            assert!(error.manual_configuration.is_none());
        }
    }
}
