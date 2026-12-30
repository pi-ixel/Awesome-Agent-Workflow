//! CodeAgent 轨迹只读接口。索引只返回关联键、指标和内容位置，正文按位置读取。
use crate::codeagent_history::{MAX_FILE, MAX_LINE, line_prefix, resolve};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::{Instant, UNIX_EPOCH},
};
use tauri::Manager;
#[cfg(test)]
mod tests;

#[derive(Deserialize)]
struct TraceRange {
    end: u64,
    fingerprint: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    cwd: String,
    session_id: String,
    action: String,
    source: Option<String>,
    offset: Option<u64>,
    fingerprint: Option<String>,
    block: Option<usize>,
    blocks: Option<Vec<usize>>,
    ranges: Option<Vec<TraceRange>>,
    end: Option<u64>,
    max_rows: Option<usize>,
}
fn identifier(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
pub(super) fn ordinary(path: &Path, dir: bool) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if m.file_attributes() & 0x400 != 0 {
                return false;
            }
        }
        !m.file_type().is_symlink() && if dir { m.is_dir() } else { m.is_file() }
    })
}
fn source_file(main: &Path, sid: &str, name: &str) -> Result<PathBuf, String> {
    let root = main.with_extension("");
    if !ordinary(main.parent().ok_or("目录无效")?, true) || !ordinary(main, false) {
        return Err("轨迹路径无效".into());
    }
    if name == "main" {
        return Ok(main.to_owned());
    }
    if !ordinary(&root, true) || root.file_name().and_then(|s| s.to_str()) != Some(sid) {
        return Err("会话目录不可用".into());
    }
    let (dir, file) = if name == "obs" {
        ("observability", "obs.jsonl".to_owned())
    } else if let Some(id) = name
        .strip_prefix("agent-")
        .filter(|id| identifier(id) && !id.starts_with("acompact-"))
    {
        ("subagents", format!("agent-{id}.jsonl"))
    } else {
        return Err("未知轨迹来源".into());
    };
    let folder = root.join(dir);
    let path = folder.join(file);
    if !ordinary(&folder, true) || !ordinary(&path, false) {
        return Err("轨迹文件不可用".into());
    }
    Ok(path)
}
fn pick(row: &Value, keys: &[&str]) -> Value {
    Value::Object(
        keys.iter()
            .filter_map(|k| {
                let value = row.get(k)?;
                let clean = match *k {
                    "isUserPrompt"
                    | "isCompactSummary"
                    | "isVisibleInTranscriptOnly"
                    | "isSidechain"
                    | "is_error" => Value::from(value.as_bool()?),
                    "duration_ms" | "ttft_ms" | "context_usage_percent" | "usage_percent" => {
                        let n = value.as_f64()?;
                        if !n.is_finite() || n < 0.0 {
                            return None;
                        }
                        value.clone()
                    }
                    "startTime"
                    | "endTime"
                    | "nestedAgentDepth"
                    | "request_seq"
                    | "retry_count"
                    | "input_tokens"
                    | "output_tokens"
                    | "cache_read_input_tokens"
                    | "cache_creation_input_tokens" => Value::from(value.as_u64()?),
                    _ => Value::from(preview(value.as_str()?, 512)),
                };
                Some((k.to_string(), clean))
            })
            .collect(),
    )
}
fn preview(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
fn fingerprint(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn text_value(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    }
}
fn detail_text(text: &str) -> Value {
    let shown = preview(text, 65536);
    json!({"truncated":shown.len()<text.len(),"text":shown})
}
fn block_detail(content: &Value, index: usize) -> Result<Value, String> {
    let b = content.get(index).ok_or("内容块已不存在")?;
    let value = match b["type"].as_str() {
        Some("thinking") => &b["thinking"],
        Some("text") => &b["text"],
        Some("tool_use") => &b["input"],
        Some("tool_result") => &b["content"],
        _ => &Value::Null,
    };
    Ok(detail_text(&text_value(value)))
}
fn project(row: &Value, source: &str) -> Option<Value> {
    let kind = row["type"].as_str()?;
    if source == "obs" {
        if !matches!(kind, "query-metrics" | "tool-metrics" | "context-snapshot") {
            return None;
        }
        return Some(pick(
            row,
            &[
                "type",
                "timestamp",
                "message_id",
                "tool_use_id",
                "agent_id",
                "request_seq",
                "duration_ms",
                "ttft_ms",
                "retry_count",
                "context_usage_percent",
                "usage_percent",
            ],
        ));
    }
    let mut out = pick(
        row,
        &[
            "uuid",
            "parentUuid",
            "logicalParentUuid",
            "promptId",
            "type",
            "subtype",
            "timestamp",
            "isUserPrompt",
            "isCompactSummary",
            "isVisibleInTranscriptOnly",
            "isSidechain",
            "agentId",
            "_cac_providerId",
        ],
    );
    if !matches!(kind, "assistant" | "user" | "system") {
        return None;
    }
    let msg = &row["message"];
    out["model"] = msg["model"]
        .as_str()
        .map(Value::from)
        .unwrap_or(Value::Null);
    out["messageId"] = msg["id"].as_str().map(|s| preview(s, 512)).into();
    out["usage"] = pick(
        &msg["usage"],
        &[
            "input_tokens",
            "output_tokens",
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
        ],
    );
    if kind == "user" && row["isUserPrompt"] == true {
        let content = &msg["content"];
        let title = content
            .as_str()
            .or_else(|| content.as_array()?.iter().find(|b| b["type"] == "text")?["text"].as_str())
            .unwrap_or("");
        out["title"] = preview(title, 80).into();
    }
    let mut blocks = Vec::new();
    if let Some(items) = msg["content"].as_array() {
        let single_result = items
            .iter()
            .filter(|v| v["type"] == "tool_result")
            .take(2)
            .count()
            == 1;
        for (i, b) in items.iter().enumerate().take(256) {
            let mut block = pick(b, &["type", "id", "name", "tool_use_id", "is_error"]);
            block["index"] = i.into();
            if b["type"] == "tool_use" {
                block["path"] = b["input"]["file_path"]
                    .as_str()
                    .map(|s| preview(s, 2048))
                    .into();
            }
            if b["type"] == "text" {
                block["title"] = b["text"].as_str().map(|s| preview(s, 80)).into();
            }
            if b["type"] == "tool_result" && single_result {
                let result = &row["toolUseResult"];
                block["agentId"] = result
                    .get("agentId")
                    .or_else(|| result.get("taskId"))
                    .and_then(Value::as_str)
                    .map(|s| preview(s, 128))
                    .into();
                block["writeType"] = result["type"].as_str().map(|s| preview(s, 64)).into();
                block["bytes"] = result["file"]["content"].as_str().map(str::len).into();
                if let Some(hunks) = result["structuredPatch"].as_array() {
                    let (mut plus, mut minus) = (0usize, 0usize);
                    let complete = hunks.iter().all(|h| {
                        h["lines"].as_array().is_some_and(|lines| {
                            for l in lines.iter().filter_map(Value::as_str) {
                                plus += usize::from(l.starts_with('+'));
                                minus += usize::from(l.starts_with('-'));
                            }
                            true
                        })
                    });
                    if complete {
                        block["added"] = plus.into();
                        block["removed"] = minus.into();
                    }
                }
            }
            blocks.push(block);
        }
    }
    out["blocks"] = blocks.into();
    Some(out)
}
// Check the old bytes without parsing JSON or sending records back over IPC.
// Coalesce all verified pages into one digest for the next refresh.
fn verify_prefix(mut reader: impl std::io::Read, ranges: &[TraceRange]) -> Result<Value, String> {
    let mut prefix = Sha256::new();
    let mut offset = 0;
    let mut buf = [0u8; 32 * 1024];
    for range in ranges {
        if range.end <= offset || range.end > MAX_FILE {
            return Err("无效的轨迹校验范围".into());
        }
        let mut page = Sha256::new();
        while offset < range.end {
            let len = (range.end - offset).min(buf.len() as u64) as usize;
            let n = reader.read(&mut buf[..len]).map_err(|_| "读取轨迹失败")?;
            if n == 0 {
                return Ok(Value::Null);
            }
            page.update(&buf[..n]);
            prefix.update(&buf[..n]);
            offset += n as u64;
        }
        if format!("{:x}", page.finalize()) != range.fingerprint {
            return Ok(Value::Null);
        }
    }
    Ok(format!("{:x}", prefix.finalize()).into())
}
fn read_trace(root: &Path, r: Request) -> Result<Value, String> {
    if !identifier(&r.session_id) || r.cwd.is_empty() {
        return Err("会话身份无效".into());
    }
    let missing = || {
        if r.action == "verify" {
            Ok(Value::Null)
        } else if r.action == "detail" {
            Err("详情已不可用".into())
        } else {
            Ok(json!({"missing":true}))
        }
    };
    if !root.try_exists().map_err(|_| "轨迹目录不可读")? {
        return missing();
    }
    if !ordinary(root, true) || !root.parent().is_some_and(|p| ordinary(p, true)) {
        return Err("轨迹目录无效".into());
    }
    let Some(main) = resolve(root, &r.session_id, &r.cwd, Instant::now())
        .map_err(|_| "无法校验轨迹的会话归属")?
    else {
        if root
            .join(crate::codeagent_history::project_slug(&r.cwd))
            .join(format!("{}.jsonl", r.session_id))
            .exists()
        {
            return Err("轨迹文件与当前会话身份不符".into());
        }
        return missing();
    };
    let path = |s: &str| source_file(&main, &r.session_id, s);
    if r.action == "sources" {
        let mut names = vec!["main".to_owned()];
        let mut partial = false;
        let session = main.with_extension("");
        if path("obs").is_ok() {
            names.push("obs".into());
        }
        let subs = session.join("subagents");
        if ordinary(&session, true) && ordinary(&subs, true) {
            let entries = fs::read_dir(&subs);
            partial |= entries.is_err();
            for (i, entry) in entries.into_iter().flatten().enumerate() {
                if i >= 1024 || names.len() >= 128 {
                    partial = true;
                    break;
                }
                let Ok(entry) = entry else {
                    partial = true;
                    continue;
                };
                let name = entry.file_name();
                let Some(stem) = name.to_str().and_then(|s| s.strip_suffix(".jsonl")) else {
                    continue;
                };
                if stem.starts_with("agent-") && path(stem).is_ok() {
                    names.push(stem.into());
                }
            }
        }
        names.sort_by_key(|name| (name != "main", name != "obs", name.clone()));
        let mut sources = Vec::new();
        for name in names {
            let file = path(&name).and_then(|p| {
                fs::metadata(&p)
                    .map(|m| (p, m))
                    .map_err(|_| "轨迹文件不可读".to_owned())
            });
            let (p, m) = match file {
                Ok(file) => file,
                Err(error) if name == "main" => return Err(error),
                Err(_) => {
                    partial = true;
                    continue;
                }
            };
            let millis = |t: std::io::Result<std::time::SystemTime>| {
                t.ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos().to_string())
            };
            let meta = p.with_extension("meta.json");
            let info = if name.starts_with("agent-")
                && ordinary(&meta, false)
                && fs::metadata(&meta).is_ok_and(|v| v.len() < 65536)
            {
                use std::io::Read;
                File::open(meta)
                    .ok()
                    .and_then(|f| serde_json::from_reader::<_, Value>(f.take(65536)).ok())
                    .map(|v| {
                        pick(
                            &v,
                            &[
                                "agentType",
                                "description",
                                "status",
                                "startTime",
                                "endTime",
                                "nestedAgentDepth",
                            ],
                        )
                    })
            } else {
                None
            };
            sources.push(json!({"name":name,"size":m.len(),"created":millis(m.created()),"modified":millis(m.modified()),"meta":info}));
        }
        return Ok(json!({"sources":sources,"partial":partial}));
    }
    let source = r.source.as_deref().unwrap_or("main");
    let p = path(source)?;
    let mut reader = BufReader::new(File::open(p).map_err(|_| "文件不可读")?);
    if r.action == "verify" {
        return verify_prefix(reader, r.ranges.as_deref().ok_or("缺少轨迹校验范围")?);
    }
    let mut offset = r.offset.unwrap_or(0);
    if offset >= MAX_FILE {
        return Err("读取位置超出限制".into());
    }
    reader
        .seek(SeekFrom::Start(offset))
        .map_err(|_| "读取位置无效")?;
    use std::io::Read;
    let end = r.end.unwrap_or(MAX_FILE).min(MAX_FILE);
    let mut reader = reader.take(end.checked_sub(offset).ok_or("无效的读取边界")?);
    let max_rows = r.max_rows.unwrap_or(256).clamp(1, 256);
    let mut page_hash = Sha256::new();
    let mut rows = Vec::new();
    let mut partial = false;
    let start = offset;
    let mut pending = false;
    if r.action != "detail" && r.action != "page" {
        return Err("未知读取方式".into());
    }
    loop {
        let bytes = line_prefix(&mut reader).map_err(|_| "读取轨迹失败")?;
        if bytes.is_empty() {
            break;
        }
        if bytes.len() as u64 > MAX_LINE {
            if r.action == "detail" {
                return Err("记录超过单行读取上限".into());
            }
            partial = true;
            // 只提交完整行的偏移和指纹，未写完的尾行留给下次刷新。
            let mut hash = page_hash.clone();
            hash.update(&bytes);
            let mut consumed = bytes.len() as u64;
            let mut complete = bytes.ends_with(b"\n");
            while !complete {
                let chunk = reader.fill_buf().map_err(|_| "读取轨迹失败")?;
                if chunk.is_empty() {
                    break;
                }
                let newline = chunk.iter().position(|&b| b == b'\n');
                let len = newline.map_or(chunk.len(), |i| i + 1);
                hash.update(&chunk[..len]);
                reader.consume(len);
                consumed += len as u64;
                complete = newline.is_some();
            }
            if complete {
                offset += consumed;
                page_hash = hash;
            } else {
                pending = true;
            }
            break;
        }
        if !bytes.ends_with(b"\n") {
            pending = true;
            break;
        }
        let pos = offset;
        offset += bytes.len() as u64;
        if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
            let foreign = if let Some(id) = source.strip_prefix("agent-") {
                v.get("agentId")
                    .and_then(Value::as_str)
                    .is_some_and(|a| a != id)
                    || v.get("_cac_parent_session_id")
                        .and_then(Value::as_str)
                        .is_some_and(|s| s != r.session_id)
            } else {
                v.get("sessionId")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s != r.session_id)
            };
            partial |= foreign;
            if r.action == "detail" {
                if foreign {
                    return Err("记录不属于当前会话".into());
                }
                if r.fingerprint.as_deref() != Some(fingerprint(&bytes).as_str()) {
                    return Err("文件已变化，请刷新轨迹".into());
                }
                let content = &v["message"]["content"];
                if let Some(indices) = &r.blocks {
                    if indices.len() > 256 || indices.iter().any(|&i| i >= 256) {
                        return Err("内容块超出索引范围".into());
                    }
                    let mut details = serde_json::Map::new();
                    for &index in indices {
                        let key = index.to_string();
                        if !details.contains_key(&key) {
                            details.insert(key, block_detail(content, index)?);
                        }
                    }
                    return Ok(Value::Object(details));
                }
                if let Some(i) = r.block {
                    return block_detail(content, i);
                }
                let text = if let Some(s) = content.as_str() {
                    s.to_owned()
                } else {
                    content
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|b| b["type"] == "text")
                        .filter_map(|b| b["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n")
                };
                return Ok(detail_text(&text));
            }
            if !foreign {
                if let Some(mut row) = project(&v, source) {
                    partial |= v["message"]["content"]
                        .as_array()
                        .is_some_and(|v| v.len() > 256);
                    row["at"] = pos.into();
                    row["fingerprint"] = fingerprint(&bytes).into();
                    rows.push(row);
                }
            }
        } else {
            if r.action == "detail" {
                return Err("记录已变化，请刷新轨迹".into());
            }
            partial = true;
        }
        page_hash.update(&bytes);
        if rows.len() >= max_rows || offset - start >= 1024 * 1024 || offset >= MAX_FILE {
            break;
        }
    }
    if r.action == "detail" {
        return Err("详情已不可用".into());
    }
    let hash = format!("{:x}", page_hash.finalize());
    Ok(json!({"rows":rows,"next":offset,"fingerprint":hash,"partial":partial,"pending":pending}))
}
#[tauri::command]
pub async fn codeagent_trace(app: tauri::AppHandle, request: Request) -> Result<Value, String> {
    let home = app
        .path()
        .home_dir()
        .map_err(|_| "用户目录不可用")?;
    let root = crate::codeagent_config::root(&home)?.join("projects");
    tauri::async_runtime::spawn_blocking(move || read_trace(&root, request))
        .await
        .map_err(|_| "轨迹读取中断".to_owned())?
}
