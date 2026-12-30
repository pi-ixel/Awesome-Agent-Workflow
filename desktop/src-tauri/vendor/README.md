# Windows 最小化恢复补丁

正式构建通过 Cargo 使用本目录中的 `tauri-runtime-wry 2.13.0`，保留上游许可证。上游 crate SHA256 为 `34a8d0c102664aaec2d2bfc4e8c4375e253a4192f574bb4352517c152643c6a8`。

补丁在 Windows 原生窗口最小化时保留 WebView 视口，避免把图标尺寸（实测 144×19）传给 WebView。窗口恢复时仍按实际客户区尺寸更新。通过 `node scripts/test-update-command-ipc.mjs --isolated-layout-restore` 逐帧验证三轮最小化与恢复。

站点和登录窗口由 Tauri 2.13 的 `profile_identifier` 指定 WebView2 Profile。

WebView2 会将 Tauri 路径插件的初始化脚本传给 PPTX 等跨源子框架。路径插件只在内部桥接已准备好的文档中初始化。原生 Desktop 的 PPTX 打开、关闭重开与拖动验收检查期间没有运行时异常。
