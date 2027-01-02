# SP-01 ACP 冒烟初步证据

## 状态

- 基线提交：`0ee2c781`。
- 执行结果：通过，待拉取最新代码后复核。
- 证据：`desktop/audit/spikes/deskpilot-integration/evidence/sp01-acp-smoke.log`

## 实测

- 使用真实 `chrys.exe acp` 启动独立进程。
- `initialize`：通过，协议版本 1，Agent 为 iCode 0.22.5。
- `session/new`：通过，返回真实 sessionId。
- `session/list`：通过，返回 0 个会话，本次新建会话未包含在列表中。
- `session/close`：通过，进程退出码 0。

## 观察到的环境问题

日志同时出现 iCode 自带 question-tracker MCP 的 `bin/linux/mcp_server` 不存在错误，以及 Agent profile 重名警告。这些错误来自 iCode 既有配置，不影响本次 ACP 生命周期冒烟结果，需在后续环境复核时与 DeskPilot 集成问题分开记录。

## 下一步

拉取最新 AAW 后，检查 ACP、Browser MCP 和权限桥是否变化，并重跑必要验证。
