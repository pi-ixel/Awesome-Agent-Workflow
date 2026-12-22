//! 贴边工具栏的原生手柄。绘制和命中共用轮廓，圆角与透明留白不拦截鼠标。

use super::edge::{Preference, Side};
use std::time::Duration;
use tauri::{PhysicalPosition, PhysicalSize};

const THICKNESS: f64 = 5.0;
const HANDLE: f32 = 40.0;
const GRIP: f64 = 24.0;
pub(super) const CUE_DURATION: Duration = Duration::from_millis(96);

pub(super) fn parse_color(value: &str) -> Option<(u32, u32, u32)> {
    let hex = value.strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let rgb = u32::from_str_radix(hex, 16).ok()?;
    Some((rgb >> 16, (rgb >> 8) & 0xff, rgb & 0xff))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct CueSpec {
    pub position: PhysicalPosition<i32>,
    pub size: PhysicalSize<u32>,
    pub side: Side,
    grip: u32,
    dark: bool,
    color: Option<(u32, u32, u32)>,
    opacity: u8,
    compact_for: Duration,
    handle_offset: i32,
    is_pressed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Part {
    Start,
    Move,
    End,
}

impl CueSpec {
    pub fn length(self) -> i32 {
        self.side.along(self.size.width, self.size.height) as i32
    }

    pub fn offset(self, (x, y): (i32, i32)) -> i32 {
        self.side.along(x - self.position.x, y - self.position.y)
    }

    // 仅用来保持已展开的面板，穿过手柄旁的透明留白时不应触发收起。
    pub fn contains(self, (x, y): (i32, i32)) -> bool {
        x >= self.position.x
            && x < self.position.x + self.size.width as i32
            && y >= self.position.y
            && y < self.position.y + self.size.height as i32
    }

    pub fn part(self, point: (i32, i32)) -> Option<Part> {
        if !self.contains(point)
            || self.pixel(
                (point.0 - self.position.x) as u32,
                (point.1 - self.position.y) as u32,
            ) == 0
        {
            return None;
        }
        Some(self.section(point))
    }

    // 紧凑面板可能靠近贴边条的一端，收短时对齐实际面板中心。
    pub fn aligned_to(mut self, panel: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>) -> Self {
        if let Some((position, size)) = panel {
            self.handle_offset = self.offset((position.x, position.y))
                + self.side.along(size.width, size.height) as i32 / 2
                - self.length() / 2;
        }
        self
    }

    pub fn with_view(mut self, compact_for: Duration, point: (i32, i32), is_pressed: bool) -> Self {
        // 鼠标还在贴边条上时整条都要可拖动，只有移入面板后才收成单个短柄。
        self.compact_for = if is_pressed || self.contains(point) {
            Duration::ZERO
        } else {
            compact_for.min(CUE_DURATION)
        };
        self.is_pressed = is_pressed;
        self
    }

    // 从上一帧按实际用时双向推进，移出面板就开始恢复，不等待窗口退场。
    pub fn advance(self, elapsed: Duration, is_over_panel: bool) -> Duration {
        if is_over_panel {
            self.compact_for.saturating_add(elapsed).min(CUE_DURATION)
        } else {
            self.compact_for.saturating_sub(elapsed)
        }
    }

    fn section(self, point: (i32, i32)) -> Part {
        let along = self.offset(point);
        if along < self.grip as i32 {
            Part::Start
        } else if along >= self.length() - self.grip as i32 {
            Part::End
        } else {
            Part::Move
        }
    }
}

pub(super) fn spec_for(
    origin: PhysicalPosition<i32>,
    work: PhysicalSize<u32>,
    scale: f64,
    preference: &Preference,
    dark: bool,
) -> CueSpec {
    let side = preference.side;
    let axis = side.along(work.width, work.height).max(1);
    let cross = side.along(work.height, work.width).max(1);
    let thickness = ((THICKNESS * scale).round() as u32).clamp(1, cross);
    let length = ((preference.length * scale).round() as u32).clamp(1, axis);
    let center = f64::from(axis) * preference.position / 100.0;
    let offset =
        ((center - f64::from(length) * 0.5).round() as i32).clamp(0, (axis - length) as i32);
    let far = (cross - thickness) as i32;
    let (dx, dy) = match side {
        Side::Left => (0, offset),
        Side::Right => (far, offset),
        Side::Top => (offset, 0),
        Side::Bottom => (offset, far),
    };
    CueSpec {
        position: PhysicalPosition::new(origin.x + dx, origin.y + dy),
        size: if side.is_horizontal() {
            PhysicalSize::new(length, thickness)
        } else {
            PhysicalSize::new(thickness, length)
        },
        side,
        grip: ((GRIP * scale).round() as u32).min(length / 3),
        dark,
        color: preference.cue_color.as_deref().and_then(parse_color),
        opacity: preference.opacity,
        compact_for: Duration::ZERO,
        handle_offset: 0,
        is_pressed: false,
    }
}

impl CueSpec {
    // 预乘 BGRA，透明像素保持全零，让底下的窗口接收点击。
    fn pixel(self, x: u32, y: u32) -> u32 {
        let thickness = self.side.along(self.size.height, self.size.width);
        let depth = match self.side {
            Side::Left => x,
            Side::Right => thickness - 1 - x,
            Side::Top => y,
            Side::Bottom => thickness - 1 - y,
        } as f32
            + 0.5;
        let scale = self.grip.max(1) as f32 / GRIP as f32;
        let half = self.length() as f32 * 0.5;
        let along = self.side.along(x, y) as f32 + 0.5 - half;
        // 沿屏幕外侧对齐半圆端点的细线，以物理像素做一次抗锯齿。
        let stroke = |offset: f32, span: f32, width: f32| {
            let radius = width.min(span) * 0.5;
            let dx = (offset.abs() - span * 0.5 + radius).max(0.0);
            (radius + 0.5 - (depth - radius).hypot(dx)).clamp(0.0, 1.0)
        };
        // 长度、厚度和中心共用同一段插值，切换方向或折返时都只有一条连续轮廓。
        let progress = self.compact_for.div_duration_f32(CUE_DURATION);
        let t = progress * progress * (3.0 - 2.0 * progress);
        let length = half * 2.0;
        let span = length - (length - (HANDLE * scale).min(length)) * t;
        let width = thickness as f32 + (4.0 * scale - thickness as f32) * t;
        let coverage = stroke(along - self.handle_offset as f32 * t, span, width);
        let alpha = coverage
            * if self.is_pressed {
                222.0
            } else {
                128.0 + f32::from(self.opacity) * 0.48
            };
        let alpha = alpha.round() as u32;
        let (r, g, b) = self.color.unwrap_or(match (self.is_pressed, self.dark) {
            (true, _) => (58, 165, 137),
            (false, true) => (112, 155, 147),
            (false, false) => (77, 129, 119),
        });
        (alpha << 24) | ((r * alpha / 255) << 16) | ((g * alpha / 255) << 8) | (b * alpha / 255)
    }
}

fn render_pixels(spec: CueSpec) -> Vec<u32> {
    let mut pixels = Vec::with_capacity((spec.size.width * spec.size.height) as usize);
    for y in 0..spec.size.height {
        for x in 0..spec.size.width {
            pixels.push(spec.pixel(x, y));
        }
    }
    pixels
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Press {
    pub cue: CueSpec,
    pub origin: (i32, i32),
    pub part: Part,
    pub released: Option<(i32, i32)>,
}

#[cfg(windows)]
mod win32 {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicIsize, Ordering},
    };
    use tauri::{AppHandle, Manager};
    use tokio::sync::Notify;
    use windows::Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
        Graphics::Gdi::{
            AC_SRC_ALPHA, AC_SRC_OVER, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION,
            CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject, HGDIOBJ,
            SelectObject,
        },
        UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DestroyWindow, HWND_TOPMOST, IDC_SIZEALL, IDC_SIZENS,
            IDC_SIZEWE, LoadCursorW, MA_NOACTIVATE, RegisterClassW, SWP_NOACTIVATE, SWP_SHOWWINDOW,
            SetCursor, SetWindowPos, ULW_ALPHA, UpdateLayeredWindow, WM_CAPTURECHANGED,
            WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_NCDESTROY,
            WM_SETCURSOR, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
            WS_EX_TOPMOST, WS_POPUP, WindowFromPoint,
        },
    };
    use windows_core::w;

    use super::super::LauncherState;
    use super::super::edge::{cursor_pos, left_is_down};
    use super::{CueSpec, Part, Press, render_pixels};

    #[derive(Default)]
    pub(in super::super) struct Input {
        hwnd: AtomicIsize,
        press: Mutex<Option<Press>>,
        pub(in super::super) changed: Notify,
    }

    impl Input {
        pub(in super::super) fn is_hit(&self, (x, y): (i32, i32)) -> bool {
            let raw = self.hwnd.load(Ordering::Acquire);
            // 只响应已经显示且位于指针下的绿条，避免隔着其他置顶窗口唤出。
            raw != 0 && unsafe { WindowFromPoint(POINT { x, y }).0 as isize == raw }
        }

        pub(in super::super) fn sample(&self, app: &AppHandle, point: (i32, i32)) -> Option<Press> {
            let mut slot = self.press.lock().ok()?;
            let mut press = (*slot)?;
            // 非前台窗口在指针离开后可能收不到抬键消息，此时用按键状态兜底。
            if press.released.is_some() || !left_is_down() {
                *slot = None;
                drop(slot);
                if press.released.is_none() {
                    press.released = Some(point);
                    let raw = self.hwnd.load(Ordering::Acquire);
                    let _ = app.run_on_main_thread(move || {
                        // 捕获只允许从持有它的窗口线程释放，避免影响后来按下的手势。
                        if raw != 0 && !left_is_down() {
                            unsafe {
                                release_if_captured(HWND(raw as *mut c_void));
                            }
                        }
                    });
                }
            }
            Some(press)
        }
    }

    // 窗口过程只在创建窗口的主线程执行。跨线程只传按下与抬起的快照。
    thread_local! {
        static TARGET: RefCell<Option<(CueSpec, Arc<Input>)>> = const { RefCell::new(None) };
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn SetCapture(hwnd: HWND) -> HWND;
        fn ReleaseCapture() -> i32;
        fn GetCapture() -> HWND;
    }

    unsafe fn release_if_captured(hwnd: HWND) {
        unsafe {
            if GetCapture() == hwnd {
                let _ = ReleaseCapture();
            }
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_MOUSEACTIVATE {
            return LRESULT(MA_NOACTIVATE as isize);
        }
        // 先释放线程局部借用和互斥锁，再调用可能同步重入窗口过程的系统函数。
        if let Some((cue, input)) = TARGET.with_borrow(Clone::clone) {
            match msg {
                WM_SETCURSOR => {
                    let cursor = match cursor_pos().and_then(|point| cue.part(point)) {
                        Some(Part::Start | Part::End) if cue.side.is_horizontal() => IDC_SIZEWE,
                        Some(Part::Start | Part::End) => IDC_SIZENS,
                        _ => IDC_SIZEALL,
                    };
                    // 使用系统共享光标，无需释放。
                    unsafe {
                        if let Ok(handle) = LoadCursorW(None, cursor) {
                            let _ = SetCursor(Some(handle));
                            return LRESULT(1);
                        }
                    }
                }
                WM_MOUSEMOVE => {
                    input.changed.notify_one();
                    return LRESULT(0);
                }
                WM_LBUTTONDOWN => {
                    // 使用按下消息中的客户区坐标，快速拖动也能锁定按下时的端点。
                    let origin = (
                        cue.position.x + lparam.0 as i16 as i32,
                        cue.position.y + (lparam.0 >> 16) as i16 as i32,
                    );
                    if let Some(part) = cue.part(origin) {
                        if let Ok(mut slot) = input.press.lock() {
                            *slot = Some(Press {
                                cue,
                                origin,
                                part,
                                released: None,
                            });
                        }
                        unsafe {
                            let _ = SetCapture(hwnd);
                        }
                        input.changed.notify_one();
                    }
                    return LRESULT(0);
                }
                WM_LBUTTONUP => {
                    if let Ok(mut slot) = input.press.lock() {
                        if let Some(press) = slot.as_mut() {
                            press.released = cursor_pos();
                        }
                    }
                    unsafe {
                        release_if_captured(hwnd);
                    }
                    input.changed.notify_one();
                    return LRESULT(0);
                }
                WM_CAPTURECHANGED if left_is_down() => {
                    if let Ok(mut slot) = input.press.lock() {
                        *slot = None;
                    }
                    input.changed.notify_one();
                }
                WM_NCDESTROY => {
                    let _ = TARGET.take();
                    input.hwnd.store(0, Ordering::Release);
                    if let Ok(mut slot) = input.press.lock() {
                        *slot = None;
                    }
                }
                _ => {}
            }
        }
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    fn ensure_class() {
        static CLASS: OnceLock<()> = OnceLock::new();
        CLASS.get_or_init(|| {
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
                lpszClassName: w!("AAWLauncherEdgeCue"),
                ..Default::default()
            };
            // SAFETY: 进程内仅注册一次只读类名与默认窗口过程。
            unsafe {
                let _ = RegisterClassW(&wc);
            }
        });
    }

    fn ensure_hwnd(input: &Input) -> Option<HWND> {
        let raw = input.hwnd.load(Ordering::Acquire);
        if raw != 0 {
            return Some(HWND(raw as *mut c_void));
        }
        ensure_class();
        // SAFETY: 在 Tauri 主线程创建无焦点的顶层分层工具小窗。
        let created = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("AAWLauncherEdgeCue"),
                w!(""),
                WS_POPUP,
                0,
                0,
                1,
                1,
                None,
                None,
                None,
                None,
            )
        }
        .ok()?;
        input.hwnd.store(created.0 as isize, Ordering::Release);
        Some(created)
    }

    fn position_window(hwnd: HWND, spec: CueSpec) -> bool {
        // 只调整本线程创建的手柄，不激活窗口或改变前台焦点。
        unsafe {
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                spec.position.x,
                spec.position.y,
                spec.size.width as i32,
                spec.size.height as i32,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
            .is_ok()
        }
    }

    fn paint_and_show(hwnd: HWND, spec: CueSpec) {
        let width = spec.size.width.max(1) as i32;
        let height = spec.size.height.max(1) as i32;
        let pixels = render_pixels(spec);
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // 自顶向下 DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        // SAFETY: 内存 DC 与 DIB 仅在本次分层表面提交期间持有，提交后立即释放 GDI 句柄。
        unsafe {
            let mem_dc = CreateCompatibleDC(None);
            if mem_dc.is_invalid() {
                return;
            }
            let mut bits: *mut c_void = std::ptr::null_mut();
            let Ok(dib) = CreateDIBSection(Some(mem_dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
            else {
                let _ = DeleteDC(mem_dc);
                return;
            };
            if !bits.is_null() {
                std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits.cast::<u32>(), pixels.len());
                let old = SelectObject(mem_dc, HGDIOBJ(dib.0));
                let dst = POINT {
                    x: spec.position.x,
                    y: spec.position.y,
                };
                let size = SIZE {
                    cx: width,
                    cy: height,
                };
                let src = POINT { x: 0, y: 0 };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                let _ = UpdateLayeredWindow(
                    hwnd,
                    None,
                    Some(&dst),
                    Some(&size),
                    Some(mem_dc),
                    Some(&src),
                    COLORREF(0),
                    Some(&blend),
                    ULW_ALPHA,
                );
                position_window(hwnd, spec);
                let _ = SelectObject(mem_dc, old);
            }
            let _ = DeleteObject(HGDIOBJ(dib.0));
            let _ = DeleteDC(mem_dc);
        }
    }

    pub(in super::super) fn sync(app: &AppHandle, spec: Option<CueSpec>, revision: u64) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let state = handle.state::<LauncherState>();
            if state.edge_revision.load(Ordering::Acquire) != revision {
                return;
            }
            let input = &state.cue;
            if let Some(spec) = spec.filter(|_| state.is_edge_mode()) {
                if let Some(hwnd) = ensure_hwnd(input) {
                    let previous = TARGET.replace(Some((spec, input.clone())));
                    // 沿边移动只平移已有分层表面，调整长度或换边才重建位图。
                    let can_reuse = previous.is_some_and(|(mut old, _)| {
                        old.position = spec.position;
                        old == spec
                    });
                    if !can_reuse || !position_window(hwnd, spec) {
                        paint_and_show(hwnd, spec);
                    }
                }
            } else {
                let raw = input.hwnd.load(Ordering::Acquire);
                if raw != 0 {
                    // 切换模式或进入全屏时释放鼠标捕获与句柄，避免遗留拦截区域。
                    unsafe {
                        let hwnd = HWND(raw as *mut c_void);
                        release_if_captured(hwnd);
                        let _ = DestroyWindow(hwnd);
                    }
                }
            }
        });
    }
}

#[cfg(windows)]
pub(super) use win32::{Input, sync};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_area_is_the_visible_length_including_both_grips_and_no_pixels_outside() {
        let cue = spec_for(
            PhysicalPosition::new(-1000, -100),
            PhysicalSize::new(1000, 700),
            1.5,
            &Preference {
                side: Side::Top,
                position: 99.0,
                ..Preference::default()
            },
            true,
        );
        assert_eq!(cue.position, PhysicalPosition::new(-480, -100));
        assert_eq!(cue.size, PhysicalSize::new(480, 8));
        for (x, part) in [
            (-481, None),
            (-480, Some(Part::Start)),
            (-445, Some(Part::Start)),
            (-444, Some(Part::Move)),
            (-37, Some(Part::Move)),
            (-36, Some(Part::End)),
            (-1, Some(Part::End)),
            (0, None),
        ] {
            assert_eq!(cue.part((x, -96)), part);
        }
        assert_eq!(cue.part((-333, -101)), None);
        assert_eq!(cue.part((-480, -100)), None);
        assert_eq!(cue.part((-333, -100)), Some(Part::Move));
        assert_eq!(cue.part((-333, -92)), None);
        assert_eq!(cue.part((-333, -93)), Some(Part::Move));
        let open = cue.with_view(CUE_DURATION, (0, 0), false);
        assert_eq!(open.part((-333, -100)), None);
        assert!(
            open.contains((-333, -100)),
            "留白不接收点击，但经过时面板保持展开"
        );
    }

    #[test]
    fn only_visible_pixels_are_interactive_throughout_expansion() {
        for side in [Side::Left, Side::Right, Side::Top, Side::Bottom] {
            for scale in [1.0, 1.25, 1.5, 2.0] {
                let mut cue = spec_for(
                    PhysicalPosition::new(-1200, -90),
                    PhysicalSize::new(1200, 800),
                    scale,
                    &Preference {
                        side,
                        ..Preference::default()
                    },
                    true,
                );
                let idle = cue;
                for step in 0..=4 {
                    cue = idle.with_view(
                        CUE_DURATION * step / 4,
                        (idle.position.x - 1, idle.position.y - 1),
                        false,
                    );
                    let pixels = render_pixels(cue);
                    let mut visible_along = vec![false; cue.length() as usize];
                    for (i, &pixel) in pixels.iter().enumerate() {
                        let x = cue.position.x + (i as u32 % cue.size.width) as i32;
                        let y = cue.position.y + (i as u32 / cue.size.width) as i32;
                        let visible = pixel >> 24 > 0;
                        visible_along[cue.offset((x, y)) as usize] |= visible;
                        assert_eq!(visible, cue.part((x, y)).is_some());
                        assert!(cue.contains((x, y)), "原手柄范围内经过透明像素不应误收起");
                        if !visible {
                            assert_eq!(pixel, 0);
                        }
                    }
                    // 沿当前贴边方向投影，整个动画中始终只能有一段连续色条。
                    assert_eq!(
                        visible_along
                            .split(|visible| !visible)
                            .filter(|run| !run.is_empty())
                            .count(),
                        1
                    );
                }
            }
        }
    }

    #[test]
    fn open_dock_shows_one_grip_and_restores_the_entire_strip_on_hover() {
        let idle = spec_for(
            PhysicalPosition::new(0, 0),
            PhysicalSize::new(320, 800),
            1.0,
            &Preference {
                side: Side::Top,
                ..Preference::default()
            },
            true,
        );
        let open = idle.with_view(CUE_DURATION, (160, 50), false);
        let start = idle.with_view(CUE_DURATION, (12, 0), false);
        let end = idle.with_view(CUE_DURATION, (308, 0), false);
        let pressed = idle.with_view(CUE_DURATION, (160, 0), true);
        assert_eq!(open.part((12, 0)), None);
        assert_eq!(open.part((308, 0)), None);
        assert_eq!(start.part((12, 0)), Some(Part::Start));
        assert_eq!(end.part((308, 0)), Some(Part::End));
        for x in 0..320 {
            assert_eq!(open.part((x, 1)).is_some(), (140..180).contains(&x));
            assert_eq!(start.part((x, 1)), idle.part((x, 1)));
            assert_eq!(end.part((x, 1)), idle.part((x, 1)));
            assert_eq!(pressed.part((x, 1)), idle.part((x, 1)));
            assert!(open.contains((x, 1)));
        }
        for y in 0..5 {
            assert_eq!(open.part((160, y)).is_some(), y < 4);
        }
        assert_eq!(open.part((160, 0)), Some(Part::Move));
        assert!(pressed.pixel(100, 1) >> 24 > idle.pixel(100, 1) >> 24);
    }

    #[test]
    fn custom_color_applies_to_all_grips_without_changing_alpha_or_hits() {
        for is_dark in [false, true] {
            let cue = |cue_color| {
                spec_for(
                    PhysicalPosition::new(0, 0),
                    PhysicalSize::new(320, 800),
                    1.0,
                    &Preference {
                        side: Side::Top,
                        cue_color,
                        ..Preference::default()
                    },
                    is_dark,
                )
            };
            let auto = cue(None);
            let custom = cue(Some("#ff0080".into()));
            for (compact_for, point, is_pressed) in [
                (Duration::ZERO, (100, 0), false),
                (CUE_DURATION, (160, 50), false),
                (CUE_DURATION, (160, 0), false),
                (CUE_DURATION, (12, 0), false),
                (CUE_DURATION, (308, 0), false),
                (Duration::ZERO, (100, 0), true),
            ] {
                let base = auto.with_view(compact_for, point, is_pressed);
                let tinted = custom.with_view(compact_for, point, is_pressed);
                for y in 0..base.size.height {
                    for x in 0..base.size.width {
                        let alpha = base.pixel(x, y) >> 24;
                        let expected = (alpha << 24) | (alpha << 16) | (128 * alpha / 255);
                        assert_eq!(tinted.pixel(x, y), expected);
                        let pos = (x as i32, y as i32);
                        assert_eq!(tinted.part(pos), base.part(pos));
                    }
                }
            }
        }
    }

    #[test]
    fn renders_valid_premultiplied_alpha_pixels_for_light_and_dark_cues() {
        for (side, dark, opacity) in [
            (Side::Left, true, 88),
            (Side::Right, false, 45),
            (Side::Top, true, 100),
            (Side::Bottom, false, 20),
        ] {
            let spec = spec_for(
                PhysicalPosition::new(0, 0),
                PhysicalSize::new(1000, 800),
                1.25,
                &Preference {
                    side,
                    opacity,
                    ..Preference::default()
                },
                dark,
            );
            let pixels = render_pixels(spec);
            assert_eq!(pixels.len(), (spec.size.width * spec.size.height) as usize);
            let non_zero = pixels.iter().copied().filter(|&px| (px >> 24) > 0).count();
            assert!(non_zero > pixels.len() / 2 && non_zero < pixels.len());
            for px in pixels {
                let a = (px >> 24) & 0xff;
                let r = (px >> 16) & 0xff;
                let g = (px >> 8) & 0xff;
                let b = px & 0xff;
                assert!(
                    r <= a && g <= a && b <= a,
                    "UpdateLayeredWindow 要求预乘通道不超过 Alpha: a={a}, r={r}, g={g}, b={b}"
                );
            }
        }
    }
}
