use crate::{
    codeagent_history::{MAX_LINE, path_key},
    external_sessions::claude::{MAX_EXTERNAL_FILE, ParsedExternalSession, discard_until_newline},
    session_inspect::{RawTurn, ToolDigest, fill_spans, truncate_chars},
};
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

fn non_empty_str(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn is_synthetic_codex_user_text(text: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed.starts_with("<environment_context>")
        || trimmed.starts_with("# AGENTS.md")
        || trimmed.starts_with("<user_instructions>")
        || trimmed.starts_with("<permissions instructions>")
        || trimmed.starts_with("<turn_aborted>")
        || trimmed.starts_with("<send_user_message_question_reply>")
}

fn extract_message_text(content: &Value) -> String {
    if let Some(s) = content.as_str() {
        return s.trim().to_string();
    }
    let Some(arr) = content.as_array() else {
        return String::new();
    };
    let mut parts = Vec::new();
    for block in arr {
        let btype = block.get("type").and_then(Value::as_str).unwrap_or("");
        if matches!(btype, "input_text" | "output_text" | "text" | "") {
            if let Some(t) = non_empty_str(block.get("text").and_then(Value::as_str)) {
                parts.push(t);
            }
        }
    }
    parts.join("\n")
}

fn extract_patch_files(patch: &str) -> Vec<String> {
    let mut files = BTreeSet::new();
    for line in patch.lines() {
        let trimmed = line.trim();
        for prefix in [
            "*** Update File: ",
            "*** Add File: ",
            "*** Delete File: ",
            "*** Move to: ",
        ] {
            if let Some(rest) = trimmed.strip_prefix(prefix) {
                let path = rest.trim();
                if !path.is_empty() {
                    files.insert(path.to_string());
                }
            }
        }
    }
    files.into_iter().take(8).collect()
}

fn extract_codex_tool_files(name: &str, raw_args: Option<&str>) -> (bool, Vec<String>) {
    let Some(args) = raw_args else {
        return (false, Vec::new());
    };
    if name == "apply_patch" {
        let files = extract_patch_files(args);
        if !files.is_empty() {
            return (true, files);
        }
        if let Ok(parsed) = serde_json::from_str::<Value>(args) {
            if let Some(patch) = parsed
                .get("input")
                .or_else(|| parsed.get("patch"))
                .and_then(Value::as_str)
            {
                let files = extract_patch_files(patch);
                return (!files.is_empty(), files);
            }
        }
        return (true, Vec::new());
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(args) {
        let mut files = BTreeSet::new();
        for key in ["file_path", "path", "target_file"] {
            if let Some(p) = non_empty_str(parsed.get(key).and_then(Value::as_str)) {
                files.insert(p.to_string());
            }
        }
        let is_edit = matches!(name, "write_file" | "edit_file" | "create_file");
        return (is_edit, files.into_iter().take(6).collect());
    }
    (false, Vec::new())
}

/// 统一判断工具输出（字符串或内容块数组）是否包含非零退出码或明确执行失败。
fn is_codex_tool_output_failed(output_val: &Value) -> bool {
    let text = extract_message_text(output_val);
    if text.is_empty() {
        return false;
    }
    // 1. JSON 格式输出（如 {"output": "...", "metadata": {"exit_code": 2}}）
    if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
        let code = parsed
            .get("exit_code")
            .or_else(|| parsed.get("metadata").and_then(|m| m.get("exit_code")))
            .and_then(Value::as_i64);
        if let Some(c) = code {
            return c != 0;
        }
    }
    // 2. 常见 CLI 文本头（按行检查，避免 stdout 中出现 "Exit code: 0" 误压失败）
    for line in text.lines().take(6) {
        let trimmed = line.trim();
        for prefix in ["Exit code:", "Process exited with code"] {
            if let Some(rest) = trimmed.strip_prefix(prefix) {
                if let Some(num) = rest.trim().split_whitespace().next() {
                    if let Ok(code) = num.parse::<i64>() {
                        return code != 0;
                    }
                }
            }
        }
    }
    text.starts_with("Error:") || text.contains("apply_patch verification failed")
}

fn push_user_turn_dedup(turns: &mut Vec<RawTurn>, text: String, ts: Option<String>) {
    // 防止同时输出 event_msg(user_message) 与 response_item(message, role=user) 时双倍计数
    if let Some(last) = turns.last() {
        if last.assistant_parts.is_empty()
            && last.tools.is_empty()
            && last.user_parts.last().is_some_and(|prev| prev == &text)
        {
            return;
        }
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

/// 流式解析单份 `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`。
pub(crate) fn parse_codex_file(path: &Path) -> Option<ParsedExternalSession> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_EXTERNAL_FILE {
        return None;
    }

    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut session_id: Option<String> = None;
    let mut cwd: Option<String> = None;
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

        let ts = non_empty_str(entry.get("timestamp").and_then(Value::as_str)).map(str::to_string);
        if let Some(ref t) = ts {
            if last_ts.as_deref().is_none_or(|prev| t.as_str() > prev) {
                last_ts = Some(t.clone());
            }
        }

        let entry_type = entry.get("type").and_then(Value::as_str).unwrap_or("");
        let payload = entry.get("payload").unwrap_or(&Value::Null);

        match entry_type {
            "session_meta" => {
                if let Some(id) = non_empty_str(payload.get("id").and_then(Value::as_str)) {
                    session_id = Some(id.to_string());
                }
                if let Some(dir) = non_empty_str(payload.get("cwd").and_then(Value::as_str)) {
                    cwd = Some(dir.to_string());
                }
            }
            "turn_context" => {
                if cwd.is_none() {
                    if let Some(dir) = non_empty_str(payload.get("cwd").and_then(Value::as_str)) {
                        cwd = Some(dir.to_string());
                    }
                }
            }
            "event_msg" => {
                let ptype = payload.get("type").and_then(Value::as_str).unwrap_or("");
                if ptype == "token_count" {
                    let info = payload.get("info").unwrap_or(&Value::Null);
                    let window = info
                        .get("model_context_window")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let used = info
                        .get("last_token_usage")
                        .or_else(|| info.get("total_token_usage"))
                        .and_then(|u| u.get("total_tokens"))
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    if window > 0 && used > 0 {
                        context_percent = Some(((used * 100) / window).min(100) as u8);
                    }
                } else if ptype == "user_message" {
                    if let Some(msg) = non_empty_str(payload.get("message").and_then(Value::as_str))
                    {
                        if !is_synthetic_codex_user_text(msg) {
                            push_user_turn_dedup(&mut turns, msg.to_string(), ts.clone());
                        }
                    }
                }
            }
            "response_item" => {
                let ptype = payload.get("type").and_then(Value::as_str).unwrap_or("");
                match ptype {
                    "message" => {
                        let role = payload.get("role").and_then(Value::as_str).unwrap_or("");
                        let text = payload
                            .get("content")
                            .map(extract_message_text)
                            .unwrap_or_default();
                        if text.is_empty() {
                            continue;
                        }
                        if role == "user" {
                            if is_synthetic_codex_user_text(&text) {
                                continue;
                            }
                            push_user_turn_dedup(&mut turns, text, ts.clone());
                        } else if role == "assistant" {
                            if turns.is_empty() {
                                turns.push(RawTurn {
                                    turn: 1,
                                    created_at: ts.clone(),
                                    ..Default::default()
                                });
                            }
                            let current = turns.last_mut().expect("turn exists");
                            current.assistant_parts.push(text);
                            if let Some(ref at) = ts {
                                current.span = Some(match current.span.take() {
                                    Some((s, e)) => (s.min(at.clone()), e.max(at.clone())),
                                    None => (at.clone(), at.clone()),
                                });
                            }
                        }
                    }
                    "function_call" | "custom_tool_call" => {
                        if turns.is_empty() {
                            turns.push(RawTurn {
                                turn: 1,
                                created_at: ts.clone(),
                                ..Default::default()
                            });
                        }
                        let current = turns.last_mut().expect("turn exists");
                        let name = payload
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("tool");
                        let args = payload
                            .get("arguments")
                            .or_else(|| payload.get("input"))
                            .and_then(Value::as_str);
                        let (is_edit, files) = extract_codex_tool_files(name, args);
                        if is_edit {
                            for f in &files {
                                current.edited_files.insert(f.clone());
                            }
                        }
                        current.tools.push(ToolDigest {
                            title: truncate_chars(name, 120),
                            status: None,
                            files,
                        });
                        if let Some(ref at) = ts {
                            current.span = Some(match current.span.take() {
                                Some((s, e)) => (s.min(at.clone()), e.max(at.clone())),
                                None => (at.clone(), at.clone()),
                            });
                        }
                    }
                    "function_call_output" | "custom_tool_call_output" => {
                        if let Some(output_val) = payload.get("output") {
                            if is_codex_tool_output_failed(output_val) {
                                if let Some(last) = turns.last_mut() {
                                    last.failed_tools += 1;
                                }
                            }
                        }
                    }
                    _ => {}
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
    let fallback_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("codex")
        .to_string();
    let session_id = session_id.unwrap_or(fallback_id);
    let project = path_key(&cwd);
    let title = turns
        .first()
        .and_then(|t| t.user_parts.first())
        .map(|text| truncate_chars(text.lines().next().unwrap_or(""), 60))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Codex 会话".into());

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
