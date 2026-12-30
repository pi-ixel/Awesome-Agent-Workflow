fn main() {
    println!("cargo:rustc-check-cfg=cfg(aaw_navigation)");
    if std::env::var_os("CARGO_FEATURE_LOCAL_NAVIGATION").is_some() {
        println!("cargo:rustc-cfg=aaw_navigation");
    }
    println!("cargo:rerun-if-changed=tauri.conf.json");
    let config: serde_json::Value = serde_json::from_str(include_str!("tauri.conf.json"))
        .expect("invalid Desktop configuration");
    let version = config["version"].as_str().expect("missing Desktop version");
    assert!(!version.contains(['\r', '\n']));
    println!("cargo:rustc-env=AAW_DESKTOP_VERSION={version}");
    println!("cargo:rerun-if-env-changed=AAW_DESKTOP_UPDATE_PUBLIC_KEY");
    println!("cargo:rerun-if-env-changed=AAW_DESKTOP_UPDATE_SERVER");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=windows-app-manifest.xml");
    // 独立插件只给工具 WebView 开放动作命令，保留桌面其他应用命令的权限边界。
    let attributes = tauri_build::Attributes::new().plugin(
        "aaw-tool-runtime",
        tauri_build::InlinedPlugin::new().commands(&["tool_act"]),
    );
    #[cfg(windows)]
    let attributes = attributes.windows_attributes(
        tauri_build::WindowsAttributes::new()
            .app_manifest(include_str!("windows-app-manifest.xml")),
    );
    tauri_build::try_build(attributes).expect("生成工具运行时权限失败");
}
