# 方向七：MCP 契约与可靠性

## 文档控制

| 项目 | 内容 |
| --- | --- |
| 文档编号 | AAW-DSK-DP-RS-007 |
| 版本 | 0.3 |
| 状态 | 用例结构重构完成，待用户审核 |
| 上游 | `00全景需求与UML交互.md` |
| 范围 | 工具契约、请求生命周期、超时取消、重试、旧代次、证据、迟到结果和资源预算 |

## 1. 方向目标

让 Agent 和用户能够区分请求已接收、动作已发送、目标已执行、状态已确认和业务已成功，并在超时、取消、重连、目标变化、证据失败及资源压力下保持确定行为。

资源预算和背压是系统约束；用例聚焦 Agent 如何提交请求、读取结果和处理异常，而不是把预算本身当成用户目标。

## 2. 用例分解

| 用例 | 主要参与者 | 目标与关系 |
| --- | --- | --- |
| UC-REL-01 发现工具契约和实际能力 | Agent | 根用例；返回参数、动作、限制和恢复文档 |
| UC-REL-02 提交有界操作请求 | Agent | 父用例；`include` UC-REL-12、UC-REL-07 |
| UC-REL-03 取消操作请求 | Agent、用户 | `extend` UC-REL-02；区分未发送与可能已发送 |
| UC-REL-04 处理超时和未知副作用 | Agent | `extend` UC-REL-02；不虚假回滚 |
| UC-REL-05 安全重试和重新观察 | Agent | `extend` UC-REL-04；未知动作先读真实状态 |
| UC-REL-06 处理旧目标与旧代次 | Agent | `extend` UC-REL-02；旧引用和旧权限失效 |
| UC-REL-07 读取真实结果与确认等级 | Agent、用户 | 公共包含子用例；执行、业务确认、副作用和证据 |
| UC-REL-08 处理证据保存失败 | Agent | `extend` UC-REL-07；证据失败不抹除已发生动作 |
| UC-REL-09 处理迟到结果与取消 | Agent、系统 | `extend` UC-REL-02；只关联原请求，不覆盖新状态 |
| UC-REL-10 处理资源预算耗尽 | Agent | `extend` UC-REL-02；背压、排队或有界拒绝 |
| UC-REL-11 读取截断或降级结果 | Agent | 泛化 UC-REL-07；明确截断、缺失和降级原因 |
| UC-REL-12 校验请求与目标有效性 | 系统 | 公共包含子用例；参数、目标、权限、代次和预算 |

### 2.1 UML 用例图

```mermaid
flowchart LR
  A["ACP Agent"]
  U["用户"]

  subgraph S["契约与可靠性用例"]
    REL01(["UC-REL-01\n发现工具契约和实际能力"])
    REL02(["UC-REL-02\n提交有界操作请求"])
    REL03(["UC-REL-03\n取消操作请求"])
    REL04(["UC-REL-04\n处理超时和未知副作用"])
    REL05(["UC-REL-05\n安全重试和重新观察"])
    REL06(["UC-REL-06\n处理旧目标与旧代次"])
    REL07(["UC-REL-07\n读取真实结果与确认等级"])
    REL08(["UC-REL-08\n处理证据保存失败"])
    REL09(["UC-REL-09\n处理迟到结果与取消"])
    REL10(["UC-REL-10\n处理资源预算耗尽"])
    REL11(["UC-REL-11\n读取截断或降级结果"])
    REL12(["UC-REL-12\n校验请求与目标有效性"])
  end

  A --> REL01
  A --> REL02
  A --> REL03
  A --> REL04
  A --> REL05
  A --> REL06
  A --> REL08
  A --> REL10
  A --> REL11
  U --> REL03
  U --> REL07
  REL02 -. "include" .-> REL12
  REL02 -. "include" .-> REL07
  REL03 -. "extend：用户或 Agent 取消" .-> REL02
  REL04 -. "extend：超时或失联" .-> REL02
  REL05 -. "extend：结果未知后恢复" .-> REL04
  REL06 -. "extend：目标或代次失效" .-> REL02
  REL08 -. "extend：证据失败" .-> REL07
  REL09 -. "extend：迟到结果或取消" .-> REL02
  REL10 -. "extend：资源预算耗尽" .-> REL02
  REL11 -. "泛化" .-> REL07
```

## 3. 请求生命周期状态机

```mermaid
stateDiagram-v2
  [*] --> Validating
  Validating --> Rejected : 参数、目标、权限或预算拒绝
  Validating --> Pending : 准入成功
  Pending --> NotSent : 执行前取消
  Pending --> Dispatching : 开始下发动作
  Dispatching --> PossiblySent : 下发中取消、超时或失联
  Dispatching --> Executed : 执行器确认已下发
  Executed --> Confirmed : 目标事实验证满足
  Executed --> Unconfirmed : 无法取得足够业务证据
  PossiblySent --> Unknown : 实际副作用无法确定
  NotSent --> [*]
  Rejected --> [*]
  Unknown --> [*]
  Unconfirmed --> [*]
  Confirmed --> [*]
```

`NotSent` 仅用于能够证明动作未越过执行边界的情况；`Executed` 不等于业务目标达成；已完成请求收到迟到取消时保留完成事实。

## 4. 关键时序一：超时、未知副作用与安全恢复

```mermaid
sequenceDiagram
  actor A as ACP Agent
  participant M as DeskPilot MCP
  participant R as 请求运行时
  participant T as Windows / 页面目标
  participant O as 重新观察入口

  A->>M: 提交有界动作请求
  M->>R: 创建请求 ID 并校验目标和权限
  R->>T: 开始下发动作
  A--xM: 客户端超时或连接中断
  M->>R: 查询或取消原请求
  R-->>A: 返回 possiblySent / sideEffect=unknown
  Note over A,R: 不自动重放，不宣称回滚成功
  A->>O: 重新读取目标真实状态
  O-->>A: 返回新观察和新代次
  A->>M: 根据实际状态决定后续不同动作
```

## 5. 关键时序二：旧目标失效

```mermaid
sequenceDiagram
  actor A as ACP Agent
  participant M as DeskPilot MCP
  participant R as 请求运行时
  participant T as 目标运行时

  A->>M: 使用观察中的元素引用执行动作
  M->>R: 提交观察 ID、目标和请求代次
  R->>T: 执行前重新校验元素与窗口
  alt 目标仍唯一有效
    T-->>R: 返回当前可执行目标
    R->>T: 执行动作
    R-->>A: 返回执行结果和新观察
  else 元素失效、窗口替换或多匹配
    T-->>R: 返回失效或歧义
    R-->>A: STALE_TARGET / ELEMENT_AMBIGUOUS
    Note over R,T: 不使用旧 BoundingRectangle 或截图坐标
  end
```

## 6. 契约处理活动流程

```mermaid
flowchart TD
  A["接收 MCP 调用"] --> B["UC-REL-12\n协议、参数、目标和预算校验"]
  B --> C{"校验通过？"}
  C -->|否| D["稳定错误与恢复指引"]
  C -->|是| E["登记请求 ID、会话、目标和代次"]
  E --> F["执行或等待执行"]
  F --> G{"请求终态"}
  G -->|执行前取消| H["not_sent / sideEffect=none"]
  G -->|已执行| I["读取目标事实"]
  G -->|可能已发送后中断| J["possiblySent / sideEffect=unknown"]
  I --> K{"证据是否足够？"}
  K -->|是| L["confirmed"]
  K -->|否| M["executed / unconfirmed"]
  H --> N["UC-REL-07\n返回结构化结果并关联审计"]
  J --> N
  L --> N
  M --> N
  N --> O["UC-REL-09\n迟到事件只关联原请求"]
```

## 7. 统一结果与错误语义

| 层级 | 必须表达的内容 | 禁止误解 |
| --- | --- | --- |
| 请求接收 | 请求 ID、会话、目标和当前代次 | 接收不代表动作已执行 |
| 执行状态 | 未发送、可能已发送、已执行、失败或取消 | 取消不等于未发生副作用 |
| 副作用 | 无、已确认、未知 | 超时或异常不能默认为无副作用 |
| 业务确认 | 已确认、未确认、业务失败 | API 成功不等于任务成功 |
| 证据 | 类型、来源、请求、保留状态和不可用原因 | 不生成空图片或伪造证据链接 |
| 恢复 | 重新观察、重新定位、申请接管、等待或人工处理 | 不提示盲目重试未知动作 |
| 截断与降级 | 截断字段、缺失范围、降级原因和可恢复路径 | 不把部分结果当作完整结果 |

## 8. 用例—场景—需求追踪

| 场景 | 场景目标与异常 | 主用例 | 功能需求 |
| --- | --- | --- | --- |
| REL-S01 | 发现工具和读取能力 | UC-REL-01 | DP-REL-F-001 |
| REL-S02 | 参数缺失、类型错误或目标不完整 | UC-REL-12 | DP-REL-F-002 |
| REL-S03 | 正常完成一个动作 | UC-REL-02 / UC-REL-07 | DP-REL-F-003/008 |
| REL-S04 | 请求在执行前被取消 | UC-REL-03 | DP-REL-F-004/005 |
| REL-S05 | 请求可能已发送后被取消或超时 | UC-REL-04 | DP-REL-F-004/005 |
| REL-S06 | 客户端超时但服务仍执行完成 | UC-REL-09 | DP-REL-F-003/013 |
| REL-S07 | 网络或进程中断后重试 | UC-REL-05 | DP-REL-F-006 |
| REL-S08 | 窗口、元素或截图在动作前失效 | UC-REL-06 | DP-REL-F-007 |
| REL-S09 | 服务升级或重连产生新代次 | UC-REL-06 | DP-REL-F-007 |
| REL-S10 | 动作 API 成功但业务未达成 | UC-REL-07 | DP-REL-F-008 |
| REL-S11 | 读取 UIA 大树或大量页面元素 | UC-REL-11 / UC-REL-10 | DP-REL-F-009/014 |
| REL-S12 | 高频请求超过资源预算 | UC-REL-10 | DP-REL-F-009 |
| REL-S13 | 截图或证据保存失败 | UC-REL-08 | DP-REL-F-010 |
| REL-S14 | Agent 需要恢复错误 | UC-REL-05 / UC-REL-12 | DP-REL-F-011 |
| REL-S15 | 结果返回后发生取消 | UC-REL-09 | DP-REL-F-013 |
| REL-S16 | 不同工具表达相同结果 | UC-REL-07 | DP-REL-F-012 |
| REL-S17 | 读取被截断或跨源降级结果 | UC-REL-11 | DP-REL-F-014 |
| REL-S18 | 执行前校验请求与目标有效性 | UC-REL-12 | DP-REL-F-002 |

## 9. 功能需求

| 编号 | 需求 | 验收摘要 |
| --- | --- | --- |
| DP-REL-F-001 | 工具必须暴露真实参数、能力、限制和恢复文档。 | 不支持能力不伪装可用。 |
| DP-REL-F-002 | 参数、目标、权限和资源预算必须在执行前校验。 | 拒绝请求无副作用。 |
| DP-REL-F-003 | 每个请求必须具有稳定 ID 并关联会话、目标和代次。 | 迟到结果可关联且不污染新请求。 |
| DP-REL-F-004 | 所有等待和执行必须有界，支持主动取消。 | 无无限等待和失控后台动作。 |
| DP-REL-F-005 | 必须区分未发送与可能已发送，并记录副作用不确定性。 | 不虚假回滚或报未执行。 |
| DP-REL-F-006 | 仅明确未发送的请求可按规则重试；未知动作先重新观察。 | 不发生盲目重复提交。 |
| DP-REL-F-007 | 旧窗口、元素、截图、审批和代次必须失效。 | 不使用旧坐标或旧权限执行。 |
| DP-REL-F-008 | 结果必须区分执行回执、业务确认和证据可用性。 | 不以工具成功冒充业务成功。 |
| DP-REL-F-009 | UIA、CDP、截图和请求必须有明确资源预算及截断语义。 | 大树和高频请求不导致无界占用。 |
| DP-REL-F-010 | 证据失败与动作结果分别表达。 | 不伪造产物，也不把证据失败等同动作未发生。 |
| DP-REL-F-011 | 错误必须稳定、可恢复、脱敏，并包含安全下一步。 | Agent 不做无意义重复尝试。 |
| DP-REL-F-012 | 同类工具必须共享请求、取消、副作用和结果语义。 | 各后端无矛盾返回定义。 |
| DP-REL-F-013 | 迟到结果与迟到取消必须只关联原请求，不覆盖新状态。 | 历史完成事实不被改写。 |
| DP-REL-F-014 | 截断和降级结果必须标明缺失范围、原因和恢复路径。 | 部分结果不冒充完整结果。 |

## 10. 贯穿规则

- UIA 读取设置深度、节点数和超时预算，不持续遍历无关前台应用。
- MCP 响应和图片受大小预算约束，截断必须显式标记。
- 请求队列有会话和全局上限，达到上限时明确背压或拒绝。
- 服务重连、应用升级和页面替换必须产生新代次。
- 所有错误文本不得包含秘密、完整表单值或不必要内部路径。


## 附录：请求与连接可靠性复审

- 当前执行服务为 4 worker、容量 32 队列，满载返回 `BACKPRESSURE`；已取消但尚未派发的请求不得产生副作用。
- 取消 token 在克隆后共享，JSON-RPC 取消返回 `-32800`；响应可以乱序，AAW 客户端必须按 requestId 关联，不能假设先进先出。
- CDP 使用长连接和读取超时切片，局部定位显式标记范围；连接或页面代次失效后必须重新观察。
- AAW 仍需验证 ACP→宿主→MCP 的取消转发、独立控制通道、迟到结果、跨会话隔离和未知副作用表达。
