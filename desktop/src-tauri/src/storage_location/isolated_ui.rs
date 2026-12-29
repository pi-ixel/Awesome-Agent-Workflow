// Private test build only. No normal setup, network, updater, enterprise identity,
// shell, launchers, global shortcuts, user config, or credentials in this entry.
use super::*;
use std::borrow::Cow;
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{WebviewUrl, WebviewWindowBuilder, Wry};
#[link(name = "user32")]
unsafe extern "system" {
    fn GetThreadDesktop(id: u32) -> isize;
    fn GetUserObjectInformationW(
        handle: isize,
        which: i32,
        buf: *mut u16,
        size: u32,
        out: *mut u32,
    ) -> i32;
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetCurrentThreadId() -> u32;
}
fn check_desktop() {
    assert_eq!(std::env::var("RUNNER_ENVIRONMENT").unwrap(), "github-hosted");
    assert_eq!(std::env::var("GITHUB_ACTIONS").unwrap(), "true");
    let mut name = [0u16; 128];
    let mut len = 0;
    unsafe {
        let desktop = GetThreadDesktop(GetCurrentThreadId());
        assert!(
            desktop != 0
                && GetUserObjectInformationW(desktop, 2, name.as_mut_ptr(), 256, &mut len) != 0
        );
    }
    assert_eq!(
        String::from_utf16(&name[..(len / 2 - 1) as usize])
            .unwrap()
            .to_ascii_lowercase(),
        "default"
    );
}
fn portable_root() -> PathBuf {
    let executable = std::env::current_exe().unwrap().canonicalize().unwrap();
    assert_eq!(executable.file_name().unwrap(), "desktop-i1.exe");
    executable.parent().unwrap().to_owned()
}
struct LocalAssets(PathBuf);
impl tauri::Assets<Wry> for LocalAssets {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let relative = key.as_ref().trim_start_matches('/');
        if relative.is_empty()
            || relative.contains("..")
            || !relative
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._/-".contains(&b))
        {
            return None;
        }
        let f = self.0.join(relative).canonicalize().ok()?;
        if !f.starts_with(&self.0) {
            return None;
        }
        Some(Cow::Owned(fs::read(f).ok()?))
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}
#[tauri::command]
async fn i1_input(
    view: tauri::Webview,
    method: String,
    params: serde_json::Value,
) -> Result<(), String> {
    if view.label() != "main"
        || !matches!(
            method.as_str(),
            "Input.dispatchMouseEvent" | "Input.dispatchKeyEvent" | "Input.insertText"
        )
        || !params.is_object()
        || params.to_string().len() > 2048
    {
        return Err("invalid input".into());
    }
    crate::browser::evidence::call_cdp(&view, &method, params).await?;
    Ok(())
}
#[tauri::command]
async fn i1_shot(view: tauri::Webview, step: u8) -> Result<usize, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if view.label() != "main" || step == 0 || step > 32 {
        return Err("invalid local test step".into());
    }
    let id = std::env::var("EDITOR_UI_ID").unwrap();
    let uuid = uuid::Uuid::parse_str(&id).unwrap();
    assert_eq!(uuid.simple().to_string(), id);
    let dir = portable_root().join(format!("run-{id}"));
    let shot = crate::browser::evidence::call_cdp(
        &view,
        "Page.captureScreenshot",
        serde_json::json!({"format":"png","captureBeyondViewport":false}),
    )
    .await?;
    let png = STANDARD
        .decode(shot["data"].as_str().ok_or("missing image")?)
        .map_err(|e| e.to_string())?;
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("invalid png".into());
    }
    let mut file =
        File::create_new(dir.join(format!("frame-{step:02}.png"))).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut file, &png).map_err(|e| e.to_string())?;
    Ok(png.len())
}
#[tauri::command]
fn i1_event(app: tauri::AppHandle, stage: String, ok: Option<bool>) {
    if stage.len() > 512 || stage.contains(['\n', '\r']) {
        app.exit(4);
        return;
    }
    if stage=="TESTREPLACE" {
        let id=std::env::var("EDITOR_UI_ID").unwrap();
        assert_eq!(uuid::Uuid::parse_str(&id).unwrap().simple().to_string(),id);
        let file=portable_root().join(format!("run-{id}")).join("fixture/stale.java");
        let value=std::fs::read(&file).unwrap();
        assert_eq!(value,b"alpha token_one\n");
        let at=file.metadata().unwrap().modified().unwrap();
        std::fs::write(&file,b"alpha token_two\n").unwrap();
        std::fs::File::options().write(true).open(&file).unwrap().set_modified(at).unwrap();
        assert_eq!(file.metadata().unwrap().modified().unwrap(),at);
    }
    eprintln!("I1 stage={stage} status={ok:?}");
    if let Some(ok) = ok {
        crate::live_navigation::shutdown();
        app.exit(if ok { 0 } else { 1 });
    }
}
#[test]
#[ignore = "invoked in an isolated process by verify-workbench-native.mjs"]
fn offline_webview() {
    let id = std::env::var("EDITOR_UI_ID").unwrap();
    let uuid = uuid::Uuid::parse_str(&id).unwrap();
    assert_eq!(uuid.simple().to_string(), id);
    check_desktop();
    let evidence = portable_root();
    let session = evidence.join(format!("run-{id}"));
    let mode = std::env::var("EDITOR_UI_MODE").unwrap();
    let reopen = matches!(mode.as_str(), "reopen-on" | "reopen-off");
    let owner = if reopen {
        let seed = std::env::var("EDITOR_UI_SEED").unwrap();
        assert_eq!(uuid::Uuid::parse_str(&seed).unwrap().simple().to_string(), seed);
        assert_ne!(seed, id);
        seed
    } else {
        assert!(std::env::var_os("EDITOR_UI_SEED").is_none());
        id.clone()
    };
    let original = evidence.join(format!("run-{owner}"));
    assert_eq!(original.canonicalize().unwrap(), original);
    let project = original.join("fixture");
    assert_eq!(session.canonicalize().unwrap(), session);
    assert_eq!(project.canonicalize().unwrap(), project);
    let data = original.join("data");
    let profile = original.join("webview");
    assert!(project.is_dir() && data.exists()==reopen);
    if reopen {
        assert!(profile.is_dir());
        assert_eq!(profile.canonicalize().unwrap(), profile);
        assert!(original.join("run.json").is_file());
        File::create_new(original.join(format!("{mode}.lock"))).unwrap();
    } else {
        assert!(!profile.exists());
    }
    if !reopen { fs::create_dir(&data).unwrap(); } else { assert_eq!(data.canonicalize().unwrap(),data); }
    let root = crate::panel_files::display_path(&project.canonicalize().unwrap());
    let twin=crate::panel_files::display_path(&original.join("twin"));
    let w = serde_json::json!({"version":1,"recent":[{"path":root},{"path":twin}],"favorites":[],"removedProjects":[]});
    write_record(
        &data.join("configuration/preferences.json"),
        &serde_json::json!({"aaw-desktop/workspace/v1":w.to_string()}),
    )
    .unwrap();
    let storage = StorageLocation {
        state: Mutex::new(Location {
            active: Some(data.clone()),
            ..Default::default()
        }),
        error: Mutex::new(None),
        default: data.clone(),
        control: data.join("control"),
        _lock: File::create_new(data.join(format!("lock-{id}"))).unwrap(),
    };
    let mut ctx = tauri::generate_context!();
    let conf = ctx.config_mut();
    conf.app.windows.clear();
    conf.build.dev_url = None;
    conf.identifier = format!("com.aaw.i1.test{owner}");
    conf.app.security.csp = None;
    conf.app.security.dev_csp = None;
    conf.app.security.asset_protocol.enable = false;
    let assets = evidence.join("ui-dist").canonicalize().unwrap();
    assert_eq!(assets, evidence.join("ui-dist"));
    assert!(fs::read_to_string(assets.join("index.html"))
        .unwrap()
        .contains("default-src 'none'"));
    let _ = ctx.set_assets(Box::new(LocalAssets(assets)));
    assert!(matches!(
        mode.as_str(),
        "preflight" | "editor-on" | "editor-off" | "composer" | "reopen-on" | "reopen-off"
    ));
    let init = format!(
        "window.I1={};",
        serde_json::json!({"twin":twin,"root":root,"mode":mode,"owner":owner})
    );
    let flags = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap();
    assert!(
        flags.contains("--host-resolver-rules=\"MAP * ~NOTFOUND\"")
            && flags.contains("--disable-background-networking")
            && flags.contains("--proxy-server=http://127.0.0.1:")
            && flags.contains("--disable-quic")
    );
    tauri::Builder::<Wry>::default().any_thread()
        .manage(storage)
        .manage(crate::live_navigation::IsolatedData(data.clone()))
        .manage(crate::text_window::Windows::default())
        .manage(crate::ops_service::OpsHost::default())
        .manage(crate::panel_files::PanelWatchers::default())
        .invoke_handler(tauri::generate_handler![
            i1_event, i1_shot, i1_input, crate::editor_rules::editor_rules, crate::code_navigation::code_navigation,
            crate::panel_files::panel_directory,crate::panel_files::panel_stat,
            crate::panel_files::panel_preview,crate::panel_files::panel_watch,crate::panel_files::panel_unwatch,
            crate::panel_text::panel_save_text,crate::text_window::panel_window,
            crate::editor_recovery::editor_recovery_read,crate::editor_recovery::editor_recovery_write,
            crate::panel_file_search::panel_file_search_start,crate::panel_file_search::panel_file_search_page,
            crate::panel_file_search::panel_file_search_stop])
        .setup(move|app|{
            check_desktop();
            assert_eq!(data_dir(app.handle()).unwrap(),data);
            let w=WebviewWindowBuilder::new(app,"main",WebviewUrl::App("index.html".into()))
                .visible(false).focused(false).inner_size(1280.,800.)
                .on_navigation(|url| matches!(url.host_str(),Some("tauri.localhost")) && matches!(url.scheme(),"http"|"https"))
                .data_directory(profile).initialization_script(&init).build()?;
            check_desktop();
            assert!(!w.is_visible()?);
            eprintln!("I1 ephemeral hosted VM verified, isolated config and profile, local asset bundle, dedicated CI desktop");
            w.show()?;
            let a=app.handle().clone();
            std::thread::spawn(move||{
                std::thread::sleep(std::time::Duration::from_secs(400));
                eprintln!("I1 deadline");
                a.exit(3);
            });
            Ok(())
        }).run(ctx).unwrap()
}
