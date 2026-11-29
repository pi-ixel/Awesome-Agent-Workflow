# 工具兼容性原始包

这些 ZIP 来自先前教程导出和 Windows 实机验收，保留原始字节。更新宿主时，在隔离工具库中从工具中心导入，打开执行一次实际操作，写入工具存储，再重启并通过启动器重新打开。

| 原始 ZIP | 来源 | 基线结果 |
| --- | --- | --- |
| text-counter-1.0.0-source.zip | 旧版教程导出 | 文本 `one two` 返回 7 个字符、2 个词，重启后存储值保持 |
| runtime-restart-standalone-1.0.0.zip | 11 月 24 日实机验收 | 缺省契约单页，导入和重启后能打开、访问原存储 |
| runtime-restart-bundled-1.0.0.zip | 11 月 24 日实机验收 | 带 `app.js` 的打包页，导入和重启后能打开、访问原存储 |
| full-process-echo-1.0.0.zip | 11 月 24 日实机验收 | Windows 进程工具，动作回显 17，重启后存储值保持 |
| word-badge-1.0.0-source.zip | 旧版教程导出 | 工具源码及依赖保持原样。基线因旧 preload 被拒绝，目标是原包直接导入并返回标题大小写结果 |

基线以 `a68f0cfd` 的开发工作区和隔离 Windows WebView2 宿主复验。进程包内的 `bin/sample.exe` 是该轮验收生成的 Windows 回显进程。
