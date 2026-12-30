//! 从本机会话记录里取证据（供 Supervisor 核对“做完了”是不是真的）。
//!
//! - `session_tool_calls`：运行过的命令、输出、退出码和改过的文件，按先后给出；
//! - `session_quote_find`：一句话在会话里是谁说的、或出现在哪次工具输出里，用来核对引用；
//! - 只读本地记录，不启动 Agent。
use crate::{
    session_inspect::{read_snapshot_items, truncate_chars},
    storage_location::data_dir,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_CALLS: usize = 200;
const DEFAULT_OUTPUT: usize = 1_200;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallsRequest {
    scope: String,
    /// 从这个时间（ISO，含）起。
    from: Option<String>,
    from_turn: Option<usize>,
    /// 只要改动东西或运行命令的。
    #[serde(default)]
    only_actions: bool,
    /// 命令或输出里要有这个词。
    query: Option<String>,
    limit: Option<usize>,
    /// 一次输出最多多少字，留开头和结尾。
    max_output: Option<usize>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallRecord {
    turn: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<String>,
    title: String,
    kind: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    output: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit_code: Option<i64>,
    files: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallsPage {
    found: bool,
    /// 一共符合多少次；比 `calls` 多时，留下的是最近的。
    total: usize,
    calls: Vec<ToolCallRecord>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteHit {
    scope: String,
    turn: usize,
    /// user 用户说的、assistant 会话说的、tool 工具的输出、
    /// plugin 应用替人发的消息（不算用户说的）。
    source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit_code: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<String>,
}

fn str_of<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

/// 各 Agent 的输出放在不同的字段里，取第一个有内容的。
fn output_of(item: &Value) -> String {
    fn from_raw(raw: &Value) -> Option<String> {
        match raw {
            Value::String(text) => (!text.trim().is_empty()).then(|| text.clone()),
            Value::Object(_) => {
                for key in [
                    "aggregatedOutput",
                    "aggregated_output",
                    "formatted_output",
                    "output",
                    "content",
                    "text",
                    "message",
                    "error",
                    "result",
                ] {
                    if let Some(text) = raw.get(key).and_then(from_raw) {
                        return Some(text);
                    }
                }
                let parts: Vec<_> = ["stdout", "stderr"]
                    .iter()
                    .filter_map(|key| str_of(raw, key))
                    .collect();
                (!parts.is_empty()).then(|| parts.join("\n"))
            }
            Value::Array(list) => {
                let parts: Vec<_> = list.iter().filter_map(from_raw).collect();
                (!parts.is_empty()).then(|| parts.join("\n"))
            }
            _ => None,
        }
    }
    item.get("rawOutput")
        .and_then(from_raw)
        .or_else(|| item.get("content").and_then(from_raw))
        .or_else(|| str_of(item, "resultSummary").map(str::to_string))
        .unwrap_or_default()
}

fn exit_code_of(item: &Value) -> Option<i64> {
    let raw = item.get("rawOutput")?;
    for key in ["exitCode", "exit_code", "exit"] {
        for holder in [Some(raw), raw.get("metadata")].into_iter().flatten() {
            if let Some(code) = holder.get(key).and_then(Value::as_i64) {
                return Some(code);
            }
        }
    }
    raw.as_str().and_then(written_exit_code)
}

/// 有的 Agent 把退出码写在输出的最后一行，如 `[exit_code: 1]`。
fn written_exit_code(output: &str) -> Option<i64> {
    let last = output.trim_end().lines().last()?.trim();
    let last = last.trim_start_matches('[').trim_end_matches(']');
    let lower = last.to_ascii_lowercase();
    let code = lower
        .strip_prefix("exit_code")
        .or_else(|| lower.strip_prefix("exit code"))?;
    code.trim_start_matches(':').trim().parse().ok()
}

fn command_of(item: &Value) -> Option<String> {
    let input = item.get("rawInput")?;
    for key in ["command", "cmd", "script"] {
        match input.get(key) {
            Some(Value::String(text)) if !text.trim().is_empty() => {
                return Some(text.trim().to_string());
            }
            Some(Value::Array(parts)) => {
                let parts: Vec<_> = parts.iter().filter_map(Value::as_str).collect();
                if !parts.is_empty() {
                    return Some(parts.join(" "));
                }
            }
            _ => {}
        }
    }
    None
}

fn files_of(item: &Value) -> Vec<String> {
    let mut files: Vec<String> = Vec::new();
    let mut add = |path: Option<&str>| {
        if let Some(path) = path {
            if !files.iter().any(|known| known == path) {
                files.push(path.to_string());
            }
        }
    };
    add(item.get("edit").and_then(|edit| str_of(edit, "path")));
    for change in item
        .pointer("/rawInput/changes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        add(str_of(change, "path"));
    }
    for location in item
        .get("locations")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        add(str_of(location, "path"));
    }
    files.truncate(12);
    files
}

/// 中间省略：测试结果多在结尾，命令回显多在开头。
pub(crate) fn clip_middle(text: &str, max: usize) -> String {
    let text = text.trim();
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let head = max / 3;
    let tail = max - head;
    format!(
        "{}\n…（省略 {} 字）…\n{}",
        text.chars().take(head).collect::<String>().trim_end(),
        count - head - tail,
        text.chars()
            .skip(count - tail)
            .collect::<String>()
            .trim_start()
    )
}

/// 时间没记在条目上时，用工具自己的开始时间（毫秒）。
fn at_of(item: &Value) -> Option<String> {
    str_of(item, "createdAt").map(str::to_string).or_else(|| {
        let ms = item.get("startedAt").and_then(Value::as_i64)?;
        chrono::DateTime::from_timestamp_millis(ms)
            .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
    })
}

fn tool_calls(items: &[Value], request: &ToolCallsRequest) -> (usize, Vec<ToolCallRecord>) {
    let needle = request
        .query
        .as_deref()
        .map(str::trim)
        .filter(|query| !query.is_empty())
        .map(str::to_lowercase);
    let max_output = request
        .max_output
        .unwrap_or(DEFAULT_OUTPUT)
        .clamp(0, 20_000);
    let limit = request.limit.unwrap_or(40).clamp(1, MAX_CALLS);
    let mut turn = 0;
    let mut last_at: Option<String> = None;
    let mut found = Vec::new();
    for item in items {
        let at = at_of(item);
        if at.is_some() {
            last_at.clone_from(&at);
        }
        match str_of(item, "kind") {
            Some("user") => turn += 1,
            Some("tool") => {
                let at = at.or_else(|| last_at.clone());
                let kind = str_of(item, "toolKind").unwrap_or("").to_string();
                let is_action = item.get("edit").is_some()
                    || matches!(kind.as_str(), "edit" | "delete" | "move" | "execute");
                if request.only_actions && !is_action
                    || request.from_turn.is_some_and(|from| turn < from)
                    || request
                        .from
                        .as_deref()
                        .is_some_and(|from| at.as_deref().is_none_or(|at| at < from))
                {
                    continue;
                }
                let command = command_of(item);
                let title = str_of(item, "title")
                    .or_else(|| str_of(item, "toolName"))
                    .unwrap_or("工具")
                    .to_string();
                let output = output_of(item);
                if let Some(needle) = &needle {
                    let has = |text: &str| text.to_lowercase().contains(needle);
                    if !has(&title) && !command.as_deref().is_some_and(has) && !has(&output) {
                        continue;
                    }
                }
                found.push(ToolCallRecord {
                    turn: turn.max(1),
                    at,
                    title: truncate_chars(&title, 300),
                    kind,
                    status: str_of(item, "status").unwrap_or("").to_string(),
                    command: command.map(|command| truncate_chars(&command, 600)),
                    output: clip_middle(&output, max_output),
                    exit_code: exit_code_of(item),
                    files: files_of(item),
                });
            }
            _ => {}
        }
    }
    let total = found.len();
    (total, found.split_off(total.saturating_sub(limit)))
}

/// 只比较文字，不管空白、大小写、引号和常见的 Markdown 标记。
pub(crate) fn plain(text: &str) -> String {
    text.chars()
        .filter(|c| {
            !c.is_whitespace()
                && !matches!(c, '`' | '*' | '"' | '\'' | '“' | '”' | '‘' | '’' | '「' | '」')
        })
        .flat_map(char::to_lowercase)
        .collect()
}

fn find_quote(scope: &str, items: &[Value], quote: &str) -> Vec<QuoteHit> {
    let needle = plain(quote);
    if needle.chars().count() < 2 {
        return Vec::new();
    }
    let mut turn = 0;
    let mut hits = Vec::new();
    for item in items {
        let mut add = |source: &'static str, turn: usize| {
            hits.push(QuoteHit {
                scope: scope.to_string(),
                turn: turn.max(1),
                source,
                title: (source == "tool")
                    .then(|| str_of(item, "title").map(|title| truncate_chars(title, 300)))
                    .flatten(),
                status: (source == "tool")
                    .then(|| str_of(item, "status").map(str::to_string))
                    .flatten(),
                exit_code: (source == "tool").then(|| exit_code_of(item)).flatten(),
                at: at_of(item),
            });
        };
        match str_of(item, "kind") {
            Some("user") => {
                turn += 1;
                // 插件替人发的消息里，只有能看到的那句可能是人说的，折叠的说明不算；
                // 整条由插件写的（如 Supervisor 说的）另标出来。
                let source = item.pointer("/display/source").and_then(Value::as_str);
                let visible = item.pointer("/display/visible").and_then(Value::as_str);
                let body = visible.or_else(|| str_of(item, "text")).unwrap_or("");
                if plain(body).contains(&needle) {
                    add(
                        if source == Some("supervisor") {
                            "plugin"
                        } else {
                            "user"
                        },
                        turn,
                    );
                }
            }
            Some("assistant") if plain(str_of(item, "text").unwrap_or("")).contains(&needle) => {
                add("assistant", turn);
            }
            Some("tool") => {
                let title = str_of(item, "title").unwrap_or("");
                if plain(&output_of(item)).contains(&needle) || plain(title).contains(&needle) {
                    add("tool", turn);
                }
            }
            _ => {}
        }
    }
    hits
}

#[tauri::command]
pub async fn session_tool_calls(
    app: tauri::AppHandle,
    request: ToolCallsRequest,
) -> Result<ToolCallsPage, String> {
    let data = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let items = read_snapshot_items(&data, &request.scope);
        let (total, calls) = tool_calls(items.as_deref().unwrap_or_default(), &request);
        ToolCallsPage {
            found: items.is_some(),
            total,
            calls,
        }
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn session_quote_find(
    app: tauri::AppHandle,
    scopes: Vec<String>,
    quote: String,
) -> Result<Vec<QuoteHit>, String> {
    let data = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        scopes
            .iter()
            .take(20)
            .flat_map(|scope| {
                read_snapshot_items(&data, scope)
                    .map(|items| find_quote(scope, &items, &quote))
                    .unwrap_or_default()
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn items() -> Vec<Value> {
        json!([
            {"kind": "user", "text": "跑一下测试", "createdAt": "2026-12-01T10:00:00.000Z"},
            {"kind": "tool", "title": "npm test", "toolKind": "execute", "status": "completed",
             "rawInput": {"command": "npm test"}, "startedAt": 1_796_119_260_000_i64,
             "rawOutput": {"output": "2 passed\n1 failed", "metadata": {"exit": 1}}},
            {"kind": "tool", "title": "Read a.ts", "toolKind": "read", "status": "completed"},
            {"kind": "assistant", "text": "测试**都通过**了", "createdAt": "2026-12-01T10:02:00.000Z"},
            {"kind": "user", "text": "接着改\n\n说明：不要动接口",
             "display": {"source": "supervisor", "visible": "接着改", "foldLabel": "说明"},
             "createdAt": "2026-12-01T10:05:00.000Z"},
            {"kind": "tool", "title": "fileChange", "toolKind": "edit", "status": "completed",
             "rawInput": {"changes": [{"path": "src/a.ts"}]},
             "rawOutput": {"aggregatedOutput": null, "exitCode": 0}, "createdAt": "2026-12-01T10:06:00.000Z"},
        ])
        .as_array()
        .unwrap()
        .clone()
    }

    #[test]
    fn lists_commands_with_output_and_exit_code() {
        let all = ToolCallsRequest {
            only_actions: true,
            ..Default::default()
        };
        let (total, calls) = tool_calls(&items(), &all);
        assert_eq!(total, 2);
        assert_eq!(calls[0].command.as_deref(), Some("npm test"));
        assert_eq!(calls[0].exit_code, Some(1));
        assert_eq!(calls[0].output, "2 passed\n1 failed");
        assert_eq!(calls[1].files, ["src/a.ts"]);
        assert_eq!(calls[1].turn, 2);

        let later = ToolCallsRequest {
            from: Some("2026-12-01T10:05:00.000Z".into()),
            ..Default::default()
        };
        assert_eq!(tool_calls(&items(), &later).0, 1);
        let queried = ToolCallsRequest {
            query: Some("FAILED".into()),
            ..Default::default()
        };
        assert_eq!(tool_calls(&items(), &queried).0, 1);
    }

    #[test]
    fn reads_exit_code_written_in_output() {
        let code = |output: &str| exit_code_of(&json!({ "rawOutput": output }));
        assert_eq!(code("1 failed\n\n[exit_code: 1]"), Some(1));
        assert_eq!(code("ok\nExit code: 0\n"), Some(0));
        assert_eq!(code("exit_code: 1\n后面还有输出"), None);
        assert_eq!(code("1 failed"), None);
    }

    #[test]
    fn tells_who_said_a_quote() {
        let who = |quote: &str| -> Vec<&'static str> {
            find_quote("s", &items(), quote)
                .into_iter()
                .map(|hit| hit.source)
                .collect()
        };
        assert_eq!(who("跑一下 测试"), ["user"]);
        assert_eq!(who("测试都通过了"), ["assistant"]);
        assert_eq!(who("1 failed"), ["tool"]);
        assert_eq!(who("接着改"), ["plugin"]);
        // 折叠的说明不是用户说的。
        assert!(who("不要动接口").is_empty());
        assert!(who("没说过的话").is_empty());
    }

    #[test]
    fn long_output_keeps_both_ends() {
        let text = format!("开头{}结尾", "中".repeat(500));
        let clipped = clip_middle(&text, 90);
        assert!(clipped.starts_with("开头") && clipped.ends_with("结尾"));
        assert!(clipped.contains("省略"));
        assert_eq!(clip_middle(" 短 ", 90), "短");
    }
}
