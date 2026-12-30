//! 使用真实浏览器 MCP、独立端点和实际 WebView 运行可重复的并行查询。
use super::{
    AppHandle, BrowserHost, Duration, Manager, Value, Webview, evaluate, find_webview, json,
    snapshot,
};
use crate::browser::{
    host::{browser_begin_work, browser_cancel_work, browser_create_space, browser_set_visible},
    mcp::{McpEndpoint, browser_mcp_bind, browser_mcp_create},
};
use serde::Serialize;
use std::sync::Arc;
use tokio::{sync::Barrier, task::JoinSet, time::Instant};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{
        ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX, PROCESS_MEMORY_COUNTERS_EX2,
        },
        Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ},
    },
};

pub(super) const PAGE: &str = r#"<!doctype html><meta charset=utf-8>
<title>并行查询</title><h1>研究资料</h1><button id="proof">标记已读</button><main></main>
<script>
const page = location.pathname;
document.title = page;
const main = document.querySelector('main');
for (let n = 0; n < 8; n++) {
  const entry = document.createElement('article');
  entry.innerHTML = `<h2>资料 ${n + 1}</h2><p>${'可重复的研究资料。'.repeat(60)}</p>`;
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 512; canvas.style.width = '560px';
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
  gradient.addColorStop(0, '#eef3ff'); gradient.addColorStop(1, '#334b76');
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, canvas.width, canvas.height);
  entry.append(canvas); main.append(entry);
}
let clicks = 0;
document.querySelector('#proof').onclick = () => { document.title = `${page}:${++clicks}`; };
</script>"#;

struct Client {
    http: reqwest::Client,
    endpoint: McpEndpoint,
}

impl Client {
    async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        let reply: Value = self
            .http
            .post(&self.endpoint.url)
            .bearer_auth(&self.endpoint.token)
            .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
            .send()
            .await
            .map_err(|err| err.to_string())?
            .error_for_status()
            .map_err(|err| err.to_string())?
            .json()
            .await
            .map_err(|err| err.to_string())?;
        if let Some(error) = reply.get("error") {
            return Err(format!("{method}: {error}"));
        }
        Ok(reply["result"].clone())
    }

    async fn tool(&self, name: &str, arguments: Value) -> Result<Value, String> {
        let reply = self
            .request("tools/call", json!({"name":name,"arguments":arguments}))
            .await?;
        if reply["isError"] == true {
            return Err(format!("{name}: {}", reply["structuredContent"]));
        }
        Ok(reply["structuredContent"].clone())
    }

    async fn open(&self, url: &str) -> Result<String, String> {
        self.tool("browser_open", json!({"url":url})).await?["tabId"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| "未返回标签 ID".into())
    }

    async fn check_title(&self, tab: &str, expected: &str) -> Result<(), String> {
        let result = self.tool("browser_snapshot", json!({"tabId":tab})).await?;
        if result["title"] != expected {
            return Err(format!(
                "页面状态不符，预期 {expected}，实际 {}",
                result["title"]
            ));
        }
        Ok(())
    }

    async fn read_and_mark(&self, tab: &str, page: &str) -> Result<(), String> {
        self.tool(
            "browser_wait",
            json!({"tabId":tab,"selector":"#proof","timeoutMs":10000}),
        )
        .await?;
        self.check_title(tab, page).await?;
        self.tool("browser_click", json!({"tabId":tab,"selector":"#proof"}))
            .await?;
        self.check_title(tab, &format!("{page}:1")).await
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    working_set: u64,
    private_working_set: Option<u64>,
    private_commit: u64,
    process_count: usize,
    tab_count: usize,
}

fn process_memory(pid: u32) -> Option<(u64, Option<u64>, u64)> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut counters = PROCESS_MEMORY_COUNTERS_EX2::default();
        counters.cb = std::mem::size_of_val(&counters) as u32;
        let pointer = (&mut counters as *mut PROCESS_MEMORY_COUNTERS_EX2).cast();
        let has_private_working_set = K32GetProcessMemoryInfo(handle, pointer, counters.cb) != 0;
        let ok = has_private_working_set
            || K32GetProcessMemoryInfo(
                handle,
                pointer,
                std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
            ) != 0;
        CloseHandle(handle);
        ok.then_some((
            counters.WorkingSetSize as u64,
            has_private_working_set.then_some(counters.PrivateWorkingSetSize as u64),
            counters.PrivateUsage as u64,
        ))
    }
}

async fn sample(app: &AppHandle, anchor: &Webview) -> Result<Sample, String> {
    let processes = snapshot(anchor).await?.process_kinds;
    let tab_count = app
        .state::<BrowserHost>()
        .labels
        .lock()
        .map_err(|_| "BROWSER_LOCK_FAILED")?
        .len();
    let mut sample = Sample {
        tab_count,
        private_working_set: Some(0),
        ..Default::default()
    };
    for (pid, _) in processes {
        // 渲染进程可能在取到快照后退出。
        if let Some((working_set, private_working_set, commit)) = process_memory(pid) {
            sample.working_set += working_set;
            sample.private_working_set = sample
                .private_working_set
                .zip(private_working_set)
                .map(|(a, b)| a + b);
            sample.private_commit += commit;
            sample.process_count += 1;
        }
    }
    if sample.process_count == 0 {
        return Err("未采到内嵌浏览器进程".into());
    }
    Ok(sample)
}

pub(super) async fn measure(app: &AppHandle, url: &str, sessions: usize) -> Result<Value, String> {
    let reuse = std::env::var("AAW_WEBVIEW2_BENCH_REUSE").as_deref() == Ok("1");
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|err| err.to_string())?;
    let barrier = Arc::new(Barrier::new(sessions));
    let mut jobs = JoinSet::new();
    let host = app.state::<BrowserHost>();
    host.set_agent_control(true)?;
    for index in 0..sessions {
        let session = format!("parallel-{index}");
        browser_create_space(
            app.clone(),
            "main".into(),
            "aaw-benchmark".into(),
            session.clone(),
            app.state(),
        )?;
        let endpoint = browser_mcp_create(app.clone(), app.state()).await?;
        let endpoint = browser_mcp_bind(
            endpoint.endpoint_id,
            session.clone(),
            None,
            None,
            app.get_webview("main").ok_or("WINDOW_NOT_FOUND")?,
            app.state(),
        )?;
        let client = Client {
            http: http.clone(),
            endpoint,
        };
        client
            .request("initialize", json!({"protocolVersion":"2025-03-26"}))
            .await?;
        client
            .request("notifications/initialized", json!({}))
            .await?;
        let app = app.clone();
        let url = url.to_owned();
        let barrier = barrier.clone();
        jobs.spawn(async move {
            let search = format!("/search-{index}");
            let article = format!("/article-{index}");
            barrier.wait().await;
            let start = Instant::now();
            browser_begin_work(app.clone(), app.state(), session.clone())?;
            let first = client
                .open(&format!("{}{search}", url.trim_end_matches('/')))
                .await?;
            let view = find_webview(&app, &app.state(), &session, &first)?;
            if index == 0 {
                browser_set_visible(
                    app.clone(),
                    app.state(),
                    session.clone(),
                    first.clone(),
                    true,
                )?;
            }
            client.read_and_mark(&first, &search).await?;
            evaluate(
                &view,
                &format!("(localStorage.setItem('bench-owner','{index}'), true)"),
            )
            .await?;
            barrier.wait().await;
            let article_url = format!("{}{article}", url.trim_end_matches('/'));
            let last = if reuse {
                let listed = client.tool("browser_list_tabs", json!({})).await?;
                if listed["tabs"][0]["tabId"] != first {
                    return Err("任务标签不可见".into());
                }
                client
                    .tool("browser_navigate", json!({"tabId":first,"url":article_url}))
                    .await?;
                first.clone()
            } else {
                client.open(&article_url).await?
            };
            // 等候导航提交，避免在旧页面上匹配相同的按钮。
            let view = find_webview(&app, &app.state(), &session, &last)?;
            let deadline = Instant::now() + Duration::from_secs(12);
            while evaluate(
                &view,
                "document.readyState === 'complete' ? location.pathname : ''",
            )
            .await?
                != article.as_str()
            {
                if Instant::now() >= deadline {
                    return Err("资料页导航超时".to_owned());
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            client.read_and_mark(&last, &article).await?;
            if evaluate(&view, "localStorage.getItem('bench-owner')").await? != index.to_string() {
                return Err("会话登录数据隔离失败".into());
            }
            let elapsed = start.elapsed().as_millis() as u64;
            // 所有会话都保持活动到最后一条查询执行完，覆盖共同的峰值窗口。
            barrier.wait().await;
            if index == 0 {
                browser_set_visible(app.clone(), app.state(), session.clone(), first, false)?;
            }
            browser_cancel_work(app.clone(), app.state(), session.clone()).await?;
            Ok::<_, String>((client, session, last, article, elapsed))
        });
    }
    let mut finished = Vec::new();
    let mut peak = Sample::default();
    let mut ticks = tokio::time::interval(Duration::from_millis(200));
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    while !jobs.is_empty() {
        tokio::select! {
            job = jobs.join_next() => {
                if let Some(job) = job { finished.push(job.map_err(|err| err.to_string())??); }
            }
            _ = ticks.tick() => {
                if let Ok(anchor) = find_webview(app, &host, "parallel-0", "tab-1") {
                    let current = sample(app, &anchor).await?;
                    if current.working_set > peak.working_set { peak = current; }
                }
            }
        }
    }
    let ended = Instant::now();
    let anchor = find_webview(app, &host, "parallel-0", "tab-1")?;
    let settled = sample(app, &anchor).await?;
    if settled.tab_count != sessions * if reuse { 1 } else { 2 } || peak.process_count == 0 {
        return Err("峰值采样或查询标签数量不完整".into());
    }
    tokio::time::sleep_until(ended + Duration::from_secs(30)).await;
    let idle_30 = sample(app, &anchor).await?;
    tokio::time::sleep_until(ended + Duration::from_secs(60)).await;
    let idle_60 = sample(app, &anchor).await?;
    for (client, session, tab, article, _) in &finished {
        let opening_tab = if reuse {
            // 模拟同一会话正在创建另一个标签，原生句柄还没有登记。
            let mut runtime = host.runtime.lock().map_err(|_| "BROWSER_LOCK_FAILED")?;
            Some(runtime.create_tab(session, "about:blank")?.tab_id)
        } else {
            None
        };
        browser_begin_work(app.clone(), app.state(), session.clone())?;
        client.check_title(tab, &format!("{article}:1")).await?;
        client
            .tool("browser_click", json!({"tabId":tab,"selector":"#proof"}))
            .await?;
        client.check_title(tab, &format!("{article}:2")).await?;
        browser_cancel_work(app.clone(), app.state(), session.clone()).await?;
        if let Some(opening_tab) = opening_tab {
            host.runtime
                .lock()
                .map_err(|_| "BROWSER_LOCK_FAILED")?
                .close_tab(session, &opening_tab)?;
        }
    }
    Ok(
        json!({"status":"ok","sessions":sessions,"reuse":reuse, "peak":peak,
        "settled":settled,"idle30":idle_30,"idle60":idle_60,
        "durationMs":finished.iter().map(|entry| entry.4).collect::<Vec<_>>(),"allSessionsResumed":true}),
    )
}

/// 经真实 MCP 冷启动，不允许面板或测试预先创建浏览器空间。
pub(super) async fn cold_start(app: &AppHandle, url: &str) -> Result<Value, String> {
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?;
    let host = app.state::<BrowserHost>();
    host.set_agent_control(true)?;
    let mut clients = Vec::new();
    let mut tabs = Vec::new();
    let mut foreign_only_tab = None;
    for index in 0..2 {
        let session = format!("scheduled-cold-{index}");
        if host
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .spaces
            .contains_key(&session)
        {
            return Err("冷启动测试已被预热".into());
        }
        let endpoint = browser_mcp_create(app.clone(), app.state()).await?;
        let endpoint = browser_mcp_bind(
            endpoint.endpoint_id,
            session.clone(),
            Some("cold-workspace".into()),
            None,
            app.get_webview("main").ok_or("WINDOW_NOT_FOUND")?,
            app.state(),
        )?;
        let client = Client {
            http: http.clone(),
            endpoint,
        };
        client
            .request("initialize", json!({"protocolVersion":"2025-03-26"}))
            .await?;
        client
            .request("notifications/initialized", json!({}))
            .await?;
        if browser_begin_work(app.clone(), app.state(), session.clone())?.is_some() {
            return Err("空会话不应提前创建浏览器空间".into());
        }
        // 一条会话直接首开；另一条先列空标签，覆盖两种工具首调顺序。
        if index == 1 && client.tool("browser_list_tabs", json!({})).await?["tabs"] != json!([]) {
            return Err("新会话标签应为空".into());
        }
        let path = format!("/cold-{index}");
        let tab = client
            .open(&format!("{}{path}", url.trim_end_matches('/')))
            .await?;
        if std::env::var("AAW_WEBVIEW2_BENCH_PHASE").as_deref() == Ok("popup") {
            return popup_check(app, client, session, tab, url).await;
        }
        client.read_and_mark(&tab, &path).await?;
        if host
            .runtime
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?
            .spaces[&session]
            .workspace_id
            != "cold-workspace"
        {
            return Err("冷启动空间未归属任务项目".into());
        }
        let listed = client.tool("browser_list_tabs", json!({})).await?;
        if listed["tabs"].as_array().map(Vec::len) != Some(1) || listed["tabs"][0]["tabId"] != tab {
            return Err("会话标签不匹配".into());
        }
        tabs.push(tab);
        if index == 0 {
            foreign_only_tab = Some(client.open(&format!("{}foreign-only", url)).await?);
        }
        clients.push(client);
    }
    for index in 0..2 {
        // tab ID 在各会话内编号；同名 ID 应读到各自页面。
        clients[index]
            .check_title(&tabs[index], &format!("/cold-{index}:1"))
            .await?;
    }
    let foreign = foreign_only_tab.ok_or("测试缺少独有标签")?;
    if clients[1]
        .tool("browser_snapshot", json!({"tabId":foreign}))
        .await
        .is_ok()
    {
        return Err("跨会话标签访问未拒绝".into());
    }
    for index in 0..2 {
        let session = clients[index]
            .endpoint
            .session_id
            .clone()
            .ok_or("ENDPOINT_NOT_BOUND")?;
        browser_cancel_work(app.clone(), app.state(), session.clone()).await?;
        super::super::host::browser_close_session(app.clone(), app.state(), session)?;
        super::super::mcp::browser_mcp_revoke(
            app.clone(),
            clients[index].endpoint.endpoint_id.clone(),
            app.state(),
        )?;
    }
    Ok(
        json!({"status":"ok","coldOpen":true,"emptyList":true,"navigationAndClick":true,"sessionIsolation":true}),
    )
}

pub(super) fn popup_page() -> String {
    PAGE.replace("<main></main>",r#"<button id="detail" onclick="window.detailClicks=(window.detailClicks||0)+1;window.open('/detail#/v2/task_detail')">查看任务详情</button>
<button id="blank" onclick="const w=window.open('about:blank'); if(w)setTimeout(()=>w.location.href='/after-blank',100)">异步详情</button>
<button id="twice" onclick="window.open('/first');window.open('/second?secret=do-not-log')">两次弹窗</button>
<a id="external" target="_blank" href="/cross">跨域</a><main></main>"#)
        .replace("document.title = page;", "document.getElementById('external').href=location.origin.replace('127.0.0.1','localhost')+'/cross';document.title = page;")
}

/// 使用真实 MCP 端点和本地 WebView2，按标签、操作结果及诊断回执验收。
async fn popup_check(
    app: &AppHandle,
    client: Client,
    session: String,
    tab: String,
    url: &str,
) -> Result<Value, String> {
    let host = app.state::<BrowserHost>();
    client
        .tool(
            "browser_wait",
            json!({"tabId":tab,"selector":"#detail","timeoutMs":10000}),
        )
        .await?;
    let view = find_webview(app, &host, &session, &tab)?;
    if std::env::var_os("AAW_POPUP_HIDDEN").is_none() {
        browser_set_visible(app.clone(), app.state(), session.clone(), tab.clone(), true)?;
    }
    if std::env::var_os("AAW_POPUP_WINDOWS").is_some() {
        return windows_acceptance(app, &client, &session, &tab, url, &view).await;
    }
    if std::env::var_os("AAW_POPUP_TIMING").is_some() {
        let mut samples = vec![];
        for _ in 0..21 {
            let start = Instant::now();
            client
                .tool("browser_click", json!({"tabId":tab,"selector":"#proof"}))
                .await?;
            samples.push(start.elapsed().as_micros());
        }
        if evaluate(&view, "document.title").await? != json!("/cold-0:21") {
            return Err("普通点击未完整送达".into());
        }
        return Ok(json!({"status":"ok","clickUs":samples}));
    }
    let result = client
        .tool("browser_click", json!({"tabId":tab,"selector":"#detail"}))
        .await?;
    let listed = client.tool("browser_list_tabs", json!({})).await?;
    let opened = &result["openedTabs"][0]["tabId"];
    if !opened.is_string()
        || opened == &tab
        || listed["tabs"].as_array().map(Vec::len) != Some(2)
        || listed["tabs"]
            .as_array()
            .is_none_or(|tabs| !tabs.iter().any(|t| &t["tabId"] == opened))
    {
        return Err("详情标签未注册或点击未返回正确的标签编号".into());
    }
    if &listed["activeTabId"] != opened {
        return Err("新标签没有成为默认目标".into());
    }
    let child_view = find_webview(app, &host, &session, opened.as_str().ok_or("缺少标签")?)?;
    let deadline = Instant::now() + Duration::from_secs(5);
    while evaluate(&child_view, "location.hash").await.ok() != Some(json!("#/v2/task_detail")) {
        if Instant::now() >= deadline {
            return Err("新标签未打开目标路由".into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    client
        .tool("browser_select_tab", json!({"tabId":tab}))
        .await?;
    let cross = client
        .tool("browser_click", json!({"tabId":tab,"selector":"#external"}))
        .await?;
    if !cross["openedTabs"][0]["url"]
        .as_str()
        .is_some_and(|u| u.starts_with("http://localhost:"))
    {
        return Err(format!("跨域链接未打开 {cross}"));
    }
    let blank = client
        .tool("browser_click", json!({"tabId":tab,"selector":"#blank"}))
        .await?;
    if blank["openedTabs"][0]["active"] != false {
        return Err("后台来源抢占焦点".into());
    }
    let child = blank["openedTabs"][0]["tabId"]
        .as_str()
        .ok_or("未创建空白标签")?;
    let child_view = find_webview(app, &host, &session, child)?;
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        if evaluate(&child_view, "location.pathname").await.ok() == Some(json!("/after-blank")) {
            break;
        }
        if Instant::now() >= deadline {
            return Err("原窗口引用未能导航空白页".into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    client
        .tool(
            "browser_wait",
            json!({"selector":"#proof","timeoutMs":5000}),
        )
        .await?;
    evaluate(&view, "document.querySelector('#detail').focus();true").await?;
    let press = client
        .tool("browser_press", json!({"tabId":tab,"key":"Enter"}))
        .await?;
    if press["openedTabs"].as_array().map(Vec::len) != Some(1) {
        return Err(format!("Enter 未打开标签 {press}"));
    }
    evaluate(
        &view,
        "new Promise(resolve=>setTimeout(()=>{window.open('/unsolicited');resolve(true)},10))",
    )
    .await?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let state = serde_json::to_value(super::super::host::browser_snapshot(
            session.clone(),
            app.state(),
        )?)
        .map_err(|e| e.to_string())?;
        if state["blockedPopups"].as_array().is_some_and(|rows| {
            rows.iter()
                .any(|row| row["reason"] == "POPUP_UNATTRIBUTED" && row["sourceTabId"] == tab)
        }) {
            break;
        }
        if Instant::now() >= deadline {
            return Err("自动弹窗缺少拦截反馈".into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    if client.tool("browser_list_tabs", json!({})).await?["tabs"]
        .as_array()
        .map(Vec::len)
        != Some(5)
    {
        return Err("自动弹窗被放行".into());
    }
    let twice = client
        .tool("browser_click", json!({"tabId":tab,"selector":"#twice"}))
        .await?;
    let diagnostics = client
        .tool("browser_diagnostics", json!({"tabId":tab}))
        .await?;
    let events = &diagnostics["popupEvents"];
    if twice["openedTabs"].as_array().map(Vec::len) != Some(1)
        || twice["blockedPopups"][0]["reason"] != "POPUP_LIMIT_EXCEEDED"
        || !events.as_array().is_some_and(|rows| {
            rows.iter().any(|e| {
                e["operationId"] == twice["operationId"]
                    && e["reason"] == "POPUP_LIMIT_EXCEEDED"
                    && e["event"] == "popup.completed"
            })
        })
        || events.to_string().contains("do-not-log")
    {
        return Err(format!("弹窗限额或诊断不正确: {twice}, events={events}"));
    }
    for event in ["popup.navigation", "popup.feedback"] {
        if !events
            .as_array()
            .is_some_and(|rows| rows.iter().any(|e| e["event"] == event))
        {
            return Err(format!("缺少诊断事件 {event}"));
        }
    }
    if diagnostics["popupLogLoss"]["count"].as_u64().unwrap_or(0) == 0 {
        return Err("基准进程未启动落盘服务时应报告日志缺口".into());
    }
    // 用真实会话标签预算制造注册失败，确认不重放业务点击。
    let extra = client.open(url).await?;
    let last = client.open(url).await?;
    let failure = client
        .tool(
            "browser_click",
            json!({"tabId":tab,"selector":"#detail","observe":true}),
        )
        .await?;
    if failure["failedPopups"][0]["reason"] != "SESSION_TAB_BUDGET_EXCEEDED"
        || failure["result"].is_null()
    {
        return Err(format!("建页失败未独立报告 {}", failure["failedPopups"]));
    }
    if evaluate(&view, "window.detailClicks").await? != json!(3) {
        return Err("点击被重复执行或丢失".into());
    }
    for temp in [extra, last] {
        client
            .tool("browser_close_tab", json!({"tabId":temp}))
            .await?;
    }
    let (a, b) = tokio::join!(
        client.tool("browser_click", json!({"tabId":tab,"selector":"#detail"})),
        client.tool(
            "browser_click",
            json!({"tabId":opened,"selector":"#detail"})
        )
    );
    let (a, b) = (a?, b?);
    let source_opened = &a["openedTabs"][0];
    let child_opened = &b["openedTabs"][0];
    if source_opened["sourceTabId"] != tab
        || &child_opened["sourceTabId"] != opened
        || source_opened["tabId"] == child_opened["tabId"]
        || evaluate(&view, "window.detailClicks").await? != json!(4)
    {
        return Err("并发点击串用了标签或授权".into());
    }
    for temp in [&source_opened["tabId"], &child_opened["tabId"]] {
        client
            .tool("browser_close_tab", json!({"tabId":temp}))
            .await?;
    }
    // 站点维护期间禁止新建 WebView。点击本身已执行，不能无限等待或重放。
    let maintenance = host.site_lifecycle.write().await;
    let timeout = tokio::time::timeout(
        Duration::from_secs(8),
        client.tool("browser_click", json!({"tabId":tab,"selector":"#detail"})),
    )
    .await;
    drop(maintenance);
    let timeout = timeout.map_err(|_| "注册等待没有上限")??;
    if timeout["failedPopups"][0]["reason"] != "REGISTER_TIMEOUT" || timeout["result"].is_null() {
        return Err("注册超时未独立反馈".into());
    }
    let blocked_id = twice["blockedPopups"][0]["popupId"]
        .as_str()
        .ok_or("缺少弹窗编号")?;
    let snapshot = serde_json::to_value(super::super::host::browser_snapshot(
        session.clone(),
        app.state(),
    )?)
    .map_err(|e| e.to_string())?;
    if !snapshot["blockedPopups"].as_array().is_some_and(|rows| {
        rows.iter().any(|row| {
            row["popupId"] == blocked_id
                && row["canOpen"] == true
                && row["reason"] == "POPUP_LIMIT_EXCEEDED"
        })
    }) || snapshot["blockedPopups"].to_string().contains("do-not-log")
    {
        return Err("拦截记录无法安全恢复".into());
    }
    let main = app.get_webview("main").ok_or("WINDOW_NOT_FOUND")?;
    let open = || {
        super::super::host::browser_open_blocked_popup(
            app.clone(),
            main.clone(),
            app.state(),
            session.clone(),
            blocked_id.into(),
        )
    };
    let final_diagnostics = client
        .tool("browser_diagnostics", json!({"tabId":tab}))
        .await?;
    let events = &final_diagnostics["popupEvents"];
    for reason in ["SESSION_TAB_BUDGET_EXCEEDED", "REGISTER_TIMEOUT"] {
        if !events.as_array().is_some_and(|rows| {
            rows.iter()
                .any(|row| row["event"] == "popup.completed" && row["reason"] == reason)
        }) {
            return Err(format!("故障日志缺失 {reason}"));
        }
    }
    let manual = open().await?;
    if manual.control.controller != super::super::model::Controller::User || open().await.is_ok() {
        return Err("未接管或重复放行".into());
    }
    // 用户接管后旧 Agent 端点不再获准继续操作，回执由宿主日志保留。
    let denied = client
        .tool("browser_click", json!({"tabId":tab,"selector":"#proof"}))
        .await;
    if !denied.is_err_and(|error| error.contains("CONTROL_NOT_GRANTED")) {
        return Err("接管后旧端点仍能操作".into());
    }
    Ok(
        json!({"status":"ok","popup":true,"crossOrigin":true,"defaultTarget":true,"keyboard":true,"concurrent":true,"registerTimeout":true,"failedRegistration":true,"blankNavigation":true,"quota":true,"takeover":true,"events":events}),
    )
}

async fn windows_acceptance(
    app: &AppHandle,
    client: &Client,
    session: &str,
    tab: &str,
    url: &str,
    view: &Webview,
) -> Result<Value, String> {
    use crate::browser::host::{self, close_tab_impl};
    use std::sync::atomic::Ordering;
    let root = super::output_path()
        .ok_or("缺少输出目录")?
        .parent()
        .unwrap()
        .to_owned();
    crate::diagnostics::start_writer(root.join("logs"), 128)?;
    let host = app.state::<BrowserHost>();
    super::FAIL_SELECTION.store(true, Ordering::SeqCst);
    super::DROP_FEEDBACK.store(true, Ordering::SeqCst);
    let twice = client
        .tool("browser_click", json!({"tabId":tab,"selector":"#twice"}))
        .await?;
    let child = &twice["openedTabs"][0];
    let state = serde_json::to_value(host::browser_snapshot(session.into(), app.state())?)
        .map_err(|e| e.to_string())?;
    if child["selectionError"] != "SELECT_FAILED"
        || state["activeTabId"] != tab
        || state["tabs"].as_array().map(Vec::len) != Some(2)
        || super::DROP_FEEDBACK.load(Ordering::SeqCst)
        || state["blockedPopups"][0]["popupId"] != twice["blockedPopups"][0]["popupId"]
        || !state["blockedPopups"][0]["popupId"].is_string()
    {
        return Err(format!("投递失败恢复不正确 {twice}"));
    }
    close_tab_impl(
        app,
        &host,
        session,
        child["tabId"].as_str().ok_or("缺少新页")?,
    )?;
    let mut results = vec![];
    for race in ["close", "reload", "takeover"] {
        let source = client.open(url).await?;
        client
            .tool(
                "browser_wait",
                json!({"tabId":source,"selector":"#detail","timeoutMs":5000}),
            )
            .await?;
        browser_set_visible(
            app.clone(),
            app.state(),
            session.into(),
            source.clone(),
            true,
        )?;
        let maintenance = host.site_lifecycle.write().await;
        let disrupt = async {
            let deadline = Instant::now() + Duration::from_secs(6);
            loop {
                if host
                    .runtime
                    .lock()
                    .unwrap()
                    .popups
                    .events(session, &source)
                    .iter()
                    .any(|e| e["event"] == "popup.registration" && e["stage"] == "start")
                {
                    break;
                }
                if Instant::now() > deadline {
                    return Err(format!("{race} 未进入注册阶段"));
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            match race {
                "close" => close_tab_impl(app, &host, session, &source)?,
                "reload" => {
                    client
                        .tool("browser_reload", json!({"tabId":source}))
                        .await?;
                    let deadline = Instant::now() + Duration::from_secs(3);
                    while !host
                        .runtime
                        .lock()
                        .unwrap()
                        .popups
                        .events(session, &source)
                        .iter()
                        .any(|e| e["event"] == "popup.revoked")
                    {
                        if Instant::now() > deadline {
                            return Err("刷新后未撤销旧操作".into());
                        }
                        tokio::time::sleep(Duration::from_millis(15)).await;
                    }
                }
                _ => {
                    let generation = host.runtime.lock().unwrap().spaces[session].tabs[&source]
                        .control
                        .generation;
                    let snap = host.takeover_active_agent(session, &source, generation)?;
                    host::publish_activity(app, &host, &snap)?;
                }
            }
            drop(maintenance);
            Ok(())
        };
        let (clicked, revoked) = tokio::join!(
            client.tool(
                "browser_click",
                json!({"tabId":source,"selector":"#detail"})
            ),
            disrupt
        );
        revoked?;
        let state = serde_json::to_value(host::browser_snapshot(session.into(), app.state())?)
            .map_err(|e| e.to_string())?;
        let live = state["tabs"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| t["lifecycle"] == "ready")
            .count();
        if live != if race == "close" { 1 } else { 2 }
            || clicked
                .as_ref()
                .is_ok_and(|r| r["openedTabs"][0].is_object())
        {
            return Err(format!("{race} 旧请求创建了新页 {live}"));
        }
        if race != "close" {
            close_tab_impl(app, &host, session, &source)?
        }
        results.push(race);
    }
    browser_set_visible(app.clone(), app.state(), session.into(), tab.into(), true)?;
    let user = manual_input(app, view).await?;
    crate::diagnostics::diagnostics_flush().await?;
    let exported = export_check(view, &root).await?;
    Ok(
        json!({"status":"ok","selectionFailure":true,"eventLoss":true,"races":results,"manual":user,"exported":exported}),
    )
}

async fn manual_input(app: &AppHandle, view: &Webview) -> Result<bool, String> {
    use tauri::Listener;
    let (send, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let listener = app.listen("aaw://browser-popup", move |ev| {
        let _ = send.send(ev.payload().to_owned());
    });
    native_click(view, "#detail").await?;
    let event = tokio::time::timeout(Duration::from_secs(4), rx.recv())
        .await
        .map_err(|_| "用户点击无回调")?
        .ok_or("用户事件丢失")?;
    app.unlisten(listener);
    if !event.contains("/detail#/v2/task_detail") || rx.try_recv().is_ok() {
        return Err("用户弹窗目标或数量不匹配".into());
    }
    Ok(true)
}
async fn native_click(view: &Webview, selector: &str) -> Result<(), String> {
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM},
        UI::WindowsAndMessaging::*,
    };
    unsafe extern "system" fn renderer(hwnd: HWND, param: LPARAM) -> i32 {
        let mut class = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, class.as_mut_ptr(), 128) };
        if String::from_utf16_lossy(&class[..len as usize]) == "Chrome_RenderWidgetHostHWND" {
            unsafe {
                *(param as *mut HWND) = hwnd;
            }
            return 0;
        }
        1
    }
    let point=evaluate(view,&format!("(()=>{{const b=document.querySelector('{}');b.scrollIntoView();const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2].map(n=>Math.round(n*devicePixelRatio))}})()",selector)).await?;
    let xy = (point[0].as_i64().ok_or("缺少横坐标")? | point[1].as_i64().ok_or("缺少纵坐标")? << 16)
        as isize;
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| unsafe {
        let mut parent = windows::Win32::Foundation::HWND::default();
        let mut hwnd: HWND = std::ptr::null_mut();
        if platform.controller().ParentWindow(&mut parent).is_ok() {
            EnumChildWindows(
                parent.0,
                Some(renderer),
                std::ptr::addr_of_mut!(hwnd) as isize,
            );
        }
        let ok = !hwnd.is_null()
            && PostMessageW(hwnd, WM_MOUSEMOVE, 0, xy) != 0
            && PostMessageW(hwnd, WM_LBUTTONDOWN, 1, xy) != 0
            && PostMessageW(hwnd, WM_LBUTTONUP, 0, xy) != 0;
        let _ = tx.send(ok);
    })
    .map_err(|e| e.to_string())?;
    if !rx.await.unwrap_or(false) {
        return Err("无法投递原生鼠标事件".into());
    }
    Ok(())
}
async fn export_check(view: &Webview, root: &std::path::Path) -> Result<usize, String> {
    use crate::diagnostics::{diagnostics_export, diagnostics_query};
    let script =
        std::fs::read_to_string(root.join("popup-export.js")).map_err(|e| e.to_string())?;
    let rows = diagnostics_query(
        serde_json::from_value(json!({"channel":"browser-popup"})).map_err(|e| e.to_string())?,
    )
    .await?;
    let js = format!("window.popupRows={};{}\n;true", json!(rows), script);
    evaluate(view, &js)
        .await
        .map_err(|e| e.chars().take(300).collect::<String>())?;
    native_click(view, "#export-popup").await?;
    let deadline = Instant::now() + Duration::from_secs(4);
    let query = loop {
        let q = evaluate(view, "window.popupQuery||null").await?;
        if !q.is_null() {
            break q;
        }
        if Instant::now() > deadline {
            return Err("未触发导出按钮".into());
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    };
    if query["channel"] != "browser-popup" {
        return Err(format!("导出筛选错误 {query}"));
    }
    let path = root.join("popup.jsonl");
    let exported = diagnostics_export(
        path.to_string_lossy().into_owned(),
        serde_json::from_value(query).map_err(|e| e.to_string())?,
    )
    .await?;
    let data = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    if data.contains("do-not-log")
        || data.contains("/second?")
        || exported != rows.len()
        || exported == 0
        || data.lines().count() != exported
    {
        return Err(format!("导出未脱敏或数量错误 {exported} {}", rows.len()));
    }
    for line in data.lines() {
        let record: Value = serde_json::from_str(line).map_err(|e| e.to_string())?;
        if record["channel"] != "browser-popup" {
            return Err("导出包含无关模块".into());
        }
    }
    evaluate(view, &format!("window.finishExport({exported});true")).await?;
    let deadline = Instant::now() + Duration::from_secs(3);
    while evaluate(
        view,
        &format!("document.body.textContent.includes('已导出 {exported} 条')"),
    )
    .await?
        != true
    {
        if Instant::now() > deadline {
            return Err("导出未展示成功回执".into());
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    Ok(exported)
}
