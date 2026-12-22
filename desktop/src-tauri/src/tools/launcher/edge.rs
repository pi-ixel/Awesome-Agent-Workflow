//! Windows 贴边触发、多显示器共享接缝停靠、悬停防误收起与隐身边缘锚点提示。

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, PhysicalPosition, PhysicalSize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Left,
    #[default]
    Right,
    Top,
    Bottom,
}

impl Side {
    pub(super) fn is_horizontal(self) -> bool {
        matches!(self, Self::Top | Self::Bottom)
    }

    fn along<T>(self, x: T, y: T) -> T {
        if self.is_horizontal() { x } else { y }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Appearance {
    #[default]
    Auto,
    Light,
    Warm,
    Dark,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preference {
    pub enabled: bool,
    pub delay_ms: u64,
    pub side: Side,
    pub position: i32,
    pub trigger_span: i32,
    pub follow_cursor: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monitor: Option<String>,
    pub appearance: Appearance,
    pub opacity: u8,
    pub cue: bool,
}

impl Default for Preference {
    fn default() -> Self {
        Self {
            enabled: false,
            delay_ms: 350,
            side: Side::Right,
            position: 50,
            trigger_span: 20,
            follow_cursor: false,
            monitor: None,
            appearance: Appearance::Auto,
            opacity: 88,
            cue: true,
        }
    }
}

impl Preference {
    pub fn normalized(self) -> Self {
        let monitor = self
            .monitor
            .map(|item| item.trim().to_owned())
            .filter(|item| !item.is_empty() && item != "auto");
        Self {
            delay_ms: self.delay_ms.min(1000),
            position: self.position.clamp(0, 100),
            trigger_span: self.trigger_span.clamp(5, 100),
            monitor,
            opacity: self.opacity.clamp(20, 100),
            ..self
        }
    }
}

#[cfg(not(windows))]
pub(super) fn describe_monitors(_app: &AppHandle) -> Vec<Value> {
    Vec::new()
}

#[cfg(windows)]
use tauri::{Manager, Monitor};

#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{POINT, RECT},
    UI::WindowsAndMessaging::{
        GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetShellWindow, GetWindowRect,
        IsWindowVisible, SetWindowPos, ShowWindow, GUITHREADINFO, GUI_INMENUMODE, GUI_INMOVESIZE,
        HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE,
    },
};

#[cfg(windows)]
use super::{LauncherState, EDGE_LABEL};

#[cfg(windows)]
const VERTICAL_WINDOW_CROSS: f64 = 248.0;
#[cfg(windows)]
const HORIZONTAL_WINDOW_CROSS: f64 = 128.0;
#[cfg(windows)]
const DOCK_BAR_LOGICAL_CROSS: f64 = 84.0;
#[cfg(windows)]
const OUTER_TRIGGER_BAND: f64 = 3.0;
#[cfg(windows)]
const SEAM_TRIGGER_BAND: f64 = 8.0;
#[cfg(windows)]
const SEAM_STRADDLE_BAND: f64 = 6.0;

#[cfg(windows)]
#[derive(Clone, Debug, PartialEq)]
struct ScreenSpec {
    id: String,
    screen_position: PhysicalPosition<i32>,
    screen_size: PhysicalSize<u32>,
    work_position: PhysicalPosition<i32>,
    work_size: PhysicalSize<u32>,
    scale: f64,
}

impl Preference {
    pub(super) fn trigger_length(&self, work: PhysicalSize<u32>) -> u32 {
        let axis = self.side.along(work.width, work.height);
        ((f64::from(axis) * f64::from(self.trigger_span) / 100.0).round() as u32).max(1)
    }

    // 感应区、提示条和窗口共用同一锚点。靠近角落时平移整个区间，保留原长度。
    fn start_along_edge(
        &self,
        origin: PhysicalPosition<i32>,
        work: PhysicalSize<u32>,
        length: u32,
        cursor: Option<(i32, i32)>,
    ) -> i32 {
        let start = self.side.along(origin.x, origin.y);
        let axis = self.side.along(work.width, work.height);
        let center = match cursor {
            Some((x, y)) if self.follow_cursor => f64::from(self.side.along(x, y) - start),
            _ => f64::from(axis) * f64::from(self.position) / 100.0,
        };
        let offset = (center - f64::from(length) / 2.0).floor() as i32;
        start + offset.clamp(0, axis.saturating_sub(length) as i32)
    }

    pub(super) fn place(
        &self,
        origin: PhysicalPosition<i32>,
        work: PhysicalSize<u32>,
        outer: PhysicalSize<u32>,
        cursor: Option<(i32, i32)>,
    ) -> PhysicalPosition<i32> {
        let length = self.side.along(outer.width, outer.height);
        let start = self.start_along_edge(origin, work, length, cursor);
        let right = origin.x + work.width.saturating_sub(outer.width) as i32;
        let bottom = origin.y + work.height.saturating_sub(outer.height) as i32;
        match self.side {
            Side::Left => PhysicalPosition::new(origin.x, start),
            Side::Right => PhysicalPosition::new(right, start),
            Side::Top => PhysicalPosition::new(start, origin.y),
            Side::Bottom => PhysicalPosition::new(start, bottom),
        }
    }
}

#[cfg(windows)]
fn monitor_id(monitor: &Monitor) -> String {
    monitor
        .name()
        .map(|name| name.trim())
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            let pos = monitor.position();
            format!("{},{}", pos.x, pos.y)
        })
}

#[cfg(windows)]
fn screen_specs_of(monitors: &[Monitor]) -> Vec<ScreenSpec> {
    monitors
        .iter()
        .map(|monitor| {
            let area = monitor.work_area();
            ScreenSpec {
                id: monitor_id(monitor),
                screen_position: *monitor.position(),
                screen_size: *monitor.size(),
                work_position: area.position,
                work_size: area.size,
                scale: monitor.scale_factor(),
            }
        })
        .collect()
}

#[cfg(windows)]
fn describe_screen_specs(screens: &[ScreenSpec]) -> Vec<Value> {
    if screens.is_empty() {
        return Vec::new();
    }
    let mut order: Vec<usize> = (0..screens.len()).collect();
    order.sort_by_key(|&idx| {
        let pos = screens[idx].screen_position;
        (pos.x, pos.y)
    });
    if order.len() == 1 {
        let only = &screens[order[0]];
        return vec![json!({ "id": only.id, "label": "主屏幕" })];
    }
    if order.len() == 2 {
        let first = &screens[order[0]];
        let second = &screens[order[1]];
        let dx = (second.screen_position.x + second.screen_size.width as i32 / 2)
            - (first.screen_position.x + first.screen_size.width as i32 / 2);
        let dy = (second.screen_position.y + second.screen_size.height as i32 / 2)
            - (first.screen_position.y + first.screen_size.height as i32 / 2);
        let (first_label, second_label) = if dx.abs() >= dy.abs() {
            ("左屏", "右屏")
        } else {
            ("上屏", "下屏")
        };
        return vec![
            json!({ "id": first.id, "label": first_label }),
            json!({ "id": second.id, "label": second_label }),
        ];
    }
    order
        .into_iter()
        .enumerate()
        .map(|(rank, idx)| {
            json!({
                "id": screens[idx].id,
                "label": format!("屏幕 {}", rank + 1),
            })
        })
        .collect()
}

#[cfg(windows)]
pub(super) fn describe_monitors(app: &AppHandle) -> Vec<Value> {
    let Ok(monitors) = app.available_monitors() else {
        return Vec::new();
    };
    describe_screen_specs(&screen_specs_of(&monitors))
}

#[cfg(windows)]
fn has_adjacent_screen(
    screens: &[ScreenSpec],
    index: usize,
    side: Side,
    x: i32,
    y: i32,
) -> bool {
    let screen = &screens[index];
    let origin = screen.screen_position;
    let right = origin.x + screen.screen_size.width as i32;
    let bottom = origin.y + screen.screen_size.height as i32;
    let cx = x.clamp(origin.x, (right - 1).max(origin.x));
    let cy = y.clamp(origin.y, (bottom - 1).max(origin.y));
    let (outside_x, outside_y) = match side {
        Side::Left => (origin.x - 1, cy),
        Side::Right => (right, cy),
        Side::Top => (cx, origin.y - 1),
        Side::Bottom => (cx, bottom),
    };
    screens.iter().enumerate().any(|(other, candidate)| {
        other != index
            && contains(
                candidate.screen_position,
                candidate.screen_size,
                outside_x,
                outside_y,
            )
    })
}

/// 判断光标是否命中指定显示器的配置边缘（支持外边缘及双屏共享接缝边，如左屏 A 右侧与右屏 B 左侧）。
#[cfg(windows)]
fn matches_screen_edge(
    screens: &[ScreenSpec],
    index: usize,
    preference: &Preference,
    allow_straddle: bool,
    x: i32,
    y: i32,
) -> bool {
    let screen = &screens[index];
    let side = preference.side;
    let origin = screen.screen_position;
    let right = origin.x + screen.screen_size.width as i32;
    let bottom = origin.y + screen.screen_size.height as i32;
    if side.is_horizontal() {
        if x < origin.x || x >= right {
            return false;
        }
    } else if y < origin.y || y >= bottom {
        return false;
    }
    // 局部感应以工作区为准；整边仍可从任务栏两端、双屏接缝等所有物理边缘触发。
    if preference.trigger_span < 100 {
        let length = preference.trigger_length(screen.work_size);
        let start = preference.start_along_edge(
            screen.work_position,
            screen.work_size,
            length,
            None,
        );
        if !(start..start + length as i32).contains(&side.along(x, y)) {
            return false;
        }
    }
    let seam = has_adjacent_screen(screens, index, side, x, y);
    let inward = if seam {
        (SEAM_TRIGGER_BAND * screen.scale).ceil() as i32
    } else {
        (OUTER_TRIGGER_BAND * screen.scale).ceil() as i32
    }
    .max(1);
    let outward = if seam && allow_straddle {
        (SEAM_STRADDLE_BAND * screen.scale).ceil() as i32
    } else {
        0
    };
    match side {
        Side::Left => x >= origin.x - outward && x < origin.x + inward,
        Side::Right => x >= right - inward && x < right + outward,
        Side::Top => y >= origin.y - outward && y < origin.y + inward,
        Side::Bottom => y >= bottom - inward && y < bottom + outward,
    }
}

#[cfg(windows)]
fn resolve_pinned_index(screens: &[ScreenSpec], monitor_pref: Option<&str>) -> Option<usize> {
    monitor_pref.and_then(|id| screens.iter().position(|screen| screen.id == id))
}

#[cfg(windows)]
fn hit_target_index(
    screens: &[ScreenSpec],
    preference: &Preference,
    x: i32,
    y: i32,
) -> Option<usize> {
    if let Some(pinned) = resolve_pinned_index(screens, preference.monitor.as_deref()) {
        return matches_screen_edge(screens, pinned, preference, true, x, y).then_some(pinned);
    }
    screens.iter().enumerate().position(|(index, screen)| {
        contains(screen.screen_position, screen.screen_size, x, y)
            && matches_screen_edge(screens, index, preference, false, x, y)
    })
}

#[cfg(windows)]
fn cue_target_index(
    screens: &[ScreenSpec],
    preference: &Preference,
    current_index: Option<usize>,
) -> Option<usize> {
    if !preference.cue || screens.is_empty() {
        return None;
    }
    if let Some(pinned) = resolve_pinned_index(screens, preference.monitor.as_deref()) {
        return Some(pinned);
    }
    current_index.or(Some(0))
}

#[cfg(windows)]
fn distance_to_dock(
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    side: Side,
    scale: f64,
    x: i32,
    y: i32,
) -> Option<u32> {
    // 同屏沿边移向工具栏时允许穿过任务栏；进入屏幕内侧的透明标签区则正常收起。
    let bar = ((DOCK_BAR_LOGICAL_CROSS * scale).round() as u32).max(1);
    let in_strip = match side {
        Side::Left => x < position.x + bar.min(size.width) as i32,
        Side::Right => x >= position.x + size.width.saturating_sub(bar) as i32,
        Side::Top => y < position.y + bar.min(size.height) as i32,
        Side::Bottom => y >= position.y + size.height.saturating_sub(bar) as i32,
    };
    if !in_strip {
        return None;
    }
    let right = position.x + size.width.saturating_sub(1) as i32;
    let bottom = position.y + size.height.saturating_sub(1) as i32;
    let dx = x.abs_diff(x.clamp(position.x, right));
    let dy = y.abs_diff(y.clamp(position.y, bottom));
    Some(dx.saturating_add(dy))
}

const LEAVE_DELAY: Duration = Duration::from_millis(65);
const EXIT_DURATION: Duration = Duration::from_millis(180);
const EXIT_TIMEOUT: Duration = Duration::from_millis(340);
#[cfg(windows)]
const IDLE_POLL: Duration = Duration::from_millis(60);
#[cfg(windows)]
const ACTIVE_POLL: Duration = Duration::from_millis(24);

#[derive(Default)]
enum Leave {
    #[default]
    Inside,
    Waiting(Instant),
    Exiting(Instant),
}

#[derive(Debug, PartialEq, Eq)]
enum Dismiss {
    None,
    Start,
    Resume,
    Hide,
}

#[derive(Default)]
struct Dwell {
    since: Option<(usize, Instant)>,
    leave: Leave,
    blocked: bool,
    #[cfg(windows)]
    last_distance: Option<u32>,
}

impl Dwell {
    #[cfg(windows)]
    fn inside_or_approaching(&mut self, distance: Option<u32>) -> bool {
        let previous = std::mem::replace(&mut self.last_distance, distance);
        distance == Some(0) || distance.zip(previous).is_some_and(|(now, last)| now < last)
    }

    fn reveal(&mut self, edge: Option<usize>, now: Instant, delay: Duration) -> bool {
        let Some(edge) = edge else {
            self.since = None;
            self.blocked = false;
            return false;
        };
        if self.blocked {
            return false;
        }
        let since = match self.since {
            Some((last, since)) if last == edge => since,
            _ => {
                self.since = Some((edge, now));
                now
            }
        };
        if now.duration_since(since) < delay {
            return false;
        }
        self.blocked = true;
        true
    }

    fn dismiss(&mut self, inside: bool, now: Instant, animation_finished: bool) -> Dismiss {
        if inside {
            return if matches!(std::mem::take(&mut self.leave), Leave::Exiting(_)) {
                Dismiss::Resume
            } else {
                Dismiss::None
            };
        }
        match self.leave {
            Leave::Inside => {
                self.leave = Leave::Waiting(now);
                Dismiss::None
            }
            Leave::Waiting(since) if now.duration_since(since) >= LEAVE_DELAY => {
                self.leave = Leave::Exiting(now);
                Dismiss::Start
            }
            Leave::Exiting(since)
                if now.duration_since(since) >= EXIT_TIMEOUT
                    || animation_finished && now.duration_since(since) >= EXIT_DURATION =>
            {
                // 此时指针已离开触发区，立即重新允许停留，避免下一帧折返被忽略。
                *self = Self::default();
                Dismiss::Hide
            }
            _ => Dismiss::None,
        }
    }
}

#[cfg(windows)]
fn contains(origin: PhysicalPosition<i32>, size: PhysicalSize<u32>, x: i32, y: i32) -> bool {
    x >= origin.x
        && x < origin.x + size.width as i32
        && y >= origin.y
        && y < origin.y + size.height as i32
}

#[cfg(windows)]
fn foreground_blocks(monitor: &Monitor, dragging: bool) -> bool {
    // SAFETY: 只查询当前窗口情况，RECT 与 GUITHREADINFO 由当前调用持有。
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null() {
            return false;
        }
        if dragging {
            let mut info = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            if GetGUIThreadInfo(0, &mut info) != 0
                && (info.flags & (GUI_INMOVESIZE | GUI_INMENUMODE) != 0
                    || !info.hwndCapture.is_null())
            {
                return true;
            }
        }
        if foreground == GetShellWindow() {
            return false;
        }
        let mut rect = RECT::default();
        let position = monitor.position();
        let size = monitor.size();
        GetWindowRect(foreground, &mut rect) != 0
            && rect.left <= position.x
            && rect.top <= position.y
            && rect.right >= position.x + size.width as i32
            && rect.bottom >= position.y + size.height as i32
    }
}

#[cfg(windows)]
pub(super) fn hide_inactive(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let hwnd = window.hwnd()?;
    // SAFETY: hwnd 由仍持有的启动器窗口提供，ShowWindow 只请求变更显示状态。
    unsafe {
        ShowWindow(hwnd.0, SW_HIDE);
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn show_at(
    window: &tauri::WebviewWindow,
    monitor: &Monitor,
    preference: &Preference,
    cursor: (i32, i32),
    entries: usize,
) -> Result<(), String> {
    let area = monitor.work_area();
    let size = dock_size(area.size, monitor.scale_factor(), preference.side, entries);
    // 仅在唤起时使用停留点，展开后移动光标不会让工具栏跟着跑。
    let position = preference.place(area.position, area.size, size, Some(cursor));
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    // 无边框窗口按物理像素一次设置位置、尺寸及可见性。
    let shown = unsafe {
        SetWindowPos(
            hwnd.0,
            HWND_TOPMOST,
            position.x,
            position.y,
            size.width as i32,
            size.height as i32,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    };
    if shown == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn hide_cue(app: &AppHandle) {
    super::cue::sync(app, None);
}

#[cfg(windows)]
fn dock_length(axis: u32, scale: f64, entries: usize) -> u32 {
    // 与工具栏的 48px 按钮、6px 间距及首尾留白对齐，最后一格用于打开全部功能。
    let needed = ((22.0 + entries.saturating_add(1) as f64 * 54.0) * scale).ceil() as u32;
    let max = (f64::from(axis) * 0.618).floor() as u32;
    needed.min(max).max(1)
}

#[cfg(windows)]
fn dock_size(work: PhysicalSize<u32>, scale: f64, side: Side, entries: usize) -> PhysicalSize<u32> {
    if side.is_horizontal() {
        let cross = (HORIZONTAL_WINDOW_CROSS * scale).round() as u32;
        PhysicalSize::new(
            dock_length(work.width, scale, entries),
            cross.min(work.height),
        )
    } else {
        let cross = (VERTICAL_WINDOW_CROSS * scale).round() as u32;
        PhysicalSize::new(
            cross.min(work.width),
            dock_length(work.height, scale, entries),
        )
    }
}

#[cfg(windows)]
fn resolve_dark(app: &AppHandle, appearance: Appearance) -> bool {
    match appearance {
        Appearance::Dark => true,
        Appearance::Light | Appearance::Warm => false,
        Appearance::Auto => super::store_of(app)
            .and_then(|store| store.preferences())
            .map(|prefs| super::catalog::theme_of(&prefs) != "warm")
            .unwrap_or(true),
    }
}

#[cfg(windows)]
fn cursor_pos() -> Option<(i32, i32)> {
    let mut point = POINT::default();
    // SAFETY: POINT 为栈上值对象，GetCursorPos 为线程安全的无锁只读查询，无需唤醒主线程事件循环。
    (unsafe { GetCursorPos(&mut point) } != 0).then_some((point.x, point.y))
}

#[cfg(windows)]
fn hwnd_visible(raw: isize) -> bool {
    // SAFETY: raw 来源于当前进程持有且随 Destroyed 清零的原生窗口句柄。
    raw != 0 && unsafe { IsWindowVisible(raw as _) != 0 }
}

#[cfg(windows)]
fn hwnd_outer_rect(raw: isize) -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>)> {
    if raw == 0 {
        return None;
    }
    let mut rect = RECT::default();
    // SAFETY: rect 为栈上缓冲，GetWindowRect 为线程安全查询。
    if unsafe { GetWindowRect(raw as _, &mut rect) } == 0 {
        return None;
    }
    Some((
        PhysicalPosition::new(rect.left, rect.top),
        PhysicalSize::new(
            rect.right.saturating_sub(rect.left) as u32,
            rect.bottom.saturating_sub(rect.top) as u32,
        ),
    ))
}

#[cfg(windows)]
pub(super) async fn watch(app: AppHandle, preference: Preference) {
    use std::sync::atomic::Ordering;
    let mut dwell = Dwell::default();
    let delay = Duration::from_millis(preference.delay_ms);
    let mut last_cue: Option<super::cue::CueSpec> = None;
    let mut exit_sequence = None;
    let mut dark = resolve_dark(&app, preference.appearance);
    let mut theme_checked_at = Instant::now();
    let mut monitors = app.available_monitors().unwrap_or_default();
    let mut screens = screen_specs_of(&monitors);
    let mut monitors_checked_at = Instant::now();
    let mut last_idle_cursor: Option<(i32, i32)> = None;
    let mut last_cue_check_at = Instant::now() - Duration::from_secs(1);
    let mut active_poll = false;

    loop {
        tokio::time::sleep(if active_poll { ACTIVE_POLL } else { IDLE_POLL }).await;
        let now = Instant::now();
        if matches!(preference.appearance, Appearance::Auto)
            && now.duration_since(theme_checked_at) >= Duration::from_secs(2)
        {
            dark = resolve_dark(&app, preference.appearance);
            theme_checked_at = now;
        }
        let state = app.state::<LauncherState>();
        if state.dock_dragging.load(Ordering::Acquire) {
            if dwell.dismiss(true, now, false) == Dismiss::Resume {
                if let Some(window) = app.get_webview_window(EDGE_LABEL) {
                    let _ = window.eval("window.__launcherEdgeMotion?.(true)");
                }
            }
            exit_sequence = None;
            dwell = Dwell::default();
            last_idle_cursor = None;
            active_poll = true;
            if last_cue.take().is_some() {
                super::cue::sync(&app, None);
            }
            continue;
        }
        let edge_hwnd = state.edge_hwnd.load(Ordering::Acquire);
        let center_hwnd = state.center_hwnd.load(Ordering::Acquire);
        let edge_visible = hwnd_visible(edge_hwnd);
        let center_visible = hwnd_visible(center_hwnd);
        let Some((x, y)) = cursor_pos() else {
            dwell.since = None;
            active_poll = false;
            continue;
        };

        // 静默快速路径：指针未移动、未处于触边计时且距上次全屏检查不足 500ms 时，零跨线程消息直接跳过。
        if !edge_visible
            && !center_visible
            && dwell.since.is_none()
            && last_idle_cursor == Some((x, y))
            && now.duration_since(last_cue_check_at) < Duration::from_millis(500)
        {
            active_poll = false;
            continue;
        }

        let mut current_index = screens
            .iter()
            .position(|screen| contains(screen.screen_position, screen.screen_size, x, y));
        if screens.is_empty()
            || current_index.is_none()
            || now.duration_since(monitors_checked_at) >= Duration::from_secs(2)
        {
            if let Ok(fresh) = app.available_monitors() {
                monitors = fresh;
                screens = screen_specs_of(&monitors);
                monitors_checked_at = now;
                current_index = screens
                    .iter()
                    .position(|screen| contains(screen.screen_position, screen.screen_size, x, y));
            }
        }

        if edge_visible {
            active_poll = true;
            last_idle_cursor = None;
            if last_cue.take().is_some() {
                super::cue::sync(&app, None);
            }
            dwell.since = None;
            dwell.blocked = true;
            let rect = hwnd_outer_rect(edge_hwnd);
            let dock_index = rect.and_then(|(pos, size)| {
                let cx = pos.x + size.width as i32 / 2;
                let cy = pos.y + size.height as i32 / 2;
                screens
                    .iter()
                    .position(|screen| contains(screen.screen_position, screen.screen_size, cx, cy))
            });
            let on_edge = dock_index.is_some()
                && dock_index == hit_target_index(&screens, &preference, x, y);
            let distance = rect.zip(dock_index).and_then(|((position, size), idx)| {
                if current_index != Some(idx) {
                    return None;
                }
                distance_to_dock(position, size, preference.side, screens[idx].scale, x, y)
            });
            let inside = dwell.inside_or_approaching(distance);
            if current_index.is_some_and(|idx| foreground_blocks(&monitors[idx], false)) {
                super::hide_edge(&app);
                active_poll = false;
            } else {
                let finished = exit_sequence
                    == Some(state.edge_exit_finished.load(Ordering::Acquire));
                match dwell.dismiss(inside || on_edge, now, finished) {
                    Dismiss::None => {}
                    Dismiss::Start => {
                        let sequence = state.edge_exit_sequence.fetch_add(1, Ordering::AcqRel) + 1;
                        exit_sequence = Some(sequence);
                        if let Some(window) = app.get_webview_window(EDGE_LABEL) {
                            let _ = window.eval(format!(
                                "window.__launcherEdgeMotion?.(false, {sequence}, {})",
                                EXIT_DURATION.as_millis()
                            ));
                        }
                    }
                    Dismiss::Resume => {
                        exit_sequence = None;
                        if let Some(window) = app.get_webview_window(EDGE_LABEL) {
                            let _ = window.eval("window.__launcherEdgeMotion?.(true)");
                        }
                    }
                    Dismiss::Hide => {
                        super::hide_edge(&app);
                        active_poll = false;
                    }
                }
            }
            continue;
        }

        // 隐身态边缘提示条：支持外边缘与双屏接缝边（如左屏右侧、右屏左侧），固定屏幕时始终驻留在目标屏对应边。
        let desired_cue = cue_target_index(&screens, &preference, current_index)
            .filter(|&idx| !foreground_blocks(&monitors[idx], false))
            .map(|idx| {
                let screen = &screens[idx];
                super::cue::spec_for(
                    screen.work_position,
                    screen.work_size,
                    screen.scale,
                    &preference,
                    dark,
                )
            });
        if desired_cue != last_cue {
            super::cue::sync(&app, desired_cue);
            last_cue = desired_cue;
        }
        last_idle_cursor = Some((x, y));
        last_cue_check_at = now;

        if center_visible {
            dwell = Dwell::default();
            active_poll = false;
            continue;
        }

        dwell.leave = Leave::Inside;
        dwell.last_distance = None;
        exit_sequence = None;
        if left_is_down() {
            // 按住左键拖拽滚动条、调整分屏或跨屏拖动窗口时不触发边缘唤出。
            dwell.since = None;
            active_poll = false;
            continue;
        }
        let active = hit_target_index(&screens, &preference, x, y).map(|idx| (idx, &monitors[idx]));
        let target = active.filter(|(_, monitor)| !foreground_blocks(monitor, true));
        if active.is_some() && target.is_none() {
            dwell.since = None;
            active_poll = false;
            continue;
        }
        if dwell.reveal(target.map(|(index, _)| index), now, delay) {
            if let Some((_, monitor)) = target {
                if let Err(error) = super::reveal_edge(&app, monitor, &preference, (x, y)) {
                    eprintln!("[aaw-tools] 贴边栏显示失败：{error}");
                    active_poll = false;
                } else {
                    active_poll = true;
                }
            }
        } else {
            active_poll = dwell.since.is_some();
        }
    }
}

#[cfg(windows)]
fn nearest_side(origin: PhysicalPosition<i32>, size: PhysicalSize<u32>, x: i32, y: i32) -> Side {
    let candidates = [
        (x.abs_diff(origin.x), Side::Left),
        (x.abs_diff(origin.x + size.width as i32), Side::Right),
        (y.abs_diff(origin.y), Side::Top),
        (y.abs_diff(origin.y + size.height as i32), Side::Bottom),
    ];
    candidates
        .into_iter()
        .min_by_key(|(distance, _)| *distance)
        .unwrap()
        .1
}

#[cfg(windows)]
#[link(name = "user32")]
unsafe extern "system" {
    fn GetAsyncKeyState(key: i32) -> i16;
}

#[cfg(windows)]
fn left_is_down() -> bool {
    // SAFETY: VK_LBUTTON 只用于一次实际拖动的开始和结束判断。
    unsafe { GetAsyncKeyState(0x01) < 0 }
}

#[cfg(windows)]
pub(super) fn start_drag(app: AppHandle, window: &tauri::WebviewWindow) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let state = app.state::<LauncherState>();
    if !left_is_down()
        || state
            .dock_dragging
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
            .is_err()
    {
        return Ok(());
    }
    let hwnd = state.edge_hwnd.load(Ordering::Acquire);
    let before = hwnd_outer_rect(hwnd).map(|(position, _)| position);
    if let Err(error) = window.start_dragging() {
        state.dock_dragging.store(false, Ordering::Release);
        return Err(error.to_string());
    }
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        while left_is_down()
            && started.elapsed() < Duration::from_secs(30)
            && app
                .state::<LauncherState>()
                .edge_enabled
                .load(Ordering::Acquire)
        {
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        let state = app.state::<LauncherState>();
        // 长按后原地松手，或按 Esc 取消系统拖动时，保留原位置和光标跟随设置。
        let has_moved = state.edge_hwnd.load(Ordering::Acquire) == hwnd
            && before
                .zip(hwnd_outer_rect(hwnd))
                .is_some_and(|(start, (end, _))| start != end);
        if has_moved && state.edge_enabled.load(Ordering::Acquire) {
            if let Err(error) = snap_after_drag(&app) {
                eprintln!("[aaw-tools] 工具栏停靠失败：{error}");
            }
        }
        state.dock_dragging.store(false, Ordering::Release);
    });
    Ok(())
}

#[cfg(windows)]
fn anchor_after_drag(
    preference: &mut Preference,
    origin: PhysicalPosition<i32>,
    work: PhysicalSize<u32>,
    x: i32,
    y: i32,
) {
    let side = nearest_side(origin, work, x, y);
    let axis = side.along(work.width, work.height).max(1);
    let offset = side.along(x - origin.x, y - origin.y).clamp(0, axis as i32);
    preference.side = side;
    preference.position = (f64::from(offset) * 100.0 / f64::from(axis)).round() as i32;
    preference.follow_cursor = false;
}

#[cfg(windows)]
fn snap_after_drag(app: &AppHandle) -> Result<(), String> {
    let point = app.cursor_position().map_err(|error| error.to_string())?;
    let (x, y) = (point.x as i32, point.y as i32);
    let monitors = app
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let monitor = monitors
        .iter()
        .find(|monitor| contains(*monitor.position(), *monitor.size(), x, y))
        .ok_or("找不到拖动结束时所在屏幕。")?;
    let area = monitor.work_area();
    let store = super::store_of(app)?;
    let launcher = super::LauncherStore::new(&store);
    let mut preference = launcher.edge_preference();
    anchor_after_drag(&mut preference, area.position, area.size, x, y);
    preference.monitor = if monitors.len() > 1 {
        Some(monitor_id(monitor))
    } else {
        None
    };
    launcher.set_edge_preference(preference.clone())?;
    super::hide_edge(app);
    super::apply_edge_preference(app, preference.clone());
    super::reveal_edge(app, monitor, &preference, (x, y))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dwell_requires_continuous_presence_and_rearms_after_leaving() {
        let mut dwell = Dwell::default();
        let now = Instant::now();
        let delay = Duration::from_millis(350);
        assert!(!dwell.reveal(Some(0), now, delay));
        assert!(!dwell.reveal(None, now + delay, delay));
        assert!(!dwell.reveal(Some(1), now + delay, delay));
        assert!(dwell.reveal(Some(1), now + delay * 2, delay));
        assert!(!dwell.reveal(Some(1), now + delay * 3, delay));
        assert!(!dwell.reveal(None, now + delay * 3, delay));
        assert!(!dwell.reveal(Some(1), now + delay * 4, delay));
        assert!(dwell.reveal(Some(1), now + delay * 5, delay));

        // 0s 停留设置：首次触边即刻触发，但未离开边缘前不会重复触发。
        let mut instant_dwell = Dwell::default();
        assert!(instant_dwell.reveal(Some(0), now, Duration::ZERO));
        assert!(!instant_dwell.reveal(Some(0), now + Duration::from_millis(60), Duration::ZERO));
        assert!(!instant_dwell.reveal(None, now + Duration::from_millis(120), Duration::ZERO));
        assert!(instant_dwell.reveal(Some(0), now + Duration::from_millis(180), Duration::ZERO));
    }

    #[test]
    fn leaving_and_returning_restarts_the_hide_timer() {
        assert!(
            LEAVE_DELAY <= Duration::from_millis(100),
            "鼠标离开感应区后的防抖不应超过 100ms，避免产生滞留卡顿感"
        );
        let mut dwell = Dwell {
            blocked: true,
            ..Dwell::default()
        };
        let now = Instant::now();
        assert_eq!(dwell.dismiss(false, now, false), Dismiss::None);
        assert_eq!(dwell.dismiss(true, now + LEAVE_DELAY, false), Dismiss::None);
        assert_eq!(dwell.dismiss(false, now + LEAVE_DELAY, false), Dismiss::None);
        let start = now + LEAVE_DELAY * 2;
        assert_eq!(dwell.dismiss(false, start, false), Dismiss::Start);
        assert_eq!(dwell.dismiss(false, start + EXIT_DURATION, false), Dismiss::None);
        let hidden = start + EXIT_DURATION;
        assert_eq!(dwell.dismiss(false, hidden, true), Dismiss::Hide);
        // 指针可能在收起后的第一次采样就已回到边缘。
        assert!(!dwell.reveal(Some(0), hidden, LEAVE_DELAY));
        assert!(dwell.reveal(Some(0), hidden + LEAVE_DELAY, LEAVE_DELAY));
    }

    #[test]
    fn returning_during_exit_resumes_and_restarts_the_wait_on_the_next_leave() {
        let mut dwell = Dwell::default();
        let now = Instant::now();
        assert_eq!(dwell.dismiss(false, now, false), Dismiss::None);
        let start = now + LEAVE_DELAY;
        assert_eq!(dwell.dismiss(false, start, false), Dismiss::Start);
        let back = start + EXIT_DURATION / 2;
        assert_eq!(dwell.dismiss(true, back, true), Dismiss::Resume);
        let next_leave = back + EXIT_DURATION;
        assert_eq!(dwell.dismiss(false, next_leave, false), Dismiss::None);
        let next_start = next_leave + LEAVE_DELAY;
        assert_eq!(dwell.dismiss(false, next_start, false), Dismiss::Start);
        assert_eq!(dwell.dismiss(false, next_start + EXIT_TIMEOUT, false), Dismiss::Hide);
    }

    #[test]
    fn aligns_the_outer_frame_inside_a_negative_origin_work_area() {
        assert_eq!(
            Preference::default().place(
                PhysicalPosition::new(-1920, 0),
                PhysicalSize::new(1920, 1000),
                PhysicalSize::new(448, 703),
                None,
            ),
            PhysicalPosition::new(-448, 148),
        );
    }

    #[cfg(windows)]
    #[test]
    fn anchors_all_four_sides_and_triggers_along_the_entire_screen_edge() {
        let screens = vec![ScreenSpec {
            id: "DISPLAY1".into(),
            screen_position: PhysicalPosition::new(0, 0),
            screen_size: PhysicalSize::new(1000, 960),
            work_position: PhysicalPosition::new(0, 0),
            work_size: PhysicalSize::new(1000, 900),
            scale: 1.0,
        }];
        for (side, x, y, hits, miss) in [
            (Side::Left, 0, 350, [(0, 8), (2, 450), (1, 955)], (12, 450)),
            (
                Side::Right,
                752,
                350,
                [(999, 8), (998, 450), (999, 955)],
                (985, 450),
            ),
            (Side::Top, 400, 0, [(12, 0), (500, 2), (988, 1)], (500, 12)),
            (
                Side::Bottom,
                400,
                772,
                [(12, 959), (500, 958), (988, 959)],
                (500, 898),
            ),
        ] {
            let size = if side.is_horizontal() {
                PhysicalSize::new(200, 128)
            } else {
                PhysicalSize::new(248, 200)
            };
            let pref = Preference {
                enabled: true,
                side,
                trigger_span: 100,
                ..Preference::default()
            };
            let screen = &screens[0];
            assert_eq!(
                pref.place(screen.work_position, screen.work_size, size, None),
                PhysicalPosition::new(x, y)
            );
            for (hx, hy) in hits {
                assert_eq!(
                    hit_target_index(&screens, &pref, hx, hy),
                    Some(0),
                    "{side:?} 应在 ({hx}, {hy}) 触发"
                );
            }
            assert_eq!(
                hit_target_index(&screens, &pref, miss.0, miss.1),
                None,
                "{side:?} 不应在内部点 {miss:?} 触发"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn local_trigger_is_independent_of_dock_length_and_uses_the_work_area_axis() {
        let screens = [ScreenSpec {
            id: "DISPLAY1".into(),
            screen_position: PhysicalPosition::new(-1000, -800),
            screen_size: PhysicalSize::new(1000, 860),
            work_position: PhysicalPosition::new(-1000, -800),
            work_size: PhysicalSize::new(1000, 800),
            scale: 1.5,
        }];
        let screen = &screens[0];
        for (side, x, y, first, end) in [
            (Side::Left, -1000, 0, -680, -520),
            (Side::Right, -1, 0, -680, -520),
            (Side::Top, 0, -800, -850, -650),
            (Side::Bottom, 0, 59, -850, -650),
        ] {
            let pref = Preference {
                side,
                position: 25,
                trigger_span: 20,
                ..Preference::default()
            };
            for (axis, expected) in [(first - 1, None), (first, Some(0)), (end - 1, Some(0)), (end, None)] {
                let (px, py) = if side.is_horizontal() { (axis, y) } else { (x, axis) };
                assert_eq!(hit_target_index(&screens, &pref, px, py), expected, "{side:?}");
            }
            for count in [2, 500] {
                let size = dock_size(screen.work_size, screen.scale, side, count);
                let pos = pref.place(screen.work_position, screen.work_size, size, Some((x, y)));
                let center = (first + end) / 2;
                let start = side.along(pos.x, pos.y);
                let end = start + side.along(size.width, size.height) as i32;
                assert!((start..end).contains(&center));
                assert!(pos.x >= -1000 && pos.y >= -800);
                assert!(pos.x + size.width as i32 <= 0 && pos.y + size.height as i32 <= 0);
            }
        }
    }

    #[test]
    fn fixed_and_cursor_placement_keep_the_entire_dock_visible_near_corners() {
        let origin = PhysicalPosition::new(-1000, 100);
        let work = PhysicalSize::new(1000, 800);
        let size = PhysicalSize::new(300, 128);
        let mut pref = Preference {
            side: Side::Bottom,
            position: 75,
            ..Preference::default()
        };
        let position = |p: &Preference, x| p.place(origin, work, size, Some((x, 940)));
        assert_eq!(position(&pref, -950), PhysicalPosition::new(-400, 772));
        pref.follow_cursor = true;
        assert_eq!(position(&pref, -950).x, -1000);
        assert_eq!(position(&pref, -730).x, -880);
        assert_eq!(position(&pref, -1).x, -300);
        assert_eq!(pref.place(origin, work, size, None).x, -400);
        for (percent, start) in [(0, -1000), (100, -200)] {
            pref.position = percent;
            assert_eq!(pref.start_along_edge(origin, work, pref.trigger_length(work), None), start);
        }
    }

    #[cfg(windows)]
    #[test]
    fn dual_monitors_allow_docking_on_left_monitor_right_edge_and_right_monitor_left_edge() {
        // 显示器 A 在左侧 (0..1920)，显示器 B 在右侧 (1920..3840)
        let screens = vec![
            ScreenSpec {
                id: "\\\\.\\DISPLAY1".into(),
                screen_position: PhysicalPosition::new(0, 0),
                screen_size: PhysicalSize::new(1920, 1080),
                work_position: PhysicalPosition::new(0, 0),
                work_size: PhysicalSize::new(1920, 1032),
                scale: 1.0,
            },
            ScreenSpec {
                id: "\\\\.\\DISPLAY2".into(),
                screen_position: PhysicalPosition::new(1920, 0),
                screen_size: PhysicalSize::new(1920, 1080),
                work_position: PhysicalPosition::new(1920, 0),
                work_size: PhysicalSize::new(1920, 1032),
                scale: 1.0,
            },
        ];

        // 屏幕描述按左右空间顺序生成“左屏 / 右屏”
        let described = describe_screen_specs(&screens);
        assert_eq!(described[0]["label"], "左屏");
        assert_eq!(described[1]["label"], "右屏");

        // 1. 跟随光标模式（monitor = None）：A 右侧接缝 (1914) 与 B 右侧外缘 (3839) 均可独立触发各自屏幕！
        let follow_right = Preference {
            enabled: true,
            side: Side::Right,
            monitor: None,
            ..Preference::default()
        };
        assert_eq!(hit_target_index(&screens, &follow_right, 1915, 500), Some(0));
        assert_eq!(hit_target_index(&screens, &follow_right, 1922, 500), None);
        assert_eq!(hit_target_index(&screens, &follow_right, 3839, 500), Some(1));
        assert_eq!(cue_target_index(&screens, &follow_right, Some(0)), Some(0));
        assert_eq!(cue_target_index(&screens, &follow_right, Some(1)), Some(1));

        // 跟随光标模式（side = Left）：B 左侧接缝 (1924) 与 A 左侧外缘 (1) 均可独立触发！
        let follow_left = Preference {
            enabled: true,
            side: Side::Left,
            monitor: None,
            ..Preference::default()
        };
        assert_eq!(hit_target_index(&screens, &follow_left, 1924, 500), Some(1));
        assert_eq!(hit_target_index(&screens, &follow_left, 1918, 500), None);
        assert_eq!(hit_target_index(&screens, &follow_left, 1, 500), Some(0));

        // 2. 固定在 A 右侧（例如用户把工具栏拖到了 A 右侧，或在设置中选择“左屏 + 右侧”）：
        // 即使光标在接缝线微越界几像素到 B (1923)，仍稳定唤出 A 右侧，且隐身提示条始终停留在 A 右侧！
        let pinned_a_right = Preference {
            enabled: true,
            side: Side::Right,
            position: 30,
            trigger_span: 10,
            monitor: Some("\\\\.\\DISPLAY1".into()),
            ..Preference::default()
        };
        assert_eq!(hit_target_index(&screens, &pinned_a_right, 1915, 300), Some(0));
        assert_eq!(hit_target_index(&screens, &pinned_a_right, 1924, 300), Some(0));
        assert_eq!(hit_target_index(&screens, &pinned_a_right, 1924, 500), None);
        assert_eq!(hit_target_index(&screens, &pinned_a_right, 3839, 300), None);
        assert_eq!(cue_target_index(&screens, &pinned_a_right, Some(1)), Some(0));

        // 3. 固定在 B 左侧（用户拖到 B 左侧，或选择“右屏 + 左侧”）：
        let pinned_b_left = Preference {
            enabled: true,
            side: Side::Left,
            monitor: Some("\\\\.\\DISPLAY2".into()),
            ..Preference::default()
        };
        assert_eq!(hit_target_index(&screens, &pinned_b_left, 1924, 600), Some(1));
        assert_eq!(hit_target_index(&screens, &pinned_b_left, 1916, 600), Some(1));
        assert_eq!(hit_target_index(&screens, &pinned_b_left, 0, 600), None);
        assert_eq!(cue_target_index(&screens, &pinned_b_left, Some(0)), Some(1));

        // 4. 若绑定的外接显示器被拔掉，自动平滑回退到当前可用屏幕，不会失效。
        let unplugged = Preference {
            enabled: true,
            side: Side::Right,
            monitor: Some("\\\\.\\DISPLAY9".into()),
            ..Preference::default()
        };
        assert_eq!(hit_target_index(&screens[..1], &unplugged, 1918, 500), Some(0));
        assert_eq!(cue_target_index(&screens[..1], &unplugged, Some(0)), Some(0));
    }

    #[cfg(windows)]
    #[test]
    fn dismiss_bar_check_ignores_transparent_caption_overhang() {
        let left_pos = PhysicalPosition::new(0, 200);
        let left_size = PhysicalSize::new(248, 400);
        assert_eq!(distance_to_dock(left_pos, left_size, Side::Left, 1.0, 40, 320), Some(0));
        assert_eq!(distance_to_dock(left_pos, left_size, Side::Left, 1.0, 120, 320), None);

        let right_pos = PhysicalPosition::new(1672, 200);
        let right_size = PhysicalSize::new(248, 400);
        assert_eq!(distance_to_dock(right_pos, right_size, Side::Right, 1.0, 1890, 320), Some(0));
        assert_eq!(distance_to_dock(right_pos, right_size, Side::Right, 1.0, 1740, 320), None);
    }

    #[cfg(windows)]
    #[test]
    fn crossing_a_taskbar_and_approaching_a_distant_anchor_keeps_the_dock_open() {
        let mut dwell = Dwell::default();
        let mut moving = |x, y| {
            dwell.inside_or_approaching(distance_to_dock(
                PhysicalPosition::new(800, 772),
                PhysicalSize::new(200, 128),
                Side::Bottom,
                1.0,
                x,
                y,
            ))
        };
        assert!(!moving(20, 959));
        assert!(moving(400, 945));
        assert!(moving(750, 932));
        assert!(!moving(750, 932));
        assert!(moving(820, 915));
        assert!(moving(820, 850));
        assert!(moving(820, 850));
        assert!(!moving(790, 850));
        assert!(!moving(810, 800));
    }

    #[test]
    fn reads_previous_settings_and_clamps_appearance_opacity_cue_and_monitor() {
        let old: Preference = serde_json::from_str(r#"{"enabled":true,"delayMs":500}"#).unwrap();
        assert!(old.enabled);
        assert_eq!(old.delay_ms, 500);
        assert!(matches!(old.side, Side::Right));
        assert_eq!(old.monitor, None);
        assert_eq!(old.appearance, Appearance::Auto);
        assert_eq!(old.opacity, 88);
        assert!(old.cue);
        let bounded: Preference = serde_json::from_str(
            r#"{"position":110,"triggerSpan":-15,"followCursor":true}"#,
        ).unwrap();
        let bounded = bounded.normalized();
        assert_eq!((bounded.position, bounded.trigger_span), (100, 5));
        assert!(bounded.follow_cursor);

        let auto_mon = serde_json::from_str::<Preference>(
            r#"{"enabled":true,"delayMs":50,"side":"left","monitor":"auto","appearance":"light","opacity":5,"cue":false}"#,
        )
        .unwrap()
        .normalized();
        assert_eq!(auto_mon.delay_ms, 50);
        assert_eq!(auto_mon.side, Side::Left);
        assert_eq!(auto_mon.monitor, None);
        assert_eq!(auto_mon.appearance, Appearance::Light);
        assert_eq!(auto_mon.opacity, 20);
        assert!(!auto_mon.cue);

        let zero_and_over = serde_json::from_str::<Preference>(
            r#"{"enabled":true,"delayMs":0}"#,
        )
        .unwrap()
        .normalized();
        assert_eq!(zero_and_over.delay_ms, 0);
        let over_max = serde_json::from_str::<Preference>(
            r#"{"enabled":true,"delayMs":1500}"#,
        )
        .unwrap()
        .normalized();
        assert_eq!(over_max.delay_ms, 1000);

        let pinned = serde_json::from_str::<Preference>(
            r#"{"enabled":true,"delayMs":350,"side":"right","monitor":"\\\\.\\DISPLAY1"}"#,
        )
        .unwrap()
        .normalized();
        assert_eq!(pinned.monitor.as_deref(), Some("\\\\.\\DISPLAY1"));
    }

    #[cfg(windows)]
    #[test]
    fn grows_with_the_catalog_up_to_the_work_area_limit() {
        assert!(dock_length(1000, 1.0, 2) < dock_length(1000, 1.0, 5));
        assert_eq!(dock_length(1000, 1.0, 400), 618);
        assert_eq!(dock_length(800, 1.25, 2), 230);
    }

    #[cfg(windows)]
    #[test]
    fn dragging_selects_the_nearest_side_of_the_current_screen() {
        let origin = PhysicalPosition::new(-1000, 0);
        let size = PhysicalSize::new(1000, 800);
        assert!(matches!(
            nearest_side(origin, size, -500, 798),
            Side::Bottom
        ));
        assert!(matches!(nearest_side(origin, size, -2, 500), Side::Right));
        for (x, y, side, percent) in [
            (-802, 1, Side::Top, 20),
            (-2, 200, Side::Right, 25),
            (-1000, 672, Side::Left, 84),
            (-98, 840, Side::Bottom, 90),
        ] {
            let mut pref = Preference { follow_cursor: true, ..Preference::default() };
            anchor_after_drag(&mut pref, origin, size, x, y);
            assert_eq!((pref.side, pref.position), (side, percent));
            assert!(!pref.follow_cursor);
            assert_eq!(pref.trigger_span, 20);
        }
    }
}
