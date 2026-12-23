// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Keep embedded frontend assets out of the native library.
#[inline(never)]
fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--aaw-managed-mcp") {
        if desktop_lib::run_managed_stdio().is_err() {
            eprintln!("托管 MCP 的项目、凭据或连接无法核实");
            std::process::exit(1);
        }
        return;
    }
    if std::env::args().any(|arg| arg == "--installer-ui") {
        desktop_lib::installer_ui::run(app_context);
        return;
    }
    #[cfg(all(windows, feature = "webview2-profile-ci"))]
    if desktop_lib::browser::bench::output_path().is_some() {
        desktop_lib::run_with_context(app_context());
        return;
    }
    let Some(_launch) = desktop_lib::notification_links::prepare_launch() else {
        return;
    };
    desktop_lib::run_with_context(app_context())
}
