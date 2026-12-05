//! Process-wide diagnostic sampler. It owns its timer and bounded in-memory history.
mod anomaly;
mod desktop;

use anomaly::{AnomalyDetector, AnomalySummary, HostPressure, summarize_overview};
use desktop::{MemoryPoint, SessionKey, TurnMark, Turns};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
#[cfg(windows)]
use tauri::Emitter;

pub const ANOMALIES_CHANGED_EVENT: &str = "aaw://resource-anomalies-changed";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProcessSample {
    pub pid: u32,
    pub parent_pid: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub birth: Option<u64>,
    pub name: String,
    pub cpu_percent: Option<f64>,
    pub memory_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handle_count: Option<u32>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GroupSample {
    pub id: String,
    pub handle: Option<u32>,
    pub root_pid: u32,
    pub cpu_percent: Option<f64>,
    pub memory_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handle_count: Option<u64>,
    pub incomplete: bool,
    pub processes: Vec<ProcessSample>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GroupHistory {
    id: String,
    handle: Option<u32>,
    root_pid: u32,
    cpu_percent: Option<f64>,
    memory_bytes: Option<u64>,
    incomplete: bool,
}
#[derive(Clone, Serialize)]
struct Frame {
    at: u64,
    groups: Vec<GroupHistory>,
    #[serde(skip)]
    desktop_memory: Option<MemoryPoint>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExitedAgent {
    handle: u32,
    pid: u32,
    observed_at: u64,
}
#[derive(Default)]
struct State {
    agents: HashMap<u32, (u32, Option<u64>, Option<usize>)>,
    groups: Vec<GroupSample>,
    history: VecDeque<Frame>,
    error: Option<String>,
    collection_ms: Option<u64>,
    exited: VecDeque<ExitedAgent>,
    turns: Turns,
    host_pressure: HostPressure,
    anomalies: AnomalyDetector,
    #[cfg(windows)]
    app: Option<tauri::AppHandle>,
    #[cfg(windows)]
    webviews: HashMap<u32, (u64, desktop::WebviewRole, u64)>,
}
impl State {
    fn record(&mut self, at: u64, groups: Vec<GroupSample>, desktop_memory: Option<MemoryPoint>) {
        if let Some(point) = desktop_memory {
            self.turns.observe(point);
        }
        while self
            .exited
            .front()
            .is_some_and(|item| at.saturating_sub(item.observed_at) > 15 * 60 * 1000)
        {
            self.exited.pop_front();
        }
        self.history.push_back(Frame {
            at,
            desktop_memory,
            groups: groups
                .iter()
                .map(|g| GroupHistory {
                    id: g.id.clone(),
                    handle: g.handle,
                    root_pid: g.root_pid,
                    cpu_percent: g.cpu_percent,
                    memory_bytes: g.memory_bytes,
                    incomplete: g.incomplete,
                })
                .collect(),
        });
        while self
            .history
            .front()
            .is_some_and(|frame| at.saturating_sub(frame.at) > 15 * 60 * 1000)
            || self.history.len() > 450
        {
            if let Some(point) = self
                .history
                .pop_front()
                .and_then(|frame| frame.desktop_memory)
            {
                self.turns.archive(point);
            }
        }
        self.groups = groups;
        self.error = None;
    }
}
fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(State::default()))
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn track_agent(handle: u32, pid: u32, job: Option<usize>) {
    let birth = platform::read_metrics(pid).and_then(|v| v.birth);
    if let Ok(mut state) = state().lock() {
        state.agents.insert(handle, (pid, birth, job));
    }
}
pub fn untrack_agent(handle: u32) {
    if let Ok(mut state) = state().lock() {
        state.agents.remove(&handle);
    }
}
pub fn agent_exited(handle: u32) {
    if let Ok(mut state) = state().lock() {
        if let Some(&(pid, _, _)) = state.agents.get(&handle) {
            state.exited.push_back(ExitedAgent {
                handle,
                pid,
                observed_at: now(),
            });
        }
    }
}

#[tauri::command]
pub fn diagnostics_resources(
    webview: tauri::Webview,
    session: Option<SessionKey>,
) -> Result<serde_json::Value, String> {
    if !crate::diagnostics::is_diagnostics_view(webview.label()) {
        return Err("无权读取进程资源".into());
    }
    let state = state().lock().map_err(|e| e.to_string())?;
    Ok(
        serde_json::json!({ "supported": cfg!(windows), "groups": state.groups,
        "history": state.history, "exited": state.exited, "error": state.error,
        "collectionMs": state.collection_ms,
        "desktopMemory": state.history.back().and_then(|frame| frame.desktop_memory),
        "turnMemory": session.as_ref().and_then(|session| state.turns.get(session)) }),
    )
}

#[tauri::command]
pub(super) fn diagnostics_resource_turn(
    webview: tauri::Webview,
    mark: TurnMark,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以记录轮次资源".into());
    }
    if cfg!(windows)
        && (1..=4096).contains(&mark.session.scope.len())
        && (1..=1024).contains(&mark.session.session_id.len())
    {
        let mut state = state().lock().map_err(|e| e.to_string())?;
        let State { turns, history, .. } = &mut *state;
        turns.mark(mark, history);
    }
    Ok(())
}

pub(crate) fn retire_main_page() {
    if cfg!(windows)
        && let Ok(mut state) = state().lock()
    {
        state.turns.end_active(now());
    }
}

#[cfg(windows)]
pub(crate) fn observe_webview(view: &tauri::Webview, is_embedded_browser: bool) {
    let _ = view.with_webview(move |platform| {
        let mut pid = 0;
        if unsafe {
            platform
                .controller()
                .CoreWebView2()
                .and_then(|core| core.BrowserProcessId(&mut pid))
        }
        .is_ok()
            && let Some(birth) = platform::read_metrics(pid).and_then(|metrics| metrics.birth)
            && let Ok(mut state) = state().lock()
        {
            let role = if is_embedded_browser {
                desktop::WebviewRole::Browser
            } else {
                desktop::WebviewRole::Interface
            };
            state.webviews.insert(pid, (birth, role, now()));
        }
    });
}

pub fn start(app: tauri::AppHandle) {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        #[cfg(windows)]
        {
            if let Ok(mut state) = state().lock() {
                state.app = Some(app);
            }
            if let Err(error) = std::thread::Builder::new()
                .name("diagnostics-resources".into())
                .spawn(run)
            {
                if let Ok(mut state) = state().lock() {
                    state.error = Some(format!("无法启动资源采样：{error}"));
                }
            }
        }
        #[cfg(not(windows))]
        let _ = app;
    });
}

#[tauri::command]
pub fn diagnostics_anomalies(webview: tauri::Webview) -> Result<serde_json::Value, String> {
    if webview.label() != "main" && !crate::diagnostics::is_diagnostics_view(webview.label()) {
        return Err("无权读取环境异常状态".into());
    }
    #[cfg(not(windows))]
    {
        return Ok(serde_json::json!({
            "supported": false,
            "anomalies": [],
            "severity": null,
            "overview": anomaly::ResourceOverview::default(),
            "host": HostPressure::default(),
            "revision": 0,
        }));
    }
    #[cfg(windows)]
    {
        let (mut anomalies, summary, overview, host, revision) = {
            let state = state().lock().map_err(|e| e.to_string())?;
            (
                state.anomalies.active().to_vec(),
                state.anomalies.summary(true),
                summarize_overview(&state.groups, state.host_pressure),
                state.host_pressure,
                state.anomalies.revision(),
            )
        };
        // On-demand forensic enrichment: read command lines only when the user inspects anomalies.
        for item in &mut anomalies {
            item.command_line = platform::read_command_line(item.primary_pid);
            for proc in &mut item.processes {
                if proc.pid == item.primary_pid {
                    proc.command_line = item.command_line.clone();
                } else if !proc.is_root {
                    proc.command_line = platform::read_command_line(proc.pid);
                }
            }
        }
        Ok(serde_json::json!({
            "supported": true,
            "anomalies": anomalies,
            "severity": summary.severity,
            "overview": overview,
            "host": host,
            "revision": revision,
        }))
    }
}

#[tauri::command]
pub fn diagnostics_anomaly_ignore(
    webview: tauri::Webview,
    pid: u32,
    birth: String,
) -> Result<AnomalySummary, String> {
    if webview.label() != "main" && !crate::diagnostics::is_diagnostics_view(webview.label()) {
        return Err("无权操作环境异常状态".into());
    }
    #[cfg(not(windows))]
    {
        let _ = (pid, birth);
        return Ok(AnomalySummary {
            supported: false,
            count: 0,
            severity: None,
            revision: 0,
        });
    }
    #[cfg(windows)]
    {
        let birth_u64 = birth
            .parse::<u64>()
            .map_err(|_| "无效的进程创建时间戳".to_string())?;
        let (changed, summary, app) = {
            let mut state = state().lock().map_err(|e| e.to_string())?;
            let changed = state.anomalies.ignore(pid, birth_u64);
            (changed, state.anomalies.summary(true), state.app.clone())
        };
        if changed && let Some(app) = app {
            let _ = app.emit(ANOMALIES_CHANGED_EVENT, &summary);
        }
        Ok(summary)
    }
}

#[tauri::command]
pub async fn diagnostics_kill_descendant(
    webview: tauri::Webview,
    handle: u32,
    pid: u32,
    birth: String,
) -> Result<(), String> {
    if webview.label() != "main" && !crate::diagnostics::is_diagnostics_view(webview.label()) {
        return Err("无权终止子进程".into());
    }
    #[cfg(not(windows))]
    {
        let _ = (handle, pid, birth);
        return Err("当前平台未启用该功能".into());
    }
    #[cfg(windows)]
    {
        let expected_birth = birth
            .parse::<u64>()
            .map_err(|_| "无效的进程创建时间戳".to_string())?;
        let agent = {
            let state = state().lock().map_err(|e| e.to_string())?;
            state.agents.get(&handle).copied()
        };
        let Some((root_pid, root_birth, job)) = agent else {
            return Err("目标会话已退出，无法终止其子进程".into());
        };
        if pid == root_pid {
            return Err("拒绝终止会话根进程".into());
        }
        tokio::task::spawn_blocking(move || {
            platform::terminate_verified_descendant_tree(
                pid,
                expected_birth,
                root_pid,
                root_birth,
                job,
            )
        })
        .await
        .map_err(|e| format!("进程终止任务异常：{e}"))?
    }
}

#[cfg(windows)]
fn run() {
    let mut previous: HashMap<(u32, u64), (u64, Instant)> = HashMap::new();
    loop {
        let sampled_at = now();
        let started = Instant::now();
        let agents = match state().lock() {
            Ok(state) => state.agents.clone(),
            Err(_) => return,
        };
        match platform::processes() {
            Ok(mut processes) => {
                let parents: HashMap<u32, u32> =
                    processes.iter().map(|p| (p.pid, p.parent)).collect();
                let roots: std::collections::HashSet<u32> = agents
                    .values()
                    .map(|(pid, _, _)| *pid)
                    .chain(std::iter::once(std::process::id()))
                    .collect();
                let mut members = HashMap::new();
                let mut unknown_jobs = std::collections::HashSet::new();
                for (&handle, &(_, _, job)) in &agents {
                    match job.and_then(platform::job_members) {
                        Some(pids) => {
                            for pid in pids {
                                members.insert(pid, handle);
                            }
                        }
                        None => {
                            unknown_jobs.insert(handle);
                        }
                    }
                }
                for process in &mut processes {
                    if members.contains_key(&process.pid) {
                        process.metrics = platform::read_metrics(process.pid);
                        continue;
                    }
                    let mut pid = process.pid;
                    let mut visited = std::collections::HashSet::new();
                    while visited.insert(pid) {
                        if roots.contains(&pid) {
                            process.metrics = platform::read_metrics(process.pid);
                            break;
                        }
                        match parents.get(&pid) {
                            Some(parent) if *parent != 0 && *parent != pid => pid = *parent,
                            _ => break,
                        }
                    }
                }
                let mut next_previous = HashMap::new();
                let mut groups = collect_groups(
                    &processes,
                    &agents,
                    &members,
                    &unknown_jobs,
                    &previous,
                    &mut next_previous,
                    started,
                );
                groups.sort_by(|a, b| a.id.cmp(&b.id));
                previous = next_previous;
                let host_pressure = platform::read_host_pressure();
                let cpu_cores = platform::cpu_count();
                let mut emit_payload: Option<(tauri::AppHandle, AnomalySummary)> = None;
                if let Ok(mut state) = state().lock() {
                    state.collection_ms = Some(started.elapsed().as_millis() as u64);
                    state.host_pressure = host_pressure;
                    let births: HashMap<_, _> = processes
                        .iter()
                        .map(|process| {
                            (
                                process.pid,
                                process.metrics.as_ref().and_then(|metrics| metrics.birth),
                            )
                        })
                        .collect();
                    state.webviews.retain(|pid, (birth, _, registered_at)| {
                        *registered_at >= sampled_at
                            || births
                                .get(pid)
                                .is_some_and(|actual| actual.is_none_or(|value| value == *birth))
                    });
                    let roles = state
                        .webviews
                        .iter()
                        .filter_map(|(&pid, &(birth, role, _))| {
                            (births.get(&pid) == Some(&Some(birth))).then_some((pid, role))
                        })
                        .collect();
                    let desktop_memory =
                        groups
                            .iter()
                            .find(|group| group.id == "desktop")
                            .map(|group| MemoryPoint {
                                at: sampled_at,
                                memory: desktop::summarize(group, &roles),
                            });
                    let idle_by_handle = state.turns.idle_states_by_handle();
                    let changed = state.anomalies.observe(
                        sampled_at,
                        &groups,
                        host_pressure,
                        cpu_cores,
                        &idle_by_handle,
                    );
                    if changed && let Some(app) = state.app.clone() {
                        emit_payload = Some((app, state.anomalies.summary(true)));
                    }
                    state.record(sampled_at, groups, desktop_memory);
                }
                if let Some((app, summary)) = emit_payload {
                    let _ = app.emit(ANOMALIES_CHANGED_EVENT, &summary);
                }
            }
            Err(error) => {
                if let Ok(mut state) = state().lock() {
                    state.error = Some(error);
                }
            }
        }
        std::thread::sleep(
            Duration::from_secs(2)
                .saturating_sub(started.elapsed())
                .max(Duration::from_millis(100)),
        );
    }
}

#[cfg(windows)]
fn collect_groups(
    processes: &[platform::Process],
    agents: &HashMap<u32, (u32, Option<u64>, Option<usize>)>,
    members: &HashMap<u32, u32>,
    unknown_jobs: &std::collections::HashSet<u32>,
    previous: &HashMap<(u32, u64), (u64, Instant)>,
    next_previous: &mut HashMap<(u32, u64), (u64, Instant)>,
    at: Instant,
) -> Vec<GroupSample> {
    let main = std::process::id();
    let by_pid: HashMap<u32, &platform::Process> = processes.iter().map(|p| (p.pid, p)).collect();
    let mut roots: HashMap<u32, u32> = HashMap::new();
    let candidate_roots: std::collections::HashSet<u32> =
        agents.values().map(|(pid, _, _)| *pid).collect();
    for (&handle, &(pid, birth, _)) in agents {
        if birth.is_some()
            && by_pid
                .get(&pid)
                .and_then(|p| p.metrics.as_ref())
                .and_then(|m| m.birth)
                == birth
        {
            roots.insert(pid, handle);
        }
    }
    let mut groups = HashMap::<String, GroupSample>::new();
    for (&handle, &(pid, _, _)) in agents {
        if !roots.contains_key(&pid) && !members.values().any(|owner| *owner == handle) {
            let id = format!("agent:{handle}");
            groups.insert(
                id.clone(),
                GroupSample {
                    id,
                    handle: Some(handle),
                    root_pid: pid,
                    cpu_percent: None,
                    memory_bytes: None,
                    handle_count: None,
                    incomplete: true,
                    processes: Vec::new(),
                },
            );
        }
    }
    for process in processes {
        let mut pid = process.pid;
        let mut visited = std::collections::HashSet::new();
        let owner = if let Some(&handle) = members.get(&pid) {
            agents
                .get(&handle)
                .map(|(root, _, _)| (format!("agent:{handle}"), Some(handle), *root))
        } else {
            loop {
                if !visited.insert(pid) {
                    break None;
                }
                if let Some(&handle) = roots.get(&pid) {
                    break Some((format!("agent:{handle}"), Some(handle), pid));
                }
                // An unverified or recycled agent PID must never be charged to Desktop.
                if candidate_roots.contains(&pid) {
                    break None;
                }
                if pid == main {
                    break Some(("desktop".to_string(), None, main));
                }
                match by_pid.get(&pid) {
                    Some(parent) if parent.parent != pid && parent.parent != 0 => {
                        pid = parent.parent
                    }
                    _ => break None,
                }
            }
        };
        let Some((id, handle, root_pid)) = owner else {
            continue;
        };
        let cpu_percent = process.metrics.as_ref().and_then(|metrics| {
            let birth = metrics.birth?;
            let total = metrics.cpu?;
            let old = previous.get(&(process.pid, birth));
            next_previous.insert((process.pid, birth), (total, at));
            let (previous_total, previous_at) = old?;
            let elapsed = at.duration_since(*previous_at).as_secs_f64();
            let cpus = platform::cpu_count() as f64;
            (elapsed > 0.0).then(|| {
                ((total.saturating_sub(*previous_total) as f64) / 10_000_000.0 / elapsed / cpus
                    * 100.0)
                    .clamp(0.0, 100.0)
            })
        });
        let memory_bytes = process.metrics.as_ref().and_then(|m| m.memory);
        let handle_count = process.metrics.as_ref().and_then(|m| m.handles);
        let birth = process.metrics.as_ref().and_then(|m| m.birth);
        let group = groups.entry(id.clone()).or_insert_with(|| GroupSample {
            id,
            handle,
            root_pid,
            cpu_percent: Some(0.0),
            memory_bytes: Some(0),
            handle_count: Some(0),
            incomplete: false,
            processes: Vec::new(),
        });
        group.cpu_percent = group.cpu_percent.zip(cpu_percent).map(|(a, b)| a + b);
        group.memory_bytes = group
            .memory_bytes
            .zip(memory_bytes)
            .map(|(a, b)| a.saturating_add(b));
        group.handle_count = match (group.handle_count, handle_count) {
            (Some(a), Some(b)) => Some(a.saturating_add(b as u64)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b as u64),
            (None, None) => None,
        };
        group.incomplete |= cpu_percent.is_none()
            || memory_bytes.is_none()
            || handle.is_some_and(|h| unknown_jobs.contains(&h));
        group.processes.push(ProcessSample {
            pid: process.pid,
            parent_pid: process.parent,
            birth,
            name: process.name.clone(),
            cpu_percent,
            memory_bytes,
            handle_count,
        });
    }
    groups.into_values().collect()
}

#[cfg(windows)]
mod platform {
    use super::anomaly::HostPressure;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
                TH32CS_SNAPPROCESS,
            },
            JobObjects::{
                JOBOBJECT_BASIC_PROCESS_ID_LIST, JobObjectBasicProcessIdList,
                QueryInformationJobObject,
            },
            ProcessStatus::{
                K32GetPerformanceInfo, K32GetProcessMemoryInfo, PERFORMANCE_INFORMATION,
                PROCESS_MEMORY_COUNTERS,
            },
            SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
            Threading::{
                ALL_PROCESSOR_GROUPS, GetActiveProcessorCount, GetProcessHandleCount,
                GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
                PROCESS_VM_READ, TerminateProcess,
            },
        },
    };
    struct OwnedHandle(HANDLE);
    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }
    pub struct Metrics {
        pub birth: Option<u64>,
        pub cpu: Option<u64>,
        pub memory: Option<u64>,
        pub handles: Option<u32>,
    }
    pub struct Process {
        pub pid: u32,
        pub parent: u32,
        pub name: String,
        pub metrics: Option<Metrics>,
    }
    fn ticks(time: FILETIME) -> u64 {
        ((time.dwHighDateTime as u64) << 32) | time.dwLowDateTime as u64
    }
    pub fn cpu_count() -> u32 {
        unsafe { GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) }.max(1)
    }
    pub fn job_members(job: usize) -> Option<Vec<u32>> {
        let mut capacity = 32usize;
        while capacity <= 8192 {
            let bytes = 8 + capacity * size_of::<usize>();
            let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            let list = storage
                .as_mut_ptr()
                .cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>();
            let success = unsafe {
                QueryInformationJobObject(
                    job as _,
                    JobObjectBasicProcessIdList,
                    list.cast(),
                    bytes as u32,
                    std::ptr::null_mut(),
                )
            };
            if success != 0 {
                let count = unsafe { (*list).NumberOfProcessIdsInList as usize };
                if count > capacity {
                    return None;
                }
                let ids =
                    unsafe { std::slice::from_raw_parts((*list).ProcessIdList.as_ptr(), count) };
                return Some(
                    ids.iter()
                        .filter_map(|id| u32::try_from(*id).ok())
                        .collect(),
                );
            }
            capacity *= 2;
        }
        None
    }
    pub fn read_metrics(pid: u32) -> Option<Metrics> {
        unsafe {
            let mut handle =
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
            if handle.is_null() {
                handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            }
            if handle.is_null() {
                return None;
            }
            let (mut birth, mut exit, mut kernel, mut user) =
                (zeroed(), zeroed(), zeroed(), zeroed());
            let has_times =
                GetProcessTimes(handle, &mut birth, &mut exit, &mut kernel, &mut user) != 0;
            let mut memory: PROCESS_MEMORY_COUNTERS = zeroed();
            memory.cb = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            let has_memory = K32GetProcessMemoryInfo(handle, &mut memory, memory.cb) != 0;
            let mut handle_count: u32 = 0;
            let has_handles = GetProcessHandleCount(handle, &mut handle_count) != 0;
            CloseHandle(handle);
            Some(Metrics {
                birth: has_times.then(|| ticks(birth)),
                cpu: has_times.then(|| ticks(kernel).saturating_add(ticks(user))),
                memory: has_memory.then_some(memory.WorkingSetSize as u64),
                handles: has_handles.then_some(handle_count),
            })
        }
    }

    pub fn read_host_pressure() -> HostPressure {
        unsafe {
            let mut perf: PERFORMANCE_INFORMATION = zeroed();
            perf.cb = size_of::<PERFORMANCE_INFORMATION>() as u32;
            let total_handles = (K32GetPerformanceInfo(&mut perf, perf.cb) != 0)
                .then_some(perf.HandleCount as u64);

            let mut mem: MEMORYSTATUSEX = zeroed();
            mem.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
            let (memory_total_bytes, memory_avail_bytes) = if GlobalMemoryStatusEx(&mut mem) != 0 {
                (Some(mem.ullTotalPhys), Some(mem.ullAvailPhys))
            } else {
                (None, None)
            };

            HostPressure {
                total_handles,
                memory_total_bytes,
                memory_avail_bytes,
            }
        }
    }

    #[cfg(target_pointer_width = "64")]
    pub fn read_command_line(pid: u32) -> Option<String> {
        #[repr(C)]
        struct ProcessBasicInformation {
            reserved1: usize,
            peb_base_address: usize,
            reserved2: [usize; 2],
            unique_process_id: usize,
            reserved3: usize,
        }
        #[repr(C)]
        struct UnicodeString {
            length: u16,
            maximum_length: u16,
            buffer: usize,
        }
        #[link(name = "ntdll")]
        unsafe extern "system" {
            fn NtQueryInformationProcess(
                process_handle: HANDLE,
                process_information_class: u32,
                process_information: *mut c_void,
                process_information_length: u32,
                return_length: *mut u32,
            ) -> i32;
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn ReadProcessMemory(
                h_process: HANDLE,
                lp_base_address: *const c_void,
                lp_buffer: *mut c_void,
                n_size: usize,
                lp_number_of_bytes_read: *mut usize,
            ) -> i32;
        }

        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
            if handle.is_null() {
                return None;
            }
            let result = (|| {
                let mut pbi: ProcessBasicInformation = zeroed();
                let mut ret_len: u32 = 0;
                let status = NtQueryInformationProcess(
                    handle,
                    0, // ProcessBasicInformation
                    (&mut pbi as *mut ProcessBasicInformation).cast(),
                    size_of::<ProcessBasicInformation>() as u32,
                    &mut ret_len,
                );
                if status != 0 || pbi.peb_base_address == 0 {
                    return None;
                }
                // In 64-bit Windows PEB, ProcessParameters pointer is at offset 0x20.
                let mut params_ptr: usize = 0;
                let mut read: usize = 0;
                if ReadProcessMemory(
                    handle,
                    (pbi.peb_base_address + 0x20) as *const c_void,
                    (&mut params_ptr as *mut usize).cast(),
                    size_of::<usize>(),
                    &mut read,
                ) == 0
                    || params_ptr == 0
                {
                    return None;
                }
                // In 64-bit RTL_USER_PROCESS_PARAMETERS, CommandLine UNICODE_STRING is at offset 0x70.
                let mut cmd: UnicodeString = zeroed();
                if ReadProcessMemory(
                    handle,
                    (params_ptr + 0x70) as *const c_void,
                    (&mut cmd as *mut UnicodeString).cast(),
                    size_of::<UnicodeString>(),
                    &mut read,
                ) == 0
                    || cmd.length == 0
                    || cmd.buffer == 0
                {
                    return None;
                }
                let byte_len = (cmd.length as usize).min(4096);
                let u16_len = byte_len / 2;
                let mut buf = vec![0u16; u16_len];
                if ReadProcessMemory(
                    handle,
                    cmd.buffer as *const c_void,
                    buf.as_mut_ptr().cast(),
                    u16_len * 2,
                    &mut read,
                ) == 0
                {
                    return None;
                }
                let text = String::from_utf16_lossy(&buf)
                    .trim_matches('\0')
                    .trim()
                    .to_string();
                (!text.is_empty()).then_some(text)
            })();
            CloseHandle(handle);
            result
        }
    }

    #[cfg(not(target_pointer_width = "64"))]
    pub fn read_command_line(_pid: u32) -> Option<String> {
        None
    }

    fn read_birth_from_handle(handle: HANDLE) -> Option<u64> {
        unsafe {
            let (mut birth, mut exit, mut kernel, mut user) =
                (zeroed(), zeroed(), zeroed(), zeroed());
            (GetProcessTimes(handle, &mut birth, &mut exit, &mut kernel, &mut user) != 0)
                .then(|| ticks(birth))
        }
    }

    /// Safely terminate a verified managed descendant and its live child subtree.
    /// Holds open Win32 process handles across birth-time + membership checks through
    /// `TerminateProcess` so the OS cannot recycle the PID in between.
    pub fn terminate_verified_descendant_tree(
        target_pid: u32,
        expected_birth: u64,
        root_pid: u32,
        root_birth: Option<u64>,
        job: Option<usize>,
    ) -> Result<(), String> {
        if target_pid == root_pid {
            return Err("拒绝终止会话根进程".into());
        }
        let target_handle = unsafe {
            OpenProcess(
                PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                target_pid,
            )
        };
        if target_handle.is_null() {
            // Already exited.
            return Ok(());
        }
        let target_guard = OwnedHandle(target_handle);

        // 1. Verify exact process instance creation time while holding the handle.
        let actual_birth = read_birth_from_handle(target_guard.0);
        if actual_birth != Some(expected_birth) {
            return Err("目标进程已退出或 PID 已被复用，已取消终止".into());
        }

        // 2. Verify live membership in this agent's Job Object or live parent chain to root.
        let job_set: Option<std::collections::HashSet<u32>> = job
            .and_then(job_members)
            .map(|pids| pids.into_iter().collect());
        let procs = processes()?;
        let parents: std::collections::HashMap<u32, u32> =
            procs.iter().map(|p| (p.pid, p.parent)).collect();

        let in_job = job_set.as_ref().is_some_and(|set| set.contains(&target_pid));
        let in_parent_chain = {
            let mut cur = target_pid;
            let mut visited = std::collections::HashSet::new();
            let mut found = false;
            while visited.insert(cur) {
                match parents.get(&cur) {
                    Some(&ppid) if ppid == root_pid => {
                        let root_ok = root_birth.is_some()
                            && read_metrics(root_pid).and_then(|m| m.birth) == root_birth;
                        found = root_ok;
                        break;
                    }
                    Some(&ppid) if ppid != 0 && ppid != cur => cur = ppid,
                    _ => break,
                }
            }
            found
        };

        if !in_job && !in_parent_chain {
            return Err("目标进程当前不属于指定会话的托管进程树，拒绝终止".into());
        }

        // 3. Collect and open handles for verified live descendants of `target_pid`
        //    (created at or after `expected_birth`, and inside the same job if known).
        let mut descendants: Vec<OwnedHandle> = Vec::new();
        for p in &procs {
            if p.pid == target_pid || p.pid == root_pid {
                continue;
            }
            if let Some(ref set) = job_set
                && !set.contains(&p.pid)
            {
                continue;
            }
            let mut cur = p.pid;
            let mut visited = std::collections::HashSet::new();
            let mut is_desc = false;
            while visited.insert(cur) {
                match parents.get(&cur) {
                    Some(&ppid) if ppid == target_pid => {
                        is_desc = true;
                        break;
                    }
                    Some(&ppid) if ppid == root_pid || ppid == 0 || ppid == cur => break,
                    Some(&ppid) => cur = ppid,
                    None => break,
                }
            }
            if !is_desc {
                continue;
            }
            let child_h = unsafe {
                OpenProcess(
                    PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                    0,
                    p.pid,
                )
            };
            if child_h.is_null() {
                continue;
            }
            let child_guard = OwnedHandle(child_h);
            if read_birth_from_handle(child_guard.0).is_some_and(|b| b >= expected_birth) {
                descendants.push(child_guard);
            }
        }

        // 4. Terminate verified descendants first, then the verified target handle.
        for child in &descendants {
            unsafe {
                let _ = TerminateProcess(child.0, 1);
            }
        }
        let ok = unsafe { TerminateProcess(target_guard.0, 1) != 0 };
        if ok || read_birth_from_handle(target_guard.0).is_none() {
            Ok(())
        } else {
            Err(format!("终止进程 {target_pid} 失败"))
        }
    }
    pub fn processes() -> Result<Vec<Process>, String> {
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Err("无法读取系统进程列表".into());
            }
            let mut entry: PROCESSENTRY32W = zeroed();
            entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            let mut ok = Process32FirstW(snapshot, &mut entry);
            let mut result = Vec::new();
            while ok != 0 {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|c| *c == 0)
                    .unwrap_or(entry.szExeFile.len());
                result.push(Process {
                    pid: entry.th32ProcessID,
                    parent: entry.th32ParentProcessID,
                    name: String::from_utf16_lossy(&entry.szExeFile[..len]),
                    metrics: None,
                });
                ok = Process32NextW(snapshot, &mut entry);
            }
            CloseHandle(snapshot);
            Ok(result)
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn retains_only_recent_bounded_samples_and_exit_records() {
        let mut state = State::default();
        state.exited.push_back(ExitedAgent {
            handle: 1,
            pid: 2,
            observed_at: 1,
        });
        for index in 0..=450 {
            state.record(index * 2000, Vec::new(), None);
        }
        assert_eq!(state.history.len(), 450);
        assert_eq!(state.history.front().unwrap().at, 2000);
        assert_eq!(state.exited.len(), 1);
        state.record(900_002, Vec::new(), None);
        assert!(state.exited.is_empty());
    }
    fn process(pid: u32, parent: u32, birth: u64, cpu: u64, memory: u64) -> platform::Process {
        platform::Process {
            pid,
            parent,
            name: format!("p{pid}"),
            metrics: Some(platform::Metrics {
                birth: Some(birth),
                cpu: Some(cpu),
                memory: Some(memory),
                handles: Some(50),
            }),
        }
    }
    #[test]
    fn assigns_agent_descendants_once_and_rejects_reused_root_pid() {
        let main = std::process::id();
        let root = u32::MAX - 1;
        let child = u32::MAX - 2;
        let processes = vec![
            process(main, 0, 1, 10, 100),
            process(root, main, 2, 10, 200),
            process(child, root, 3, 10, 300),
        ];
        let at = Instant::now();
        let mut next = HashMap::new();
        let mut agents = HashMap::from([(7, (root, Some(2), None))]);
        let groups = collect_groups(
            &processes,
            &agents,
            &HashMap::new(),
            &Default::default(),
            &HashMap::new(),
            &mut next,
            at,
        );
        let desktop = groups.iter().find(|g| g.id == "desktop").unwrap();
        let agent = groups.iter().find(|g| g.id == "agent:7").unwrap();
        assert_eq!(desktop.memory_bytes, Some(100));
        assert_eq!(agent.memory_bytes, Some(500));
        assert_eq!(agent.processes.len(), 2);
        assert!(agent.cpu_percent.is_none());
        let mut after = HashMap::new();
        let second = collect_groups(
            &processes,
            &agents,
            &HashMap::new(),
            &Default::default(),
            &next,
            &mut after,
            at + Duration::from_secs(2),
        );
        assert_eq!(
            second
                .iter()
                .find(|g| g.id == "agent:7")
                .unwrap()
                .cpu_percent,
            Some(0.0)
        );
        agents.insert(7, (root, Some(999), None));
        let reused = collect_groups(
            &processes,
            &agents,
            &HashMap::new(),
            &Default::default(),
            &next,
            &mut HashMap::new(),
            at + Duration::from_secs(2),
        );
        assert!(
            reused
                .iter()
                .find(|g| g.id == "agent:7")
                .unwrap()
                .incomplete
        );
        assert_eq!(
            reused
                .iter()
                .find(|g| g.id == "desktop")
                .unwrap()
                .memory_bytes,
            Some(100)
        );
        let orphan = vec![process(main, 0, 1, 10, 100), process(child, 0, 3, 10, 300)];
        let job_members = HashMap::from([(child, 7)]);
        let groups = collect_groups(
            &orphan,
            &agents,
            &job_members,
            &Default::default(),
            &next,
            &mut HashMap::new(),
            at + Duration::from_secs(2),
        );
        assert_eq!(
            groups
                .iter()
                .find(|g| g.id == "agent:7")
                .unwrap()
                .memory_bytes,
            Some(300)
        );
    }

    #[test]
    fn samples_a_real_windows_child_tree() {
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "ping -n 3 127.0.0.1 >nul"])
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let root = child.id();
        let birth = platform::read_metrics(root).and_then(|m| m.birth).unwrap();
        let job = crate::acp_process::assign_kill_on_close_job(root).expect("job assignment");
        let agents = HashMap::from([(8, (root, Some(birth), Some(job)))]);
        let deadline = Instant::now() + Duration::from_secs(3);
        let found = loop {
            let mut processes = platform::processes().unwrap();
            let members: HashMap<u32, u32> = platform::job_members(job)
                .unwrap()
                .into_iter()
                .map(|pid| (pid, 8))
                .collect();
            let parents: HashMap<u32, u32> = processes.iter().map(|p| (p.pid, p.parent)).collect();
            for p in &mut processes {
                let mut pid = p.pid;
                for _ in 0..32 {
                    if members.contains_key(&p.pid) || pid == root || pid == std::process::id() {
                        p.metrics = platform::read_metrics(p.pid);
                        break;
                    }
                    let Some(&parent) = parents.get(&pid) else {
                        break;
                    };
                    if parent == pid || parent == 0 {
                        break;
                    }
                    pid = parent;
                }
            }
            let groups = collect_groups(
                &processes,
                &agents,
                &members,
                &Default::default(),
                &HashMap::new(),
                &mut HashMap::new(),
                Instant::now(),
            );
            if let Some(group) = groups.iter().find(|g| g.id == "agent:8") {
                if group.processes.len() >= 2 && group.memory_bytes.is_some() {
                    break true;
                }
            }
            if Instant::now() >= deadline {
                break false;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let _ = child.wait();
        assert!(
            found,
            "agent and its child should appear in the same resource group"
        );
    }

    #[test]
    fn measures_snapshot_collection_cost() {
        let started = Instant::now();
        let processes = platform::processes().unwrap();
        let enumeration = started.elapsed();
        let metrics_start = Instant::now();
        for _ in 0..100 {
            assert!(platform::read_metrics(std::process::id()).is_some());
        }
        eprintln!(
            "processes={} enumeration_ms={:.3} self_metrics_mean_ms={:.3}",
            processes.len(),
            enumeration.as_secs_f64() * 1000.0,
            metrics_start.elapsed().as_secs_f64() * 10.0
        );
    }

    #[test]
    fn reads_cpu_time_from_a_busy_windows_process() {
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "$end=[DateTime]::UtcNow.AddSeconds(2); while ([DateTime]::UtcNow -lt $end) { $n=123*456 }"])
            .creation_flags(0x0800_0000)
            .spawn().unwrap();
        let before = platform::read_metrics(child.id())
            .and_then(|m| m.cpu)
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(4);
        let mut increased = false;
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
            if platform::read_metrics(child.id())
                .and_then(|m| m.cpu)
                .is_some_and(|value| value > before)
            {
                increased = true;
                break;
            }
        }
        let _ = child.wait();
        assert!(increased, "a busy process should accumulate CPU time");
    }
}

#[cfg(not(windows))]
mod platform {
    pub struct Metrics {
        pub birth: Option<u64>,
    }
    pub fn read_metrics(_pid: u32) -> Option<Metrics> {
        None
    }
}
