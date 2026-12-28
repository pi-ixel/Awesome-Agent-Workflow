# AAW Windows 安装与更新界面

`installer.nsi` 基于 Tauri **tauri-cli-v2.12.3** 官方 NSIS 模板，保留原始许可（MIT / Apache-2.0）。升级 `@tauri-apps/cli` 时需对照该版本的模板检查参数、注册表和安装行为，不能直接替换为上游 dev 分支模板。

## 共用流程

- 手动安装：品牌首页 → 安装位置（可更改）→ 安装进度 → 完成并可选启动。“更多选项”包含桌面快捷方式。
- 自动更新：已验证的同一个 setup 以 `/P /UPDATE /D=原目录` 启动，跳过交互页面，直接显示品牌进度。
- **当前 Tauri 模板的 `/UPDATE` 是覆盖更新，不先卸载旧版。** 保留其快捷方式与应用数据处理；不要增加独立卸载步骤。
- 界面显示由 NSIS 写入的真实阶段与活动进度条；没有模拟百分比或固定展示时长。
- 安装执行期间禁用关闭、取消；安装前可退出，失败后可关闭或重试。
- 与 Desktop 图标一致的深色黑白灰背景、白色主按钮和低亮度银灰光晕/粒子/轨道，自绘拖动/最小化/关闭区域，复用应用图标。成功与错误保留少量语义色。首次安装可点击路径框打开系统目录选择器；更新固定原路径。

## 界面与安装内核

`ui/` 是生产界面，`prototype/` 是独立视觉演示。生产界面复用原型样式，但不加载其模拟进度脚本。

NSIS 在运行时已存在的机器上提取同包 `desktop.exe` 到临时目录，以 `--installer-ui` 启动独立 Tauri 界面。该模式只注册安装命令，不启动 Desktop 服务或 Agent。无 WebView2 时先运行原生引导下载/安装运行时，然后打开同一界面。引导需要联网。

界面启动同一个 setup 的 `/S /AAW-INNER` 安装内核，后者通过进程专属状态文件报告阶段，退出码决定成功或失败。运行进程统一由 NSIS 的 Restart Manager 检测，复用 Tauri 原生机制与系统消息框；内部 /S 模式也必须显示询问，不使用 /SD 默认回答。用户确认后调用 RmShutdown(flags=0)，不启用强制结束；失败时显示手动退出及重试/取消。检测错误立即停止，关闭结果、原生错误码及取消阶段写入日志。安装助手不再枚举进程或发送窗口关闭消息。安装繁忙时前端和原生关闭处理都禁止退出。更新保留旧版 `/R` 的启动语义；新版助手不传 `/R`，由助手独立启动。

不强制结束的例外是安装目录里的 `agent-browser.exe`：0.1.132 及更早版本退出后会留下它的后台进程，没有界面、不持有用户数据。安装（占用检查之前）和卸载时直接结束打开了这一个文件的同名进程，其他位置的 agent-browser 不受影响；结束不掉时仍由占用检查拦住安装。

## 更新交接与失败

原生客户端验证签名和安装包后，启动安装目录外的 `update_handoff.ps1`。助手确认就绪，等待旧进程退出，再次核对 SHA256，然后启动 setup 并等待退出码。成功后启动 Desktop，等待 GUI 进程响应；不会因为仅创建了进程就记录成功。启动重试复用仍在启动中的进程，不重复安装。

自动更新失败时显示同色系的深灰中文对话框，提供白色“重试”主按钮及“查看日志 / 关闭”次级按钮。手动 setup 失败时显示同样的恢复操作。失败不能保证恢复为旧版本：原有覆盖更新并非事务式安装，不承诺自动回滚。

日志：`%LOCALAPPDATA%\com.aaw.desktop\updates\last-install.log`（助手）、`setup-shell.log`（生产安装界面、阶段与退出码）、`setup-last.log`（原生引导）。日志不包含私钥或访问令牌。

## Windows 资源管理器菜单

在 Windows 11 中，右键单个文件夹，选择「显示更多选项」→「在 AAW 中打开」。NSIS 安装和覆盖升级时为当前用户注册菜单，卸载时移除指向本安装目录的入口。

可以通过 `desktop.exe --open-project "D:\测试 项目"` 单独验证项目打开和单实例转发。

## 验证

- `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-update-handoff.ps1`：就绪确认、退出等待、带空格路径、失败重试、校验失败不执行安装。
- `node scripts/test-installer-ui.mjs`：目录选择/取消、路径传递、安装关闭保护、错误文本转义、重试选项、最小化桥接。
- 在 `desktop` 启动开发服务器后运行 `node scripts/test-update-command-ipc.mjs --isolated-window`，用真实 WebView2 验证窗口控制和更新 IPC 的前置校验。测试使用独立应用标识及数据目录。
- `node scripts/test-update-command-ipc.mjs --isolated-handoff` 在同样的开发环境中构建独立 NSIS 包，使用临时产品注册及本地签名测试更新确认、覆盖安装、数据保留与重启。需已安装 WebView2 并准备好 Tauri NSIS 工具。
- NSIS 模板变更必须用 Tauri bundler 生成真实安装包，并检查首页/进度页/失败页。
- 安装冒烟测试使用独立产品名、注册表项和 `target` 下的安装目录；不使用日常安装目录验证错误路径。
- `header.bmp` 由现有 `icons/icon.ico` 转换而来；图标更新时同步生成。

- `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-installer-nsis-running.ps1`：使用临时 NSIS 测试安装器和独立占用进程，验证静默模式原生提示、取消不安装、不结束占用进程；注入关闭错误验证手动退出提示和重试。需先构建安装包以准备 NSIS 工具。
