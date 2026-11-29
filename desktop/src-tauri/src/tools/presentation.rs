//! 工具页面的独立窗口适配。窗口策略从宿主配置读取，与工具清单及桥接无关。

use super::{catalog, ToolsHost};
use serde_json::Value;
use tauri::{AppHandle, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const WORKSHOP_SETTINGS: &str = "aaw-desktop.tools-workshop.v1";

fn wants_topmost(preferences: &Value) -> bool {
    let owner =
        catalog::owner_of(preferences).map_or_else(|| "guest".into(), |id| format!("user:{id}"));
    catalog::decode(preferences.get(WORKSHOP_SETTINGS))
        .and_then(|settings| {
            settings
                .get("topmostToolWindows")?
                .get(owner.as_str())?
                .as_bool()
        })
        .unwrap_or(false)
}

#[derive(Default)]
pub(super) struct Popup {
    always_on_top: bool,
}

impl Popup {
    pub(super) fn for_host(host: &ToolsHost) -> Self {
        let preferences = host.store().and_then(|store| store.preferences());
        Self {
            always_on_top: preferences.as_ref().is_ok_and(wants_topmost),
        }
    }

    pub(super) fn create(
        &self,
        app: &AppHandle,
        label: &str,
        name: &str,
        url: Url,
        script: &str,
    ) -> Result<WebviewWindow, String> {
        WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url))
            .title(format!("{name} · 工具"))
            .inner_size(880.0, 640.0)
            .min_inner_size(420.0, 320.0)
            .visible(false)
            .always_on_top(self.always_on_top)
            .initialization_script(script)
            .devtools(cfg!(debug_assertions))
            .build()
            .map_err(|error| format!("建窗口失败：{error}"))
    }

    pub(super) fn reveal(&self, window: &WebviewWindow) -> Result<(), String> {
        // 置顶是可选显示策略，系统不接受时仍允许使用普通窗口。
        window.set_always_on_top(self.always_on_top).ok();
        window
            .show()
            .map_err(|error| format!("显示工具失败：{error}"))?;
        window.set_focus().ok();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn uses_only_the_current_accounts_window_preference() {
        let mut preferences = json!({
            (WORKSHOP_SETTINGS): json!({"topmostToolWindows":{"user:alice":true,"guest":false}}).to_string()
        });
        assert!(!wants_topmost(&preferences));
        preferences["aaw-desktop.auth.v1"] = json!({"user":{"id":"alice"}});
        assert!(wants_topmost(&preferences));
        preferences["aaw-desktop.auth.v1"] = json!({"user":{"id":"bob"}});
        assert!(!wants_topmost(&preferences));
    }
}
