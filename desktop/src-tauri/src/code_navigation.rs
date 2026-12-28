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
        let rt=std::time::Instant::now();
        let op=input["op"].as_str().unwrap_or("").to_owned();
        let action=input["request"]["action"]["op"].as_str().unwrap_or("").to_owned();
        let result=crate::live_navigation::dispatch(webview,input).await;
        if op.starts_with("editor")||op=="sync" { eprintln!("RS total={op} {action} {}",rt.elapsed().as_micros()); }
        result
    }
    #[cfg(not(aaw_navigation))]
    {
        let _ = (webview, input);
        Err("代码导航未启用".into())
    }
}
