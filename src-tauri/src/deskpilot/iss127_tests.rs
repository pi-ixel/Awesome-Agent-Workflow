use super::*;
use serde_json::{Value, json};
use std::time::Duration;
use tauri::Listener;

// 装配层：真实 Host/check_write/HTTP/Overlay MockRuntime；替身为 fake sidecar 与 MockRuntime。
// 本文件不把窗口标签或 fake 业务响应当作真实 UIA、光标或 OS 行为证据。

type Iss127Host = Arc<DeskPilotHost<tauri::test::MockRuntime>>;

async fn tool_result(config: &HttpConfig, tool: &str, mut arguments: Value, id: i64) -> Value {
    if arguments.get("process").is_none() {
        arguments["process"] = json!("mspaint.exe");
    }
    reqwest::Client::new()
        .post(&config.url)
        .header("Authorization", &config.headers["Authorization"])
        .json(&json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":tool,"arguments":arguments}}))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap()
}

fn structured_arguments(tool: &str) -> Value {
    match tool {
        "click_element" => json!({"token":"fixture-token","name":"Toggle Target","control_type":"CheckBox"}),
        "type_element" => json!({"token":"fixture-token","name":"Range Target","text":"37"}),
        "scroll" => json!({"token":"fixture-token","name":"Scroll Target","direction":"down","amount":1}),
        "browser_click" => json!({"target_id":"fixture-target","name":"Click Target"}),
        "browser_type" => json!({"target_id":"fixture-target","name":"Edit Target","text":"ISS127_SYNTHETIC"}),
        "launch_app" => json!({"app":"mspaint.exe"}),
        "activate_window" => json!({"token":"fixture-token"}),
        "set_window_rect" => json!({"token":"fixture-token","rect":[100,100,740,580]}),
        "set_clipboard" => json!({"text":"ISS127_SYNTHETIC"}),
        "get_ui_tree" => json!({"window":1}),
        "screenshot" => json!({"scope":"fullscreen"}),
        "get_clipboard" => json!({}),
        "attach" => json!({"process":"mspaint.exe"}),
        "future_write" => json!({"value":"synthetic"}),
        _ => json!({"token":"fixture-token"}),
    }
}

async fn current_activation_id(host: &Iss127Host) -> String {
    let status = host.status().await;
    status["control_sessions"][0]["activation_id"]
        .as_str()
        .expect("当前 activation_id 缺失")
        .to_string()
}

async fn assert_structured_overlay(tool: &str) {
    let (_temporary, app, host, config) = fixture_host(&format!("iss127-{tool}")).await;
    let response = tool_result(&config, tool, structured_arguments(tool), 1).await;
    assert_eq!(response_error_code(&response), "", "{tool}: {response}");
    assert_eq!(host.status().await["lease"], Value::Null, "{tool} 不应创建物理 Lease");
    assert!(
        !overlay_labels(app.handle()).is_empty(),
        "{tool} 是 Structured 写入，必须创建提示层"
    );
    assert_eq!(host.status().await["control_target"], json!("session-a"));
    cleanup_host(&host).await;
}

#[test]
fn tc127_u01_first_and_repeated_activation_reuse_identity() {
    let mut registry = ControlRegistry::default();
    let first = registry.activate("A");
    let second = registry.activate("A");
    assert_eq!(first.activation_id, second.activation_id);
    assert_eq!(registry.len(), 1);
    assert_eq!(registry.target().unwrap().session_id, "A");
}

#[test]
fn tc127_u02_release_requires_matching_activation() {
    let mut registry = ControlRegistry::default();
    let active = registry.activate("A");
    let stale = registry.release("A", "stale");
    assert!(!stale.removed);
    assert!(registry.contains("A"));
    let matching = registry.release("A", &active.activation_id);
    assert!(matching.removed);
    assert!(registry.target().is_none());
}

#[test]
fn tc127_u03_latest_target_is_removed_without_touching_other_sessions() {
    let mut registry = ControlRegistry::default();
    registry.activate("A");
    registry.activate("B");
    assert_eq!(registry.target().unwrap().session_id, "B");
    let removed = registry.release("B", "B1");
    assert!(removed.removed);
    assert!(registry.contains("A"));
    assert_eq!(registry.target().unwrap().session_id, "A");
    registry.release("A", "A1");
    assert!(registry.target().is_none());
}

#[test]
fn tc127_u04_rebind_retire_and_revoke_preserve_lifecycle_boundaries() {
    let mut registry = ControlRegistry::default();
    let active = registry.activate("A");
    let rebound = registry.rebind("A", "B");
    assert_eq!(rebound.session_id, "B");
    assert_eq!(rebound.activation_id, active.activation_id);
    registry.retire("A");
    assert!(!registry.contains("A"));
    let revoked = registry.revoke("B");
    assert!(revoked.removed);
    assert!(!registry.contains("B"));
    assert!(registry.target().is_none());
}

#[test]
fn tc127_u05_clear_only_removes_matching_generation() {
    let mut registry = ControlRegistry::default();
    registry.activate("A");
    registry.activate("B");
    let cleared = registry.clear("old-generation");
    assert_eq!(cleared.generation, "old-generation");
    assert_eq!(cleared.inactive.len(), 2);
    assert!(registry.target().is_none());
    assert_eq!(registry.overlay_mode(), ControlMode::Structured);
}

#[test]
fn tc127_u06_every_write_requires_overlay_but_not_physical_lease() {
    for tool in WRITE_TOOLS {
        assert!(requires_overlay(tool), "{tool} 未纳入提示层");
    }
    assert!(requires_physical_lease("move", false));
    assert!(!requires_physical_lease("scroll", true));
    assert!(!requires_physical_lease("click_element", false));
}

#[tokio::test]
async fn tc127_a01_uia_creates_overlay_without_physical_lease() {
    assert_structured_overlay("click_element").await;
}

#[tokio::test]
async fn tc127_a02_browser_click_uses_structured_overlay() {
    assert_structured_overlay("browser_click").await;
}

#[tokio::test]
async fn tc127_a02_browser_type_uses_structured_overlay() {
    assert_structured_overlay("browser_type").await;
}

#[tokio::test]
async fn tc127_a02_launch_app_uses_structured_overlay() {
    assert_structured_overlay("launch_app").await;
}

#[tokio::test]
async fn tc127_a02_activate_window_uses_structured_overlay() {
    assert_structured_overlay("activate_window").await;
}

#[tokio::test]
async fn tc127_a02_set_window_rect_uses_structured_overlay() {
    assert_structured_overlay("set_window_rect").await;
}

#[tokio::test]
async fn tc127_a02_set_clipboard_uses_structured_overlay() {
    assert_structured_overlay("set_clipboard").await;
}

#[tokio::test]
async fn tc127_a03_read_only_tools_do_not_create_control() {
    let (_temporary, app, host, config) = fixture_host("iss127-read-only").await;
    for (index, tool) in ["get_ui_tree", "screenshot", "get_clipboard", "attach"].iter().enumerate() {
        let response = tool_result(&config, tool, structured_arguments(tool), index as i64 + 1).await;
        assert_eq!(response_error_code(&response), "", "{tool}: {response}");
    }
    assert!(overlay_labels(app.handle()).is_empty());
    let status = host.status().await;
    assert_eq!(status["lease"], Value::Null);
    assert!(status["control_sessions"].as_array().unwrap().is_empty());
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a04_mixed_channels_keep_one_activation_without_hide() {
    #[cfg(windows)]
    let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
    let (_temporary, app, host, config) = fixture_host("iss127-mixed").await;
    for (id, tool) in ["click_element", "click_element", "move", "click_element"].iter().enumerate() {
        let arguments = if *tool == "move" {
            json!({"x":1000,"y":400})
        } else {
            structured_arguments(tool)
        };
        let response = tool_result(&config, tool, arguments, id as i64 + 1).await;
        assert_eq!(response_error_code(&response), "");
        if *tool == "move" {
            assert!(!overlay_labels(app.handle()).is_empty(), "物理写入前提示必须存在");
        }
    }
    assert!(!overlay_labels(app.handle()).is_empty());
    let root = host.bridge.lock().await.as_ref().unwrap().control.root.clone();
    let events = std::fs::read_to_string(root.join("control-events.jsonl")).unwrap();
    assert!(!events.contains("hidden") && !events.contains("inactive"), "{events}");
    let entries: Vec<Value> = events
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .collect();
    let activation_ids: std::collections::BTreeSet<String> = entries
        .iter()
        .filter_map(|entry| entry["activation_id"].as_str().map(str::to_string))
        .collect();
    assert_eq!(activation_ids.len(), 1);
    let modes: Vec<String> = entries
        .iter()
        .filter(|entry| entry["event"] == "mode")
        .filter_map(|entry| entry["mode"].as_str().map(str::to_string))
        .collect();
    assert_eq!(modes, ["Structured", "Physical"]);
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a05_stale_release_does_not_close_new_activation() {
    let (_temporary, _app, host, config) = fixture_host("iss127-stale-release").await;
    tool_result(&config, "click_element", structured_arguments("click_element"), 1).await;
    let current_id = current_activation_id(&host).await;
    let stale = host.release_control("session-a", "stale").await.unwrap();
    assert!(!stale);
    let current = host.release_control("session-a", &current_id).await.unwrap();
    assert!(current);
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a06_takeover_active_only_terminates_latest_session() {
    let (_temporary, _app, host, config_a) = fixture_host("iss127-active-target").await;
    let config_b = host.provision(_app.handle(), "session-b".into()).await.unwrap();
    tool_result(&config_a, "click_element", structured_arguments("click_element"), 1).await;
    tool_result(&config_b, "click_element", structured_arguments("click_element"), 2).await;
    host.takeover_active().await.unwrap();
    let a = tool_result(&config_a, "click_element", structured_arguments("click_element"), 3).await;
    let b = tool_result(&config_b, "click_element", structured_arguments("click_element"), 4).await;
    assert_eq!(response_error_code(&a), "");
    assert_eq!(response_error_code(&b), "USER_TAKEOVER");
    assert!(is_terminated(&host, "session-b"));
    assert!(!is_terminated(&host, "session-a"));
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a07_physical_and_structured_sessions_can_coexist() {
    #[cfg(windows)]
    let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
    let (_temporary, _app, host, config_a) = fixture_host("iss127-coexist").await;
    let config_b = host.provision(_app.handle(), "session-b".into()).await.unwrap();
    move_result(&config_a, "mspaint.exe").await;
    let response = tool_result(&config_b, "click_element", structured_arguments("click_element"), 1).await;
    assert_eq!(response_error_code(&response), "");
    assert_eq!(host.status().await["lease"]["session_id"], json!("session-a"));
    assert_eq!(host.status().await["control_target"], json!("session-b"));
    host.release_lease("session-a").await.unwrap();
    assert_eq!(host.status().await["overlay_mode"], json!("Structured"));
    cleanup_host(&host).await;
}

#[cfg(windows)]
struct EscConflict;

#[cfg(windows)]
impl EscConflict {
    fn new() -> Self {
        unsafe {
            windows::Win32::UI::Input::KeyboardAndMouse::RegisterHotKey(
                None,
                53101,
                windows::Win32::UI::Input::KeyboardAndMouse::HOT_KEY_MODIFIERS(0),
                0x1b,
            )
            .expect("注册测试 Esc 冲突失败");
        }
        Self
    }
}

#[cfg(windows)]
impl Drop for EscConflict {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::UI::Input::KeyboardAndMouse::UnregisterHotKey(None, 53101);
        }
    }
}

#[cfg(not(windows))]
struct EscConflict;

#[cfg(not(windows))]
impl EscConflict {
    fn new() -> Self { Self }
}

#[tokio::test]
async fn tc127_a08_structured_overlay_failure_prevents_business_call() {
    let (_temporary, _app, host, config) = fixture_host("iss127-first-failure").await;
    let _conflict = EscConflict::new();
    let response = tool_result(&config, "click_element", structured_arguments("click_element"), 1).await;
    assert_eq!(response_error_code(&response), "OVERLAY_UNAVAILABLE");
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a09_physical_upgrade_failure_does_not_execute_or_create_lease() {
    #[cfg(windows)]
    let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
    let (_temporary, app, host, config) = fixture_host("iss127-upgrade-failure").await;
    tool_result(&config, "click_element", structured_arguments("click_element"), 1).await;
    assert!(!overlay_labels(app.handle()).is_empty(), "前置 Structured 未建立");
    let _conflict = EscConflict::new();
    let response = move_result(&config, "mspaint.exe").await;
    assert_eq!(response_error_code(&response), "OVERLAY_UNAVAILABLE");
    assert_eq!(host.status().await["lease"], Value::Null);
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a10_sidecar_eof_cleans_overlay_and_lease() {
    #[cfg(windows)]
    let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
    let (_temporary, app, host, config) = fixture_host("iss127-eof").await;
    move_result(&config, "mspaint.exe").await;
    assert!(!overlay_labels(app.handle()).is_empty());
    {
        let mut guard = host.bridge.lock().await;
        let bridge = guard.as_mut().unwrap();
        bridge.child.kill().await.unwrap();
        bridge.child.wait().await.unwrap();
    }
    for _ in 0..50 {
        if overlay_labels(app.handle()).is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(overlay_labels(app.handle()).is_empty(), "EOF 后提示层未清理");
    assert_eq!(host.status().await["lease"], Value::Null);
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a11_late_response_does_not_recreate_overlay() {
    let _environment = ENVIRONMENT.lock().unwrap();
    let temporary = tempfile::tempdir().unwrap();
    let executable = compile_silent_sidecar(temporary.path(), "iss127-late-response");
    let target = temporary.path().join("active").join("deskpilot.exe");
    std::fs::create_dir_all(target.parent().unwrap()).unwrap();
    std::fs::copy(&executable, &target).unwrap();
    unsafe {
        std::env::set_var("AAW_DESKPILOT_EXE", &target);
        std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
    }
    let app = tauri::test::mock_app();
    let host: Iss127Host = Arc::new(DeskPilotHost::default());
    host.add_allowed_app("mspaint.exe").await.unwrap();
    let config = host.provision(app.handle(), "session-a".into()).await.unwrap();
    let response = tool_result(&config, "click_element", structured_arguments("click_element"), 1).await;
    host.release_lease("session-a").await.unwrap();
    assert_eq!(response["error"]["data"]["side_effect"], json!("unknown"));
    assert!(overlay_labels(app.handle()).is_empty());
    assert_eq!(host.status().await["lease"], Value::Null);
    cleanup_host(&host).await;
}

#[test]
fn tc127_a12_overlay_sets_display_affinity_in_own_process() {
    let source = include_str!("../deskpilot_overlay.rs");
    assert!(source.contains("SetWindowDisplayAffinity"), "提示窗未设置截图排除");
    assert!(source.contains("WDA_EXCLUDEFROMCAPTURE"), "未使用 WDA_EXCLUDEFROMCAPTURE");
}

#[tokio::test]
async fn tc127_a13_structured_write_does_not_add_takeover_approval() {
    let (_temporary, app, host, config) = fixture_host("iss127-permissions").await;
    let approvals = Arc::new(Mutex::new(Vec::<Value>::new()));
    let approvals_worker = approvals.clone();
    let _listener = app.listen("deskpilot://approval", move |event| {
        if let Ok(payload) = serde_json::from_str::<Value>(event.payload()) {
            approvals_worker.lock().unwrap().push(payload);
        }
    });
    let response = tool_result(&config, "click_element", structured_arguments("click_element"), 1).await;
    assert_eq!(response_error_code(&response), "");
    assert!(approvals.lock().unwrap().iter().all(|event| event["tool"] != "takeover"));
    assert!(!overlay_labels(app.handle()).is_empty());
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a14_legacy_release_and_lifecycle_commands_still_cleanup() {
    #[cfg(windows)]
    let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
    let (_temporary, app, host, config) = fixture_host("iss127-legacy-release").await;
    move_result(&config, "mspaint.exe").await;
    host.rebind("session-a", "session-b").await.unwrap();
    assert_eq!(host.status().await["lease"]["session_id"], json!("session-b"));
    host.release_lease("session-b").await.unwrap();
    host.retire("session-a").await.unwrap();
    host.revoke("session-b").await.unwrap();
    let before_shutdown = host.status().await;
    assert_eq!(before_shutdown["paused"], json!(false));
    host.shutdown().await.unwrap();
    assert!(overlay_labels(app.handle()).is_empty());
    let status = host.status().await;
    assert_eq!(status["lease"], Value::Null);
}

#[test]
fn tc127_a15_losing_all_monitors_cleans_existing_overlay() {
    let _environment = ENVIRONMENT.lock().unwrap();
    #[cfg(windows)]
    let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
    let app = tauri::test::mock_app();
    let mut overlays = crate::deskpilot_overlay::OverlayWindows::default();
    overlays
        .show_with_monitors(
            app.handle(),
            "session-a",
            false,
            vec![crate::deskpilot_overlay::OverlayMonitor { x: 0, y: 0, width: 1920, height: 1080 }],
        )
        .unwrap();
    let error = overlays.show_with_monitors(app.handle(), "session-a", false, Vec::new()).unwrap_err();
    assert!(error.contains("显示器"));
    assert!(overlay_labels(app.handle()).is_empty());
}

#[test]
fn tc127_a16_partial_failure_preserves_non_owned_window() {
    let _environment = ENVIRONMENT.lock().unwrap();
    #[cfg(windows)]
    let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
    let app = tauri::test::mock_app();
    tauri::WebviewWindowBuilder::new(
        &app,
        "deskpilot-overlay-1-banner-0",
        tauri::WebviewUrl::App("deskpilot-overlay.html".into()),
    )
    .build()
    .unwrap();
    let mut overlays = crate::deskpilot_overlay::OverlayWindows::default();
    let error = overlays
        .show_with_monitors(
            app.handle(),
            "session-a",
            false,
            vec![crate::deskpilot_overlay::OverlayMonitor { x: 0, y: 0, width: 1920, height: 1080 }],
        )
        .unwrap_err();
    assert!(error.contains("创建接管提示窗口失败"));
    assert!(app.get_webview_window("deskpilot-overlay-1-frame-0").is_none());
    assert!(app.get_webview_window("deskpilot-overlay-1-banner-0").is_some());
}

#[test]
fn tc127_a17_paused_without_monitor_hides_existing_windows() {
    let _environment = ENVIRONMENT.lock().unwrap();
    #[cfg(windows)]
    let _recovery = crate::deskpilot_overlay::RestoreSystemCursorsOnDrop;
    let app = tauri::test::mock_app();
    let mut overlays = crate::deskpilot_overlay::OverlayWindows::default();
    overlays
        .show_with_monitors(
            app.handle(),
            "session-a",
            false,
            vec![crate::deskpilot_overlay::OverlayMonitor { x: 0, y: 0, width: 1920, height: 1080 }],
        )
        .unwrap();
    overlays.show_with_monitors(app.handle(), "session-a", true, Vec::new()).unwrap();
    assert!(overlay_labels(app.handle()).is_empty());
}

#[test]
fn tc127_a18_future_write_inherits_single_write_gate() {
    let source = include_str!("../deskpilot.rs");
    let gate = source
        .split("async fn check_write")
        .nth(1)
        .and_then(|text| text.split("fn is_host_window").next())
        .expect("check_write 生产入口");
    assert!(gate.contains("requires_overlay"), "统一写门未使用 requires_overlay，新增工具可能漏接");
}

fn compile_silent_sidecar(directory: &Path, name: &str) -> PathBuf {
    let source = directory.join(format!("{name}.rs"));
    let executable = directory.join(format!("{name}.exe"));
    std::fs::write(
        &source,
        r#"
use std::io::{self, BufRead, Write};
fn main() {
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.contains("tools/call") { continue; }
        let Some(start) = line.find("\"id\":") else { continue };
        let tail = &line[start + 5..];
        let end = tail.find([',', '}']).unwrap_or(tail.len());
        let id = tail[..end].trim();
        let result = if line.contains("tools/list") {
            "{\"tools\":[{\"name\":\"click_element\"}]}"
        } else {
            "{\"protocolVersion\":\"2025-11-25\",\"serverInfo\":{\"name\":\"fixture\",\"version\":\"1\"},\"capabilities\":{}}"
        };
        println!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{result}}}");
        io::stdout().flush().unwrap();
    }
}
"#,
    )
    .unwrap();
    let output = std::process::Command::new("rustc").arg(&source).arg("-o").arg(&executable).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    executable
}

#[tokio::test]
async fn tc127_a19_request_timeout_and_late_response_do_not_reactivate() {
    let _environment = ENVIRONMENT.lock().unwrap();
    let temporary = tempfile::tempdir().unwrap();
    let executable = compile_silent_sidecar(temporary.path(), "iss127-timeout");
    let target = temporary.path().join("active").join("deskpilot.exe");
    std::fs::create_dir_all(target.parent().unwrap()).unwrap();
    std::fs::copy(&executable, &target).unwrap();
    unsafe {
        std::env::set_var("AAW_DESKPILOT_EXE", &target);
        std::env::set_var("AAW_DESKPILOT_HOME", temporary.path().join("home"));
    }
    let app = tauri::test::mock_app();
    let host: Iss127Host = Arc::new(DeskPilotHost::default());
    host.add_allowed_app("mspaint.exe").await.unwrap();
    let config = host.provision(app.handle(), "session-a".into()).await.unwrap();
    let request_config = HttpConfig {
        name: config.name.clone(),
        url: config.url.clone(),
        headers: config.headers.clone(),
        options: config.options.clone(),
    };
    let request = tokio::spawn(async move {
        tool_result(&request_config, "click_element", structured_arguments("click_element"), 1).await
    });
    tokio::task::yield_now().await;
    let response = request.await.unwrap();
    assert_eq!(response["error"]["data"]["side_effect"], json!("unknown"));
    drop(_environment);
    let current_id = current_activation_id(&host).await;
    let removed = host.release_control("session-a", &current_id).await.unwrap();
    assert!(removed);
    cleanup_host(&host).await;
}

#[tokio::test]
async fn tc127_a20_control_log_failure_is_diagnostic_not_restore_state() {
    let (_temporary, _app, host, config) = fixture_host("iss127-log-failure").await;
    unsafe { std::env::set_var("AAW_DESKPILOT_CONTROL_LOG_FAIL", "1") }
    let response = tool_result(&config, "click_element", structured_arguments("click_element"), 1).await;
    assert_eq!(response_error_code(&response), "");
    let status = host.status().await;
    assert_eq!(status["control_target"], json!("session-a"));
    assert!(status["control_diagnostics"].as_str().unwrap_or_default().contains("control-events"));
    unsafe { std::env::remove_var("AAW_DESKPILOT_CONTROL_LOG_FAIL") }
    cleanup_host(&host).await;
}
