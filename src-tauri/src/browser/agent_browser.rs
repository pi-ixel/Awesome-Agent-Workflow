//! 封装 `vercel-labs/agent-browser` sidecar，通过标准 CDP + `--pin-tab` 执行浏览器自动化。
//!
//! 职责单一：
//! - 发现并调用内置 `agent-browser` 二进制（零 Node 运行时、零内置浏览器内核）；
//! - 按 `aaw-<pid>` 隔离 daemon namespace；
//! - 将每个 AAW `(session_id, tab_id)` 按精确 `cdp_target_id` 绑定到独立的 `agent-browser` session
//!   并开启 `--pin-tab`，确保多会话/多标签零串台、关页后返回 `tab_gone` 而非越界操作其他标签。

use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};
use tokio::process::Command;

#[cfg(windows)]
mod process;

#[cfg(windows)]
pub(crate) use process::shutdown;

static PINNED_TARGETS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

// 同一 daemon 只有一个当前标签。切换目标和执行命令必须成对完成。
pub(super) async fn lock_target(
    session_id: &str,
) -> Result<tokio::sync::OwnedMutexGuard<()>, String> {
    type Locks = HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>;
    static LOCKS: OnceLock<Mutex<Locks>> = OnceLock::new();
    let lock = {
        let mut locks = LOCKS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "BROWSER_LOCK_FAILED")?;
        locks.retain(|_, weak| weak.strong_count() > 0);
        let slot = locks.entry(session_key(session_id)).or_default();
        slot.upgrade().unwrap_or_else(|| {
            let lock = std::sync::Arc::new(tokio::sync::Mutex::new(()));
            *slot = std::sync::Arc::downgrade(&lock);
            lock
        })
    };
    Ok(lock.lock_owned().await)
}

fn pinned_targets() -> &'static Mutex<HashMap<String, String>> {
    PINNED_TARGETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn namespace() -> String {
    format!("aaw-{}", std::process::id())
}

/// 将任意 session_id 归一化为 `agent-browser --session` 允许的字符集（字母/数字/-/_）。
pub(crate) fn session_key(session_id: &str) -> String {
    let mut out = String::from("s-");
    for ch in session_id.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.len() > 64 {
        out.truncate(64);
    }
    out
}

pub(crate) fn binary_name() -> &'static str {
    if cfg!(windows) {
        "agent-browser.exe"
    } else {
        "agent-browser"
    }
}

/// 定位 `agent-browser` 可执行文件：
/// 1. `AGENT_BROWSER_BIN` 环境变量显式指定；
/// 2. Tauri 打包资源目录 `<resource_dir>/agent-browser/agent-browser(.exe)`；
/// 3. 开发工作区 `<manifest_dir>/../services/agent-browser/dist/agent-browser(.exe)`；
/// 4. 系统 PATH 中的 `agent-browser`。
pub(crate) fn resolve_binary(app: Option<&AppHandle>) -> Result<PathBuf, String> {
    if let Ok(explicit) = std::env::var("AGENT_BROWSER_BIN") {
        let path = PathBuf::from(explicit.trim());
        if path.is_file() {
            return Ok(path);
        }
    }
    let name = binary_name();
    if let Some(app) = app
        && let Ok(res_dir) = app.path().resource_dir()
    {
        let bundled = res_dir.join("agent-browser").join(name);
        if bundled.is_file() {
            return Ok(bundled);
        }
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for candidate in [
            dir.join("agent-browser").join(name),
            dir.join("resources").join("agent-browser").join(name),
        ] {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    let dev_dist = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../services/agent-browser/dist")
        .join(name);
    if dev_dist.is_file() {
        return Ok(dev_dist);
    }
    Ok(PathBuf::from(name))
}

/// 执行一次 `agent-browser` 命令并解析 `--json` 返回的 `data` 字段。
pub(crate) async fn run_json(
    app: Option<&AppHandle>,
    session_id: &str,
    cdp_port: Option<u16>,
    extra_global_args: &[String],
    command_args: &[String],
) -> Result<Value, String> {
    let bin = resolve_binary(app)?;
    let skey = session_key(session_id);
    let mut cmd = Command::new(&bin);
    cmd.arg("--namespace")
        .arg(namespace())
        .arg("--session")
        .arg(&skey)
        .arg("--json");
    if let Some(port) = cdp_port
        && port > 0
    {
        cmd.arg("--cdp").arg(port.to_string());
    }
    for arg in extra_global_args {
        cmd.arg(arg);
    }
    for arg in command_args {
        cmd.arg(arg);
    }

    #[cfg(windows)]
    let output = process::output(cmd);
    #[cfg(not(windows))]
    let output = cmd.output();
    let output = tokio::time::timeout(std::time::Duration::from_secs(30), output)
        .await
        .map_err(|_| "AGENT_BROWSER_TIMEOUT".to_owned())?
        .map_err(|error| format!("AGENT_BROWSER_EXEC_FAILED: {error}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();

    if let Ok(parsed) = serde_json::from_str::<Value>(&stdout) {
        if parsed.get("success").and_then(Value::as_bool) == Some(true) {
            let mut data = parsed.get("data").cloned().unwrap_or(Value::Null);
            if let Some(obj) = data.as_object_mut() {
                obj.remove("lifecycle");
            }
            return Ok(data);
        }
        let code = parsed
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("AGENT_BROWSER_ERROR");
        let message = parsed
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("agent-browser command failed");
        return Err(format!("{code}: {message}"));
    }

    if output.status.success() {
        return Ok(Value::String(stdout));
    }

    let detail = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("exit status {}", output.status)
    };
    Err(format!("AGENT_BROWSER_ERROR: {detail}"))
}

/// 确保 `session_id` 对应的 `agent-browser` daemon 已通过 `--pin-tab` 精确锁定到 `target_id`。
///
/// 实现要点（经 POC 实测验证）：
/// 1. 同一 WebView2 `sites-v1` 进程组的所有标签共用同一个 `cdp_port`；
/// 2. 直接传 `ws://.../devtools/page/<targetId>` 会回退默认 tab，因此必须先 `tab list --json`
///    按精确 `targetId` 查出对应的 `tabId`（如 `t1`/`t2`），再执行 `--pin-tab tab <tabId>`；
/// 3. 绑定成功后缓存 `session_key -> target_id`，后续命令跳过重复切 tab；若遇到 `tab_gone`
///    调用方会自动清缓存并重绑一次。
pub(crate) async fn ensure_pinned_target(
    app: Option<&AppHandle>,
    session_id: &str,
    cdp_port: u16,
    target_id: &str,
) -> Result<(), String> {
    if cdp_port == 0 || target_id.is_empty() {
        return Err("BROWSER_CDP_TARGET_UNAVAILABLE".into());
    }
    let skey = session_key(session_id);
    if let Ok(guard) = pinned_targets().lock()
        && guard.get(&skey).map(String::as_str) == Some(target_id)
    {
        return Ok(());
    }

    let list = run_json(
        app,
        session_id,
        Some(cdp_port),
        &[],
        &["tab".into(), "list".into()],
    )
    .await?;

    let tab_id = list
        .get("tabs")
        .and_then(Value::as_array)
        .and_then(|tabs| {
            tabs.iter().find_map(|entry| {
                let matched = entry
                    .get("targetId")
                    .and_then(Value::as_str)
                    .is_some_and(|id| id.eq_ignore_ascii_case(target_id));
                if matched {
                    entry.get("tabId").and_then(Value::as_str).map(str::to_owned)
                } else {
                    None
                }
            })
        })
        .ok_or_else(|| format!("TAB_TARGET_NOT_FOUND: {target_id}"))?;

    run_json(
        app,
        session_id,
        Some(cdp_port),
        &["--pin-tab".into()],
        &["tab".into(), tab_id],
    )
    .await?;

    if let Ok(mut guard) = pinned_targets().lock() {
        guard.insert(skey, target_id.to_owned());
    }
    Ok(())
}

/// 在已精确锁定到 `target_id` 的会话上执行 `agent-browser` 命令；
/// 若缓存失效（如发生重载/恢复导致 `tab_gone`），自动清缓存并重绑重试一次。
pub(crate) async fn exec_on_target(
    app: Option<&AppHandle>,
    session_id: &str,
    cdp_port: u16,
    target_id: &str,
    extra_global_args: &[String],
    command_args: &[String],
) -> Result<Value, String> {
    ensure_pinned_target(app, session_id, cdp_port, target_id).await?;
    match run_json(app, session_id, None, extra_global_args, command_args).await {
        Ok(value) => Ok(value),
        Err(err) if err.contains("tab_gone") || err.contains("TARGET_CLOSED") => {
            invalidate_pin(session_id);
            // 点击或按键可能已经触发业务逻辑，不能重放。
            if matches!(
                command_args.first().map(String::as_str),
                Some("click" | "press")
            ) {
                return Err(err);
            }
            ensure_pinned_target(app, session_id, cdp_port, target_id).await?;
            run_json(app, session_id, None, extra_global_args, command_args).await
        }
        Err(err) => Err(err),
    }
}

pub(crate) fn invalidate_pin(session_id: &str) {
    let skey = session_key(session_id);
    if let Ok(mut guard) = pinned_targets().lock() {
        guard.remove(&skey);
    }
}

/// 关闭某个会话对应的 `agent-browser` 后台 daemon（不会关闭托管的 WebView2）。
pub(crate) async fn close_session(app: Option<&AppHandle>, session_id: &str) {
    invalidate_pin(session_id);
    let _ = run_json(app, session_id, None, &[], &["close".into()]).await;
}

/// 标准化选择器：把历史 `ref:0` / `e1` / `@e1` 统一兼容为 `agent-browser` 接受的格式。
pub(crate) fn normalize_selector(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("ref:") {
        let rest = rest.trim();
        if rest.starts_with('@') {
            return rest.to_owned();
        }
        if rest.starts_with('e') && rest[1..].chars().all(|c| c.is_ascii_digit()) {
            return format!("@{rest}");
        }
        return format!("@e{rest}");
    }
    if trimmed.starts_with('e')
        && trimmed.len() > 1
        && trimmed[1..].chars().all(|c| c.is_ascii_digit())
    {
        return format!("@{trimmed}");
    }
    if let Some(css) = trimmed.strip_prefix("css:") {
        return css.trim().to_owned();
    }
    trimmed.to_owned()
}

/// 若脚本包含顶层 `return` 或 `await`（或分号语句块）且本身不是 IIFE/函数调用，
/// 自动包裹为 `(async () => { ... })()`，避免触发 `SyntaxError: Illegal return statement`。
pub(crate) fn wrap_eval_script(script: &str) -> String {
    let trimmed = script.trim();
    if trimmed.is_empty() {
        return trimmed.to_owned();
    }
    let looks_wrapped = (trimmed.starts_with("(()")
        || trimmed.starts_with("(function")
        || trimmed.starts_with("(async"))
        && trimmed.ends_with("()");
    if looks_wrapped {
        return trimmed.to_owned();
    }
    let has_return = trimmed.contains("return ")
        || trimmed.contains("return;")
        || trimmed.contains("return\n")
        || trimmed.contains("return(")
        || trimmed.contains("return{")
        || trimmed.contains("return[");
    let has_await = trimmed.contains("await ");
    if has_return || has_await {
        format!("(async () => {{\n{trimmed}\n}})()")
    } else {
        trimmed.to_owned()
    }
}
