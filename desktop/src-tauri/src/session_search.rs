//! 在本机会话记录里找会话（供 Supervisor 挑选能接着用的旧会话）。
//!
//! - 只读本地记录，不启动 Agent，在 `spawn_blocking` 中执行；
//! - 匹配标题、人说的话、Agent 的回复和改过的文件，命中的词越多越靠前，同分时新的在前；
//! - 没有消息记录的会话只按标题匹配；已删除的不出现；
//! - Supervisor 自己的对话不算：里面总有用户刚说的那句话。
use crate::{
    session_inspect::{RawTurn, is_supervisor_chat, parse_turns, truncate_chars},
    session_metadata::{SessionRecord, read_session_records},
    session_snapshots::read_snapshot_raw,
    storage_location::data_dir,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashSet};
use std::path::Path;
use tauri::Manager;

const DEFAULT_LIMIT: usize = 20;
const MAX_LIMIT: usize = 50;
const MAX_TERMS: usize = 8;
const MAX_FILES: usize = 40;
const SNIPPET_BEFORE: usize = 24;
const SNIPPET_CHARS: usize = 120;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSearchRequest {
    /// 空格分开的关键词；留空时按最近活动列出。
    #[serde(default)]
    query: String,
    /// 只找这些项目（归一后的路径）。
    projects: Vec<String>,
    /// 只取这一个会话。
    session_id: Option<String>,
    limit: Option<usize>,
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
    edited_files: Vec<String>,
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
fn match_terms(title: &str, turns: &[RawTurn], terms: &[String]) -> Option<Match> {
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

pub(crate) fn search_in_dir(
    data: &Path,
    history: Option<&Path>,
    request: &SessionSearchRequest,
) -> Result<Vec<SessionSearchHit>, String> {
    let projects: HashSet<&str> = request.projects.iter().map(String::as_str).collect();
    let terms = terms_of(&request.query);
    let limit = request.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let mut found = Vec::new();
    for record in read_session_records(data, history)?.into_records() {
        let Some(session_id) = record.owner.session_id.clone() else {
            continue;
        };
        if !projects.contains(record.owner.project.as_str())
            || request
                .session_id
                .as_ref()
                .is_some_and(|id| *id != session_id)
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
        if raw.as_deref().is_some_and(is_supervisor_chat) {
            continue;
        }
        let turns = raw.as_deref().map(parse_turns).unwrap_or_default();
        let title = title_of(&record, &turns);
        let matched = if terms.is_empty() {
            Match {
                score: 0,
                snippet: None,
            }
        } else if let Some(matched) = match_terms(&title, &turns, &terms) {
            matched
        } else {
            continue;
        };
        let spoken = turns.iter().rev().find_map(|turn| turn.created_at.clone());
        // 两个时间都是 ISO 格式的 UTC，按文字比较就是按先后比较。
        let updated_at = spoken.max(record.listed_at());
        let mut edited_files = BTreeSet::new();
        for file in turns.iter().rev().flat_map(|turn| &turn.edited_files) {
            if edited_files.len() >= MAX_FILES {
                break;
            }
            edited_files.insert(file.clone());
        }
        let (turn, snippet) = match matched.snippet {
            Some((turn, text)) => (Some(turn), Some(text)),
            None => (None, None),
        };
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
            },
        ));
    }
    found.sort_by(|(left, a), (right, b)| {
        right
            .cmp(left)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    Ok(found.into_iter().take(limit).map(|(_, hit)| hit).collect())
}

#[tauri::command]
pub async fn session_search(
    app: tauri::AppHandle,
    request: SessionSearchRequest,
) -> Result<Vec<SessionSearchHit>, String> {
    let data = data_dir(&app)?;
    let history = app
        .path()
        .home_dir()
        .ok()
        .map(|home| home.join(".cac/projects"));
    tauri::async_runtime::spawn_blocking(move || search_in_dir(&data, history.as_deref(), &request))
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
                projects: projects.iter().map(|path| (*path).to_owned()).collect(),
                session_id: None,
                limit: None,
            },
        )
        .unwrap()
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
            "d:/web",
            "chat",
            listed("对话", "2026-12-09T10:00:00Z"),
            Some(json!([
                {"kind": "user", "text": "token 又过期了", "display": {"source": "taskBoard", "visible": "token 又过期了", "foldLabel": "Supervisor 工作说明"}}
            ])),
        );
        dir
    }

    #[test]
    fn finds_by_content_title_and_file_and_skips_own_chat() {
        let dir = fixture();
        let hits = search(dir.path(), "token", &["d:/web"]);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "login");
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
}
