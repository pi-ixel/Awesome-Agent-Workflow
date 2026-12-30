use crate::{
    codeagent_history::{MAX_LINE, path_key},
    session_inspect::{RawTurn, ToolDigest, fill_spans, truncate_chars},
};
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

/// 外部 JSONL 采用逐行流式读取（不整文件载入堆），允许读取最高 256MB 的长会话日志。
pub(crate) const MAX_EXTERNAL_FILE: u64 = 256 * 1024 * 1024;
const CLAUDE_DEFAULT_CONTEXT_WINDOW: u64 = 200_000;
const CLAUDE_LARGE_CONTEXT_WINDOW: u64 = 1_000_000;

pub(crate) struct ParsedExternalSession {
    pub session_id: String,
    pub cwd: String,
    pub project: String,
    pub title: String,
    pub updated_at: Option<String>,
    pub context_percent: Option<u8>,
    pub turns: Vec<RawTurn>,
    pub is_partial_tail: bool,
}

fn non_empty_str(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn is_edit_tool(name: &str) -> bool {
    matches!(
        name,
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "edit" | "write"
    )
}

fn is_synthetic_user_wrapper(text: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed.starts_with("<task-notification>")
        || trimmed.starts_with("<command-name>")
        || trimmed.starts_with("<local-command-stdout>")
        || trimmed.starts_with("<command-message>")
        || trimmed.starts_with("<system-reminder>")
        || trimmed.starts_with("[Request interrupted by user")
}

fn extract_tool_paths(input: &Value) -> Vec<String> {
    let mut paths = BTreeSet::new();
    for key in ["file_path", "path", "notebook_path"] {
        if let Some(p) = non_empty_str(input.get(key).and_then(Value::as_str)) {
            paths.insert(p.to_string());
        }
    }
    paths.into_iter().take(6).collect()
}

fn extract_text_from_content(content: &Value) -> String {
    if let Some(s) = content.as_str() {
        return s.trim().to_string();
    }
    let Some(arr) = content.as_array() else {
        return String::new();
    };
    let mut parts = Vec::new();
    for block in arr {
        if block.get("type").and_then(Value::as_str) == Some("text") {
            if let Some(text) = non_empty_str(block.get("text").and_then(Value::as_str)) {
                parts.push(text);
            }
        }
    }
    parts.join("\n")
}

fn context_window_for_model(model: Option<&str>, total: u64) -> u64 {
    if let Some(m) = model {
        let lower = m.to_lowercase();
        if lower.contains("[1m]")
            || lower.contains("opus-4-6")
            || lower.contains("opus-5")
            || lower.contains("sonnet-4-6")
        {
            return CLAUDE_LARGE_CONTEXT_WINDOW;
        }
    }
    if total > CLAUDE_DEFAULT_CONTEXT_WINDOW {
        CLAUDE_LARGE_CONTEXT_WINDOW
    } else {
        CLAUDE_DEFAULT_CONTEXT_WINDOW
    }
}

fn compute_context_percent(model: Option<&str>, usage: &Value) -> Option<u8> {
    let input = usage.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
    let cache_create = usage
        .get("cache_creation_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_read = usage
        .get("cache_read_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let total = input.saturating_add(cache_create).saturating_add(cache_read);
    if total == 0 {
        return None;
    }
    let window = context_window_for_model(model, total);
    let pct = ((total * 100) / window).min(100) as u8;
    Some(pct)
}

/// 丢弃超大单行剩余字节直至换行，使用固定栈缓冲避免堆分配膨胀。
pub(crate) fn discard_until_newline(reader: &mut impl BufRead) -> std::io::Result<()> {
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(());
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            reader.consume(pos + 1);
            return Ok(());
        }
        let len = available.len();
        reader.consume(len);
    }
}

/// 流式解析单份 `~/.claude/projects/<slug>/<session-id>.jsonl`。
/// 绝不反解目录名作为 cwd，只认 JSONL 内部记录的 `cwd` 字段。
pub(crate) fn parse_claude_file(path: &Path) -> Option<ParsedExternalSession> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_EXTERNAL_FILE {
        return None;
    }
    // 跳过 Claude 子代理侧链文件（如 agent-xxx.jsonl）
    let stem = path.file_stem()?.to_str()?;
    if stem.starts_with("agent-") {
        return None;
    }

    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut session_id: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut custom_title: Option<String> = None;
    let mut ai_title: Option<String> = None;
    let mut turns: Vec<RawTurn> = Vec::new();
    let mut context_percent: Option<u8> = None;
    let mut last_ts: Option<String> = None;
    let mut is_partial_tail = false;

    loop {
        let mut buf = Vec::new();
        let read = reader
            .by_ref()
            .take(MAX_LINE + 1)
            .read_until(b'\n', &mut buf)
            .ok()?;
        if read == 0 {
            break;
        }
        if buf.len() as u64 > MAX_LINE {
            let _ = discard_until_newline(&mut reader);
            continue;
        }
        let ends_with_newline = buf.last() == Some(&b'\n');
        let Ok(line_str) = std::str::from_utf8(&buf) else {
            if !ends_with_newline {
                is_partial_tail = true;
            }
            continue;
        };
        let trimmed = line_str.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(trimmed) else {
            if !ends_with_newline {
                is_partial_tail = true;
            }
            continue;
        };

        if session_id.is_none() {
            if let Some(sid) = non_empty_str(entry.get("sessionId").and_then(Value::as_str)) {
                session_id = Some(sid.to_string());
            }
        }
        if cwd.is_none() {
            if let Some(dir) = non_empty_str(entry.get("cwd").and_then(Value::as_str)) {
                cwd = Some(dir.to_string());
            }
        }
        if entry.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            continue;
        }

        let ts = non_empty_str(entry.get("timestamp").and_then(Value::as_str)).map(str::to_string);
        if let Some(ref t) = ts {
            if last_ts.as_deref().is_none_or(|prev| t.as_str() > prev) {
                last_ts = Some(t.clone());
            }
        }

        let entry_type = entry.get("type").and_then(Value::as_str).unwrap_or("");
        let message = entry.get("message");
        match entry_type {
            "custom-title" => {
                if let Some(t) = non_empty_str(entry.get("customTitle").and_then(Value::as_str)) {
                    custom_title = Some(t.to_string());
                }
            }
            "ai-title" => {
                if let Some(t) = non_empty_str(entry.get("aiTitle").and_then(Value::as_str)) {
                    ai_title = Some(t.to_string());
                }
            }
            "user" => {
                if entry.get("isMeta").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                let content = message.and_then(|m| m.get("content"));
                let mut had_tool_result = false;
                if let Some(arr) = content.and_then(Value::as_array) {
                    for block in arr {
                        if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                            had_tool_result = true;
                            if block.get("is_error").and_then(Value::as_bool) == Some(true) {
                                if let Some(last) = turns.last_mut() {
                                    last.failed_tools += 1;
                                }
                            }
                        }
                    }
                }
                // 包含 tool_result 的用户消息属于同一轮工具回调，不拆新轮
                if had_tool_result {
                    continue;
                }
                let text = content.map(extract_text_from_content).unwrap_or_default();
                if text.is_empty() || is_synthetic_user_wrapper(&text) {
                    continue;
                }
                let mut turn = RawTurn {
                    turn: turns.len() + 1,
                    created_at: ts.clone(),
                    ..Default::default()
                };
                turn.user_parts.push(text);
                if let Some(ref at) = ts {
                    turn.span = Some((at.clone(), at.clone()));
                }
                turns.push(turn);
            }
            "assistant" => {
                let model = message.and_then(|m| m.get("model")).and_then(Value::as_str);
                if let Some(usage) = message.and_then(|m| m.get("usage")) {
                    if let Some(pct) = compute_context_percent(model, usage) {
                        context_percent = Some(pct);
                    }
                }
                let content = message.and_then(|m| m.get("content"));
                if turns.is_empty() {
                    turns.push(RawTurn {
                        turn: 1,
                        created_at: ts.clone(),
                        ..Default::default()
                    });
                }
                let current = turns.last_mut().expect("turn exists");
                if current.created_at.is_none() {
                    current.created_at = ts.clone();
                }
                if let Some(text) = content
                    .map(extract_text_from_content)
                    .filter(|s| !s.is_empty())
                {
                    current.assistant_parts.push(text);
                }
                if let Some(arr) = content.and_then(Value::as_array) {
                    for block in arr {
                        if block.get("type").and_then(Value::as_str) == Some("tool_use") {
                            let name = block
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("tool");
                            let input = block.get("input").unwrap_or(&Value::Null);
                            let files = extract_tool_paths(input);
                            if is_edit_tool(name) {
                                for f in &files {
                                    current.edited_files.insert(f.clone());
                                }
                            }
                            current.tools.push(ToolDigest {
                                title: truncate_chars(name, 120),
                                status: None,
                                files,
                            });
                        }
                    }
                }
                if let Some(ref at) = ts {
                    current.span = Some(match current.span.take() {
                        Some((start, end)) => (start.min(at.clone()), end.max(at.clone())),
                        None => (at.clone(), at.clone()),
                    });
                }
            }
            _ => {}
        }
    }

    let cwd = cwd?;
    if turns.is_empty() {
        return None;
    }
    fill_spans(&mut turns);
    let session_id = session_id.unwrap_or_else(|| stem.to_string());
    let project = path_key(&cwd);
    let title = custom_title
        .or(ai_title)
        .or_else(|| {
            turns
                .first()
                .and_then(|t| t.user_parts.first())
                .map(|text| truncate_chars(text.lines().next().unwrap_or(""), 60))
        })
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Claude 会话".into());

    Some(ParsedExternalSession {
        session_id,
        cwd,
        project,
        title,
        updated_at: last_ts,
        context_percent,
        turns,
        is_partial_tail,
    })
}
