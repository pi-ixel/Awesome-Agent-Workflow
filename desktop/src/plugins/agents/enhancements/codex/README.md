# Codex 增强适配

通过 OpenAI Codex CLI 原生 `codex app-server` 协议（单常驻 Rust 进程多 `threadId` 复用）接入 AAW Desktop，零 Node.js 与零 Sidecar 依赖。

- `settings.ts`：路径解析、设置页检测与 `codex login status` 登录状态的差异声明；路径留空时先查 PATH，没有再查 Codex 桌面版自带的命令行（Microsoft Store 包与 `%LOCALAPPDATA%\OpenAI\Codex\bin\*`），能跑 `--version` 的里取版本最新的；本机没有时设置页可代为安装：从OpenAI 的 GitHub 发布页（`codex-package-*.tar.gz`，按官方 SHA256SUMS 核对）下载最新版，试运行通过才登记，放在 `<数据目录>/agent-cli/codex/<版本>/`，只有这份能在设置页更新和卸载；登录在单独的终端窗口里运行 `codex login`，退出登录运行 `codex logout`；通用流程在 `agents/launch/cliExecutable.ts` 与 `agents/configuration/cliAgentSettings.ts`；
- `bridge.ts`：`CodexBridgeTransport`，只管收发与会话状态（16ms 文本增量合并、中断竞态、进程退出时结束挂起请求）；翻译器没处理的 codex 通知与请求，每种记一次诊断日志；
- `modes.ts`：模式与 codex 原生一致，任何模式都不关沙箱：默认＝只读沙箱 + 按需审批（改文件、需写入的命令都发审批，由客户端「每次询问 / 自动放行」应答）；自动编辑＝工作区可写 + 按需审批（原生 Auto）；全自动＝工作区可写 + 从不询问（原生 full-auto）；只读＝只读沙箱且不可申请放开；
- `models.ts`：模型、推理强度档位与默认档位都取自 `model/list`；换模型后新模型不支持原档位时改用它的默认档位；拿不到清单时不指定模型和档位，用 codex 自己的默认；
- `approvals.ts`：命令、改文件、MCP 工具调用、沙箱外权限申请转为 `session/request_permission`，MCP 表单与向用户提问转为 `elicitation/create`，其余反向请求明确拒绝；
- `items.ts`：工具条目、历史回放、计划与输入的格式转换；MCP 配置以线程级覆盖传入，不改用户的 `config.toml`；
- 会话与用户本机 Codex 共用数据目录（`CODEX_HOME`，缺省 `~/.codex`），历史冷读与彻底删除按同一目录取；只读咨询的分支带 `_meta["aaw/ephemeral"]`，以 `ephemeral` 分支运行、不落盘；
- `adapter.ts`：`AgentAdapter` 注册定义（注册入口位于 `registry/builtins.ts`）。
