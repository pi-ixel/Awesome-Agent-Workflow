# Desktop 完整插件依赖图

生产目录包含 34 个插件。Rust 为原生宿主。`agents` 管理 ICode 和 CodeAgent 适配器，`acpRuntime` 和 `codeagentSdk` 分别注册会话实现，`deskpilot` 提供内置桌面自动化。

- 箭头指向被依赖或被注册的服务，不表示启动顺序或事件流向。
- 实线表示必需服务依赖。虚线标签区分启动注入、可选业务接入、UI 注册、界面调用、界面订阅、安装退出调用、关闭参与者注册和导航检查注册。
- 全图共 **166 条唯一关系**，包括 93 条必需服务依赖，以及 73 条启动注入、可选业务接入、UI 注册、界面调用与订阅、安装退出和关闭相关关系。
- 同一对插件间的不同关系保留为独立边，例如 updates → workbench 的 UI 注册和安装退出调用。
- UI 和关闭参与者由子模块/装配层注册，不将其变为业务核心的强制依赖。documents → project 的关闭注册与 project → documents 的可选上下文接入，不代表核心服务循环注入。
- 公共基础依赖逐条绘制，不合并节点、不省略公共连线。通过中间插件形成的间接依赖不新增为直接边。
- UI 注册边由各插件公开入口装配的 UI Fiber 建立。独立诊断窗口使用基础服务和 Diagnostics 的视图入口。

```mermaid
flowchart TB
  subgraph plugins["Cordis 插件 · 目标架构"]
    host["host<br/>宿主桥接"]
    configuration["configuration<br/>配置"]
    diagnostics["diagnostics<br/>诊断"]
    workbench["workbench<br/>工作台"]
    agentRuntime["agentRuntime<br/>会话端口与运行时注册"]
    agents["agents<br/>Agent 管理及 ICode / CodeAgent 增强"]
    acpConnection["acpConnection<br/>ACP 连接"]
    acpRuntime["acpRuntime<br/>ACP 运行时"]
    codeagentSdk["codeagentSdk<br/>CodeAgent SDK 运行时"]
    project["project<br/>项目 / 会话 / 对话 / 审批 / 表单"]
    documents["documents<br/>文件与文档"]
    office["office<br/>演示文稿"]
    trace["trace<br/>会话轨迹"]
    git["git<br/>Git"]
    terminal["terminal<br/>终端"]
    workflow["workflow<br/>AAW 工作流"]
    skills["skills<br/>技能"]
    optimization["optimization<br/>能力优化"]
    mcp["mcp<br/>MCP 配置与注入"]
    deskpilot["deskpilot<br/>内置桌面自动化"]
    marketplace["marketplace<br/>AgentCenter 企业市场"]
    account["account<br/>账户"]
    tools["tools<br/>个人工具"]
    updates["updates<br/>更新"]
    browser["browser<br/>内嵌浏览器"]
    remoteProject["remoteProject<br/>远程项目（SSH）"]
    scheduledTasks["scheduledTasks<br/>自动任务"]
    taskBoard["taskBoard<br/>任务看板"]
    experiments["experiments<br/>实验性功能"]
    supervisor["supervisor<br/>Supervisor"]
    voiceInput["voiceInput<br/>本地听写"]
    visual["visual<br/>讲解图"]
    festival["festival<br/>节日装扮"]
    wrapped["wrapped<br/>年度回顾"]
  end
  rust["Rust / Tauri<br/>非插件"]

  %% 必需服务依赖，每条直接依赖单独列出
  host --> rust
  voiceInput --> host
  voiceInput --> workbench
  voiceInput --> project
  scheduledTasks --> host
  scheduledTasks --> project
  scheduledTasks --> agents
  scheduledTasks --> account
  scheduledTasks --> workbench
  taskBoard --> host
  taskBoard --> project
  taskBoard --> agents
  taskBoard --> workbench
  experiments --> host
  experiments --> workbench
  supervisor --> host
  supervisor --> project
  supervisor --> agents
  supervisor --> workbench
  supervisor --> scheduledTasks
  festival --> project
  wrapped --> host
  configuration --> host
  diagnostics --> host
  diagnostics --> configuration
  workbench --> host
  workbench --> configuration
  workbench -. "启动注入日志入口" .-> diagnostics
  host -. "启动注入日志入口" .-> diagnostics
  workbench -. "启动注入历史布局规则" .-> documents
  workbench -. "启动注入历史布局规则" .-> git
  workbench -. "启动注入历史布局规则" .-> workflow
  agents --> host
  agents --> configuration
  agents --> diagnostics
  agents --> agentRuntime
  acpConnection --> host
  acpConnection --> diagnostics
  acpRuntime --> acpConnection
  acpRuntime --> agents
  acpRuntime --> diagnostics
  acpRuntime --> agentRuntime
  codeagentSdk --> agentRuntime
  codeagentSdk --> agents
  codeagentSdk --> host
  project --> agentRuntime
  project --> agents
  project --> configuration
  project --> diagnostics
  project --> host
  trace --> host
  documents --> host
  office --> host
  documents --> configuration
  documents --> diagnostics
  git --> host
  git -. "UI 注册" .-> agents
  git -. "UI 注册" .-> agentRuntime
  git --> configuration
  git --> diagnostics
  terminal --> host
  terminal --> configuration
  terminal --> diagnostics
  workflow --> host
  workflow --> agents
  workflow --> project
  workflow --> configuration
  workflow --> diagnostics
  skills --> host
  skills --> agents
  skills --> configuration
  skills --> diagnostics
  optimization --> host
  optimization --> agents
  optimization --> agentRuntime
  optimization --> workbench
  mcp --> host
  mcp --> agents
  mcp --> project
  mcp --> diagnostics
  deskpilot --> host
  deskpilot --> project
  deskpilot --> workbench
  deskpilot --> diagnostics
  deskpilot --> configuration
  marketplace --> host
  marketplace --> agents
  marketplace --> workbench
  account --> host
  account --> configuration
  account --> diagnostics
  tools --> host
  tools --> account
  tools --> configuration
  updates --> host
  updates --> configuration
  updates --> diagnostics
  browser --> host
  remoteProject --> host
  remoteProject --> diagnostics

  %% 可选业务能力
  project -. "可选：技能候选" .-> skills
  project -. "可选：欢迎语姓名" .-> account
  project -. "可选：技能设置视图" .-> skills
  project -. "可选：文档上下文与导航" .-> documents
  project -. "可选：审阅上下文" .-> git
  project -. "可选：项目界面扩展" .-> workflow
  project -. "可选：添加远程项目入口" .-> remoteProject
  project -. "可选：年度回顾入口" .-> wrapped
  agents -. "可选：切换前停下进行中的工作" .-> workflow
  supervisor -. "可选：用工作流做" .-> workflow
  supervisor -. "可选：待办交来谈、进展带回" .-> taskBoard
  documents -. "可选：文件状态与历史导航" .-> git
  git -. "可选：工作区活动刷新" .-> project
  git -. "可选：审查账号" .-> account

  %% UI 子模块注册：不构成核心服务的强制依赖
  diagnostics -. "UI 注册" .-> workbench
  agents -. "UI 注册" .-> workbench
  project -. "UI 注册" .-> workbench
  documents -. "UI 注册" .-> workbench
  office -. "UI 注册" .-> workbench
  office -. "批注写入会话输入框" .-> project
  trace -. "UI 注册" .-> workbench
  trace -. "绑定会话身份与轮末通知" .-> project
  git -. "UI 注册" .-> workbench
  terminal -. "UI 注册" .-> workbench
  workflow -. "UI 注册" .-> workbench
  skills -. "UI 注册" .-> workbench
  skills -. "技能页读取项目目录" .-> project
  skills -. "插件管理显示 MCP 页" .-> mcp
  skills -. "插件管理显示能力优化页" .-> optimization
  skills -. "插件管理显示企业市场入口" .-> marketplace
  optimization -. "优化页读取项目目录" .-> project
  optimization -. "UI 注册" .-> workbench
  optimization -. "登记退出检查与收尾" .-> workbench
  browser -. "登记内置 MCP" .-> mcp
  remoteProject -. "登记内置 MCP" .-> mcp
  taskBoard -. "登记内置 MCP" .-> mcp
  supervisor -. "登记内置 MCP" .-> mcp
  visual -. "登记内置 MCP" .-> mcp
  workflow -. "登记内置 MCP" .-> mcp
  deskpilot -. "登记内置 MCP" .-> mcp
  deskpilot -. "UI 注册" .-> workbench
  account -. "UI 注册" .-> workbench
  tools -. "UI 注册" .-> workbench
  updates -. "UI 注册" .-> workbench
  browser -. "UI 注册" .-> workbench
  browser -. "全局清理后退出账号" .-> account
  remoteProject -. "UI 注册" .-> workbench
  visual -. "UI 注册" .-> workbench
  wrapped -. "UI 注册" .-> workbench
  visual -. "可选：可视化演示 MCP 端点" .-> host
  visual -. "登记会话附加工具" .-> project
  agents -. "设置页读取项目上下文并请求切换 Agent" .-> project
  project -. "注册标题区与新建会话入口" .-> workbench
  documents -. "登记文件路径解析" .-> workbench
  documents -. "可选：批注会话及工作区活动" .-> project
  project -. "使用当前工作台导航" .-> workbench
  project -. "订阅视图打开" .-> workbench
  acpRuntime -. "注册探查会话工厂" .-> agents

  %% 条件调用及关闭参与者注册
  updates -. "安装前请求退出" .-> workbench
  project -. "登记退出检查与收尾" .-> workbench
  documents -. "登记退出检查与收尾" .-> workbench
  documents -. "登记未保存导航检查" .-> workbench
  terminal -. "登记退出检查与收尾" .-> workbench
  documents -. "登记项目关闭处理" .-> project
  terminal -. "登记项目关闭处理" .-> project
  remoteProject -. "登记项目关闭处理" .-> project

  classDef base fill:#e8f0fe,stroke:#3565a8,color:#172b4d
  classDef runtime fill:#e2f5ee,stroke:#218763,color:#123d2e
  classDef product fill:#fff1d6,stroke:#a97116,color:#51380e
  classDef external fill:#eeeeee,stroke:#666666,color:#222222
  class host,configuration,diagnostics,workbench base
  class agentRuntime,agents,acpConnection,acpRuntime,codeagentSdk runtime
  class project,documents,office,trace,git,terminal,workflow,skills,optimization,mcp,deskpilot,account,tools,updates,browser,remoteProject,scheduledTasks,taskBoard,experiments,supervisor,voiceInput,visual,festival,wrapped product
  class rust external
```

## 边清单核对

| 来源           | 必需依赖目标                                                                                                                                                                     | 可选接入目标                                                                                                             | UI 注册目标                                                             | 界面调用、能力注册与条件调用                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| host           | rust                                                                                                                                                                             | —                                                                                                                        | —                                                                       | 由启动装配传入 Diagnostics 的日志入口                                                  |
| configuration  | host                                                                                                                                                                             | —                                                                                                                        | —                                                                       | —                                                                                      |
| diagnostics    | host、configuration                                                                                                                                                              | —                                                                                                                        | workbench（帮助菜单）                                                   | —                                                                                      |
| workbench      | host、configuration                                                                                                                                                              | —                                                                                                                        | —                                                                       | 启动时注入 Diagnostics 日志入口和 Documents、Git、Workflow 的历史布局规则              |
| agentRuntime   | —                                                                                                                                                                                | —                                                                                                                        | —                                                                       | 接收运行实现注册                                                                       |
| agents         | host、configuration、diagnostics、agentRuntime                                                                                                                                   | —                                                                                                                        | workbench（Agent 设置、关于页展示项）                                   | project（设置页读取探查路径并请求切换 Agent）                                          |
| acpConnection  | host、diagnostics（提交当前根的 ACP 原文）                                                                                                                                       | —                                                                                                                        | —                                                                       | —                                                                                      |
| acpRuntime     | acpConnection、agents、diagnostics、agentRuntime                                                                                                                                 | —                                                                                                                        | —                                                                       | agents（注册探查会话工厂）                                                             |
| codeagentSdk   | agentRuntime、agents、host                                                                                                                                                       | —                                                                                                                        | —                                                                       | —                                                                                      |
| project        | agentRuntime、agents、configuration、diagnostics（含会话打开诊断）、host                                                                                                         | skills（技能候选、技能设置视图）、account（欢迎语姓名）、documents（批注、文件候选、文件树和本地链接）、git、workflow、wrapped（年度回顾入口） | workbench（项目视图、标题区、新建会话入口、退出提示详情、启动等待条件） | workbench（使用当前工作台导航、订阅视图打开、登记退出检查与收尾）                      |
| documents      | host、configuration、diagnostics                                                                                                                                                 | git、project（订阅工作区活动、读写批注草稿、从批注打开或新建会话）                                                       | workbench（文件视图及入口）                                             | workbench（登记路径解析、退出检查与收尾、未保存导航检查），project（登记项目关闭处理） |
| office         | host                                                                                                                                                                             | project（批注写入会话输入框）                                                                                            | workbench（演示文稿）                                                   | —                                                                                      |
| trace          | host                                                                                                                                                                             | project（绑定当前会话与轮末通知）                                                                                        | workbench（轨迹面板）                                                   |                                                                                        |
| git            | host、configuration、diagnostics                                                                                                                                                 | project（订阅工作区活动）、account（审查账号）                                                                             | workbench（审查视图及入口）、agents、agentRuntime（独立建议）                                             | —                                                                                      |
| terminal       | host、configuration、diagnostics                                                                                                                                                 | —                                                                                                                        | workbench（底部面板及入口）                                             | workbench（登记退出检查与收尾），project（登记项目关闭处理）                           |
| workflow       | host（acpProcess tracker 进程面、workflowEngine 引擎 IPC）、project（收养和打开节点会话、工作区状态、会话活动感知）、agents（节点 Agent 身份与配置）、configuration、diagnostics | —                                                                                                                        | workbench（右栏面板和入口）                                             | —                                                                                      |
| skills         | host、agents、configuration、diagnostics                                                                                                                                         | project（技能页读取项目目录）、mcp（插件管理显示 MCP 页）、optimization（能力优化入口）、marketplace（显示企业市场入口） | workbench（插件管理、恢复默认设置）                                     | —                                                                                      |
| optimization   | host、agents、agentRuntime、workbench                                                                                                                                            | project（优化页读取项目目录）                                                                                            | workbench（能力优化任务与结果页）                                       | workbench（退出检查与收尾）                                                            |
| mcp            | host、agents、project、diagnostics                                                                                                                                               | —                                                                                                                        | skills（提供 MCP 管理页）                                               | —                                                                                      |
| deskpilot      | host、project、workbench、diagnostics、configuration                                                                                                                             | mcp（登记内置桌面自动化）                                                                                                | workbench（Computer Use 设置、蓝色提示层与人工接管入口）                 | —                                                                                      |
| marketplace    | host、agents、workbench                                                                                                                                                          | —                                                                                                                        | skills（提供企业市场入口）                                              | —                                                                                      |
| account        | host、configuration、diagnostics                                                                                                                                                 | —                                                                                                                        | workbench（访问门槛、侧栏身份和菜单）                                   | —                                                                                      |
| tools          | host、account、configuration                                                                                                                                                     | —                                                                                                                        | workbench（个人工具）                                                   | —                                                                                      |
| updates        | host、configuration、diagnostics                                                                                                                                                 | —                                                                                                                        | workbench（设置、顶栏指示、窗口弹层）                                   | workbench（安装前请求退出）                                                            |
| remoteProject  | host、diagnostics                                                                                                                                                                | mcp（登记内置 MCP）                                                                                                      | workbench（远程项目）                                                   | project（登记项目关闭处理）                                                            |
| scheduledTasks | host、project、agents、account、workbench                                                                                                                                        | —                                                                                                                        | —                                                                       | —                                                                                      |
| taskBoard      | host、project、agents、workbench                                                                                                                                                 | —                                                                                                                        | —                                                                       | —                                                                                      |
| experiments    | host、workbench                                                                                                                                                                  | —                                                                                                                        | —                                                                       | —                                                                                      |
| supervisor     | host、project、agents、workbench、scheduledTasks                                                                                                                                 | taskBoard（待办交来谈、进展带回）、workflow（可用的工作流、启动和状态）、projectViews（主会话视图、未接上时的会话页、重连按钮）、projectExtension（「/」菜单里的工作流）、mcp（登记内置工具）                    | —                                                                       | —                                                                                      |
| browser        | host                                                                                                                                                                             | —                                                                                                                        | workbench、project、account（浏览器面板、设置、全局清理后退出账号）     | —                                                                                      |
| voiceInput | host、workbench、project | — | 输入栏与设置 | — |
| visual         | —                                                                                                                                                                                | host（可视化演示 MCP 端点）                                                                                              | workbench（Markdown 代码块渲染器：```visual 讲解图）                    | project（登记会话附加工具：可视化演示 MCP）                                            |
| festival       | project（登记输入区的装扮）                                                                                                                                                      | —                                                                                                                        | —                                                                       | —                                                                                      |
| wrapped        | host                                                                                                                                                                             | —                                                                                                                        | workbench（年度回顾全屏浮层）                                           | —                                                                                      |

配置注册、诊断记录等能力已包含在对应必需依赖中，不重复计边。待后续明确的其他关闭参与者不凭空补入本图。

`agentRuntime` 无必需依赖。`acpRuntime` 和 `codeagentSdk` 通过 `ctx.agentRuntime.register(...)` 注册，图中两条依赖指向公共运行时。`project` 和 `optimization` 使用公共会话、事件和错误类型，`workflow` 等业务通过 `project` 操作会话。`agents` 管理启动配置和接入方式，探测成功后保存偏好。具体实现负责协议请求、连接和恢复。设计见 [运行时与 CodeAgent SDK](agent-runtime-codeagent-sdk.md)。

连接层在写入和解析 JSON-RPC 行的边界提交 ACP 原文。Diagnostics 持有当前根的写入口和原文队列，独立诊断窗口通过原生读取接口读取已落盘内容。

启动装配为每个 Cordis 根先创建 Diagnostics 日志缓冲，再把写入口交给 Host。Diagnostics 装载后从同一缓冲回收启动记录。Workbench 在装配时拿到同一日志工厂，其他有日志的插件通过声明的 Diagnostics 依赖取得日志器。

Project 通过 Agents 的启动配置订阅响应所选 Agent、执行路径与启动描述的变化。Skills 通过 Agent 选择订阅更新技能来源。设置和探查界面从只读快照渲染，写入走 Agents 命令。

Project 工具设置通过可选 Skills UI Fiber 接入源目录和安装器视图。Skills 向 Workbench 登记恢复默认设置的命令。

Git 管理审阅筛选和展开请求，Workbench 保存标签布局。Updates 的界面注册只传入退出检查和请求退出两个能力，沿图中的安装退出边调用 Workbench。

Documents 向 Workbench 登记路径解析并返回可打开的标签引用。文件、目录和旧 Diff 标签的展示由 Documents 和 Git 的面板注册提供。Project 会话页通过可选 Documents Fiber 取得文件候选、资源 URL、批注跳转和查找快捷键判定。Documents 文件树通过可选 Git、Project Fiber 取得 Git 状态、工作区活动和批注会话。可选服务撤销时，原视图保持挂载并回退到空能力。

Workflow 的脚本来源由可选 Skills Fiber 注入。Workflow UI Fiber 通过 Project 装配会话候选、当前会话身份和定向发送。Project 通过可选 Workflow UI 接入进度、斜杠入口、总览和时间线。Workbench 接收右栏面板与启动入口的注册。

[插件职责与边界](cordis-plugin-architecture.md) · [原始 Mermaid 图源](cordis-plugin-dependencies.mmd)
