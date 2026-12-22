//! 贴边工具栏隐身时的轻量边缘锚点提示条（Win32 分层穿透窗口，零点击拦截）。

use super::edge::{Preference, Side};
use tauri::{PhysicalPosition, PhysicalSize};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct CueSpec {
    pub position: PhysicalPosition<i32>,
    pub size: PhysicalSize<u32>,
    pub side: Side,
    pub dark: bool,
    pub opacity: u8,
}

pub(super) fn spec_for(
    work_position: PhysicalPosition<i32>,
    work_size: PhysicalSize<u32>,
    scale: f64,
    preference: &Preference,
    dark: bool,
) -> CueSpec {
    let side = preference.side;
    let thickness = ((4.0 * scale).round() as u32).max(3);
    let length = ((56.0 * scale).round() as u32)
        .max(32)
        .min(preference.trigger_length(work_size));
    let size = if side.is_horizontal() {
        PhysicalSize::new(length, thickness.min(work_size.height.max(1)))
    } else {
        PhysicalSize::new(thickness.min(work_size.width.max(1)), length)
    };
    CueSpec {
        position: preference.place(work_position, work_size, size, None),
        size,
        side,
        dark,
        opacity: preference.opacity.clamp(20, 100),
    }
}

/// 生成 `UpdateLayeredWindow` 所需的预乘 BGRA（`0xAARRGGBB` 小端）像素。
///
/// 采用贴边平齐、内侧圆角胶囊造型，并带 1px 对比描边，确保在纯白与深色桌面上都能清晰感知停靠边。
pub(super) fn render_pixels(spec: CueSpec) -> Vec<u32> {
    let width = spec.size.width.max(1) as usize;
    let height = spec.size.height.max(1) as usize;
    let horizontal = spec.side.is_horizontal();
    let length = if horizontal { width } else { height } as f32;
    let thickness = if horizontal { height } else { width } as f32;

    // 随用户透明度温和缩放，但保底留出可辨识度，隐身时不刺眼也不消失。
    let scale_alpha = 0.42 + (f32::from(spec.opacity.clamp(20, 100)) / 100.0) * 0.36;
    let (core_rgb, rim_rgb): ((f32, f32, f32), (f32, f32, f32)) = if spec.dark {
        // 深色风格：清透青绿内芯 + 深石墨描边（白底窗口前靠深边显形，暗底前靠青芯显形）。
        ((126.0, 214.0, 198.0), (20.0, 27.0, 31.0))
    } else {
        // 浅色风格：沉稳墨青内芯 + 柔白描边。
        ((32.0, 112.0, 92.0), (246.0, 249.0, 248.0))
    };

    let mut pixels = vec![0u32; width * height];
    let half_len = length * 0.5;
    let radius = (thickness - 0.5).max(1.5);

    for y in 0..height {
        for x in 0..width {
            // along: 沿边方向中心偏移；depth: 从屏幕外缘往屏幕内侧的距离（0 = 紧贴屏幕边缘）。
            let (along, depth) = if horizontal {
                (
                    (x as f32 + 0.5 - half_len).abs(),
                    match spec.side {
                        Side::Top => y as f32 + 0.5,
                        _ => (height - 1 - y) as f32 + 0.5,
                    },
                )
            } else {
                (
                    (y as f32 + 0.5 - half_len).abs(),
                    match spec.side {
                        Side::Left => x as f32 + 0.5,
                        _ => (width - 1 - x) as f32 + 0.5,
                    },
                )
            };

            // 胶囊半高包络：两端做圆润收尖。
            let cap_span = (half_len - radius).max(0.0);
            let over = (along - cap_span).max(0.0);
            if over >= radius + 0.8 {
                continue;
            }
            let max_depth = if over > 0.0 {
                (radius * radius - over * over).max(0.0).sqrt() + (thickness - radius)
            } else {
                thickness
            };

            let edge_dist = max_depth - depth;
            if edge_dist <= -0.5 {
                continue;
            }
            let coverage = (edge_dist + 0.5).clamp(0.0, 1.0);
            // 首尾两端轻微渐隐，视觉更柔和克制。
            let tip_fade = ((half_len - along) / (radius * 1.6).max(2.0)).clamp(0.25, 1.0);
            // 距内侧外沿 1px 处混入对比描边，兼顾亮暗背景。
            let rim_mix = (1.15 - edge_dist).clamp(0.0, 1.0) * 0.65;

            let r = core_rgb.0 * (1.0 - rim_mix) + rim_rgb.0 * rim_mix;
            let g = core_rgb.1 * (1.0 - rim_mix) + rim_rgb.1 * rim_mix;
            let b = core_rgb.2 * (1.0 - rim_mix) + rim_rgb.2 * rim_mix;
            let alpha = (coverage * tip_fade * scale_alpha).clamp(0.0, 0.85);

            let a_u8 = (alpha * 255.0).round() as u32;
            if a_u8 == 0 {
                continue;
            }
            let pr = ((r * alpha).round() as u32).min(a_u8);
            let pg = ((g * alpha).round() as u32).min(a_u8);
            let pb = ((b * alpha).round() as u32).min(a_u8);
            pixels[y * width + x] = (a_u8 << 24) | (pr << 16) | (pg << 8) | pb;
        }
    }
    pixels
}

#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;
    use std::sync::atomic::Ordering;
    use std::sync::OnceLock;

    use tauri::{AppHandle, Manager};
    use windows::Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM},
        Graphics::Gdi::{
            CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject,
            AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION,
            DIB_RGB_COLORS, HGDIOBJ,
        },
        UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, RegisterClassW, SetWindowPos, ShowWindow,
            UpdateLayeredWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE,
            ULW_ALPHA, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
            WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
        },
    };
    use windows_core::w;

    use super::super::LauncherState;
    use super::{render_pixels, CueSpec};

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        // SAFETY: 原样转交系统默认窗口过程处理。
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

    fn ensure_hwnd(state: &LauncherState) -> Option<HWND> {
        let raw = state.cue_hwnd.load(Ordering::Acquire);
        if raw != 0 {
            return Some(HWND(raw as *mut c_void));
        }
        ensure_class();
        // SAFETY: 在 Tauri 主线程创建无焦点、鼠标完全穿透的顶层分层工具小窗。
        let created = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED
                    | WS_EX_TRANSPARENT
                    | WS_EX_TOPMOST
                    | WS_EX_TOOLWINDOW
                    | WS_EX_NOACTIVATE,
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
        state.cue_hwnd.store(created.0 as isize, Ordering::Release);
        Some(created)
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
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    spec.position.x,
                    spec.position.y,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                let _ = SelectObject(mem_dc, old);
            }
            let _ = DeleteObject(HGDIOBJ(dib.0));
            let _ = DeleteDC(mem_dc);
        }
    }

    pub(in super::super) fn sync(app: &AppHandle, spec: Option<CueSpec>) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let state = handle.state::<LauncherState>();
            match spec {
                Some(spec) if state.edge_enabled.load(Ordering::Acquire) => {
                    if let Some(hwnd) = ensure_hwnd(&state) {
                        paint_and_show(hwnd, spec);
                    }
                }
                _ => {
                    let raw = state.cue_hwnd.load(Ordering::Acquire);
                    if raw != 0 {
                        // SAFETY: hwnd 由主线程创建并持久保存在 LauncherState。
                        unsafe {
                            let _ = ShowWindow(HWND(raw as *mut c_void), SW_HIDE);
                        }
                    }
                }
            }
        });
    }
}

#[cfg(windows)]
pub(super) use win32::sync;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anchors_cue_flush_against_all_four_work_area_edges() {
        let origin = PhysicalPosition::new(100, 50);
        let work = PhysicalSize::new(1920, 1000);
        let cue = |side| spec_for(origin, work, 1.0, &Preference { side, ..Preference::default() }, true);
        let left = cue(Side::Left);
        assert_eq!(left.position, PhysicalPosition::new(100, 50 + (1000 - 56) / 2));
        assert_eq!(left.size, PhysicalSize::new(4, 56));

        let right = cue(Side::Right);
        assert_eq!(
            right.position,
            PhysicalPosition::new(100 + 1920 - 4, 50 + (1000 - 56) / 2)
        );

        let top = cue(Side::Top);
        assert_eq!(top.position, PhysicalPosition::new(100 + (1920 - 56) / 2, 50));
        assert_eq!(top.size, PhysicalSize::new(56, 4));

        let bottom = cue(Side::Bottom);
        assert_eq!(
            bottom.position,
            PhysicalPosition::new(100 + (1920 - 56) / 2, 50 + 1000 - 4)
        );
    }

    #[test]
    fn cue_follows_the_anchor_and_stays_within_a_short_trigger() {
        let preference = Preference {
            side: Side::Top,
            position: 99,
            trigger_span: 5,
            follow_cursor: true,
            ..Preference::default()
        };
        let cue = spec_for(
            PhysicalPosition::new(-1000, -100),
            PhysicalSize::new(1000, 700),
            1.5,
            &preference,
            true,
        );
        assert_eq!(cue.position, PhysicalPosition::new(-50, -100));
        assert_eq!(cue.size, PhysicalSize::new(50, 6));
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
                &Preference { side, opacity, ..Preference::default() },
                dark,
            );
            let pixels = render_pixels(spec);
            assert_eq!(pixels.len(), (spec.size.width * spec.size.height) as usize);
            let non_zero = pixels.iter().copied().filter(|&px| (px >> 24) > 0).count();
            assert!(non_zero > pixels.len() / 2, "提示条主体像素不应为空");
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
