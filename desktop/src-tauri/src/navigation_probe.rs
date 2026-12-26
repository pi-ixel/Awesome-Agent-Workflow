//! Built only by the local preflight manifest. Never starts Desktop's normal setup.
use crate::{panel_files, session_layout::SessionIdentity};

use tauri::{WebviewUrl, WebviewWindowBuilder};
#[tauri::command]
fn probe_result(app: tauri::AppHandle, result: String) {
    let result = if result == "PASS" && !crate::live_navigation::released() {
        "resources still leased".to_owned()
    } else {
        result
    };
    println!("WEBVIEW2 {result}");
    app.exit(if result == "PASS" { 0 } else { 1 });
}
#[tauri::command]
fn probe_cold() -> bool {
    crate::live_navigation::query_cold()
}
#[tauri::command]
fn probe_idle(watch: tauri::State<'_, panel_files::PanelWatchers>) -> bool {
    crate::live_navigation::released() && watch.count() == 0
}
#[tauri::command]
fn probe_metrics(payload: serde_json::Value) {
    println!("G3 {payload}");
}
#[tauri::command]
fn probe_edit(data: tauri::State<'_, crate::live_navigation::IsolatedData>) {
    let path = data.0.parent().unwrap().join("backend/DemoController.java");
    let source = std::fs::read_to_string(&path).unwrap();
    std::fs::write(path, format!("\n{source}")).unwrap();
}
#[tauri::command]
fn probe_revoke(data: tauri::State<'_, crate::live_navigation::IsolatedData>) {
    crate::storage_preferences::write_record(
        &data.0.join("configuration/preferences.json"),
        &serde_json::json!({}),
    )
    .unwrap()
}
pub fn run() {
    let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("nav-probe-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let data = dir.join("data");
    let git = |args: &[&str]| {
        let mut command = std::process::Command::new("git");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let status = command.current_dir(&dir).args(args).output().unwrap();
        assert!(
            status.status.success(),
            "{}",
            String::from_utf8_lossy(&status.stderr)
        );
    };
    git(&["init", "--bare", "repo.git"]);
    for name in ["workspace", "other"] {
        git(&[
            "--git-dir=repo.git",
            "worktree",
            "add",
            "--orphan",
            "-b",
            name,
            name,
        ]);
    }
    let peer = dir.join("backend");
    let denied = dir.join("private");
    std::fs::create_dir(&peer).unwrap();
    std::fs::create_dir(&denied).unwrap();
    let peer = peer.canonicalize().unwrap();
    let denied = denied.canonicalize().unwrap();
    let other = dir.join("other").canonicalize().unwrap();
    let dir = dir.join("workspace");
    let root = dir.canonicalize().unwrap();
    std::fs::write(
        peer.join("DemoController.java"),
        r#"@RestController
@RequestMapping("/demo")
public class DemoController {
@GetMapping("/list")
public String listing(){return "";}
}"#,
    )
    .unwrap();
    std::fs::write(root.join("demo.js"),"import request from '@/utils/request'\nexport function listing() { return request({url: '/demo/list', method: 'get'}) }").unwrap();
    let snapshot: crate::language_services::Files = [
        (
            "Caller.java".into(),
            std::fs::read_to_string(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../java-navigation-g1/fixture/Caller.java"),
            )
            .unwrap()
            .into(),
        ),
        (
            "Api.java".into(),
            std::fs::read_to_string(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../java-navigation-g1/fixture/Api.java"),
            )
            .unwrap()
            .into(),
        ),
    ]
    .into();
    for (name, text) in &snapshot {
        std::fs::write(root.join(name), text.as_bytes()).unwrap()
    }
    for id in ["S1", "S2"] {
        SessionIdentity::new("demo", &panel_files::display_path(&root), Some(id))
            .unwrap()
            .ensure(&data)
            .unwrap();
    }
    std::fs::write(
        other.join("Api.java"),
        format!("\n\n{}", snapshot["Api.java"]),
    )
    .unwrap();
    SessionIdentity::new("demo", &panel_files::display_path(&other), Some("S1"))
        .unwrap()
        .ensure(&data)
        .unwrap();
    for d in [&denied, &other] {
        std::fs::copy(
            peer.join("DemoController.java"),
            d.join("HiddenController.java"),
        )
        .unwrap();
    }
    let owner =
        SessionIdentity::new("demo", &panel_files::display_path(&root), Some("S1")).unwrap();
    let linked = panel_files::display_path(&peer);
    let key = format!(
        "aaw-desktop/session-projects/v3/demo/{}/S1",
        percent_encoding::utf8_percent_encode(&owner.project, percent_encoding::NON_ALPHANUMERIC)
    );
    use crate::storage_preferences::write_record;
    use serde_json::json;
    write_record(
        &owner.directory(&data).join("composer.json"),
        &json!({(key):json!({"paths":[linked]}).to_string()}),
    )
    .unwrap();
    write_record(&data.join("configuration/preferences.json"),&json!({"aaw-desktop/workspace/v1":json!({"projectFolders":{(owner.project):{"relatedPaths":[linked]}}}).to_string()})).unwrap();
    let init = format!(
        "window.__linked={};window.__denied={};window.__other={};window.__probeRoot={}",
        serde_json::to_string(&linked).unwrap(),
        serde_json::to_string(&panel_files::display_path(&denied)).unwrap(),
        serde_json::to_string(&panel_files::display_path(&other)).unwrap(),
        serde_json::to_string(&panel_files::display_path(&root)).unwrap()
    );
    let bench = std::env::var("AAW_G3_SHORT").as_deref() == Ok("1");
    let boundary = std::env::var("AAW_G3_BOUNDARY").unwrap_or_default();
    let large =
        bench && std::env::var("AAW_G3_SIZE").as_deref() == Ok("10000") && boundary.is_empty();
    let count = match boundary.as_str() {
        "rust" => 3741,
        "files" => 3998,
        "bytes" => 4,
        _ if large => 9997,
        _ if bench => 997,
        _ => 0,
    };
    if count > 0 {
        for i in 0..count {
            let group = root.join(format!("group{}", i / 50));
            if i % 50 == 0 {
                std::fs::create_dir(&group).unwrap()
            }
            let (ext, body) = match i % 3 {
                0 => (
                    "java",
                    format!("class Probe{i} {{ int value{i}(){{return {i};}} }}"),
                ),
                1 => ("ts", format!("export function Probe{i}(){{return {i}}}")),
                _ => ("rs", format!("pub struct Probe{i};")),
            };
            let body = if large && i == 9996 {
                "class ObsidianSentinel {}".to_owned()
            } else {
                body
            };
            let body = if boundary == "bytes" {
                format!("{body}\n{}", "          \n".repeat(140000))
            } else {
                body
            };
            std::fs::write(group.join(format!("Probe{i}.{ext}")), body).unwrap();
        }
    }
    if boundary == "rust" {
        let dir = root.join("rust-package/src");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            root.join("rust-package/Cargo.toml"),
            "[package]\nname='scope'\nversion='0.1.0'\nedition='2021'\n",
        )
        .unwrap();
        std::fs::write(dir.join("lib.rs"), "pub mod tail;").unwrap();
        for i in 0..254 {
            std::fs::write(
                dir.join(format!("dummy{i}.rs")),
                "pub struct Crossing; // ignored",
            )
            .unwrap();
        }
        std::fs::write(dir.join("tail.rs"), "pub struct Crossing; // declared").unwrap();
    }
    let test = match boundary.as_str() {
        "rust" => "Crossing",
        "files" => "Probe3997",
        "bytes" => "Probe3",
        _ => "",
    };
    let cold_alias = large && std::env::var("AAW_G3_ALIAS").as_deref() == Ok("1");
    let init = format!(
        "{init};window.__coldAlias={cold_alias};window.__large={large};window.__bench={bench};window.__limit='{test}'"
    );
    let profile = dir.with_extension("profile");
    let mut ctx = tauri::generate_context!();
    ctx.config_mut().app.windows.clear();
    tauri::Builder::default()
        .manage(crate::live_navigation::IsolatedData(data))
        .manage(crate::text_window::Windows::default())
        .manage(crate::ops_service::OpsHost::default())
        .manage(panel_files::PanelWatchers::default())
        .invoke_handler(tauri::generate_handler![
            crate::code_navigation::code_navigation,
            panel_files::panel_preview,
            crate::text_window::panel_window,
            panel_files::panel_watch,
            panel_files::panel_unwatch,
            probe_result,
            probe_idle,
            probe_cold,
            probe_metrics,
            probe_edit,
            probe_revoke,
            crate::panel_file_search::panel_file_search_start,
            crate::panel_file_search::panel_file_search_page,
            crate::panel_file_search::panel_file_search_stop
        ])
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .visible(false)
                .focused(false)
                .data_directory(profile)
                .initialization_script(&init)
                .build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(if large {
                    210
                } else if bench {
                    100
                } else {
                    35
                }));
                eprintln!("WEBVIEW2 timeout");
                handle.exit(2);
            });
            Ok(())
        })
        .run(ctx)
        .unwrap()
}
