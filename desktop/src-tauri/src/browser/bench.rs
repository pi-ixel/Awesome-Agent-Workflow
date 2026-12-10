//! 仅在临时 Windows 基准测试进程中运行，不启动实际工作区。
use super::evidence::call_cdp;
use super::host::{
    BrowserHost, NativeBounds, browser_close_session, browser_close_tab, browser_create_space, browser_set_visible,
    create_tab_for, find_webview, session_partition,
};
use super::model::PageSource;
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager, Webview};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
use webview2_com::{
    CoTaskMemPWSTR,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_KIND, ICoreWebView2_2, ICoreWebView2_13, ICoreWebView2Environment8,
    },
};
use windows_core::{Interface, PWSTR};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX},
        Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ},
    },
};

mod parallel;

const PAGE: &str =
    "<!doctype html><title>AAW WebView2 bench</title><p>Same local test page for all sessions</p>";

pub fn output_path() -> Option<PathBuf> {
    std::env::var_os("AAW_WEBVIEW2_BENCH_OUT").map(PathBuf::from)
}

pub(super) fn browser_root() -> Option<Result<PathBuf, String>> {
    output_path().map(|_| {
        std::env::var_os("AAW_WEBVIEW2_BENCH_ROOT")
            .map(PathBuf::from)
            .filter(|root| root.is_absolute())
            .map(|root| root.join("embedded-browser"))
            .ok_or_else(|| "AAW_WEBVIEW2_BENCH_ROOT must be an absolute path".into())
    })
}

// 仅供基准的旧版对照组使用独立目录。
pub(super) fn use_legacy_fixture() -> bool {
    output_path().is_some() && match std::env::var("AAW_WEBVIEW2_BENCH_PHASE").as_deref() {
        Ok("legacy") => true,
        Ok("perf") => std::env::var("AAW_WEBVIEW2_SHARED_PROFILES").as_deref() != Ok("1"),
        _ => false,
    }
}

pub(super) fn simulate_bad_profile(name: Option<&str>) -> bool {
    name.is_some()
        && output_path().is_some()
        && std::env::var("AAW_WEBVIEW2_BENCH_PHASE").as_deref() == Ok("reject")
}

pub(crate) fn start(app: &AppHandle) -> bool {
    let Some(out) = output_path() else {
        return false;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let timeout = if std::env::var("AAW_WEBVIEW2_BENCH_PHASE").as_deref() == Ok("wry-retention") {
            1200
        } else {
            120
        };
        let result = tokio::time::timeout(Duration::from_secs(timeout), run(&app)).await;
        let (payload, status) = match result {
            Ok(Ok(values)) => (values, 0),
            Ok(Err(error)) => (json!({"status":"error","error":error}), 1),
            Err(_) => (
                json!({"status":"error","error":"native benchmark timed out"}),
                1,
            ),
        };
        let written = serde_json::to_vec_pretty(&payload)
            .map_err(std::io::Error::other)
            .and_then(|bytes| std::fs::write(out, bytes));
        app.exit(if written.is_ok() { status } else { 2 });
    });
    true
}

async fn run(app: &AppHandle) -> Result<Value, String> {
    let root = browser_root().ok_or("BENCH_ROOT_MISSING")??;
    let phase = std::env::var("AAW_WEBVIEW2_BENCH_PHASE").unwrap_or_else(|_| "perf".into());
    let is_cold = phase == "cold";
    let is_retention = phase == "wry-retention";
    let is_parallel = phase == "parallel" || is_cold;
    if (phase == "perf" || is_parallel || is_retention) && root.try_exists().map_err(|err| err.to_string())? {
        return Err("benchmark browser directory must not exist yet".into());
    }
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_some() {
        return Err("WEBVIEW2_USER_DATA_FOLDER would invalidate this benchmark".into());
    }
    let sessions = match (is_parallel, std::env::var("AAW_WEBVIEW2_BENCH_SESSIONS").as_deref()) {
        (true, Ok("2")) => 2,
        (true, Ok("4")) => 4,
        (false, Ok("1")) => 1,
        (false, Ok("3")) => 3,
        _ => return Err("并发基准使用 2 或 4 个会话，配置基准使用 1 或 3 个会话".into()),
    };
    let shared = std::env::var("AAW_WEBVIEW2_SHARED_PROFILES").as_deref() == Ok("1");
    let settle = std::env::var("AAW_WEBVIEW2_BENCH_SETTLE_MS")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(5_000);
    if !(1_000..=20_000).contains(&settle) {
        return Err("benchmark settle delay must be from 1000 to 20000 ms".into());
    }

    let port: u16 = if phase == "perf" || is_parallel || is_retention {
        0
    } else {
        std::env::var("AAW_WEBVIEW2_BENCH_PORT")
            .map_err(|_| "BENCH_PORT_MISSING")?
            .parse()
            .map_err(|_| "BENCH_PORT_INVALID")?
    };
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|err| err.to_string())?;
    let url = format!(
        "http://{}/",
        listener.local_addr().map_err(|err| err.to_string())?
    );
    let requests = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let served_cache = requests.clone();
    let w3_fixture = phase.starts_with("w3-");
    let (gateway_requests, mut gateway_received) = tokio::sync::mpsc::channel(2);
    let gateway_release = std::sync::Arc::new(tokio::sync::Notify::new());
    let release = gateway_release.clone();
    let pause_validation = matches!(phase.as_str(), "w3-seed" | "w3-race");
    let server = tauri::async_runtime::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let served_cache = served_cache.clone();
            let gateway_requests = gateway_requests.clone();
            let release = release.clone();
            tauri::async_runtime::spawn(async move {
                let mut request = [0; 8192];
                if let Ok(Ok(n)) = tokio::time::timeout(Duration::from_secs(3), socket.read(&mut request)).await
                    && n > 0
                {
                    if w3_fixture && request.starts_with(b"GET /w3/") {
                        let request = String::from_utf8_lossy(&request[..n]);
                        let cookie = w3_fixture_cookie(&request);
                        if pause_validation && request.starts_with("GET /w3/validate ") {
                            let _ = gateway_requests.try_send(cookie.map(str::to_owned));
                            let _ = tokio::time::timeout(Duration::from_secs(4), release.notified()).await;
                        }
                        let response = w3_response(&request, cookie);
                        let _ = socket.write_all(response.as_bytes()).await;
                        return;
                    }
                    let fetch = request.starts_with(b"GET /cache ");
                    let body = if fetch {
                        served_cache
                            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                            .to_string()
                    } else if is_parallel {
                        parallel::PAGE.to_owned()
                    } else {
                        PAGE.to_owned()
                    };
                    let policy = if fetch { "max-age=3600" } else { "no-store" };
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: {policy}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                }
            });
        }
    });
    let result = if is_cold {
        parallel::cold_start(app, &url).await
    } else if is_parallel {
        parallel::measure(app, &url, sessions).await
    } else if is_retention {
        measure_retention(app, &url, settle).await
    } else if phase == "perf" {
        measure(app, &url, sessions, shared, settle).await
    } else if w3_fixture {
        verify_w3_session(app, &url, &phase, &mut gateway_received, &gateway_release).await
    } else {
        verify_profile_lifecycle(app, &url, &phase, &root).await
    };
    server.abort();
    result.map_err(|error| format!("{phase}: {error}"))
}

fn w3_fixture_cookie(request: &str) -> Option<&str> {
    request
        .lines()
        .filter_map(|line| line.split_once(':'))
        .filter(|(name, _)| name.eq_ignore_ascii_case("cookie"))
        .flat_map(|(_, header)| header.split(';'))
        .find_map(|cookie| cookie.trim().strip_prefix("aaw_w3_fixture="))
}

fn w3_response(request: &str, cookie: Option<&str>) -> String {
    let target = request.split_ascii_whitespace().nth(1).unwrap_or_default();
    let signed_in = matches!(cookie, Some("first" | "rotated" | "browser" | "renewed"));
    let (status, headers, body) = match target {
        "/w3/validate" if signed_in => ("200 OK", "", r#"{"data":{"uid":"fixture-user","givenName":"Fixture"}}"#),
        "/w3/validate" => ("401 Unauthorized", "", ""),
        "/w3/login" if signed_in => ("200 OK", "Set-Cookie: aaw_w3_fixture=renewed; Path=/; HttpOnly\r\n", PAGE),
        "/w3/login" => ("200 OK", "Set-Cookie: aaw_w3_fixture=first; Path=/; HttpOnly\r\n", PAGE),
        "/w3/rotate" => ("200 OK", "Set-Cookie: aaw_w3_fixture=rotated; Path=/; HttpOnly\r\n", PAGE),
        "/w3/other-cookie" => ("200 OK", "Set-Cookie: sample_locale=zh; Path=/\r\n", PAGE),
        "/w3/browser-renew" => ("200 OK", "Set-Cookie: aaw_w3_fixture=browser; Path=/; HttpOnly\r\n", PAGE),
        "/w3/logout" => ("200 OK", "Set-Cookie: aaw_w3_fixture=; Path=/; Max-Age=0; HttpOnly\r\n", PAGE),
        _ => ("200 OK", "", PAGE),
    };
    format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n{headers}Cache-Control: no-store\r\nConnection: close\r\n\r\n{body}", body.len())
}

async fn verify_w3_session(
    app: &AppHandle, root_url: &str, phase: &str,
    gateway_received: &mut tokio::sync::mpsc::Receiver<Option<String>>,
    gateway_release: &tokio::sync::Notify,
) -> Result<Value, String> {
    const SESSION: &str = "w3-fixture";
    let [login, validate, home] = super::w3_session::endpoints();
    let backup = super::profile::directory(app)?.join(".w3-session-v1.dpapi");
    let cookie = |view: &Webview| {
        view.cookies_for_url(tauri::Url::parse(home).unwrap())
            .map(|cookies| cookies.into_iter().find(|cookie| cookie.name() == "aaw_w3_fixture")
                .map(|cookie| (cookie.value().to_owned(), cookie.expires_datetime().is_none(), cookie.http_only() == Some(true))))
            .map_err(|_| "读取测试 Cookie 失败".to_owned())
    };
    match phase {
        "w3-seed" | "w3-race" => {
            let attempt = "w3-fixture".to_owned();
            crate::sso_login::sso_open_login(app.clone(), login.into(), attempt.clone(), None).await?;
            let window = app.get_webview_window("sso-w3-fixture").ok_or("登录窗未启动")?;
            for _ in 0..40 {
                if cookie(window.as_ref())?.is_some() { break; }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            if cookie(window.as_ref())?.map(|value| value.0).as_deref() != Some("first") {
                return Err("首个模拟登录 Cookie 未就绪".into());
            }
            let poll = crate::sso_login::sso_poll_login(app.clone(), validate.into(), attempt.clone(), Some(5));
            let change = async {
                let first = tokio::time::timeout(Duration::from_secs(3), gateway_received.recv())
                    .await.map_err(|_| "首次模拟认证请求未到达")?;
                if first.flatten().as_deref() != Some("first") {
                    return Err("首次模拟认证请求未携带初始 Cookie".to_owned());
                }
                if phase == "w3-race" {
                    super::data::sso_clear_cookies(app.clone(), app.state(), login.into(), validate.into()).await?;
                    gateway_release.notify_one();
                    return Ok(());
                }
                window.navigate(format!("{root_url}w3/rotate").parse().unwrap()).map_err(|error| error.to_string())?;
                for _ in 0..25 {
                    if cookie(window.as_ref())?.map(|value| value.0).as_deref() == Some("rotated") {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                if cookie(window.as_ref())?.map(|value| value.0).as_deref() != Some("rotated") {
                    return Err("网关响应前的模拟 Cookie 轮换未完成".into());
                }
                gateway_release.notify_one();
                let second = tokio::time::timeout(Duration::from_secs(4), gateway_received.recv())
                    .await.map_err(|_| "模拟网关未收到轮换 Cookie 的复验请求")?;
                if second.flatten().as_deref() != Some("rotated") {
                    return Err("复验请求未携带轮换后的 Cookie".into());
                }
                if backup.exists() {
                    return Err("轮换 Cookie 通过网关复验前已写入备份".into());
                }
                gateway_release.notify_one();
                Ok(())
            };
            let (result, changed) = tokio::join!(poll, change);
            changed?;
            let result = result?;
            crate::sso_login::sso_close_login(app.clone(), attempt).await?;
            if phase == "w3-race" {
                if !result.window_closed || backup.exists() {
                    return Err("注销后在途成功结果重新保存了登录态".into());
                }
                return Ok(json!({ "status": "ok", "phase": phase }));
            }
            if !backup.is_file() || result.fetched.and_then(|wire| wire.verified_subject).as_deref() != Some("fixture-user") {
                return Err("包裹层身份校验后未创建加密备份".into());
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
            let view = open_session(app, SESSION, home).await?;
            if cookie(&view)? != Some(("rotated".into(), true, true)) {
                return Err("关闭登录窗后首个浏览器标签未恢复会话 Cookie".into());
            }
        }
        "w3-rotate-reopen" => {
            let view = open_session(app, SESSION, home).await?;
            if cookie(&view)? != Some(("rotated".into(), true, true)) {
                return Err("重启后未恢复已通过复验的轮换 Cookie".into());
            }
            let previous = std::fs::read(&backup).map_err(|_| "读取加密测试备份失败")?;
            view.navigate(format!("{root_url}w3/browser-renew").parse().unwrap()).map_err(|e| e.to_string())?;
            for _ in 0..30 {
                if std::fs::read(&backup).is_ok_and(|bytes| bytes != previous) { break; }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            if std::fs::read(&backup).map_err(|_| "读取加密测试备份失败")? == previous {
                return Err("内嵌浏览器更新没有写入备份".into());
            }
        }
        "w3-reopen" => {
            let view = open_session(app, SESSION, home).await?;
            if cookie(&view)? != Some(("browser".into(), true, true)) {
                return Err("重启后未恢复来自浏览器的最新会话 Cookie".into());
            }
            close_session(app, SESSION).await?;
            super::w3_session::renew_fixture(app).await?;
            for _ in 0..20 {
                if app.get_webview_window("aaw-w3-renewal").is_none() { break; }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            if app.get_webview_window("aaw-w3-renewal").is_some() {
                return Err("短时续期窗口未释放".into());
            }
            let view = open_session(app, "w3-after-renewal", home).await?;
            if cookie(&view)? != Some(("renewed".into(), true, true)) {
                return Err("关闭所有页签后后台未续期或未恢复新 Cookie".into());
            }
        }
        "w3-logout" => {
            let view = open_session(app, SESSION, home).await?;
            if cookie(&view)? != Some(("renewed".into(), true, true)) {
                return Err("重启后未恢复后台续期结果".into());
            }
            let prior = std::fs::read(&backup).map_err(|_| "读取加密测试备份失败")?;
            call_cdp(&view, "Network.deleteCookies", json!({"name":"aaw_w3_fixture","url":home})).await?;
            let empty = open_session(app, "w3-empty", home).await?;
            if cookie(&empty)?.is_some() { return Err("无 Cookie 标签夹具未建立".into()); }
            for route in ["w3/other-cookie", "w3/logout"] {
                open_tab(app, "w3-empty", &format!("{root_url}{route}")).await?;
                tokio::time::sleep(Duration::from_millis(750)).await;
                if std::fs::read(&backup).ok().as_ref() != Some(&prior) {
                    return Err("无 Cookie 标签误删了备份".into());
                }
            }
            view.navigate(format!("{root_url}w3/browser-renew").parse().unwrap()).map_err(|e| e.to_string())?;
            for _ in 0..30 {
                if std::fs::read(&backup).is_ok_and(|bytes| bytes != prior) { break; }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            if cookie(&view)?.is_none() { return Err("模拟重新登录未落地".into()); }
            view.navigate(format!("{root_url}w3/logout").parse().unwrap()).map_err(|e| e.to_string())?;
            for _ in 0..30 {
                if !backup.is_file() { break; }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            if backup.is_file() || cookie(&view)?.is_some() {
                return Err("网站注销后没有同步清除共享登录态".into());
            }
        }
        "w3-clean" => {
            let view = open_session(app, SESSION, home).await?;
            if backup.exists() || cookie(&view)?.is_some() {
                return Err("已注销的旧 W3 登录态在重启后复活".into());
            }
            let renewed = tauri::Url::parse(&format!("{root_url}w3/browser-renew")).unwrap();
            for clear_all in [false, true] {
                view.navigate(renewed.clone()).map_err(|error| error.to_string())?;
                for _ in 0..30 {
                    if backup.is_file() { break; }
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
                if !backup.is_file() { return Err("重新登录后未创建备份".into()); }
                let active = if clear_all {
                    let result = super::data::browser_clear_all_data(app.clone(), app.state(), "w3-test-all".into()).await?;
                    if result.status != "completed" { return Err("清理全局浏览器数据失败".into()); }
                    open_tab(app, SESSION, home).await?.1
                } else {
                    super::data::sso_clear_cookies(app.clone(), app.state(), login.into(), validate.into()).await?;
                    view.clone()
                };
                if backup.exists() || cookie(&active)?.is_some() {
                    return Err("退出 AAW 或全局清理后仍保留 W3 登录态".into());
                }
            }
        }
        _ => return Err("未知 W3 验证阶段".into()),
    }
    Ok(json!({ "status": "ok", "phase": phase }))
}

fn bounds() -> NativeBounds {
    NativeBounds {
        x: 8.0,
        y: 8.0,
        width: 650.0,
        height: 420.0,
    }
}

async fn open_tab(app: &AppHandle, session: &str, url: &str) -> Result<(String, Webview), String> {
    let host = app.state::<BrowserHost>();
    let tab = create_tab_for(app, &host, session, url, bounds(), PageSource::User).await?;
    let view = find_webview(app, &host, session, &tab.tab_id)?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(12);
    loop {
        let observed = evaluate(&view, "[location.href,document.title,document.readyState]").await;
        if observed
            .as_ref()
            .is_ok_and(|state| *state == json!([url, "AAW WebView2 bench", "complete"]))
        {
            return Ok((tab.tab_id, view));
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(format!(
                "test page did not finish loading in {session}: {observed:?}"
            ));
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

async fn evaluate(view: &Webview, expression: &str) -> Result<Value, String> {
    let result = call_cdp(
        view,
        "Runtime.evaluate",
        json!({"expression":expression,"returnByValue":true,"awaitPromise":true}),
    )
    .await?;
    if result.get("exceptionDetails").is_some() {
        return Err(format!("benchmark page script failed: {result}"));
    }
    result
        .pointer("/result/value")
        .cloned()
        .ok_or_else(|| format!("benchmark page script returned no value: {result}"))
}

fn marker_script(body: &str) -> String {
    format!(
        r#"(async () => {{
          const db = await new Promise((resolve, reject) => {{
            const open = indexedDB.open('aaw-benchmark', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('markers');
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
          }});
          try {{
            const dbValue = await new Promise((resolve, reject) => {{
              const read = db.transaction('markers').objectStore('markers').get('owner');
              read.onsuccess = () => resolve(read.result);
              read.onerror = () => reject(read.error);
            }});
            {body}
          }} finally {{ db.close(); }}
        }})()"#
    )
}

async fn set_markers(view: &Webview, value: usize) -> Result<(), String> {
    let script = marker_script(&format!(
        r#"localStorage.setItem('aawbench', '{value}');
        document.cookie = 'aawbench={value}; Max-Age=3600; Path=/';
        await new Promise((resolve, reject) => {{
          const write = db.transaction('markers', 'readwrite');
          write.objectStore('markers').put('{value}', 'owner');
          write.oncomplete = resolve;
          write.onerror = () => reject(write.error);
        }});
        return true;"#
    ));
    evaluate(view, &script).await?;
    Ok(())
}

async fn open_session(app: &AppHandle, session: &str, url: &str) -> Result<Webview, String> {
    browser_create_space(
        app.clone(),
        "main".into(),
        "aaw-benchmark".into(),
        session.into(),
        app.state(),
    )?;
    let (_, view) = open_tab(app, session, url).await?;
    Ok(view)
}

async fn close_session(app: &AppHandle, session: &str) -> Result<(), String> {
    browser_close_session(app.clone(), app.state(), session.into())?;
    tokio::time::sleep(Duration::from_millis(550)).await;
    Ok(())
}

async fn verify_profile_lifecycle(
    app: &AppHandle,
    url: &str,
    phase: &str,
    root: &std::path::Path,
) -> Result<Value, String> {
    const LEGACY: &str = "upgrade-existing-session";
    const A: &str = "shared-session-a";
    const B: &str = "shared-session-b";
    match phase {
        "legacy" => {
            let view = open_session(app, LEGACY, url).await?;
            set_markers(&view, 99).await?;
            call_cdp(&view, "Network.setCookies", json!({"cookies":[
                {"name":"w3-test","value":"fixture","domain":".example.test","path":"/","secure":true,"httpOnly":true,"sameSite":"Lax","expires":2147483000},
                {"name":"private-test","value":"fixture","url":"https://login.example.test/","path":"/","expires":2147483000},
                {"name":"unrelated","value":"fixture","url":"https://unrelated.test/","path":"/","expires":2147483000}
            ]})).await?;
            close_session(app, LEGACY).await?;
        }
        "seed" => {
            if !root.join(session_partition(LEGACY)).is_dir() {
                return Err("升级后旧分区应保留".into());
            }
            let old = open_session(app, LEGACY, url).await?;
            check_markers(&old, None).await?;
            let legacy = app.get_window("main").ok_or("WINDOW_NOT_FOUND")?.add_child(
                tauri::webview::WebviewBuilder::new("migration-fixture", tauri::WebviewUrl::External("about:blank".parse().unwrap()))
                    .data_directory(root.join(session_partition(LEGACY))),
                tauri::LogicalPosition::new(0,0), tauri::LogicalSize::new(1,1),
            ).map_err(|e| e.to_string())?;
            super::profile::migrate_login_cookies(&legacy, &old, "https://login.example.test/").await?;
            legacy.close().map_err(|e| e.to_string())?;
            let result = call_cdp(&old, "Network.getCookies", json!({"urls":["https://gateway.example.test/","https://unrelated.test/"]})).await?;
            let copied = result["cookies"].as_array().ok_or("missing cookies")?;
            if copied.len() != 1 || copied[0]["name"] != "w3-test" || copied[0]["httpOnly"] != true || copied[0]["secure"] != true {
                return Err("旧 SSO Cookie 的域范围或安全属性发生改变".into());
            }

            close_session(app, LEGACY).await?;
            let a = open_session(app, A, url).await?;
            set_markers(&a, 1).await?;
            let (_, other_tab) = open_tab(app, A, url).await?;
            check_markers(&other_tab, Some(1)).await?;

            let b = open_session(app, B, url).await?;
            check_markers(&b, Some(1)).await?;
            let attempt = "shared-profile-test".to_owned();
            crate::sso_login::sso_open_login(app.clone(), url.into(), attempt.clone(), None).await?;
            let login = app.get_webview("sso-shared-profile-test").ok_or("SSO window missing")?;
            let site = tauri::Url::parse(url).map_err(|err| err.to_string())?;
            if !login.cookies_for_url(site.clone()).map_err(|err| err.to_string())?
                .iter().any(|c| c.name() == "aawbench" && c.value() == "1") {
                return Err("SSO 和会话没有共享登录态".into());
            }
            crate::sso_login::sso_close_login(app.clone(), attempt).await?;
            let other = tauri::Url::parse("https://example.test/").unwrap();
            b.set_cookie(tauri::webview::Cookie::build(("other", "fixture")).domain("example.test").path("/").build())
                .map_err(|err| err.to_string())?;
            super::data::sso_clear_cookies(app.clone(), app.state(), url.into(), url.into()).await?;
            if b.cookies_for_url(site).map_err(|err| err.to_string())?.iter().any(|c| c.name() == "aawbench") ||
                !b.cookies_for_url(other).map_err(|err| err.to_string())?.iter().any(|c| c.name() == "other") {
                return Err("普通退出清理范围错误".into());
            }
            set_markers(&b, 2).await?;
            check_markers(&a, Some(2)).await?;
            close_session(app, A).await?;
            close_session(app, B).await?;
        }
        "reopen" => {
            let a = open_session(app, A, url).await?;
            let b = open_session(app, B, url).await?;
            check_markers(&a, Some(2)).await?;
            check_markers(&b, Some(2)).await?;
            super::data::browser_clear_cache(app.clone(), app.state(), A.into()).await?;
            check_markers(&b, Some(2)).await?;
            super::data::browser_clear_session_data(app.clone(), app.state(), A.into()).await?;
            check_markers(&b, Some(2)).await?;
            let result = super::data::browser_clear_all_data(app.clone(), app.state(), "test-all".into()).await?;
            if result.status != "completed" { return Err(result.status); }
            let (_, reopened) = open_tab(app, B, url).await?;
            check_markers(&reopened, None).await?;
        }
        "reject" => {
            let before = app.webviews().len();
            let err = open_session(app, "incorrect-controller-profile", url)
                .await
                .err()
                .ok_or("wrong WebView2 profile was accepted")?;
            if !err.contains("WEBVIEW2_PROFILE_MISMATCH") || app.webviews().len() != before {
                return Err(format!("failed to close the unverified view: {err}"));
            }
        }
        _ => return Err(format!("unknown validation phase: {phase}")),
    }
    Ok(json!({"status":"ok","phase":phase}))
}

async fn check_markers(view: &Webview, expected: Option<usize>) -> Result<(), String> {
    let values = evaluate(
        view,
        &marker_script("return [localStorage.getItem('aawbench'), document.cookie.split('; ').find(c=>c.startsWith('aawbench='))?.slice(9) ?? null, dbValue ?? null];"),
    )
    .await?;
    let expected = expected.map(|v| v.to_string());
    if values != json!([expected, expected, expected]) {
        return Err(format!(
            "expected session markers {expected:?}, observed {values}"
        ));
    }
    Ok(())
}

struct Snapshot {
    browser_pid: u32,
    profile: String,
    version: String,
    process_kinds: Vec<(u32, i32)>,
}

async fn snapshot(view: &Webview) -> Result<Snapshot, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let result = (|| -> windows_core::Result<Snapshot> {
            unsafe {
                let core = platform.controller().CoreWebView2()?;
                let mut browser_pid = 0;
                core.BrowserProcessId(&mut browser_pid)?;
                let mut profile = PWSTR::null();
                core.cast::<ICoreWebView2_13>()?
                    .Profile()?
                    .ProfileName(&mut profile)?;
                let profile = CoTaskMemPWSTR::from(profile).to_string();
                let env = core.cast::<ICoreWebView2_2>()?.Environment()?;
                let mut version = PWSTR::null();
                env.BrowserVersionString(&mut version)?;
                let version = CoTaskMemPWSTR::from(version).to_string();
                let collection = env.cast::<ICoreWebView2Environment8>()?.GetProcessInfos()?;
                let mut count = 0;
                collection.Count(&mut count)?;
                let mut process_kinds = Vec::new();
                for index in 0..count {
                    let item = collection.GetValueAtIndex(index)?;
                    let mut pid = 0;
                    let mut kind = COREWEBVIEW2_PROCESS_KIND(0);
                    item.ProcessId(&mut pid)?;
                    item.Kind(&mut kind)?;
                    if pid > 0 {
                        process_kinds.push((pid as u32, kind.0));
                    }
                }
                Ok(Snapshot {
                    browser_pid,
                    profile,
                    version,
                    process_kinds,
                })
            }
        })();
        let _ = send.send(result.map_err(|err| err.to_string()));
    })
    .map_err(|err| err.to_string())?;
    tokio::time::timeout(Duration::from_secs(8), receive)
        .await
        .map_err(|_| "WebView2 process snapshot timed out")?
        .map_err(|_| "WebView2 process snapshot callback dropped")?
}

fn private_bytes(pid: u32) -> Result<u64, String> {
    unsafe {
        let mut handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
        if handle.is_null() {
            handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        }
        if handle.is_null() {
            return Err(format!(
                "could not open WebView2 PID {pid}: {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
        counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
        let success = K32GetProcessMemoryInfo(
            handle,
            (&mut counters as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
            counters.cb,
        );
        let error = std::io::Error::last_os_error();
        CloseHandle(handle);
        if success == 0 {
            return Err(format!("could not measure WebView2 PID {pid}: {error}"));
        }
        Ok(counters.PrivateUsage as u64)
    }
}

async fn measure(
    app: &AppHandle,
    url: &str,
    sessions: usize,
    shared: bool,
    settle: u64,
) -> Result<Value, String> {
    let mut tabs = Vec::new();
    for i in 0..sessions {
        let session = format!("bench-session-{i}");
        browser_create_space(
            app.clone(),
            "main".into(),
            "aaw-benchmark".into(),
            session.clone(),
            app.state(),
        )?;
        let (tab, view) = open_tab(app, &session, url).await?;
        browser_set_visible(app.clone(), app.state(), session.clone(), tab, true)?;
        check_markers(&view, if shared { i.checked_sub(1) } else { None }).await?;
        set_markers(&view, i).await?;
        tabs.push((session, view));
    }
    for (i, (_, view)) in tabs.iter().enumerate() {
        check_markers(view, Some(if shared {sessions-1} else {i})).await?;
    }
    tokio::time::sleep(Duration::from_millis(settle)).await;

    let main = app.get_webview("main").ok_or("main WebView not present")?;
    let main_pid = snapshot(&main).await?.browser_pid;
    let mut browser_pids = std::collections::BTreeSet::new();
    let mut processes = BTreeMap::new();
    let mut profiles = BTreeMap::new();
    let mut version = String::new();
    for (session, view) in &tabs {
        let snapshot = snapshot(view).await?;
        if snapshot.browser_pid == main_pid
            || !snapshot
                .process_kinds
                .iter()
                .any(|(pid, _)| *pid == snapshot.browser_pid)
        {
            return Err(format!("unexpected browser process data in {session}"));
        }
        // 独立数据目录的隐式默认 Profile 在部分运行时返回空名称。
        // 共享模式仍严格要求会话名；进程组与存储隔离另外验证。
        let profile_matches = if shared { snapshot.profile.eq_ignore_ascii_case(super::profile::NAME) } else { snapshot.profile.is_empty() || snapshot.profile.eq_ignore_ascii_case("Default") };
        if !profile_matches {
            return Err(format!(
                "unexpected actual profile in {session}: {}",
                snapshot.profile
            ));
        }
        version = snapshot.version;
        profiles.insert(session.clone(), snapshot.profile);
        browser_pids.insert(snapshot.browser_pid);
        for (pid, kind) in snapshot.process_kinds {
            processes.insert(pid, kind);
        }
    }
    if browser_pids.len() != (if shared { 1 } else { sessions })
        || processes.contains_key(&main_pid)
    {
        return Err(format!(
            "unexpected browser process groups: {browser_pids:?}"
        ));
    }
    let process_rows = processes
        .iter()
        .map(|(&pid, &kind)| private_bytes(pid).map(|bytes| (pid, kind, bytes)))
        .collect::<Result<Vec<_>, _>>()?;
    let sum: u64 = process_rows.iter().map(|(_, _, bytes)| bytes).sum();

    // 测量之后走正式关闭、重开和清理路径，不把额外窗口计入基准。
    let (first_session, _) = &tabs[0];
    browser_close_session(app.clone(), app.state(), first_session.clone())?;
    let (_, reopened) = open_tab(app, first_session, url).await?;
    check_markers(&reopened, Some(if shared { sessions-1 } else {0})).await?;
    browser_close_session(app.clone(), app.state(), first_session.clone())?;
    super::data::browser_clear_session_data(app.clone(), app.state(), first_session.clone())
        .await?;
    let (_, cleared) = open_tab(app, first_session, url).await?;
    check_markers(&cleared, Some(if shared { sessions-1 } else {0})).await?;
    for (i, (_, view)) in tabs.iter().enumerate().skip(1) {
        check_markers(view, Some(if shared {sessions-1} else {i})).await?;
    }

    Ok(json!({
        "status":"ok","webview2Version":version,"sessions":sessions,"sharedProfiles":shared,
        "browserGroupCount":browser_pids.len(),"browserPids":browser_pids,"processCount":processes.len(),
        "privateBytes":sum,"processes":process_rows.into_iter().map(|(pid,kind,bytes)| json!({"pid":pid,"kind":kind,"privateBytes":bytes})).collect::<Vec<_>>(),
        "profiles":profiles,"sharedLoginVerified":shared,"targetedClearVerified":true
    }))
}

async fn native_parent(view: &Webview) -> Result<isize, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let mut hwnd = windows::Win32::Foundation::HWND::default();
        let result = unsafe { platform.controller().ParentWindow(&mut hwnd) }
            .map(|_| hwnd.0 as isize)
            .map_err(|error| error.to_string());
        let _ = send.send(result);
    })
    .map_err(|error| error.to_string())?;
    tokio::time::timeout(Duration::from_secs(5), receive)
        .await
        .map_err(|_| "native parent lookup timed out")?
        .map_err(|_| "native parent lookup dropped")?
}

async fn measure_retention(app: &AppHandle, url: &str, settle: u64) -> Result<Value, String> {
    use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::IsWindow};

    let cycles = std::env::var("AAW_WEBVIEW2_BENCH_CYCLES")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|cycles| matches!(*cycles, 100 | 1000))
        .ok_or("choose 100 or 1000 native tab cycles")?;
    let session = "wry-retention".to_string();
    browser_create_space(app.clone(), "main".into(), "aaw-benchmark".into(), session.clone(), app.state())?;
    let (anchor_id, anchor) = open_tab(app, &session, url).await?;
    let anchor_hwnd = native_parent(&anchor).await?;
    browser_set_visible(app.clone(), app.state(), session.clone(), anchor_id, true)?;
    let mut samples = Vec::new();
    let mut observed_version = None;
    let mut observed_browser = None;
    let host_pid = std::process::id();
    for cycle in 0..=cycles {
        if cycle > 0 {
            let (id, view) = open_tab(app, &session, url).await?;
            let hwnd = native_parent(&view).await?;
            if hwnd == 0 || hwnd == anchor_hwnd || unsafe { IsWindow(hwnd as HWND) } == 0 {
                return Err(format!("cycle {cycle}: tab has no distinct live native container"));
            }
            drop(view);
            browser_close_tab(app.clone(), app.state(), session.clone(), id)?;
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            while unsafe { IsWindow(hwnd as HWND) } != 0 {
                if tokio::time::Instant::now() >= deadline {
                    return Err(format!("cycle {cycle}: native container did not close"));
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
        if matches!(cycle, 0 | 25 | 50 | 100) || cycle % 250 == 0 {
            tokio::time::sleep(Duration::from_millis(settle)).await;
            let info = snapshot(&anchor).await?;
            if !info.profile.eq_ignore_ascii_case(super::profile::NAME) {
                return Err(format!("unexpected active profile: {}", info.profile));
            }
            if observed_browser.get_or_insert(info.browser_pid) != &info.browser_pid
                || observed_version.get_or_insert_with(|| info.version.clone()) != &info.version {
                return Err("WebView2 browser process or version changed mid-test".into());
            }
            let pids: std::collections::BTreeSet<_> = info.process_kinds.into_iter().map(|(pid, _)| pid).collect();
            if !pids.contains(&info.browser_pid) || pids.contains(&host_pid) {
                return Err("invalid embedded WebView2 process set".into());
            }
            let webview_bytes = pids.iter().try_fold(0u64, |total, &pid| private_bytes(pid).map(|bytes| total + bytes))?;
            samples.push(json!({
                "closed": cycle, "hostPrivateBytes": private_bytes(host_pid)?,
                "webviewPrivateBytes": webview_bytes, "webviewProcessCount": pids.len()
            }));
        }
    }
    drop(anchor);
    browser_close_session(app.clone(), app.state(), session)?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while unsafe { IsWindow(anchor_hwnd as HWND) } != 0 {
        if tokio::time::Instant::now() >= deadline {
            return Err("anchor native container did not close".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_millis(settle)).await;
    Ok(json!({
        "status": "ok", "cycles": cycles, "webview2Version": observed_version,
        "samples": samples, "hostAfterLastClosePrivateBytes": private_bytes(host_pid)?
    }))
}
