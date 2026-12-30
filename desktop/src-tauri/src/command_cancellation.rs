//! 可取消的短命令沿用原有执行器；取消只认主窗口持有的随机操作标识。
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};
type Entry = (Arc<AtomicBool>, bool, std::time::Instant);
fn operations() -> &'static Mutex<HashMap<String, Entry>> {
    static MAP: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}
fn validate(id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| "无效的命令标识".into())
}
struct Operation {
    id: String,
    cancelled: Arc<AtomicBool>,
}
impl Operation {
    fn start(id: String) -> Result<Self, String> {
        validate(&id)?;
        let mut map = operations().lock().map_err(|e| e.to_string())?;
        map.retain(|_, entry| entry.1 || entry.2.elapsed().as_secs() < 60);
        if map.len() >= 64 && !map.contains_key(&id) {
            return Err("运行中的命令过多".into());
        }
        let entry = map.entry(id.clone()).or_insert_with(|| {
            (
                Arc::new(AtomicBool::new(false)),
                false,
                std::time::Instant::now(),
            )
        });
        if entry.1 {
            return Err("命令标识已使用".into());
        }
        entry.1 = true;
        Ok(Self {
            id,
            cancelled: entry.0.clone(),
        })
    }
}
impl Drop for Operation {
    fn drop(&mut self) {
        if let Ok(mut map) = operations().lock() {
            map.remove(&self.id);
        }
    }
}
fn cancel(id: String) -> Result<(), String> {
    validate(&id)?;
    let mut map = operations().lock().map_err(|e| e.to_string())?;
    map.retain(|_, entry| entry.1 || entry.2.elapsed().as_secs() < 60);
    if map.len() >= 64 && !map.contains_key(&id) {
        return Err("命令过多".into());
    }
    map.entry(id)
        .or_insert_with(|| {
            (
                Arc::new(AtomicBool::new(false)),
                false,
                std::time::Instant::now(),
            )
        })
        .0
        .store(true, Ordering::SeqCst);
    Ok(())
}
#[tauri::command]
pub fn cancel_command(webview: tauri::Webview, operation_id: String) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以取消命令".into());
    }
    cancel(operation_id)
}
#[tauri::command]
pub async fn run_cancellable_command(
    webview: tauri::Webview,
    operation_id: String,
    program: String,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<crate::commands::CliRunResult, String> {
    if webview.label() != "main" {
        return Err("只有主窗口可以执行可取消命令".into());
    }
    let operation = Operation::start(operation_id)?;
    crate::commands::run_command_with_cancel(
        program,
        args,
        cwd,
        timeout_ms,
        Some(operation.cancelled.clone()),
    )
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cancels_before_launch_and_during_execution() {
        let id = uuid::Uuid::new_v4().to_string();
        cancel(id.clone()).unwrap();
        let token = Operation::start(id).unwrap();
        let result = crate::commands::run_command_with_cancel(
            "must-not-launch".into(),
            vec![],
            None,
            Some(10000),
            Some(token.cancelled.clone()),
        )
        .await
        .unwrap();
        assert_eq!(result.failure.as_deref(), Some("cancelled"));
        let id = uuid::Uuid::new_v4().to_string();
        let token = Operation::start(id.clone()).unwrap();
        #[cfg(windows)]
        let (program, args) = (
            "cmd".to_owned(),
            vec!["/c".into(), "ping -n 30 127.0.0.1 > nul".into()],
        );
        #[cfg(not(windows))]
        let (program, args) = ("sleep".to_owned(), vec!["30".into()]);
        let operation = tokio::spawn(async move {
            crate::commands::run_command_with_cancel(
                program,
                args,
                None,
                Some(60000),
                Some(token.cancelled.clone()),
            )
            .await
        });
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        cancel(id).unwrap();
        let result = operation.await.unwrap().unwrap();
        assert_eq!(result.failure.as_deref(), Some("cancelled"));
        assert!(result.duration_ms < 10000);
    }
}
