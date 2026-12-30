# DeskPilot 内置 MCP 集成：全景用例与交互模型

## 文档控制

| 项目 | 内容 |
| --- | --- |
| 文档编号 | AAW-DSK-DP-RS-000 |
| 版本 | 0.2 |
| 状态 | 用例结构重构完成，待用户审核 |
| 最近更新 | 2026-12-17 |
| 上游 | `../README.md` 工作纲要 |
| 范围 | AAW Desktop、内置 DeskPilot MCP、AAW Browser MCP 及目标应用之间的产品行为 |
| 评审重点 | 参与者目标、用例分解、公共子用例、跨模块流程和全量追踪 |

## 1. 目的与使用方法

本文是集成系统的用例总入口，定义系统边界、参与者、父用例、公共子用例及端到端交互。八个专题文档将父用例继续分解为可映射到功能设计和测试设计的小用例。

统一追踪链：

```text
参与者目标 → 用例 → 正常/异常场景 → 功能需求 → 测试场景与证据
```

约束：

- 用例编号全局唯一，采用 `UC-<域>-<序号>`。
- 场景编号采用 `<域>-S<序号>`，功能需求采用 `DP-<域>-F-<序号>`。
- `include` 只表示基础用例每次必经的公共行为。
- `extend` 只表示条件性扩展，箭头由扩展用例指向基础用例。
- 特化用例使用“泛化”标识，子用例箭头指向父用例。
- 无抢占、数据隔离、脱敏、预算等要求作为贯穿规则，不伪装成参与者用例。

专题索引：

| 方向 | 文档 | 用例/场景前缀 |
| --- | --- | --- |
| 内置 MCP 接入与生命周期 | `01内置MCP接入与生命周期.md` | `LC` |
| 工具体系与路由边界 | `02工具体系与路由边界.md` | `RT` |
| 内置浏览器与 DeskPilot 分工 | `03浏览器分工与目标隔离.md` | `BR` |
| 无抢占执行 | `04无抢占执行.md` | `BG` |
| 接管、打断与控制权 | `05接管打断与控制权.md` | `CT` |
| 权限、安全与审计 | `06权限安全与审计.md` | `SEC` |
| MCP 契约与可靠性 | `07MCP契约与可靠性.md` | `REL` |
| 验证、交付与发布 | `08验证交付与发布.md` | `DLV` |
| 用例、场景和需求总表 | `10用例场景与需求追踪总表.md` | 全部 |

## 2. 背景与目标

AAW Desktop 已具备 ACP 会话、工作区、权限交互、工具展示和独立 Browser MCP。DeskPilot 已具备 Windows 窗口发现、UIA 感知、物理键鼠、外部浏览器感知、审批、冻结和审计能力。

集成系统必须实现以下目标：

1. 用户无需另行配置服务，即可让 Agent 使用 Windows 桌面能力。
2. 内置网页、外部网页、原生窗口和原生对话框使用各自正确的执行通道。
3. 支持结构化操作的目标默认后台执行，减少前台、焦点、指针和剪贴板冲突。
4. 必须物理输入时，用户明确授权有限阶段并可随时收回控制。
5. 多会话、重连、取消、迟到结果、进程异常和版本升级不产生跨目标动作。
6. 用户能够查看动作、权限、证据和真实结果，并能管理集成能力。

## 3. 系统边界与非目标

### 3.1 系统内部

- AAW 会话、工作区、ACP、MCP 装配、界面、审批、诊断和配置。
- AAW Browser MCP 及其 WebView2 页面运行时。
- 内置 DeskPilot MCP 适配、执行服务及 UIA、CDP、Windows 输入和审计能力。
- 目标路由、能力发现、控制权协调、生命周期管理和证据关联。

### 3.2 系统外部

- 用户、ACP Agent、管理员和验收人员。
- Windows 及其前台、焦点、剪贴板、输入和安全桌面。
- 外部浏览器、普通 Windows 原生应用和远端网站。

### 3.3 非目标

- 用 DeskPilot 替换 AAW Browser MCP 或其页面权威。
- 隐式共享浏览器登录态、Cookie、标签、历史或站点存储。
- 通过 UIA、CDP、坐标、脚本或其他旁路绕过统一权限。
- 承诺所有应用都能后台执行，或所有动作都能确认业务成功。
- 用虚拟机状态代替物理机当前应用状态。
- 绕过验证码、UAC、身份认证、支付确认或目标应用安全控制。

## 4. 参与者

| 参与者 | 类型 | 核心目标 |
| --- | --- | --- |
| 用户 | 人类主参与者 | 完成任务，同时保持对电脑、权限和数据的可控与可审查 |
| ACP Agent | 软件主参与者 | 选择正确工具，观察并操作目标，处理结果和恢复错误 |
| 管理员 | 人类次级参与者 | 配置能力、权限、升级、发布和审计策略 |
| 验收人员 | 人类次级参与者 | 验证真实场景、异常路径、安装交付和发布证据 |
| Windows | 外部系统 | 提供窗口、UIA、输入、前台、焦点、剪贴板和安全边界 |
| 外部浏览器 | 外部软件 | 承载外部网页、标签和独立登录状态 |
| 外部原生应用 | 外部软件 | 承载真实业务状态和原生对话框 |

AAW Browser MCP、DeskPilot MCP、目标路由器和控制权协调器均为系统内部组件。

## 5. 全景上下文

```mermaid
flowchart LR
  U["用户"]
  A["ACP Agent"]
  V["管理员 / 验收人员"]
  OS["Windows"]
  EB["外部浏览器"]
  NA["外部原生应用"]

  subgraph S["AAW Desktop + 内置 DeskPilot 集成系统"]
    UI["会话、工作区、审批与接管界面"]
    ACP["ACP 会话与工具装配"]
    BR["AAW Browser MCP\n与 WebView2 运行时"]
    RT["目标路由与能力协调"]
    DP["DeskPilot MCP 与执行服务"]
    SEC["权限、审计、证据与诊断"]
    UI --> ACP
    ACP --> RT
    RT --> BR
    RT --> DP
    RT --> SEC
  end

  U --> UI
  A --> ACP
  V --> SEC
  DP --> OS
  DP --> EB
  DP --> NA
  BR --> OS
```

## 6. 全景 UML 用例图

### 6.1 父用例与公共子用例

```mermaid
flowchart LR
  U["用户"]
  A["ACP Agent"]
  V["管理员 / 验收人员"]
  OS["Windows / 外部应用"]

  subgraph S["集成系统用例"]
    PAN01(["UC-PAN-01\n完成计算机任务"])
    PAN02(["UC-PAN-02\n操作 AAW 内置网页"])
    PAN03(["UC-PAN-03\n操作外部浏览器"])
    PAN04(["UC-PAN-04\n操作 Windows 原生应用"])
    PAN05(["UC-PAN-05\n处理操作系统原生对话框"])
    PAN06(["UC-PAN-06\n使用后台自动化"])
    PAN07(["UC-PAN-07\n申请并执行物理接管"])
    PAN08(["UC-PAN-08\n中断并恢复控制"])
    PAN09(["UC-PAN-09\n管理集成能力"])
    PAN10(["UC-PAN-10\n审查结果、证据与权限"])
    PAN11(["UC-PAN-11\n验证、交付与发布"])
    PAN12(["UC-PAN-12\n人工完成身份动作"])
    RT02(["UC-RT-02\n观察并绑定目标"])
    RT08(["UC-RT-08\n读取目标执行能力"])
    REL07(["UC-REL-07\n读取真实结果与确认等级"])
    CT08(["UC-CT-08\n结束并释放接管"])
    CT17(["UC-CT-17\n检测真实输入并暂停 Agent"])
  end

  A --> PAN01
  A --> PAN02
  A --> PAN03
  A --> PAN04
  A --> PAN05
  A --> PAN06
  A --> PAN08
  U --> PAN07
  U --> PAN08
  U --> PAN09
  U --> PAN10
  U --> PAN12
  V --> PAN09
  V --> PAN10
  V --> PAN11
  OS --> PAN03
  OS --> PAN04
  OS --> PAN05
  OS --> PAN07
  OS --> PAN12

  PAN02 -. "泛化" .-> PAN01
  PAN03 -. "泛化" .-> PAN01
  PAN04 -. "泛化" .-> PAN01
  PAN05 -. "泛化" .-> PAN01
  PAN06 -. "泛化" .-> PAN01
  PAN01 -. "include" .-> RT02
  PAN01 -. "include" .-> RT08
  PAN01 -. "include" .-> REL07
  PAN07 -. "extend：后台能力不足" .-> PAN06
  PAN07 -. "include" .-> CT08
  PAN07 -. "include" .-> CT17
  PAN08 -. "extend：用户中断或系统异常" .-> PAN07
```

### 6.2 用例关系说明

| 基础用例 | 关系 | 子用例或扩展用例 | 语义 |
| --- | --- | --- | --- |
| UC-PAN-01 完成计算机任务 | 泛化 | 内置网页、外部浏览器、原生应用、原生对话框、后台自动化 | 不同目标共享观察、能力校验和结果确认 |
| UC-PAN-01 | `include` | UC-RT-02 观察并绑定目标 | 每次执行前都有可信目标和有效观察 |
| UC-PAN-01 | `include` | UC-RT-08 读取目标执行能力 | 不根据工具名或控件类型猜测能力 |
| UC-PAN-01 | `include` | UC-REL-07 读取真实结果与确认等级 | 每次执行都返回真实结果和不确定性 |
| UC-PAN-06 使用后台自动化 | `extend` | UC-PAN-07 申请并执行物理接管 | 只有后台能力不足且用户批准时扩展 |
| UC-PAN-07 申请并执行物理接管 | `include` | UC-CT-08 结束并释放接管 | 所有正常和异常路径都必须进入释放 |
| UC-PAN-07 | `extend` | UC-PAN-08 中断并恢复控制 | 用户中断、取消或系统异常时执行 |

## 7. 公共子用例清单

| 子用例 | 主要参与者 | 被哪些用例复用 | 覆盖内容 |
| --- | --- | --- | --- |
| UC-RT-02 观察并绑定目标 | Agent | 全部操作类用例 | 窗口发现、等待、绑定、语义快照、截图、OCR、坐标和目标引用 |
| UC-RT-08 读取目标执行能力 | Agent | 全部执行类用例 | 后台支持、接管需求、权限、限制和当前状态 |
| UC-REL-07 读取真实结果与确认等级 | Agent、用户 | 全部执行类用例 | 执行回执、业务确认、副作用和证据 |
| UC-CT-08 结束并释放接管 | Agent、用户、系统 | 全部物理接管用例 | 释放按下状态、租约、提示和不再需要的资源 |
| UC-CT-17 检测真实输入并暂停 Agent | 系统 | 全部物理接管用例 | 真实用户输入优先，Agent 注入事件不误触发 |
| UC-REL-05 安全重试和重新观察 | Agent | 超时、旧目标、异常恢复 | 未知副作用先读真实状态，禁止盲目重放 |
| UC-SEC-04 管理桌面自动化授权 | 用户、管理员 | 桌面自动化总授权和权限撤销 | 查看、更新、撤销及恢复 AAW 全局授权 |

## 8. 核心对象与状态所有权

| 对象 | 必要语义 | 唯一权威 |
| --- | --- | --- |
| 会话与轮次 | ACP 会话、工作区、任务轮次和生命周期 | AAW ACP 运行时 |
| 操作目标 | 内置标签、外部窗口、原生窗口、对话框及所属进程 | 对应运行时；路由层只保存引用 |
| 观察结果 | 语义快照、截图、坐标系、观察代次和时间 | 产生观察的执行服务 |
| 能力描述 | 后台支持、接管需求、不支持及原因 | DeskPilot 或 AAW Browser MCP |
| 控制租约 | 控制方、会话、范围、代次、有效期和释放状态 | AAW 控制权协调器与 DeskPilot 各自既有边界 |
| 操作请求 | 请求 ID、目标、动作、状态、副作用和取消语义 | 接收并执行请求的运行时 |
| 审批 | 权限类型、动作、目标、范围、决定和有效期 | 明确分配后的 AAW/DeskPilot 审批权威 |
| 证据与审计 | 请求关联、结果、证据引用、脱敏和保留策略 | AAW 诊断与 DeskPilot 审计的约定边界 |
| 页面与站点数据 | 内置或外部浏览器各自的页面和登录态 | 各自浏览器 profile，不建立共享权威 |

### 8.1 UML 对象关系

```mermaid
classDiagram
  class Session {
    sessionId
    workspaceId
    generation
  }
  class Turn {
    turnId
    status
  }
  class Target {
    kind
    ownerId
    generation
  }
  class Observation {
    observationId
    capturedAt
    coordinateSpace
  }
  class Capability {
    backgroundSupported
    takeoverRequired
    reason
  }
  class ControlLease {
    controller
    scope
    generation
    status
  }
  class ActionRequest {
    requestId
    status
    sideEffect
  }
  class Approval {
    kind
    decision
    scope
  }
  class Evidence {
    artifactId
    source
    retention
  }

  Session "1" *-- "0..*" Turn
  Session "1" *-- "0..*" Target
  Target "1" *-- "0..*" Observation
  Target "1" *-- "1" Capability
  Session "0..1" *-- "0..1" ControlLease
  Turn "1" *-- "0..*" ActionRequest
  ActionRequest "0..1" *-- "0..1" Approval
  ActionRequest "1" *-- "0..*" Evidence
  Observation "1" o-- "0..*" ActionRequest : 提供有效目标依据
```

## 9. 全景活动流程

```mermaid
flowchart TD
  A["用户向 Agent 提出任务"] --> B["AAW 建立可信会话与轮次"]
  B --> C["UC-RT-02\n观察并绑定目标"]
  C --> D["UC-RT-08\n读取目标执行能力"]
  D --> E{"目标类型"}
  E -->|AAW 内置网页| F["UC-PAN-02\nAAW Browser MCP"]
  E -->|外部浏览器| G["UC-PAN-03\nDeskPilot 外部浏览器通道"]
  E -->|原生应用 / OS 对话框| H["UC-PAN-04 / 05\nDeskPilot 原生通道"]
  F --> I["读取页面事实并验证结果"]
  G --> J{"后台能力是否足够？"}
  H --> J
  J -->|是| K["UC-PAN-06\nUIA / CDP / 应用接口后台执行"]
  J -->|否| L["UC-PAN-07\n申请一次有限阶段接管"]
  L --> M{"用户决定"}
  M -->|拒绝或超时| N["不执行并返回明确结果"]
  M -->|批准| O["获取全局租约并执行物理输入"]
  O --> P["UC-CT-08\n释放控制与资源"]
  K --> Q["UC-REL-07\n读取真实结果与确认等级"]
  I --> Q
  P --> Q
  Q --> R["返回结果、证据和不确定性"]
  O -. "UC-CT-17\n真实用户输入使 Agent 暂停" .-> P
  O -. "UC-PAN-08\n用户中断或系统异常" .-> P
```

## 10. 全景关键时序

### 10.1 目标路由与后台优先

```mermaid
sequenceDiagram
  actor A as ACP Agent
  participant S as AAW 会话层
  participant R as 目标路由器
  participant B as AAW Browser MCP
  participant D as DeskPilot MCP
  participant W as Windows / 外部应用

  A->>S: 请求当前会话允许的 MCP 工具
  S-->>A: 返回真实可用工具
  A->>R: 请求观察并绑定目标
  R-->>A: 返回目标、观察代次和能力
  alt AAW 内置网页
    A->>B: 按可信会话和 tabId 操作
    B-->>A: 返回页面事实、结果或证据
  else 外部浏览器、原生应用或 OS 对话框
    A->>D: 按明确窗口和目标代次操作
    D->>W: 读取 UIA、CDP 或截图
    W-->>D: 返回目标事实
    D-->>A: 返回观察、能力及执行结果
  else 目标缺失或归属不明
    R-->>A: TARGET_REQUIRED / WRONG_TARGET_BACKEND
  end
```

### 10.2 接管、验证与释放

```mermaid
sequenceDiagram
  actor A as ACP Agent
  actor U as 用户
  participant D as DeskPilot 执行服务
  participant C as AAW 控制权协调器
  participant UI as AAW 接管界面
  participant W as Windows 目标

  A->>D: 请求对有效目标执行动作
  D->>D: 校验目标、观察代次和动作权限
  alt 后台能力足够
    D->>W: UIA / CDP / 应用接口执行
    W-->>D: 返回实际状态
  else 必须物理输入
    D-->>C: 返回目标、原因和接管范围
    C->>UI: 展示一次集中授权
    alt 用户批准
      U-->>C: 批准本阶段
      C->>D: 签发全局独占接管租约
      D->>W: 执行连续物理输入
      opt 用户中断
        U->>C: 点击“我来接管”或按 Esc
        C->>D: 取消未决动作并撤销租约
        D->>D: 停止派发并释放按下状态
      end
      D->>C: 阶段结束或异常时释放租约
    else 拒绝或超时
      C-->>A: 未执行，返回明确决定
    end
  end
  D-->>A: 返回真实结果、证据和不确定性
```

## 11. 全景场景到用例追踪

| 场景 | 场景目标 | 主用例 | 关联需求 |
| --- | --- | --- | --- |
| PAN-S01 | 直接使用内置桌面能力 | UC-PAN-09 / UC-LC-01 | DP-LC-F-001 |
| PAN-S02 | 创建、恢复或关闭会话 | UC-PAN-09 / UC-LC-02 / UC-LC-03 | DP-LC-F-003/004/008 |
| PAN-S03 | 服务异常或版本升级 | UC-PAN-09 / UC-LC-05 / UC-LC-07 | DP-LC-F-007/009 |
| PAN-S04 | 操作当前 AAW 页面 | UC-PAN-02 | DP-BR-F-001 |
| PAN-S05 | 操作已打开的外部浏览器 | UC-PAN-03 | DP-BR-F-002 |
| PAN-S06 | 显式新建共管外部浏览器 | UC-PAN-03 / UC-BR-03 | DP-RT-F-003 |
| PAN-S07 | 处理文件、打印等系统对话框 | UC-PAN-05 | DP-BR-F-006 |
| PAN-S08 | 目标缺失或归属不明 | UC-RT-02 / UC-RT-09 | DP-RT-F-004/005 |
| PAN-S09 | 截图、OCR、语义树和元素坐标观察 | UC-RT-02 / UC-RT-13 | DP-RT-F-007/008 |
| PAN-S10 | 启动、激活、移动或调整窗口 | UC-RT-11 | DP-RT-F-011 |
| PAN-S11 | 读取或设置系统剪贴板 | UC-RT-12 | DP-RT-F-012 |
| PAN-S12 | 点击支持 UIA 的按钮 | UC-PAN-06 / UC-BG-01 | DP-BG-F-001 |
| PAN-S13 | 设置支持 ValuePattern 的输入框 | UC-PAN-06 / UC-BG-02 | DP-BG-F-003 |
| PAN-S14 | 选择、勾选、展开、滚动或设置范围值 | UC-PAN-06 / UC-BG-03～07 | DP-BG-F-002 |
| PAN-S15 | 操作外部网页 | UC-PAN-03 / UC-BG-08 | DP-BG-F-005 |
| PAN-S16 | 自绘或复杂拖拽 | UC-BG-10 / UC-PAN-07 | DP-BG-F-006/011 |
| PAN-S17 | 连续执行必须前台的操作 | UC-PAN-07 / UC-CT-03 | DP-CT-F-002 |
| PAN-S18 | 另一会话同时请求接管 | UC-CT-05 | DP-CT-F-004 |
| PAN-S19 | 用户点击接管或按 Esc | UC-PAN-08 / UC-CT-06 | DP-CT-F-006 |
| PAN-S20 | 停止后用户明确交还 Agent | UC-CT-11 | DP-CT-F-013 |
| PAN-S21 | 取消、超时或进程异常 | UC-REL-04 / UC-CT-10 | DP-REL-F-004/005 |
| PAN-S22 | 新应用写入或高风险动作 | UC-SEC-01 / UC-SEC-02 | DP-SEC-F-001/002 |
| PAN-S23 | 锁屏、UAC 或身份动作 | UC-SEC-06 / UC-PAN-12 | DP-SEC-F-007/008 |
| PAN-S24 | 多会话使用桌面能力 | UC-LC-08 | DP-LC-F-005/006 |
| PAN-S25 | 请求超时、取消或重试 | UC-REL-03～05 | DP-REL-F-005/006 |
| PAN-S26 | 页面、窗口或元素变化 | UC-REL-06 | DP-REL-F-007 |
| PAN-S27 | 查看结果和证据 | UC-PAN-10 / UC-REL-07 | DP-REL-F-008/010 |
| PAN-S28 | 管理桌面自动化授权和 AAW 权限策略 | UC-SEC-04 / UC-SEC-11 | DP-SEC-F-014/015 |
| PAN-S29 | 管理浏览器数据与共管登录 | UC-BR-04 / UC-BR-08 | DP-BR-F-012/013 |
| PAN-S30 | 验证、升级和发布 | UC-PAN-11 | DP-DLV-F-001～013 |
| PAN-S31 | 完成一个包含观察、执行和验证的完整任务 | UC-PAN-01 | DP-PAN-F-001～006/009 |
| PAN-S32 | 操作普通 Windows 原生应用 | UC-PAN-04 | DP-PAN-F-002～005 |

## 12. 全局需求

| 编号 | 需求 | 验收摘要 |
| --- | --- | --- |
| DP-PAN-F-001 | 集成系统必须提供可信的会话与目标路由，不接受模型自报身份替代宿主归属。 | 跨会话和伪造目标均拒绝。 |
| DP-PAN-F-002 | 内置网页、外部网页、原生应用和系统对话框必须使用明确执行边界。 | 不存在经其他通道绕过目标权限的路径。 |
| DP-PAN-F-003 | 默认后台执行；后台失败不得静默转为物理输入。 | 未批准时物理输入计数为零。 |
| DP-PAN-F-004 | 物理接管必须集中授权、全局互斥、清晰可见、随时可停并可靠释放。 | 所有结束和异常路径无残留接管状态。 |
| DP-PAN-F-005 | 所有动作必须关联可信会话、目标、请求和有效观察。 | 旧目标、旧代次和跨会话请求均失效。 |
| DP-PAN-F-006 | 权限、审计、证据和结果必须反映真实动作及业务确认程度。 | 不以工具返回冒充业务成功，不记录敏感正文。 |
| DP-PAN-F-007 | 用户始终可以停止、接管、恢复和审查自动化，用户输入优先于 Agent。 | 所有活动阶段均有可用人工退出路径，用户输入不被锁定。 |
| DP-PAN-F-008 | 交付必须包含真实 ACP/MCP、桌面和浏览器验证及升级回收验证。 | 不以编译或纯 Mock 代替产品验收。 |
| DP-PAN-F-009 | 用例、场景、需求和测试必须形成可机械检查的双向追踪。 | 无用例场景、无场景用例、无需求用例均为零。 |
| DP-PAN-F-010 | 质量约束必须作为贯穿规则表达，不得伪装成独立参与者目标。 | 用例均为参与者可识别目标。 |

## 13. 全局贯穿规则

以下要求不作为独立参与者用例，但必须映射到公共校验和测试：

- 无抢占：后台执行不改变用户前台、焦点、指针和剪贴板。
- 会话与数据隔离：跨会话、跨 profile、跨工作区默认拒绝。
- 不可信内容：页面、文档和工具结果不能提升权限。
- 资源预算：UIA、CDP、截图、请求、队列和证据均有界并明确截断。
- 敏感信息：最小化采集、展示、日志和保留。
- 失败诚实：未知、失败、截断和未覆盖项不得改写成成功。

## 14. 评审检查表

1. 每个用例是否具有唯一编号、明确参与者和参与者价值。
2. 每个操作类用例是否复用观察绑定、能力校验和结果确认公共子用例。
3. 每个 `include` 是否必经，每个 `extend` 是否具有条件并指向基础用例。
4. 每个场景是否关联主用例，每个用例是否至少关联一个场景。
5. 质量约束是否作为贯穿规则，而非独立用户目标。
6. 是否存在跨后端、跨会话或旧代次执行的替代路径。
7. 是否覆盖现有工具能力、人工身份动作、接管停止与恢复、数据管理和异常恢复。


## 附录：前序交付对实现分类的影响

原 122 用例、192 场景和 R1～R3 产品语义不变。REQ-014/015 已交付的 Rust 工具、观察、取消、输入让权、审计和 owned 浏览器回收，其 DeskPilot 底层部分从“新增实现”调整为“复用验证”或“适配接入”；AAW 宿主身份、权限、路由、租约、玻璃层和端到端验证仍按原分类保留。

逐用例的当前证据以 `16前序需求影响复审.md` 为准。不得因底层实现完成而删除 AAW 特有场景，也不得把宿主适配未开始误写为底层能力未实现。
