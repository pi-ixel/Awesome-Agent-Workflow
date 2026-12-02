use super::{Failure, Result, http::string};
use crate::{mcp_management::MarketplaceDefinition, skill_library};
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

fn is_credential(name: &str) -> bool {
    let compact: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    [
        "authorization",
        "cookie",
        "token",
        "secret",
        "password",
        "apikey",
        "credential",
        "accesskey",
    ]
    .iter()
    .any(|key| compact.contains(key))
        || name
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|word| word.eq_ignore_ascii_case("ak") || word.eq_ignore_ascii_case("sk"))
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
    if !matches!(
        remote["type"].as_str(),
        Some("streamableHttp" | "streamable-http" | "http")
    ) || !remote["command"].is_null()
    {
        return Err(incompatible_mcp());
    }
    let name = string(remote, &["name"], 128);
    let name = if name.is_empty() {
        string(config, &["name"], 128)
    } else {
        name
    };
    let endpoint = remote["url"]
        .as_str()
        .filter(|s| s.len() <= 2048)
        .ok_or_else(incompatible_mcp)?;
    let url = Url::parse(endpoint).map_err(|_| incompatible_mcp())?;
    // 市场地址可能含凭据。仅接受可直接展示的连接地址。
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() {
        return Err(Failure::new(
            "incompatible",
            "市场 MCP 的连接地址含查询参数或用户凭据，请在本地 MCP 管理中配置",
        ));
    }
    if name.is_empty()
        || !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || url.fragment().is_some()
    {
        return Err(incompatible_mcp());
    }
    let mut references = Vec::new();
    let mut credentials = Vec::new();
    if !remote["headers"].is_null() {
        let headers = remote["headers"]
            .as_object()
            .filter(|h| h.len() <= 32)
            .ok_or_else(incompatible_mcp)?;
        for (header, value) in headers {
            let key = HeaderName::from_bytes(header.as_bytes()).map_err(|_| incompatible_mcp())?;
            if matches!(key.as_str(), "content-type" | "accept") {
                continue;
            }
            let value = value.as_str().ok_or_else(incompatible_mcp)?;
            let bare = value
                .strip_prefix("Bearer ")
                .or_else(|| value.strip_prefix("Basic "))
                .unwrap_or(value);
            let placeholder = bare
                .strip_prefix("{{")
                .and_then(|s| s.strip_suffix("}}"))
                .or_else(|| bare.strip_prefix("__").and_then(|s| s.strip_suffix("__")))
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 96);
            if !is_credential(key.as_str()) && placeholder.is_none() {
                return Err(Failure::new(
                    "incompatible",
                    "市场 MCP 含不支持自动导入的自定义请求头，请在本地 MCP 管理中配置",
                ));
            }
            if url.scheme() != "https" {
                return Err(Failure::new(
                    "incompatible",
                    "需要凭据的市场 MCP 必须使用 HTTPS 地址",
                ));
            }
            // 用户配置本地凭据引用，市场返回的值始终丢弃。
            let reference = format!("aaw/agentcenter/mcp/{name}/{}", key.as_str());
            let prefix = if value.starts_with("Bearer ") {
                "Bearer "
            } else if value.starts_with("Basic ") {
                "Basic "
            } else {
                ""
            };
            references.push(json!({ "name": key.as_str(), "source": "system", "reference": reference, "prefix": prefix }));
            credentials.push(key.to_string());
        }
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
}
