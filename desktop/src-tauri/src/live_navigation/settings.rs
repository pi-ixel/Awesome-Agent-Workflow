use super::*;
use std::sync::atomic::AtomicU8;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

static FLAGS: AtomicU8 = AtomicU8::new(15);
static CHOICE: Mutex<()> = Mutex::new(());
fn bit(lang: Language) -> u8 {
    match lang {
        Language::Java => 1,
        Language::Web => 2,
        Language::Rust => 4,
    }
}
pub(super) fn enabled(lang: Language) -> bool {
    FLAGS.load(Ordering::Acquire) & bit(lang) != 0
}
pub(super) fn http() -> bool {
    FLAGS.load(Ordering::Acquire) & 11 == 11
}

pub(super) async fn dispatch(view: tauri::Webview, input: Value) -> Result<Value> {
    if view.try_state::<IsolatedData>().is_some() {
        return Err(STALE.into());
    }
    let app = view.app_handle().clone();
    let data = crate::storage_location::data_dir(&app)?;
    let local = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || apply(app, data, local, input))
        .await
        .map_err(|e| e.to_string())?
}
fn apply(app: tauri::AppHandle, data: PathBuf, local: PathBuf, input: Value) -> Result<Value> {
    let _choice = CHOICE.lock().map_err(|_| STALE)?;
    let op = input["action"].as_str().ok_or(STALE)?;
    let approved=op=="enable" && app.dialog().message(
            "默认将已保存文件的语义索引保存在本机私有目录，供重新打开项目时复用。索引可能包含类名、方法名、路径、接口 URL 和表达式。数据库未加密，不上传，不保存整份源码或未保存草稿。\n\n可随时在代码智能设置中关闭。"
        ).title("允许保存本地代码索引？").buttons(MessageDialogButtons::OkCancelCustom("允许保存".into(),"仅用内存".into())).blocking_show();
    let writer = crate::storage_preferences::WRITER
        .lock()
        .map_err(|_| STALE)?;
    if lifecycle::closing() || crate::storage_location::data_dir(&app)? != data {
        return Err(STALE.into());
    }
    let scope = active().filter(|s| s.data == data && s.verify().is_ok());
    let mut reset = false;
    match op {
        "enable" | "disable" => {
            let home = private::home(&data, &local, approved);
            lifecycle::policy(&data, home.as_deref(), approved);
            reset = true;
        }
        "flags" => {
            let mask = input["mask"].as_u64().filter(|n| *n < 16).ok_or(STALE)? as u8;
            reset = FLAGS.swap(mask, Ordering::AcqRel) != mask;
        }
        "clear" => {
            let s = scope
                .as_ref()
                .filter(|s| input["session"] == s.ticket)
                .ok_or(STALE)?;
            lifecycle::forget(&data, &s.project);
            reset = true;
        }
        "status" => {}
        _ => return Err(STALE.into()),
    }
    let allowed = lifecycle::permitted(&data);
    drop(writer);

    let mut loaded = 0u8;
    let mut stats: Option<(u64, u64, u64)> = None;
    let mut files = 0;
    let mut parses = None;
    if let Some(s) = scope {
        if reset {
            // Revoke independent editor reads before waiting on the analyzer lock.
            s.fence_reads();
            let mut c = s.cache.lock().map_err(|_| STALE)?;
            if op == "clear" || op == "disable" || op == "enable" && !allowed {
                if let Some((d, _)) = &c.domain {
                    d.revoke().map_err(|_| "已停止复用，旧索引清理未完成")?
                }
            }
            *c = Cache::default();
            drop(c);
            s.invalidate();
        }
        s.verify()?;
        let c = s.cache.lock().map_err(|_| STALE)?;
        for (lang, _) in &c.workers {
            loaded |= bit(*lang)
        }
        files = c.disk.len();
        #[cfg(windows)]
        if let Some((d, _)) = &c.domain {
            stats = d.stats().ok()
        }
        if let Some((d, _)) = &c.domain {
            parses = Some(d.parses())
        }
        if !active().is_some_and(|a| Arc::ptr_eq(&a, &s)) {
            return Err(STALE.into());
        }
    }
    Ok(
        json!({"allowed":allowed,"quotaFailed":lifecycle::quota_failed(),"mask":FLAGS.load(Ordering::Acquire),"loaded":loaded,"files":files,"stats":stats,"parses":parses,"treeBytes":memory::tree_pws(),"used":BUDGET.get().map_or(0,|b|b.in_use()),"supported":cfg!(windows)&&local==data}),
    )
}
