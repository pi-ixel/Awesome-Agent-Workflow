//! 个人工具使用 Agent 的原生身份与请求转发。会话由主窗口的项目服务持有。

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::Duration;
use tauri::{AppHandle, Emitter, EventTarget, Manager};

use super::{ToolsHost, manifest::ToolManifest};

const REQUEST_EVENT: &str = "aaw://tool-agent-request";
const DETACH_EVENT: &str = "aaw://tool-agent-detach";

struct Pending {
    instance: String,
    sender: mpsc::SyncSender<Result<Value, String>>,
}

#[derive(Default)]
pub(super) struct Bridge {
    pending: Mutex<HashMap<String, Pending>>,
}

pub(super) struct Caller {
    app: AppHandle,
    instance: String,
    tool_id: String,
    owner: Result<String, String>,
    open_gate: Mutex<()>,
    active: AtomicBool,
}

impl Caller {
    pub(super) fn for_tool(
        app: &AppHandle,
        host: &ToolsHost,
        manifest: &ToolManifest,
    ) -> Option<Self> {
        if !manifest
            .requires
            .as_ref()
            .is_some_and(|decl| decl.capabilities.iter().any(|name| name == "agent"))
        {
            return None;
        }
        Some(Self {
            app: app.clone(),
            instance: uuid::Uuid::new_v4().to_string(),
            tool_id: manifest.id.clone(),
            owner: host.store().and_then(|store| store.user_id()),
            open_gate: Mutex::new(()),
            active: AtomicBool::new(true),
        })
    }

    pub(super) fn call(
        &self,
        host: &ToolsHost,
        operation: &str,
        args: Value,
    ) -> Result<Value, String> {
        if !matches!(
            operation,
            "create" | "resume" | "send" | "events" | "cancel" | "close" | "show"
        ) {
            return Err("未知的 Agent 操作。".into());
        }
        let owner = self.owner.as_ref().map_err(Clone::clone)?;
        let mut workspace = None;
        let mut opening = None;
        if matches!(operation, "create" | "resume") {
            opening = Some(
                self.open_gate
                    .try_lock()
                    .map_err(|_| "工具正在打开或恢复 Agent 会话，请稍后重试。")?,
            );
            let store = host.store()?;
            if store.user_id()? != *owner || !self.active.load(Ordering::Acquire) {
                return Err("工具运行已结束或当前账号已变化。".into());
            }
            if self.app.get_webview_window("main").is_none() {
                return Err("AAW 主窗口不可用。".into());
            }
            let dir = store
                .tool_data_root()?
                .join("agent-workspaces")
                .join(format!("{:x}", Sha256::digest(owner.as_bytes())))
                .join(&self.tool_id);
            std::fs::create_dir_all(&dir)
                .map_err(|error| format!("创建 Agent 工作目录失败：{error}"))?;
            workspace = Some(dir);
        }

        let id = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = mpsc::sync_channel(1);
        {
            let mut pending = host
                .agent
                .pending
                .lock()
                .map_err(|error| error.to_string())?;
            if !self.active.load(Ordering::Acquire) {
                return Err("工具运行已结束。".into());
            }
            pending.insert(
                id.clone(),
                Pending {
                    instance: self.instance.clone(),
                    sender,
                },
            );
            if let Err(error) = self.app.emit_to(EventTarget::webview("main"), REQUEST_EVENT, json!({
                "requestId": id, "instance": self.instance, "owner": owner, "toolId": self.tool_id,
                "operation": operation, "args": args, "workspace": workspace,
            })) {
                pending.remove(&id);
                return Err(format!("连接 AAW Agent 服务失败：{error}"));
            }
        }
        let result = receiver.recv_timeout(Duration::from_secs(60));
        if let Ok(mut pending) = host.agent.pending.lock() {
            pending.remove(&id);
        }
        drop(opening);
        let value = result.map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => "AAW Agent 服务等待超时。".to_string(),
            mpsc::RecvTimeoutError::Disconnected => "工具运行已结束。".to_string(),
        })??;
        if operation == "show" {
            if let Some(main) = self.app.get_webview_window("main") {
                let _ = main.show();
                let _ = main.set_focus();
            }
        }
        Ok(value)
    }

    pub(super) fn detach(&self) {
        if !self.active.swap(false, Ordering::AcqRel) {
            return;
        }
        let host = self.app.state::<ToolsHost>();
        if let Ok(mut pending) = host.agent.pending.lock() {
            pending.retain(|_, request| request.instance != self.instance);
        }
        let _ = self
            .app
            .emit_to(EventTarget::webview("main"), DETACH_EVENT, &self.instance);
    }
}

#[tauri::command]
pub fn tools_agent_reply(
    window: tauri::Webview,
    host: tauri::State<'_, ToolsHost>,
    request_id: String,
    value: Value,
    error: Option<String>,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("只有 AAW 主窗口可以应答工具 Agent 请求。".into());
    }
    let pending = host
        .agent
        .pending
        .lock()
        .map_err(|error| error.to_string())?
        .remove(&request_id);
    Ok(pending.is_some_and(|request| request.sender.send(error.map_or(Ok(value), Err)).is_ok()))
}
