//! 启动器：Alt+Space 唤出的那个小面板。
//!
//! # 为什么它必须搬进 Tauri
//!
//! Electron 版为了"按一下就出来"把启动器窗口**常驻**（`main.mjs:531-537` 的
//! 注释自己写了原因：冷启动要好几秒，所以提前建好挂着）。于是即使用户一个
//! 工具都不开，Electron 主进程 + 启动器渲染进程也一直活着——这正是 P3 的
//! 结构性问题。Tauri 的窗口复用 WebView2 的组件进程，空闲时的占用与主窗共享，
//! 不需要为"快"再养一套 Chromium。
//!
//! # 界面从哪来
//!
//! `tools-runtime/launcher.html` 那套（三栏搜索、固定项、快捷键录制）是打磨过
//! 的，不重写。它只认 `window.launcher` 这个对象，所以搬家的成本是**一层 shim**
//! （`public/launcher/tauri-bridge.js`）——把 `window.launcher.*` 接到 Tauri 命令。
//!
//! # 事件怎么办
//!
//! 不用 Tauri 的事件系统，用 `eval` 调页面挂的两个钩子：
//! `window.__launcherRefresh()` 与 `window.__launcherShortcut(value)`。
//! 理由与 ticker 一样：启动器是本地页面，本来就能用 IPC，但事件要配 capability、
//! 要序列化 payload，还不如直接调一个函数清楚。

use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(windows)]
use std::sync::atomic::{AtomicIsize, AtomicU64};
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

mod cue;
mod edge;
#[cfg(any(windows, test))]
mod snapshot;
pub use edge::{GeometryUpdate as EdgeGeometry, Preference as EdgePreference};

use super::catalog::{self, LauncherStore};
use super::store::ToolStore;
use super::ToolsHost;

/// 两个展示面共用目录与设置，各自保留 WebView 画面。
const LABEL: &str = "launcher";
const EDGE_LABEL: &str = "launcher-edge";
const CENTER_WIDTH: f64 = 800.0;
const CENTER_HEIGHT: f64 = 432.0;

/// 录制期间，已注册的全局快捷键会回送给录制框。
pub struct LauncherState {
    capturing: AtomicBool,
    shortcut: Mutex<String>,
    ready: AtomicBool,
    open_center_settings: AtomicBool,
    #[cfg(windows)]
    edge_enabled: AtomicBool,
    #[cfg(windows)]
    dock_dragging: AtomicBool,
    #[cfg(windows)]
    cue: std::sync::Arc<cue::Input>,
    #[cfg(windows)]
    edge_revision: AtomicU64,
    #[cfg(windows)]
    edge_save: Mutex<()>,
    #[cfg(windows)]
    edge_preview: Mutex<Option<EdgePreference>>,
    #[cfg(windows)]
    center_hwnd: AtomicIsize,
    #[cfg(windows)]
    edge_hwnd: AtomicIsize,
    #[cfg(windows)]
    edge_task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    #[cfg(windows)]
    edge_motion_sequence: AtomicU64,
    #[cfg(windows)]
    edge_exit_finished: AtomicU64,
    #[cfg(windows)]
    edge_close_requested: AtomicBool,
    presentation_busy: AtomicBool,
}

impl Default for LauncherState {
    fn default() -> Self {
        Self {
            capturing: AtomicBool::new(false),
            shortcut: Mutex::new("Alt+Space".into()),
            ready: AtomicBool::new(false),
            open_center_settings: AtomicBool::new(false),
            #[cfg(windows)]
            edge_enabled: AtomicBool::new(false),
            #[cfg(windows)]
            dock_dragging: AtomicBool::new(false),
            #[cfg(windows)]
            cue: Default::default(),
            #[cfg(windows)]
            edge_revision: AtomicU64::new(0),
            #[cfg(windows)]
            edge_save: Mutex::new(()),
            #[cfg(windows)]
            edge_preview: Mutex::new(None),
            #[cfg(windows)]
            center_hwnd: AtomicIsize::new(0),
            #[cfg(windows)]
            edge_hwnd: AtomicIsize::new(0),
            #[cfg(windows)]
            edge_task: Mutex::new(None),
            #[cfg(windows)]
            edge_motion_sequence: AtomicU64::new(0),
            #[cfg(windows)]
            edge_exit_finished: AtomicU64::new(0),
            #[cfg(windows)]
            edge_close_requested: AtomicBool::new(false),
            presentation_busy: AtomicBool::new(false),
        }
    }
}

impl LauncherState {
    pub fn shortcut(&self) -> String {
        self.shortcut.lock().map(|value| value.clone()).unwrap_or_else(|_| "Alt+Space".into())
    }

    pub fn ready(&self) -> bool {
        self.ready.load(Ordering::Relaxed)
    }

    fn is_edge_mode(&self) -> bool {
        #[cfg(windows)]
        { self.edge_enabled.load(Ordering::Acquire) }
        #[cfg(not(windows))]
        { false }
    }

    #[cfg(windows)]
    fn set_edge_preview(&self, next: Option<EdgePreference>) {
        let Ok(mut current) = self.edge_preview.lock() else { return };
        if *current != next {
            *current = next;
            drop(current);
            self.cue.changed.notify_one();
        }
    }

    fn begin_presentation(&self) -> Option<PresentationGuard<'_>> {
        self.presentation_busy.compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .ok().map(|_| PresentationGuard(&self.presentation_busy))
    }
}

struct PresentationGuard<'a>(&'a AtomicBool);

impl Drop for PresentationGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn store_of(app: &AppHandle) -> Result<ToolStore, String> {
    // 与 `ToolsHost` 用同一个数据根：读设置的路径只有一处真源。
    let host = app.state::<ToolsHost>();
    host.store()
}

/// 用户从任一窗口成功打开个人工具时，用同一个账号分区登记最近使用。
pub(super) fn record_tool_open(app: &AppHandle, tool_id: &str) {
    let result = (|| {
        let store = store_of(app)?;
        let owner = catalog::owner_of(&store.preferences()?).unwrap_or_else(|| "guest".into());
        LauncherStore::new(&store).touch(&owner, &format!("personal:{tool_id}"))
    })();
    if let Err(error) = result {
        eprintln!("[aaw-tools] 无法记录工具最近使用：{error}");
    }
}

/// 启动器的数据。形状与 `catalog.mjs` 的下发结构一致，页面不用改。
fn entries_of(app: &AppHandle, surface: &str) -> Result<Value, String> {
    let store = store_of(app)?;
    let library = catalog::read(&store)?;
    let launcher = LauncherStore::new(&store);
    let owner = library.owner.clone().unwrap_or_else(|| "guest".into());
    let user = launcher.user(&owner);
    let pinned = LauncherStore::pin_order(&user);
    let dock_order = LauncherStore::dock_order(&user);
    let recent = &user["recent"];

    let mut entries: Vec<Value> = library
        .entries
        .iter()
        .map(|entry| {
            let id = format!("personal:{}", entry.tool.id);
            let rank = pinned.get(&id).copied().unwrap_or(-1);
            let recent_at = recent
                .get(&id)
                .and_then(Value::as_i64)
                .unwrap_or(0)
                .max(entry.last_opened);
            json!({
                "id": id,
                "name": entry.tool.name,
                "description": format!("个人工具 · v{}", entry.tool.version),
                "keywords": [entry.tool.id, "工具", "plugin"],
                "source": "personal",
                "scope": "personal",
                "icon": "tool",
                "glyph": catalog::glyph_of(&entry.tool),
                "tone": catalog::tone_of(&entry.tool.id),
                "recent": recent_at,
                "pinned": rank >= 0,
                "pinOrder": rank,
                "dockOrder": dock_order.get(&id).copied().unwrap_or(-1),
                "trackRecent": true,
            })
        })
        .collect();

    // 内置两项：工作流与工具中心。它们不进"最近"，但默认固定。
    for (id, name, description, keywords, target) in [
        ("builtin:aaw", "AAW 工作流", "在主窗口打开当前项目的工作流", vec!["workflow", "工作流"], "aaw"),
        ("builtin:tools", "工具中心", "管理、导入和开发个人工具", vec!["工具", "插件", "管理", "开发"], "tools"),
    ] {
        let rank = pinned.get(id).copied().unwrap_or(-1);
        entries.push(json!({
            "id": id,
            "name": name,
            "description": description,
            "keywords": keywords,
            "source": "builtin",
            "scope": "builtin",
            "icon": if target == "aaw" { "workflow" } else { "library" },
            "glyph": (target == "aaw").then_some("W"),
            "tone": catalog::tone_of(id),
            "recent": 0,
            "pinned": rank >= 0,
            "pinOrder": rank,
            "dockOrder": dock_order.get(id).copied().unwrap_or(-1),
            "trackRecent": false,
            "target": target,
        }));
    }
    entries.sort_by(|a, b| {
        let left = a.get("recent").and_then(Value::as_i64).unwrap_or(0);
        let right = b.get("recent").and_then(Value::as_i64).unwrap_or(0);
        right.cmp(&left)
    });

    let state = app.state::<LauncherState>();
    Ok(json!({
        "entries": entries,
        "signedIn": library.signed_in,
        "theme": library.theme,
        "shortcut": state.shortcut(),
        "shortcutReady": state.ready(),
        "surface": surface,
        "openSettings": surface == "center" && state.open_center_settings.load(Ordering::Acquire),
        "edge": launcher.edge_preference(),
        "edgeSupported": cfg!(windows),
        "broken": library.broken,
    }))
}

fn launcher_window(app: &AppHandle, label: &str) -> Result<tauri::WebviewWindow, String> {
    match app.get_webview_window(label) {
        Some(window) => Ok(window),
        None => {
            let mut builder = tauri::WebviewWindowBuilder::new(
                app,
                label,
                // `public/launcher/index.html` 会被 Vite 原样复制到 dist 根下。
                tauri::WebviewUrl::App("launcher/index.html".into()),
            )
            .title(if label == EDGE_LABEL { "AAW 贴边工具栏" } else { "AAW 启动器" })
            .inner_size(CENTER_WIDTH, CENTER_HEIGHT)
            .resizable(false)
            .decorations(false)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .transparent(true)
            .visible(false);
            if label == EDGE_LABEL {
                builder = builder.initialization_script("window.__aawLauncherSurface = 'edge'");
            }
            let window = builder.build()
            .map_err(|error| format!("建启动器窗口失败：{error}"))?;
            #[cfg(windows)]
            if let Ok(hwnd) = window.hwnd() {
                let state = app.state::<LauncherState>();
                let slot = if label == EDGE_LABEL {
                    &state.edge_hwnd
                } else {
                    &state.center_hwnd
                };
                slot.store(hwnd.0 as isize, Ordering::Release);
            }
            // 失焦即收起。与 Electron 版一致：按一下快捷键弹出来，点别处就消失。
            let handle = app.clone();
            let label_is_center = label == LABEL;
            window.on_window_event(move |event| match event {
                tauri::WindowEvent::Focused(false) if label_is_center => {
                    let state = handle.state::<LauncherState>();
                    state.capturing.store(false, Ordering::Relaxed);
                    #[cfg(windows)]
                    state.set_edge_preview(None);
                    if let Some(window) = handle.get_webview_window(LABEL) {
                        let _ = window.hide();
                    }
                }
                #[cfg(windows)]
                tauri::WindowEvent::Destroyed => {
                    let state = handle.state::<LauncherState>();
                    let slot = if label_is_center {
                        state.set_edge_preview(None);
                        &state.center_hwnd
                    } else {
                        &state.edge_hwnd
                    };
                    slot.store(0, Ordering::Release);
                }
                _ => {}
            });
            Ok(window)
        }
    }
}

fn surface_label(window: &tauri::WebviewWindow) -> &str {
    if window.label() == EDGE_LABEL { "edge" } else { "center" }
}

fn conceal(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    #[cfg(windows)]
    if window.label() == EDGE_LABEL {
        window.state::<LauncherState>().dock_dragging.store(false, Ordering::Release);
        let _ = window.eval("window.__launcherParkEdge?.()");
        return edge::hide_inactive(window);
    }
    #[cfg(windows)]
    if window.label() == LABEL {
        window.state::<LauncherState>().set_edge_preview(None);
    }
    window.hide()
}

// 主动关闭也走同一段收束动画。切换工具和打开设置无需等动画结束。
fn dismiss_launcher(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    #[cfg(windows)]
    if window.label() == EDGE_LABEL {
        let state = window.state::<LauncherState>();
        if state.is_edge_mode() && window.is_visible()? {
            state.edge_close_requested.store(true, Ordering::Release);
            state.cue.changed.notify_one();
            return Ok(());
        }
    }
    conceal(window)
}

/// 用快捷键或工具中心打开居中小窗。
fn show(app: &AppHandle, toggle: bool, open_settings: bool) -> Result<(), String> {
    let state = app.state::<LauncherState>();
    let Some(_guard) = state.begin_presentation() else { return Ok(()) };
    state.open_center_settings.store(open_settings, Ordering::Release);
    let window = launcher_window(app, LABEL)?;

    if toggle && window.is_visible().unwrap_or(false) {
        let _ = conceal(&window);
        return Ok(());
    }
    #[cfg(windows)]
    if let Some(dock) = app.get_webview_window(EDGE_LABEL) {
        let _ = dismiss_launcher(&dock);
    }
    window.center().ok();
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().ok();
    let _ = window.eval("window.__launcherRefresh?.()");
    Ok(())
}

#[cfg(windows)]
fn reveal_edge(
    app: &AppHandle,
    anchor: edge::Anchor<'_>,
    revision: u64,
    cache: &mut snapshot::Cache,
) -> Result<(), String> {
    let state = app.state::<LauncherState>();
    let Some(_guard) = state.begin_presentation() else { return Ok(()) };
    if !state.edge_enabled.load(Ordering::Acquire) {
        return Ok(());
    }
    if app.get_webview_window(LABEL).is_some_and(|window| window.is_visible().unwrap_or(false)) {
        return Ok(());
    }
    let window = launcher_window(app, EDGE_LABEL)?;
    if window.is_visible().unwrap_or(false) {
        return Ok(());
    }
    let snapshot = cache.get(&store_of(app)?, || entries_of(app, "edge"))?;
    if !state.edge_enabled.load(Ordering::Acquire) {
        return Ok(());
    }
    // 冷启动创建窗口期间，设置可能已经更改，或用户已经开始拖动贴边条。
    let Some(point) = edge::cursor_pos() else { return Ok(()) };
    if state.edge_revision.load(Ordering::Acquire) != revision
        || edge::left_is_down()
        || !state.cue.is_hit(point)
    {
        return Ok(());
    }
    // 同一个窗口会反复使用。新一轮展示不能沿用上次的关闭请求或动画回执。
    state.edge_motion_sequence.fetch_add(1, Ordering::AcqRel);
    state.edge_close_requested.store(false, Ordering::Release);
    edge::show_at(&window, anchor.fit_grid(snapshot.count, &snapshot.edge, point))?;
    if state.edge_revision.load(Ordering::Acquire) != revision {
        let _ = conceal(&window);
        return Ok(());
    }
    window.eval(&snapshot.script).map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(windows)]
fn hide_edge(app: &AppHandle) -> bool {
    let state = app.state::<LauncherState>();
    let Some(_guard) = state.begin_presentation() else { return false };
    app.get_webview_window(EDGE_LABEL).is_none_or(|window| conceal(&window).is_ok())
}

#[cfg(windows)]
fn apply_edge_preference(app: &AppHandle, preference: EdgePreference) {
    let enabled = preference.enabled;
    let state = app.state::<LauncherState>();
    let revision = state.edge_revision.fetch_add(1, Ordering::AcqRel) + 1;
    state.edge_enabled.store(enabled, Ordering::Release);
    // 调整网格或拖动设置页的滑块时复用现有手柄，避免每次保存都先闪退再重建。
    if !enabled {
        state.set_edge_preview(None);
        cue::sync(app, None, revision);
    }
    hide_edge(app);
    if let Ok(mut task) = state.edge_task.lock() {
        if let Some(previous) = task.take() {
            previous.abort();
        }
        if enabled {
            *task = Some(tauri::async_runtime::spawn(edge::watch(app.clone(), preference, revision)));
        }
    }
}

// ── 命令 ─────────────────────────────────────────────────────────────────

fn ensure_launcher(window: &tauri::WebviewWindow) -> Result<(), String> {
    if !matches!(window.label(), LABEL | EDGE_LABEL | "main") {
        return Err("调用来源无效。".into());
    }
    Ok(())
}

#[tauri::command]
pub fn launcher_entries(window: tauri::WebviewWindow, app: AppHandle) -> Result<Value, String> {
    ensure_launcher(&window)?;
    let mut snapshot = entries_of(&app, surface_label(&window))?;
    // 仅在页面读取设置时查询目标显示器，命中贴边条时沿用监听任务的工作区。
    #[cfg(windows)]
    edge::attach_displays(&app, &mut snapshot);
    // 预热只准备网格，等用户真正碰到贴边条再入场。首开时页面尚未加载也能补上显示。
    if window.label() == EDGE_LABEL && !window.is_visible().unwrap_or(false) {
        snapshot["parked"] = Value::Bool(true);
    }
    Ok(snapshot)
}

/// 设置页只临时移动原生贴边条，落盘仍由保存命令负责。
#[tauri::command]
pub fn launcher_edge_preview(
    window: tauri::WebviewWindow,
    edge: Option<EdgePreference>,
) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("只有居中启动器可以预览贴边条。".into());
    }
    #[cfg(windows)]
    {
        let state = window.state::<LauncherState>();
        let preview = edge
            .filter(|_| state.is_edge_mode() && edge::center_visible(&state))
            .map(EdgePreference::normalized);
        state.set_edge_preview(preview);
    }
    #[cfg(not(windows))]
    let _ = edge;
    Ok(())
}

/// 从启动器打开条目。`async` 的理由同 `tools_guide_open`：`personal:*`
/// 条目会走到 `open_tool` 建窗口，同步命令在主线程建 WebView2 会把消息循环
/// 堵死（白窗 + 关不掉）。
#[tauri::command]
pub async fn launcher_open(window: tauri::WebviewWindow, app: AppHandle, id: String) -> Result<(), String> {
    ensure_launcher(&window)?;
    if let Some(tool_id) = id.strip_prefix("personal:") {
        // **先打开、再收起**。
        //
        // 以前是先收起再打开：打开失败时启动器已经藏了，用户只看到"按了快捷键
        // 什么都没发生"，连失败原因都读不到——而首次从这条路径打开时，运行
        // 目录恰好是最容易缺的那一步（小窗没有主窗那套解析）。
        #[cfg(windows)]
        let opening = app.state::<LauncherState>().edge_motion_sequence.load(Ordering::Acquire);
        super::open_installed(app.clone(), tool_id.to_owned(), None, None).await?;
        // 工具冷启动期间，用户可能已离开并重新展开工具箱。
        #[cfg(windows)]
        if window.label() == EDGE_LABEL
            && app.state::<LauncherState>().edge_motion_sequence.load(Ordering::Acquire) != opening
        {
            return Ok(());
        }
        let label = if window.label() == EDGE_LABEL { EDGE_LABEL } else { LABEL };
        if let Some(panel) = app.get_webview_window(label) {
            let _ = dismiss_launcher(&panel);
        }
        return Ok(());
    }
    let target = match id.as_str() {
        "builtin:aaw" => "aaw",
        "builtin:tools" => "tools",
        other => return Err(format!("此功能已移除或当前账号不可用：{other}")),
    };
    // 非工具条目：开始收起启动器，同时把焦点交回主窗。
    let label = if window.label() == EDGE_LABEL { EDGE_LABEL } else { LABEL };
    if let Some(panel) = app.get_webview_window(label) {
        let _ = dismiss_launcher(&panel);
    }
    // 复用原来的回环意图：前端已经在监听 `aaw://launcher-open`。
    //
    // 焦点已交回主窗，打开失败由前端用系统通知说明原因。
    if let Some(main) = crate::tray::main_window(&app) {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    app.emit_to("main", "aaw://launcher-open", json!({ "target": target }))
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn launcher_hide(window: tauri::WebviewWindow, edge_exit: Option<u64>) -> Result<(), String> {
    ensure_launcher(&window)?;
    #[cfg(windows)]
    if let Some(sequence) = edge_exit {
        if window.label() != EDGE_LABEL {
            return Err("只有贴边工具栏可以回报退场结束。".into());
        }
        let state = window.state::<LauncherState>();
        if sequence == state.edge_motion_sequence.load(Ordering::Acquire) {
            state.edge_exit_finished.store(sequence, Ordering::Release);
            state.cue.changed.notify_one();
        }
        // 由光标侦测任务确认是否仍需隐藏，旧动画回执不能关掉刚折返的面板。
        return Ok(());
    }
    #[cfg(not(windows))]
    let _ = edge_exit;
    dismiss_launcher(&window).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn launcher_pin(window: tauri::WebviewWindow, app: AppHandle, id: String, pinned: bool) -> Result<(), String> {
    ensure_launcher(&window)?;
    let store = store_of(&app)?;
    let owner = catalog::owner_of(&store.preferences()?).unwrap_or_else(|| "guest".into());
    LauncherStore::new(&store).set_pinned(&owner, &id, pinned)
}

#[tauri::command]
pub fn launcher_order(
    window: tauri::WebviewWindow,
    app: AppHandle,
    ids: Vec<String>,
    pinned_count: usize,
) -> Result<(), String> {
    if window.label() != EDGE_LABEL {
        return Err("只有贴边工具栏可以调整工具顺序。".into());
    }
    let store = store_of(&app)?;
    let library = catalog::read(&store)?;
    LauncherStore::new(&store).set_dock_order(&library, &ids, pinned_count)
}

#[tauri::command]
pub fn launcher_theme(app: AppHandle) -> Result<String, String> {
    Ok(catalog::theme_of(&store_of(&app)?.preferences()?))
}

/// 保存启动器触发设置。旧调用方仍使用 value 保存快捷键。
#[tauri::command]
pub fn launcher_shortcut(
    window: tauri::WebviewWindow,
    app: AppHandle,
    value: Option<String>,
    edge: Option<EdgePreference>,
    edge_geometry: Option<EdgeGeometry>,
    dock_drag: Option<bool>,
) -> Result<Value, String> {
    ensure_launcher(&window)?;
    if let Some(drag) = dock_drag {
        if value.is_some() || edge.is_some() || edge_geometry.is_some() || window.label() != EDGE_LABEL
        {
            return Err("无效的工具栏拖动请求。".into());
        }
        #[cfg(windows)]
        {
            let state = app.state::<LauncherState>();
            if drag && (!state.is_edge_mode() || !window.is_visible().unwrap_or(false)) {
                return Err("请先唤出贴边工具栏再拖动。".into());
            }
            // 网格重排期间即使鼠标移出面板，也要保留窗口与指针捕获。
            state.dock_dragging.store(drag && edge::left_is_down(), Ordering::Release);
            return Ok(Value::Null);
        }
        #[cfg(not(windows))]
        return Err("贴边拖动目前仅在 Windows 上可用。".into());
    }
    let value = match (value, edge) {
        (Some(value), None) if edge_geometry.is_none() => value,
        (None, Some(preference)) => {
            #[cfg(windows)]
            {
                return save_edge_mode(&app, preference, edge_geometry);
            }
            #[cfg(not(windows))]
            {
                let _ = preference;
                return Err("贴边唤出目前仅在 Windows 上可用。".into());
            }
        }
        _ => return Err("请一次保存一项启动器设置。".into()),
    };
    let next = normalize_shortcut(&value)?;
    let store = store_of(&app)?;
    let state = app.state::<LauncherState>();
    if state.is_edge_mode() {
        return Err("切换到快捷键小窗后再设置唤起快捷键。".into());
    }
    let previous = state.shortcut();
    apply_shortcut(&app, &next)?;
    if let Err(error) = LauncherStore::new(&store).set_shortcut(&next) {
        if previous != next {
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            let _ = app.global_shortcut().unregister(next.as_str());
            state.ready.store(false, Ordering::Relaxed);
            return match apply_shortcut(&app, &previous) {
                Ok(()) => Err(format!("保存快捷键失败，仍使用原快捷键。{error}")),
                Err(restore) => Err(format!("保存快捷键失败，原快捷键也未能恢复。{error} {restore}")),
            };
        }
        return Err(error);
    }
    *state.shortcut.lock().map_err(|error| error.to_string())? = next.clone();
    Ok(json!({ "shortcut": next, "shortcutReady": true }))
}

#[cfg(windows)]
fn save_edge_mode(
    app: &AppHandle,
    settings: EdgePreference,
    geometry: Option<EdgeGeometry>,
) -> Result<Value, String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let store = store_of(app)?;
    let launcher = LauncherStore::new(&store);
    let state = app.state::<LauncherState>();
    let shortcut = state.shortcut();
    let release = settings.enabled && state.ready();
    if release {
        app.global_shortcut().unregister(shortcut.as_str()).map_err(|error| error.to_string())?;
        state.ready.store(false, Ordering::Release);
    }
    let lock = state.edge_save.lock().map_err(|error| error.to_string())?;
    let preference = launcher.edge_preference().with_settings(&settings, geometry);
    if let Err(error) = launcher.set_edge_preference(preference.clone()) {
        drop(lock);
        if release {
            if let Err(restore) = apply_shortcut(app, &shortcut) {
                return Err(format!("保存启动方式失败，原快捷键也未能恢复。{error} {restore}"));
            }
        }
        return Err(error);
    }
    apply_edge_preference(app, preference.clone());
    drop(lock);
    if !preference.enabled {
        register_saved_shortcut(app, &launcher);
    }
    let mut result = json!({
        "edge": preference,
        "shortcut": state.shortcut(),
        "shortcutReady": state.ready(),
    });
    edge::attach_displays(app, &mut result);
    Ok(result)
}

/// 录制期间仍注册当前热键，避免 Windows 将 Alt+Space 作为系统菜单键处理。
#[tauri::command]
pub fn launcher_capture(window: tauri::WebviewWindow, app: AppHandle, active: bool) -> Result<(), String> {
    ensure_launcher(&window)?;
    let state = app.state::<LauncherState>();
    state.capturing.store(active, Ordering::Relaxed);
    Ok(())
}

/// 显示启动器。`async`：首次调用会建启动器窗口，理由同 `tools_guide_open`。
#[tauri::command]
pub async fn launcher_show(app: AppHandle, open_settings: Option<bool>) -> Result<(), String> {
    show(&app, false, open_settings.unwrap_or(false))
}

#[tauri::command]
pub fn launcher_stop(window: crate::caller_window::CallerWindow, app: AppHandle, tool_id: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("无效的停止请求。".into());
    }
    super::process_host::stop(&app.state::<ToolsHost>(), &tool_id);
    Ok(())
}

// ── 快捷键 ───────────────────────────────────────────────────────────────

/// 把 `Alt+Space` / `Ctrl+Shift+K` 规整成插件认识的写法。
///
/// 只放行"至少一个修饰键 + 空格/字母/数字/F1–F24"。宽松解析会让
/// `Shift`（没有主键）这种东西被注册成一个谁也按不出来的热键，用户只会
/// 看到"快捷键设置成功"然后怎么按都没反应。
pub fn normalize_shortcut(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return Err("请输入有效的快捷键。".into());
    }
    let mut parts: Vec<&str> = trimmed.split('+').map(str::trim).filter(|item| !item.is_empty()).collect();
    let key = parts.pop().ok_or("请输入有效的快捷键。")?;
    let mut modifiers: Vec<&str> = Vec::new();
    for part in parts {
        let normalized = match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => "Ctrl",
            "alt" => "Alt",
            "shift" => "Shift",
            "command" | "cmd" | "commandorcontrol" => "CommandOrControl",
            _ => return Err("请使用 Alt、Ctrl 或 Shift 加空格、字母、数字或功能键，例如 Alt+Space。".into()),
        };
        if modifiers.contains(&normalized) {
            return Err("修饰键不能重复。".into());
        }
        modifiers.push(normalized);
    }
    if modifiers.is_empty() {
        return Err("请使用 Alt、Ctrl 或 Shift 加空格、字母、数字或功能键，例如 Alt+Space。".into());
    }
    let upper = key.to_ascii_uppercase();
    let key_ok = upper == "SPACE"
        || (upper.len() == 1 && upper.chars().all(|ch| ch.is_ascii_alphanumeric()))
        || (upper.starts_with('F') && upper[1..].parse::<u8>().is_ok_and(|number| (1..=24).contains(&number)));
    if !key_ok {
        return Err("主键只能是空格、字母、数字或 F1–F24。".into());
    }
    let main = if upper == "SPACE" { "Space".to_string() } else { upper };
    Ok(format!("{}+{main}", modifiers.join("+")))
}

/// 注册（或换一组）全局快捷键。注册不上要明确报错——"看起来保存成功、按下去
/// 没反应"是这个功能最常见的坏体验。
pub fn apply_shortcut(app: &AppHandle, value: &str) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let state = app.state::<LauncherState>();
    let previous = state.shortcut();
    if previous == value && state.ready() {
        return Ok(());
    }
    let shortcuts = app.global_shortcut();
    if shortcuts.register(value).is_err() {
        // 新键注册失败后，确认原键仍可用。
        let restored = shortcuts.is_registered(previous.as_str())
            || shortcuts.register(previous.as_str()).is_ok();
        state.ready.store(restored, Ordering::Relaxed);
        return Err(if restored {
            "这组键被其他程序占用了，原来的快捷键仍然生效。换一组，或先关掉占用它的程序。".into()
        } else {
            "这组键被其他程序占用了，原来的快捷键也未能恢复。请换一组快捷键。".into()
        });
    }
    if previous != value {
        let _ = shortcuts.unregister(previous.as_str());
    }
    state.ready.store(true, Ordering::Relaxed);
    Ok(())
}

/// 启动时注册。拿不到就依次试几个"离 Alt+Space 越近越好"的备选。
pub fn start(app: &AppHandle) {
    let store = match store_of(app) {
        Ok(store) => store,
        Err(error) => {
            eprintln!("[aaw-tools] 启动器读不到配置：{error}");
            return;
        }
    };
    let launcher = LauncherStore::new(&store);
    #[cfg(windows)]
    {
        let preference = launcher.edge_preference();
        if preference.enabled {
            apply_edge_preference(app, preference);
            return;
        }
    }
    register_saved_shortcut(app, &launcher);
}

fn register_saved_shortcut(app: &AppHandle, launcher: &LauncherStore) {
    let configured = normalize_shortcut(&launcher.shortcut()).unwrap_or_else(|_| "Alt+Space".into());
    {
        let state = app.state::<LauncherState>();
        if let Ok(mut slot) = state.shortcut.lock() {
            *slot = configured.clone();
        }
    }
    if apply_shortcut(app, &configured).is_ok() {
        return;
    }
    for candidate in ["Ctrl+Alt+Space", "Ctrl+Shift+Space", "Alt+Shift+Space"] {
        if candidate == configured {
            continue;
        }
        if apply_shortcut(app, candidate).is_ok() {
            let _ = launcher.set_shortcut(candidate);
            if let Ok(mut slot) = app.state::<LauncherState>().shortcut.lock() {
                *slot = candidate.to_string();
            }
            return;
        }
    }
    eprintln!("[aaw-tools] 所有唤起快捷键都被占用，启动器只能从工具中心打开。");
}

/// 全局快捷键被按下时做什么。
pub fn on_hotkey(app: &AppHandle) {
    let state = app.state::<LauncherState>();
    if state.is_edge_mode() {
        return;
    }
    // 录制中：把这一下回送给页面，不 toggle（toggle 会把窗口关掉）。
    if state.capturing.load(Ordering::Relaxed) {
        let value = state.shortcut();
        if let Some(window) = app
            .get_webview_window(LABEL)
            .filter(|window| window.is_focused().unwrap_or(false))
        {
            let _ = window.eval(format!(
                "window.__launcherShortcut && window.__launcherShortcut({})",
                serde_json::to_string(&value).unwrap_or_else(|_| "\"\"".into())
            ));
            return;
        }
    }
    if let Err(error) = show(app, true, false) {
        eprintln!("[aaw-tools] 显示启动器失败：{error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_the_shortcuts_the_ui_allows() {
        assert_eq!(normalize_shortcut("alt+space").unwrap(), "Alt+Space");
        assert_eq!(normalize_shortcut("Ctrl+Shift+K").unwrap(), "Ctrl+Shift+K");
        assert_eq!(normalize_shortcut(" Command + F12 ").unwrap(), "CommandOrControl+F12");
        // 页面上录出来的是 "Control+…"（KeyboardEvent 的写法），插件只认 "Ctrl"。
        // 少了这条映射，用户录完保存会得到"快捷键无效"。
        assert_eq!(normalize_shortcut("Control+Space").unwrap(), "Ctrl+Space");
    }

    #[test]
    fn rejects_shortcuts_that_would_never_fire() {
        for bad in ["", "Space", "Alt", "Alt+", "Alt+Shift", "Meta+A", "Alt+F25", "Alt+Enter"] {
            assert!(normalize_shortcut(bad).is_err(), "{bad} 不该通过");
        }
    }
}
