# sidecar 断线与拖拽无笔迹

## 文档控制

| 项目 | 内容 |
| --- | --- |
| 编号 | DP-INPUT-004 |
| 日期 | 2026-12-28 |
| 状态 | 已闭环 |
| 用户现象 | Agent 无法画五角星；get_cursor 超时，随后脚本退出码为 0 但无笔迹 |

## 1. 根因

1. 验收脚本关闭 sidecar 后，会话工具只在会话创建时 provision 一次，新回合不会自动恢复，导致 `HTTP MCP request failed: Read timed out (ReadTimeout)`。
2. `drag` 使用 `SetCursorPos` 改坐标，只发送按下/抬起事件，没有发送实际鼠标移动事件，WinUI Paint 不形成笔迹。
3. Agent 脚本没有选择五角星工具，且以退出码 0 代替业务成功，不能证明已绘制。

## 2. 整改

- 会话工具通过 `watchTurns` 监听 started，自动重新 provision；ended 不重复启动，dispose 取消订阅。
- `drag` 改为 `SendInput` 的绝对虚拟桌面移动事件，保留按钮顺序、途经点、取消和释放语义。
- sidecar 升级为 `0.4.6+aaw.5`，SHA256 `d2986f065151fe7e0ef8b03224a64beb4217fdcdde87866247e331c8a925faf0`。
- 验证直接选择“五角星”形状并拖拽，而不是依赖自由手绘和进程退出码。

## 3. 证据

- `audit/dp-lifecycle-reprovision-red.log`：started 前没有监听，恢复用例失败；`dp-lifecycle-reprovision-green.log` 修复后通过。
- `audit/dp-drag-rust-full.log`：sidecar Rust 63/63 通过。
- `audit/aaw-manual/gradient-home-p3/audit/shots/20261228/202350_after_drag_30742.jpg`：真实 Paint 已生成标准五角星。
- 当前 AAW 实例已更新，供用户复测；未执行提交、推送或发布。
