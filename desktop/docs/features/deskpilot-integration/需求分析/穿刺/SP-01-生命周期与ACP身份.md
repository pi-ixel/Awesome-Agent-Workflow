# SP-01 集成骨架、进程模型与 ACP 身份

## 1. 结论

**架构方向已确定，产品实现尚未验收。** 采用“AAW 持有的单共享 DeskPilot 执行服务 + 顶层会话级绑定 + 全局 Agent 租约 + 独立控制通道”。不采用“每会话一个 DeskPilot 进程”，也不把 AAW 通用托管 MCP HTTP 代理直接当作完整集成控制面。

选择依据：

- AAW 会话工具注入的公开形态是 HTTP MCP，见 `src/plugins/mcp/runtime/management.ts:159` 和 `src/contracts/mcp/management.ts:65`。
- 每次会话连接解析创建独立 generation 和本地代理令牌，释放只注销对应 generation，见 `src-tauri/src/mcp_management/proxy.rs:75`、`:156`；53 条 TypeScript 测试覆盖了两个会话分别释放及迟到回收。
- 通用代理的端点锁覆盖整个上游交换，且允许方法表不含 `notifications/cancelled`，见 `src-tauri/src/mcp_management/proxy.rs:266`、`:294`。ACP `session/cancel` 因此不能被推断为已经传播到 DeskPilot 工具。
- AAW 内置 Browser MCP 已有按顶层会话取消主子请求、迟到取消记录、预算和恢复机制；89 条浏览器 Rust 测试已通过。DeskPilot 应复用这一控制语义，不另造相反契约。

## 2. 实测证据

| 验证 | 直接结果 | 原始证据 |
| --- | --- | --- |
| 真实 ACP 生命周期 | `initialize/session/new/session/list/session/close` 全通过；iCode 0.22.5、protocolVersion=1、退出码 0 | `evidence/sp01-acp-smoke-latest.log` |
| ACP/MCP 生命周期回归 | 3 个测试文件，53/53 通过 | `evidence/sp01-lifecycle-tests.log` |
| Rust MCP 管理 | 21/21 通过，含真实本地代理权限复核和 stdio 探测 | `evidence/sp01-mcp-management-tests.log` |
| Browser 运行时控制 | 89/89 通过，含取消、旧代次、预算和清理 | `evidence/sp09-browser-runtime-tests.log` |

真实 ACP 日志中的 iCode question-tracker Linux 路径和 profile 重名警告属于既有环境项，不计作 DeskPilot 集成结果。

## 3. 三种进程模型对比

| 模型 | 会话隔离 | 取消与恢复 | 资源及故障面 | 判定 |
| --- | --- | --- | --- | --- |
| A：共享执行服务 + 会话绑定 | AAW 发行不可伪造的会话绑定，执行器每次校验 | 共享服务有独立会话取消、代次和服务重启失效 | 一个执行服务，适合全局 UIA/CDP 状态和输入互斥；需防止单服务故障影响全部会话 | **采用**，增加宿主健康检查与故障隔离 |
| B：每会话执行服务 + 全局协调器 | 进程边界天然隔离 | 每个进程都需独立发现、取消、升级和回收，协调器仍是单点 | 会话数增加时进程及运行时增加；与 AAW 当前 HTTP 共享服务方向不符 | 不采用为默认模型 |
| C：共享只读 + 会话写入代理 | 写入边界较强 | 取消链跨更多进程；全局物理租约仍不可缺少 | 增加状态同步和崩溃组合，未证明相对 A 的必要收益 | 不采用为首版模型 |

该比较是架构选择，不声称已测量三种完整实现的资源数值。最终资源预算由 SP-12 对选定模型实测。

## 4. 权威关系与必备契约

1. AAW 顶层会话是权限、取消和清理边界；同顶层主子 Agent 平权共享，跨顶层会话隔离。
2. 会话连接 generation 只标识一次 MCP 连接，不能替代业务会话 ID、轮次 ID 或工具请求 ID。
3. 每次执行请求同时绑定顶层会话、轮次、目标、服务代次和请求 ID；缺少任何必需归属时拒绝。
4. AAW 在 ACP 取消之外直接调用 DeskPilot 控制面；控制面绕过普通工具队列，能取消等待中和执行中的当前会话请求。
5. 执行前取消为 `not_sent`；已发送但无法证明副作用为 `possibly_sent`；执行后到达的迟到取消只记录，不覆盖原完成事实。
6. 服务重启产生新服务代次；旧端点、目标快照、租约、审批和请求不能跨代次继续使用。
7. 共享服务崩溃时所有会话进入不可用并回收全局资源；恢复后重新发现并绑定目标，不自动重放未知动作。

## 5. 生命周期时序

```mermaid
sequenceDiagram
    participant Agent as Agent（主/子）
    participant AAW as AAW 会话与控制面
    participant Broker as DeskPilot 集成代理
    participant Service as 共享执行服务
    AAW->>Broker: 建立顶层会话绑定与服务代次
    Broker->>Service: 注册会话能力与健康状态
    Agent->>AAW: 发起桌面工具请求
    AAW->>Broker: 会话、轮次、目标、请求身份
    Broker->>Service: 校验后代次内执行
    AAW->>Broker: 独立取消当前顶层会话
    Broker->>Service: 取消等待及在途请求，回收租约
    Service-->>AAW: 分请求返回取消阶段与副作用状态
    AAW->>Broker: 会话释放或服务重启
    Broker->>Service: 使旧绑定、目标和代次失效
```

## 6. 未覆盖与设计输入

- 尚未实现 DeskPilot 集成，因此不能把现有 AAW Browser MCP 测试称为 DeskPilot 端到端取消通过。
- 真实 DeskPilot 服务强制终止、断连和重启由 SP-08 隔离原型验证；真实物理输入人工优先由 SP-07 列为待人工验收。
- 功能设计必须定义宿主侧控制通道、可信会话身份下发、健康检查和服务代次，不得只复用通用代理 URL 和 Bearer token。
- DEC-T01 的推荐答案为共享执行服务与宿主控制面的组合；DEC-T08 需要保留独立取消和迟到结果验收。
