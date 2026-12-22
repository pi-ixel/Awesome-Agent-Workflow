//! 在本机会话记录里找会话（供 Supervisor 挑选能用的旧会话，以及看一段时间里做了什么）。
//!
//! - 只读本地记录，不启动 Agent，在 `spawn_blocking` 中执行；
//! - 匹配标题、人说的话、Agent 的回复和改过的文件，命中的词越多越靠前，同分时新的在前；
//! - 给了时间段时，只看那段时间里的轮次；
//! - 没有消息记录的会话只按标题匹配；已删除的不出现；
//! - Supervisor 自己的对话也在内，标明是它自己的：它过去和用户说过什么，只记在那里。
use crate::{
    external_sessions::{ExternalRoots, scan_external_sessions},
    session_inspect::{
        RawTurn, TimeRange, is_supervisor_chat, parse_turns, single_line_preview, truncate_chars,
    },
    session_metadata::{SessionRecord, read_session_records},
    session_snapshots::read_snapshot_raw,
    storage_location::data_dir,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use tauri::Manager;

const DEFAULT_LIMIT: usize = 20;
const MAX_LIMIT: usize = 50;
const MAX_TERMS: usize = 8;
const MAX_FILES: usize = 40;
const SNIPPET_BEFORE: usize = 24;
const SNIPPET_CHARS: usize = 120;
const MAX_ASKS: usize = 4;
const ASK_CHARS: usize = 80;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSearchRequest {
    /// 空格分开的关键词；留空时按最近活动列出。
    #[serde(default)]
    query: String,
    /// 只找这些项目（归一后的路径）；不给时找全部。
    projects: Option<Vec<String>>,
    /// 只在这些会话里找。
    session_ids: Option<Vec<String>>,
    /// 不要这些会话。
    #[serde(default)]
    excluded: Vec<String>,
    /// 这段时间里有对话的。
    #[serde(flatten)]
    range: TimeRange,
    offset: Option<usize>,
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSearchResult {
    /// 一共符合多少个。
    total: usize,
    hits: Vec<SessionSearchHit>,
    /// 外部历史太多，这次没有看全，可能漏掉会话。
    is_incomplete: bool,
}

/// 指定的时间段里做了什么。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionActivitySpan {
    /// 有对话的轮数；为 0 时只知道这段时间更新过。
    turns: usize,
    first_turn: usize,
    last_turn: usize,
    /// 人最近说的几句话。
    asks: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSearchHit {
    agent_id: String,
    project: String,
    session_id: String,
    title: String,
    is_archived: bool,
    /// 最后一次干活的时间；没有记录时为空。
    updated_at: Option<String>,
    cwd: Option<String>,
    total_turns: usize,
    /// 命中的那一段，以及在第几轮。
    snippet: Option<String>,
    turn: Option<usize>,
    /// 给了时间段时只算那段时间的。
    edited_files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    span: Option<SessionActivitySpan>,
    /// Supervisor 自己的对话。
    is_supervisor: bool,
    /// 外部历史记录里读取到的上下文占用百分比（AAW SQLite 无记录时回退使用）。
    #[serde(skip_serializing_if = "Option::is_none")]
    context_percent: Option<u8>,
    /// 来自外部历史时，来源给人看的名字（如 Codex、Claude Code）。
    #[serde(skip_serializing_if = "Option::is_none")]
    source_name: Option<&'static str>,
}

fn terms_of(query: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    query
        .split_whitespace()
        .map(str::to_lowercase)
        .filter(|term| seen.insert(term.clone()))
        .take(MAX_TERMS)
        .collect()
}

/// 命中处前后的一小段，压成一行。
fn snippet_around(text: &str, term: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    // 小写化可能改变长度，按字符位置对齐而不是字节。
    let lower: Vec<char> = flat
        .chars()
        .map(|c| c.to_lowercase().next().unwrap_or(c))
        .collect();
    let needle: Vec<char> = term.chars().collect();
    let at = lower
        .windows(needle.len().max(1))
        .position(|part| part == needle)
        .unwrap_or(0);
    let start = at.saturating_sub(SNIPPET_BEFORE);
    let body = truncate_chars(&flat.chars().skip(start).collect::<String>(), SNIPPET_CHARS);
    if start > 0 {
        format!("…{body}")
    } else {
        body
    }
}

struct Match {
    score: usize,
    snippet: Option<(usize, String)>,
}

/// 每个词取它命中的最重要的位置；至少命中一个词才算。
fn match_terms(title: &str, turns: &[&RawTurn], terms: &[String]) -> Option<Match> {
    let title = title.to_lowercase();
    let mut score = 0;
    let mut best: Option<(usize, usize, String)> = None;
    for term in terms {
        let mut weight = if title.contains(term) { 6 } else { 0 };
        // 从最近的一轮往前找，片段用最近的命中。
        for turn in turns.iter().rev() {
            let file = turn
                .edited_files
                .iter()
                .find(|file| file.to_lowercase().contains(term));
            let candidates = turn
                .user_parts
                .iter()
                .map(|text| (4, text))
                .chain(file.map(|file| (3, file)))
                .chain(turn.assistant_parts.iter().map(|text| (2, text)));
            for (value, text) in candidates {
                if !text.to_lowercase().contains(term) {
                    continue;
                }
                weight = weight.max(value);
                if best.as_ref().is_none_or(|(current, _, _)| value > *current) {
                    best = Some((value, turn.turn, snippet_around(text, term)));
                }
            }
        }
        if weight > 0 {
            // 命中更多不同的词，比一个词命中得更重要更有说服力。
            score += 10 + weight;
        }
    }
    (score > 0).then(|| Match {
        score,
        snippet: best.map(|(_, turn, text)| (turn, text)),
    })
}

fn title_of(record: &SessionRecord, turns: &[RawTurn]) -> String {
    record
        .display_title()
        .or_else(|| {
            turns
                .first()
                .and_then(|turn| turn.user_parts.first())
                .map(|text| truncate_chars(text.lines().next().unwrap_or(""), 60))
        })
        .filter(|title| !title.trim().is_empty())
        .unwrap_or_else(|| "会话".into())
}

/// 只看 AAW 自己的会话（测试用）。
#[cfg(test)]
pub(crate) fn search_in_dir(
    data: &Path,
    history: Option<&Path>,
    request: &SessionSearchRequest,
) -> Result<SessionSearchResult, String> {
    search_in_dir_with_external(data, history, &ExternalRoots::default(), request)
}

pub(crate) fn search_in_dir_with_external(
    data: &Path,
    history: Option<&Path>,
    external: &ExternalRoots,
    request: &SessionSearchRequest,
) -> Result<SessionSearchResult, String> {
    let set_of = |values: &Option<Vec<String>>| -> Option<HashSet<String>> {
        values
            .as_ref()
            .map(|values| values.iter().cloned().collect())
    };
    let projects = set_of(&request.projects);
    let session_ids = set_of(&request.session_ids);
    let excluded: HashSet<&str> = request.excluded.iter().map(String::as_str).collect();
    let terms = terms_of(&request.query);
    let limit = request.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let mut found: Vec<(usize, SessionSearchHit)> = Vec::new();
    // 预登记全部 AAW 会话元数据（无论是否已命中关键词），确保双源合并时绝不丢失手动标题、归档与 is_supervisor。
    struct AawMeta {
        title: Option<String>,
        is_archived: bool,
        is_supervisor: bool,
        cwd: Option<String>,
        hit_idx: Option<usize>,
    }
    let mut aaw_meta: HashMap<(String, String, String), AawMeta> = HashMap::new();
    for record in read_session_records(data, history)?.into_records() {
        let Some(session_id) = record.owner.session_id.clone() else {
            continue;
        };
        if projects
            .as_ref()
            .is_some_and(|projects| !projects.contains(&record.owner.project))
            || session_ids
                .as_ref()
                .is_some_and(|ids| !ids.contains(&session_id))
            || excluded.contains(session_id.as_str())
        {
            continue;
        }
        let scope = serde_json::to_string(&[
            &record.owner.agent_id,
            &format!("{}#{session_id}", record.owner.project),
        ])
        .map_err(|error| error.to_string())?;
        // 单个会话读不出来时只按标题找它，不影响其他会话。
        let raw = read_snapshot_raw(data, &scope).ok().flatten();
        let is_supervisor = raw.as_deref().is_some_and(is_supervisor_chat);
        let turns = raw.as_deref().map(parse_turns).unwrap_or_default();
        let title = title_of(&record, &turns);
        let meta_key = (
            record.owner.agent_id.clone(),
            record.owner.project.clone(),
            session_id.clone(),
        );
        aaw_meta.insert(
            meta_key.clone(),
            AawMeta {
                title: record.display_title(),
                is_archived: record.metadata.archive.is_some(),
                is_supervisor,
                cwd: record.metadata.cwd.clone(),
                hit_idx: None,
            },
        );
        let last_spoken = turns
            .iter()
            .rev()
            .find_map(|turn| turn.span.as_ref())
            .map(|(_, end)| end.clone());
        // 两个时间都是 ISO 格式的 UTC，按文字比较就是按先后比较。
        let updated_at = last_spoken.clone().max(record.listed_at());
        let active: Vec<&RawTurn> = turns
            .iter()
            .filter(|turn| turn.is_within(&request.range))
            .collect();
        // 对话没有时间可查时，才用会话的更新时间判断。
        let is_touched = last_spoken.is_none()
            && updated_at
                .as_deref()
                .is_some_and(|at| request.range.overlaps(at, at));
        if !request.range.is_open() && active.is_empty() && !is_touched {
            continue;
        }
        let matched = if terms.is_empty() {
            Match {
                score: 0,
                snippet: None,
            }
        } else if let Some(matched) = match_terms(&title, &active, &terms) {
            matched
        } else {
            continue;
        };
        let mut edited_files = BTreeSet::new();
        for file in active.iter().rev().flat_map(|turn| &turn.edited_files) {
            if edited_files.len() >= MAX_FILES {
                break;
            }
            edited_files.insert(file.clone());
        }
        let (turn, snippet) = match matched.snippet {
            Some((turn, text)) => (Some(turn), Some(text)),
            None => (None, None),
        };
        let span = (!request.range.is_open()).then(|| {
            let spoken: Vec<_> = active
                .iter()
                .filter(|turn| !turn.user_parts.is_empty())
                .collect();
            SessionActivitySpan {
                turns: active.len(),
                first_turn: active.first().map_or(0, |turn| turn.turn),
                last_turn: active.last().map_or(0, |turn| turn.turn),
                asks: spoken[spoken.len().saturating_sub(MAX_ASKS)..]
                    .iter()
                    .map(|turn| single_line_preview(&turn.user_parts, ASK_CHARS))
                    .collect(),
            }
        });
        let idx = found.len();
        if let Some(entry) = aaw_meta.get_mut(&meta_key) {
            entry.hit_idx = Some(idx);
        }
        found.push((
            matched.score,
            SessionSearchHit {
                agent_id: record.owner.agent_id.clone(),
                project: record.owner.project.clone(),
                session_id,
                title,
                is_archived: record.metadata.archive.is_some(),
                updated_at,
                cwd: record.metadata.cwd.clone(),
                total_turns: turns.len(),
                snippet,
                turn,
                edited_files: edited_files.into_iter().collect(),
                span,
                is_supervisor,
                context_percent: None,
                source_name: None,
            },
        ));
    }

    // 合并外部 CLI（Codex / Claude Code）的本地明文会话记录（不启动任何 Agent 进程）。
    let need_turns = !terms.is_empty() || !request.range.is_open();
    let scan = scan_external_sessions(
        data,
        external,
        projects.as_ref(),
        session_ids.as_ref(),
        &excluded,
        need_turns,
    );
    for ext in scan.hits {
        let key = (
            ext.agent_id.clone(),
            ext.project.clone(),
            ext.session_id.clone(),
        );
        let aaw_entry = aaw_meta.get(&key);
        let effective_title = aaw_entry
            .and_then(|m| m.title.clone())
            .unwrap_or_else(|| ext.title.clone());
        let effective_archived = aaw_entry.is_some_and(|m| m.is_archived);
        let effective_supervisor = aaw_entry.is_some_and(|m| m.is_supervisor);

        let turns = ext.turns.unwrap_or_default();
        let active: Vec<&RawTurn> = turns
            .iter()
            .filter(|turn| turn.is_within(&request.range))
            .collect();
        let is_touched = turns.is_empty()
            && ext
                .updated_at
                .as_deref()
                .is_some_and(|at| request.range.overlaps(at, at));
        let ext_edited_files: Vec<String> = if !request.range.is_open() && !active.is_empty() {
            let mut set = BTreeSet::new();
            for file in active.iter().rev().flat_map(|turn| &turn.edited_files) {
                if set.len() >= MAX_FILES {
                    break;
                }
                set.insert(file.clone());
            }
            set.into_iter().collect()
        } else {
            ext.edited_files
        };

        if let Some(existing_idx) = aaw_entry.and_then(|m| m.hit_idx) {
            // 已有 AAW 命中：保留手动标题/归档/is_supervisor，合并外部更新内容、改过的文件与上下文占比。
            let (existing_score, existing) = &mut found[existing_idx];
            if existing.context_percent.is_none() {
                existing.context_percent = ext.context_percent;
            }
            if existing.cwd.is_none() {
                existing.cwd = Some(ext.cwd);
            }
            if ext.total_turns > existing.total_turns {
                existing.total_turns = ext.total_turns;
                if !ext_edited_files.is_empty() {
                    let mut merged: BTreeSet<String> =
                        existing.edited_files.iter().cloned().collect();
                    for f in ext_edited_files {
                        if merged.len() >= MAX_FILES {
                            break;
                        }
                        merged.insert(f);
                    }
                    existing.edited_files = merged.into_iter().collect();
                }
            }
            if ext.updated_at > existing.updated_at {
                existing.updated_at = ext.updated_at;
            }
            if !terms.is_empty() {
                if let Some(m) = match_terms(&effective_title, &active, &terms) {
                    if m.score > *existing_score {
                        *existing_score = m.score;
                        if let Some((t, s)) = m.snippet {
                            existing.turn = Some(t);
                            existing.snippet = Some(s);
                        }
                    }
                }
            }
            continue;
        }

        if !request.range.is_open() && active.is_empty() && !is_touched {
            continue;
        }
        let matched = if terms.is_empty() {
            Match {
                score: 0,
                snippet: None,
            }
        } else if let Some(matched) = match_terms(&effective_title, &active, &terms) {
            matched
        } else {
            continue;
        };
        let (turn, snippet) = match matched.snippet {
            Some((turn, text)) => (Some(turn), Some(text)),
            None => (None, None),
        };
        let span = (!request.range.is_open()).then(|| {
            let spoken: Vec<_> = active
                .iter()
                .filter(|turn| !turn.user_parts.is_empty())
                .collect();
            SessionActivitySpan {
                turns: active.len(),
                first_turn: active.first().map_or(0, |turn| turn.turn),
                last_turn: active.last().map_or(0, |turn| turn.turn),
                asks: spoken[spoken.len().saturating_sub(MAX_ASKS)..]
                    .iter()
                    .map(|turn| single_line_preview(&turn.user_parts, ASK_CHARS))
                    .collect(),
            }
        });
        found.push((
            matched.score,
            SessionSearchHit {
                // AAW 登记过的会话是在 AAW 里开的，不算外部来源。
                source_name: aaw_entry
                    .is_none()
                    .then(|| crate::external_sessions::source_name(&ext.agent_id))
                    .flatten(),
                agent_id: ext.agent_id,
                project: ext.project,
                session_id: ext.session_id,
                title: effective_title,
                is_archived: effective_archived,
                updated_at: ext.updated_at,
                cwd: aaw_entry.and_then(|m| m.cwd.clone()).or(Some(ext.cwd)),
                total_turns: ext.total_turns,
                snippet,
                turn,
                edited_files: ext_edited_files,
                span,
                is_supervisor: effective_supervisor,
                context_percent: ext.context_percent,
            },
        ));
    }
    found.sort_by(|(left, a), (right, b)| {
        right
            .cmp(left)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    Ok(SessionSearchResult {
        total: found.len(),
        hits: found
            .into_iter()
            .skip(request.offset.unwrap_or(0))
            .take(limit)
            .map(|(_, hit)| hit)
            .collect(),
        is_incomplete: scan.is_incomplete,
    })
}

#[tauri::command]
pub async fn session_search(
    app: tauri::AppHandle,
    request: SessionSearchRequest,
) -> Result<SessionSearchResult, String> {
    let data = data_dir(&app)?;
    let home = app.path().home_dir().ok();
    let history = home.as_ref().map(|h| h.join(".cac/projects"));
    let external = home
        .as_deref()
        .map(ExternalRoots::from_home)
        .unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        search_in_dir_with_external(&data, history.as_deref(), &external, &request)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session_layout::SessionIdentity;
    use serde_json::{Value, json};

    fn save(data: &Path, project: &str, id: &str, metadata: Value, items: Option<Value>) {
        let scope = serde_json::to_string(&["agent", &format!("{project}#{id}")]).unwrap();
        let dir = SessionIdentity::from_scope(&scope)
            .unwrap()
            .ensure(data)
            .unwrap();
        std::fs::write(dir.join("metadata.json"), metadata.to_string()).unwrap();
        if let Some(items) = items {
            let head = serde_json::to_string(&Some(&scope)).unwrap();
            let body = json!({"version": 1, "items": items});
            std::fs::write(dir.join("messages.json"), format!("{head}\n{body}")).unwrap();
        }
    }

    fn listed(title: &str, at: &str) -> Value {
        json!({"archive": null, "unread": false, "cwd": null, "listing": {"title": title, "updatedAt": at}})
    }

    fn search(data: &Path, query: &str, projects: &[&str]) -> Vec<SessionSearchHit> {
        search_in_dir(
            data,
            None,
            &SessionSearchRequest {
                query: query.into(),
                projects: Some(projects.iter().map(|path| (*path).to_owned()).collect()),
                ..Default::default()
            },
        )
        .unwrap()
        .hits
    }

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        save(
            data,
            "d:/web",
            "login",
            listed("修登录页", "2026-12-01T10:00:00Z"),
            Some(json!([
                {"kind": "user", "text": "登录提交后白屏", "createdAt": "2026-12-02T10:00:00Z"},
                {"kind": "tool", "title": "edit", "toolKind": "edit", "locations": [{"path": "src/Auth.ts"}]},
                {"kind": "assistant", "text": "原因是 Token 过期后没有跳转。"}
            ])),
        );
        save(
            data,
            "d:/web",
            "title-only",
            listed("整理接口文档", "2026-12-05T10:00:00Z"),
            None,
        );
        save(
            data,
            "d:/api",
            "other",
            listed("接口限流", "2026-12-03T10:00:00Z"),
            Some(json!([
                {"kind": "user", "text": "token 接口要限流"}
            ])),
        );
        save(
            data,
            "d:/supervisor",
            "chat",
            listed("对话", "2026-12-09T10:00:00Z"),
            Some(json!([
                {"kind": "user", "text": "token 又过期了", "display": {"source": "taskBoard", "visible": "token 又过期了", "foldLabel": "Supervisor 工作说明"}}
            ])),
        );
        dir
    }

    #[test]
    fn finds_by_content_title_and_file() {
        let dir = fixture();
        let hits = search(dir.path(), "token", &["d:/web"]);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "login");
        assert!(!hits[0].is_supervisor);
        assert_eq!(hits[0].turn, Some(1));
        assert!(hits[0].snippet.as_ref().unwrap().contains("Token 过期"));
        assert_eq!(hits[0].edited_files, vec!["src/Auth.ts"]);
        assert_eq!(hits[0].updated_at.as_deref(), Some("2026-12-02T10:00:00Z"));
        assert_eq!(
            search(dir.path(), "auth.ts", &["d:/web"])[0].session_id,
            "login"
        );
        assert_eq!(
            search(dir.path(), "文档", &["d:/web"])[0].session_id,
            "title-only"
        );
        assert!(search(dir.path(), "不存在的词", &["d:/web"]).is_empty());
    }

    #[test]
    fn own_chats_are_found_and_marked() {
        let dir = fixture();
        let hits = search(dir.path(), "token", &["d:/supervisor"]);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "chat");
        assert!(hits[0].is_supervisor);
        assert_eq!(hits[0].snippet.as_deref(), Some("token 又过期了"));
    }

    #[test]
    fn more_matched_terms_rank_first_and_projects_are_scoped() {
        let dir = fixture();
        let hits = search(dir.path(), "token 限流 接口", &["d:/web", "d:/api"]);
        let ids: Vec<_> = hits.iter().map(|hit| hit.session_id.as_str()).collect();
        assert_eq!(ids, ["other", "title-only", "login"]);
    }

    #[test]
    fn without_query_lists_latest_first_and_marks_archived() {
        let dir = fixture();
        save(
            dir.path(),
            "d:/web",
            "old",
            json!({
                "archive": {"title": "归档的", "updatedAt": "2026-11-01T10:00:00Z"}, "unread": false, "cwd": null
            }),
            None,
        );
        let hits = search(dir.path(), "", &["d:/web"]);
        let ids: Vec<_> = hits.iter().map(|hit| hit.session_id.as_str()).collect();
        assert_eq!(ids, ["title-only", "login", "old"]);
        assert!(hits[2].is_archived);
        assert_eq!(hits[2].title, "归档的");
    }

    #[test]
    fn snippet_keeps_context_around_the_hit() {
        let text = format!("{}目标词{}", "前".repeat(60), "后".repeat(200));
        let snippet = snippet_around(&text, "目标词");
        assert!(snippet.starts_with('…') && snippet.ends_with('…'));
        assert!(snippet.contains("目标词"));
        assert!(snippet.chars().count() <= SNIPPET_CHARS + 2);
    }

    #[test]
    fn time_range_counts_only_turns_inside_it() {
        let dir = fixture();
        save(
            dir.path(),
            "d:/web",
            "two-days",
            listed("改下单接口", "2026-12-04T10:00:00Z"),
            Some(json!([
                {"kind": "user", "text": "先改校验", "createdAt": "2026-12-02T09:00:00Z"},
                {"kind": "tool", "title": "edit", "toolKind": "edit", "locations": [{"path": "check.ts"}]},
                {"kind": "user", "text": "再补测试", "createdAt": "2026-12-03T09:00:00Z"},
                {"kind": "tool", "title": "edit", "toolKind": "edit", "locations": [{"path": "check.test.ts"}]}
            ])),
        );
        let day = |from: &str, to: &str, extra: SessionSearchRequest| {
            search_in_dir(
                dir.path(),
                None,
                &SessionSearchRequest {
                    range: TimeRange {
                        from: Some(format!("{from}T00:00:00Z")),
                        to: Some(format!("{to}T00:00:00Z")),
                    },
                    ..extra
                },
            )
            .unwrap()
        };
        // 不限项目；对话没有时间的会话按更新时间算。
        let found = day("2026-12-03", "2026-12-04", Default::default());
        let ids: Vec<_> = found
            .hits
            .iter()
            .map(|hit| hit.session_id.as_str())
            .collect();
        assert_eq!(ids, ["two-days", "other"]);
        let span = found.hits[0].span.as_ref().unwrap();
        assert_eq!((span.turns, span.first_turn, span.last_turn), (1, 2, 2));
        assert_eq!(span.asks, ["再补测试"]);
        assert_eq!(found.hits[0].edited_files, ["check.test.ts"]);
        // 只改过标题或被打开过，不算那天有动静。
        assert_eq!(day("2026-12-04", "2026-12-05", Default::default()).total, 0);
        // 翻页时仍给出总数。
        let page = day(
            "2026-12-02",
            "2026-12-04",
            SessionSearchRequest {
                offset: Some(1),
                limit: Some(1),
                ..Default::default()
            },
        );
        assert_eq!((page.total, page.hits.len()), (3, 1));
        // 关键词只在这段时间里找。
        let search = |query: &str| {
            day(
                "2026-12-03",
                "2026-12-04",
                SessionSearchRequest {
                    query: query.into(),
                    excluded: vec!["other".into()],
                    ..Default::default()
                },
            )
            .total
        };
        assert_eq!((search("测试"), search("校验"), search("限流")), (1, 0, 0));
    }
}

