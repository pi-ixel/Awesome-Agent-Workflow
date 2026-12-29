//! 年度回顾（Wrapped）纯本地只读统计聚合与 60s 内存缓存。
//!
//! 所有统计均基于本机 `usage.sqlite`、`turn_changes` 摘要与 `session_metadata`，
//! 不发起任何网络请求。`thread_titles` 仅用于本机前端悬停提示，严禁进入分享卡片。

use base64::Engine as _;
use chrono::{DateTime, Datelike, NaiveDate, Timelike, Utc, Weekday};
use chrono_tz::Tz;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs::{self, File},
    io::BufReader,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::AppHandle;

const CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_EFFECTIVE_TURN_MS: i64 = 3 * 60 * 60 * 1000;
const USAGE_FILE: &str = "usage.sqlite";

static REPORT_CACHE: OnceLock<Mutex<BTreeMap<(PathBuf, i32), (Instant, WrappedReport)>>> =
    OnceLock::new();

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedDay {
    pub day: String,
    pub turns: u64,
    pub tokens: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedModelRank {
    pub name: String,
    pub family: String,
    pub days: u64,
    pub turns: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedModelPeriod {
    pub label: String,
    pub claude: f64,
    pub gemini: f64,
    pub codex: f64,
    pub other: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedModels {
    pub main_model: Option<WrappedModelRank>,
    pub ranking: Vec<WrappedModelRank>,
    pub monthly: Vec<WrappedModelPeriod>,
    pub family_count: usize,
    pub main_family_share: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedExtStat {
    pub ext: String,
    pub files: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedCodeChanges {
    pub files_touched: u64,
    pub lines_added: u64,
    pub lines_removed: u64,
    pub top_exts: Vec<WrappedExtStat>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedHours {
    pub counts: [u64; 24],
    pub busiest: u8,
    pub quiet_from: u8,
    pub quiet_len: u8,
}

impl Default for WrappedHours {
    fn default() -> Self {
        Self {
            counts: [0; 24],
            busiest: 0,
            quiet_from: 0,
            quiet_len: 6,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedWorkdayThread {
    pub id: String,
    pub hours: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedWorkday {
    pub day: String,
    pub agent_hours: f64,
    pub threads: Vec<WrappedWorkdayThread>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedThreadDay {
    pub day: String,
    pub prompts: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedLongestThread {
    pub id: String,
    pub prompts: u64,
    pub days: Vec<WrappedThreadDay>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedWorkflowStat {
    pub name: String,
    pub runs: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedWorkflows {
    pub total_runs: u64,
    pub completed_runs: u64,
    pub completed_steps: u64,
    pub top_workflows: Vec<WrappedWorkflowStat>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedReport {
    pub year: i32,
    pub zone: String,
    pub since: Option<String>,
    pub total_turns: u64,
    pub total_tokens: u64,
    pub settled_sessions: u64,
    pub weekend_turns: u64,
    pub daily: Vec<WrappedDay>,
    pub models: WrappedModels,
    pub code_changes: Option<WrappedCodeChanges>,
    pub hours: WrappedHours,
    pub workday: Option<WrappedWorkday>,
    pub peak_concurrent: u32,
    pub longest_thread: Option<WrappedLongestThread>,
    pub workflows: Option<WrappedWorkflows>,
    /// 本机前端悬停提示用的会话标题映射，严禁进入分享卡片。
    pub thread_titles: BTreeMap<String, String>,
}

#[derive(Clone, Debug)]
struct RawTurn {
    workspace: String,
    agent: String,
    agent_key: String,
    session: String,
    turn: String,
    started_at: Option<i64>,
    ended_at: i64,
    day: String,
    model: Option<String>,
    tokens: Option<i64>,
    cumulative_total: Option<i64>,
    is_unknown_runtime: bool,
    row_order: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TurnSummaryEnvelope {
    record: TurnRecordLite,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TurnRecordLite {
    #[serde(default)]
    id: String,
    started_at: i64,
    #[serde(default)]
    ended_at: Option<i64>,
    #[serde(default)]
    files: Vec<TurnFileLite>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TurnFileLite {
    path: String,
    #[serde(default)]
    added: Option<usize>,
    #[serde(default)]
    removed: Option<usize>,
}

fn open_readonly(path: &Path) -> Result<Option<Connection>, String> {
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let db = Connection::open_with_flags(path, flags).map_err(|e| e.to_string())?;
    let _ = db.busy_timeout(Duration::from_secs(2));
    Ok(Some(db))
}

fn table_columns(db: &Connection, table: &str) -> BTreeSet<String> {
    let mut cols = BTreeSet::new();
    let Ok(mut stmt) = db.prepare(&format!("PRAGMA table_info({table})")) else {
        return cols;
    };
    if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1)) {
        for name in rows.flatten() {
            cols.insert(name);
        }
    }
    cols
}

fn read_zone_from_db(db: &Connection) -> Option<Tz> {
    let zone_str: String = db
        .query_row("SELECT zone FROM usage_config WHERE id = 1", [], |row| {
            row.get(0)
        })
        .ok()?;
    zone_str.parse::<Tz>().ok()
}

fn read_model_names(db: &Connection, out: &mut HashMap<(String, String, String), String>) {
    let Ok(mut stmt) = db.prepare("SELECT agent, agent_key, model, name FROM usage_model_name")
    else {
        return;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    }) else {
        return;
    };
    for row in rows.flatten() {
        out.insert((row.0, row.1, row.2), row.3);
    }
}

fn read_turns_from_db(
    db: &Connection,
    year_start: &str,
    year_end: &str,
    is_unknown_runtime: bool,
    out: &mut HashMap<(String, String, String, String, String), RawTurn>,
) -> Result<(), String> {
    let cols = table_columns(db, "usage_turn");
    if cols.is_empty() {
        return Ok(());
    }
    let has_total = cols.contains("total");
    let has_cumulative = cols.contains("cumulative_total");
    let has_accounting = cols.contains("accounting");
    let has_started_at = cols.contains("started_at");
    let tokens_expr = match (has_total, has_accounting) {
        (true, true) => {
            "CASE WHEN agent = 'codeagent' OR accounting = 'session-total' THEN total ELSE coalesce(total, input + output) END"
        }
        (true, false) => "coalesce(total, input + output)",
        (false, _) => "input + output",
    };
    let cumulative_expr = if has_cumulative {
        "cumulative_total"
    } else {
        "NULL"
    };
    let started_expr = if has_started_at {
        "started_at"
    } else {
        "NULL"
    };
    let sql = format!(
        "SELECT rowid, workspace, agent, agent_key, session, turn, ended_at, day, model, \
         {tokens_expr} AS tokens, {cumulative_expr} AS cumulative_total, {started_expr} AS started_at \
         FROM usage_turn WHERE day >= ?1 AND day <= ?2"
    );
    let mut stmt = db.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([year_start, year_end], |row| {
            Ok(RawTurn {
                row_order: row.get(0)?,
                workspace: row.get(1)?,
                agent: row.get(2)?,
                agent_key: row.get(3)?,
                session: row.get(4)?,
                turn: row.get(5)?,
                ended_at: row.get(6)?,
                day: row.get(7)?,
                model: row.get(8)?,
                tokens: row.get(9)?,
                cumulative_total: row.get(10)?,
                started_at: row.get(11)?,
                is_unknown_runtime,
            })
        })
        .map_err(|e| e.to_string())?;

    for row in rows {
        let turn = row.map_err(|e| e.to_string())?;
        let key = (
            turn.workspace.clone(),
            turn.agent.clone(),
            turn.agent_key.clone(),
            turn.session.clone(),
            turn.turn.clone(),
        );
        let replace = match out.get(&key) {
            None => true,
            Some(existing) => {
                (existing.is_unknown_runtime && !turn.is_unknown_runtime)
                    || (existing.tokens.is_none() && turn.tokens.is_some())
                    || (existing.is_unknown_runtime == turn.is_unknown_runtime
                        && existing.tokens.is_some() == turn.tokens.is_some()
                        && turn.ended_at > existing.ended_at)
            }
        };
        if replace {
            out.insert(key, turn);
        }
    }
    Ok(())
}

fn classify_family(model: Option<&str>, display_name: Option<&str>, agent: &str) -> &'static str {
    let combined = format!(
        "{} {} {}",
        model.unwrap_or_default(),
        display_name.unwrap_or_default(),
        agent
    )
    .to_ascii_lowercase();
    if combined.contains("claude")
        || combined.contains("sonnet")
        || combined.contains("opus")
        || combined.contains("haiku")
    {
        "claude"
    } else if combined.contains("gemini")
        || combined.contains("neon")
        || combined.contains("helium")
        || combined.contains("carbon")
        || combined.contains("hydrogen")
    {
        "gemini"
    } else if combined.contains("codex")
        || combined.contains("gpt")
        || combined.contains("openai")
        || combined.contains("o1-")
        || combined.contains("o3-")
        || combined.contains("o4-")
    {
        "codex"
    } else {
        "other"
    }
}

fn clean_model_display(model: Option<&str>, display_name: Option<&str>, agent: &str) -> String {
    if let Some(name) = display_name {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    if let Some(raw) = model {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let tail = trimmed.rsplit('/').next().unwrap_or(trimmed);
            if !tail.is_empty() {
                return tail.to_owned();
            }
        }
    }
    if !agent.trim().is_empty() {
        agent.trim().to_owned()
    } else {
        "Unknown Model".to_owned()
    }
}

fn compute_quiet_window(counts: &[u64; 24]) -> (u8, u8) {
    let total: u64 = counts.iter().sum();
    if total == 0 {
        return (0, 6);
    }
    let peak = *counts.iter().max().unwrap_or(&1);
    let threshold = ((peak as f64) * 0.08).floor() as u64;

    // 优先找最长的连续低活跃窗口（环形 24 小时）。
    let mut best_start = 0usize;
    let mut best_len = 0usize;
    let mut cur_start = 0usize;
    let mut cur_len = 0usize;
    for step in 0..48 {
        let h = step % 24;
        if counts[h] <= threshold {
            if cur_len == 0 {
                cur_start = h;
            }
            cur_len += 1;
            if cur_len <= 24 && cur_len > best_len {
                best_len = cur_len;
                best_start = cur_start;
            }
        } else {
            cur_len = 0;
        }
    }
    if best_len >= 2 && best_len < 24 {
        return (best_start as u8, best_len as u8);
    }

    // 兜底：找总轮次最少的连续 4 小时窗口。
    let mut min_sum = u64::MAX;
    let mut min_start = 0u8;
    for start in 0..24 {
        let sum: u64 = (0..4).map(|offset| counts[(start + offset) % 24]).sum();
        if sum < min_sum {
            min_sum = sum;
            min_start = start as u8;
        }
    }
    (min_start, 4)
}

fn compute_session_tokens(turns: &mut [RawTurn]) -> u64 {
    turns.sort_by_key(|t| (t.ended_at, t.row_order));
    let mut delta_only: i64 = 0;
    for t in turns.iter() {
        if t.cumulative_total.is_none() {
            delta_only = delta_only.saturating_add(t.tokens.unwrap_or(0).max(0));
        }
    }
    let mut snapshot_growth: i64 = 0;
    let mut prev_cum: Option<i64> = None;
    for t in turns.iter() {
        if let Some(cum) = t.cumulative_total {
            let cum = cum.max(0);
            let baseline = prev_cum.unwrap_or(delta_only);
            let growth = if baseline <= cum { cum - baseline } else { cum };
            snapshot_growth = snapshot_growth.saturating_add(growth.max(0));
            prev_cum = Some(cum);
        }
    }
    delta_only.saturating_add(snapshot_growth).max(0) as u64
}

fn extract_ext(path: &str) -> Option<String> {
    let name = path.rsplit(['/', '\\']).next()?;
    let dot = name.rfind('.')?;
    if dot == 0 || dot + 1 >= name.len() {
        return None;
    }
    let ext = &name[dot..];
    if ext.len() > 12 || !ext[1..].chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

fn collect_turn_dirs(root: &Path, depth: usize, out: &mut Vec<(Option<String>, PathBuf)>) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name();
        if name == "turns" {
            // 新布局：.../sessions/<session_id>/turns/<cwd_key>/
            let session_id = root
                .file_name()
                .and_then(|s| s.to_str())
                .map(ToOwned::to_owned);
            if let Ok(sub_entries) = fs::read_dir(&path) {
                for sub in sub_entries.flatten() {
                    if sub.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        out.push((session_id.clone(), sub.path()));
                    }
                }
            }
            continue;
        }
        collect_turn_dirs(&path, depth + 1, out);
    }
}

fn compute_peak_concurrent(intervals: &[(i64, i64)]) -> u32 {
    if intervals.is_empty() {
        return 0;
    }
    let mut events: Vec<(i64, i32)> = Vec::with_capacity(intervals.len() * 2);
    for &(start, end) in intervals {
        if end > start {
            events.push((start, 1));
            events.push((end, -1));
        }
    }
    // 同一时刻先结束再开始，避免相邻轮次误判为并发。
    events.sort_by_key(|&(ts, delta)| (ts, delta));
    let mut current = 0i32;
    let mut peak = 0i32;
    for (_, delta) in events {
        current += delta;
        if current > peak {
            peak = current;
        }
    }
    peak.max(0) as u32
}

struct TurnChangesAggregate {
    code_changes: Option<WrappedCodeChanges>,
    workday: Option<WrappedWorkday>,
    peak_concurrent: u32,
}

fn scan_turn_changes(
    data_dir: &Path,
    year: i32,
    zone: Tz,
    usage_turns: &[RawTurn],
) -> TurnChangesAggregate {
    let mut turn_dirs: Vec<(Option<String>, PathBuf)> = Vec::new();
    for base in [
        data_dir.join("projects"),
        data_dir.join("agents"),
    ] {
        if base.exists() {
            collect_turn_dirs(&base, 0, &mut turn_dirs);
        }
    }
    // 兼容旧布局：data_dir/turn-changes/<workspace>/<session>/
    let legacy_dir = data_dir.join("turn-changes");
    if let Ok(ws_entries) = fs::read_dir(&legacy_dir) {
        for ws in ws_entries.flatten() {
            if !ws.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            if let Ok(sess_entries) = fs::read_dir(ws.path()) {
                for sess in sess_entries.flatten() {
                    if sess.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        let sid = sess.file_name().to_str().map(ToOwned::to_owned);
                        turn_dirs.push((sid, sess.path()));
                    }
                }
            }
        }
    }

    let mut touched_files: BTreeSet<String> = BTreeSet::new();
    let mut ext_files: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut lines_added: u64 = 0;
    let mut lines_removed: u64 = 0;

    // day -> (total_ms, session_id -> ms)
    let mut day_work: BTreeMap<String, (i64, BTreeMap<String, i64>)> = BTreeMap::new();
    let mut day_intervals: BTreeMap<String, Vec<(i64, i64)>> = BTreeMap::new();
    let mut seen_session_intervals: HashMap<String, Vec<(i64, i64)>> = HashMap::new();
    let mut seen_record_ids: BTreeSet<(String, String)> = BTreeSet::new();

    for (session_hint, dir) in turn_dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut by_stem: BTreeMap<String, (Option<PathBuf>, Option<PathBuf>)> = BTreeMap::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()).map(ToOwned::to_owned) else {
                continue;
            };
            let is_summary = path.extension().and_then(|e| e.to_str()) == Some("summary");
            let is_json = path.extension().and_then(|e| e.to_str()) == Some("json");
            if is_summary {
                by_stem.entry(stem).or_default().0 = Some(path);
            } else if is_json {
                by_stem.entry(stem).or_default().1 = Some(path);
            }
        }

        let session_key = session_hint.unwrap_or_else(|| {
            dir.file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("unknown")
                .to_owned()
        });

        for (stem, (summary_path, json_path)) in by_stem {
            let target = summary_path.or(json_path);
            let Some(file_path) = target else {
                continue;
            };
            let Ok(file) = File::open(&file_path) else {
                continue;
            };
            let Ok(env) =
                serde_json::from_reader::<_, TurnSummaryEnvelope>(BufReader::new(file))
            else {
                continue;
            };
            let rec = env.record;
            let rec_id = if rec.id.is_empty() { stem } else { rec.id };
            if !seen_record_ids.insert((session_key.clone(), rec_id)) {
                continue;
            }
            let Some(started_dt) = DateTime::from_timestamp_millis(rec.started_at) else {
                continue;
            };
            let local_start = started_dt.with_timezone(&zone);
            if local_start.year() != year {
                continue;
            }
            let day = local_start.date_naive().to_string();

            for file_change in &rec.files {
                let norm_path = file_change.path.replace('\\', "/");
                let file_key = format!("{session_key}\0{norm_path}");
                touched_files.insert(file_key.clone());
                if let Some(ext) = extract_ext(&norm_path) {
                    ext_files.entry(ext).or_default().insert(file_key);
                }
                lines_added = lines_added.saturating_add(file_change.added.unwrap_or(0) as u64);
                lines_removed =
                    lines_removed.saturating_add(file_change.removed.unwrap_or(0) as u64);
            }

            if let Some(ended_at) = rec.ended_at {
                let duration_ms = ended_at - rec.started_at;
                // 单轮 > 3h 视为等待人工确认，不计入有效工时。
                if duration_ms > 0 && duration_ms <= MAX_EFFECTIVE_TURN_MS {
                    let entry = day_work.entry(day.clone()).or_default();
                    entry.0 = entry.0.saturating_add(duration_ms);
                    *entry.1.entry(session_key.clone()).or_insert(0) += duration_ms;
                    day_intervals
                        .entry(day)
                        .or_default()
                        .push((rec.started_at, ended_at));
                    seen_session_intervals
                        .entry(session_key.clone())
                        .or_default()
                        .push((rec.started_at, ended_at));
                }
            }
        }
    }

    // 合并 usage_turn.started_at ~ ended_at（覆盖无代码改动的纯问答/研究轮次），按同会话区间去重避免重复计入。
    for turn in usage_turns {
        let Some(started_at) = turn.started_at else {
            continue;
        };
        let duration_ms = turn.ended_at - started_at;
        if duration_ms <= 0 || duration_ms > MAX_EFFECTIVE_TURN_MS {
            continue;
        }
        let overlaps = seen_session_intervals
            .get(&turn.session)
            .map(|list| {
                list.iter()
                    .any(|&(s, e)| started_at < e && turn.ended_at > s)
            })
            .unwrap_or(false);
        if overlaps {
            continue;
        }
        let entry = day_work.entry(turn.day.clone()).or_default();
        entry.0 = entry.0.saturating_add(duration_ms);
        *entry.1.entry(turn.session.clone()).or_insert(0) += duration_ms;
        day_intervals
            .entry(turn.day.clone())
            .or_default()
            .push((started_at, turn.ended_at));
        seen_session_intervals
            .entry(turn.session.clone())
            .or_default()
            .push((started_at, turn.ended_at));
    }

    let code_changes = if !touched_files.is_empty() || lines_added > 0 || lines_removed > 0 {
        let mut ext_counts: Vec<WrappedExtStat> = ext_files
            .into_iter()
            .map(|(ext, set)| WrappedExtStat {
                ext,
                files: set.len() as u64,
            })
            .collect();
        ext_counts.sort_by(|a, b| b.files.cmp(&a.files).then_with(|| a.ext.cmp(&b.ext)));
        ext_counts.truncate(4);
        Some(WrappedCodeChanges {
            files_touched: touched_files.len() as u64,
            lines_added,
            lines_removed,
            top_exts: ext_counts,
        })
    } else {
        None
    };

    let peak_concurrent = day_intervals
        .values()
        .map(|iv| compute_peak_concurrent(iv))
        .max()
        .unwrap_or(0);

    let workday = day_work
        .into_iter()
        .max_by_key(|(_, (total_ms, _))| *total_ms)
        .and_then(|(day, (total_ms, per_session))| {
            let hours = (total_ms as f64) / 3_600_000.0;
            if hours <= 24.0 {
                return None;
            }
            let mut threads: Vec<WrappedWorkdayThread> = per_session
                .into_iter()
                .filter(|(_, ms)| *ms > 0)
                .map(|(id, ms)| WrappedWorkdayThread {
                    id,
                    hours: ((ms as f64) / 3_600_000.0 * 10.0).round() / 10.0,
                })
                .collect();
            threads.sort_by(|a, b| {
                b.hours
                    .total_cmp(&a.hours)
                    .then_with(|| a.id.cmp(&b.id))
            });
            threads.truncate(8);
            Some(WrappedWorkday {
                day,
                agent_hours: (hours * 10.0).round() / 10.0,
                threads,
            })
        });

    TurnChangesAggregate {
        code_changes,
        workday,
        peak_concurrent,
    }
}

fn collect_thread_titles(data_dir: &Path, needed_ids: &BTreeSet<String>) -> BTreeMap<String, String> {
    let mut titles = BTreeMap::new();
    if needed_ids.is_empty() {
        return titles;
    }
    let Ok(records) = crate::session_metadata::read_session_records(data_dir, None) else {
        return titles;
    };
    for rec in records.into_records() {
        let Some(sid) = rec.owner.session_id.as_deref() else {
            continue;
        };
        if !needed_ids.contains(sid) {
            continue;
        }
        if let Some(title) = rec.display_title() {
            let trimmed = title.trim();
            if !trimmed.is_empty() {
                titles.insert(sid.to_owned(), trimmed.to_owned());
            }
        }
    }
    titles
}

pub fn build_report(data_dir: &Path, year: i32) -> Result<WrappedReport, String> {
    build_report_with_workflows(data_dir, None, year)
}

pub fn build_report_with_workflows(
    data_dir: &Path,
    workflow_db_path: Option<&Path>,
    year: i32,
) -> Result<WrappedReport, String> {
    let year_start = format!("{year:04}-01-01");
    let year_end = format!("{year:04}-12-31");

    let stats_dir = data_dir.join("statistics");
    let db_sources = [
        (stats_dir.join(USAGE_FILE), true),
        (
            data_dir.join("agents/codeagent/runtimes/acp/statistics").join(USAGE_FILE),
            false,
        ),
        (
            data_dir.join("agents/codeagent/runtimes/sdk/statistics").join(USAGE_FILE),
            false,
        ),
        (
            data_dir
                .join("agents/codeagent/runtimes/unknown/statistics")
                .join(USAGE_FILE),
            true,
        ),
    ];

    let mut zone = Tz::UTC;
    let mut zone_found = false;
    let mut model_names: HashMap<(String, String, String), String> = HashMap::new();
    let mut dedup_turns: HashMap<(String, String, String, String, String), RawTurn> =
        HashMap::new();

    for (db_path, is_unknown_runtime) in &db_sources {
        let Some(db) = open_readonly(db_path)? else {
            continue;
        };
        if !zone_found {
            if let Some(z) = read_zone_from_db(&db) {
                zone = z;
                zone_found = true;
            }
        }
        read_model_names(&db, &mut model_names);
        read_turns_from_db(&db, &year_start, &year_end, *is_unknown_runtime, &mut dedup_turns)?;
    }

    let mut turns: Vec<RawTurn> = dedup_turns.into_values().collect();
    turns.sort_by_key(|t| (t.ended_at, t.row_order));

    let total_turns = turns.len() as u64;
    let mut daily_map: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    let mut session_turns: HashMap<(String, String, String, String), Vec<RawTurn>> = HashMap::new();
    let mut hour_counts = [0u64; 24];
    let mut weekend_turns = 0u64;

    // 模型统计：按天找出主力模型 + 按月/周统计家族占比
    // day -> model_display -> (family, turns)
    let mut day_models: BTreeMap<String, HashMap<String, (&'static str, u64)>> = BTreeMap::new();
    // model_display -> (family, total_turns)
    let mut model_totals: HashMap<String, (&'static str, u64)> = HashMap::new();
    // (month_or_week_key, label) -> [claude, gemini, codex, other]
    let mut month_families: BTreeMap<u32, [u64; 4]> = BTreeMap::new();
    let mut week_families: BTreeMap<NaiveDate, [u64; 4]> = BTreeMap::new();
    let mut family_totals = [0u64; 4];

    for t in &turns {
        let entry = daily_map.entry(t.day.clone()).or_insert((0, 0));
        entry.0 += 1;
        entry.1 = entry.1.saturating_add(t.tokens.unwrap_or(0).max(0) as u64);

        if let Ok(date) = NaiveDate::parse_from_str(&t.day, "%Y-%m-%d") {
            if matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
                weekend_turns += 1;
            }
            let display_opt = t
                .model
                .as_ref()
                .and_then(|m| model_names.get(&(t.agent.clone(), t.agent_key.clone(), m.clone())))
                .map(String::as_str);
            let family = classify_family(t.model.as_deref(), display_opt, &t.agent);
            let display = clean_model_display(t.model.as_deref(), display_opt, &t.agent);

            let dm = day_models
                .entry(t.day.clone())
                .or_default()
                .entry(display.clone())
                .or_insert((family, 0));
            dm.1 += 1;

            let mt = model_totals.entry(display).or_insert((family, 0));
            mt.1 += 1;

            let f_idx = match family {
                "claude" => 0,
                "gemini" => 1,
                "codex" => 2,
                _ => 3,
            };
            family_totals[f_idx] += 1;
            month_families.entry(date.month()).or_insert([0; 4])[f_idx] += 1;
            let days_from_mon = date.weekday().num_days_from_monday() as i64;
            let monday = date - chrono::Duration::days(days_from_mon);
            week_families.entry(monday).or_insert([0; 4])[f_idx] += 1;
        }

        if let Some(dt) = DateTime::from_timestamp_millis(t.ended_at) {
            let local_hour = dt.with_timezone(&zone).hour() as usize;
            if local_hour < 24 {
                hour_counts[local_hour] += 1;
            }
        }

        session_turns
            .entry((
                t.workspace.clone(),
                t.agent.clone(),
                t.agent_key.clone(),
                t.session.clone(),
            ))
            .or_default()
            .push(t.clone());
    }

    let settled_sessions = session_turns.len() as u64;
    let mut total_tokens: u64 = 0;
    let mut longest_thread: Option<WrappedLongestThread> = None;

    for ((_ws, _ag, _ak, session_id), mut s_turns) in session_turns {
        total_tokens = total_tokens.saturating_add(compute_session_tokens(&mut s_turns));
        let prompt_count = s_turns.len() as u64;
        if prompt_count >= 30 {
            let better = match &longest_thread {
                None => true,
                Some(cur) => prompt_count > cur.prompts,
            };
            if better {
                let mut by_day: BTreeMap<String, u64> = BTreeMap::new();
                for st in &s_turns {
                    *by_day.entry(st.day.clone()).or_insert(0) += 1;
                }
                let days = by_day
                    .into_iter()
                    .map(|(day, prompts)| WrappedThreadDay { day, prompts })
                    .collect();
                longest_thread = Some(WrappedLongestThread {
                    id: session_id,
                    prompts: prompt_count,
                    days,
                });
            }
        }
    }

    let daily: Vec<WrappedDay> = daily_map
        .into_iter()
        .map(|(day, (turns, tokens))| WrappedDay { day, turns, tokens })
        .collect();
    let since = daily.first().map(|d| d.day.clone());

    // 计算每个模型作为“当日主力”的天数
    let mut model_main_days: HashMap<String, u64> = HashMap::new();
    for per_day in day_models.values() {
        if let Some((top_name, _)) = per_day
            .iter()
            .max_by(|(na, (_, ca)), (nb, (_, cb))| ca.cmp(cb).then_with(|| nb.cmp(na)))
        {
            *model_main_days.entry(top_name.clone()).or_insert(0) += 1;
        }
    }

    let mut ranking: Vec<WrappedModelRank> = model_totals
        .into_iter()
        .map(|(name, (family, turns))| WrappedModelRank {
            days: *model_main_days.get(&name).unwrap_or(&0),
            name,
            family: family.to_owned(),
            turns,
        })
        .collect();
    ranking.sort_by(|a, b| {
        b.days
            .cmp(&a.days)
            .then_with(|| b.turns.cmp(&a.turns))
            .then_with(|| a.name.cmp(&b.name))
    });
    ranking.truncate(5);
    let main_model = ranking.first().cloned();

    // 跨月 <= 2 且跨周 >= 2 时按周展示，否则按月展示。
    let monthly: Vec<WrappedModelPeriod> = if month_families.len() <= 2 && week_families.len() >= 2
    {
        week_families
            .into_iter()
            .map(|(monday, counts)| {
                let sum = (counts.iter().sum::<u64>()).max(1) as f64;
                WrappedModelPeriod {
                    label: format!("{}/{}", monday.month(), monday.day()),
                    claude: (counts[0] as f64) / sum,
                    gemini: (counts[1] as f64) / sum,
                    codex: (counts[2] as f64) / sum,
                    other: (counts[3] as f64) / sum,
                }
            })
            .collect()
    } else {
        month_families
            .into_iter()
            .map(|(month, counts)| {
                let sum = (counts.iter().sum::<u64>()).max(1) as f64;
                WrappedModelPeriod {
                    label: format!("{month}月"),
                    claude: (counts[0] as f64) / sum,
                    gemini: (counts[1] as f64) / sum,
                    codex: (counts[2] as f64) / sum,
                    other: (counts[3] as f64) / sum,
                }
            })
            .collect()
    };

    let family_count = family_totals.iter().filter(|&&c| c > 0).count();
    let family_sum = family_totals.iter().sum::<u64>();
    let main_family_share = if family_sum > 0 {
        (*family_totals.iter().max().unwrap_or(&0) as f64) / (family_sum as f64)
    } else {
        0.0
    };

    let busiest = hour_counts
        .iter()
        .enumerate()
        .max_by(|(ha, ca), (hb, cb)| ca.cmp(cb).then_with(|| hb.cmp(ha)))
        .map(|(h, _)| h as u8)
        .unwrap_or(0);
    let (quiet_from, quiet_len) = compute_quiet_window(&hour_counts);

    let tc = scan_turn_changes(data_dir, year, zone, &turns);
    let workflows = scan_workflow_runs(workflow_db_path, data_dir, year, zone);

    let mut needed_titles = BTreeSet::new();
    if let Some(lt) = &longest_thread {
        needed_titles.insert(lt.id.clone());
    }
    if let Some(wd) = &tc.workday {
        for t in &wd.threads {
            needed_titles.insert(t.id.clone());
        }
    }
    let thread_titles = collect_thread_titles(data_dir, &needed_titles);

    Ok(WrappedReport {
        year,
        zone: zone.name().to_owned(),
        since,
        total_turns,
        total_tokens,
        settled_sessions,
        weekend_turns,
        daily,
        models: WrappedModels {
            main_model,
            ranking,
            monthly,
            family_count,
            main_family_share,
        },
        code_changes: tc.code_changes,
        hours: WrappedHours {
            counts: hour_counts,
            busiest,
            quiet_from,
            quiet_len,
        },
        workday: tc.workday,
        peak_concurrent: tc.peak_concurrent,
        longest_thread,
        workflows,
        thread_titles,
    })
}

fn scan_workflow_runs(
    explicit_db_path: Option<&Path>,
    data_dir: &Path,
    year: i32,
    zone: Tz,
) -> Option<WrappedWorkflows> {
    let fallback = data_dir.join("workflow-engine").join("workflow-runs.sqlite");
    let db_path = explicit_db_path
        .filter(|p| p.exists())
        .or_else(|| fallback.exists().then_some(fallback.as_path()))?;
    let db = open_readonly(db_path).ok().flatten()?;
    if table_columns(&db, "runs").is_empty() {
        return None;
    }

    let has_run_info = !table_columns(&db, "run_info").is_empty();
    let sql = if has_run_info {
        "SELECT r.id, COALESCE(i.created_at, r.updated_at), \
                json_extract(r.checkpoint, '$.outcome.status'), \
                json_extract(r.checkpoint, '$.graph.definition.name') \
         FROM runs r LEFT JOIN run_info i ON i.run_id = r.id"
    } else {
        "SELECT r.id, r.updated_at, \
                json_extract(r.checkpoint, '$.outcome.status'), \
                json_extract(r.checkpoint, '$.graph.definition.name') \
         FROM runs r"
    };
    let mut stmt = db.prepare(sql).ok()?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .ok()?;

    let mut run_ids = BTreeSet::new();
    let mut completed_runs: u64 = 0;
    let mut by_name: HashMap<String, u64> = HashMap::new();
    for row in rows.flatten() {
        let (id, ts_ms, outcome_status, wf_name) = row;
        let Some(dt) = DateTime::from_timestamp_millis(ts_ms) else {
            continue;
        };
        if dt.with_timezone(&zone).year() != year {
            continue;
        }
        run_ids.insert(id);
        if outcome_status.as_deref() == Some("completed") {
            completed_runs += 1;
        }
        let name = wf_name
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "AAW 工作流".to_owned());
        *by_name.entry(name).or_insert(0) += 1;
    }

    if run_ids.is_empty() {
        return None;
    }

    let mut completed_steps: u64 = 0;
    if !table_columns(&db, "action_records").is_empty() {
        if let Ok(mut step_stmt) =
            db.prepare("SELECT run_id FROM action_records WHERE status = 'completed'")
        {
            if let Ok(step_rows) = step_stmt.query_map([], |row| row.get::<_, String>(0)) {
                for rid in step_rows.flatten() {
                    if run_ids.contains(&rid) {
                        completed_steps += 1;
                    }
                }
            }
        }
    }

    let mut top_workflows: Vec<WrappedWorkflowStat> = by_name
        .into_iter()
        .map(|(name, runs)| WrappedWorkflowStat { name, runs })
        .collect();
    top_workflows.sort_by(|a, b| b.runs.cmp(&a.runs).then_with(|| a.name.cmp(&b.name)));
    top_workflows.truncate(3);

    Some(WrappedWorkflows {
        total_runs: run_ids.len() as u64,
        completed_runs,
        completed_steps,
        top_workflows,
    })
}

fn read_cached_report(
    data_dir: &Path,
    workflow_db_path: Option<&Path>,
    year: i32,
) -> Result<WrappedReport, String> {
    let key = (data_dir.to_path_buf(), year);
    let cache = REPORT_CACHE.get_or_init(|| Mutex::new(BTreeMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, report)) = guard.get(&key) {
            if ts.elapsed() < CACHE_TTL {
                return Ok(report.clone());
            }
        }
    }
    let report = build_report_with_workflows(data_dir, workflow_db_path, year)?;
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, (Instant::now(), report.clone()));
    }
    Ok(report)
}

#[tauri::command]
pub async fn wrapped_read_report(
    app: AppHandle,
    year: Option<i32>,
) -> Result<WrappedReport, String> {
    use tauri::Manager;
    let data_dir = crate::storage_location::data_dir(&app)?;
    let workflow_db = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("workflow-engine").join("workflow-runs.sqlite"));
    let target_year = year.unwrap_or_else(|| Utc::now().year());
    tauri::async_runtime::spawn_blocking(move || {
        read_cached_report(&data_dir, workflow_db.as_deref(), target_year)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn wrapped_save_png(path: String, data_base64: String) -> Result<(), String> {
    let raw = data_base64
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(&data_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| format!("无法解码 PNG 数据：{e}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        fs::write(&path, bytes).map_err(|e| format!("保存图片失败：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    fn create_usage_db(dir: &Path, zone: &str) -> Connection {
        let stats = dir.join("statistics");
        fs::create_dir_all(&stats).unwrap();
        let db = Connection::open(stats.join(USAGE_FILE)).unwrap();
        db.execute_batch(
            "CREATE TABLE usage_config (
               id INTEGER PRIMARY KEY CHECK(id = 1), zone TEXT NOT NULL, enabled_at INTEGER NOT NULL
             );
             CREATE TABLE usage_turn (
               workspace TEXT NOT NULL, agent TEXT NOT NULL, agent_key TEXT NOT NULL,
               session TEXT NOT NULL, turn TEXT NOT NULL, ended_at INTEGER NOT NULL,
               day TEXT NOT NULL, model TEXT, model_source TEXT NOT NULL, status TEXT NOT NULL,
               input INTEGER, output INTEGER, accounting TEXT NOT NULL DEFAULT 'turn',
               total INTEGER, cumulative_total INTEGER,
               PRIMARY KEY(workspace, agent, agent_key, session, turn)
             );
             CREATE TABLE usage_model_name (
               agent TEXT NOT NULL, agent_key TEXT NOT NULL, model TEXT NOT NULL,
               name TEXT NOT NULL, PRIMARY KEY(agent, agent_key, model)
             );",
        )
        .unwrap();
        db.execute(
            "INSERT INTO usage_config VALUES (1, ?1, 0)",
            params![zone],
        )
        .unwrap();
        db
    }

    #[test]
    fn empty_data_dir_returns_zero_report() {
        let dir = tempfile::tempdir().unwrap();
        let report = build_report(dir.path(), 2026).unwrap();
        assert_eq!(report.year, 2026);
        assert_eq!(report.total_turns, 0);
        assert_eq!(report.total_tokens, 0);
        assert!(report.daily.is_empty());
        assert!(report.models.ranking.is_empty());
        assert!(report.code_changes.is_none());
        assert!(report.workday.is_none());
        assert!(report.longest_thread.is_none());
        assert!(report.thread_titles.is_empty());
    }

    #[test]
    fn aggregates_usage_models_hours_and_longest_thread() {
        let dir = tempfile::tempdir().unwrap();
        let db = create_usage_db(dir.path(), "Asia/Shanghai");
        db.execute(
            "INSERT INTO usage_model_name VALUES ('chrys', 'k1', 'claude-sonnet-4-6', 'Claude Sonnet 4.6')",
            [],
        )
        .unwrap();

        // 2026-06-10 21:15 Asia/Shanghai = 2026-06-10T13:15:00Z
        let base_ts = "2026-06-10T13:15:00Z"
            .parse::<DateTime<Utc>>()
            .unwrap()
            .timestamp_millis();

        // 插入 35 轮到同一个长会话（触发 >= 30 阈值）
        for i in 0..35 {
            let day = if i < 20 { "2026-06-10" } else { "2026-06-11" };
            let ts = base_ts + (i as i64) * 60_000;
            db.execute(
                "INSERT INTO usage_turn VALUES ('w1', 'chrys', 'k1', 'sess-long', ?1, ?2, ?3, \
                 'claude-sonnet-4-6', 'actual', 'completed', 600, 400, 'turn', 1000, NULL)",
                params![format!("t{i}"), ts, day],
            )
            .unwrap();
        }
        // 插入另一条 2025 年数据，应被 2026 年聚合排除
        let old_ts = "2025-12-31T10:00:00Z"
            .parse::<DateTime<Utc>>()
            .unwrap()
            .timestamp_millis();
        db.execute(
            "INSERT INTO usage_turn VALUES ('w1', 'chrys', 'k1', 'sess-old', 't0', ?1, '2025-12-31', \
             'gpt-5-codex', 'actual', 'completed', 500, 500, 'turn', 1000, NULL)",
            params![old_ts],
        )
        .unwrap();

        // 插入另一天使用 Gemini 模型
        let gem_ts = "2026-07-04T02:00:00Z" // Asia/Shanghai 10:00, Saturday
            .parse::<DateTime<Utc>>()
            .unwrap()
            .timestamp_millis();
        db.execute(
            "INSERT INTO usage_turn VALUES ('w1', 'agy', 'k2', 'sess-gem', 't0', ?1, '2026-07-04', \
             'gemini-4-neon', 'actual', 'completed', 1000, 2000, 'turn', 3000, NULL)",
            params![gem_ts],
        )
        .unwrap();

        let report = build_report(dir.path(), 2026).unwrap();
        assert_eq!(report.total_turns, 36);
        assert_eq!(report.total_tokens, 38_000);
        assert_eq!(report.settled_sessions, 2);
        assert_eq!(report.weekend_turns, 1);
        assert_eq!(report.daily.len(), 3);
        assert_eq!(report.since.as_deref(), Some("2026-06-10"));
        assert_eq!(report.hours.busiest, 21);
        assert_eq!(report.hours.counts[21], 35);
        assert_eq!(report.hours.counts[10], 1);

        let main = report.models.main_model.as_ref().unwrap();
        assert_eq!(main.name, "Claude Sonnet 4.6");
        assert_eq!(main.family, "claude");
        assert_eq!(main.days, 2);
        assert_eq!(report.models.family_count, 2);
        assert_eq!(report.models.monthly.len(), 2);

        let lt = report.longest_thread.as_ref().unwrap();
        assert_eq!(lt.id, "sess-long");
        assert_eq!(lt.prompts, 35);
        assert_eq!(lt.days.len(), 2);
    }

    #[test]
    fn scans_turn_changes_filters_over_3h_and_detects_overclock_day() {
        let dir = tempfile::tempdir().unwrap();
        let _db = create_usage_db(dir.path(), "UTC");

        // 在同一天创建 10 个并发会话，每个会话有 1 个 2.8h 的轮次 -> 累计 28h > 24h
        // 额外加一个 5h 的轮次（> 3h 等待人工），不应计入工时。
        let day_base = "2026-08-19T08:00:00Z"
            .parse::<DateTime<Utc>>()
            .unwrap()
            .timestamp_millis();
        for idx in 0..10 {
            let turn_dir = dir
                .path()
                .join(format!("projects/p1/sessions/sess-{idx}/turns/cwd1"));
            fs::create_dir_all(&turn_dir).unwrap();
            let started = day_base + (idx as i64) * 60_000;
            let ended = started + 2 * 3_600_000 + 48 * 60_000; // 2.8h
            let summary = serde_json::json!({
                "record": {
                    "id": format!("r-{idx}"),
                    "startedAt": started,
                    "endedAt": ended,
                    "files": [
                        { "path": format!("src/mod_{idx}.ts"), "added": 120, "removed": 30 },
                        { "path": "src/lib.rs", "added": 20, "removed": 5 }
                    ]
                }
            });
            fs::write(
                turn_dir.join(format!("r-{idx}.summary")),
                serde_json::to_vec(&summary).unwrap(),
            )
            .unwrap();
        }
        // 5 小时等待人工的轮次，应被过滤
        let idle_dir = dir.path().join("projects/p1/sessions/sess-idle/turns/cwd1");
        fs::create_dir_all(&idle_dir).unwrap();
        let idle_summary = serde_json::json!({
            "record": {
                "id": "r-idle",
                "startedAt": day_base,
                "endedAt": day_base + 5 * 3_600_000,
                "files": []
            }
        });
        fs::write(
            idle_dir.join("r-idle.summary"),
            serde_json::to_vec(&idle_summary).unwrap(),
        )
        .unwrap();

        let report = build_report(dir.path(), 2026).unwrap();
        let cc = report.code_changes.as_ref().unwrap();
        assert_eq!(cc.files_touched, 20);
        assert_eq!(cc.lines_added, 1400);
        assert_eq!(cc.lines_removed, 350);
        assert_eq!(cc.top_exts.len(), 2);

        let wd = report.workday.as_ref().unwrap();
        assert_eq!(wd.day, "2026-08-19");
        assert!((wd.agent_hours - 28.0).abs() < 0.05);
        assert_eq!(report.peak_concurrent, 10);
        assert!(!wd.threads.iter().any(|t| t.id == "sess-idle"));
    }
}
