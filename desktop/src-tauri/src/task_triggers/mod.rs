//! 事件任务的监听（docs/features/automatic-tasks.md）。
//!
//! 这里只管“发生了什么”：按来源监听、去重、落盘。要不要启动 Agent、怎么启动由前端的
//! 定时任务插件决定，它领走事件并回报处理完毕。
mod engine;
mod inbox;
mod mailbox;
mod source;
mod store;

use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State, Webview};
use tokio::sync::OnceCell;

use engine::{Engine, LogLine, Signal, Status, Tasks, Watch};
use source::Source;
use store::{PendingEvent, Row, Store};

const STATUS_EVENT: &str = "aaw://task-trigger-status";
const EVENTS_EVENT: &str = "aaw://task-trigger-events";

#[derive(Default)]
pub struct TriggerHost {
    engine: OnceCell<Arc<Engine>>,
    tasks: Tasks,
}

fn directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage_location::data_dir(app)?.join("task-triggers"))
}

impl TriggerHost {
    /// 用到才打开；没有事件任务的人不多一个数据库。
    async fn engine(&self, webview: &Webview) -> Result<&Arc<Engine>, String> {
        use tauri::Manager;
        if webview.label() != "main" {
            return Err("只有主窗口可以管理事件任务".into());
        }
        let app = webview.app_handle().clone();
        self.engine
            .get_or_try_init(|| async move {
                let root = directory(&app)?;
                Ok(Engine::new(
                    Store::open(&root.join("events.sqlite"))?,
                    root.join("scripts"),
                    inbox::root().map_err(|error| error.to_string())?,
                    move |signal| {
                        let _ = match signal {
                            Signal::Status(status) => app.emit_to("main", STATUS_EVENT, status),
                            Signal::Events => app.emit_to("main", EVENTS_EVENT, ()),
                        };
                    },
                    |value| {
                        crate::tools::native::unprotect(value).map(|plain| String::from_utf8_lossy(&plain).into_owned())
                    },
                ))
            })
            .await
    }
}

/// 任务 id 会用作文件名。
fn check_id(id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(id).map(|_| ()).map_err(|_| "任务标识无效".into())
}

#[tauri::command]
pub async fn task_triggers_sync(
    webview: Webview,
    host: State<'_, TriggerHost>,
    watches: Vec<Watch>,
) -> Result<Vec<Status>, String> {
    for watch in &watches {
        check_id(&watch.task_id)?;
    }
    let engine = host.engine(&webview).await?;
    host.tasks.sync(engine, watches)?;
    Ok(engine.statuses())
}

#[tauri::command]
pub async fn task_trigger_check(webview: Webview, host: State<'_, TriggerHost>, task_id: String) -> Result<bool, String> {
    host.engine(&webview).await?;
    Ok(host.tasks.wake(&task_id))
}

/// 按填的内容真实读一次，不记录也不触发。
#[tauri::command]
pub async fn task_trigger_try(
    webview: Webview,
    host: State<'_, TriggerHost>,
    task_id: Option<String>,
    source: Source,
    cwd: String,
    header: Option<String>,
) -> Result<Vec<Row>, String> {
    let engine = host.engine(&webview).await?;
    let header = match (header, &task_id) {
        (Some(header), _) => Some(header),
        (None, Some(id)) => engine.header(id)?,
        (None, None) => None,
    };
    // 用临时标识，不覆盖正在运行的脚本文件。
    let id = format!("try-{}", uuid::Uuid::new_v4());
    let result = engine.read(&id, &source, &cwd, header.as_deref()).await;
    if matches!(source, Source::Script { .. }) {
        let _ = std::fs::remove_file(directory(tauri::Manager::app_handle(&webview))?.join(format!("scripts/{id}.ps1")));
    }
    Ok(result?.into_iter().map(|item| Row { id: item.id, title: item.title, is_event: false }).collect())
}

#[derive(Serialize)]
pub struct TriggerView {
    rows: Vec<Row>,
    log: Vec<LogLine>,
}

#[tauri::command]
pub async fn task_trigger_view(webview: Webview, host: State<'_, TriggerHost>, task_id: String) -> Result<TriggerView, String> {
    let (rows, log) = host.engine(&webview).await?.view(&task_id)?;
    Ok(TriggerView { rows, log })
}

#[tauri::command]
pub async fn task_trigger_pending(webview: Webview, host: State<'_, TriggerHost>) -> Result<Vec<PendingEvent>, String> {
    host.engine(&webview).await?.store().pending()
}

#[tauri::command]
pub async fn task_trigger_finish(webview: Webview, host: State<'_, TriggerHost>, seqs: Vec<i64>) -> Result<(), String> {
    host.engine(&webview).await?.store().finish(&seqs)
}

#[tauri::command]
pub async fn task_trigger_discard(webview: Webview, host: State<'_, TriggerHost>, task_id: String) -> Result<(), String> {
    host.engine(&webview).await?.store().discard(&task_id)
}

/// 请求头用系统加密保存，之后只在这里使用，不再交回界面。
#[tauri::command]
pub async fn task_trigger_set_header(
    webview: Webview,
    host: State<'_, TriggerHost>,
    task_id: String,
    header: Option<String>,
) -> Result<(), String> {
    check_id(&task_id)?;
    let value = header.map(|header| crate::tools::native::protect(header.as_bytes())).transpose()?;
    host.engine(&webview).await?.store().set_secret(&task_id, value.as_deref())
}

#[tauri::command]
pub async fn task_trigger_forget(webview: Webview, host: State<'_, TriggerHost>, task_id: String) -> Result<(), String> {
    check_id(&task_id)?;
    host.engine(&webview).await?.store().forget(&task_id)?;
    let root = directory(tauri::Manager::app_handle(&webview))?;
    let _ = std::fs::remove_file(root.join(format!("scripts/{task_id}.ps1")));
    let _ = std::fs::remove_dir_all(root.join("drafts").join(&task_id));
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptDraft {
    folder: String,
    script: String,
}

/// AI 编写脚本用的目录。它只改这里的草稿；正在运行的脚本要用户保存并启用才会换。
#[tauri::command]
pub async fn task_trigger_draft(app: AppHandle, task_id: String, script: Option<String>) -> Result<ScriptDraft, String> {
    check_id(&task_id)?;
    let folder = directory(&app)?.join("drafts").join(&task_id);
    let file = folder.join("listen.ps1");
    if let Some(script) = script {
        std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        std::fs::write(&file, format!("\u{feff}{script}")).map_err(|error| error.to_string())?;
    }
    let script = match std::fs::read(&file) {
        Ok(bytes) => mailbox::decode(&bytes).trim_start_matches('\u{feff}').to_owned(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error.to_string()),
    };
    Ok(ScriptDraft { folder: crate::panel_files::display_path(&folder), script })
}

/// 给外部程序用的命令：安装时已加进 PATH 就是 `aaw`，否则给出完整路径。
#[tauri::command]
pub fn task_trigger_program() -> Result<String, String> {
    let folder = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(PathBuf::from))
        .ok_or("找不到程序所在的文件夹")?;
    let name = format!("aaw{}", std::env::consts::EXE_SUFFIX);
    // 安装版放在单独的 bin 里，PATH 上只多出 aaw；开发版和主程序放在一起。
    let bin = folder.join("bin");
    let program = [bin.join(&name), folder.join(&name)].into_iter().find(|path| path.is_file());
    Ok(match program {
        Some(path) if !crate::command_path::is_listed(path.parent().unwrap_or(&bin)) => {
            format!("\"{}\"", crate::panel_files::display_path(&path))
        }
        _ => "aaw".into(),
    })
}
