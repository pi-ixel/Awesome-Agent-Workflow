use tauri_runtime::{
    window::{PendingWindow, WindowBuilder},
    ResizeDirection::*,
    Runtime, WindowDispatch,
};
use tauri_runtime_wry::{WindowBuilderWrapper, Wry};
use windows::Win32::UI::WindowsAndMessaging::*;

#[test]
fn interrupted_drag_does_not_block_moving_or_resizing() {
    let runtime = Wry::<()>::new_any_thread(Default::default()).unwrap();
    let builder = WindowBuilderWrapper::new()
        .visible(false)
        .decorations(false);
    let pending = PendingWindow::new(builder, "drag-test").unwrap();
    let window = runtime
        .create_window(pending, None::<fn(tauri_runtime::window::RawWindow)>)
        .unwrap()
        .dispatcher;
    // 只取走消息，不进入系统移动循环，模拟没有 WM_EXITSIZEMOVE 的快速松手。
    let expect_hit = |hit: u32| {
        let mut msg = MSG::default();
        assert!(
            unsafe {
                PeekMessageW(
                    &mut msg,
                    None,
                    WM_NCLBUTTONDOWN,
                    WM_NCLBUTTONDOWN,
                    PM_REMOVE,
                )
            }
            .as_bool(),
            "缺少窗口拖动消息，命中区 {hit}"
        );
        assert_eq!(msg.wParam.0, hit as usize);
    };
    window.start_dragging().unwrap();
    expect_hit(HTCAPTION);
    window.start_dragging().unwrap();
    expect_hit(HTCAPTION);
    for (direction, hit) in [
        (North, HTTOP),
        (South, HTBOTTOM),
        (West, HTLEFT),
        (East, HTRIGHT),
        (NorthWest, HTTOPLEFT),
        (NorthEast, HTTOPRIGHT),
        (SouthWest, HTBOTTOMLEFT),
        (SouthEast, HTBOTTOMRIGHT),
    ] {
        window.start_resize_dragging(direction).unwrap();
        expect_hit(hit);
    }
    window.maximize().unwrap();
    window.unmaximize().unwrap();
    window.start_dragging().unwrap();
    expect_hit(HTCAPTION);
}
