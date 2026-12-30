//! Phase 1 resource anomaly detection engine (Windows-only at runtime; pure logic unit-tested).
//!
//! Evaluates sampled ACP agent process groups against persistence-windowed rules:
//! - `handle_spike`: runaway file/kernel handle growth or excessive handle count
//! - `process_burst`: runaway child process spawning
//! - `memory_pressure`: sustained high memory consumption
//! - `idle_orphan_process`: processes started during a turn and still running long after it.
//!   Agent connections stay resident, so the agent itself and whatever it starts outside a
//!   turn (launcher chain, MCP servers) are expected to idle and never count.

use super::GroupSample;
use serde::Serialize;
use std::collections::{HashMap, HashSet};

pub const HANDLE_SPIKE_MIN_HANDLES: u64 = 10_000;
pub const HANDLE_SPIKE_RATE_PER_SEC: f64 = 1_000.0;
pub const HANDLE_SPIKE_ABS_HANDLES: u64 = 50_000;
pub const HANDLE_SPIKE_STREAK: u32 = 5; // 5 * 2s = 10s

pub const PROCESS_BURST_MIN_CHILDREN: usize = 32;
pub const PROCESS_BURST_STREAK: u32 = 5; // 10s

pub const MEMORY_PRESSURE_ABS_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GiB
pub const MEMORY_PRESSURE_HOST_LOW_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB when host avail < 15%
pub const MEMORY_PRESSURE_STREAK: u32 = 10; // 20s

pub const IDLE_ORPHAN_MIN_IDLE_MS: u64 = 15 * 60 * 1000; // 15 min
pub const IDLE_ORPHAN_MIN_MEM_BYTES: u64 = 200 * 1024 * 1024; // 200 MiB
pub const IDLE_ORPHAN_MIN_HANDLES: u64 = 2_000;
pub const IDLE_ORPHAN_STREAK: u32 = 3; // 6s

const RECOVERY_MISSES: u32 = 3; // 6s of clean samples clears an active anomaly

/// `(started_at, ended_at)` in Unix ms for the turns run on one agent handle.
#[derive(Clone, Debug, Default)]
pub struct HandleTurns {
    pub windows: Vec<(u64, Option<u64>)>,
}

impl HandleTurns {
    /// When the handle went idle; `None` while a turn is running or before the first one.
    fn idle_since(&self) -> Option<u64> {
        self.windows
            .iter()
            .map(|&(_, ended_at)| ended_at)
            .collect::<Option<Vec<_>>>()?
            .into_iter()
            .max()
    }

    fn contains(&self, at_ms: u64) -> bool {
        self.windows
            .iter()
            .any(|&(started_at, ended_at)| {
                at_ms >= started_at && ended_at.is_none_or(|end| at_ms <= end)
            })
    }
}

/// Windows FILETIME (100 ns since 1601) to Unix ms.
fn filetime_to_unix_ms(filetime: u64) -> u64 {
    (filetime / 10_000).saturating_sub(11_644_473_600_000)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPressure {
    pub total_handles: Option<u64>,
    pub memory_total_bytes: Option<u64>,
    pub memory_avail_bytes: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AnomalyKind {
    HandleSpike,
    ProcessBurst,
    MemoryPressure,
    IdleOrphanProcess,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnomalyProcessDetail {
    pub pid: u32,
    pub parent_pid: u32,
    pub birth: Option<String>,
    pub name: String,
    pub command_line: Option<String>,
    pub handle_count: Option<u32>,
    pub memory_bytes: Option<u64>,
    pub cpu_percent: Option<f64>,
    pub is_root: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceAnomaly {
    pub id: String,
    pub kind: AnomalyKind,
    pub handle: u32,
    pub root_pid: u32,
    pub primary_pid: u32,
    /// Exact decimal string of Windows FILETIME `u64` to avoid JS IEEE-754 precision loss.
    pub primary_birth: String,
    pub primary_name: String,
    pub command_line: Option<String>,
    pub handle_count: u64,
    pub handle_rate_per_sec: Option<f64>,
    pub memory_bytes: u64,
    pub child_count: usize,
    pub host_memory_total_bytes: Option<u64>,
    pub host_memory_avail_bytes: Option<u64>,
    pub host_handle_count: Option<u64>,
    pub duration_secs: u64,
    pub idle_secs: Option<u64>,
    pub killable: bool,
    pub processes: Vec<AnomalyProcessDetail>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AnomalySeverity {
    Warn,
    Danger,
}

impl AnomalyKind {
    pub fn severity(self) -> AnomalySeverity {
        match self {
            AnomalyKind::HandleSpike | AnomalyKind::ProcessBurst => AnomalySeverity::Danger,
            AnomalyKind::MemoryPressure | AnomalyKind::IdleOrphanProcess => AnomalySeverity::Warn,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceOverview {
    pub agent_count: usize,
    pub process_count: usize,
    pub total_handles: u64,
    pub total_memory_bytes: u64,
    pub desktop_memory_bytes: Option<u64>,
    pub desktop_handles: Option<u64>,
    pub host: HostPressure,
}

pub fn summarize_overview(groups: &[GroupSample], host: HostPressure) -> ResourceOverview {
    let mut overview = ResourceOverview {
        host,
        ..Default::default()
    };
    for group in groups {
        if group.handle.is_some() {
            overview.agent_count += 1;
            overview.process_count += group.processes.len();
            overview.total_handles = overview
                .total_handles
                .saturating_add(group.handle_count.unwrap_or(0));
            overview.total_memory_bytes = overview
                .total_memory_bytes
                .saturating_add(group.memory_bytes.unwrap_or(0));
        } else if group.id == "desktop" {
            overview.desktop_memory_bytes = group.memory_bytes;
            overview.desktop_handles = group.handle_count;
        }
    }
    overview
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnomalySummary {
    pub supported: bool,
    pub count: usize,
    pub severity: Option<AnomalySeverity>,
    pub revision: u64,
}

#[derive(Clone, Debug)]
struct Streak {
    first_seen_at: u64,
    hits: u32,
    misses: u32,
    confirmed: bool,
}

#[derive(Default)]
pub struct AnomalyDetector {
    streaks: HashMap<(AnomalyKind, u32), Streak>,
    prev_handles: HashMap<u32, (u64, u64)>, // handle -> (at_ms, total_handles)
    ignored: HashSet<(u32, u64)>,           // (pid, birth)
    turn_born: HashSet<(u32, u64)>,         // (pid, birth) started during a turn
    active: Vec<ResourceAnomaly>,
    revision: u64,
}

impl AnomalyDetector {
    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn active(&self) -> &[ResourceAnomaly] {
        &self.active
    }

    pub fn summary(&self, supported: bool) -> AnomalySummary {
        let severity = if self
            .active
            .iter()
            .any(|item| item.kind.severity() == AnomalySeverity::Danger)
        {
            Some(AnomalySeverity::Danger)
        } else if !self.active.is_empty() {
            Some(AnomalySeverity::Warn)
        } else {
            None
        };
        AnomalySummary {
            supported,
            count: self.active.len(),
            severity,
            revision: self.revision,
        }
    }

    /// Ignore a specific process instance by `(pid, birth)`.
    /// Returns true if the active anomaly list changed.
    pub fn ignore(&mut self, pid: u32, birth: u64) -> bool {
        self.ignored.insert((pid, birth));
        let birth_str = birth.to_string();
        let before = self.active.len();
        self.active
            .retain(|item| !(item.primary_pid == pid && item.primary_birth == birth_str));
        if self.active.len() != before {
            self.revision = self.revision.saturating_add(1);
            true
        } else {
            false
        }
    }

    /// Evaluate the latest sampled groups. Returns `true` when the active anomaly
    /// set structurally changes (added, removed, or primary process changed).
    pub fn observe(
        &mut self,
        at_ms: u64,
        groups: &[GroupSample],
        host: HostPressure,
        cpu_cores: u32,
        handle_turns: &HashMap<u32, HandleTurns>,
    ) -> bool {
        // Prune ignore entries for processes that no longer exist.
        let live_keys: HashSet<(u32, u64)> = groups
            .iter()
            .flat_map(|g| g.processes.iter())
            .filter_map(|p| p.birth.map(|b| (p.pid, b)))
            .collect();
        if !live_keys.is_empty() {
            self.ignored.retain(|key| live_keys.contains(key));
            self.turn_born.retain(|key| live_keys.contains(key));
        }

        let live_handles: HashSet<u32> = groups.iter().filter_map(|g| g.handle).collect();
        self.prev_handles.retain(|h, _| live_handles.contains(h));
        self.streaks.retain(|(_, h), _| live_handles.contains(h));

        let burst_limit = PROCESS_BURST_MIN_CHILDREN.max(((cpu_cores.max(1) as f64) * 2.5) as usize);
        let host_mem_low = match (host.memory_total_bytes, host.memory_avail_bytes) {
            (Some(total), Some(avail)) if total > 0 => (avail as f64 / total as f64) < 0.15,
            _ => false,
        };

        let mut next_active = Vec::new();

        for group in groups {
            let Some(handle) = group.handle else {
                continue;
            };
            if group.processes.is_empty() {
                continue;
            }

            let group_handles: u64 = group.handle_count.unwrap_or(0);
            let group_mem: u64 = group.memory_bytes.unwrap_or(0);
            let non_root: Vec<_> = group
                .processes
                .iter()
                .filter(|p| p.pid != group.root_pid)
                .collect();
            let child_count = non_root.len();

            // Compute handle growth rate (handles/sec) from previous sample.
            let handle_rate = self.prev_handles.get(&handle).and_then(|&(prev_at, prev_h)| {
                let dt_ms = at_ms.saturating_sub(prev_at);
                if dt_ms == 0 {
                    return None;
                }
                let diff = group_handles as f64 - prev_h as f64;
                Some((diff / (dt_ms as f64 / 1000.0)).max(0.0))
            });
            self.prev_handles.insert(handle, (at_ms, group_handles));

            // 1. handle_spike: evaluate top contributor across the ENTIRE group (including root).
            let handle_triggered = group_handles > HANDLE_SPIKE_ABS_HANDLES
                || (group_handles > HANDLE_SPIKE_MIN_HANDLES
                    && handle_rate.is_some_and(|r| r >= HANDLE_SPIKE_RATE_PER_SEC));
            if let Some(duration_secs) = self.update_streak(
                (AnomalyKind::HandleSpike, handle),
                handle_triggered,
                HANDLE_SPIKE_STREAK,
                at_ms,
            ) {
                let primary = pick_top_contributor(&group.processes, |p| {
                    p.handle_count.unwrap_or(0) as u64
                });
                let primary_handles = primary.handle_count.unwrap_or(0) as u64;
                let killable = primary.pid != group.root_pid
                    && primary.birth.is_some()
                    && (primary_handles >= HANDLE_SPIKE_MIN_HANDLES
                        || (group_handles > 0 && primary_handles * 2 >= group_handles));
                if let Some(anomaly) = build_anomaly(
                    AnomalyKind::HandleSpike,
                    group,
                    handle,
                    primary,
                    group_handles,
                    handle_rate,
                    group_mem,
                    child_count,
                    host,
                    duration_secs,
                    None,
                    killable,
                    &self.ignored,
                ) {
                    next_active.push(anomaly);
                }
            }

            // 2. process_burst: killable only if a single non-root parent owns >= 50% of children.
            let burst_triggered = child_count > burst_limit;
            if let Some(duration_secs) = self.update_streak(
                (AnomalyKind::ProcessBurst, handle),
                burst_triggered,
                PROCESS_BURST_STREAK,
                at_ms,
            ) {
                let (primary, killable) = pick_burst_culprit(group, &non_root);
                if let Some(anomaly) = build_anomaly(
                    AnomalyKind::ProcessBurst,
                    group,
                    handle,
                    primary,
                    group_handles,
                    handle_rate,
                    group_mem,
                    child_count,
                    host,
                    duration_secs,
                    None,
                    killable,
                    &self.ignored,
                ) {
                    next_active.push(anomaly);
                }
            }

            // 3. memory_pressure: evaluate top contributor across the ENTIRE group (including root).
            let mem_triggered = group_mem > MEMORY_PRESSURE_ABS_BYTES
                || (host_mem_low && group_mem > MEMORY_PRESSURE_HOST_LOW_BYTES);
            if let Some(duration_secs) = self.update_streak(
                (AnomalyKind::MemoryPressure, handle),
                mem_triggered,
                MEMORY_PRESSURE_STREAK,
                at_ms,
            ) {
                let primary = pick_top_contributor(&group.processes, |p| {
                    p.memory_bytes.unwrap_or(0)
                });
                let primary_mem = primary.memory_bytes.unwrap_or(0);
                let killable = primary.pid != group.root_pid
                    && primary.birth.is_some()
                    && (primary_mem >= MEMORY_PRESSURE_HOST_LOW_BYTES
                        || (group_mem > 0 && primary_mem * 2 >= group_mem));
                if let Some(anomaly) = build_anomaly(
                    AnomalyKind::MemoryPressure,
                    group,
                    handle,
                    primary,
                    group_handles,
                    handle_rate,
                    group_mem,
                    child_count,
                    host,
                    duration_secs,
                    None,
                    killable,
                    &self.ignored,
                ) {
                    next_active.push(anomaly);
                }
            }

            // 4. idle_orphan_process: strictly per-handle turn idle state.
            // Only the latest turn of each session is kept, so remember its processes here.
            let turns = handle_turns.get(&handle);
            if let Some(turns) = turns {
                for process in &non_root {
                    if let Some(birth) = process.birth
                        && turns.contains(filetime_to_unix_ms(birth))
                    {
                        self.turn_born.insert((process.pid, birth));
                    }
                }
            }
            let leftovers: Vec<_> = non_root
                .iter()
                .copied()
                .filter(|p| p.birth.is_some_and(|birth| self.turn_born.contains(&(p.pid, birth))))
                .collect();
            let idle_ms = turns
                .and_then(HandleTurns::idle_since)
                .map(|ended_at| at_ms.saturating_sub(ended_at));
            let heavy_orphan = idle_ms
                .filter(|&ms| ms >= IDLE_ORPHAN_MIN_IDLE_MS)
                .and_then(|ms| {
                    leftovers
                        .iter()
                        .copied()
                        .filter(|p| {
                            p.memory_bytes.unwrap_or(0) >= IDLE_ORPHAN_MIN_MEM_BYTES
                                || (p.handle_count.unwrap_or(0) as u64) >= IDLE_ORPHAN_MIN_HANDLES
                        })
                        .max_by_key(|p| p.memory_bytes.unwrap_or(0))
                        .map(|p| (p, ms / 1000))
                });
            if let Some(duration_secs) = self.update_streak(
                (AnomalyKind::IdleOrphanProcess, handle),
                heavy_orphan.is_some(),
                IDLE_ORPHAN_STREAK,
                at_ms,
            ) {
                if let Some((primary, idle_secs)) = heavy_orphan {
                    let orphan_mem: u64 = leftovers
                        .iter()
                        .map(|p| p.memory_bytes.unwrap_or(0))
                        .sum();
                    let killable = primary.pid != group.root_pid && primary.birth.is_some();
                    if let Some(anomaly) = build_anomaly(
                        AnomalyKind::IdleOrphanProcess,
                        group,
                        handle,
                        primary,
                        group_handles,
                        None,
                        orphan_mem,
                        leftovers.len(),
                        host,
                        duration_secs,
                        Some(idle_secs),
                        killable,
                        &self.ignored,
                    ) {
                        next_active.push(anomaly);
                    }
                }
            }
        }

        // Sort by severity (AnomalyKind declaration order), then by handle_count/memory desc.
        next_active.sort_by(|a, b| {
            a.kind
                .cmp(&b.kind)
                .then_with(|| b.handle_count.cmp(&a.handle_count))
                .then_with(|| b.memory_bytes.cmp(&a.memory_bytes))
        });

        let old_ids: Vec<&str> = self.active.iter().map(|a| a.id.as_str()).collect();
        let new_ids: Vec<&str> = next_active.iter().map(|a| a.id.as_str()).collect();
        let changed = old_ids != new_ids;
        self.active = next_active;
        if changed {
            self.revision = self.revision.saturating_add(1);
        }
        changed
    }

    fn update_streak(
        &mut self,
        key: (AnomalyKind, u32),
        triggered: bool,
        required_hits: u32,
        at_ms: u64,
    ) -> Option<u64> {
        if triggered {
            let entry = self.streaks.entry(key).or_insert(Streak {
                first_seen_at: at_ms,
                hits: 0,
                misses: 0,
                confirmed: false,
            });
            entry.hits = entry.hits.saturating_add(1);
            entry.misses = 0;
            if entry.hits >= required_hits {
                entry.confirmed = true;
            }
            if entry.confirmed {
                return Some(at_ms.saturating_sub(entry.first_seen_at) / 1000);
            }
            None
        } else {
            let remove = if let Some(entry) = self.streaks.get_mut(&key) {
                if !entry.confirmed {
                    true
                } else {
                    entry.misses = entry.misses.saturating_add(1);
                    entry.misses >= RECOVERY_MISSES
                }
            } else {
                false
            };
            if remove {
                self.streaks.remove(&key);
                return None;
            }
            self.streaks
                .get(&key)
                .filter(|e| e.confirmed)
                .map(|e| at_ms.saturating_sub(e.first_seen_at) / 1000)
        }
    }
}

fn pick_top_contributor<'a, F>(
    all: &'a [super::ProcessSample],
    score: F,
) -> &'a super::ProcessSample
where
    F: Fn(&super::ProcessSample) -> u64,
{
    all.iter().max_by_key(|p| score(p)).expect("non-empty group")
}

/// For `process_burst`, only attribute a non-root process as killable when a single
/// non-root parent directly spawned at least half of the children; otherwise treat as
/// a group-level anomaly attributed to `root_pid` with `killable = false`.
fn pick_burst_culprit<'a>(
    group: &'a GroupSample,
    non_root: &[&'a super::ProcessSample],
) -> (&'a super::ProcessSample, bool) {
    let mut children_by_parent: HashMap<u32, usize> = HashMap::new();
    for p in non_root {
        *children_by_parent.entry(p.parent_pid).or_insert(0) += 1;
    }
    if let Some((&parent_pid, &count)) = children_by_parent
        .iter()
        .filter(|&(&ppid, _)| ppid != group.root_pid)
        .max_by_key(|(_, count)| *count)
        && count * 2 >= non_root.len()
        && let Some(&culprit) = non_root.iter().find(|p| p.pid == parent_pid)
    {
        return (culprit, culprit.birth.is_some());
    }
    let root = group
        .processes
        .iter()
        .find(|p| p.pid == group.root_pid)
        .unwrap_or(&group.processes[0]);
    (root, false)
}

#[allow(clippy::too_many_arguments)]
fn build_anomaly(
    kind: AnomalyKind,
    group: &GroupSample,
    handle: u32,
    primary: &super::ProcessSample,
    handle_count: u64,
    handle_rate_per_sec: Option<f64>,
    memory_bytes: u64,
    child_count: usize,
    host: HostPressure,
    duration_secs: u64,
    idle_secs: Option<u64>,
    killable: bool,
    ignored: &HashSet<(u32, u64)>,
) -> Option<ResourceAnomaly> {
    let primary_birth = primary.birth.unwrap_or(0);
    if ignored.contains(&(primary.pid, primary_birth)) {
        return None;
    }

    let mut processes: Vec<AnomalyProcessDetail> = group
        .processes
        .iter()
        .map(|p| AnomalyProcessDetail {
            pid: p.pid,
            parent_pid: p.parent_pid,
            birth: p.birth.map(|b| b.to_string()),
            name: p.name.clone(),
            command_line: None,
            handle_count: p.handle_count,
            memory_bytes: p.memory_bytes,
            cpu_percent: p.cpu_percent,
            is_root: p.pid == group.root_pid,
        })
        .collect();

    processes.sort_by(|a, b| match kind {
        AnomalyKind::HandleSpike => b
            .handle_count
            .unwrap_or(0)
            .cmp(&a.handle_count.unwrap_or(0)),
        _ => b
            .memory_bytes
            .unwrap_or(0)
            .cmp(&a.memory_bytes.unwrap_or(0)),
    });
    processes.truncate(8);

    let kind_slug = match kind {
        AnomalyKind::HandleSpike => "handle_spike",
        AnomalyKind::ProcessBurst => "process_burst",
        AnomalyKind::MemoryPressure => "memory_pressure",
        AnomalyKind::IdleOrphanProcess => "idle_orphan_process",
    };

    Some(ResourceAnomaly {
        id: format!("{kind_slug}:{handle}:{}", primary.pid),
        kind,
        handle,
        root_pid: group.root_pid,
        primary_pid: primary.pid,
        primary_birth: primary_birth.to_string(),
        primary_name: primary.name.clone(),
        command_line: None,
        handle_count,
        handle_rate_per_sec,
        memory_bytes,
        child_count,
        host_memory_total_bytes: host.memory_total_bytes,
        host_memory_avail_bytes: host.memory_avail_bytes,
        host_handle_count: host.total_handles,
        duration_secs,
        idle_secs,
        killable,
        processes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::resource_monitor::ProcessSample;

    fn sample_proc_with_birth(
        pid: u32,
        parent_pid: u32,
        birth: u64,
        name: &str,
        handles: u32,
        mem: u64,
    ) -> ProcessSample {
        ProcessSample {
            pid,
            parent_pid,
            birth: Some(birth),
            name: name.to_string(),
            cpu_percent: Some(1.0),
            memory_bytes: Some(mem),
            handle_count: Some(handles),
        }
    }

    fn sample_proc(
        pid: u32,
        parent_pid: u32,
        name: &str,
        handles: u32,
        mem: u64,
    ) -> ProcessSample {
        sample_proc_with_birth(pid, parent_pid, 1000 + pid as u64, name, handles, mem)
    }

    fn sample_group(handle: u32, root_pid: u32, procs: Vec<ProcessSample>) -> GroupSample {
        let mem: u64 = procs.iter().filter_map(|p| p.memory_bytes).sum();
        let handles: u64 = procs
            .iter()
            .filter_map(|p| p.handle_count.map(|h| h as u64))
            .sum();
        GroupSample {
            id: format!("agent:{handle}"),
            handle: Some(handle),
            root_pid,
            cpu_percent: Some(5.0),
            memory_bytes: Some(mem),
            handle_count: Some(handles),
            incomplete: false,
            processes: procs,
        }
    }

    #[test]
    fn detects_handle_spike_after_persistence_and_clears_on_recovery() {
        let mut detector = AnomalyDetector::default();
        let host = HostPressure {
            total_handles: Some(200_000),
            memory_total_bytes: Some(16 * 1024 * 1024 * 1024),
            memory_avail_bytes: Some(8 * 1024 * 1024 * 1024),
        };
        let turns = HashMap::new();

        // 4 ticks (< 5 required) should NOT trigger yet.
        for i in 0..4u64 {
            let group = sample_group(
                1,
                100,
                vec![
                    sample_proc(100, 1, "acp-host.exe", 120, 50_000_000),
                    sample_proc(200, 100, "find.exe", 60_000, 80_000_000),
                ],
            );
            detector.observe(i * 2_000, &[group], host, 8, &turns);
            assert!(detector.active().is_empty());
        }

        // 5th tick confirms handle_spike and attributes primary_pid to find.exe (200).
        let group = sample_group(
            1,
            100,
            vec![
                sample_proc(100, 1, "acp-host.exe", 120, 50_000_000),
                sample_proc(200, 100, "find.exe", 60_000, 80_000_000),
            ],
        );
        assert!(detector.observe(8_000, &[group], host, 8, &turns));
        assert_eq!(detector.active().len(), 1);
        assert_eq!(detector.active()[0].kind, AnomalyKind::HandleSpike);
        assert_eq!(detector.active()[0].primary_pid, 200);
        assert!(detector.active()[0].killable);

        // 3 clean ticks clear it silently.
        let clean = sample_group(
            1,
            100,
            vec![sample_proc(100, 1, "acp-host.exe", 120, 50_000_000)],
        );
        detector.observe(10_000, std::slice::from_ref(&clean), host, 8, &turns);
        detector.observe(12_000, std::slice::from_ref(&clean), host, 8, &turns);
        assert_eq!(detector.active().len(), 1);
        assert!(detector.observe(14_000, &[clean], host, 8, &turns));
        assert!(detector.active().is_empty());
    }

    #[test]
    fn ignore_preserves_full_64bit_filetime_and_matches_exact_instance() {
        let mut detector = AnomalyDetector::default();
        let host = HostPressure::default();
        let turns = HashMap::new();
        // Real Windows FILETIME exceeding JS Number.MAX_SAFE_INTEGER (9_007_199_254_740_991).
        let real_birth: u64 = 134_409_763_226_417_369;
        let group = sample_group(
            1,
            100,
            vec![
                sample_proc(100, 1, "acp-host.exe", 100, 50_000_000),
                sample_proc_with_birth(200, 100, real_birth, "find.exe", 60_000, 80_000_000),
            ],
        );
        for i in 0..5u64 {
            detector.observe(i * 2_000, std::slice::from_ref(&group), host, 8, &turns);
        }
        assert_eq!(detector.active().len(), 1);
        assert_eq!(detector.active()[0].primary_birth, "134409763226417369");
        let parsed: u64 = detector.active()[0].primary_birth.parse().unwrap();
        assert_eq!(parsed, real_birth);
        assert!(detector.ignore(200, parsed));
        assert!(detector.active().is_empty());

        // Same process stays suppressed on subsequent ticks.
        detector.observe(12_000, &[group], host, 8, &turns);
        assert!(detector.active().is_empty());

        // A brand new runaway child PID in the same session IS detected.
        let new_group = sample_group(
            1,
            100,
            vec![
                sample_proc(100, 1, "acp-host.exe", 100, 50_000_000),
                sample_proc(201, 100, "find.exe", 60_000, 80_000_000),
            ],
        );
        assert!(detector.observe(14_000, &[new_group], host, 8, &turns));
        assert_eq!(detector.active().len(), 1);
        assert_eq!(detector.active()[0].primary_pid, 201);
    }

    #[test]
    fn root_caused_memory_pressure_does_not_target_innocent_child() {
        let mut detector = AnomalyDetector::default();
        let host = HostPressure::default();
        let turns = HashMap::new();
        let group = sample_group(
            1,
            100,
            vec![
                sample_proc(100, 1, "acp-host.exe", 200, 5 * 1024 * 1024 * 1024),
                sample_proc(200, 100, "helper.exe", 30, 10 * 1024 * 1024),
            ],
        );
        for i in 0..MEMORY_PRESSURE_STREAK as u64 {
            detector.observe(i * 2_000, std::slice::from_ref(&group), host, 8, &turns);
        }
        assert_eq!(detector.active().len(), 1);
        let item = &detector.active()[0];
        assert_eq!(item.kind, AnomalyKind::MemoryPressure);
        assert_eq!(item.primary_pid, 100);
        assert!(!item.killable);
    }

    fn filetime(unix_ms: u64) -> u64 {
        (unix_ms + 11_644_473_600_000) * 10_000
    }

    fn turns(started_at: u64, ended_at: Option<u64>) -> HandleTurns {
        HandleTurns {
            windows: vec![(started_at, ended_at)],
        }
    }

    const STARTED: u64 = 1_700_000_000_000;
    const ENDED: u64 = STARTED + 60_000;
    const LATER: u64 = ENDED + 16 * 60 * 1000;
    const HEAVY: u64 = 350 * 1024 * 1024;

    fn agent_group(handle: u32, extra: Vec<ProcessSample>) -> GroupSample {
        let root = handle * 100;
        let before = filetime(STARTED - 30_000);
        let mut processes = vec![
            sample_proc_with_birth(root, 1, before, "cmd.exe", 100, 5_000_000),
            sample_proc_with_birth(root + 1, root, before, "opencode.exe", 4_000, HEAVY * 2),
            sample_proc_with_birth(root + 2, root + 1, before, "node.exe", 400, HEAVY),
        ];
        processes.extend(extra);
        sample_group(handle, root, processes)
    }

    fn observe_idle(detector: &mut AnomalyDetector, groups: &[GroupSample], turns: &HashMap<u32, HandleTurns>) {
        for i in 0..IDLE_ORPHAN_STREAK as u64 {
            detector.observe(LATER + i * 2_000, groups, HostPressure::default(), 8, turns);
        }
    }

    #[test]
    fn resident_agent_connection_never_counts_as_leftover() {
        let mut detector = AnomalyDetector::default();
        let turns = HashMap::from([(1u32, turns(STARTED, Some(ENDED)))]);
        // Launcher chain and MCP servers from before the turn, plus one started after it.
        let late = sample_proc_with_birth(150, 101, filetime(ENDED + 5_000), "node.exe", 400, HEAVY);
        observe_idle(&mut detector, &[agent_group(1, vec![late])], &turns);
        assert!(detector.active().is_empty());
    }

    #[test]
    fn process_left_by_an_earlier_turn_is_flagged_per_handle() {
        let mut detector = AnomalyDetector::default();
        let left = |handle: u32| {
            sample_proc_with_birth(
                handle * 100 + 50,
                handle * 100 + 1,
                filetime(STARTED + 10_000),
                "node.exe",
                400,
                HEAVY,
            )
        };
        let groups = [agent_group(1, vec![left(1)]), agent_group(2, vec![left(2)])];
        let running = HashMap::from([
            (1u32, turns(STARTED, None)),
            (2u32, turns(STARTED, None)),
        ]);
        detector.observe(STARTED + 12_000, &groups, HostPressure::default(), 8, &running);

        // Handle 1 ran a second turn since, which replaced the window the process started in.
        let later = HashMap::from([
            (1u32, turns(ENDED - 10_000, Some(ENDED))),
            (2u32, turns(STARTED, None)),
        ]);
        observe_idle(&mut detector, &groups, &later);
        assert_eq!(detector.active().len(), 1);
        let item = &detector.active()[0];
        assert_eq!(item.kind, AnomalyKind::IdleOrphanProcess);
        assert_eq!((item.handle, item.primary_pid), (1, 150));
        assert_eq!((item.child_count, item.memory_bytes), (1, HEAVY));
    }
}
