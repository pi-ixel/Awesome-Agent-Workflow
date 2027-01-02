//! 彻底删除 Agent 会话的命令入口：按 Agent 分派到各自的删除实现，共用 `guard` 里的文件系统防护。

mod codeagent;
mod codex;
mod guard;

use std::time::Instant;
use tauri::Manager;

/// 支持彻底删除的 Agent。
#[derive(Clone, Copy)]
enum Target {
    CodeAgent,
    Codex,
}

impl Target {
    fn of(agent_id: &str) -> Option<Self> {
        match agent_id {
            "codeagent" => Some(Self::CodeAgent),
            "codex" => Some(Self::Codex),
            _ => None,
        }
    }

    fn agent_id(self) -> &'static str {
        match self {
            Self::CodeAgent => "codeagent",
            Self::Codex => "codex",
        }
    }
}

#[tauri::command]
pub async fn agent_delete_session(
    app: tauri::AppHandle,
    agent_id: String,
    session_id: String,
    cwd: String,
) -> Result<(), String> {
    let target = Target::of(&agent_id).ok_or("此 Agent 不支持彻底删除会话")?;
    #[cfg(feature = "migration-smoke")]
    let home = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("fixture-home");
    #[cfg(not(feature = "migration-smoke"))]
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let data = crate::storage_location::data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let result = match target {
            Target::Codex => {
                let owner =
                    crate::session_layout::SessionIdentity::new("codex", &cwd, Some(&session_id))
                        .ok_or_else(|| "无效的 Codex 会话身份".to_string())?;
                let _lock = crate::session_metadata::source_lock(&data, &owner)?;
                codex::delete(
                    &crate::external_sessions::codex_home(&home),
                    &session_id,
                    &cwd,
                )
            }
            Target::CodeAgent => {
                let _lock = crate::session_metadata::acp_deletion_lock(&data, &session_id, &cwd)?;
                codeagent::delete(
                    &home,
                    &data.join("runtime/session-deletions"),
                    &session_id,
                    &cwd,
                )
            }
        };
        crate::diagnostics::log(
            if result.is_ok() { "info" } else { "warn" },
            "session-delete",
            "会话文件删除结束",
            serde_json::json!({
                "agent": target.agent_id(),
                "succeeded": result.is_ok(),
                "durationMs": started.elapsed().as_millis(),
            }),
        );
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
