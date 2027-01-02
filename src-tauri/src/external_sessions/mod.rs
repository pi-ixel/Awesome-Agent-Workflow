//! 免启动读取外部 CLI（Codex / Claude Code）的本地明文会话记录，
//! 供 Supervisor 的 `session_search` 与 `session_record_read` 统一检索与查阅。
//!
//! 护栏对齐 `codeagent_history.rs`：
//! - 拒绝 symlink，单文件上限 64MB，单行上限 8MB，扫描目录数上限 512，单次扫描 3s 熔断；
//! - 容忍外部 CLI 实时追加产生的尾部半截 JSON 行，且不把残缺状态写入持久缓存；
//! - 绝不反解 Claude 编码目录名，只认 JSONL 内部 `cwd` 字段并用 `path_key` 归一化；
//! - 按 `(agent_id, path_key(project), session_id)` 三元组与 AAW 快照去重（AAW 里开在别的目录下的，也按工作目录认），并过 `deleted()` 墓碑。

pub(crate) mod cache;
pub(crate) mod claude;
pub(crate) mod codex;

use crate::{
    session_index::SessionIndex,
    session_inspect::RawTurn,
    session_layout::SessionIdentity,
    session_metadata::deleted,
};
use cache::{CachedSessionMeta, ExternalSessionCache, file_stamp};
use claude::parse_claude_file;
use codex::parse_codex_file;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub(crate) const CODEX_AGENT_ID: &str = "codex";
pub(crate) const CLAUDE_AGENT_ID: &str = "claude";

/// 外部来源给人看的名字；AAW 里可能没有对应的 Agent，界面要靠它显示来源。
pub(crate) fn source_name(agent_id: &str) -> Option<&'static str> {
    match agent_id {
        CODEX_AGENT_ID => Some("Codex"),
        CLAUDE_AGENT_ID => Some("Claude Code"),
        _ => None,
    }
}

const MAX_DIRS: usize = 512;
const MAX_FILES_ENUMERATED: usize = 2_000;
const MAX_COLD_PARSE_PER_SCAN: usize = 50;
const SCAN_TIMEOUT: Duration = Duration::from_secs(3);

/// 一次扫描最多花多少功夫。
pub(crate) struct ScanLimits {
    timeout: Duration,
    cold_files: usize,
}

impl ScanLimits {
    /// 有人等着结果：没读过的只读一部分，读不完如实说明。
    pub(crate) const fn interactive() -> Self {
        Self {
            timeout: SCAN_TIMEOUT,
            cold_files: MAX_COLD_PARSE_PER_SCAN,
        }
    }

    /// 后台建索引：读完为止。
    pub(crate) const fn thorough() -> Self {
        Self {
            timeout: Duration::from_secs(20 * 60),
            cold_files: usize::MAX,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct ExternalRoots {
    pub codex_sessions: Option<PathBuf>,
    pub claude_projects: Option<PathBuf>,
}

/// 与 CLI 自身的取法一致：环境变量给了绝对路径就用它，否则用主目录下的默认目录。
fn data_dir_of(configured: Option<std::ffi::OsString>, fallback: PathBuf) -> PathBuf {
    configured
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or(fallback)
}

/// Codex 数据目录：`CODEX_HOME`，缺省 `~/.codex`。
pub(crate) fn codex_home(home: &Path) -> PathBuf {
    data_dir_of(std::env::var_os("CODEX_HOME"), home.join(".codex"))
}

/// Claude Code 数据目录：`CLAUDE_CONFIG_DIR`，缺省 `~/.claude`。
fn claude_home(home: &Path) -> PathBuf {
    data_dir_of(std::env::var_os("CLAUDE_CONFIG_DIR"), home.join(".claude"))
}

impl ExternalRoots {
    pub(crate) fn from_home(home: &Path) -> Self {
        Self {
            codex_sessions: Some(codex_home(home).join("sessions")),
            claude_projects: Some(claude_home(home).join("projects")),
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.codex_sessions.is_none() && self.claude_projects.is_none()
    }
}

pub(crate) struct ExternalSessionHitInput {
    pub agent_id: String,
    pub project: String,
    pub session_id: String,
    pub cwd: String,
    pub title: String,
    pub updated_at: Option<String>,
    pub total_turns: usize,
    pub context_percent: Option<u8>,
    pub edited_files: Vec<String>,
    /// 当搜索需要正文匹配或时间段过滤时才按需填充；空查询直接复用缓存摘要。
    pub turns: Option<Vec<RawTurn>>,
}

/// 一次扫描的结果。历史太多或太慢时会提前停下，`is_incomplete` 说明没有看全。
#[derive(Default)]
pub(crate) struct ExternalScan {
    pub hits: Vec<ExternalSessionHitInput>,
    pub is_incomplete: bool,
}

struct CandidateFile {
    agent_id: &'static str,
    path: PathBuf,
    mtime_ms: u64,
    size: u64,
}

fn collect_jsonl_files(
    root: &Path,
    agent_id: &'static str,
    max_depth: usize,
    deadline: Instant,
    out: &mut Vec<CandidateFile>,
) -> bool {
    let Ok(root_meta) = fs::symlink_metadata(root) else {
        return false;
    };
    if !root_meta.is_dir() || root_meta.file_type().is_symlink() {
        return false;
    }

    let mut stack = vec![(root.to_path_buf(), 0usize)];
    let mut dirs_visited = 0usize;
    let mut truncated = false;

    while let Some((dir, depth)) = stack.pop() {
        if Instant::now() >= deadline
            || dirs_visited >= MAX_DIRS
            || out.len() >= MAX_FILES_ENUMERATED
        {
            truncated = true;
            break;
        }
        dirs_visited += 1;
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if Instant::now() >= deadline || out.len() >= MAX_FILES_ENUMERATED {
                truncated = true;
                break;
            }
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                if depth < max_depth {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let is_jsonl = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("jsonl"));
            if !is_jsonl {
                continue;
            }
            if agent_id == CLAUDE_AGENT_ID {
                if path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("agent-"))
                {
                    continue;
                }
            }
            let (mtime_ms, size) = file_stamp(&meta);
            out.push(CandidateFile {
                agent_id,
                path,
                mtime_ms,
                size,
            });
        }
    }
    truncated
}

fn parse_by_agent(agent_id: &str, path: &Path) -> Option<claude::ParsedExternalSession> {
    match agent_id {
        CODEX_AGENT_ID => parse_codex_file(path),
        CLAUDE_AGENT_ID => parse_claude_file(path),
        _ => None,
    }
}

fn is_tombstoned(data: &Path, agent_id: &str, project: &str, session_id: &str) -> bool {
    let Ok(scope) = serde_json::to_string(&[agent_id, &format!("{project}#{session_id}")]) else {
        return false;
    };
    let Some(owner) = SessionIdentity::from_scope(&scope) else {
        return false;
    };
    deleted(data, &owner).unwrap_or(false)
}

/// 枚举并按需解析外部历史会话，供 `session_search` 使用。
/// `need_turns = false`（空查询且无时间段过滤）时命中缓存的文件不重开磁盘解析，实现毫秒级返回。
pub(crate) fn scan_external_sessions(
    data: &Path,
    roots: &ExternalRoots,
    projects: Option<&HashSet<String>>,
    session_ids: Option<&HashSet<String>>,
    excluded: &HashSet<&str>,
    need_turns: bool,
    limits: &ScanLimits,
    index: &SessionIndex,
) -> ExternalScan {
    if roots.is_empty() {
        return ExternalScan::default();
    }
    let deadline = Instant::now() + limits.timeout;
    let mut candidates = Vec::new();
    let mut enum_truncated = false;
    if let Some(ref codex_root) = roots.codex_sessions {
        enum_truncated |= collect_jsonl_files(codex_root, CODEX_AGENT_ID, 5, deadline, &mut candidates);
    }
    if let Some(ref claude_root) = roots.claude_projects {
        enum_truncated |= collect_jsonl_files(claude_root, CLAUDE_AGENT_ID, 2, deadline, &mut candidates);
    }
    // 定向按 session_ids 查找时优先把文件名含目标 session_id 的候选排到最前，避免被 50 冷扫上限饿死
    let matches_target_filename = |path: &Path| -> bool {
        let Some(ids) = session_ids else {
            return false;
        };
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            return false;
        };
        ids.iter().any(|id| name.contains(id.as_str()))
    };
    candidates.sort_by(|a, b| {
        matches_target_filename(&b.path)
            .cmp(&matches_target_filename(&a.path))
            .then_with(|| b.mtime_ms.cmp(&a.mtime_ms))
    });

    let mut cache = ExternalSessionCache::load(data);
    let seen_paths: HashSet<String> = candidates
        .iter()
        .map(|c| c.path.to_string_lossy().into_owned())
        .collect();

    let mut results = Vec::new();
    let mut cold_parsed = 0usize;
    let mut is_incomplete = enum_truncated;

    for cand in &candidates {
        if Instant::now() >= deadline {
            is_incomplete = true;
            break;
        }
        if let Some(cached) = cache.get(&cand.path, cand.mtime_ms, cand.size).cloned() {
            if projects.is_some_and(|p| !p.contains(&cached.project))
                || session_ids.is_some_and(|ids| !ids.contains(&cached.session_id))
                || excluded.contains(cached.session_id.as_str())
                || is_tombstoned(data, &cached.agent_id, &cached.project, &cached.session_id)
            {
                continue;
            }
            let stamp = (cand.mtime_ms, cand.size);
            let turns = if !need_turns {
                None
            } else if let Some(turns) = index.get::<Vec<RawTurn>>(&cand.path, stamp) {
                Some(turns)
            } else {
                let parsed = parse_by_agent(&cached.agent_id, &cand.path);
                if let Some(parsed) = parsed.as_ref().filter(|parsed| !parsed.is_partial_tail) {
                    index.put(&cand.path, stamp, &parsed.turns);
                }
                parsed.map(|parsed| parsed.turns)
            };
            results.push(ExternalSessionHitInput {
                agent_id: cached.agent_id,
                project: cached.project,
                session_id: cached.session_id,
                cwd: cached.cwd,
                title: cached.title,
                updated_at: cached.updated_at,
                total_turns: cached.total_turns,
                context_percent: cached.context_percent,
                edited_files: cached.edited_files,
                turns,
            });
            continue;
        }

        let targeted = matches_target_filename(&cand.path);
        if !targeted && cold_parsed >= limits.cold_files {
            is_incomplete = true;
            continue;
        }
        if !targeted {
            cold_parsed += 1;
        }

        let Some(parsed) = parse_by_agent(cand.agent_id, &cand.path) else {
            continue;
        };
        let mut edited_files = std::collections::BTreeSet::new();
        for turn in parsed.turns.iter().rev() {
            for f in &turn.edited_files {
                if edited_files.len() >= 40 {
                    break;
                }
                edited_files.insert(f.clone());
            }
        }
        let edited_vec: Vec<String> = edited_files.into_iter().collect();

        // 尾行不完整（外部 CLI 正在写入）时不写入持久缓存，避免固化残缺状态
        if !parsed.is_partial_tail {
            index.put(&cand.path, (cand.mtime_ms, cand.size), &parsed.turns);
            cache.put(CachedSessionMeta {
                path: cand.path.to_string_lossy().into_owned(),
                mtime_ms: cand.mtime_ms,
                size: cand.size,
                agent_id: cand.agent_id.to_string(),
                project: parsed.project.clone(),
                session_id: parsed.session_id.clone(),
                cwd: parsed.cwd.clone(),
                title: parsed.title.clone(),
                updated_at: parsed.updated_at.clone(),
                total_turns: parsed.turns.len(),
                context_percent: parsed.context_percent,
                edited_files: edited_vec.clone(),
            });
        }

        if projects.is_some_and(|p| !p.contains(&parsed.project))
            || session_ids.is_some_and(|ids| !ids.contains(&parsed.session_id))
            || excluded.contains(parsed.session_id.as_str())
            || is_tombstoned(data, cand.agent_id, &parsed.project, &parsed.session_id)
        {
            continue;
        }

        results.push(ExternalSessionHitInput {
            agent_id: cand.agent_id.to_string(),
            project: parsed.project,
            session_id: parsed.session_id,
            cwd: parsed.cwd,
            title: parsed.title,
            updated_at: parsed.updated_at,
            total_turns: parsed.turns.len(),
            context_percent: parsed.context_percent,
            edited_files: edited_vec,
            turns: Some(parsed.turns),
        });
    }

    if !enum_truncated && Instant::now() < deadline {
        cache.prune_missing(&seen_paths);
    }
    cache.save();
    ExternalScan {
        hits: results,
        is_incomplete,
    }
}

/// 按 `scope` 免启动读取单条外部会话的轮次，供 `session_inspect::read_in_dir_with_external` 兜底/合并使用。
pub(crate) fn read_external_turns_for_scope(
    data: &Path,
    roots: &ExternalRoots,
    scope: &str,
) -> Option<Vec<RawTurn>> {
    if roots.is_empty() {
        return None;
    }
    let owner = SessionIdentity::from_scope(scope)?;
    let session_id = owner.session_id.as_deref()?;
    if owner.agent_id != CODEX_AGENT_ID && owner.agent_id != CLAUDE_AGENT_ID {
        return None;
    }
    if deleted(data, &owner).unwrap_or(false) {
        return None;
    }

    // 1. 优先查持久缓存中的 O(1) 反向索引 (agent_id, project, session_id) -> PathBuf
    let cache = ExternalSessionCache::load(data);
    if let Some(path) = cache.find_path(&owner.agent_id, &owner.project, session_id) {
        if let Some(parsed) = parse_by_agent(&owner.agent_id, &path) {
            if parsed.session_id == session_id && parsed.project == owner.project {
                return Some(parsed.turns);
            }
        }
    }

    // 2. 缓存未命中时做一次定向扫描
    let mut ids = HashSet::new();
    ids.insert(session_id.to_string());
    let mut projs = HashSet::new();
    projs.insert(owner.project.clone());
    let empty_excluded = HashSet::new();
    let scan = scan_external_sessions(
        data,
        roots,
        Some(&projs),
        Some(&ids),
        &empty_excluded,
        true,
        &ScanLimits::interactive(),
        &SessionIndex::open(data),
    );
    scan.hits
        .into_iter()
        .find(|hit| hit.agent_id == owner.agent_id && hit.session_id == session_id)
        .and_then(|hit| hit.turns)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        session_inspect::{SessionReadRequest, read_in_dir_with_external},
        session_metadata::mark_source_deleted,
        session_search::{SessionSearchRequest, search_in_dir_with_external},
    };
    use serde_json::json;

    #[test]
    fn data_dir_follows_cli_env_and_falls_back_to_home_default() {
        let fallback = PathBuf::from("/home/u/.codex");
        let custom = if cfg!(windows) { "D:\\codex-data" } else { "/data/codex" };
        assert_eq!(
            data_dir_of(Some(custom.into()), fallback.clone()),
            PathBuf::from(custom)
        );
        assert_eq!(data_dir_of(None, fallback.clone()), fallback);
        // 相对路径含义不明，不跟随
        assert_eq!(data_dir_of(Some("codex".into()), fallback.clone()), fallback);
    }

    fn write_claude_sample(root: &Path, slug: &str, name: &str, content: &str) -> PathBuf {
        let dir = root.join(slug);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, content).unwrap();
        path
    }

    fn write_codex_sample(root: &Path, rel: &str, content: &str) -> PathBuf {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, content).unwrap();
        path
    }

    #[test]
    fn reads_claude_and_codex_external_sessions_via_search_and_inspect() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let claude_root = tmp.path().join(".claude/projects");
        let codex_root = tmp.path().join(".codex/sessions");

        // Claude session: directory slug has lossy dashes, real cwd has spaces + dashes
        let claude_jsonl = [
            json!({
                "type": "user",
                "sessionId": "claude-s1",
                "cwd": "D:\\dev\\my-app v2",
                "timestamp": "2026-12-19T10:00:00Z",
                "message": { "role": "user", "content": "修复支付超时重试问题" }
            })
            .to_string(),
            json!({
                "type": "assistant",
                "sessionId": "claude-s1",
                "cwd": "D:\\dev\\my-app v2",
                "timestamp": "2026-12-19T10:02:00Z",
                "message": {
                    "role": "assistant",
                    "usage": { "input_tokens": 50000, "cache_read_input_tokens": 30000 },
                    "content": [
                        { "type": "text", "text": "已修复 payment.ts 中的重试退避逻辑。" },
                        { "type": "tool_use", "name": "Edit", "input": { "file_path": "src/payment.ts" } }
                    ]
                }
            })
            .to_string(),
            json!({
                "type": "user",
                "sessionId": "claude-s1",
                "cwd": "D:\\dev\\my-app v2",
                "timestamp": "2026-12-19T10:03:00Z",
                "message": {
                    "role": "user",
                    "content": [{ "type": "tool_result", "is_error": true, "content": "timeout" }]
                }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";
        write_claude_sample(&claude_root, "D--dev-my-app-v2", "claude-s1.jsonl", &claude_jsonl);
        // Subagent sidechain file MUST be ignored
        write_claude_sample(&claude_root, "D--dev-my-app-v2", "agent-sub1.jsonl", &claude_jsonl);

        // Codex rollout session in nested YYYY/MM/DD folder
        let codex_jsonl = [
            json!({
                "type": "session_meta",
                "timestamp": "2026-12-19T11:00:00Z",
                "payload": { "id": "codex-s1", "cwd": "D:\\dev\\my-app v2" }
            })
            .to_string(),
            json!({
                "type": "response_item",
                "timestamp": "2026-12-19T11:01:00Z",
                "payload": {
                    "type": "message",
                    "role": "user",
                    "content": [{ "type": "input_text", "text": "重构订单状态机" }]
                }
            })
            .to_string(),
            json!({
                "type": "response_item",
                "timestamp": "2026-12-19T11:02:00Z",
                "payload": {
                    "type": "custom_tool_call",
                    "name": "apply_patch",
                    "input": "*** Begin Patch\n*** Update File: src/order.rs\n@@\n*** End Patch"
                }
            })
            .to_string(),
            json!({
                "type": "response_item",
                "timestamp": "2026-12-19T11:03:00Z",
                "payload": {
                    "type": "message",
                    "role": "assistant",
                    "content": [{ "type": "output_text", "text": "订单状态机已重构完毕。" }]
                }
            })
            .to_string(),
            json!({
                "type": "event_msg",
                "timestamp": "2026-12-19T11:03:10Z",
                "payload": {
                    "type": "token_count",
                    "info": {
                        "model_context_window": 200000,
                        "last_token_usage": { "total_tokens": 120000 }
                    }
                }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";
        write_codex_sample(
            &codex_root,
            "2026/12/19/rollout-2026-12-19-codex-s1.jsonl",
            &codex_jsonl,
        );

        let roots = ExternalRoots {
            codex_sessions: Some(codex_root),
            claude_projects: Some(claude_root),
        };

        let req: SessionSearchRequest = serde_json::from_value(json!({
            "projects": ["d:/dev/my-app v2"]
        }))
        .unwrap();
        let result = search_in_dir_with_external(&data, None, &roots, &req).unwrap();

        let serialized = serde_json::to_value(&result).unwrap();
        let hits = serialized["hits"].as_array().unwrap();
        assert_eq!(hits.len(), 2, "expected 1 codex + 1 claude hit (subagent ignored)");

        let codex_hit = hits.iter().find(|h| h["agentId"] == "codex").unwrap();
        assert_eq!(codex_hit["sessionId"], "codex-s1");
        assert_eq!(codex_hit["project"], "d:/dev/my-app v2");
        assert_eq!(codex_hit["contextPercent"], 60);
        assert_eq!(codex_hit["sourceName"], "Codex");
        assert_eq!(codex_hit["editedFiles"], json!(["src/order.rs"]));

        let claude_hit = hits.iter().find(|h| h["agentId"] == "claude").unwrap();
        assert_eq!(claude_hit["sessionId"], "claude-s1");
        assert_eq!(claude_hit["contextPercent"], 40);
        assert_eq!(claude_hit["sourceName"], "Claude Code");
        assert_eq!(claude_hit["editedFiles"], json!(["src/payment.ts"]));

        // Verify session_record_read reads both external sessions cleanly
        let claude_scope = serde_json::to_string(&["claude", "d:/dev/my-app v2#claude-s1"]).unwrap();
        let codex_scope = serde_json::to_string(&["codex", "d:/dev/my-app v2#codex-s1"]).unwrap();
        let read_req: SessionReadRequest = serde_json::from_value(json!({
            "scopes": [claude_scope, codex_scope]
        }))
        .unwrap();
        let readings = read_in_dir_with_external(&data, &roots, &read_req);
        assert!(readings[0].found);
        assert_eq!(readings[0].total_turns, 1);
        assert_eq!(readings[0].turns[0].failed_tools, 1);
        assert!(readings[0].turns[0].user.contains("支付超时"));

        assert!(readings[1].found);
        assert_eq!(readings[1].total_turns, 1);
        assert!(readings[1].turns[0].assistant.contains("状态机已重构"));
    }

    #[test]
    fn merges_a_session_whose_folder_is_not_its_project() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let codex_root = tmp.path().join(".codex/sessions");
        let scope = serde_json::to_string(&["codex", "d:/repo#s-tree"]).unwrap();
        let dir = SessionIdentity::from_scope(&scope)
            .unwrap()
            .ensure(&data)
            .unwrap();
        fs::write(
            dir.join("metadata.json"),
            json!({
                "archive": null,
                "unread": false,
                "cwd": "D:\\trees\\repo-1",
                "listing": { "title": "在工作树里做的", "updatedAt": "2026-12-19T09:00:00Z" }
            })
            .to_string(),
        )
        .unwrap();
        let line = json!({
            "type": "session_meta",
            "timestamp": "2026-12-19T10:00:00Z",
            "payload": { "id": "s-tree", "cwd": "D:\\trees\\repo-1" }
        });
        write_codex_sample(
            &codex_root,
            "2026/12/19/rollout-s-tree.jsonl",
            &format!("{line}\n"),
        );
        let roots = ExternalRoots {
            codex_sessions: Some(codex_root),
            claude_projects: None,
        };
        let found =
            search_in_dir_with_external(&data, None, &roots, &SessionSearchRequest::default())
                .unwrap();
        let hits = serde_json::to_value(&found).unwrap()["hits"].clone();
        assert_eq!(hits.as_array().unwrap().len(), 1);
        assert_eq!(hits[0]["title"], "在工作树里做的");
    }

    #[test]
    fn deduplicates_with_aaw_snapshot_and_respects_tombstone_and_partial_tail() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let codex_root = tmp.path().join(".codex/sessions");

        // 1. Existing AAW snapshot with manual title + archive
        let scope = serde_json::to_string(&["codex", "d:/repo#s-dup"]).unwrap();
        let owner = SessionIdentity::from_scope(&scope).unwrap();
        let dir = owner.ensure(&data).unwrap();
        fs::write(
            dir.join("metadata.json"),
            json!({
                "archive": { "title": "我的手动标题", "updatedAt": "2026-12-19T12:00:00Z" },
                "unread": false,
                "cwd": "D:\\repo",
                "listing": { "title": "我的手动标题", "updatedAt": "2026-12-19T09:00:00Z" }
            })
            .to_string(),
        )
        .unwrap();

        let dup_jsonl = [
            json!({
                "type": "session_meta",
                "timestamp": "2026-12-19T10:00:00Z",
                "payload": { "id": "s-dup", "cwd": "D:\\repo" }
            })
            .to_string(),
            json!({
                "type": "response_item",
                "timestamp": "2026-12-19T10:01:00Z",
                "payload": {
                    "type": "message",
                    "role": "user",
                    "content": [{ "type": "input_text", "text": "外部续跑的新问题" }]
                }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";
        write_codex_sample(&codex_root, "2026/12/19/rollout-s-dup.jsonl", &dup_jsonl);

        // 2. Deleted session (tombstone) MUST NOT resurrect
        let del_scope = serde_json::to_string(&["codex", "d:/repo#s-del"]).unwrap();
        let del_owner = SessionIdentity::from_scope(&del_scope).unwrap();
        mark_source_deleted(&data, &del_owner).unwrap();
        let del_jsonl = dup_jsonl.replace("s-dup", "s-del");
        write_codex_sample(&codex_root, "2026/12/19/rollout-s-del.jsonl", &del_jsonl);

        // 3. Partial tail line (no trailing newline, broken JSON) must not crash or cache
        let partial_jsonl = format!(
            "{}{{\"type\":\"response_item\",\"truncated",
            dup_jsonl.replace("s-dup", "s-partial")
        );
        let partial_path = write_codex_sample(
            &codex_root,
            "2026/12/19/rollout-s-partial.jsonl",
            &partial_jsonl,
        );

        let roots = ExternalRoots {
            codex_sessions: Some(codex_root),
            claude_projects: None,
        };
        let req: SessionSearchRequest = serde_json::from_value(json!({
            "projects": ["d:/repo"]
        }))
        .unwrap();
        let result = search_in_dir_with_external(&data, None, &roots, &req).unwrap();
        let serialized = serde_json::to_value(&result).unwrap();
        let hits = serialized["hits"].as_array().unwrap();
        assert_eq!(hits.len(), 2, "s-dup (deduped) + s-partial; s-del filtered");

        let dup_hit = hits.iter().find(|h| h["sessionId"] == "s-dup").unwrap();
        assert_eq!(dup_hit["title"], "我的手动标题");
        assert_eq!(dup_hit["isArchived"], true);
        assert_eq!(dup_hit["totalTurns"], 1);
        // AAW 登记过的会话是在 AAW 里开的：不带外部来源名；只在外部历史里的才带。
        assert!(dup_hit.get("sourceName").is_none());
        let partial_hit = hits.iter().find(|h| h["sessionId"] == "s-partial").unwrap();
        assert!(partial_hit.get("sourceName").is_some());

        // Partial tail session was NOT cached
        let cache = ExternalSessionCache::load(&data);
        let meta = fs::symlink_metadata(&partial_path).unwrap();
        let (mtime_ms, size) = file_stamp(&meta);
        assert!(cache.get(&partial_path, mtime_ms, size).is_none());
    }

    #[test]
    fn caches_metadata_by_mtime_and_size_for_fast_warm_search() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let claude_root = tmp.path().join(".claude/projects");
        for i in 0..60 {
            let sid = format!("bulk-{i:03}");
            let content = format!(
                "{}\n{}\n",
                json!({
                    "type": "user",
                    "sessionId": sid,
                    "cwd": "D:\\dev\\bulk-repo",
                    "timestamp": format!("2026-12-19T10:{:02}:00Z", i % 60),
                    "message": { "role": "user", "content": format!("批量任务 {i}") }
                }),
                json!({
                    "type": "assistant",
                    "sessionId": sid,
                    "cwd": "D:\\dev\\bulk-repo",
                    "timestamp": format!("2026-12-19T10:{:02}:30Z", i % 60),
                    "message": { "role": "assistant", "content": [{ "type": "text", "text": "完成" }] }
                })
            );
            write_claude_sample(&claude_root, "D--dev-bulk-repo", &format!("{sid}.jsonl"), &content);
        }
        let roots = ExternalRoots {
            codex_sessions: None,
            claude_projects: Some(claude_root),
        };
        let req: SessionSearchRequest = serde_json::from_value(json!({
            "projects": ["d:/dev/bulk-repo"],
            "limit": 50
        }))
        .unwrap();

        let t0 = Instant::now();
        let cold = search_in_dir_with_external(&data, None, &roots, &req).unwrap();
        assert!(t0.elapsed() < Duration::from_millis(1500));
        assert_eq!(serde_json::to_value(&cold).unwrap()["total"], 50); // capped at MAX_COLD_PARSE_PER_SCAN
        assert_eq!(serde_json::to_value(&cold).unwrap()["isIncomplete"], true);

        // Warm scan hits disk cache and indexes remaining 10
        let t1 = Instant::now();
        let warm = search_in_dir_with_external(&data, None, &roots, &req).unwrap();
        assert!(t1.elapsed() < Duration::from_millis(500));
        assert_eq!(serde_json::to_value(&warm).unwrap()["total"], 60);
        assert_eq!(serde_json::to_value(&warm).unwrap()["isIncomplete"], false);
    }

    #[test]
    fn handles_real_world_codex_dedup_array_output_and_claude_wrappers_and_1m_window() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let codex_root = tmp.path().join(".codex/sessions");
        let claude_root = tmp.path().join(".claude/projects");

        // Codex: both event_msg(user_message) and response_item(user) + array output with exit_code 2
        let codex_jsonl = [
            json!({
                "type": "session_meta",
                "timestamp": "2026-12-19T12:00:00Z",
                "payload": { "id": "cx-real", "cwd": "D:\\work\\app" }
            })
            .to_string(),
            json!({
                "type": "event_msg",
                "timestamp": "2026-12-19T12:01:00Z",
                "payload": { "type": "user_message", "message": "修复构建脚本" }
            })
            .to_string(),
            json!({
                "type": "response_item",
                "timestamp": "2026-12-19T12:01:00Z",
                "payload": {
                    "type": "message",
                    "role": "user",
                    "content": [{ "type": "input_text", "text": "修复构建脚本" }]
                }
            })
            .to_string(),
            json!({
                "type": "response_item",
                "timestamp": "2026-12-19T12:01:30Z",
                "payload": {
                    "type": "custom_tool_call_output",
                    "output": [{ "type": "text", "text": "{\"metadata\":{\"exit_code\":2},\"output\":\"failed\"}" }]
                }
            })
            .to_string(),
            json!({
                "type": "response_item",
                "timestamp": "2026-12-19T12:02:00Z",
                "payload": {
                    "type": "message",
                    "role": "assistant",
                    "content": [{ "type": "output_text", "text": "已定位构建退出码 2。" }]
                }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";
        write_codex_sample(&codex_root, "2026/12/19/rollout-cx-real.jsonl", &codex_jsonl);

        // Claude: synthetic <command-name> wrapper + custom-title + 1M context model
        let claude_jsonl = [
            json!({
                "type": "user",
                "sessionId": "cl-real",
                "cwd": "D:\\work\\app",
                "timestamp": "2026-12-19T12:00:00Z",
                "message": { "role": "user", "content": "<command-name>/clear</command-name>" }
            })
            .to_string(),
            json!({
                "type": "custom-title",
                "sessionId": "cl-real",
                "customTitle": "自定义标题优先级测试"
            })
            .to_string(),
            json!({
                "type": "user",
                "sessionId": "cl-real",
                "cwd": "D:\\work\\app",
                "timestamp": "2026-12-19T12:01:00Z",
                "message": { "role": "user", "content": "优化缓存命中率" }
            })
            .to_string(),
            json!({
                "type": "assistant",
                "sessionId": "cl-real",
                "cwd": "D:\\work\\app",
                "timestamp": "2026-12-19T12:02:00Z",
                "message": {
                    "role": "assistant",
                    "model": "claude-opus-4-6[1m]",
                    "usage": { "input_tokens": 300000 },
                    "content": [{ "type": "text", "text": "已优化缓存。" }]
                }
            })
            .to_string(),
        ]
        .join("\n")
            + "\n";
        write_claude_sample(&claude_root, "D--work-app", "cl-real.jsonl", &claude_jsonl);

        let roots = ExternalRoots {
            codex_sessions: Some(codex_root),
            claude_projects: Some(claude_root),
        };
        let req: SessionSearchRequest = serde_json::from_value(json!({
            "projects": ["d:/work/app"]
        }))
        .unwrap();
        let res = search_in_dir_with_external(&data, None, &roots, &req).unwrap();
        let val = serde_json::to_value(&res).unwrap();
        let hits = val["hits"].as_array().unwrap();

        let cx = hits.iter().find(|h| h["sessionId"] == "cx-real").unwrap();
        assert_eq!(cx["totalTurns"], 1, "must not double-count user_message + response_item");

        let cl = hits.iter().find(|h| h["sessionId"] == "cl-real").unwrap();
        assert_eq!(cl["totalTurns"], 1, "must skip synthetic <command-name> wrapper");
        assert_eq!(cl["title"], "自定义标题优先级测试");
        assert_eq!(cl["contextPercent"], 30, "1M model 300k tokens = 30%, not 100%");

        let cx_scope = serde_json::to_string(&["codex", "d:/work/app#cx-real"]).unwrap();
        let read_req: SessionReadRequest = serde_json::from_value(json!({
            "scopes": [cx_scope]
        }))
        .unwrap();
        let readings = read_in_dir_with_external(&data, &roots, &read_req);
        assert_eq!(readings[0].turns[0].failed_tools, 1, "must detect exit_code 2 inside array output");
    }
}
