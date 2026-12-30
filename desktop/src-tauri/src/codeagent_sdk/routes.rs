//! #704 的参数为扁平对象。只有这里列出的路径、查询和请求体字段能进入 HTTP。
use reqwest::{Client, Method, RequestBuilder, Url};
use serde_json::{Map, Value};
use std::path::Path;

use super::{Result, invalid, unsupported};

struct Route {
    method: Method,
    path: &'static str,
    project: bool,
    query: &'static [&'static str],
    body: &'static [&'static str],
}

const CONFIG: &[&str] = &[
    "$schema",
    "model",
    "permission",
    "provider",
    "agent",
    "command",
    "mcp",
    "tools",
    "instructions",
    "plugin",
    "disabled_providers",
    "enabled_providers",
    "server",
    "env",
    "enterprise",
    "hooks",
    "worktree",
    "sandbox",
    "temperature",
    "topP",
    "frequencyPenalty",
    "presencePenalty",
    "availableModels",
    "modelOverrides",
    "permissions",
    "mcpServers",
    "language",
    "outputStyle",
    "sensitiveFilePatterns",
];

pub(super) const MESSAGE_PAGE: &str = "session.messages";
fn route(name: &str) -> Result<Route> {
    // 前缀 ! 表示必传字段。路径中的占位符也必传。
    let project = |method, path, query, body| Route {
        method,
        path,
        project: true,
        query,
        body,
    };
    let server = |method, path, query, body| Route {
        method,
        path,
        project: false,
        query,
        body,
    };
    const GET: Method = Method::GET;
    const POST: Method = Method::POST;
    const PATCH: Method = Method::PATCH;
    const DELETE: Method = Method::DELETE;
    Ok(match name {
        "global.health" => server(GET, "global/health", &[], &[]),
        "global.config.get" => server(GET, "global/config", &[], &[]),
        "global.config.update" => server(PATCH, "global/config", &[], CONFIG),
        "session.list" => project(
            GET,
            "session",
            &["scope", "path", "roots", "start", "search", "limit"],
            &[],
        ),
        "session.create" => project(
            POST,
            "session",
            &[],
            &[
                "parentID",
                "title",
                "agent",
                "model",
                "metadata",
                "permission",
                "permission_mode",
                "workspaceID",
            ],
        ),
        "session.get" => project(GET, "session/{sessionID}", &[], &[]),
        "session.update" => project(
            PATCH,
            "session/{sessionID}",
            &[],
            &["title", "metadata", "permission", "permission_mode", "time"],
        ),
        "session.delete" => project(DELETE, "session/{sessionID}", &[], &[]),
        "session.status" => project(GET, "session/status", &[], &[]),
        MESSAGE_PAGE => project(
            GET,
            "session/{sessionID}/message",
            &["limit", "before"],
            &[],
        ),
        "session.promptAsync" => project(
            POST,
            "session/{sessionID}/prompt_async",
            &[],
            &[
                "messageID",
                "model",
                "agent",
                "noReply",
                "tools",
                "format",
                "system",
                "variant",
                "access_mode",
                "permission_mode",
                "!parts",
                "thinking_config",
            ],
        ),
        "session.abort" => project(POST, "session/{sessionID}/abort", &[], &[]),
        "session.command" => project(
            POST,
            "session/{sessionID}/command",
            &[],
            &[
                "messageID",
                "agent",
                "model",
                "arguments",
                "command",
                "variant",
                "parts",
            ],
        ),
        "session.context" => project(GET, "session/{sessionID}/context", &[], &[]),
        "session.fork" => project(POST, "session/{sessionID}/fork", &[], &["messageID"]),
        "session.diff" => server(GET, "session/{sessionID}/diff", &["messageID"], &[]),
        "session.summarize" => project(
            POST,
            "session/{sessionID}/summarize",
            &[],
            &["!providerID", "!modelID", "auto"],
        ),
        "session.children" => project(GET, "session/{sessionID}/children", &[], &[]),
        "session.revert" => project(
            POST,
            "session/{sessionID}/revert",
            &[],
            &["!messageID", "partID"],
        ),
        "workspaces.list" => server(GET, "workspaces", &["cursor", "limit", "cwd"], &[]),
        "workspaces.create" => server(
            POST,
            "workspaces",
            &[],
            &["!cwd", "additional_roots", "env", "permission_policy"],
        ),
        "workspaces.get" => server(GET, "workspaces/{workspaceId}", &[], &[]),
        "workspaces.agents" => server(GET, "workspaces/{workspaceId}/agents", &[], &[]),
        "workspaces.commands" => server(GET, "workspaces/{workspaceId}/commands", &[], &[]),
        "workspaces.skills" => server(GET, "workspaces/{workspaceId}/skills", &["cursor"], &[]),
        "workspaces.tools" => server(GET, "workspaces/{workspaceId}/tools", &["cursor"], &[]),
        "find.files" => project(GET, "find/file", &["!query", "dirs", "type", "limit"], &[]),
        "permission.list" => project(GET, "permission", &[], &[]),
        "permission.reply" => project(
            POST,
            "permission/{requestID}/reply",
            &[],
            &["!reply", "message"],
        ),
        "question.list" => project(GET, "question", &[], &[]),
        "question.reply" => project(POST, "question/{requestID}/reply", &[], &["!answers"]),
        "question.reject" => project(POST, "question/{requestID}/reject", &[], &[]),
        "provider.list" => project(GET, "provider", &[], &[]),
        "provider.auth" => server(GET, "provider/auth", &[], &[]),
        "config.get" => project(GET, "config", &[], &[]),
        "config.update" => project(PATCH, "config", &[], CONFIG),
        "config.providers" => project(GET, "config/providers", &[], &[]),
        "mcp.status" => project(GET, "mcp", &[], &[]),
        "mcp.add" => project(
            POST,
            "mcp",
            &[],
            &[
                "!source",
                "mcpId",
                "version",
                "scope",
                "name",
                "isOverWrite",
                "config",
            ],
        ),
        "mcp.remove" => project(DELETE, "mcp/{name}", &["scope"], &[]),
        "mcp.connect" => project(POST, "mcp/{name}/connect", &[], &[]),
        "mcp.disconnect" => project(POST, "mcp/{name}/disconnect", &[], &[]),
        "skill.list" => project(GET, "skill", &[], &[]),
        "skills.add" => server(
            POST,
            "skills/add",
            &[],
            &["!id", "version", "scope", "isOverWrite"],
        ),
        "skills.remove" => server(DELETE, "skills", &[], &["!id", "scope"]),
        "skills.exists" => server(GET, "skills/exists", &["!id", "isProject"], &[]),
        "skills.enable" => server(POST, "skills/enable", &[], &["!id"]),
        "skills.disable" => server(POST, "skills/disable", &[], &["!id"]),
        "instance.dispose" => project(POST, "instance/dispose", &[], &[]),
        "app.log" => project(
            POST,
            "log",
            &[],
            &["!service", "!level", "!message", "extra"],
        ),
        "app.agents" => project(GET, "agent", &[], &[]),
        "command.list" => project(GET, "command", &[], &[]),
        "server.reload" => project(POST, "server/reload", &[], &["scope", "types"]),
        _ => return Err(unsupported("未知 SDK 方法或需要使用事件订阅")),
    })
}

fn nonempty(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| !s.trim().is_empty() && !s.contains('\0'))
}

fn strings(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|a| a.iter().all(Value::is_string))
}

fn valid(method: &str, field: &str, v: &Value) -> bool {
    let s = v.as_str().unwrap_or_default();
    let config = matches!(method, "global.config.update" | "config.update");
    match field {
        "directory" | "cwd" => nonempty(v) && Path::new(s).is_absolute(),
        "workspace" | "workspaceID" => nonempty(v) && s.trim() != "default",
        "parentID" | "messageID" | "partID" | "providerID" | "modelID" | "id" | "mcpId"
        | "name" | "service" | "before" => nonempty(v),
        "limit" => v.as_u64().is_some_and(|n| (1..=1000).contains(&n)),
        "start" => v.is_u64(),
        "roots" => v.is_boolean() || matches!(s, "true" | "false"),
        "dirs" => v.is_string() || strings(v),
        "type" => matches!(s, "file" | "directory"),
        "scope" => match method {
            "mcp.add" | "mcp.remove" => matches!(s, "local" | "project" | "user"),
            "session.list" => s == "project",
            "server.reload" => matches!(s, "user" | "project" | "all"),
            _ => matches!(s, "user" | "project"),
        },
        "reply" => matches!(s, "once" | "always" | "reject"),
        "source" => matches!(s, "market" | "config"),
        "level" => matches!(s, "debug" | "info" | "error" | "warn"),
        "access_mode" => matches!(s, "read" | "write"),
        "permission_mode" => matches!(
            s,
            "default" | "acceptEdits" | "bypassPermissions" | "dontAsk"
        ),
        "types" => v.as_array().is_some_and(|a| {
            a.iter().all(|t| {
                matches!(
                    t.as_str(),
                    Some("skills" | "commands" | "agents" | "extensions" | "mcp" | "plugins")
                )
            })
        }),
        "answers" => v
            .as_array()
            .is_some_and(|a| !a.is_empty() && a.iter().all(strings)),
        "parts" => v.as_array().is_some_and(|a| {
            (method != "session.promptAsync" || !a.is_empty())
                && a.iter().all(|p| nonempty(&p["type"]))
        }),
        "model" if method == "session.promptAsync" => {
            nonempty(&v["providerID"]) && nonempty(&v["modelID"])
        }
        "model" if method == "session.create" => nonempty(&v["providerID"]) && nonempty(&v["id"]),
        "tools" if !config => v
            .as_object()
            .is_some_and(|o| o.values().all(Value::is_boolean)),
        "permission" if !config => v.as_array().is_some_and(|a| a.iter().all(Value::is_object)),
        "agent" | "command" if !config => v.is_string(),
        "noReply" | "auto" | "isOverWrite" | "isProject" => v.is_boolean(),
        "temperature" | "topP" | "frequencyPenalty" | "presencePenalty" => v.is_number(),
        "additional_roots" | "instructions" | "disabled_providers" | "enabled_providers"
        | "availableModels" => strings(v),
        "plugin" => v.is_array(),
        "permission"
        | "provider"
        | "agent"
        | "command"
        | "mcp"
        | "tools"
        | "server"
        | "env"
        | "enterprise"
        | "hooks"
        | "worktree"
        | "sandbox"
        | "modelOverrides"
        | "permissions"
        | "mcpServers"
        | "sensitiveFilePatterns"
        | "metadata"
        | "time"
        | "thinking_config"
        | "format"
        | "config"
        | "extra"
        | "permission_policy" => v.is_object(),
        _ => v.is_string(),
    }
}

fn take(params: &mut Map<String, Value>, method: &str, spec: &str) -> Result<Option<Value>> {
    let field = spec.trim_start_matches('!');
    let value = params.remove(field);
    if value
        .as_ref()
        .map_or(spec.starts_with('!'), |v| !valid(method, field, v))
    {
        return Err(invalid(&format!("缺少或无效的 SDK 参数 {field}")));
    }
    Ok(value)
}

fn build(
    client: &Client,
    base: &Url,
    method: &str,
    route: Route,
    mut params: Map<String, Value>,
) -> Result<RequestBuilder> {
    let mut url = base.clone();
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|_| invalid("SDK 地址无效"))?;
        path.pop_if_empty();
        for segment in route.path.split('/') {
            if let Some(key) = segment.strip_prefix('{').and_then(|k| k.strip_suffix('}')) {
                let id = params
                    .remove(key)
                    .ok_or_else(|| invalid("缺少 SDK 路径参数"))?;
                let id = id
                    .as_str()
                    .ok_or_else(|| invalid("SDK 路径参数类型不正确"))?;
                if id.trim().is_empty()
                    || id.len() > 512
                    || matches!(id, "." | "..")
                    || id.contains(['/', '\\', '%', '#', '?'])
                    || id.chars().any(char::is_control)
                    || (key == "workspaceId" && id.trim() == "default")
                    || (key == "sessionID" && id == "status")
                {
                    return Err(invalid("SDK 路径参数无效"));
                }
                path.push(id);
            } else {
                path.push(segment);
            }
        }
    }
    if params.get("workspace") == Some(&Value::Null) && route.project {
        params.remove("workspace");
    }
    let project_keys: &[&str] = if route.project {
        &["!directory", "workspace"]
    } else {
        &[]
    };
    let mut req = client.request(route.method, url);
    for spec in project_keys.iter().chain(route.query) {
        if let Some(v) = take(&mut params, method, spec)? {
            let key = spec.trim_start_matches('!');
            if let Some(values) = v.as_array() {
                for item in values {
                    req = req.query(&[(key, item)]);
                }
            } else {
                req = req.query(&[(key, v)]);
            }
        }
    }
    if !route.body.is_empty() {
        let mut body = Map::new();
        for spec in route.body {
            if let Some(v) = take(&mut params, method, spec)? {
                body.insert(spec.trim_start_matches('!').into(), v);
            }
        }
        if method == "mcp.add"
            && ((body["source"] == "market" && !body.contains_key("mcpId"))
                || (body["source"] == "config" && !body.contains_key("config")))
        {
            return Err(invalid("MCP 来源与配置不符"));
        }
        req = req.json(&body);
    }
    if !params.is_empty() {
        return Err(invalid("SDK 参数不在接口允许范围内"));
    }
    Ok(req)
}

pub(super) fn request(
    client: &Client,
    base: &Url,
    method: &str,
    params: Map<String, Value>,
) -> Result<RequestBuilder> {
    let route = route(method)?;
    // 即使是自启服务，WebView 的通用请求也无法证明该项目没有其他会话。
    if method == "instance.dispose" {
        return Err(unsupported("未确认项目独占，不允许销毁 CodeAgent 实例"));
    }
    build(client, base, method, route, params)
}

pub(super) fn stream(
    client: &Client,
    base: &Url,
    directory: String,
    workspace: Option<String>,
) -> Result<RequestBuilder> {
    let project = !directory.is_empty();
    let path = if project { "event" } else { "global/event" };
    let mut params = Map::new();
    if project {
        params.insert("directory".into(), Value::String(directory));
    }
    if let Some(workspace) = workspace {
        params.insert("workspace".into(), Value::String(workspace));
    }
    build(
        client,
        base,
        path,
        Route {
            method: Method::GET,
            path,
            project,
            query: &[],
            body: &[],
        },
        params,
    )
}
