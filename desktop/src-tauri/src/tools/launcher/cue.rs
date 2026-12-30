//! 贴边工具栏的原生手柄。绘制和命中共用轮廓，圆角与透明留白不拦截鼠标。

use super::edge::{Preference, Side};
use tauri::{PhysicalPosition, PhysicalSize};

const THICKNESS: f64 = 5.0;
const GRIP: f64 = 24.0;

// 与工具箱深浅两套面板底色一致。
const DARK_PANEL: (u8, u8, u8) = (0x21, 0x23, 0x2b);
const LIGHT_PANEL: (u8, u8, u8) = (0xf7, 0xf8, 0xfc);
// 设置预览沿用 shared/styles/index.css 的 --color-accent-ink。
const DARK_ACCENT: (u8, u8, u8) = (0x80, 0xbe, 0xff);
const LIGHT_ACCENT: (u8, u8, u8) = (0x00, 0x66, 0xdd);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct CueSpec {
    pub position: PhysicalPosition<i32>,
    pub size: PhysicalSize<u32>,
    pub side: Side,
    grip: u32,
    dark: bool,
    opacity: u8,
    is_preview: bool,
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

    // 保留面板时计入圆角边界，实际唤出和点击还需命中可见像素。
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
        let along = self.offset(point);
        Some(if along < self.grip as i32 {
            Part::Start
        } else if along >= self.length() - self.grip as i32 {
            Part::End
        } else {
            Part::Move
        })
    }

    pub fn with_pressed(self, is_pressed: bool) -> Self {
        Self { is_pressed, ..self }
    }

    pub fn with_preview(self, is_preview: bool) -> Self {
        Self { is_preview, ..self }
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
        opacity: preference.opacity,
        is_preview: false,
        is_pressed: false,
    }
}

impl CueSpec {
    // 预乘 BGRA，透明像素保持全零，让底下的窗口接收点击。
    fn pixel(self, x: u32, y: u32) -> u32 {
        // 面板的开合不参与手柄布局。按下只增强颜色，胶囊轮廓始终不变。
        let half = self.length() as f32 * 0.5;
        let radius = (self.side.along(self.size.height, self.size.width) as f32 * 0.5).min(half);
        let across = self.side.along(y, x) as f32 + 0.5 - radius;
        let along = (self.side.along(x, y) as f32 + 0.5 - half).abs();
        let tip = (along - half + radius).max(0.0);
        let depth = radius + 0.5 - across.hypot(tip);
        if depth <= 0.0 {
            return 0;
        }

        // 5 DIP 中间 3 DIP 跟随小窗，外圈反色描边让同色桌面也能辨认手柄。
        // 内外两层共用圆角距离，按覆盖率分配像素，避免非整数缩放时叠色。
        let inset = 2.0 * radius / THICKNESS as f32;
        let inner = (depth - inset).clamp(0.0, 1.0);
        let rim = depth.min(1.0) - inner;
        let (panel, contrast, accent) = if self.dark {
            (DARK_PANEL, LIGHT_PANEL, DARK_ACCENT)
        } else {
            (LIGHT_PANEL, DARK_PANEL, LIGHT_ACCENT)
        };
        let (fill_color, rim_color, fill_alpha, rim_alpha) =
            match (self.is_preview, self.is_pressed) {
                (true, true) => (accent, panel, 255.0, 250.0),
                (true, false) => (accent, panel, 222.0, 205.0),
                (false, true) => (panel, contrast, 200.0, 97.0),
                (false, false) => (panel, contrast, 90.0 + f32::from(self.opacity) * 0.5, 62.0),
            };

        // 预览时在两端抓握区的中心各嵌一条 8 × 3 DIP 的圆头短线。
        // 只分配内层已有的覆盖率，描边、透明留白与命中范围不变。
        let marker = if self.is_preview {
            let distance = (half - along - self.grip as f32 * 0.5).abs();
            let dx = (distance - 2.5 * inset).max(0.0);
            (radius - inset + 0.5 - across.hypot(dx)).clamp(0.0, inner)
        } else {
            0.0
        };
        let fill = (inner - marker) * fill_alpha;
        let mark = marker * fill_alpha;
        let stroke = rim * rim_alpha;
        let alpha = (inner * fill_alpha + stroke).round().max(1.0) as u32;
        let channel = |a: u8, b: u8, c: u8| {
            ((f32::from(a) * fill + f32::from(b) * stroke + f32::from(c) * mark) / 255.0).round()
                as u32
        };
        (alpha << 24)
            | (channel(fill_color.0, rim_color.0, contrast.0) << 16)
            | (channel(fill_color.1, rim_color.1, contrast.1) << 8)
            | channel(fill_color.2, rim_color.2, contrast.2)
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
            // 只响应已经显示且位于指针下的感应条，避免隔着其他置顶窗口唤出。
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
                length: 320.0,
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
    }

    #[test]
    fn preview_and_press_keep_the_full_custom_length_thickness_and_visible_hit_area() {
        for side in [Side::Left, Side::Right, Side::Top, Side::Bottom] {
            for scale in [1.0, 1.25, 1.5, 2.0] {
                let idle = spec_for(
                    PhysicalPosition::new(-1200, -90),
                    PhysicalSize::new(1200, 800),
                    scale,
                    &Preference {
                        side,
                        length: 351.0,
                        ..Preference::default()
                    },
                    true,
                );
                let thickness = (THICKNESS * scale).round() as usize;
                let edge_point = match side {
                    Side::Left => (-1200, 310),
                    Side::Right => (-1, 310),
                    Side::Top => (-600, -90),
                    Side::Bottom => (-600, 709),
                };
                let preview = idle.with_preview(true);
                assert_eq!(preview.with_preview(false), idle);
                for cue in [
                    idle,
                    idle.with_pressed(true),
                    preview,
                    preview.with_pressed(true),
                ] {
                    assert_eq!(cue.position, idle.position);
                    assert_eq!(cue.size, idle.size);
                    assert_eq!(cue.part(edge_point), Some(Part::Move));
                    assert_eq!(cue.length(), (351.0 * scale).round() as i32);
                    let pixels = render_pixels(cue);
                    let mut visible_along = vec![false; cue.length() as usize];
                    let mut visible_across = vec![false; thickness];
                    for (i, &pixel) in pixels.iter().enumerate() {
                        let dx = i as u32 % cue.size.width;
                        let dy = i as u32 / cue.size.width;
                        let x = cue.position.x + dx as i32;
                        let y = cue.position.y + dy as i32;
                        let visible = pixel >> 24 > 0;
                        visible_along[cue.offset((x, y)) as usize] |= visible;
                        visible_across[side.along(dy, dx) as usize] |= visible;
                        assert_eq!(visible, cue.part((x, y)).is_some());
                        assert_eq!(cue.part((x, y)), idle.part((x, y)));
                        if !visible {
                            assert_eq!(pixel, 0);
                        }
                    }
                    assert!(visible_along.into_iter().all(|visible| visible));
                    assert!(visible_across.into_iter().all(|visible| visible));
                }
            }
        }
    }

    #[test]
    fn pressing_highlights_the_strip_and_both_resize_handles() {
        let idle = spec_for(
            PhysicalPosition::new(0, 0),
            PhysicalSize::new(320, 800),
            1.0,
            &Preference {
                side: Side::Top,
                length: 320.0,
                ..Preference::default()
            },
            true,
        );
        let pressed = idle.with_pressed(true);
        for (x, part) in [(12, Part::Start), (160, Part::Move), (308, Part::End)] {
            assert_eq!(pressed.part((x, 0)), Some(part));
            assert!(pressed.pixel(x as u32, 1) >> 24 > idle.pixel(x as u32, 1) >> 24);
        }
        assert_eq!(pressed.with_pressed(false), idle);
    }

    // 原生图层使用预乘 Alpha。用合成后的亮度检查低透明度下的实际轮廓。
    fn brightness(pixel: u32, background: u32) -> u32 {
        let red = (pixel >> 16) & 255;
        let green = (pixel >> 8) & 255;
        let blue = pixel & 255;
        (red + green + blue) / 3 + background * (255 - (pixel >> 24)) / 255
    }

    #[test]
    fn preview_highlights_the_range_and_both_grips_even_at_minimum_opacity() {
        for dark in [false, true] {
            let idle = spec_for(
                PhysicalPosition::new(0, 0),
                PhysicalSize::new(1000, 800),
                1.0,
                &Preference {
                    side: Side::Right,
                    length: 64.0,
                    opacity: 20,
                    ..Preference::default()
                },
                dark,
            );
            let preview = idle.with_preview(true);
            let pressed = preview.with_pressed(true);
            let start = idle.grip / 2;
            let end = idle.size.height - 1 - start;
            let mid = idle.size.height / 2;
            for y in [start, mid, end] {
                assert!(preview.pixel(2, y) >> 24 > idle.pixel(2, y) >> 24);
                assert!(pressed.pixel(2, y) >> 24 > preview.pixel(2, y) >> 24);
            }
            for cue in [preview, pressed] {
                assert_eq!(cue.pixel(2, start), cue.pixel(2, end));
                for background in [18, 249] {
                    let core = brightness(cue.pixel(2, mid), background);
                    let rim = brightness(cue.pixel(0, mid), background);
                    let marker = brightness(cue.pixel(2, start), background);
                    assert!(core.abs_diff(background) >= 45);
                    assert!(core.abs_diff(rim) >= 100);
                    assert!(core.abs_diff(marker) >= 45);
                }
            }
        }
    }

    #[test]
    fn rim_and_core_stay_distinct_over_light_and_dark_desktops() {
        for dark in [false, true] {
            for opacity in [20, 88, 100] {
                let cue = spec_for(
                    PhysicalPosition::new(0, 0),
                    PhysicalSize::new(320, 800),
                    1.0,
                    &Preference {
                        side: Side::Top,
                        opacity,
                        ..Preference::default()
                    },
                    dark,
                );
                let mid = cue.size.width / 2;
                let rim = cue.pixel(mid, 0);
                let core = cue.pixel(mid, 2);
                assert_eq!(rim, cue.pixel(mid, 4));
                assert_eq!(core, cue.pixel(mid, 1));
                assert_eq!(core, cue.pixel(mid, 3));
                for background in [18, 249] {
                    let outer = brightness(rim, background);
                    let inner = brightness(core, background);
                    assert_eq!(outer > inner, dark);
                    assert!(outer.abs_diff(inner) >= 36);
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
            let preview = spec.with_preview(true);
            for cue in [spec, preview, preview.with_pressed(true)] {
                let pixels = render_pixels(cue);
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
}
