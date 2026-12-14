//! 会话本地快照只读检视（Rust 侧解析与裁剪，供事务助理 / 全局管家调用）。
//!
//! - 仅读本地 `messages.json`（不拉起 ACP 进程），在 `spawn_blocking` 中执行；
//! - 剥离 thinking、图片、超长工具原始输出，支持三层检视：
//!   1. `overview`：批量轮廓（第 1 轮需求 + 最近 N 轮精简问答 + 元信息）
//!   2. `outline`：单会话轮次目录（每轮一句话索引 + 改动/报错标记）
//!   3. `read`：按轮次区间精读或按关键词检索（可选附带工具摘要）
use crate::{session_snapshots::read_snapshot_raw, storage_location::data_dir};
use serde::de::{self, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fmt;
use std::path::Path;

const MAX_OVERVIEW_SCOPES: usize = 12;
const DEFAULT_RECENT_TURNS: usize = 4;
const MAX_RECENT_TURNS: usize = 10;
const DEFAULT_OVERVIEW_CHARS: usize = 420;
const DEFAULT_READ_CHARS: usize = 2000;
const MAX_TOTAL_READ_CHARS: usize = 20_000;
const MAX_OUTLINE_TURNS: usize = 80;
const MAX_SEARCH_HITS: usize = 10;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "mode")]
pub enum SessionInspectRequest {
    Overview {
        scopes: Vec<String>,
        recent_turns: Option<usize>,
        max_chars: Option<usize>,
    },
    Outline {
        scope: String,
    },
    Read {
        scope: String,
        from_turn: Option<usize>,
        to_turn: Option<usize>,
        query: Option<String>,
        include_tools: Option<bool>,
        max_chars: Option<usize>,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDigest {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnDigest {
    pub turn: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    pub user: String,
    pub assistant: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub edited_files: Vec<String>,
    pub failed_tools: usize,
    pub tool_count: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<ToolDigest>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionOverviewItem {
    pub scope: String,
    pub found: bool,
    pub total_turns: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_activity_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_turn: Option<TurnDigest>,
    pub recent_turns: Vec<TurnDigest>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnOutlineItem {
    pub turn: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    pub user_preview: String,
    pub assistant_preview: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub edited_files: Vec<String>,
    pub failed_tools: usize,
    pub tool_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase", tag = "mode")]
pub enum SessionInspectResponse {
    Overview {
        items: Vec<SessionOverviewItem>,
    },
    Outline {
        found: bool,
        total_turns: usize,
        truncated: bool,
        turns: Vec<TurnOutlineItem>,
    },
    Read {
        found: bool,
        total_turns: usize,
        truncated: bool,
        turns: Vec<TurnDigest>,
    },
}

#[derive(Default)]
pub(crate) struct RawTurn {
    pub turn: usize,
    pub created_at: Option<String>,
    pub user_parts: Vec<String>,
    pub assistant_parts: Vec<String>,
    pub edited_files: BTreeSet<String>,
    failed_tools: usize,
    tools: Vec<ToolDigest>,
}

/// 按码点截断：取够 `max_chars` 即停，不预先拼接或复制整段文本。
/// 语义等同先 `trim` 全文再截断，被截断时追加省略号。
fn truncate_stream(chars: impl Iterator<Item = char>, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let mut chars = chars.skip_while(|c| c.is_whitespace());
    let mut head = String::new();
    for c in chars.by_ref().take(max_chars) {
        head.push(c);
    }
    if chars.any(|c| !c.is_whitespace()) {
        head.push('…');
    } else {
        head.truncate(head.trim_end().len());
    }
    head
}

pub(crate) fn truncate_chars(text: &str, max_chars: usize) -> String {
    truncate_stream(text.chars(), max_chars)
}

/// 用 `separator` 连接各段后截断，不生成完整拼接串。
fn truncate_parts(parts: &[String], separator: &str, max_chars: usize) -> String {
    let chars = parts.iter().enumerate().flat_map(move |(i, part)| {
        let sep = if i == 0 { "" } else { separator };
        sep.chars().chain(part.chars())
    });
    truncate_stream(chars, max_chars)
}

/// 各段空白折叠成单个空格后截断，凑够字数即停。
fn single_line_preview(parts: &[String], max_chars: usize) -> String {
    let chars = parts
        .iter()
        .flat_map(|part| part.split_whitespace())
        .enumerate()
        .flat_map(|(i, word)| (i > 0).then_some(' ').into_iter().chain(word.chars()));
    truncate_stream(chars, max_chars)
}

/// 宽容的字符串字段：非字符串类型视为缺失，不让单个异常字段拖垮整份快照。
fn lenient_str<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct LenientStr;
    impl<'de> Visitor<'de> for LenientStr {
        type Value = Option<String>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("任意 JSON 值")
        }
        fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
            Ok(Some(v.to_string()))
        }
        fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
            Ok(Some(v))
        }
        fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok(None)
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
            Ok(None)
        }
    }
    deserializer.deserialize_any(LenientStr)
}

/// 只声明检视需要的字段；thought 正文、rawInput / rawOutput、附件、编辑前后全文等
/// 由 serde 直接跳过，不在堆上构造。
#[derive(Deserialize)]
struct SnapshotDoc {
    #[serde(default)]
    items: Vec<SnapshotItem>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ItemDisplay {
    #[serde(default, deserialize_with = "lenient_str")]
    visible: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    source: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    fold_label: Option<String>,
}

#[derive(Default, Deserialize)]
struct ItemPath {
    #[serde(default, deserialize_with = "lenient_str")]
    path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotItem {
    #[serde(default, deserialize_with = "lenient_str")]
    kind: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    text: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    created_at: Option<String>,
    #[serde(default)]
    display: Option<ItemDisplay>,
    #[serde(default, deserialize_with = "lenient_str")]
    title: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    tool_name: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    status: Option<String>,
    #[serde(default, deserialize_with = "lenient_str")]
    tool_kind: Option<String>,
    #[serde(default)]
    locations: Option<Vec<ItemPath>>,
    #[serde(default)]
    edit: Option<ItemPath>,
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn extract_user_text(item: &SnapshotItem) -> String {
    let visible = item.display.as_ref().and_then(|d| d.visible.as_deref());
    non_empty(visible)
        .or_else(|| item.text.as_deref().map(str::trim))
        .unwrap_or("")
        .to_string()
}

fn extract_tool_files(item: &SnapshotItem) -> Vec<String> {
    let mut files = BTreeSet::new();
    for loc in item.locations.iter().flatten() {
        if let Some(path) = non_empty(loc.path.as_deref()) {
            files.insert(path.to_string());
        }
    }
    if let Some(path) = non_empty(item.edit.as_ref().and_then(|e| e.path.as_deref())) {
        files.insert(path.to_string());
    }
    files.into_iter().take(6).collect()
}

/// 看板和 Supervisor 页面里的对话（不是干活的会话）：凭第一条消息的折叠说明识别。
pub(crate) fn is_supervisor_chat(raw: &str) -> bool {
    let Ok(parsed) = serde_json::from_str::<SnapshotDoc>(raw) else {
        return false;
    };
    parsed
        .items
        .iter()
        .find(|item| item.kind.as_deref() == Some("user"))
        .and_then(|item| item.display.as_ref())
        .is_some_and(|display| {
            display.source.as_deref() == Some("taskBoard")
                && display.fold_label.as_deref().is_some_and(|label| {
                    label.starts_with("Supervisor") || label.starts_with("事务助理")
                })
        })
}

pub(crate) fn parse_turns(raw: &str) -> Vec<RawTurn> {
    let Ok(parsed) = serde_json::from_str::<SnapshotDoc>(raw) else {
        return Vec::new();
    };
    let mut turns: Vec<RawTurn> = Vec::new();
    for item in &parsed.items {
        let created_at = non_empty(item.created_at.as_deref()).map(str::to_string);
        match item.kind.as_deref().unwrap_or("") {
            "user" => {
                let text = extract_user_text(item);
                let mut turn = RawTurn {
                    turn: turns.len() + 1,
                    created_at,
                    ..Default::default()
                };
                if !text.is_empty() {
                    turn.user_parts.push(text);
                }
                turns.push(turn);
            }
            "assistant" => {
                let text = item.text.as_deref().map(str::trim).unwrap_or("");
                if text.is_empty() {
                    continue;
                }
                if turns.is_empty() {
                    turns.push(RawTurn {
                        turn: 1,
                        ..Default::default()
                    });
                }
                let current = turns.last_mut().expect("turn exists");
                if current.created_at.is_none() {
                    current.created_at = created_at;
                }
                current.assistant_parts.push(text.to_string());
            }
            "tool" => {
                if turns.is_empty() {
                    turns.push(RawTurn {
                        turn: 1,
                        ..Default::default()
                    });
                }
                let current = turns.last_mut().expect("turn exists");
                let title = item
                    .title
                    .as_deref()
                    .or(item.tool_name.as_deref())
                    .map(str::trim)
                    .unwrap_or("tool");
                let status = non_empty(item.status.as_deref()).map(str::to_string);
                if status.as_deref() == Some("failed") {
                    current.failed_tools += 1;
                }
                let files = extract_tool_files(item);
                let tool_kind = item.tool_kind.as_deref().unwrap_or("");
                if matches!(tool_kind, "edit" | "delete" | "move") || item.edit.is_some() {
                    for f in &files {
                        current.edited_files.insert(f.clone());
                    }
                }
                current.tools.push(ToolDigest {
                    title: truncate_chars(title, 120),
                    status,
                    files,
                });
            }
            // 跳过 thought、plan、compaction 等噪音条目
            _ => {}
        }
    }
    turns
}

fn to_digest(raw: &RawTurn, max_chars: usize, include_tools: bool) -> TurnDigest {
    let user = truncate_parts(&raw.user_parts, "\n", max_chars);
    let assistant = truncate_parts(&raw.assistant_parts, "\n\n", max_chars);
    TurnDigest {
        turn: raw.turn,
        created_at: raw.created_at.clone(),
        user,
        assistant,
        edited_files: raw.edited_files.iter().take(8).cloned().collect(),
        failed_tools: raw.failed_tools,
        tool_count: raw.tools.len(),
        tools: if include_tools {
            raw.tools.iter().take(15).cloned().collect()
        } else {
            Vec::new()
        },
    }
}

pub(crate) fn inspect_in_dir(
    data: &Path,
    request: SessionInspectRequest,
) -> Result<SessionInspectResponse, String> {
    match request {
        SessionInspectRequest::Overview {
            scopes,
            recent_turns,
            max_chars,
        } => {
            let recent_n = recent_turns
                .unwrap_or(DEFAULT_RECENT_TURNS)
                .clamp(1, MAX_RECENT_TURNS);
            let char_limit = max_chars.unwrap_or(DEFAULT_OVERVIEW_CHARS).clamp(120, 1500);
            let mut items = Vec::new();
            for scope in scopes.into_iter().take(MAX_OVERVIEW_SCOPES) {
                let raw = match read_snapshot_raw(data, &scope) {
                    Ok(Some(v)) => v,
                    _ => {
                        items.push(SessionOverviewItem {
                            scope,
                            found: false,
                            total_turns: 0,
                            last_activity_at: None,
                            first_turn: None,
                            recent_turns: Vec::new(),
                        });
                        continue;
                    }
                };
                let turns = parse_turns(&raw);
                let total = turns.len();
                let last_activity_at = turns.iter().rev().find_map(|t| t.created_at.clone());
                let start = total.saturating_sub(recent_n);
                let first_turn = if start > 0 {
                    turns.first().map(|t| to_digest(t, char_limit, false))
                } else {
                    None
                };
                let recent = turns[start..]
                    .iter()
                    .map(|t| to_digest(t, char_limit, false))
                    .collect();
                items.push(SessionOverviewItem {
                    scope,
                    found: true,
                    total_turns: total,
                    last_activity_at,
                    first_turn,
                    recent_turns: recent,
                });
            }
            Ok(SessionInspectResponse::Overview { items })
        }
        SessionInspectRequest::Outline { scope } => {
            let Some(raw) = read_snapshot_raw(data, &scope)? else {
                return Ok(SessionInspectResponse::Outline {
                    found: false,
                    total_turns: 0,
                    truncated: false,
                    turns: Vec::new(),
                });
            };
            let all = parse_turns(&raw);
            let total = all.len();
            let truncated = total > MAX_OUTLINE_TURNS;
            let slice = if truncated {
                &all[total - MAX_OUTLINE_TURNS..]
            } else {
                &all[..]
            };
            let turns = slice
                .iter()
                .map(|t| TurnOutlineItem {
                    turn: t.turn,
                    created_at: t.created_at.clone(),
                    user_preview: single_line_preview(&t.user_parts, 100),
                    assistant_preview: single_line_preview(&t.assistant_parts, 140),
                    edited_files: t.edited_files.iter().take(6).cloned().collect(),
                    failed_tools: t.failed_tools,
                    tool_count: t.tools.len(),
                })
                .collect();
            Ok(SessionInspectResponse::Outline {
                found: true,
                total_turns: total,
                truncated,
                turns,
            })
        }
        SessionInspectRequest::Read {
            scope,
            from_turn,
            to_turn,
            query,
            include_tools,
            max_chars,
        } => {
            let Some(raw) = read_snapshot_raw(data, &scope)? else {
                return Ok(SessionInspectResponse::Read {
                    found: false,
                    total_turns: 0,
                    truncated: false,
                    turns: Vec::new(),
                });
            };
            let all = parse_turns(&raw);
            let total = all.len();
            let char_limit = max_chars.unwrap_or(DEFAULT_READ_CHARS).clamp(200, 6000);
            let with_tools = include_tools.unwrap_or(false);
            let q = query
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_lowercase());

            let selected: Vec<&RawTurn> = if let Some(needle) = q {
                all.iter()
                    .filter(|t| {
                        t.user_parts
                            .iter()
                            .any(|p| p.to_lowercase().contains(&needle))
                            || t.assistant_parts
                                .iter()
                                .any(|p| p.to_lowercase().contains(&needle))
                            || t.edited_files
                                .iter()
                                .any(|f| f.to_lowercase().contains(&needle))
                            || t.tools
                                .iter()
                                .any(|tl| tl.title.to_lowercase().contains(&needle))
                    })
                    .take(MAX_SEARCH_HITS)
                    .collect()
            } else if from_turn.is_some() || to_turn.is_some() {
                let from = from_turn.unwrap_or(1).max(1);
                let to = to_turn.unwrap_or(total).max(from);
                all.iter()
                    .filter(|t| t.turn >= from && t.turn <= to)
                    .collect()
            } else {
                let start = total.saturating_sub(5);
                all[start..].iter().collect()
            };

            let mut used_chars = 0usize;
            let mut truncated = false;
            let mut out = Vec::new();
            for raw_turn in selected {
                let digest = to_digest(raw_turn, char_limit, with_tools);
                let size = digest.user.chars().count() + digest.assistant.chars().count();
                if !out.is_empty() && used_chars + size > MAX_TOTAL_READ_CHARS {
                    truncated = true;
                    break;
                }
                used_chars += size;
                out.push(digest);
            }
            Ok(SessionInspectResponse::Read {
                found: true,
                total_turns: total,
                truncated,
                turns: out,
            })
        }
    }
}

#[tauri::command]
pub async fn session_snapshot_inspect(
    app: tauri::AppHandle,
    request: SessionInspectRequest,
) -> Result<SessionInspectResponse, String> {
    let data = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || inspect_in_dir(&data, request))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_snapshot() -> String {
        json!({
            "version": 1,
            "items": [
                {
                    "kind": "user",
                    "id": "u1",
                    "text": "实现登录刷新逻辑\n\n折叠的系统提示",
                    "createdAt": "2026-12-01T10:00:00Z",
                    "display": { "source": "taskBoard", "visible": "实现登录刷新逻辑", "foldLabel": "说明" }
                },
                { "kind": "thought", "id": "th1", "text": "内部思考不应暴露" },
                {
                    "kind": "tool",
                    "id": "t1",
                    "title": "edit src/auth.ts",
                    "toolKind": "edit",
                    "status": "completed",
                    "locations": [{ "path": "src/auth.ts" }]
                },
                { "kind": "assistant", "id": "a1", "text": "已完成 token 刷新逻辑。", "createdAt": "2026-12-01T10:02:00Z" },
                { "kind": "user", "id": "u2", "text": "跑一下单测", "createdAt": "2026-12-01T10:05:00Z" },
                { "kind": "tool", "id": "t2", "title": "npm test", "toolKind": "execute", "status": "failed" },
                { "kind": "assistant", "id": "a2", "text": "auth.test.ts 超时失败，正在排查。", "createdAt": "2026-12-01T10:06:00Z" },
                { "kind": "user", "id": "u3", "text": "切回 main 分支", "createdAt": "2026-12-01T10:10:00Z" },
                { "kind": "assistant", "id": "a3", "text": "已切回 main。", "createdAt": "2026-12-01T10:11:00Z" }
            ]
        })
        .to_string()
    }

    #[test]
    fn parses_turns_strips_thought_and_prefers_display_visible() {
        let turns = parse_turns(&sample_snapshot());
        assert_eq!(turns.len(), 3);
        assert_eq!(turns[0].user_parts, vec!["实现登录刷新逻辑"]);
        assert_eq!(turns[0].assistant_parts, vec!["已完成 token 刷新逻辑。"]);
        assert!(turns[0].edited_files.contains("src/auth.ts"));
        assert_eq!(turns[1].failed_tools, 1);
        assert_eq!(turns[2].user_parts, vec!["切回 main 分支"]);
    }

    #[test]
    fn truncation_stops_early_and_matches_trimmed_semantics() {
        assert_eq!(truncate_chars("  你好世界  ", 4), "你好世界");
        assert_eq!(truncate_chars("你好世界！", 4), "你好世界…");
        assert_eq!(
            truncate_chars(
                "ab  
 ", 2
            ),
            "ab"
        );
        assert_eq!(truncate_chars("   ", 5), "");
        assert_eq!(truncate_chars("abc", 0), "");
        let parts = vec!["第一段".to_string(), "第二段".to_string()];
        assert_eq!(
            truncate_parts(
                &parts, "

", 20
            ),
            "第一段

第二段"
        );
        assert_eq!(
            truncate_parts(
                &parts, "

", 4
            ),
            "第一段
…"
        );
        let lines = vec![
            "  a

 b "
            .to_string(),
            "c	d".to_string(),
        ];
        assert_eq!(single_line_preview(&lines, 20), "a b c d");
        assert_eq!(single_line_preview(&lines, 3), "a b…");
    }

    #[test]
    fn parse_skips_unused_payloads_and_tolerates_odd_field_types() {
        let raw = json!({
            "items": [
                { "kind": "user", "text": "改配置", "createdAt": 12345, "attachments": [{ "data": "x" }] },
                {
                    "kind": "tool",
                    "title": null,
                    "toolName": "write",
                    "status": "completed",
                    "rawInput": { "content": "很长的原始输入" },
                    "rawOutput": ["很长的原始输出"],
                    "edit": { "kind": "write", "path": "a.toml", "content": "全文" }
                },
                { "kind": "assistant", "text": ["非字符串"] },
                { "kind": "assistant", "text": "已改好" }
            ]
        })
        .to_string();
        let turns = parse_turns(&raw);
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0].created_at, None);
        assert_eq!(turns[0].tools[0].title, "write");
        assert!(turns[0].edited_files.contains("a.toml"));
        assert_eq!(turns[0].assistant_parts, vec!["已改好"]);
    }

    #[test]
    fn inspects_real_on_disk_snapshot_across_all_three_modes() {
        let dir =
            std::env::temp_dir().join(format!("aaw-session-inspect-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let agent_key = r#"["chrys",{"command":["D:\\Program Files\\Chrys\\icode.exe","acp"],"cwd":null,"extraEnv":{}}]"#;
        let scope = serde_json::to_string(&[agent_key, "d:/dev/repo#sess-real-1"]).unwrap();
        let identity = crate::session_layout::SessionIdentity::from_scope(&scope).unwrap();
        let target = identity.ensure(&dir).unwrap().join("messages.json");
        let mut file = std::fs::File::create(&target).unwrap();
        use std::io::Write;
        serde_json::to_writer(&mut file, &Some(&scope)).unwrap();
        file.write_all(b"\n").unwrap();
        file.write_all(sample_snapshot().as_bytes()).unwrap();
        drop(file);

        // L1: overview (recent_turns = 1 -> should preserve first_turn #1 AND recent_turns [#3])
        let missing_scope = serde_json::to_string(&[agent_key, "d:/dev/repo#missing"]).unwrap();
        let ov = inspect_in_dir(
            &dir,
            SessionInspectRequest::Overview {
                scopes: vec![scope.clone(), missing_scope],
                recent_turns: Some(1),
                max_chars: None,
            },
        )
        .unwrap();
        match ov {
            SessionInspectResponse::Overview { items } => {
                assert_eq!(items.len(), 2);
                assert!(items[0].found);
                assert_eq!(items[0].total_turns, 3);
                assert_eq!(items[0].first_turn.as_ref().unwrap().turn, 1);
                assert_eq!(
                    items[0].first_turn.as_ref().unwrap().user,
                    "实现登录刷新逻辑"
                );
                assert_eq!(items[0].recent_turns.len(), 1);
                assert_eq!(items[0].recent_turns[0].turn, 3);
                assert!(!items[1].found);
            }
            _ => panic!("expected overview"),
        }

        // L2: outline
        let ol = inspect_in_dir(
            &dir,
            SessionInspectRequest::Outline {
                scope: scope.clone(),
            },
        )
        .unwrap();
        match ol {
            SessionInspectResponse::Outline {
                found,
                total_turns,
                turns,
                ..
            } => {
                assert!(found);
                assert_eq!(total_turns, 3);
                assert_eq!(turns.len(), 3);
                assert_eq!(turns[0].edited_files, vec!["src/auth.ts"]);
                assert_eq!(turns[1].failed_tools, 1);
            }
            _ => panic!("expected outline"),
        }

        // L3: read by query + include_tools
        let rd = inspect_in_dir(
            &dir,
            SessionInspectRequest::Read {
                scope: scope.clone(),
                from_turn: None,
                to_turn: None,
                query: Some("超时".into()),
                include_tools: Some(true),
                max_chars: None,
            },
        )
        .unwrap();
        match rd {
            SessionInspectResponse::Read { found, turns, .. } => {
                assert!(found);
                assert_eq!(turns.len(), 1);
                assert_eq!(turns[0].turn, 2);
                assert_eq!(turns[0].tools.len(), 1);
                assert_eq!(turns[0].tools[0].title, "npm test");
                assert_eq!(turns[0].tools[0].status.as_deref(), Some("failed"));
            }
            _ => panic!("expected read"),
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
