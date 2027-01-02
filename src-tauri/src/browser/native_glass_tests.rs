use super::host::NativeBounds;
use super::native_glass::{
    NativeGlassBackend, NativeGlassCall, capsule_layout, should_show_capsule,
    synchronize_native_glass, visible_capsule_layout,
};

fn page_bounds() -> NativeBounds {
    NativeBounds {
        x: 100.0,
        y: 200.0,
        width: 800.0,
        height: 600.0,
    }
}

#[test]
fn td_041_u01_capsule_is_centered_at_page_bottom() {
    let actual = capsule_layout(page_bounds(), 96);
    assert_eq!(
        actual,
        NativeBounds {
            x: 388.0,
            y: 724.0,
            width: 224.0,
            height: 52.0,
        }
    );
}

#[test]
fn td_041_u02_capsule_scales_with_dpi_and_clamps_to_small_viewport() {
    let actual = capsule_layout(page_bounds(), 144);
    assert_eq!(
        actual,
        NativeBounds {
            x: 332.0,
            y: 686.0,
            width: 336.0,
            height: 78.0,
        }
    );

    let narrow = capsule_layout(
        NativeBounds {
            width: 200.0,
            ..page_bounds()
        },
        96,
    );
    assert_eq!(
        narrow,
        NativeBounds {
            x: 108.0,
            y: 724.0,
            width: 184.0,
            height: 52.0,
        }
    );
}

#[test]
fn td_041_u05_capsule_is_clamped_to_visible_parent() {
    let actual = visible_capsule_layout(
        NativeBounds {
            x: 40.0,
            y: 40.0,
            width: 900.0,
            height: 700.0,
        },
        NativeBounds {
            x: 0.0,
            y: 0.0,
            width: 800.0,
            height: 640.0,
        },
        96,
    );
    assert_eq!(
        actual,
        NativeBounds {
            x: 378.0,
            y: 564.0,
            width: 224.0,
            height: 52.0,
        }
    );
}

#[test]
fn capsule_never_escapes_narrow_or_minimized_parent_window() {
    let tiny_parent = NativeBounds {
        x: 0.0,
        y: 0.0,
        width: 150.0,
        height: 40.0,
    };
    let clamped = visible_capsule_layout(
        NativeBounds {
            x: 500.0,
            y: 600.0,
            width: 800.0,
            height: 600.0,
        },
        tiny_parent,
        96,
    );
    assert!(clamped.x >= tiny_parent.x);
    assert!(clamped.y >= tiny_parent.y);
    assert!(clamped.x + clamped.width <= tiny_parent.x + tiny_parent.width);
    assert!(clamped.y + clamped.height <= tiny_parent.y + tiny_parent.height);

    let parent = NativeBounds {
        x: 0.0,
        y: 0.0,
        width: 1200.0,
        height: 800.0,
    };
    assert!(should_show_capsule(
        page_bounds(),
        parent,
        true,
        true,
        true,
        false
    ));
    // 最小化、主窗隐藏、页面不可见、或视口完全在主窗外时必须隐藏胶囊。
    assert!(!should_show_capsule(
        page_bounds(),
        parent,
        true,
        true,
        true,
        true
    ));
    assert!(!should_show_capsule(
        page_bounds(),
        parent,
        true,
        true,
        false,
        false
    ));
    assert!(!should_show_capsule(
        page_bounds(),
        parent,
        true,
        false,
        true,
        false
    ));
    assert!(!should_show_capsule(
        NativeBounds {
            x: 1300.0,
            y: 0.0,
            width: 400.0,
            height: 300.0,
        },
        parent,
        true,
        true,
        true,
        false
    ));
    assert!(!should_show_capsule(
        page_bounds(),
        NativeBounds {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        },
        true,
        true,
        true,
        false
    ));
}

#[derive(Default)]
struct FakeBackend {
    calls: Vec<NativeGlassCall>,
    fail_show: bool,
}

impl NativeGlassBackend for FakeBackend {
    fn disable_page(&mut self) -> Result<(), String> {
        self.calls.push(NativeGlassCall::DisablePage);
        Ok(())
    }

    fn enable_page(&mut self) -> Result<(), String> {
        self.calls.push(NativeGlassCall::EnablePage);
        Ok(())
    }

    fn show_capsule(&mut self) -> Result<(), String> {
        self.calls.push(NativeGlassCall::ShowCapsule);
        if self.fail_show {
            return Err("SHOW_FAILED".into());
        }
        Ok(())
    }

    fn hide_capsule(&mut self) -> Result<(), String> {
        self.calls.push(NativeGlassCall::HideCapsule);
        Ok(())
    }
}

#[test]
fn td_041_u03_activity_engages_and_releases_native_shield_in_order() {
    let mut backend = FakeBackend::default();
    synchronize_native_glass(&mut backend, true).unwrap();
    synchronize_native_glass(&mut backend, false).unwrap();
    assert_eq!(
        backend.calls,
        [
            NativeGlassCall::DisablePage,
            NativeGlassCall::ShowCapsule,
            NativeGlassCall::EnablePage,
            NativeGlassCall::HideCapsule,
        ]
    );
}

#[test]
fn td_041_u04_failed_capsule_rolls_back_page_input() {
    let mut backend = FakeBackend {
        fail_show: true,
        ..Default::default()
    };
    let result = synchronize_native_glass(&mut backend, true);
    assert_eq!(result, Err("NATIVE_GLASS_UNAVAILABLE".into()));
    assert_eq!(
        backend.calls,
        [
            NativeGlassCall::DisablePage,
            NativeGlassCall::ShowCapsule,
            EnablePage,
            HideCapsule,
        ]
    );
}

use NativeGlassCall::{EnablePage, HideCapsule};
