# agentRuntime 十领域能力与接入映射

[设计总览](agent-runtime-design.md) · [用例及验收](agent-runtime-acceptance.md) · [SDK 原始接口清单](agent-runtime-codeagent-sdk.md)

操作目录由 [公共契约](../../src/plugins/agentRuntime/core/capabilities.ts) 定义。[ACP](../../src/plugins/acpRuntime/sessions/operations.ts) 和 [SDK](../../src/plugins/codeagentSdk/sessions/operations.ts) 各自声明已实现、条件支持和不支持的操作。下表列出对接目标，实际开放范围见[验收记录](agent-runtime-validation.md)。每个逗号分隔的方法均为独立操作，完整键由领域名和方法名组成。读写返回统一业务数据或带派发证据的错误。实际开放取决于版本、工作区和会话证据。提供方无法实现时逐项声明原因，不能调用另一种协议补齐。子能力如附件类型、指定位置分叉、工具作用域分别声明和测试。

## 1. 操作、实现与边界

| 领域与作用域         | 方法及输入输出                                                                                                | ACP 接入                                                       | CodeAgent SDK 接入与缺口                                                                             | 用例          |
| -------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------- |
| connection · Agent   | `probe, prepare, switch, abortSwitch` 选择及修订 → 检测报告、候选租约或已提交绑定                             | 复用程序路径、初始化、方言及现有探查流程                       | 复用 Rust 服务发现、健康与授权核验。两行独立保存路径，未应用值不影响当前连接                         | C01、C02      |
| connection · 资源    | `status, recover, release, close` 绑定 → 状态、恢复或释放结果                                                 | 共享池管理通道和进程，单会话释放不关同池其他会话               | 同配置共享服务，区分外部与自建，释放订阅及本方租约                                                   | C03、C04      |
| session · 项目       | `list, get, create, load` 范围、游标或原 ID → 分页、完整性、摘要或句柄                                        | 旧列表、初始化、新建、加载与回放。按实际 cwd 过滤              | `session.list/get/create/messages`。核实根会话、子会话、工作区和截断语义，恢复须可续聊               | S01、S02      |
| session · 已绑定     | `restore, release, children, fork, forkCursor` 原绑定或锚点 → 回放、子会话或新分支                            | 保留重载、指定 ID 恢复、方言分叉及游标支持差异                 | 状态与历史对账，`session.children/fork`。缺少精确锚点能力禁止悄悄改为末尾分叉                        | S03、S04      |
| session · 历史管理   | `rename, delete, archiveEvidence` 原 ID 与明确意图 → 远端确认                                                 | 只使用相应 Agent 已有且可验证的原生方式                        | `session.update/delete` 需校验作用范围和删除结果。手动标题、归档、彻底删除编排仍归 Desktop           | S05           |
| conversation · 会话  | `send, image, cancel, subscribe` 内容块、提交 ID → 受理凭据、事件流、停止状态                                 | 复用 prompt、cancel、流式通知，附加内容按握手能力编码          | `session.promptAsync/abort` 加项目事件流。现有文字、图片、资源链接逐项验证。无证据的内容块显式拒绝   | M01、M02      |
| conversation · 会话  | `commands, command, steer` 命令、参数或运行中补充 → 同一派发结果                                              | 声明命令、普通消息与专属 steering 分开，保留现有时序           | 工作区或项目命令表、`session.command`。未证实支持 steering 时禁用，不能用第二次 prompt 模拟          | M03、M04      |
| model · 项目与会话   | `list, current, setModel, setMode, setOption` 模型、模式或配置键 → 有效值及修订                               | 握手、会话模型和配置选项，沿用旧协议及方言的独立设置路径       | `provider.list`、配置和会话实际选项。现有 SDK 仅处理模型选项，模式不可用。不能写全局配置伪装会话设置 | L01、L02      |
| context · 会话       | `inspect, usage, summarize` 会话或模型 → 容量、占用、附件、压缩状态                                           | 用量事件、压缩事件和已有方言能力分别映射                       | `session.context/summarize`。用量缺失显示未知，提交压缩后需等可核实结果                              | X01、X02      |
| interaction · 会话   | `pending, replyPermission, answer, reject` 请求 ID、用户选择 → 确认状态                                       | 保留 ACP 权限选项 ID、方言问答及取消处理                       | `permission.list/reply` 和 `question.list/reply/reject`，服务级清单先核对归属，断线后对账            | I01、I02      |
| tools · 项目与会话   | `catalog, bind, unbind, refresh, additionalDirectories, browser, ssh` 授权范围、临时服务 → 有效工具及释放句柄 | 复用新建和恢复时的 MCP 清单、关联目录、内置浏览器和 SSH 工具   | `workspaces.tools` 与 `mcp.status` 分开看。项目 MCP 增删不证明会话隔离，单独核实动态绑定和撤销能力   | T01、T02      |
| skills · 项目与会话  | `list, active, refresh` 作用域和变更修订 → 实际加载状态及时间                                                 | 保留初始化后的技能扫描和热更新能力，未声明则未知               | `skill.list`、`workspaces.skills` 和定向 reload，成功后读回，目录存在不足以判定生效                  | K01、K02      |
| changes · 会话与轮次 | `summary, forTurn, checkUndo, undo, revert` 消息锚点、版本及确认 → 摘要、证据、冲突或结果                     | 保留现有逐轮日志、文件摘要及本地撤销保护。原生历史回退单独声明 | `session.diff` 区分会话和消息。新增逐轮归属及撤销证据验证，`session.revert` 需独立确认历史和文件影响 | D01、D02、D03 |
| execution · 前后台   | `acquire, promote, status, stop, release, isolated` 调用方、优先级和绑定 → 执行租约及终态                     | 前台优先，后台任务复用原池和取消通道                           | 复用服务及真实会话，不额外开 ACP。状态由事件和按需对账取得，任务结束释放租约                         | E01、E02      |

**调用归属**　表中切换、资源仲裁、事件分发、停止编排和本地撤销由公共层或既有业务所有者组织，提供方只实现自身协议步骤。契约目录应标明编排方和提供方所需证据。公共操作的声明由对应前置能力推导并纳入相同测试。`execution.stop` 转给所属轮次唯一的 `conversation.cancel`。`session.children` 查询原生父子关系，不能替代活跃任务登记。模型只在会话层生效时，新草稿保留待应用偏好并在首发绑定时核验。

## 2. 现有调用如何迁移

对照 [现有端口](../../src/plugins/agentRuntime/types.ts) 与 [六项会话扩展](../../src/plugins/agentRuntime/core/extensions.ts)。下表用于查找调用点，开发时由 AST 生成声明和调用清单，不能靠手工表格放行。

| 旧入口                                                                                                                             | 目标归属                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `selection, selectedRuntime, historyRuntime, setSelection, prepare, prepareSwitch, commitSwitch, abortSwitch, retireInactiveAgent` | connection。运行选择由一次提交发布，历史来源不再决定派发                       |
| `open, openHistory, readProjectHistory, preloadsSessions, restore, recover`                                                        | 项目绑定、session 与 connection。后台加载策略留给提供方，业务首屏统一先读本地  |
| `openModelProbe, openBackground, has, promote, release, close`                                                                     | model 的只读探测、execution 的租约及 connection 关闭                           |
| `acceptsSessionTools` 以及恢复参数中的 MCP、目录                                                                                   | tools 逐项授权与实际效果，删除单个总开关                                       |
| `initialize, refreshForNewSession, closeSession, closeRemoteForReload`                                                             | 提供方内部生命周期与 session.release，卸载视图不删除原生历史                   |
| `newSession, loadSession, listSessions, forkSession, supportsFork, supportsForkCursor`                                             | session 与细粒度能力。保持各分叉语义                                           |
| `prompt, cancel, onEvent, extensions.command`                                                                                      | conversation 与统一事件。审批和问题单独进 interaction                          |
| `prepareDraft, refreshModels, setMode, setModel, setConfigOption` 和相关快照                                                       | model 与能力订阅。握手原文、方言回调及诊断作用域留在提供方                     |
| `extensions.context, summarize, diff, revert, children`                                                                            | context、changes、session。扩展布尔值迁入能力目录                              |
| `requestAgentExtension`                                                                                                            | 按现有调用逐项提供具名操作，协议私有方法只留在实现内部。迁移完成后取消公共透传 |

## 3. 两种实现的专有约束

### ACP

1. [连接所有权](../../src/plugins/acpRuntime/sessions/connections.ts)保持单一。沿用 [共享池](../../src/plugins/acpConnection/pool/SharedConnectionPool.ts) 的生产默认预热 2、总预算 4。启动中、退出未确认、探针和任务都计入原预算。额外连接沿用 60 秒回收策略。每物理连接的并发约束是 iCode 5、Codex 5、CodeAgent 3、其余默认 1。后台上限只限制预载，不限制对话；保持前台优先，取消不排在普通消息后面。
2. [协议会话](../../src/plugins/acpRuntime/protocol/session.ts) 保持单通道只初始化一次。保留方言注册、初始化后的技能发现、旧模型与配置能力兼容、工具和权限回调。CodeAgent 取消宽限 5 秒及同 ID 恢复最多 3 次作为原路径回归样本。恢复不得重发提示。
3. 把 [运行中追加](../codeagent-steering.md)、[压缩](../codeagent-compaction-acceptance.md)、[单轮变更](../features/turn-changes.md) 和 [工作流会话](../workflow/session-as-consumer.md) 的行为锁入对照测试。协议内部无需随公共接口重写。

### CodeAgent SDK

[运行插件](../../src/plugins/codeagentSdk/sessions/provider.ts) 复用现有 [会话](../../src/plugins/codeagentSdk/sessions/session.ts)、[传输](../../src/plugins/codeagentSdk/sessions/transport.ts) 和 [Rust 路由](../../src-tauri/src/codeagent_sdk/routes.rs)。配置解析、探测、发现和启动使用相同有效配置。令牌留在 Rust。按用户、规范化程序与配置、权限范围合并启动，按项目和会话隔离分发。核对进程、健康状态、授权及会话访问，服务存在并不足以启用。只关闭自己启动且已无租约的服务。

下表覆盖接入记录中的 60 项，编号用于追踪。接口存在、宿主允许调用、真实版本可用和业务可见分别验收。

| 原编号 | 作用域与处理                                                                                                                 |
| ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 1–4    | 健康、全局事件及全局配置。连接与能力失效通知。配置写入必须显式、最小化，不能回写脱敏快照                                     |
| 5–11   | 会话列表、创建、详情、更新、删除、状态和消息。当前根列表有 1000 条上限，未证实续页参数前标为不完整，按 ID 补查，禁止差集清理 |
| 12–14  | 异步发送、停止、命令。保留请求与事件关联，订阅先于首次派发                                                                   |
| 15–20  | 上下文、分叉、差异、压缩、子会话、回退。按消息和工作区核对归属，特别注意 diff 的服务级路由                                   |
| 21–28  | 工作区枚举、创建、核验，Agent、命令、技能、工具与文件候选。预检不创建，正式绑定按已授权目录集合匹配，不扩大范围              |
| 29–34  | 项目事件、审批和问题。支持先订阅后补快照，不能把服务级交互发给当前焦点会话                                                   |
| 35–39  | 提供商、认证方式、配置及可用模型。认证方式枚举不代表已登录                                                                   |
| 40–44  | 项目 MCP 状态、增删、连接和断开。明确配置所有者后再操作，不能用作临时会话注入                                                |
| 45–50  | 技能清单与安装、移除、存在、启停。服务范围写入不能代替项目操作，不与本地安装器双写                                           |
| 51–54  | 拒绝对共享实例执行 dispose，不自动上报 app.log。Agent 和命令清单按实际范围使用                                               |
| 55–59  | Launcher 能力映射到已有 Rust 启动、发现与连接逻辑，不引入第二套启动器                                                        |
| 60     | 定向热加载后核对实际状态，失败展示未生效，保留已保存配置                                                                     |

仅已确认绑定过期的 `session.list/get/messages/status`、`provider.list`、`permission.list`、`question.list` 和 `command.list` 可沿用现有只读重试策略。新增重试需给出幂等证明和断线测试。未知写入结局必须先对账。

## 4. 三个必须验证的边界

**工具和技能**　[本地技能](../../src/plugins/skills/index.ts) 和 [MCP 管理](../../src/plugins/mcp/runtime/management.ts) 继续管理安装、配置锁与备份。保存后通知运行插件刷新并读回。界面分别展示本机已配置、Agent 已加载、当前会话可调用。SSH 通过现有本机 MCP 授权通道，浏览器和额外目录分别校验。并发会话 A 授权后 B 不可见，A 结束即撤销。SDK 暂无隔离证据时阻止依赖该授权的操作，不能将远程请求改在本地执行。

**单轮变更**　以原生消息 ID、工具调用和已绑定工作区关联轮次。先验证 SDK 的消息级差异能否精确覆盖新增、删除、改名、二进制及同文件并发修改。可核实的增量进入既有轮次记录，记录可逆数据与前后版本。会话累计差异仅供摘要，不能用整个项目 Git 差异补作本轮。撤销前对所有目标重新校验范围、版本及同文件并发，任一冲突在写前阻止。执行中失败沿用恢复记录，对已处理项核验后恢复并报告，不覆盖后来修改。只撤文件与回退原生历史分别确认，禁止一次操作执行两遍。证据不足的轮次说明原因，SDK 逐轮验收仍记未通过。

**第三种实现**　新增 Cordis 插件注册新的 provider ID 和完整声明，复用通用入口、诊断和测试。若需新原生协议，在 host 增加受限适配；装配清单与依赖图同步。最小测试插件只实现连接、会话和文本往返，其他操作显式标为不支持。验证不改项目、工作流、设置页业务或通用路由即可注册、切换、发送、释放。新增公共语义必须先扩展目录并补齐每个实现的声明及测试。
