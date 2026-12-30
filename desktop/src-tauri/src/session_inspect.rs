//! 读本机会话记录（供 Supervisor 了解会话做过什么）。
//!
//! - 只读本地 `messages.json`，不启动 Agent，在 `spawn_blocking` 中执行；
//! - 去掉思考、图片和工具的原始输出，按轮次给出；
//! - 时间段、轮次区间和关键词可以一起用；都不给时取第 1 轮和最近几轮；
//! - 篇幅有上限，放不下时说明一共有多少轮符合，调用方缩小范围再读。
use crate::{
    external_sessions::{ExternalRoots, read_external_turns_for_scope},
    session_snapshots::read_snapshot_raw,
    storage_location::data_dir,
};
use tauri::Manager;
use serde::de::{self, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fmt;
use std::path::Path;

const MAX_SCOPES: usize = 12;
const DEFAULT_RECENT_TURNS: usize = 4;
const DEFAULT_CHARS: usize = 420;
const MAX_TURNS: usize = 80;
/// 一次返回的正文总量，几个会话平分。
const MAX_TOTAL_CHARS: usize = 20_000;

/// 一段时间，含起点、不含终点；ISO 格式的 UTC，按文字比较就是按先后比较。
#[derive(Clone, Debug, Default, Deserialize)]
pub struct TimeRange {
    pub from: Option<String>,
    pub to: Option<String>,
}

impl TimeRange {
    pub(crate) fn is_open(&self) -> bool {
        self.from.is_none() && self.to.is_none()
    }

    /// 一段活动和这段时间有没有重叠。
    pub(crate) fn overlaps(&self, start: &str, end: &str) -> bool {
        self.from.as_deref().is_none_or(|from| end >= from)
            && self.to.as_deref().is_none_or(|to| start < to)
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionReadRequest {
    scopes: Vec<String>,
    #[serde(flatten)]
    range: TimeRange,
    from_turn: Option<usize>,
    to_turn: Option<usize>,
    query: Option<String>,
    /// 没有给任何范围时，除第 1 轮外取最近几轮。
    recent_turns: Option<usize>,
    #[serde(default)]
    include_tools: bool,
    /// 一轮里每一方最多多少字。
    max_chars: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDigest {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnDigest {
    pub turn: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    pub user: String,
    /// 开始这一轮的是程序的提示，不是用户说的。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_notice: bool,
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
pub struct SessionReading {
    pub scope: String,
    /// 本机有没有它的对话记录。
    pub found: bool,
    pub total_turns: usize,
    /// 符合范围的轮数；比 `turns` 多时是篇幅不够没放下。
    pub matched_turns: usize,
    pub turns: Vec<TurnDigest>,
}

#[derive(Default, Deserialize, Serialize)]
pub(crate) struct RawTurn {
    pub turn: usize,
    pub created_at: Option<String>,
    /// 这一轮从什么时候到什么时候；自己没有时间的跟前一轮算在一起，前面都没有时为空。
    pub span: Option<(String, String)>,
    pub user_parts: Vec<String>,
    #[serde(default)]
    pub is_notice: bool,
    pub assistant_parts: Vec<String>,
    pub edited_files: BTreeSet<String>,
    pub(crate) failed_tools: usize,
    pub(crate) tools: Vec<ToolDigest>,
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

/// 一轮里 Agent 说的话：结论多在最后，放不下时先留后面的几段，前面的省略。
fn digest_reply(parts: &[String], max_chars: usize) -> String {
    let mut kept: Vec<&str> = Vec::new();
    let mut left = max_chars;
    for part in parts.iter().rev() {
        let size = part.trim().chars().count();
        if size > left {
            break;
        }
        left -= size;
        kept.push(part.trim());
    }
    if kept.len() == parts.len() {
        kept.reverse();
        return kept.join("\n\n");
    }
    let Some(last) = parts.last().filter(|_| kept.is_empty()) else {
        kept.reverse();
        return format!("…\n\n{}", kept.join("\n\n"));
    };
    let body = crate::session_evidence::clip_middle(last, max_chars);
    if parts.len() > 1 {
        format!("…\n\n{body}")
    } else {
        body
    }
}

/// 各段空白折叠成单个空格后截断，凑够字数即停。
pub(crate) fn single_line_preview(parts: &[String], max_chars: usize) -> String {
    let chars = parts
        .iter()
        .flat_map(|part| part.split_whitespace())
        .enumerate()
        .flat_map(|(i, word)| (i > 0).then_some(' ').into_iter().chain(word.chars()));
    truncate_stream(chars, max_chars)
}

/// 宽容的字符串字段：非字符串类型视为缺失，不让单个异常字段拖垮整份快照。
fn lenient_flag<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(serde_json::Value::deserialize(deserializer)? == serde_json::Value::Bool(true))
}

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
    /// 程序说的，不是用户说的。
    #[serde(default, deserialize_with = "lenient_flag")]
    is_notice: bool,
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

/// 旧版里看板和 Supervisor 页面的对话开在项目目录里，凭第一条消息的折叠说明识别；
/// 派出去干活的会话也带着 Supervisor 交代的话，不算。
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
            matches!(
                display.source.as_deref(),
                Some("taskBoard" | "supervisor" | "supervisorRules")
            ) && display.fold_label.as_deref().is_some_and(|label| {
                label == "Supervisor 工作说明" || label.starts_with("事务助理")
            })
        })
}

/// 会话记录的全部条目，原样给出；没有记录或读不出来时为空。
pub(crate) fn read_snapshot_items(data: &Path, scope: &str) -> Option<Vec<serde_json::Value>> {
    let raw = read_snapshot_raw(data, scope).ok().flatten()?;
    match serde_json::from_str::<serde_json::Value>(&raw).ok()?.get_mut("items")?.take() {
        serde_json::Value::Array(items) => Some(items),
        _ => None,
    }
}

pub(crate) fn parse_turns(raw: &str) -> Vec<RawTurn> {
    let Ok(parsed) = serde_json::from_str::<SnapshotDoc>(raw) else {
        return Vec::new();
    };
    let mut turns: Vec<RawTurn> = Vec::new();
    for item in &parsed.items {
        let created_at = non_empty(item.created_at.as_deref()).map(str::to_string);
        let at = created_at.clone();
        match item.kind.as_deref().unwrap_or("") {
            "user" => {
                let text = extract_user_text(item);
                let mut turn = RawTurn {
                    turn: turns.len() + 1,
                    created_at,
                    is_notice: item.display.as_ref().is_some_and(|display| display.is_notice),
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
        if let (Some(at), Some(turn)) = (at, turns.last_mut()) {
            turn.span = Some(match turn.span.take() {
                Some((start, end)) => (start.min(at.clone()), end.max(at)),
                None => (at.clone(), at),
            });
        }
    }
    fill_spans(&mut turns);
    turns
}

/// 有的消息没有记下时间：跟前一轮算在一起。开头的留空，只知道发生得更早，
/// 例如分出会话时从原会话复制来的历史，算进后一轮的时间就成了现在做的事。
pub(crate) fn fill_spans(turns: &mut [RawTurn]) {
    let mut last: Option<String> = None;
    for turn in turns {
        match &turn.span {
            Some((_, end)) => last = Some(end.clone()),
            None => turn.span = last.clone().map(|at| (at.clone(), at)),
        }
    }
}

impl RawTurn {
    pub(crate) fn is_within(&self, range: &TimeRange) -> bool {
        range.is_open()
            || self
                .span
                .as_ref()
                .is_some_and(|(start, end)| range.overlaps(start, end))
    }

    fn mentions(&self, needle: &str) -> bool {
        self.user_parts
            .iter()
            .chain(&self.assistant_parts)
            .chain(&self.edited_files)
            .chain(self.tools.iter().map(|tool| &tool.title))
            .any(|text| text.to_lowercase().contains(needle))
    }
}

fn to_digest(raw: &RawTurn, max_chars: usize, include_tools: bool) -> TurnDigest {
    let user = truncate_parts(&raw.user_parts, "\n", max_chars);
    let assistant = digest_reply(&raw.assistant_parts, max_chars);
    TurnDigest {
        turn: raw.turn,
        created_at: raw
            .created_at
            .clone()
            .or_else(|| raw.span.as_ref().map(|(start, _)| start.clone())),
        user,
        is_notice: raw.is_notice,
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

fn read_turns(
    turns: &[RawTurn],
    request: &SessionReadRequest,
    budget: usize,
) -> (usize, Vec<TurnDigest>) {
    let needle = request
        .query
        .as_deref()
        .map(str::trim)
        .filter(|query| !query.is_empty())
        .map(str::to_lowercase);
    let is_whole = request.range.is_open()
        && request.from_turn.is_none()
        && request.to_turn.is_none()
        && needle.is_none();
    let recent = request
        .recent_turns
        .unwrap_or(DEFAULT_RECENT_TURNS)
        .clamp(1, MAX_TURNS);
    let selected: Vec<_> = turns
        .iter()
        .filter(|turn| {
            if is_whole {
                return turn.turn == 1 || turn.turn + recent > turns.len();
            }
            turn.is_within(&request.range)
                && request.from_turn.is_none_or(|from| turn.turn >= from)
                && request.to_turn.is_none_or(|to| turn.turn <= to)
                && needle.as_deref().is_none_or(|needle| turn.mentions(needle))
        })
        .collect();
    let max_chars = request.max_chars.unwrap_or(DEFAULT_CHARS).clamp(60, 6000);
    let mut used = 0;
    let mut out = Vec::new();
    // 了解大概时最近的要紧，指定了范围时从头往后读。
    let ordered: Vec<_> = if is_whole {
        selected.iter().rev().collect()
    } else {
        selected.iter().collect()
    };
    for turn in ordered.into_iter().take(MAX_TURNS) {
        let digest = to_digest(turn, max_chars, request.include_tools);
        used += digest.user.chars().count() + digest.assistant.chars().count();
        if !out.is_empty() && used > budget {
            break;
        }
        out.push(digest);
    }
    if is_whole {
        out.reverse();
    }
    (selected.len(), out)
}

/// 只看 AAW 自己的会话（测试用）。
#[cfg(test)]
pub(crate) fn read_in_dir(data: &Path, request: &SessionReadRequest) -> Vec<SessionReading> {
    read_in_dir_with_external(data, &ExternalRoots::default(), request)
}

pub(crate) fn read_in_dir_with_external(
    data: &Path,
    external: &ExternalRoots,
    request: &SessionReadRequest,
) -> Vec<SessionReading> {
    let scopes = &request.scopes[..request.scopes.len().min(MAX_SCOPES)];
    let budget = MAX_TOTAL_CHARS / scopes.len().max(1);
    scopes
        .iter()
        .map(|scope| {
            // 单个会话读不出来时只影响它自己。
            let raw = read_snapshot_raw(data, scope).ok().flatten();
            let aaw_turns = raw.as_deref().map(parse_turns).unwrap_or_default();
            let ext_turns = read_external_turns_for_scope(data, external, scope);
            let (found, turns) = match (raw.is_some(), ext_turns) {
                (true, Some(ext)) if ext.len() > aaw_turns.len() => (true, ext),
                (true, _) => (true, aaw_turns),
                (false, Some(ext)) => (true, ext),
                (false, None) => (false, Vec::new()),
            };
            let (matched_turns, digests) = read_turns(&turns, request, budget);
            SessionReading {
                scope: scope.clone(),
                found,
                total_turns: turns.len(),
                matched_turns,
                turns: digests,
            }
        })
        .collect()
}

#[tauri::command]
pub async fn session_record_read(
    app: tauri::AppHandle,
    request: SessionReadRequest,
) -> Result<Vec<SessionReading>, String> {
    let data = data_dir(&app)?;
    let external = app
        .path()
        .home_dir()
        .ok()
        .map(|home| ExternalRoots::from_home(&home))
        .unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        read_in_dir_with_external(&data, &external, &request)
    })
    .await
    .map_err(|e| e.to_string())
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
    fn marks_turns_started_by_the_program() {
        let raw = json!({ "items": [
            { "kind": "user", "text": "「写接口」停下了\n\n记录", "display":
                { "source": "supervisor", "visible": "「写接口」停下了", "foldLabel": "记录", "isNotice": true } },
            { "kind": "assistant", "text": "看过了" },
            { "kind": "user", "text": "好", "display": { "visible": "好", "isNotice": "是" } },
        ]});
        let digests: Vec<_> = parse_turns(&raw.to_string())
            .iter()
            .map(|turn| serde_json::to_value(to_digest(turn, 100, false)).unwrap())
            .collect();
        assert_eq!(digests[0]["isNotice"], true);
        assert_eq!(digests[0]["user"], "「写接口」停下了");
        assert!(digests[1].get("isNotice").is_none());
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
    fn reads_saved_sessions_by_time_turn_and_keyword() {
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

        let missing = serde_json::to_string(&[agent_key, "d:/dev/repo#missing"]).unwrap();
        let read = |request: SessionReadRequest| {
            read_in_dir(
                &dir,
                &SessionReadRequest {
                    scopes: vec![scope.clone(), missing.clone()],
                    ..request
                },
            )
        };
        let numbers = |reading: &SessionReading| -> Vec<usize> {
            reading.turns.iter().map(|turn| turn.turn).collect()
        };

        // 不给范围：第 1 轮和最近几轮；没有记录的单独标明。
        let whole = read(SessionReadRequest {
            recent_turns: Some(1),
            ..Default::default()
        });
        assert_eq!(whole.len(), 2);
        assert_eq!(whole[0].total_turns, 3);
        assert_eq!(numbers(&whole[0]), [1, 3]);
        assert_eq!(whole[0].turns[0].user, "实现登录刷新逻辑");
        assert_eq!(whole[0].turns[0].edited_files, ["src/auth.ts"]);
        assert!(!whole[1].found);

        // 时间段：含起点、不含终点，和一轮有重叠就算。
        let within = |from: &str, to: &str| {
            numbers(
                &read(SessionReadRequest {
                    range: TimeRange {
                        from: Some(from.into()),
                        to: Some(to.into()),
                    },
                    ..Default::default()
                })[0],
            )
        };
        assert_eq!(
            within("2026-12-01T10:01:00Z", "2026-12-01T10:10:00Z"),
            [1, 2]
        );
        assert!(within("2026-12-02T00:00:00Z", "2026-12-03T00:00:00Z").is_empty());

        // 关键词和轮次一起用，附上工具。
        let found = read(SessionReadRequest {
            query: Some("超时".into()),
            from_turn: Some(2),
            include_tools: true,
            ..Default::default()
        });
        assert_eq!(numbers(&found[0]), [2]);
        assert_eq!(found[0].turns[0].tools[0].title, "npm test");
        assert_eq!(found[0].turns[0].tools[0].status.as_deref(), Some("failed"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn turns_without_time_follow_the_previous_one() {
        let turns = parse_turns(
            &json!({"items": [
                {"kind": "user", "text": "一"},
                {"kind": "user", "text": "二", "createdAt": ""},
                {"kind": "assistant", "text": "答", "createdAt": "2026-12-01T10:00:00Z"},
                {"kind": "user", "text": "三"}
            ]})
            .to_string(),
        );
        let range = TimeRange {
            from: Some("2026-12-01T00:00:00Z".into()),
            to: Some("2026-12-02T00:00:00Z".into()),
        };
        let within: Vec<_> = turns.iter().map(|turn| turn.is_within(&range)).collect();
        assert_eq!(within, [false, true, true]);
        let untimed = parse_turns(&json!({"items": [{"kind": "user", "text": "一"}]}).to_string());
        assert!(!untimed[0].is_within(&range));
        assert!(untimed[0].is_within(&TimeRange::default()));
    }

    #[test]
    fn long_replies_keep_their_conclusion() {
        let parts: Vec<String> = ["先看代码", &"过程".repeat(200), "结论：接口已改好"]
            .iter()
            .map(|part| part.to_string())
            .collect();
        assert_eq!(digest_reply(&parts, 60), "…\n\n结论：接口已改好");
        assert_eq!(digest_reply(&parts[..1], 60), "先看代码");
        let long = digest_reply(&[format!("开头{}结尾", "中".repeat(300))], 60);
        assert!(long.starts_with("开头") && long.ends_with("结尾"));
    }

    #[test]
    fn long_sessions_say_how_many_turns_matched() {
        let items: Vec<_> = (0..30)
            .map(|_| json!({"kind": "user", "text": "长".repeat(2000)}))
            .collect();
        let turns = parse_turns(&json!({ "items": items }).to_string());
        let (matched, shown) = read_turns(
            &turns,
            &SessionReadRequest {
                from_turn: Some(1),
                max_chars: Some(2000),
                ..Default::default()
            },
            MAX_TOTAL_CHARS,
        );
        assert_eq!(matched, 30);
        assert!(shown.len() < 30 && shown[0].turn == 1);
    }
}
