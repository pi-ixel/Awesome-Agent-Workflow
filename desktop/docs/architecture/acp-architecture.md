# AAW Desktop 软件架构与 Agent 方言扩展指南

主窗口通过 `agentRuntime` 调用会话服务。本文介绍 ACP 路径，`acpRuntime` 向公共运行时注册并通过 `acpConnection` 使用 Host。CodeAgent 另有可选的 [SDK 运行时](agent-runtime-codeagent-sdk.md)。项目目录的选中归属、标题和缓存由 `project` 管理，远端 `session/list` 分页由 `acpRuntime` 执行。各阶段的落点和过渡入口见[迁移工作流](../history/cordis-plugin-migration.md)。

[CodeAgent ACP 信息流需求单 003](../需求单/003-CodeAgent-ACP-781.md)约定任务工具结果如何用于工作组标题与历史明细。任务识别沿用 CodeAgent 方言，分组和展示由项目会话界面负责。

| 所有者     | 公开面                                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 标准线协议 | 方法、报文结构和通用报文校验。见 [`contracts/acp/`](../../src/contracts/acp)                                                                                                                                                 |
| ACP 连接   | 创建连接和连接池、协议通道与租约、请求和传输错误。见 [`service.ts`](../../src/plugins/acpConnection/service.ts)、[`types.ts`](../../src/plugins/acpConnection/types.ts)                                                      |
| ACP 运行时 | 会话创建、释放、恢复与目录查询，标准化通知和方言扩展。见 [`service.ts`](../../src/plugins/acpRuntime/service.ts)、[`types.ts`](../../src/plugins/acpRuntime/types.ts)、[`events.ts`](../../src/plugins/acpRuntime/events.ts) |
| Project    | 将事件投影为消息、子代理和差异展示。表单队列、字段校验和界面由 `interactions/` 管理。见 [`project`](../../src/plugins/project)                                                                                               |

**选择 ACP 接入的 Agent 通过同一套标准协议与 AAW 对话。方言是可选的翻译器，只给选中的 Agent 增加对其专有消息和字段的支持。** 例如，使用 ICode 时，创建会话、发送消息和接收回复仍走标准 ACP。收到 ICode 专有的提问请求时，方言才把它翻译成 AAW 的问答卡，并把用户的答案按 ICode 要求的格式回传。

## 物理连接额度与配置复用

Desktop 通过 `acpRuntime/sessions/connections.ts` 唯一一次建池，`acpConnection` 的 `SharedConnectionPool` 管理四个会话物理槽。普通会话、定时任务及其模型选项读取、Agent 切换共用会话额度。启动中、回收中和退出未确认的进程也占槽。服务拒绝第二次建池，单槽内部的故障修复先确认旧进程退出，再启动替代进程。

会话和临时诊断共用四条物理额度，正在启动及尚未绑定协议连接的传输也计入额度。测试连接、协议自检和深度探查由 Agent 服务互斥执行，物理额度用尽时提示稍后重试。底层传输确认退出后才归还额度，应用退出时会等待并清理迟到的启动结果。

会话菜单的手动刷新在当前已握手的 ACP 连接上打开独立的后台通道，以会话工作目录调用 `session/new`。模型列表来自当前 Agent 进程，返回后立即更新菜单，随后关闭临时会话，探测记录从 AAW 会话目录隐藏。并发不足时探测遵循现有请求调度。探测超时或关闭失败只回收临时通道。下一条普通消息发出前，项目会话把用户选择的模型交给当前 Agent 确认。

每种配置常驻两条物理连接，全局上限四条。只有常驻连接都在跑对话、新会话要等一轮回复结束，或不同配置需要独立连接时，才临时多开。加载会话、读取列表几秒内结束，新请求在常驻连接上排队，用户的请求排在后台预载之前，不为此起新进程。后台预载每条连接一次一个；会话一开始对话就不再算后台，同一条连接上的几个会话同时跑，只受该 Agent 的并发数限制。已绑定的会话继续在原连接上调度。新会话优先分到常驻连接。连接多于两条时，没有会话、排队和运行请求的那条连续空闲 60 秒后回收；仍留有会话的连接不回收。四条都已占用且同配置连接都在跑对话时，新会话等任一连接腾出位置再分配，不排到某一轮长回复之后；指定进程版本的调用方仍按原方式排队。

协议层按行读取进程输出，不是 JSON 的行记警告后跳过，行首 BOM 去掉后再解析，Agent 无需为此包装通道。适配器用 `createTransport` 包装进程通道时，包装后的通道登记来源进程，额度按同一物理进程只计一次。包装过程出错或放弃时，已启动的进程当场回收。[来源登记](../../src/plugins/acpConnection/lifecycle/transportLineage.ts)

同 Agent、同启动参数、环境变量、握手身份及并发配置的会话复用同一配置分区，远端会话和方言实例仍然独立。不同配置需要新槽时优先回收无租约的槽；全部占用时等待归还，不能增加第五个进程。临时模型读取使用同一准入入口，同项目及配置的并发读取合并为一次。

切换前台 Agent 时，普通会话按现有规则停止并释放租约，任务租约继续持有原配置。目标配置有空闲额度时先准备一条连接；满额时将建连延后到提交阶段。任务完成后释放旧配置，无需切换窗口或取消任务。切换面板展示实际启动和握手数量，不把每次切换误报为必须启动四条连接。

架构守卫见 `tests/architecture/acpPoolBoundary.test.ts`，运行行为见 `tests/integration/sharedConnectionBudget.test.ts` 和 `pooledRuntime.test.ts`。静态守卫限制建池次数和入口；行为测试记录实际存活进程峰值，覆盖并发、满额、切换、异常清理与退出。

## 方言怎么加载

1. **开发时注册。** 每个内置 Agent 有一份适配器，描述它的 ID、启动命令、可选的方言创建函数 `createDialect` 和可选的通道构造函数 `createTransport`。内置适配器随应用编译，登记在[内置注册表](../../src/plugins/agents/registry/builtins.ts)：ICode（ID `chrys`）、CodeAgent、Antigravity（`agy acp`，标准 ACP 直连）、Codex（`codex app-server`，通道把 Codex 原生协议桥接成标准 ACP）。[Antigravity](../../src/plugins/agents/enhancements/antigravity/README.md) · [Codex](../../src/plugins/agents/enhancements/codex/README.md)
2. **连接时按选择查找。** 用户在设置里选好 Agent，AAW 建立连接时用所选 ID 查找对应适配器。选内置 ICode 会找到上述注册项；选本机发现的 OpenCode 或自定义命令，则得到只描述如何启动进程的通用适配器。即使自定义命令填写了 `icode acp`，启用的仍是自定义配置。[查找逻辑](../../src/plugins/agents/registry/registry.ts)
3. **为会话创建方言实例。** 运行时通过 `AgentsService` 获取适配器与启动描述，创建 ACP 会话时调用 `adapter.createDialect?.(...)`。适配器提供这个函数时，该会话获得独立方言实例。双方通过 `initialize` 握手确认图片、历史加载等标准能力。[Agent 服务](../../src/plugins/agents/service.ts) · [连接装配](../../src/plugins/acpRuntime/sessions/connections.ts)

## 收到消息后谁处理

| Agent 发来的内容                      | AAW 怎么处理                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 普通回复文字                          | 通用 ACP 层解析为消息，显示在对话里。ICode 和其他 Agent 走同一路径。                                    |
| 标准工具更新，另带厂商专有字段        | 通用层先解析工具名称和状态。若当前方言认识额外字段，再为工具卡补充子代理进度等信息。                    |
| ICode 私有提问 `_chrys/request_input` | ICode 方言识别方法并调用问答面板。其他 Agent 的连接没有这个处理器，遇到这个私有请求会返回“方法不支持”。 |

界面只需要知道“这是一条消息、一次工具调用或一个问题”。厂商的方法名和字段含义由对应方言解释。[协议处理](../../src/plugins/acpRuntime/protocol/session.ts) · [ICode 方言实例](../../src/plugins/agents/enhancements/icode/chrysDialect.ts)

## 下一个 Agent 怎么接

1. **先跑标准连接。** 在设置中添加它的 ACP 启动命令，验证对话和所需的标准能力。如果这些能力已经够用，到这里就完成接入。Agent 不说 ACP 时，在适配器的 `createTransport` 里把它的原生协议桥接成标准 ACP 通道，上层照常使用，Codex 即此方式。
2. **有专有能力时再写方言。** 取一条真实协议样本，在 `src/plugins/agents/enhancements/<厂商>/` 中实现翻译。私有通知用 `translateNotification`，需要答复的私有请求用 `serverRequestHandlers`，给标准事件补字段用 `enhanceEvent`。只认领本厂商定义的内容。[接口定义](../../src/plugins/agents/types.ts)
3. **注册并做对照验证。** 为新 Agent 分配稳定 ID，在其适配器中提供 `createDialect`，加入内置注册表。分别以新适配器和通用自定义配置运行同一份样本：两边都应能完成标准对话，只有选中新适配器时才出现专有增强。[隔离测试](../../tests/plugins/agents/dialectWireIsolation.test.ts) · [能力覆盖矩阵](../../../docs/acp-coverage-matrix.md)
