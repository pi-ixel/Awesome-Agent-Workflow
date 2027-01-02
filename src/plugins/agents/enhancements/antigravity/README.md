# Antigravity 增强适配

通过 Google Antigravity 公开 CLI（`agy acp`）以标准 ACP-over-stdio 接入 AAW Desktop。

- `settings.ts`：路径解析、设置页检测与 `agy login --status` 登录状态的差异声明；路径留空时先查 PATH，没有再查 T3 Code 下载的官方 agy（`~/.t3/tools/antigravity-acp/*/versions/*`），能跑 `--version` 的里取版本最新的；本机没有时设置页可代为安装：从 Google 官方更新清单给出的地址（按清单里的 sha512 核对）下载最新版，试运行通过才登记，放在 `<数据目录>/agent-cli/antigravity/<版本>/`，只有这份能在设置页更新和卸载；登录在单独的终端窗口里运行 `agy login`，退出登录运行 `agy logout`；Antigravity 编辑器不带 agy；通用流程在 `agents/launch/cliExecutable.ts` 与 `agents/configuration/cliAgentSettings.ts`；
- `adapter.ts`：`AgentAdapter` 注册定义（注册入口位于 `registry/builtins.ts`）。
