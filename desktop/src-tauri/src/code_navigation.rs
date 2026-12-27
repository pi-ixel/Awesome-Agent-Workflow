//! No webview can grant itself a root, session, or disk file list.
#[tauri::command]
pub async fn code_navigation(
    webview: tauri::Webview,
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if input["op"] == "available" {
        return Ok(serde_json::json!(
            cfg!(aaw_navigation) && webview.label() == "main"
        ));
    }
    #[cfg(aaw_navigation)]
    {
        crate::live_navigation::dispatch(webview, input).await
    }
    #[cfg(not(aaw_navigation))]
    {
        let _ = (webview, input);
        Err("代码导航未启用".into())
    }
}
