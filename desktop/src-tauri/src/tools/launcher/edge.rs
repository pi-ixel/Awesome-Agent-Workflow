//! 贴边条与工具面板按各自的逻辑尺寸布局，共用显示器工作区物理坐标。

use std::time::{Duration, Instant};

use super::cue::{self, CueSpec, Part, Press};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{PhysicalPosition, PhysicalSize};

const MIN_LENGTH: f64 = 64.0;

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
        deserialize_with = "read_grid_size"
    )]
    pub columns: Option<u8>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "read_grid_size"
    )]
    pub rows: Option<u8>,
}

// 单个行列值损坏时回退到自动布局，避免整份贴边偏好被重置。
fn read_grid_size<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<u8>, D::Error> {
    Ok(serde_json::Value::deserialize(input)?
        .as_i64()
        .map(|value| value.clamp(1, 8) as u8))
}

#[derive(Default, Deserialize)]
pub struct GeometryUpdate {
    monitor: Option<String>,
    side: Option<Side>,
    position: Option<f64>,
    length: Option<f64>,
}

impl Default for Preference {
    fn default() -> Self {
        Self {
            enabled: false,
            side: Side::Right,
            position: 50.0,
            length: 160.0,
            monitor: None,
            opacity: 88,
            show_names: false,
            columns: None,
            rows: None,
        }
    }
}

impl Preference {
    pub fn normalized(self) -> Self {
        let (columns, rows) = self.columns.zip(self.rows).unzip();
        let monitor = self
            .monitor
            .map(|item| item.trim().to_owned())
            .filter(|item| !item.is_empty() && item != "auto");
        Self {
            position: self.position.clamp(0.0, 100.0),
            length: self.length.max(MIN_LENGTH),
            monitor,
            opacity: self.opacity.clamp(20, 100),
            columns,
            rows,
            ..self
        }
    }

    // 贴边条可能在设置页打开期间被拖动。只覆盖这次明确调整的几何字段。
    pub(super) fn with_settings(self, settings: &Self, geometry: Option<GeometryUpdate>) -> Self {
        let geometry = geometry.unwrap_or_default();
        Self {
            enabled: settings.enabled,
            opacity: settings.opacity,
            show_names: settings.show_names,
            columns: settings.columns,
            rows: settings.rows,
            monitor: geometry.monitor.or(self.monitor),
            side: geometry.side.unwrap_or(self.side),
            position: geometry.position.unwrap_or(self.position),
            length: geometry.length.unwrap_or(self.length),
        }
        .normalized()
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

    fn anchor(&self, cue: CueSpec) -> Anchor<'_> {
        Anchor { screen: self, cue }
    }

    fn display(&self) -> Value {
        json!({
            "id": self.id,
            "primary": self.contains((0, 0)),
            "x": self.screen_position.x,
            "y": self.screen_position.y,
            "width": self.screen_size.width,
            "height": self.screen_size.height,
            "workX": self.work_position.x,
            "workY": self.work_position.y,
            "workWidth": self.work_size.width,
            "workHeight": self.work_size.height,
            "scale": self.scale,
        })
    }

    fn logical_area(&self) -> Value {
        let logical = |pixels| (f64::from(pixels) / self.scale).floor() as u32;
        json!({
            "width": logical(self.work_size.width),
            "height": logical(self.work_size.height),
        })
    }
}

pub(super) struct Anchor<'a> {
    screen: &'a ScreenSpec,
    cue: CueSpec,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Dock {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}

impl Anchor<'_> {
    pub(super) fn fit_grid(&self, count: usize, settings: &Preference, point: (i32, i32)) -> Dock {
        let scale = self.screen.scale;
        let physical = |value: f64| (value * scale).round() as u32;
        let cue = self.cue;
        let side = cue.side;
        let origin = self.screen.work_position;
        let mut limit = self.screen.work_size;
        if side.is_horizontal() {
            limit.height = limit.height.saturating_sub(cue.size.height).max(1);
        } else {
            limit.width = limit.width.saturating_sub(cue.size.width).max(1);
        }

        // 与前端保持一致，200px 留给标题和两个操作按钮，窄屏按最小列宽折行。
        let (columns, rows) = settings
            .columns
            .zip(settings.rows)
            .unwrap_or(if side.is_horizontal() { (4, 3) } else { (3, 4) });
        let capacity = ((f64::from(limit.width) / scale - 24.0) / 62.0).floor() as usize;
        let columns = count.min(usize::from(columns)).min(capacity).max(1);
        let rows = count.div_ceil(columns).min(usize::from(rows)).max(1);
        let row_height = if settings.show_names { 80.0 } else { 66.0 };
        let size = PhysicalSize::new(
            limit
                .width
                .min(physical((24.0 + 74.0 * columns as f64).max(200.0))),
            limit.height.min(physical(70.0 + row_height * rows as f64)),
        );

        // 优先对齐感应区中心，长条两端唤出时平移到鼠标可直接进入的位置。
        let center = side.along(cue.position.x, cue.position.y) + cue.length() / 2;
        let align = |start: i32, available: u32, length: u32, cursor: i32| {
            let inset = physical(24.0).min(length / 2) as i32;
            (center - length as i32 / 2)
                .clamp(cursor - length as i32 + inset, cursor - inset)
                .clamp(start, start + (available - length) as i32)
        };
        let mut position = cue.position;
        if side.is_horizontal() {
            position.x = align(origin.x, limit.width, size.width, point.0);
            position.y += if side == Side::Top {
                cue.size.height as i32
            } else {
                -(size.height as i32)
            };
        } else {
            position.y = align(origin.y, limit.height, size.height, point.1);
            position.x += if side == Side::Left {
                cue.size.width as i32
            } else {
                -(size.width as i32)
            };
        }
        Dock { position, size }
    }
}

fn target_index(screens: &[ScreenSpec], monitor: Option<&str>) -> Option<usize> {
    monitor
        .and_then(|id| screens.iter().position(|screen| screen.id == id))
        // 默认固定在主屏；拔掉指定显示器时也有稳定的回退位置。
        .or_else(|| screens.iter().position(|screen| screen.contains((0, 0))))
        .or_else(|| (!screens.is_empty()).then_some(0))
}

fn add_displays(payload: &mut Value, screens: &[ScreenSpec]) {
    // 显示器布局保留物理坐标。拔屏时只回退实际工作区，保留已选显示器以便重连。
    let index = target_index(screens, payload["edge"]["monitor"].as_str());
    payload["edgeArea"] = index.map_or(Value::Null, |index| screens[index].logical_area());
    payload["edgeDisplays"] = Value::Array(screens.iter().map(ScreenSpec::display).collect());
}

#[cfg(windows)]
pub(super) fn attach_displays(app: &AppHandle, payload: &mut Value) {
    let monitors = app.available_monitors().unwrap_or_default();
    add_displays(payload, &screen_specs_of(&monitors));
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
        // 切换方向、缩放率或屏幕时，抓住的点仍保持在贴边条的相同比例处。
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
    // 对比生效的显示器而非按下位置，兼容从预览屏直接拖动和离线回退。
    if target_index(screens, saved.monitor.as_deref())
        .is_some_and(|index| screens[index].id != screen.id)
    {
        result.monitor = Some(screen.id.clone());
    }
    result.side = side;
    result.position = (f64::from(start) + f64::from(length) * 0.5) * 100.0 / f64::from(axis);
    if press.part != Part::Move {
        result.length = (f64::from(length) / screen.scale).max(MIN_LENGTH);
    }
    Some(result)
}

const LEAVE_DELAY: Duration = Duration::from_millis(36);
const EXIT_DURATION: Duration = Duration::from_millis(180);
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
            Leave::Waiting(since) if now.duration_since(since) < LEAVE_DELAY => Dismiss::None,
            _ => self.close(now, animation_finished),
        }
    }

    // 主动关闭跳过移出防抖。减少动态效果时页面会立即回报，不再多等一段动画时间。
    fn close(&mut self, now: Instant, animation_finished: bool) -> Dismiss {
        match self.leave {
            // 设置窗口可能正在抢占展示锁。原生窗口隐藏成功前保留退场回执，重试时不重播动画。
            Leave::Exiting(since)
                if animation_finished || now.duration_since(since) >= EXIT_TIMEOUT =>
            {
                Dismiss::Hide
            }
            Leave::Exiting(_) => Dismiss::None,
            _ => {
                self.leave = Leave::Exiting(now);
                Dismiss::Start
            }
        }
    }

    fn hidden(&mut self, on_cue: bool) {
        self.leave = Leave::Inside;
        // 主动收起时若鼠标仍在条上，必须先离开才能再次唤出。
        self.blocked = on_cue;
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
    let Dock { position, size } = dock;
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
pub(super) fn center_visible(state: &LauncherState) -> bool {
    hwnd_visible(state.center_hwnd.load(std::sync::atomic::Ordering::Acquire))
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
fn save_position(app: &AppHandle, revision: u64, preference: &Preference) -> Result<bool, String> {
    let store = super::store_of(app)?;
    let state = app.state::<LauncherState>();
    let _lock = state.edge_save.lock().map_err(|err| err.to_string())?;
    if state
        .edge_revision
        .load(std::sync::atomic::Ordering::Acquire)
        != revision
    {
        return Ok(false);
    }
    super::LauncherStore::new(&store).set_edge_preference(preference.clone())?;
    Ok(true)
}

// 真实拖动优先于设置页预览。松手后在下一次页面回执前也保留刚保存的位置。
fn settings_preview(
    preview: &mut Option<Preference>,
    center_visible: bool,
    drag_saved: Option<&Preference>,
) -> Option<Preference> {
    if !center_visible {
        *preview = None;
    } else if let (Some(current), Some(saved)) = (preview.as_mut(), drag_saved) {
        current.clone_from(saved);
    }
    preview.clone()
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
    // 新监听任务可能接手旧手柄，即便首帧目标为隐藏也要同步一次。
    let mut needs_sync = true;
    let mut dwell = Dwell::default();
    let mut exit_sequence = None;
    let mut is_editing = false;
    let mut interval = Duration::ZERO;

    loop {
        // 贴边条上的鼠标消息直接唤醒任务，空闲轮询只负责全屏、显示器变化等兜底。
        if !interval.is_zero() {
            let _ = tokio::time::timeout(interval, state.cue.changed.notified()).await;
        }
        if state.edge_revision.load(Ordering::Acquire) != revision {
            return;
        }
        interval = IDLE_POLL;
        let now = Instant::now();
        let mut displays_changed = false;
        if now.duration_since(checked_at) >= Duration::from_secs(2) {
            if let Ok(fresh) = app.available_monitors() {
                monitors = fresh;
                let updated = screen_specs_of(&monitors);
                displays_changed = screens != updated;
                screens = updated;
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
        let mut drag_preview = None;
        let mut drag_saved = false;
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
                drag_preview = dragged(&screens, &preference, press, cursor);
                if press.released.is_some() {
                    if let Some(next) = drag_preview.take() {
                        match save_position(&app, revision, &next) {
                            Ok(true) => {
                                preference = next;
                                drag_saved = true;
                            }
                            Ok(false) => return,
                            Err(error) => eprintln!("[aaw-tools] 保存贴边位置失败：{error}"),
                        }
                    }
                }
                is_editing = true;
            }
        } else {
            is_editing = false;
        }

        let center_visible = center_visible(&state);
        let preview = state.edge_preview.lock().ok().and_then(|mut slot| {
            settings_preview(&mut slot, center_visible, drag_saved.then_some(&preference))
        });
        if center_visible
            && (displays_changed || drag_saved)
            && state.edge_revision.load(Ordering::Acquire) == revision
            && let Some(window) = app.get_webview_window(super::LABEL)
        {
            // 不持有保存锁或预览锁调用 WebView，避免页面回调与主线程互相等待。
            let mut payload = json!({"edge": preference});
            add_displays(&mut payload, &screens);
            let _ = window.eval(format!("window.__launcherEdgeDisplays?.({payload})"));
        }
        let current = drag_preview
            .as_ref()
            .or(preview.as_ref())
            .unwrap_or(&preference);
        let target = target_index(&screens, current.monitor.as_deref())
            .filter(|&index| !foreground_blocks(&monitors[index], false));
        // 只响应已绘制的手柄，圆角透明部分不能提前唤出。
        let on_cue =
            last_cue.is_some_and(|cue| cue.part(point).is_some()) && state.cue.is_hit(point);
        let is_over_panel =
            panel.is_some_and(|(position, size)| contains(position, size, point.0, point.1));
        let is_pressed = press.is_some_and(|press| press.released.is_none());
        let desired = target.map(|index| {
            screens[index]
                .cue(current, dark)
                .with_preview(preview.is_some())
                .with_pressed(is_pressed)
        });
        let geometry_changed = last_cue.zip(desired).is_some_and(|(old, new)| {
            old.position != new.position || old.size != new.size || old.side != new.side
        });
        if needs_sync || last_cue != desired {
            cue::sync(&app, desired, revision);
            needs_sync = false;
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
                // 显示器改变后，旧面板与新贴边条不再对齐，等待新位置命中。
                super::hide_edge(&app);
                dwell = Dwell::default();
                continue;
            }
            let inside = state.dock_dragging.load(Ordering::Acquire)
                || spec.contains(point)
                || is_over_panel;
            let finished = exit_sequence == Some(state.edge_exit_finished.load(Ordering::Acquire));
            let action = if state.edge_close_requested.load(Ordering::Acquire) {
                dwell.close(now, finished)
            } else {
                dwell.dismiss(inside, now, finished)
            };
            match action {
                Dismiss::None => {}
                Dismiss::Start => {
                    let sequence = state.edge_motion_sequence.fetch_add(1, Ordering::AcqRel) + 1;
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
                    if super::hide_edge(&app) {
                        dwell.hidden(on_cue);
                    }
                }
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
        // 其他应用拖动窗口、滚动条或正在显示菜单时，经过贴边条也不触发。
        if !left_is_down() && !foreground_blocks(&monitors[index], true) && dwell.reveal(true) {
            let anchor = screens[index].anchor(spec);
            if let Err(error) = super::reveal_edge(&app, anchor, revision, &mut cache) {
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
        dwell.hidden(false);
        // 指针可能在收起后的第一次采样就已回到边缘。
        assert!(dwell.reveal(true));
    }

    #[test]
    fn manual_close_skips_the_hover_delay_and_uses_the_current_exit() {
        let mut dwell = Dwell::default();
        let now = Instant::now();
        assert_eq!(dwell.dismiss(false, now, false), Dismiss::None);
        assert_eq!(dwell.close(now, false), Dismiss::Start);
        assert_eq!(dwell.close(now, false), Dismiss::None);
        assert_eq!(dwell.close(now, true), Dismiss::Hide);
        // 上一帧隐藏失败时，下一帧继续隐藏，不能发起已经播放过的动画。
        assert_eq!(
            dwell.close(now + Duration::from_millis(16), true),
            Dismiss::Hide
        );
        dwell.hidden(true);
        assert!(!dwell.reveal(true));
        assert!(!dwell.reveal(false));
        assert!(dwell.reveal(true));
        assert_eq!(dwell.close(now, false), Dismiss::Start);
        assert_eq!(dwell.close(now + EXIT_TIMEOUT, false), Dismiss::Hide);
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
            (Side::Left, (0, 370), (5, 283), (246, 334)),
            (Side::Right, (995, 370), (749, 283), (246, 334)),
            (Side::Top, (420, 0), (340, 5), (320, 268)),
            (Side::Bottom, (420, 895), (340, 627), (320, 268)),
        ] {
            let pref = Preference {
                side,
                ..Preference::default()
            };
            let cue = screen.cue(&pref, true);
            assert_eq!(cue.position, PhysicalPosition::new(start.0, start.1));
            let popup = screen.anchor(cue).fit_grid(13, &pref, (500, 450));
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
    fn display_snapshot_preserves_physical_coordinates_and_uses_selected_work_area() {
        let screens = [
            ScreenSpec {
                id: "left".into(),
                screen_position: PhysicalPosition::new(-1920, -240),
                screen_size: PhysicalSize::new(1920, 1080),
                work_position: PhysicalPosition::new(-1860, -240),
                work_size: PhysicalSize::new(1860, 1080),
                scale: 1.5,
            },
            screen(),
        ];
        let mut payload = json!({"edge": {"monitor":"left"}});
        add_displays(&mut payload, &screens);
        assert_eq!(
            payload["edgeDisplays"][0],
            json!({
                "id":"left", "primary":false, "scale":1.5,
                "x":-1920, "y":-240, "width":1920, "height":1080,
                "workX":-1860, "workY":-240, "workWidth":1860, "workHeight":1080
            })
        );
        assert_eq!(payload["edgeDisplays"][1]["primary"], true);
        assert_eq!(payload["edgeArea"], json!({"width":1240,"height":720}));
        add_displays(&mut payload, &screens[1..]);
        assert_eq!(payload["edgeArea"], json!({"width":1000,"height":900}));
        assert_eq!(payload["edge"]["monitor"], "left");
        add_displays(&mut payload, &screens);
        assert_eq!(payload["edgeArea"], json!({"width":1240,"height":720}));
        add_displays(&mut payload, &[]);
        assert_eq!(payload["edgeDisplays"], json!([]));
        assert!(payload["edgeArea"].is_null());
    }

    #[test]
    fn only_explicit_selection_or_cross_screen_drag_changes_monitor() {
        let settings = Preference {
            enabled: true,
            ..Preference::default()
        };
        let select = |id| Some(serde_json::from_value(json!({"monitor":id})).unwrap());
        let selected = Preference::default().with_settings(&settings, select("other"));
        assert_eq!(selected.monitor.as_deref(), Some("other"));
        let screens = [screen()];
        let cue = screens[0].cue(&selected, true);
        // 副屏离线，拖动主屏上的临时贴边条或只调长度，都不应覆盖原来的选屏。
        for origin in [(999, 450), (999, 380)] {
            let moved = dragged(&screens, &selected, press(cue, origin), (999, 320)).unwrap();
            assert_eq!(moved.monitor.as_deref(), Some("other"));
        }
        let automatic = selected.with_settings(&settings, select("auto"));
        assert_eq!(automatic.monitor, None);
        assert_eq!(
            target_index(&screens, automatic.monitor.as_deref()),
            Some(0)
        );
    }

    #[test]
    fn preview_tracks_saved_drag_and_never_survives_a_hidden_center() {
        let mut preview = Some(Preference {
            side: Side::Top,
            ..Preference::default()
        });
        let saved = Preference {
            side: Side::Left,
            monitor: Some("other".into()),
            ..Preference::default()
        };
        assert_eq!(
            settings_preview(&mut preview, true, None).unwrap().side,
            Side::Top
        );
        assert_eq!(
            settings_preview(&mut preview, true, Some(&saved)).as_ref(),
            Some(&saved)
        );
        assert_eq!(settings_preview(&mut preview, false, None), None);
        assert_eq!(settings_preview(&mut preview, true, Some(&saved)), None);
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
        let pref = Preference {
            length: 320.0,
            ..Preference::default()
        };
        assert_eq!(target_index(&screens, pref.monitor.as_deref()), Some(1));
        assert_eq!(
            screens[0].logical_area(),
            serde_json::json!({"width":666,"height":600})
        );
        // 预览已经移到副屏、设置尚未保存时，从副屏直接拖动应留在副屏。
        let preview = screens[0].cue(&pref, true).with_preview(true);
        let moved = dragged(&screens, &pref, press(preview, (-1, 150)), (-1, 240)).unwrap();
        assert_eq!(moved.monitor.as_deref(), Some("other"));
        let grab = press(screens[1].cue(&pref, true), (999, 370));
        for (point, side, position) in [
            ((-1000, 0), Side::Left, (-1000, -120)),
            ((-1, 0), Side::Right, (-8, -120)),
            ((-500, -300), Side::Top, (-620, -300)),
            ((-500, 630), Side::Bottom, (-620, 592)),
        ] {
            let next = dragged(&screens, &pref, grab, point).unwrap();
            assert_eq!(next.side, side);
            assert_eq!(target_index(&screens, next.monitor.as_deref()), Some(0));
            assert_eq!(
                target_index(&screens[1..], next.monitor.as_deref()),
                Some(0)
            );
            let next_cue = screens[0].cue(&next, true);
            assert_eq!(next_cue.length(), 480);
            assert_eq!(
                next_cue.position,
                PhysicalPosition::new(position.0, position.1)
            );
            let dock = screens[0].anchor(next_cue).fit_grid(50, &next, point);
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
            length: 320.0,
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
            assert_eq!(right.with_pressed(true).part(point), part);
        }
        let panel = screen.anchor(right).fit_grid(7, &moved, (1919, 390));
        assert_eq!(panel.size, PhysicalSize::new(308, 335));
        assert_eq!(panel.position, PhysicalPosition::new(1606, 360));
        let back = dragged(screens, &moved, press(right, target), origin).unwrap();
        assert_eq!(screen.cue(&back, true), top);
    }

    #[test]
    fn resizing_keeps_the_other_end_fixed_at_fractional_scale_and_clamps_to_work_area() {
        let screens = [ScreenSpec {
            scale: 1.25,
            ..screen()
        }];
        let pref = Preference {
            length: 320.0,
            ..Preference::default()
        };
        let cue = screens[0].cue(&pref, true);
        assert_eq!(cue.position.y, 250);
        assert_eq!(cue.length(), 400);
        for (origin, target, start, end) in [
            (256, 109, 103, 650),
            (256, -100, 0, 650),
            (256, 800, 570, 650),
            (644, 690, 250, 696),
            (644, 1000, 250, 900),
            (644, 120, 250, 330),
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
            let mut pref = Preference {
                side,
                ..Preference::default()
            };
            let cue = screen.cue(&pref, true);
            let anchor = screen.anchor(cue);
            for (count, labels, height) in [
                (4, false, 136),
                (7, false, 202),
                (7, true, 230),
                (300, false, 268),
                (300, true, 310),
            ] {
                pref.show_names = labels;
                let fitted = anchor.fit_grid(count, &pref, (500, 450));
                assert_eq!(fitted.size.height, height);
                assert_eq!(fitted.size.width, 320);
                if side == Side::Bottom {
                    assert_eq!(fitted.position.y + height as i32, cue.position.y);
                } else {
                    assert_eq!(fitted.position.y, cue.position.y + cue.size.height as i32);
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
            let mut pref = Preference {
                side,
                length: 640.0,
                ..Preference::default()
            };
            let cue = screen.cue(&pref, true);
            let anchor = screen.anchor(cue);
            // 靠近两端唤出小面板时，整条仍可操作，两个调节区留在原位。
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
                (7, false, 308, 335),
            ] {
                pref.show_names = names;
                for offset in [6, cue.length() / 2, cue.length() - 7] {
                    let point = here(offset);
                    let fitted = anchor.fit_grid(count, &pref, point);
                    let pos = fitted.position;
                    let size = fitted.size;
                    let expected = if count == 7 && side.is_horizontal() {
                        PhysicalSize::new(400, 253)
                    } else {
                        PhysicalSize::new(width, height)
                    };
                    assert_eq!(size, expected);
                    let start = cue.offset((pos.x, pos.y));
                    let span = side.along(size.width, size.height) as i32;
                    assert!(pos.x >= -1000 && pos.x + size.width as i32 <= 0);
                    assert!(pos.y >= -300 && pos.y + size.height as i32 <= 600);
                    assert!((start..start + span).contains(&offset));
                    match side {
                        Side::Left => assert_eq!(pos.x, cue.position.x + cue.size.width as i32),
                        Side::Right => assert_eq!(pos.x + size.width as i32, cue.position.x),
                        Side::Top => assert_eq!(pos.y, cue.position.y + cue.size.height as i32),
                        Side::Bottom => assert_eq!(pos.y + size.height as i32, cue.position.y),
                    }
                    let center = here(start + span / 2);
                    assert_eq!(cue.part(center), Some(Part::Move));
                    assert_eq!(cue.part(here(8)), Some(Part::Start));
                    assert_eq!(cue.part(here(cue.length() - 8)), Some(Part::End));
                    assert_eq!(cue.length(), 800);
                }
            }
        }
    }

    #[test]
    fn custom_grid_is_independent_of_side_and_cue_length_and_shrinks_for_few_tools() {
        let screen = screen();
        for side in [Side::Top, Side::Bottom, Side::Left, Side::Right] {
            for length in [64.0, 160.0, 320.0, 1000.0] {
                let pref = Preference {
                    side,
                    length,
                    columns: Some(5),
                    rows: Some(2),
                    ..Preference::default()
                };
                let anchor = screen.anchor(screen.cue(&pref, true));
                for (count, width, height) in [
                    (0, 200, 136),
                    (2, 200, 136),
                    (3, 246, 136),
                    (5, 394, 136),
                    (6, 394, 202),
                    (1000, 394, 202),
                ] {
                    let popup = anchor.fit_grid(count, &pref, (500, 450));
                    assert_eq!(popup.size, PhysicalSize::new(width, height));
                    let center = side.along(
                        popup.position.x + width as i32 / 2,
                        popup.position.y + height as i32 / 2,
                    );
                    assert_eq!(center, side.along(500, 450));
                }
            }
        }
    }

    #[test]
    fn narrow_work_area_reflows_before_measuring_rows_and_keeps_corners_in_bounds() {
        let screen = ScreenSpec {
            work_position: PhysicalPosition::new(-450, -700),
            work_size: PhysicalSize::new(450, 660),
            scale: 1.5,
            ..screen()
        };
        for side in [Side::Top, Side::Bottom, Side::Left, Side::Right] {
            for position in [0.0, 100.0] {
                let pref = Preference {
                    side,
                    position,
                    length: 64.0,
                    columns: Some(8),
                    rows: Some(8),
                    show_names: true,
                    ..Preference::default()
                };
                let cue = screen.cue(&pref, false);
                let anchor = screen.anchor(cue);
                let point = (
                    cue.position.x + cue.size.width as i32 / 2,
                    cue.position.y + cue.size.height as i32 / 2,
                );
                // 300 个逻辑像素只能放 4 列，第 5 个工具应当换到下一行。
                let popup = anchor.fit_grid(5, &pref, point);
                assert_eq!(popup.size.height, 345);
                let full = anchor.fit_grid(100, &pref, point);
                assert_eq!(
                    full.position.x,
                    if side == Side::Left { -442 } else { -450 }
                );
                assert_eq!(full.position.y, if side == Side::Top { -692 } else { -700 });
                assert_eq!(
                    full.size,
                    if side.is_horizontal() {
                        PhysicalSize::new(450, 652)
                    } else {
                        PhysicalSize::new(442, 660)
                    }
                );
            }
        }
    }

    #[test]
    fn geometry_patch_preserves_other_fields_from_the_latest_drag() {
        let current = Preference {
            monitor: Some("other".into()),
            side: Side::Bottom,
            length: 317.5,
            position: 26.7,
            ..Preference::default()
        };
        let settings = Preference {
            columns: Some(1),
            rows: Some(4),
            enabled: true,
            ..Preference::default()
        };
        let saved = current.with_settings(&settings, None);
        let updated = saved.with_settings(
            &settings,
            Some(serde_json::from_str(r#"{"length":32}"#).unwrap()),
        );
        assert_eq!(updated.side, Side::Bottom);
        assert_eq!(updated.position, 26.7);
        assert_eq!(updated.length, 64.0);
        assert_eq!(updated.monitor.as_deref(), Some("other"));
        let changed = updated.with_settings(
            &settings,
            Some(serde_json::from_str(r#"{"side":"left","position":135}"#).unwrap()),
        );
        assert_eq!(changed.side, Side::Left);
        assert_eq!(changed.position, 100.0);
        assert_eq!(changed.length, 64.0);
        assert_eq!(changed.monitor.as_deref(), Some("other"));
        let screen = screen();
        let cue = screen.cue(&changed, true);
        let popup = screen.anchor(cue).fit_grid(4, &changed, (0, 868));
        assert_eq!(popup.size, PhysicalSize::new(200, 334));
    }

    #[test]
    fn grid_is_optional_paired_and_bounded() {
        use serde_json::json;
        for (columns, rows, grid) in [
            (json!(2), json!(6), Some((2, 6))),
            (json!(0), json!(300), Some((1, 8))),
            (json!(null), json!(7), None),
            (json!("5"), json!(2), None),
            (json!(4), json!(1.5), None),
        ] {
            let pref: Preference = serde_json::from_value(json!({
                "enabled":true, "columns":columns, "rows":rows
            }))
            .unwrap();
            let pref = pref.normalized();
            assert_eq!(pref.columns.zip(pref.rows), grid);
            assert!(pref.enabled);
            let stored = serde_json::to_value(pref).unwrap();
            assert_eq!(stored.get("columns").is_some(), grid.is_some());
            assert_eq!(stored.get("rows").is_some(), grid.is_some());
        }
    }

    #[test]
    fn old_fields_do_not_expand_the_hit_area_or_overwrite_dragged_geometry() {
        let old = serde_json::from_str::<Preference>(
            r##"{"enabled":true,"delayMs":1000,"position":70,"length":416,"side":"bottom","monitor":"auto","triggerSpan":100,"cue":false,"cueColor":"#CE06aB","opacity":3}"##
        ).unwrap().normalized();
        assert_eq!(old.monitor, None);
        assert_eq!(old.length, 416.0);
        assert_eq!(old.opacity, 20);
        assert!(!old.show_names);
        let updated = old.with_settings(
            &Preference {
                show_names: true,
                ..Preference::default()
            },
            None,
        );
        assert_eq!(updated.side, Side::Bottom);
        assert_eq!(updated.position, 70.0);
        assert_eq!(updated.length, 416.0);
        assert_eq!(updated.opacity, 88);
        assert!(!updated.enabled);
        let value = serde_json::to_value(&updated).unwrap();
        assert_eq!(value["showNames"], true);
        assert!(value.get("cueColor").is_none());
        assert!(value.get("delayMs").is_none() && value.get("triggerSpan").is_none());
    }
}
