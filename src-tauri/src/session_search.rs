//! 在本机会话记录里找会话（供 Supervisor 挑选能用的旧会话，以及看一段时间里做了什么）。
//!
//! - 只读本地记录，不启动 Agent，在 `spawn_blocking` 中执行；
//! - 匹配标题、人说的话、Agent 的回复和改过的文件；命中的词越多、越少见越靠前，同分时新的在前；
//! - 可以一次给几种说法，命中任何一种都算，结果里写明靠哪些词找到的；
//! - 写法稍有出入也能找到：大小写、下划线和连字符不计，较长的中文词允许只对上大半；
//! - 给了时间段时，只看那段时间里的轮次；
//! - 没有消息记录的会话只按标题匹配；已删除的不出现；
//! - Supervisor 自己的对话也在内，标明是它自己的：它过去和用户说过什么，只记在那里。
use crate::{
    external_sessions::{
        ExternalRoots, ScanLimits, cache::file_stamp, scan_external_sessions,
    },
    session_index::SessionIndex,
    session_inspect::{
        RawTurn, TimeRange, is_supervisor_chat, parse_turns, single_line_preview, truncate_chars,
    },
    session_layout::project_key,
    session_metadata::{SessionRecord, read_session_records},
    session_snapshots::{read_snapshot_raw, snapshot_path},
    storage_location::data_dir,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use tauri::Manager;

const DEFAULT_LIMIT: usize = 20;
const MAX_LIMIT: usize = 50;
const MAX_TERMS: usize = 8;
const MAX_QUERIES: usize = 6;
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
    /// 同一件事的其他说法，每种各是一组关键词。
    #[serde(default)]
    queries: Vec<String>,
    /// 只找这些项目（归一后的路径）；不给时找全部。
    projects: Option<Vec<String>>,
    /// 用户不让看的项目（归一后的路径）。
    #[serde(default)]
    excluded_projects: Vec<String>,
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
    /// 靠哪些词找到的。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    matched: Vec<String>,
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

/// 一个词和它的几种比较方式。
struct Term {
    text: String,
    /// 去掉空白、下划线和连字符，`refreshToken` 和 `refresh_token` 算一样。
    squeezed: String,
    /// 较长的中文词拆成两字一组，对上大半就算。
    pairs: Vec<String>,
}

const fn is_han(c: char) -> bool {
    matches!(c, '\u{4e00}'..='\u{9fff}')
}

fn squeeze(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '_' | '-'))
        .collect()
}

fn pairs_of(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() < 4 || !chars.iter().all(|c| is_han(*c)) {
        return Vec::new();
    }
    chars.windows(2).map(|pair| pair.iter().collect()).collect()
}

/// 各种说法里的词合在一起，重复的只算一次；一种说法最多取前 8 个词。
fn terms_of(request: &SessionSearchRequest) -> Vec<Term> {
    let mut seen = HashSet::new();
    std::iter::once(&request.query)
        .chain(&request.queries)
        .filter(|query| !query.trim().is_empty())
        .take(MAX_QUERIES)
        .flat_map(|query| query.split_whitespace().take(MAX_TERMS))
        .map(str::to_lowercase)
        .filter(|term| seen.insert(term.clone()))
        .map(|text| Term {
            squeezed: squeeze(&text),
            pairs: pairs_of(&text),
            text,
        })
        .collect()
}

/// 一段文字按几种方式备好，只处理一次。
struct Haystack {
    lower: String,
    squeezed: String,
}

impl Haystack {
    fn new(text: &str) -> Self {
        let lower = text.to_lowercase();
        Self {
            squeezed: squeeze(&lower),
            lower,
        }
    }

    /// 对上的程度：10 原样出现，9 写法稍有出入，4 对上大半，0 没有。
    fn grade(&self, term: &Term) -> usize {
        if self.lower.contains(&term.text) {
            return 10;
        }
        if !term.squeezed.is_empty() && self.squeezed.contains(&term.squeezed) {
            return 9;
        }
        if term.pairs.is_empty() {
            return 0;
        }
        let found = term
            .pairs
            .iter()
            .filter(|pair| self.lower.contains(pair.as_str()))
            .count();
        if found * 3 >= term.pairs.len() * 2 {
            4
        } else {
            0
        }
    }
}

/// 命中处前后的一小段，压成一行。
fn snippet_around(text: &str, term: &Term) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    // 小写化可能改变长度，按字符位置对齐而不是字节。
    let lower: Vec<char> = flat
        .chars()
        .map(|c| c.to_lowercase().next().unwrap_or(c))
        .collect();
    let find = |needle: &str| {
        let needle: Vec<char> = needle.chars().collect();
        lower
            .windows(needle.len().max(1))
            .position(|part| part == needle)
    };
    let at = find(&term.text)
        .or_else(|| term.pairs.iter().find_map(|pair| find(pair)))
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
    /// 每个词命中得怎么样，没命中为 0。
    grades: Vec<usize>,
    snippet: Option<(usize, String)>,
}

impl Match {
    fn hits(&self) -> usize {
        self.grades.iter().filter(|grade| **grade > 0).count()
    }

    fn weight(&self) -> usize {
        self.grades.iter().sum()
    }
}

/// 每个词取它命中的最重要的位置；至少命中一个词才算。
fn match_terms(title: &str, turns: &[&RawTurn], terms: &[Term]) -> Option<Match> {
    let title = Haystack::new(title);
    // 命中的程度加上位置的分量：标题 6、人说的话 4、改过的文件 3、回复 2。
    let mut grades: Vec<usize> = terms
        .iter()
        .map(|term| match title.grade(term) {
            0 => 0,
            grade => grade + 6,
        })
        .collect();
    let mut best: Option<(usize, usize, String)> = None;
    // 从最近的一轮往前找，片段用最近的命中。
    for turn in turns.iter().rev() {
        let texts = turn
            .user_parts
            .iter()
            .map(|text| (4, text))
            .chain(turn.edited_files.iter().map(|file| (3, file)))
            .chain(turn.assistant_parts.iter().map(|text| (2, text)));
        for (value, text) in texts {
            let haystack = Haystack::new(text);
            for (term, current) in terms.iter().zip(&mut grades) {
                let grade = haystack.grade(term);
                if grade == 0 {
                    continue;
                }
                let grade = grade + value;
                *current = (*current).max(grade);
                if best.as_ref().is_none_or(|(known, _, _)| grade > *known) {
                    best = Some((grade, turn.turn, snippet_around(text, term)));
                }
            }
        }
    }
    let matched = Match {
        grades,
        snippet: best.map(|(_, turn, text)| (turn, text)),
    };
    (matched.hits() > 0).then_some(matched)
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

/// 一个会话里供匹配的内容。
#[derive(Default, Deserialize, Serialize)]
struct SessionText {
    turns: Vec<RawTurn>,
    is_supervisor: bool,
}

/// Supervisor 和 Bot 的对话都放在应用数据目录的 `supervisor` 下；派出去干活的会话在各自的项目里。
/// 正式版和测试版各有一份数据，外部历史里混在一起，都认得出来。
fn is_supervisor_home(data: &Path, folder: &str) -> bool {
    let folder = project_key(folder);
    let own = project_key(&data.join("supervisor").to_string_lossy());
    folder == own
        || folder.starts_with(&format!("{own}/"))
        || folder.split('/').collect::<Vec<_>>().windows(3).any(|at| {
            at[0].starts_with("com.aaw.desktop") && at[1] == "supervisor" && at[2] == "threads"
        })
}

/// 会话记录没变时用索引里的，变了才重新读。
fn session_text(data: &Path, index: &SessionIndex, scope: &str) -> SessionText {
    let stamped = snapshot_path(data, scope)
        .and_then(|path| Some((file_stamp(&std::fs::metadata(&path).ok()?), path)));
    if let Some(text) = stamped
        .as_ref()
        .and_then(|(stamp, path)| index.get(path, *stamp))
    {
        return text;
    }
    // 单个会话读不出来时只按标题找它，不影响其他会话。
    let Some(raw) = read_snapshot_raw(data, scope).ok().flatten() else {
        return SessionText::default();
    };
    let text = SessionText {
        turns: parse_turns(&raw),
        is_supervisor: is_supervisor_chat(&raw),
    };
    if let Some((stamp, path)) = stamped {
        index.put(&path, stamp, &text);
    }
    text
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

/// 两边都有记录的会话（在 AAW 里开的 Codex 会话）合成一条：标题、归档以 AAW 的为准，
/// 内容各看各的，取对得更好的那份。
struct Candidate {
    hit: SessionSearchHit,
    /// 列表里记的更新时间之外，对话里最后一次有动静的时间。
    last_spoken: Option<String>,
    sources: Vec<Vec<RawTurn>>,
}

fn files_of<'a>(turns: impl Iterator<Item = &'a RawTurn>) -> Vec<String> {
    let mut files = BTreeSet::new();
    for file in turns.flat_map(|turn| &turn.edited_files) {
        if files.len() >= MAX_FILES {
            break;
        }
        files.insert(file.clone());
    }
    files.into_iter().collect()
}

fn span_of(active: &[&RawTurn]) -> SessionActivitySpan {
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
}

impl Candidate {
    /// 按时间段和关键词看这个会话算不算；算的话填好命中的地方。
    fn evaluate(mut self, range: &TimeRange, terms: &[Term]) -> Option<(Match, SessionSearchHit)> {
        let is_open = range.is_open();
        let mut best: Option<(Match, Vec<&RawTurn>)> = None;
        let empty = Vec::new();
        let sources: Vec<&Vec<RawTurn>> = if self.sources.is_empty() {
            vec![&empty]
        } else {
            self.sources.iter().collect()
        };
        for turns in sources {
            let active: Vec<&RawTurn> = turns.iter().filter(|turn| turn.is_within(range)).collect();
            // 对话没有时间可查时，才用会话的更新时间判断。
            let is_touched = self.last_spoken.is_none()
                && self
                    .hit
                    .updated_at
                    .as_deref()
                    .is_some_and(|at| range.overlaps(at, at));
            if !is_open && active.is_empty() && !is_touched {
                continue;
            }
            let matched = if terms.is_empty() {
                Match {
                    grades: Vec::new(),
                    snippet: None,
                }
            } else if let Some(matched) = match_terms(&self.hit.title, &active, terms) {
                matched
            } else {
                continue;
            };
            let is_better = best.as_ref().is_none_or(|(known, seen)| {
                (matched.hits(), matched.weight(), active.len())
                    > (known.hits(), known.weight(), seen.len())
            });
            if is_better {
                best = Some((matched, active));
            }
        }
        let (matched, active) = best?;
        let hit = &mut self.hit;
        if !active.is_empty() || !is_open {
            hit.edited_files = files_of(active.iter().rev().copied());
        }
        if !is_open {
            hit.span = Some(span_of(&active));
        }
        if let Some((turn, text)) = &matched.snippet {
            hit.turn = Some(*turn);
            hit.snippet = Some(text.clone());
        }
        hit.matched = terms
            .iter()
            .zip(&matched.grades)
            .filter(|(_, grade)| **grade > 0)
            .map(|(term, _)| term.text.clone())
            .collect();
        Some((matched, self.hit))
    }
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
    let hidden: HashSet<&str> = request
        .excluded_projects
        .iter()
        .map(String::as_str)
        .collect();
    let terms = terms_of(request);
    let limit = request.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let index = SessionIndex::open(data);
    let mut candidates: Vec<Candidate> = Vec::new();
    let mut known: HashMap<(String, String, String), usize> = HashMap::new();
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
            || hidden.contains(record.owner.project.as_str())
        {
            continue;
        }
        let scope = serde_json::to_string(&[
            &record.owner.agent_id,
            &format!("{}#{session_id}", record.owner.project),
        ])
        .map_err(|error| error.to_string())?;
        let SessionText {
            turns,
            is_supervisor,
        } = session_text(data, &index, &scope);
        let last_spoken = turns
            .iter()
            .rev()
            .find_map(|turn| turn.span.as_ref())
            .map(|(_, end)| end.clone());
        // 外部历史按工作目录记项目：开在别的目录里的，两种都认。
        let cwd = record.metadata.cwd.as_deref().map(project_key);
        for project in [Some(record.owner.project.clone()), cwd.clone()]
            .into_iter()
            .flatten()
        {
            known.insert(
                (record.owner.agent_id.clone(), project, session_id.clone()),
                candidates.len(),
            );
        }
        let is_supervisor = is_supervisor
            || is_supervisor_home(data, cwd.as_deref().unwrap_or(&record.owner.project));
        candidates.push(Candidate {
            hit: SessionSearchHit {
                title: title_of(&record, &turns),
                agent_id: record.owner.agent_id.clone(),
                project: record.owner.project.clone(),
                session_id,
                is_archived: record.metadata.archive.is_some(),
                // 两个时间都是 ISO 格式的 UTC，按文字比较就是按先后比较。
                updated_at: last_spoken.clone().max(record.listed_at()),
                cwd: record.metadata.cwd.clone(),
                total_turns: turns.len(),
                snippet: None,
                turn: None,
                matched: Vec::new(),
                edited_files: Vec::new(),
                span: None,
                is_supervisor,
                context_percent: None,
                source_name: None,
            },
            last_spoken,
            sources: vec![turns],
        });
    }

    // 合并外部 CLI（Codex / Claude Code）的本地明文会话记录（不启动任何 Agent 进程）。
    let scan = scan_external_sessions(
        data,
        external,
        projects.as_ref(),
        session_ids.as_ref(),
        &excluded,
        !terms.is_empty() || !request.range.is_open(),
        &ScanLimits::interactive(),
        &index,
    );
    for ext in scan.hits {
        if hidden.contains(ext.project.as_str()) {
            continue;
        }
        let turns = ext.turns.unwrap_or_default();
        let key = (
            ext.agent_id.clone(),
            ext.project.clone(),
            ext.session_id.clone(),
        );
        if let Some(at) = known.get(&key) {
            let candidate = &mut candidates[*at];
            let hit = &mut candidate.hit;
            hit.context_percent = hit.context_percent.or(ext.context_percent);
            if hit.cwd.is_none() {
                hit.cwd = Some(ext.cwd);
            }
            hit.total_turns = hit.total_turns.max(ext.total_turns);
            if ext.updated_at > hit.updated_at {
                hit.updated_at = ext.updated_at;
            }
            if !turns.is_empty() {
                candidate.sources.push(turns);
            }
            continue;
        }
        candidates.push(Candidate {
            hit: SessionSearchHit {
                is_supervisor: is_supervisor_home(data, &ext.cwd),
                source_name: crate::external_sessions::source_name(&ext.agent_id),
                agent_id: ext.agent_id,
                project: ext.project,
                session_id: ext.session_id,
                title: ext.title,
                is_archived: false,
                updated_at: ext.updated_at,
                cwd: Some(ext.cwd),
                total_turns: ext.total_turns,
                snippet: None,
                turn: None,
                matched: Vec::new(),
                edited_files: ext.edited_files,
                span: None,
                context_percent: ext.context_percent,
            },
            last_spoken: (!turns.is_empty()).then(String::new),
            sources: vec![turns],
        });
    }

    let mut found: Vec<(Match, SessionSearchHit)> = candidates
        .into_iter()
        .filter_map(|candidate| candidate.evaluate(&request.range, &terms))
        .collect();
    // 到处都有的词说明不了什么，少见的词更能说明是它。
    let rarity: Vec<f64> = (0..terms.len())
        .map(|at| {
            let holders = found
                .iter()
                .filter(|(matched, _)| matched.grades[at] > 0)
                .count();
            (1.0 + found.len() as f64 / holders.max(1) as f64).ln()
        })
        .collect();
    let score = |matched: &Match| -> f64 {
        matched
            .grades
            .iter()
            .zip(&rarity)
            .map(|(grade, rarity)| *grade as f64 * rarity)
            .sum()
    };
    let mut scored: Vec<(f64, SessionSearchHit)> = found
        .drain(..)
        .map(|(matched, hit)| (score(&matched), hit))
        .collect();
    scored.sort_by(|(left, a), (right, b)| {
        right
            .total_cmp(left)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    Ok(SessionSearchResult {
        total: scored.len(),
        hits: scored
            .into_iter()
            .skip(request.offset.unwrap_or(0))
            .take(limit)
            .map(|(_, hit)| hit)
            .collect(),
        is_incomplete: scan.is_incomplete,
    })
}

fn sources_of(app: &tauri::AppHandle) -> (Option<std::path::PathBuf>, ExternalRoots) {
    let home = app.path().home_dir().ok();
    (
        home.as_ref().map(|home| home.join(".cac/projects")),
        home.as_deref()
            .map(ExternalRoots::from_home)
            .unwrap_or_default(),
    )
}

#[tauri::command]
pub async fn session_search(
    app: tauri::AppHandle,
    request: SessionSearchRequest,
) -> Result<SessionSearchResult, String> {
    let data = data_dir(&app)?;
    let (history, external) = sources_of(&app);
    tauri::async_runtime::spawn_blocking(move || {
        search_in_dir_with_external(&data, history.as_deref(), &external, &request)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn build_index(
    data: &Path,
    history: Option<&Path>,
    external: &ExternalRoots,
) -> Result<(), String> {
    let index = SessionIndex::open(data);
    for record in read_session_records(data, history)?.into_records() {
        let Some(session_id) = &record.owner.session_id else {
            continue;
        };
        if let Ok(scope) = serde_json::to_string(&[
            &record.owner.agent_id,
            &format!("{}#{session_id}", record.owner.project),
        ]) {
            session_text(data, &index, &scope);
        }
    }
    scan_external_sessions(
        data,
        external,
        None,
        None,
        &HashSet::new(),
        true,
        &ScanLimits::thorough(),
        &index,
    );
    index.prune();
    Ok(())
}

/// 在后台把还没读过、有变化的会话读一遍，之后查找又快又全。
#[tauri::command]
pub async fn session_index_build(app: tauri::AppHandle) -> Result<(), String> {
    let data = data_dir(&app)?;
    let (history, external) = sources_of(&app);
    tauri::async_runtime::spawn_blocking(move || {
        build_index(&data, history.as_deref(), &external)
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
    fn own_chats_are_told_apart_by_folder_and_workers_stay_usable() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let home = data.join("supervisor");
        let own = project_key(&home.to_string_lossy());
        let chat = format!("{own}/threads/m-1");
        // 由它自己叫醒开头的对话，第一条没有折叠说明。
        save(
            data,
            &own,
            "matter",
            json!({"archive": null, "unread": false, "cwd": chat, "listing": {"title": "满减", "updatedAt": "2026-12-09T10:00:00Z"}}),
            Some(json!([
                {"kind": "user", "text": "「下单满减」停下了，来核对", "display": {"source": "supervisor", "visible": "「下单满减」停下了，来核对", "foldLabel": ""}}
            ])),
        );
        save(
            data,
            "d:/shop",
            "worker",
            listed("下单满减", "2026-12-09T10:00:00Z"),
            Some(json!([
                {"kind": "user", "text": "下单满减", "display": {"source": "supervisor", "visible": "下单满减", "foldLabel": "Supervisor 交办，附目标和标准"}}
            ])),
        );
        let hits = search(data, "满减", &[&own, "d:/shop"]);
        let is_own = |id: &str| {
            hits.iter()
                .find(|hit| hit.session_id == id)
                .map(|hit| hit.is_supervisor)
        };
        assert_eq!(is_own("matter"), Some(true));
        assert_eq!(is_own("worker"), Some(false));
        let other = "D:\\Roaming\\com.aaw.desktop.flowtest\\supervisor\\threads\\main";
        assert!(is_supervisor_home(data, other));
        assert!(!is_supervisor_home(data, "D:\\work\\supervisor"));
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
        let terms = terms_of(&SessionSearchRequest {
            query: "目标词".into(),
            ..Default::default()
        });
        let snippet = snippet_around(&text, &terms[0]);
        assert!(snippet.starts_with('…') && snippet.ends_with('…'));
        assert!(snippet.contains("目标词"));
        assert!(snippet.chars().count() <= SNIPPET_CHARS + 2);
    }

    fn ask(data: &Path, request: SessionSearchRequest) -> Vec<(String, Vec<String>)> {
        search_in_dir(data, None, &request)
            .unwrap()
            .hits
            .into_iter()
            .map(|hit| (hit.session_id, hit.matched))
            .collect()
    }

    #[test]
    fn several_wordings_are_searched_together_and_explained() {
        let dir = fixture();
        let hits = ask(
            dir.path(),
            SessionSearchRequest {
                queries: vec!["白屏 跳转".into(), "限流".into()],
                ..Default::default()
            },
        );
        assert_eq!(
            hits,
            [
                ("login".into(), vec!["白屏".into(), "跳转".into()]),
                ("other".into(), vec!["限流".into()])
            ]
        );
    }

    #[test]
    fn slightly_different_wording_still_matches() {
        let dir = fixture();
        save(
            dir.path(),
            "d:/web",
            "refresh",
            listed("登录令牌刷新", "2026-12-04T10:00:00Z"),
            Some(json!([{"kind": "assistant", "text": "加了 refresh_token 字段"}])),
        );
        let one = |query: &str| {
            ask(
                dir.path(),
                SessionSearchRequest {
                    query: query.into(),
                    ..Default::default()
                },
            )
        };
        assert_eq!(one("refreshToken")[0].0, "refresh");
        assert_eq!(one("登录令牌的刷新")[0].0, "refresh");
        assert!(one("支付回调超时").is_empty());
    }

    #[test]
    fn excluded_projects_are_never_returned() {
        let dir = fixture();
        let hits = ask(
            dir.path(),
            SessionSearchRequest {
                excluded_projects: vec!["d:/web".into()],
                ..Default::default()
            },
        );
        assert!(!hits.is_empty() && hits.iter().all(|(id, _)| id != "login"));
    }

    #[test]
    fn index_gives_the_same_result_and_follows_changes() {
        let dir = fixture();
        let request = || SessionSearchRequest {
            query: "token 接口".into(),
            ..Default::default()
        };
        let first = ask(dir.path(), request());
        build_index(dir.path(), None, &ExternalRoots::default()).unwrap();
        assert_eq!(ask(dir.path(), request()), first);
        save(
            dir.path(),
            "d:/web",
            "title-only",
            listed("整理接口文档", "2026-12-05T10:00:00Z"),
            Some(json!([{"kind": "user", "text": "token 也写进文档，接口按新的来"}])),
        );
        let changed = ask(dir.path(), request());
        let found = changed.iter().find(|(id, _)| id == "title-only").unwrap();
        assert_eq!(found.1, ["token", "接口"]);
    }

    /// 量性能用：`cargo test --release -- --ignored thousand_sessions --nocapture`。
    #[test]
    #[ignore = "量性能时手动运行"]
    fn thousand_sessions() {
        let dir = tempfile::tempdir().unwrap();
        for n in 0..1000 {
            let mut items = Vec::new();
            for turn in 0..12 {
                items.push(json!({"kind": "user", "text": format!("第 {turn} 轮：调整模块{}的登录校验", n % 37), "createdAt": "2026-12-02T10:00:00Z"}));
                for _ in 0..4 {
                    items.push(json!({"kind": "tool", "title": "npm test", "toolKind": "execute",
                        "rawOutput": {"output": "ok 12 passed\n".repeat(120)}, "status": "completed"}));
                }
                items.push(json!({"kind": "assistant", "text": "改好了，测试通过。接口保持不变。".repeat(12)}));
            }
            if n == 777 {
                items.push(json!({"kind": "assistant", "text": "这里约定了幂等键"}));
            }
            save(
                dir.path(),
                &format!("d:/p{}", n % 20),
                &format!("s{n}"),
                listed("会话", "2026-12-05T10:00:00Z"),
                Some(json!(items)),
            );
        }
        for label in ["第一次", "第二次", "第三次"] {
            let started = std::time::Instant::now();
            let hits = ask(
                dir.path(),
                SessionSearchRequest {
                    queries: vec!["登录 校验".into(), "幂等键".into(), "退款".into()],
                    ..Default::default()
                },
            );
            println!("{label}：{:?}，首个 {}", started.elapsed(), hits[0].0);
            assert_eq!(hits[0].0, "s777");
        }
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

