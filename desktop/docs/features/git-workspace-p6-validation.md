# Git 工作区 P6 验收记录

## 测量方法

Windows 同机，Desktop debug 原生 WebView2，使用独立用户数据和临时仓库。基线加载 a866985d5 的 Git 前端，候选加载 P6 前端，两者使用相同的 P6 Rust 宿主。每个版本各一次，受编译、系统负载和启动后台任务影响。原生窗口未登录企业账号，工作流服务未构建。下表不能推断正式包相对主线的开销。

| 观测项 | P5 前端 | P6 前端 |
|---|---:|---:|
| 约 25 秒后进程树私有内存，第二次采样 | 613.5 MiB | 610.5 MiB |
| 空闲采样 CPU 时间 / 墙钟时间 | 156 ms / 5.70 s | 141 ms / 5.73 s |
| 25,001 行新增文本，右侧挂载代码行 | 999 | 59 |
| 同一长 Diff 夹具的 JS 堆采样 | 66.8 MiB | 55.0 MiB |
| 同一夹具下 7 个进程私有内存合计 | 499.2 MiB | 450.2 MiB |

WebView2 内通过 Tauri IPC 调用真实 Git。以下为首次 / 紧接着第二次的耗时，单位 ms。多工作树与多仓库为并发请求全部返回。仓库只有一个提交，大量文件场景额外生成 2,000 个未跟踪文件。

| 场景 | P5 状态 | P6 状态 | P5 历史 | P6 历史 |
|---|---:|---:|---:|---:|
| 普通 |397 / 311|484 / 383|125 / 160|131 / 119|
| 两个工作树 |346 / 386|400 / 428|129 / 138|161 / 151|
| 两个仓库 |442 / 467|472 / 502|129 / 122|143 / 156|
| 大量文件 |345 / 333|420 / 400|113 / 120|128 / 135|

原生状态查询在本次采样中偏慢，两个版本共享同一后端。另用 Rust 临时仓库读取首批 200 条历史，单次约 283 ms。两种测试都不含完整界面绘制。

## 复测原生进程

第二轮启用 Git Trace2，每 100 ms 采样一次进程树私有内存。启动至首次请求前两版 Git 进程计数均为 0。每组执行两次状态和两次历史请求，普通仓库、两个工作树、两个仓库、2,000 个未跟踪文件的 Git start 事件数在两版均为 21、40、42、20。全程采样峰值 P5 为 836.0 MiB，P6 为 800.2 MiB。此轮包含开发服务器和后台活动影响，未用于上面的 IPC 时延统计。长 Diff 再次测得右侧 999 行和 59 行。

在 desktop 目录下使用独立标识构建，复测需要已安装的 Git、Node、Python 和 psutil。脚本在输出目录中创建临时仓库、配置和本地 Trace2 日志，日志中可能含本机路径。最后一个参数可传 P5 的 desktop 目录以替换 Git 插件前端。

```powershell
$previousConfig = $env:TAURI_CONFIG
$env:TAURI_CONFIG='{"identifier":"com.aaw.cordis-smoke.gitp6","build":{"devUrl":"http://127.0.0.1:4198"}}'
try {
  cargo build --manifest-path src-tauri/Cargo.toml --example cordis_native_smoke
} finally {
  $env:TAURI_CONFIG = $previousConfig
}
node scripts/benchmark-git-native.mjs src-tauri/target/debug/examples/cordis_native_smoke.exe node_modules/.cache/nativegit
```

## 回归入口

- tests/visual/gitP6.pw.ts 覆盖暖白、暗夜、长列表滚动及缓存操作。Edge 夹具预热一次后取五次中位数，菜单 17.1 ms、面板 16.7 ms。测量从键盘事件或点击到下一帧布局，不含悬停等待和真实仓库查询。
- tests/plugins/git 覆盖提交所选行、独立任务取消、拒绝权限、冲突建议拒绝和撤销、跨面板缓存、过期请求、按需加载和分段。授权请求统一拒绝，工具事件触发中止。独立临时目录不构成操作系统沙箱。
- Rust 的 panel_git 测试使用真实临时仓库。scripts/test-git-ssh-loopback.py 用本地回环验证五个 SSH 场景。scripts/test-git-native-ssh.py 另用预构建的 Ops Sidecar 验证 Fetch。

## 验收限制

未连接真实企业模型或企业 SSH 主机。独立会话以协议替身验证，依赖当前运行时支持 openIsolated。最多发送 128 KiB 提示内容。32 MiB 为同一 WebView 内已挂载审查缓存的估算预算，不包含当前 DOM、IPC 或原生进程。超长差异默认虚拟滚动，开启换行后按段展示，孤立超长行保持完整。尚无完整主线对照、跨窗口缓存总量、冷启动同步阻塞和企业网络耗时数据。
