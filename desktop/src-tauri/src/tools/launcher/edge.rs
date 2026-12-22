//! 贴边工具栏共用绿条、命中测试与面板的几何数据，全部以显示器工作区物理像素定位。

use std::time::{Duration, Instant};

use super::cue::{self, CueSpec, Part, Press};
use serde::{Deserialize, Serialize};
use tauri::{PhysicalPosition, PhysicalSize};

const MIN_LENGTH: f64 = 216.0;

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

    pub(super) fn along<T>(self, x: T, y: T) -> T {
        if self.is_horizontal() { x } else { y }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preference {
    pub enabled: bool,
    pub side: Side,
    // 保留小数，避免长屏幕上调整一端时固定端随整数百分比来回跳动。
    pub position: f64,
    pub length: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monitor: Option<String>,
    pub opacity: u8,
    pub show_names: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "read_cue_color"
    )]
    pub cue_color: Option<String>,
}

// 单个颜色字段损坏时沿用自动配色，其他启动设置仍可正常读取。
fn read_cue_color<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    Ok(match serde_json::Value::deserialize(input)? {
        serde_json::Value::String(color) => Some(color),
        _ => None,
    })
}

impl Default for Preference {
    fn default() -> Self {
        Self {
            enabled: false,
            side: Side::Right,
            position: 50.0,
            length: 320.0,
            monitor: None,
            opacity: 88,
            show_names: false,
            cue_color: None,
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
            position: self.position.clamp(0.0, 100.0),
            length: self.length.max(MIN_LENGTH),
            monitor,
            opacity: self.opacity.clamp(20, 100),
            cue_color: self
                .cue_color
                .filter(|color| cue::parse_color(color).is_some())
                .map(|color| color.to_ascii_lowercase()),
            ..self
        }
    }

    // 设置页只保存展示选项。位置与长度以用户最近一次拖动为准。
    pub(super) fn with_settings(self, settings: &Self) -> Self {
        Self {
            enabled: settings.enabled,
            opacity: settings.opacity,
            show_names: settings.show_names,
            cue_color: settings.cue_color.clone(),
            ..self
        }
    }
}

#[cfg(windows)]
use tauri::{AppHandle, Manager, Monitor};

#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{POINT, RECT},
    UI::WindowsAndMessaging::{
        GUI_INMENUMODE, GUI_INMOVESIZE, GUITHREADINFO, GetCursorPos, GetForegroundWindow,
        GetGUIThreadInfo, GetShellWindow, GetWindowRect, HWND_TOPMOST, IsWindowVisible, SW_HIDE,
        SWP_NOACTIVATE, SWP_SHOWWINDOW, SetWindowPos, ShowWindow,
    },
};

#[cfg(windows)]
use super::{EDGE_LABEL, LauncherState};

#[derive(Clone, Debug, PartialEq)]
struct ScreenSpec {
    id: String,
    screen_position: PhysicalPosition<i32>,
    screen_size: PhysicalSize<u32>,
    work_position: PhysicalPosition<i32>,
    work_size: PhysicalSize<u32>,
    scale: f64,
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

impl ScreenSpec {
    fn cue(&self, preference: &Preference, is_dark: bool) -> CueSpec {
        cue::spec_for(
            self.work_position,
            self.work_size,
            self.scale,
            preference,
            is_dark,
        )
    }

    fn contains(&self, point: (i32, i32)) -> bool {
        contains(self.screen_position, self.screen_size, point.0, point.1)
    }

    fn nearest_side(&self, (x, y): (i32, i32)) -> Side {
        let origin = self.work_position;
        let size = self.work_size;
        let candidates = [
            (x.abs_diff(origin.x), Side::Left),
            (x.abs_diff(origin.x + size.width as i32 - 1), Side::Right),
            (y.abs_diff(origin.y), Side::Top),
            (y.abs_diff(origin.y + size.height as i32 - 1), Side::Bottom),
        ];
        candidates
            .into_iter()
            .min_by_key(|(distance, _)| *distance)
            .unwrap()
            .1
    }

    fn dock(&self, cue: CueSpec) -> Dock {
        let mut position = cue.position;
        let mut size = cue.size;
        if cue.side.is_horizontal() {
            size.height = ((308.0 * self.scale).round() as u32)
                .min(self.work_size.height.saturating_sub(cue.size.height))
                .max(1);
            position.y += if cue.side == Side::Top {
                cue.size.height as i32
            } else {
                -(size.height as i32)
            };
        } else {
            // 竖向贴边时用三列，沿用户拉出的高度排列；横向则由贴边条长度决定列数。
            size.width = ((246.0 * self.scale).round() as u32)
                .min(self.work_size.width.saturating_sub(cue.size.width))
                .max(1);
            position.x += if cue.side == Side::Left {
                cue.size.width as i32
            } else {
                -(size.width as i32)
            };
        }
        Dock {
            position,
            size,
            scale: self.scale,
            side: cue.side,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Dock {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
    side: Side,
}

impl Dock {
    /// 手柄只限定最大可用范围，按内容收紧窗口，不能改变下次唤出的感应区。
    pub(super) fn fit_grid(mut self, count: usize, show_names: bool, point: (i32, i32)) -> Self {
        let scale = self.scale;
        let physical = |value: f64| (value * scale).round() as u32;
        let limit = self.size;
        // 200px 给标题和两个操作按钮留出空间。图标少时不为缺席的列留白。
        let ideal_width = (24.0 + count as f64 * 74.0).max(200.0);
        self.size.width = limit.width.min(physical(ideal_width));
        // 与页面的网格最小列宽及水平留白保持一致，上下边最多三行，左右边受手柄长度限制。
        let width = f64::from(self.size.width) / scale;
        let columns = ((width - 24.0) / 62.0).floor().max(1.0) as usize;
        let rows = count.div_ceil(columns).max(1);
        let rows = if self.side.is_horizontal() {
            rows.min(3)
        } else {
            rows
        };
        let row_height = if !self.side.is_horizontal() && rows > 1 {
            // 竖排可用高度大于紧凑行高时均分余量，避免长条旁留下大块空隙。
            84.0
        } else if show_names {
            80.0
        } else {
            66.0
        };
        self.size.height = limit.height.min(physical(70.0 + row_height * rows as f64));

        // 常用位置居中。若从长手柄两端唤出，只平移到鼠标能直接进入面板的位置。
        let align = |start: i32, available: u32, length: u32, cursor: i32| {
            let slack = (available - length) as i32;
            let inset = physical(24.0).min(length / 2) as i32;
            let offset = cursor - start;
            start
                + (slack / 2)
                    .clamp(offset - length as i32 + inset, offset - inset)
                    .clamp(0, slack)
        };
        if self.side.is_horizontal() {
            self.position.x = align(self.position.x, limit.width, self.size.width, point.0);
            if self.side == Side::Bottom {
                self.position.y += (limit.height - self.size.height) as i32;
            }
        } else {
            self.position.y = align(self.position.y, limit.height, self.size.height, point.1);
            if self.side == Side::Right {
                self.position.x += (limit.width - self.size.width) as i32;
            }
        }
        self
    }
}

fn target_index(screens: &[ScreenSpec], pref: &Preference) -> Option<usize> {
    pref.monitor
        .as_ref()
        .and_then(|id| screens.iter().position(|screen| screen.id == *id))
        // 默认固定在主屏；拔掉指定显示器时也有稳定的回退位置。
        .or_else(|| screens.iter().position(|screen| screen.contains((0, 0))))
        .or_else(|| (!screens.is_empty()).then_some(0))
}

fn dragged(
    screens: &[ScreenSpec],
    saved: &Preference,
    press: Press,
    point: (i32, i32),
) -> Option<Preference> {
    let cue = press.cue;
    let (side, screen) = if press.part == Part::Move {
        let screen = screens.iter().find(|s| s.contains(point))?;
        (screen.nearest_side(point), screen)
    } else {
        (cue.side, screens.iter().find(|s| s.contains(press.origin))?)
    };
    let origin = side.along(screen.work_position.x, screen.work_position.y);
    let axis = side
        .along(screen.work_size.width, screen.work_size.height)
        .max(1) as i32;
    let along = side.along(point.0, point.1);
    let (start, length) = if press.part == Part::Move {
        // 切换方向、缩放率或屏幕时，抓住的点仍保持在绿条的相同比例处。
        let length = ((saved.length * screen.scale).round() as i32).clamp(1, axis);
        let grab = f64::from(cue.offset(press.origin)) / f64::from(cue.length());
        let start = along - origin - (f64::from(length) * grab).round() as i32;
        (start.clamp(0, axis - length), length)
    } else {
        let delta = along - side.along(press.origin.0, press.origin.1);
        let min = ((MIN_LENGTH * screen.scale).round() as i32).clamp(1, axis);
        let start = (side.along(cue.position.x, cue.position.y) - origin).clamp(0, axis - min);
        let end = (start + cue.length()).clamp(start + min, axis);
        if press.part == Part::Start {
            let moved = (start + delta).clamp(0, end - min);
            (moved, end - moved)
        } else {
            (start, (end + delta).clamp(start + min, axis) - start)
        }
    };
    let mut result = saved.clone();
    result.monitor = Some(screen.id.clone());
    result.side = side;
    result.position = (f64::from(start) + f64::from(length) * 0.5) * 100.0 / f64::from(axis);
    if press.part != Part::Move {
        result.length = (f64::from(length) / screen.scale).max(MIN_LENGTH);
    }
    Some(result)
}

const LEAVE_DELAY: Duration = Duration::from_millis(65);
const EXIT_DURATION: Duration = Duration::from_millis(125);
const EXIT_TIMEOUT: Duration = Duration::from_millis(340);
#[cfg(windows)]
const IDLE_POLL: Duration = Duration::from_millis(300);
#[cfg(windows)]
const ACTIVE_POLL: Duration = Duration::from_millis(16);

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
    leave: Leave,
    blocked: bool,
}

impl Dwell {
    fn reveal(&mut self, on_cue: bool) -> bool {
        let was_blocked = std::mem::replace(&mut self.blocked, on_cue);
        on_cue && !was_blocked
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
                // 此时指针已离开触发区，允许再次唤出，避免下一帧折返被忽略。
                *self = Self::default();
                Dismiss::Hide
            }
            _ => Dismiss::None,
        }
    }
}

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
pub(super) fn show_at(window: &tauri::WebviewWindow, dock: Dock) -> Result<(), String> {
    // 原生窗口始终透明，面板与内容共用页面内唯一的圆角轮廓和动画。
    let Dock { position, size, .. } = dock;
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
fn resolve_dark(app: &AppHandle) -> bool {
    super::store_of(app)
        .and_then(|store| store.preferences())
        .map(|prefs| super::catalog::theme_of(&prefs) != "warm")
        .unwrap_or(true)
}

#[cfg(windows)]
pub(super) fn cursor_pos() -> Option<(i32, i32)> {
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
#[link(name = "user32")]
unsafe extern "system" {
    fn GetAsyncKeyState(key: i32) -> i16;
}

#[cfg(windows)]
pub(super) fn left_is_down() -> bool {
    // SAFETY: VK_LBUTTON 只用于一次实际拖动的开始和结束判断。
    unsafe { GetAsyncKeyState(0x01) < 0 }
}

#[cfg(windows)]
fn save_position(app: &AppHandle, revision: u64, preference: &Preference) -> Result<(), String> {
    let store = super::store_of(app)?;
    let state = app.state::<LauncherState>();
    let _lock = state.edge_save.lock().map_err(|err| err.to_string())?;
    if state
        .edge_revision
        .load(std::sync::atomic::Ordering::Acquire)
        == revision
    {
        super::LauncherStore::new(&store).set_edge_preference(preference.clone())?;
    }
    Ok(())
}

#[cfg(windows)]
pub(super) async fn watch(app: AppHandle, mut preference: Preference, revision: u64) {
    use std::sync::atomic::Ordering;
    let state = app.state::<LauncherState>();
    // 仅启用贴边时预建透明窗口，首次命中无需等待 WebView 初始化。失败可在唤出时重试。
    if state.edge_revision.load(Ordering::Acquire) != revision {
        return;
    }
    if let Err(error) = super::launcher_window(&app, EDGE_LABEL) {
        eprintln!("[aaw-tools] 贴边栏预热失败：{error}");
    }
    let mut cache = super::snapshot::Cache::default();
    let mut monitors = app.available_monitors().unwrap_or_default();
    let mut screens = screen_specs_of(&monitors);
    let mut dark = resolve_dark(&app);
    let mut checked_at = Instant::now();
    let mut last_cue: Option<CueSpec> = None;
    let mut frame_time = Instant::now();
    let mut dwell = Dwell::default();
    let mut exit_sequence = None;
    let mut is_editing = false;
    let mut interval = Duration::ZERO;

    loop {
        // 绿条上的鼠标消息直接唤醒任务，空闲轮询只负责全屏、显示器变化等兜底。
        if !interval.is_zero() {
            let _ = tokio::time::timeout(interval, state.cue.changed.notified()).await;
        }
        if state.edge_revision.load(Ordering::Acquire) != revision {
            return;
        }
        interval = IDLE_POLL;
        let now = Instant::now();
        if now.duration_since(checked_at) >= Duration::from_secs(2) {
            if let Ok(fresh) = app.available_monitors() {
                monitors = fresh;
                screens = screen_specs_of(&monitors);
            }
            dark = resolve_dark(&app);
            checked_at = now;
        }

        let Some(point) = cursor_pos() else {
            continue;
        };
        let edge_hwnd = state.edge_hwnd.load(Ordering::Acquire);
        let edge_visible = hwnd_visible(edge_hwnd);
        let panel = if edge_visible {
            hwnd_outer_rect(edge_hwnd)
        } else {
            None
        };
        let center_visible = hwnd_visible(state.center_hwnd.load(Ordering::Acquire));
        let mut preview = None;
        let press = state.cue.sample(&app, point);
        if let Some(press) = press {
            interval = ACTIVE_POLL;
            let cursor = press.released.unwrap_or(point);
            let moved = cursor
                .0
                .abs_diff(press.origin.0)
                .max(cursor.1.abs_diff(press.origin.1));
            if is_editing || moved >= 3 {
                if edge_visible {
                    super::hide_edge(&app);
                }
                dwell = Dwell::default();
                exit_sequence = None;
                preview = dragged(&screens, &preference, press, cursor);
                if press.released.is_some() {
                    if let Some(next) = preview.take() {
                        match save_position(&app, revision, &next) {
                            Ok(()) => preference = next,
                            Err(error) => eprintln!("[aaw-tools] 保存贴边位置失败：{error}"),
                        }
                    }
                }
                is_editing = true;
            }
        } else {
            is_editing = false;
        }

        let current = preview.as_ref().unwrap_or(&preference);
        let target = target_index(&screens, current)
            .filter(|&index| !foreground_blocks(&monitors[index], false));
        // 用已绘制的手柄命中，透明部分不能提前唤出。只在过渡期间按帧重绘。
        let on_cue =
            last_cue.is_some_and(|cue| cue.part(point).is_some()) && state.cue.is_hit(point);
        let is_over_panel =
            panel.is_some_and(|(position, size)| contains(position, size, point.0, point.1));
        let elapsed = now.duration_since(frame_time);
        frame_time = now;
        let is_pressed = press.is_some_and(|press| press.released.is_none());
        let compact_for = if edge_visible && !is_editing {
            last_cue.map_or(Duration::ZERO, |cue| cue.advance(elapsed, is_over_panel))
        } else {
            Duration::ZERO
        };
        let desired = target.map(|index| {
            screens[index]
                .cue(current, dark)
                .aligned_to(panel)
                .with_view(compact_for, point, is_pressed)
        });
        let geometry_changed = last_cue.zip(desired).is_some_and(|(old, new)| {
            old.position != new.position || old.size != new.size || old.side != new.side
        });
        if last_cue != desired {
            cue::sync(&app, desired, revision);
            last_cue = desired;
        }
        if is_editing {
            continue;
        }
        if !left_is_down() {
            state.dock_dragging.store(false, Ordering::Release);
        }
        let (Some(index), Some(spec)) = (target, desired) else {
            if edge_visible {
                super::hide_edge(&app);
            }
            dwell = Dwell::default();
            continue;
        };

        let on_cue = on_cue && !geometry_changed;
        if edge_visible {
            interval = ACTIVE_POLL;
            dwell.blocked = true;
            if geometry_changed {
                // 显示器改变后，旧面板与新绿条不再对齐，等待新位置命中。
                super::hide_edge(&app);
                dwell = Dwell::default();
                continue;
            }
            let inside = state.dock_dragging.load(Ordering::Acquire)
                || spec.contains(point)
                || is_over_panel;
            let finished = exit_sequence == Some(state.edge_exit_finished.load(Ordering::Acquire));
            match dwell.dismiss(inside, now, finished) {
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
                Dismiss::Hide => super::hide_edge(&app),
            }
            continue;
        }

        dwell.leave = Leave::Inside;
        exit_sequence = None;
        if !on_cue || center_visible {
            dwell.reveal(false);
            continue;
        }
        interval = ACTIVE_POLL;
        // 其他应用拖动窗口、滚动条或正在显示菜单时，经过绿条也不触发。
        if !left_is_down() && !foreground_blocks(&monitors[index], true) && dwell.reveal(true) {
            let dock = screens[index].dock(spec);
            if let Err(error) = super::reveal_edge(&app, dock, revision, &mut cache) {
                eprintln!("[aaw-tools] 贴边栏显示失败：{error}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen() -> ScreenSpec {
        ScreenSpec {
            id: "primary".into(),
            screen_position: PhysicalPosition::new(0, 0),
            screen_size: PhysicalSize::new(1000, 960),
            work_position: PhysicalPosition::new(0, 0),
            work_size: PhysicalSize::new(1000, 900),
            scale: 1.0,
        }
    }

    fn press(cue: CueSpec, origin: (i32, i32)) -> Press {
        Press {
            cue,
            origin,
            part: cue.part(origin).unwrap(),
            released: None,
        }
    }

    #[test]
    fn reveals_immediately_once_and_rearms_after_leaving() {
        let mut dwell = Dwell::default();
        assert!(dwell.reveal(true));
        assert!(!dwell.reveal(true));
        assert!(!dwell.reveal(false));
        assert!(dwell.reveal(true));
    }

    #[test]
    fn cue_restores_on_the_first_frame_outside_even_while_the_panel_is_visible() {
        let screen = ScreenSpec {
            scale: 1.25,
            ..screen()
        };
        let idle = screen.cue(&Preference::default(), true);
        let inside = (900, 450);
        let outside = (100, 100);
        let frame = Duration::from_millis(16);
        let visible_length = |cue: CueSpec| {
            (0..cue.length())
                .filter(|y| cue.part((997, cue.position.y + y)).is_some())
                .count()
        };
        // 从长条直接划到工具箱外，不能在离开后又收短一次。
        assert_eq!(idle.advance(frame, false), Duration::ZERO);
        let short = idle.with_view(idle.advance(cue::CUE_DURATION, true), inside, false);
        assert_eq!(visible_length(short), 50);
        let mut dwell = Dwell::default();
        let now = Instant::now();
        assert_eq!(dwell.dismiss(false, now, false), Dismiss::None);
        let first = idle.with_view(short.advance(frame, false), outside, false);
        assert!((51..400).contains(&visible_length(first)));
        // 即使没有收到面板退场回调，橙条也应在 100ms 内恢复。
        let elapsed = Duration::from_millis(100);
        assert_eq!(dwell.dismiss(false, now + elapsed, false), Dismiss::Start);
        let restored = idle.with_view(first.advance(elapsed - frame, false), outside, false);
        assert_eq!(visible_length(restored), 400);
    }

    #[test]
    fn cue_reverses_from_the_current_length_and_catches_up_after_a_slow_frame() {
        let idle = screen().cue(&Preference::default(), true);
        let step = cue::CUE_DURATION / 4;
        let midway = idle.with_view(idle.advance(step * 2, true), (900, 450), false);
        let returning = idle.with_view(midway.advance(step, false), (100, 100), false);
        assert_eq!(returning.advance(step, true), step * 2);
        assert_eq!(returning.advance(step, false), Duration::ZERO);
        assert_eq!(returning.advance(step * 5, true), cue::CUE_DURATION);
        // 在两端重新抓取时立即给出完整拖动区域，下一帧从全长开始。
        let hovered = midway.with_view(step * 2, (999, 300), false);
        assert_eq!(hovered.part((999, 300)), Some(Part::Start));
        assert_eq!(hovered.advance(step, true), step);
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
        assert_eq!(
            dwell.dismiss(false, now + LEAVE_DELAY, false),
            Dismiss::None
        );
        let start = now + LEAVE_DELAY * 2;
        assert_eq!(dwell.dismiss(false, start, false), Dismiss::Start);
        assert_eq!(
            dwell.dismiss(false, start + EXIT_DURATION, false),
            Dismiss::None
        );
        let hidden = start + EXIT_DURATION;
        assert_eq!(dwell.dismiss(false, hidden, true), Dismiss::Hide);
        // 指针可能在收起后的第一次采样就已回到边缘。
        assert!(dwell.reveal(true));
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
        assert_eq!(
            dwell.dismiss(false, next_start + EXIT_TIMEOUT, false),
            Dismiss::Hide
        );
    }

    #[test]
    fn cue_and_dock_share_an_edge_without_overlap_or_gap() {
        let screen = screen();
        for (side, start, dock, size) in [
            (Side::Left, (0, 290), (5, 290), (246, 320)),
            (Side::Right, (995, 290), (749, 290), (246, 320)),
            (Side::Top, (340, 0), (340, 5), (320, 308)),
            (Side::Bottom, (340, 895), (340, 587), (320, 308)),
        ] {
            let pref = Preference {
                side,
                ..Preference::default()
            };
            let cue = screen.cue(&pref, true);
            assert_eq!(cue.position, PhysicalPosition::new(start.0, start.1));
            let popup = screen.dock(cue);
            assert_eq!(popup.position, PhysicalPosition::new(dock.0, dock.1));
            assert_eq!(popup.size, PhysicalSize::new(size.0, size.1));
            for point in [
                (0, 0),
                (999, 0),
                (999, 899),
                (0, 899),
                (500, 900),
                (1000, 450),
            ] {
                assert!(cue.part(point).is_none(), "{side:?} {point:?}");
            }
            assert!(contains(
                popup.position,
                popup.size,
                dock.0 + size.0 as i32 - 1,
                dock.1 + size.1 as i32 - 1
            ));
        }
    }

    #[test]
    fn moving_to_a_scaled_negative_monitor_preserves_grab_and_pins_the_screen() {
        let screens = [
            ScreenSpec {
                id: "other".into(),
                screen_position: PhysicalPosition::new(-1000, -300),
                work_position: PhysicalPosition::new(-1000, -300),
                scale: 1.5,
                ..screen()
            },
            screen(),
        ];
        let pref = Preference::default();
        assert_eq!(target_index(&screens, &pref), Some(1));
        let grab = press(screens[1].cue(&pref, true), (999, 370));
        for (point, side, position) in [
            ((-1000, 0), Side::Left, (-1000, -120)),
            ((-1, 0), Side::Right, (-8, -120)),
            ((-500, -300), Side::Top, (-620, -300)),
            ((-500, 630), Side::Bottom, (-620, 592)),
        ] {
            let next = dragged(&screens, &pref, grab, point).unwrap();
            assert_eq!(next.side, side);
            assert_eq!(target_index(&screens, &next), Some(0));
            assert_eq!(target_index(&screens[1..], &next), Some(0));
            let next_cue = screens[0].cue(&next, true);
            assert_eq!(next_cue.length(), 480);
            assert_eq!(
                next_cue.position,
                PhysicalPosition::new(position.0, position.1)
            );
            let dock = screens[0].dock(next_cue);
            assert!(dock.position.x >= -1000 && dock.position.y >= -300);
            assert!(dock.position.x + dock.size.width as i32 <= 0);
            assert!(dock.position.y + dock.size.height as i32 <= 600);
        }
    }

    #[test]
    fn dragging_from_top_to_right_rotates_hit_area_and_grid_together() {
        let screen = ScreenSpec {
            screen_size: PhysicalSize::new(1920, 1080),
            work_size: PhysicalSize::new(1920, 1020),
            scale: 1.25,
            ..screen()
        };
        let screens = std::slice::from_ref(&screen);
        let pref = Preference {
            side: Side::Top,
            cue_color: Some("#e68a30".into()),
            opacity: 91,
            ..Preference::default()
        };
        let top = screen.cue(&pref, true);
        let origin = (960, 2);
        let target = (1919, 574);
        assert_eq!(top.size, PhysicalSize::new(400, 6));
        let moved = dragged(screens, &pref, press(top, origin), target).unwrap();
        let right = screen.cue(&moved, true);
        assert_eq!(right.side, Side::Right);
        assert_eq!(right.size, PhysicalSize::new(6, 400));
        assert_eq!(right.position, PhysicalPosition::new(1914, 374));
        assert_eq!(right.part(origin), None);
        for (point, part) in [
            ((1919, 373), None),
            ((1919, 390), Some(Part::Start)),
            (target, Some(Part::Move)),
            ((1919, 752), Some(Part::End)),
            ((1919, 774), None),
            ((1913, 574), None),
        ] {
            assert_eq!(right.part(point), part);
            // 即使工具箱已展开，移回竖条后整段都能操作，不能只剩几截。
            let hovered = right.with_view(cue::CUE_DURATION, point, false);
            assert_eq!(hovered.part(point), part);
        }
        let panel = screen.dock(right).fit_grid(7, false, (1919, 390));
        assert_eq!(panel.size, PhysicalSize::new(308, 400));
        assert_eq!(panel.position, PhysicalPosition::new(1606, 374));
        let handle = right
            .aligned_to(Some((panel.position, panel.size)))
            .with_view(cue::CUE_DURATION, (1760, 495), false);
        assert_eq!(handle.part((1919, 390)), None);
        assert_eq!(handle.part(target), Some(Part::Move));
        let back = dragged(screens, &moved, press(handle, target), origin).unwrap();
        assert_eq!(screen.cue(&back, true), top);
    }

    #[test]
    fn resizing_keeps_the_other_end_fixed_at_fractional_scale_and_clamps_to_work_area() {
        let screens = [ScreenSpec {
            scale: 1.25,
            ..screen()
        }];
        let pref = Preference::default();
        let cue = screens[0].cue(&pref, true);
        assert_eq!(cue.position.y, 250);
        assert_eq!(cue.length(), 400);
        for (origin, target, start, end) in [
            (256, 109, 103, 650),
            (256, -100, 0, 650),
            (256, 800, 380, 650),
            (644, 690, 250, 696),
            (644, 1000, 250, 900),
            (644, 120, 250, 520),
        ] {
            let grab = press(cue, (996, origin));
            let next = dragged(&screens, &pref, grab, (996, target)).unwrap();
            let result = screens[0].cue(&next, true);
            assert_eq!(result.position.y, start);
            assert_eq!(result.position.y + result.length(), end);
        }
    }

    #[test]
    fn horizontal_grid_fits_available_rows_and_keeps_the_contact_edge() {
        let screen = screen();
        for side in [Side::Top, Side::Bottom] {
            let cue = screen.cue(
                &Preference {
                    side,
                    ..Preference::default()
                },
                true,
            );
            let dock = screen.dock(cue);
            for (count, labels, height) in [
                (4, false, 136),
                (7, false, 202),
                (7, true, 230),
                (300, false, 268),
                (300, true, 308),
            ] {
                let fitted = dock.fit_grid(count, labels, (500, 450));
                assert_eq!(fitted.size.height, height);
                assert_eq!(fitted.size.width, cue.size.width);
                if side == Side::Bottom {
                    assert_eq!(fitted.position.y + height as i32, cue.position.y);
                } else {
                    assert_eq!(fitted.position.y, dock.position.y);
                }
            }
        }
    }

    #[test]
    fn compact_grid_keeps_the_entry_point_and_handle_on_all_four_sides() {
        for side in [Side::Top, Side::Bottom, Side::Left, Side::Right] {
            let screen = ScreenSpec {
                work_position: PhysicalPosition::new(-1000, -300),
                scale: 1.25,
                ..screen()
            };
            let pref = Preference {
                side,
                length: 640.0,
                ..Preference::default()
            };
            let cue = screen.cue(&pref, true);
            let dock = screen.dock(cue);
            // 取靠屏幕外侧的像素，同时验证原长条和收短后的手柄。
            let here = |along| match side {
                Side::Top => (cue.position.x + along, cue.position.y + 1),
                Side::Bottom => (
                    cue.position.x + along,
                    cue.position.y + cue.size.height as i32 - 2,
                ),
                Side::Left => (cue.position.x + 1, cue.position.y + along),
                Side::Right => (
                    cue.position.x + cue.size.width as i32 - 2,
                    cue.position.y + along,
                ),
            };
            for (count, names, width, height) in [
                (1, false, 250, 170),
                (2, false, 250, 170),
                (3, false, 308, 170),
                (3, true, 308, 188),
                (7, false, 308, 403),
            ] {
                for offset in [6, cue.length() / 2, cue.length() - 7] {
                    let point = here(offset);
                    let fitted = dock.fit_grid(count, names, point);
                    let pos = fitted.position;
                    let size = fitted.size;
                    let expected = if count == 7 && side.is_horizontal() {
                        PhysicalSize::new(678, 170)
                    } else {
                        PhysicalSize::new(width, height)
                    };
                    assert_eq!(size, expected);
                    let start = cue.offset((pos.x, pos.y));
                    let span = side.along(size.width, size.height) as i32;
                    assert!(start >= 0 && start + span <= cue.length());
                    assert!((start..start + span).contains(&offset));
                    match side {
                        Side::Left => assert_eq!(pos.x, dock.position.x),
                        Side::Right => assert_eq!(pos.x + size.width as i32, cue.position.x),
                        Side::Top => assert_eq!(pos.y, dock.position.y),
                        Side::Bottom => assert_eq!(pos.y + size.height as i32, cue.position.y),
                    }
                    let center = here(start + span / 2);
                    let aligned = cue.aligned_to(Some((pos, size)));
                    let open =
                        aligned.with_view(cue::CUE_DURATION, (pos.x + 20, pos.y + 20), false);
                    assert_eq!(open.part(center), Some(Part::Move));
                    assert_eq!(open.part(here(8)), None);
                    assert_eq!(open.part(here(cue.length() - 8)), None);
                    let hovered = aligned.with_view(cue::CUE_DURATION, point, false);
                    assert_eq!(hovered.part(here(8)), Some(Part::Start));
                    assert_eq!(hovered.part(here(cue.length() - 8)), Some(Part::End));
                }
            }
        }
    }

    #[test]
    fn cue_color_survives_settings_and_drag_until_reset() {
        let settings: Preference = serde_json::from_value(serde_json::json!({
            "enabled": true, "cueColor": "#CE06aB"
        }))
        .unwrap();
        let saved = Preference::default().with_settings(&settings.normalized());
        let screens = [screen()];
        let grab = press(screens[0].cue(&saved, true), (999, 450));
        let moved = dragged(&screens, &saved, grab, (400, 0)).unwrap();
        assert_eq!(serde_json::to_value(&moved).unwrap()["cueColor"], "#ce06ab");
        let reset = moved.with_settings(&Preference::default());
        assert_eq!(reset.side, Side::Top);
        assert!(
            serde_json::to_value(reset)
                .unwrap()
                .get("cueColor")
                .is_none()
        );
    }

    #[test]
    fn invalid_colors_fall_back_to_theme_without_losing_other_settings() {
        use serde_json::json;
        for color in [
            json!(null),
            json!(123),
            json!("#abc"),
            json!("123456"),
            json!("#+12345"),
            json!("#f0aaz0"),
            json!("#aabbccdd"),
            json!(" #112233"),
        ] {
            let pref: Preference = serde_json::from_value(json!({
                "enabled": true, "length": 416, "cueColor": color
            }))
            .unwrap();
            let pref = pref.normalized();
            assert_eq!(pref.cue_color, None);
            assert!(pref.enabled);
            assert_eq!(pref.length, 416.0);
        }
    }

    #[test]
    fn old_fields_do_not_expand_the_hit_area_or_overwrite_dragged_geometry() {
        let old = serde_json::from_str::<Preference>(
            r#"{"enabled":true,"delayMs":1000,"position":70,"side":"bottom","monitor":"auto","triggerSpan":100,"cue":false,"opacity":3}"#
        ).unwrap().normalized();
        assert_eq!(old.monitor, None);
        assert_eq!(old.length, 320.0);
        assert_eq!(old.opacity, 20);
        assert!(!old.show_names);
        let updated = old.with_settings(&Preference {
            show_names: true,
            ..Preference::default()
        });
        assert_eq!(updated.side, Side::Bottom);
        assert_eq!(updated.position, 70.0);
        assert_eq!(updated.opacity, 88);
        assert!(!updated.enabled);
        let value = serde_json::to_value(&updated).unwrap();
        assert_eq!(value["showNames"], true);
        assert!(value.get("delayMs").is_none() && value.get("triggerSpan").is_none());
    }
}
