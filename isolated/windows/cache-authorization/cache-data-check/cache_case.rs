
// Appended only to the existing cfg(all(test, windows, feature = "local-navigation"))
// workbench module inside the disposable runner. The original isolated entry and
// all production authorization, persistence and IPC implementations stay intact.
#[cfg(all(test, windows))]
#[test]
#[ignore = "dedicated hosted VM only, invoked by verify-cache-ui.mjs"]
fn cache_webview() {
    use std::os::windows::fs::MetadataExt;
    let env = |name: &str| std::env::var(name).unwrap();
    let guid = |value: &str| {
        let g = uuid::Uuid::parse_str(value).unwrap();
        assert_eq!(g.simple().to_string(), value);
        assert_eq!(g.get_version_num(), 4);
    };
    fn plain(path: &Path) {
        assert!(path.is_absolute());
        for p in path.ancestors() {
            let meta = p.symlink_metadata().unwrap();
            assert!(meta.is_dir());
            assert_eq!(meta.file_attributes() & 0x400, 0);
        }
    }
    check_desktop();
    assert_eq!(env("GITHUB_REPOSITORY"),"pi-ixel/Awesome-Agent-Workflow");
    assert_eq!(env("GITHUB_EVENT_NAME"),"workflow_dispatch");
    assert_eq!(env("GITHUB_REF"),"refs/heads/codex/isolated-cache-interrupted-e95e75fa");
    assert_eq!(env("CHECKS_ONLY"),"true");
    let id = env("EDITOR_UI_ID");
    let owner = env("CACHE_APP_OWNER");
    let mode = env("EDITOR_UI_MODE");
    guid(&id);
    guid(&owner);
    assert!(matches!(mode.as_str(),"preflight"|"cold"|"warm"|"interrupted"|"recovered"|"equal"|"one"|"clear"|"rebuild"|"revoke"|"off"|"again"|"remove"));
    let fresh = matches!(mode.as_str(),"preflight"|"cold");
    assert_eq!(fresh,id==owner);
    let evidence=portable_root();
    let temp=PathBuf::from(env("RUNNER_TEMP"));
    plain(&temp);
    assert_eq!(temp.join("cache-workbench").canonicalize().unwrap(),evidence);
    plain(&evidence);
    let session=evidence.join(format!("run-{id}"));
    let original=evidence.join(format!("run-{owner}"));
    let project=original.join("fixture");
    let profile=original.join("webview");
    for p in [&session,&original,&project] {
        plain(p);
        assert_eq!(&p.canonicalize().unwrap(),p);
    }
    assert_eq!(std::env::current_dir().unwrap().canonicalize().unwrap(),session);
    let root=crate::panel_files::display_path(&project);
    let local = dirs::data_local_dir().expect("CACHE Windows LocalAppData missing");
    plain(&local);
    assert_eq!(local,PathBuf::from(env("CACHE_VM_LOCAL")));
    assert_eq!(local.canonicalize().unwrap(),original.join("vm").join("AppData").join("Local"));
    assert_eq!(dirs::data_dir().expect("CACHE Windows AppData missing").canonicalize().unwrap(),original.join("vm").join("AppData").join("Roaming"));
    eprintln!("CACHE private known folders verified");
    let app_id=format!("com.aaw.i1.cache.{owner}");
    let data=local.join(&app_id);
    let marker=data.join("test-owner");
    if fresh {
        assert!(!data.exists() && !profile.exists());
        fs::create_dir(&data).unwrap();
        plain(&data);
        fs::write(&marker,owner.as_bytes()).unwrap();
        // Identical to offline_webview: register only the allowed fixture in
        // the workspace list. No index or consent is seeded.
        let w=serde_json::json!({"version":1,"recent":[{"path":root}],"favorites":[],"removedProjects":[]});
        write_record(&data.join("configuration/preferences.json"),
            &serde_json::json!({"aaw-desktop/workspace/v1":w.to_string()})).unwrap();
        assert!(!data.join("navigation-v1").exists());
    } else {
        plain(&data);
        plain(&profile);
        assert_eq!(profile.canonicalize().unwrap(),profile);
        assert!(!marker.is_symlink());
        assert_eq!(fs::read_to_string(&marker).unwrap(),owner);
        assert!(original.join("run.json").is_file());
    }
    File::create_new(original.join(format!("phase-{mode}.lock"))).unwrap();
    let lock=File::options().create(true).truncate(false).write(true).read(true).open(data.join("owned-workbench.lock")).unwrap();
    lock.try_lock().unwrap();
    let storage=StorageLocation {
        state:Mutex::new(Location::default()),error:Mutex::new(None),
        default:data.clone(),control:data.join("test-control"),_lock:lock,
    };
    let deadline=session.join("STOP");
    std::thread::spawn(move||loop {
        if deadline.exists() {std::process::exit(12)}
        std::thread::sleep(std::time::Duration::from_millis(50));
    });
    let title=format!("AAW isolated cache {owner}");
    let mut ctx = tauri::generate_context!();
    let conf = ctx.config_mut();
    conf.app.windows.clear();
    conf.build.dev_url = None;
    conf.identifier = app_id;
    conf.app.security.csp = None;
    conf.app.security.dev_csp = None;
    conf.app.security.asset_protocol.enable = false;
    let assets = evidence.join("ui-dist").canonicalize().unwrap();
    assert_eq!(assets, evidence.join("ui-dist"));
    assert!(fs::read_to_string(assets.join("index.html"))
        .unwrap()
        .contains("default-src 'none'"));
    let _ = ctx.set_assets(Box::new(LocalAssets(assets)));
    let init = format!("window.I1={};",serde_json::json!({"root":root,"mode":mode,"owner":owner}));
    let flags = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap();
    assert!(
        flags.contains("--host-resolver-rules=\"MAP * ~NOTFOUND\"")
            && flags.contains("--disable-background-networking")
            && flags.contains("--proxy-server=http://127.0.0.1:")
            && flags.contains("--disable-quic")
    );
    // Same OS thread used by check_desktop(), before Tao creates its event target.
    // SAFETY: this Win32 call takes no pointers and only returns the caller's ID.
    let event_tid=unsafe { GetCurrentThreadId() };
    assert_ne!(event_tid,0);
    let mut registration=File::create_new(session.join("event-thread")).unwrap();
    let expected_thread=format!("{}|{}|{}|{}",std::process::id(),event_tid,id,owner);
    std::io::Write::write_all(&mut registration,expected_thread.as_bytes()).unwrap();
    registration.sync_all().unwrap();
    drop(registration);
    tauri::Builder::<Wry>::default().any_thread()
        .manage(storage)
        .plugin(tauri_plugin_dialog::init())
        .manage(crate::text_window::Windows::default())
        .manage(crate::ops_service::OpsHost::default())
        .manage(crate::panel_files::PanelWatchers::default())
        .invoke_handler(tauri::generate_handler![
            i1_event, i1_shot, i1_input, cache_remove_only_fixture, crate::editor_rules::editor_rules, crate::code_navigation::code_navigation,
            crate::panel_files::panel_directory,crate::panel_files::panel_stat,
            crate::panel_files::panel_preview,crate::panel_files::panel_watch,crate::panel_files::panel_unwatch,
            crate::panel_text::panel_save_text,crate::text_window::panel_window,
            crate::editor_recovery::editor_recovery_read,crate::editor_recovery::editor_recovery_write,
            crate::panel_file_search::panel_file_search_start,crate::panel_file_search::panel_file_search_page,
            crate::panel_file_search::panel_file_search_stop])
        .setup(move|app|{
            check_desktop();
            assert_eq!(app.path().app_local_data_dir().unwrap(),data);
            assert_eq!(data_dir(app.handle()).unwrap(),data);
            crate::live_navigation::set_profile(&data, &app.path().app_local_data_dir().unwrap());
            eprintln!("CACHE private root verified");
            let event_sink=register_event_target(&session,event_tid,&id,&owner);
            let w=WebviewWindowBuilder::new(app,"main",WebviewUrl::App("index.html".into()))
                .title(title.clone()).visible(false).focused(false).inner_size(1280.,800.)
                .on_navigation(|url| matches!(url.host_str(),Some("tauri.localhost")) && matches!(url.scheme(),"http"|"https"))
                .data_directory(profile).initialization_script(&init).build()?;
            check_desktop();
            assert!(!w.is_visible()?);
            assert_eq!(w.label(),"main");
            // SAFETY: GetCurrentThreadId has no parameters; compare only with the caller's earlier registration.
            assert_eq!(unsafe { GetCurrentThreadId() },event_tid);
            let main_handle = w.hwnd()?.0 as usize;
            assert_ne!(main_handle,0);
            assert_ne!(main_handle,event_sink);
            assert_eq!(app.get_webview_window("main").unwrap().hwnd()?.0 as usize,main_handle);
            let mut registered=File::create_new(session.join("owned-window"))?;
            let marker=format!("{}|{}|{}|{}",std::process::id(),main_handle,id,owner);
            std::io::Write::write_all(&mut registered,marker.as_bytes())?;
            registered.sync_all()?;
            drop(registered);
            eprintln!("CACHE private hidden main HWND registered for current PID");
            eprintln!("I1 ephemeral hosted VM verified, isolated config and profile, local asset bundle, dedicated CI desktop");
            w.show()?;
            let a=app.handle().clone();
            std::thread::spawn(move||{
                std::thread::sleep(std::time::Duration::from_secs(150));
                eprintln!("I1 deadline");
                a.exit(3);
            });
            Ok(())
        }).run(ctx).unwrap()
}

// Validation runs before the main WebviewWindow exists. Tao 0.38 creates a
// single non-interactive event sink. Win32 materializes the requested
// WS_POPUP|WS_VISIBLE as 0x94000000 and assigns its actual desktop bounds.
// No IPC here accepts a PID, handle, rectangle, permission, or filesystem root.
#[cfg(all(test,windows,target_pointer_width="64"))]
fn register_event_target(path:&Path,thread:u32,id:&str,owner:&str) -> usize {
    #[repr(C)]
    #[derive(Default)]
    struct Bounds {left:i32,top:i32,right:i32,bottom:i32}
    #[link(name="kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleW(name:*const u16) -> isize;
        fn SetLastError(error:u32);
        fn GetLastError() -> u32;
    }
    #[link(name="user32")]
    unsafe extern "system" {
        fn EnumThreadWindows(thread:u32,callback:unsafe extern "system" fn(isize,isize)->i32,data:isize)->i32;
        fn IsWindowVisible(hwnd:isize)->i32;
        fn GetClassNameW(hwnd:isize,buf:*mut u16,len:i32)->i32;
        fn GetClassLongPtrW(hwnd:isize,index:i32)->usize;
        fn GetWindowLongPtrW(hwnd:isize,index:i32)->isize;
        fn GetWindowThreadProcessId(hwnd:isize,process:*mut u32)->u32;
        fn GetWindowTextLengthW(hwnd:isize)->i32;
        fn GetWindowRect(hwnd:isize,r:*mut Bounds)->i32;
        fn GetForegroundWindow()->isize;
    }
    // SAFETY: EnumThreadWindows invokes this callback synchronously on the
    // registering thread. Its opaque parameter is the live slot below.
    unsafe extern "system" fn collect(hwnd:isize,slot:isize)->i32 {
        if unsafe { IsWindowVisible(hwnd) } != 0 {
            let saved=unsafe { &mut *(slot as *mut isize) };
            if *saved != 0 {return 0}
            *saved=hwnd;
        }
        1
    }
    let mut hwnd=0isize;
    let mut process=0u32;
    let mut bounds=Bounds::default();
    let mut class=[0u16;128];
    let module;
    // SAFETY: each out buffer below is live for the entire call. The
    // enumeration is thread-local and synchronous. Query-only Win32 calls.
    unsafe {
        assert_ne!(EnumThreadWindows(thread,collect,(&raw mut hwnd) as isize),0);
        assert_ne!(hwnd,0);
        assert_eq!(GetWindowThreadProcessId(hwnd,&mut process),thread);
        assert_eq!(process,std::process::id());
        assert_ne!(GetForegroundWindow(),hwnd);
        assert_ne!(IsWindowVisible(hwnd),0);
        module=GetModuleHandleW(std::ptr::null());
        assert_ne!(module,0);
        assert_eq!(GetClassLongPtrW(hwnd,-16),module as usize);
        assert_eq!(GetWindowLongPtrW(hwnd,-6),module);
        let n=GetClassNameW(hwnd,class.as_mut_ptr(),class.len() as i32);
        assert!(n>0 && (n as usize)<class.len());
        assert_eq!(String::from_utf16(&class[..n as usize]).unwrap(),"Tao Thread Event Target");
        SetLastError(0);
        assert_eq!(GetWindowTextLengthW(hwnd),0);
        assert_eq!(GetLastError(),0);
        assert_eq!(GetWindowLongPtrW(hwnd,-16) as u32,0x94000000);
        assert_eq!(GetWindowLongPtrW(hwnd,-20) as u32,0x080800a0);
        assert_ne!(GetWindowRect(hwnd,&mut bounds),0);
    }
    assert!(bounds.left<=bounds.right && bounds.top<=bounds.bottom);
    let record=format!("{process}|{thread}|{hwnd}|{module}|94000000|080800a0|{}|{}|{}|{}|{id}|{owner}",
        bounds.left,bounds.top,bounds.right,bounds.bottom);
    let mut f=File::create_new(path.join("owned-tao")).unwrap();
    std::io::Write::write_all(&mut f,record.as_bytes()).unwrap();
    f.sync_all().unwrap();
    drop(f);
    File::create_new(path.join("tao-ready")).unwrap();
    eprintln!("CACHE private native Tao PID/TID, EXE module, class, styles and rectangle registered before main");
    let ack=path.join("tao-verified");
    let end=std::time::Instant::now()+std::time::Duration::from_secs(12);
    while !ack.exists() {
        assert!(std::time::Instant::now()<end,"CACHE private missing independent event verification");
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    assert!(!ack.is_symlink());
    assert_eq!(fs::read_to_string(ack).unwrap(),record);
    hwnd as usize
}

#[cfg(all(test, windows))]
#[tauri::command]
fn cache_remove_only_fixture(view: tauri::Webview) -> Result<(), String> {
    check_desktop();
    if view.label() != "main" || std::env::var("EDITOR_UI_MODE").as_deref() != Ok("remove") {
        return Err("remove phase only".into());
    }
    let owner = std::env::var("CACHE_APP_OWNER").unwrap();
    let id = uuid::Uuid::parse_str(&owner).unwrap();
    assert_eq!(id.simple().to_string(), owner);
    let original = portable_root().join(format!("run-{owner}"));
    let data = data_dir(view.app_handle())?;
    assert_eq!(data, view.app_handle().path().app_local_data_dir().unwrap());
    assert_eq!(data.canonicalize().unwrap(), original.join("vm/AppData/Local").join(format!("com.aaw.i1.cache.{owner}")));
    assert_eq!(fs::read_to_string(data.join("test-owner")).unwrap(), owner);
    let fixture = original.join("fixture");
    assert_eq!(fixture.canonicalize().unwrap(), fixture);
    let root = crate::panel_files::display_path(&fixture);
    let change = serde_json::json!({
        "version": 1, "recent": [], "favorites": [], "removedProjects": [{"path":root}]
    });
    crate::storage_preferences::storage_configuration_write(
        view.app_handle().clone(),
        std::collections::BTreeMap::from([("aaw-desktop/workspace/v1".into(), Some(change.to_string()))]),
        false,
    )
}
