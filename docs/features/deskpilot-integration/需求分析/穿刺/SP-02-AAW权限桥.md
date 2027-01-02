# SP-02 AAW 权限桥与全局桌面授权

## 1. 结论

AAW 能承载统一审批界面和 ask/auto-allow 默认策略，但 DeskPilot 的权限必须由 **AAW 宿主侧强制点**执行，不能只依赖 Agent 发出的 `session/request_permission`。

原因是 AAW 设置中的审批默认模式与 iCode 会话的 manual/auto/bypass 是相互独立的两套状态，见 `src/plugins/project/interactions/permissionPolicy.ts:1`。Agent bypass 可能不再发起 ACP 权限请求；内置 Browser MCP 的正确参照是原生侧先产生审批事实，再由 `browserApprovalBridge` 接入统一弹窗，而不是信任 Agent 自报。

## 2. 实测证据

- `permissionPolicy.test.ts` 与 `browserApprovalBridge.test.ts`：2 个文件、14/14 通过，证据为 `evidence/sp02-permission-tests.log`。
- 自动放行只从 `allow_once`、`allow_always` 白名单选择；未知选项回退人工，见 `src/plugins/project/interactions/permissionPolicy.ts:22`。
- 浏览器桥目前只提供“允许一次/拒绝”，拒绝、挂起失败按拒绝回传，见 `src/plugins/project/interactions/browserApprovalBridge.ts:16`、`:123`。
- 通用 MCP 代理在转发前重新读取实时工具权限，21 条 Rust 管理测试通过，见 `evidence/sp01-mcp-management-tests.log`。

这些结果证明可复用的审批机制存在，不代表 DeskPilot 权限桥已经实现。

## 3. 权限对象与组合矩阵

| 权限对象 | 默认选项 | 持久性 | 自动放行语义 | 不能被什么替代 |
| --- | --- | --- | --- | --- |
| 桌面自动化总授权 | 允许一次、始终允许、拒绝 | “始终允许”由 AAW 保存；可按会话或用户策略撤销 | 可自动允许已声明的普通桌面能力 | 高风险动作、物理接管、身份动作 |
| 普通 UIA/CDP 写入 | 随有效总授权；目标变化仍需重新校验 | 不另建应用白名单 | 总授权有效时无需逐应用弹窗 | 独立高风险或新接管阶段 |
| 高风险业务动作 | 允许一次、拒绝 | 不持久化 | 是否自动允许由 AAW 风险策略决定；默认人工 | 总授权、接管许可 |
| 物理接管阶段 | 允许本阶段、拒绝 | 仅当前目标、当前连续阶段 | 默认人工明确交还 | 普通写入、高风险业务许可 |
| 身份、支付、验证码、UAC | 人类执行 | 不授予 Agent | 不自动放行 | 所有其他权限 |

### 模式组合

| AAW 默认应答 | Agent 会话模式 | 集成执行点行为 |
| --- | --- | --- |
| ask | manual/auto/bypass 任一 | AAW 宿主始终先校验；需要审批时进入统一弹窗 |
| auto-allow | manual/auto | 按已声明权限对象自动选择允许项，不重复弹窗 |
| auto-allow | bypass | 仍执行 AAW 宿主风险与目标校验；不能把 Agent 未请求当成已授权 |
| 任一 | 权限请求形状未知或审批桥失败 | 拒绝或人工处理，不默认放行 |

## 4. 撤销与失效

1. 总授权由 AAW 管理和撤销，不落入 DeskPilot 独立白名单。
2. 撤销立即使后续写入失败，并取消当前会话等待中的桌面请求；已发生副作用如实保留。
3. 会话释放、服务重启、目标替换、控制代次变化使旧许可失效；持久总授权是否保留由 AAW 新授权记录决定，旧令牌本身绝不复用。
4. 高风险与接管审批不随“始终允许桌面自动化”永久放行。
5. 会话挂起、拒绝、超时和取消均回传明确结果；审批超时不能转为允许。

## 5. 审批时序

```mermaid
sequenceDiagram
    participant Agent as Agent
    participant Guard as AAW 宿主权限执行点
    participant Policy as AAW 授权与模式
    participant UI as AAW 统一审批弹窗
    participant DP as DeskPilot 执行服务
    Agent->>Guard: 桌面工具请求（含会话、目标、风险）
    Guard->>Policy: 查询总授权、动作许可、接管状态
    alt 已有匹配且有效授权
        Policy-->>Guard: 允许当前范围
    else 需要人工决策
        Guard->>UI: 发出统一权限请求
        UI-->>Guard: 允许一次、始终允许或拒绝
        Guard->>Policy: 保存允许的授权范围
    else 自动放行匹配
        Policy-->>Guard: 返回白名单内允许项
    end
    alt 允许且目标仍有效
        Guard->>DP: 执行当前请求
        DP-->>Guard: 执行与证据结果
    else 拒绝、取消、超时或归属失效
        Guard-->>Agent: 明确拒绝，不调用执行服务
    end
```

## 6. 设计输入与未覆盖

- DEC-T02：复用 Browser 审批桥的事件—统一弹窗模式，但抽出桌面权限对象；宿主原生执行点是必需新增接线。
- 总授权需要提供“始终允许”和撤销入口；现有 Browser 桥只有允许一次，不能原样满足。
- 权限模式切换、撤销和真实弹窗的 DeskPilot 场景只有集成实现后才能端到端验收；当前仅验证 AAW 既有组件和源代码语义。
- 不恢复 DeskPilot 应用白名单、第二审批弹窗或以目标进程名为权限依据。
