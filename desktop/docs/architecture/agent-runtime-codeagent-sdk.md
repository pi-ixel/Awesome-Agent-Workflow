# Desktop 多运行方式架构与 CodeAgent SDK 接入方案

最新实现见 [agentRuntime 十领域重构方案](agent-runtime-design.md)和[验收记录](agent-runtime-validation.md)。本文保留原始接入记录和 SDK 接口编号。

2026-12-14。基于 Desktop 0.1.97 的代码结构和 [Issue #704](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704) 正文、20 条评论。以下区分已接入的功能与仍需真实服务确认的目标。

## 当前交付状态

**设置 → Agent** 直接列出「CodeAgent · ACP」和「CodeAgent · SDK」。两行分别编辑程序路径，升级时从旧路径初始化一次。尚未应用的路径单独保存，不影响正在使用的连接。默认使用 ACP，已有选择保留。

设置的 Agent 页左侧是列表、右侧是详情。点名称只看详情，点 ACP 或 SDK 行右侧的圆点立即弹出确认框。取消不会探测或连接目标。确认后检查在途任务，用一次正式连接完成握手和当前会话交接，成功才应用路径和运行方式。手动检测独立可用，检测成功不会自动切换。协议自检位于 ACP 的详情，深度探查在自检报告弹窗里发起。

SDK 在同一已核验服务上为原会话单独分配权限、订阅和取消信号，恢复时不再重复健康和认证查询。ACP 用已就绪的连接接管，切换后的列表刷新复用它，常规预热仍按原连接池策略执行。当前会话无法核验则保留原连接和草稿。其他会话按需打开，失败可用原 ID 重试。

| 范围         | 当前行为                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已接入       | 两个 Cordis 运行插件共用会话入口。SDK 支持列表、新建、历史、消息流、命令、模型、取消、问答、审批、分叉、重连核对和会话用量。状态卡中的 SDK 文件变更为会话汇总，不参与本轮撤销。                   |
| 资源与异常   | 同一宿主配置共享本机服务，同一目录复用事件订阅。SDK 不预建空会话。已发送但未收到确认的写请求保留为结果未知，不自动重发。                                                                          |
| 保留原有实现 | MCP 和技能管理页保留本机配置，并分开展示运行时清单及其作用范围。第 5 节逐项列出协议能力和验收目标，接口可访问不代表管理页已切换。未具备独占条件时禁止销毁实例。SDK 会话可归档，暂不提供永久删除。 |
| 远程与工具   | SSH 继续通过 ACP 下发本机 MCP。缺少任何必需的远程绑定时停止打开会话。SDK 核对多目录工作区，托管 MCP 经共享入口验证会话，SSH 仍需 ACP。                                                            |
| 仍需实测     | 企业证书、真实模型、工具隔离、跨模式双向续聊和进程树性能。Windows 启动协议依据 #716，集成测试使用本机模拟服务。                                                                                   |

### 本机自动接入

安装好 CodeAgent 并完成登录后，在「设置 → Agent」点「CodeAgent · SDK」。留空时从 PATH 查找 `codeagent`，也可以填写安装目录、Windows 包装器路径或实际程序路径。确认切换并连接成功后，新旧会话立即使用 SDK，切换不需要重启 Desktop 或手动设置 AAW 环境变量。ACP 仍用自己的程序路径、启动命令和连接池。

1. Rust 根据 [Windows CLI 1.2616.01 实测记录](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/716#issuecomment-7698577767) 解析安装目录。选 `codeagent.bat`、`codeagent.cmd` 或目录时重新读取 `current.json`，核对版本后定位 `versions/<版本>/bin/codeagentcli.exe`。指定真实程序时固定使用该程序。SDK 不执行包装器。仅为受管子进程清除大小写 HTTP 和 HTTPS 代理变量，安装目录存在 `custom/cert.pem` 时设置 `NODE_EXTRA_CA_CERTS` 和 `SSL_CERT_FILE`。没有该文件时保留已有证书设置。
2. Desktop 自动启动和重连时只传程序路径。Rust 将 `~/.cac` 解析为绝对路径，首次使用时创建目录，随后启动 `serve --host 127.0.0.1 --port 0 --config-dir <绝对路径>`。宿主忽略 `CODEAGENT_CONFIG_DIR`，仅在受管子进程中清除继承值。用户级历史、轨迹、凭据、技能和插件也使用同一目录。项目内的 `.cac` 和用户级单文件 `~/.cac.json` 保持原约定。原自定义目录的文件不会自动迁移或删除。服务分配端口和令牌。宿主在 30 秒内逐行读取标准输出，跳过启动日志和各组件事件，仅接受 `codeagent.server.ready`。就绪信息留在 Rust 内存中，不写发现文件，也不输出原始报文。
3. 核对直属子进程、实际镜像、回环地址和监听端口归属。就绪地址只有根路径时使用 `/api/v2`，已有前缀时保留。先检查公开的 `global/health` 健康状态和版本，再携带 Bearer 令牌查询一条项目会话列表（以配置目录为查询目录）。只检查响应是否为数组，不预建会话。认证失败不发布连接、不应用目标设置。
4. 同一程序和配置目录共享服务，显式切换时重新核验，避免升级或服务重启后复用过期句柄。自动启动、受管兼容、外部发现及复用连接都做健康、版本和会话列表认证检查。成功只代表本机接口可用，不保证模型网关可用。确认服务已退出后合并并发重连，重新订阅并核对历史，只重试读取。检测失败时保留当前连接、路径和默认接入方式。

### 兼容已有部署

显式提供 `AAW_CODEAGENT_DISCOVERY` 时，仍优先使用受信任的外部发现文件。其次兼容 `AAW_CODEAGENT_LAUNCH` 指定的旧版受管程序。它必须按约定写入含 `baseUrl`、`token`、`pid`、`configDir` 和 `version` 的记录。这两种方式保留记录中的 API 前缀。未指定两者时走自动接入。请勿分享发现文件、服务输出或令牌。

## 1. 决策与约束

- 两行共用 CodeAgent 身份。SDK 接管当前 Agent 的全部历史和后续任务。恢复、工具能力判断和列表由同一策略路由。切回 ACP 仍按登记来源恢复。SDK 通过真实兼容性和资源验收后再决定启用默认值，不替已明确选择 ACP 的用户改设置。
- 业务只依赖 Cordis 的 `agentRuntime` 契约。两个运行插件分别实现协议、资源和恢复。后续厂商接入已有能力只注册实现，新增业务语义才扩展契约。
- CodeAgent SDK 采用 Rust 对接本机 HTTP 与 SSE（服务端事件流）。复用现有 Tokio、reqwest。Desktop 管理兼容服务的发现、启动与释放。SDK 只预热服务，零预建会话，不进入 ACP 会话池。HTTP 保持连接与 ACP 会话池分开管理。
- 同一配置、同一执行环境优先共享服务。会话、工作区、工具授权各自隔离。断连先恢复状态，失败时由用户手动决定是否切换，不自动切换或重发。
- 已验证等价的能力优先走 SDK。现有 ACP 实现继续通过原适配器工作。未验证的写操作不同时调用两条链路。
- SSH 保持本机 Agent、本机 MCP、本机 ops-sidecar。远端只承担 SSH/SFTP 上的操作，不要求安装 CodeAgent，不新增 SDK 隧道。
- 先用模拟服务做契约测试，另交付真实环境验收脚本。模拟通过不能证明真实启动参数、权限隔离、并发或性能达标。

## 2. 当前依赖与目标

[装配图](cordis-plugin-dependencies.mmd) 中 project 和 optimization 通过 agentRuntime 使用已注册的实现。[会话协调器](../../src/plugins/project/sessions/sessionCoordinator.ts) 负责项目和会话生命周期。共享数据模型与错误语义在 [contracts/agent](../../src/contracts/agent/session.ts)，底层协议保留在各插件内部。

下图实线为调用，虚线为运行插件启动时向公共服务注册。注册次序由装配层保证，公共服务不反向导入具体实现。

```mermaid
flowchart TD
  UI[会话 / 工作流 / 定时任务 / 任务看板] --> P[project.sessions]
  P --> R[agentRuntime]
  O[optimization 独立会话] --> R
  A[agents 配置与身份] -->|读取已注册能力及探测| R
  C[acpRuntime] -.注册.-> R
  S[codeagentSdk] -.注册.-> R
  C --> X[acpConnection]
  X --> H[host / Rust ACP 子进程]
  S --> K[host / Rust CodeAgent 客户端]
  K --> L[本机 CodeAgent Server]
  P --> T[会话工具提供方]
  T --> M[remoteProject / 本机 ops-sidecar MCP]
  C -->|会话级工具绑定| M
  L -.待验证会话级隔离.-> M
  M -->|SSH / SFTP| F[远端项目]
```

| 归属                       | 负责                                                                     | 不承担                                        |
| -------------------------- | ------------------------------------------------------------------------ | --------------------------------------------- |
| agents                     | Agent 身份、设置、可用运行方式、配置校验入口                             | 不持有服务进程、协议探针或业务会话            |
| agentRuntime               | 注册与注销、按会话选择实现、能力快照、独立租约、统一事件与错误、按序关闭 | 不实现第二套连接池、历史库或厂商分支          |
| project                    | 本地索引、草稿、项目归属、消息投影、工具绑定、审批 UI、轮次及未读        | 不发协议方法、不解析厂商事件                  |
| acpRuntime + acpConnection | 保留唯一 ACP 建池点、握手、方言、取消宽限、预热、隔离进程及回收          | 不为 SDK 分配槽位                             |
| codeagentSdk               | 会话与扩展能力映射、SDK 事件归一化、断线对账                             | 不持有原始认证令牌，不读写 ACP 连接           |
| Rust host                  | 管理本地服务与所有权、认证、请求流、订阅、限流和进程退出                 | 不允许 WebView 任意指定 URL、认证头或进程参数 |

保留工作流、定时任务等经 project 创建会话的入口。工作流引擎自己的 NDJSON 通道保持不变。保留 `watchTurns`、`watchEvents`、`turn_ended` 对消费者的业务语义。隔离优化任务继续使用专用租约，缺少必要扩展能力时明确标明不可用。

## 3. 代码入口

- [RuntimeProvider 与 AgentRuntimeService](../../src/plugins/agentRuntime/service.ts) 定义注册、探测和关闭。运行插件通过 Cordis 注册，注销时移除原注册与待提交的切换。
- [RuntimeResources 与 SessionPort](../../src/plugins/agentRuntime/types.ts) 定义准备、切换、新建、历史加载、监听、发送、取消、恢复与释放。注册表记录会话所属实现，后台任务不会改变前台选择。
- [SessionExtensions](../../src/plugins/agentRuntime/core/extensions.ts) 按已绑定会话提供上下文、Diff、子任务、命令、摘要和回退。业务调用方不能替换目录或会话 ID。管理和写操作需要单独的界面与验证。
- [SessionError](../../src/contracts/agent/errors.ts) 提供通用失败语义。插件区分未派发、明确拒绝、不支持和结果未知。收到派发回执后仍等待会话终态。应用退出由装配层协调，关闭单个会话不销毁共享服务。

## 4. 身份、生命周期与恢复

| 层次              | 区分依据                                                                                         | 关键行为                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| 用户侧 Agent 身份 | 保留 [agentSelectionKey](../../src/plugins/agents/registry/selection.ts) 既有格式及稳定 Agent ID | 切换方式不以 SDK 命令重算草稿键，保留项目、手动标题、未读、归档、最近活动和定时任务归属           |
| 会话归属          | 现有项目与会话元数据，增记来源运行方式、原生 ID、经验证的别名                                    | 存量 CodeAgent 记录按 ACP 解释。跨模式核对配置、项目、工作目录和原生会话 ID，不按消息内容匹配会话 |
| Server            | 用户、可执行文件及兼容版本、规范配置目录、实际影响运行的环境和凭据配置身份                       | 同键合并并发启动，不用会话 ID 作服务键。环境分区不记录明文密钥                                    |
| 工作区            | 服务实例代次、实际 directory、workspace 标识及 worktree                                          | 同路径不同工作区或不同 SSH 项目不可混用。服务启动 cwd 不代替会话目录                              |
| 事件与请求        | 工作区、sessionID、轮次、messageID、partID 或 requestID                                          | 旧代事件失效，子任务按父子关系归属，审批不得跨会话回答                                            |

沿用[会话存储](session-storage.md)的跨项目锁和本地首屏。历史先显示本地数据，后台只查询当前运行方式，按经过验证的身份去重。未知错误、服务未安装和索引暂时为空均不删除记录。冲突 ID 必须先隔离来源再写入现有索引，无法唯一判定时保留原入口。切换前等待在途任务和审批结束或让用户明确停止，确保同一会话同一时间只有一个写入方。

### 4.1 启动与服务所有权

1. 仅选用 SDK 时在首屏之后异步准备服务。不发 `session.create`，不为每个项目预建会话。并发准备共享一次发现与启动，失败清理未就绪句柄。
2. 只接受本机回环服务。按可信发现记录核验进程、配置目录、身份、版本和健康结果。请求禁用系统代理和重定向，令牌仅留 Rust，错误、日志、诊断包脱敏。无法核实的服务不接管。
3. 复用外部实例只持有连接；自启实例记录进程句柄和所有权。末个租约退出仅释放会话资源。仅在明确独占且无其他用户时销毁项目实例或关闭自启服务。外部服务、其他项目和其他窗口的任务均不能被顺带终止。
4. 自动接入的协议约定集中在 Rust 启动器和发现模块。路由只追加相对路径，不重复拼接版本。新版本的声明、凭据和接口需用实机验证，不猜测端口或扫描其他进程。

#### 项目目录与工作区

AAW 统一传递实际工作目录 `cwd` 和项目配置的 `additionalDirectories`。Git worktree 使用核验过的工作树路径。旧会话的路径缓存只用于历史文件展示，缺少缓存不阻止切换。待应用和历史目录不能据此获权。

- 单目录新建时省略 `workspaceID`。恢复时，空绑定和 `default` 表示使用实际目录。历史、事件、Fork、删除都不查询 `/workspaces/default`。技能按目录查询。
- 多目录按主目录和全部关联目录匹配工作区。查询会翻页，如果列表缺少目录信息，就按 ID 读取详情。只有没有匹配项时才调用 `POST /workspaces`，并再次读取返回的工作区。不能用列表中的第一个同名目录代替完整匹配。
- 同一 CodeAgent 配置、项目主目录、实际工作目录和关联目录集合共用一个工作区。关联目录顺序不影响复用。由 Rust 的 `project_workspace.rs` 合并并发初始化，在 AAW 数据目录 `agents/codeagent/runtimes/sdk/workspaces/` 持久化映射。新服务首次使用时核对 ID 和目录，映射失效再查找。服务不可达时停止创建。刷新、发送和切换同项目会话无需再查工作区列表。会话身份、草稿、事件和工具授权保持独立。
- 正在回复或等待审批时等本轮结束。切换时先恢复当前会话，交接完成才释放原连接。历史由 Agent 管理，AAW 不逐条比对消息，也不提前检查其他项目。

#### 旧多目录会话如何恢复

[#766](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/766) 覆盖所有多目录项目。CodeAgent 1.2616.01 的本机文件格式按 [#748 第 6.1 节](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/748#issuecomment-7759671774) 处理。补绑条件与项目名、目录位置、附加目录个数无关。单目录和绑定已匹配的会话无需修改原件。

1. 优先恢复当前会话。原生会话的工作区为 `default`、已确认只有主目录，或工作区详情明确返回 404 时，按项目查找完整工作区。确认失效后清除对应的内存和本地映射。会话 404、鉴权失败和超时不触发补绑。已有非空关联目录却不匹配时不改写。
2. 同主目录创建返回旧的空范围工作区时，先确认没有进行中的回复、待提交事务或其他服务写入，再协调受管服务退出。原生会话头能证明只有本项目引用该工作区时，备份 `~/.cac/state/codeagent-server.jsonl` 并原地补齐 `additional_roots`，保留 ID、环境和授权。其他项目也在使用或无法确认独占时追加独立记录。重启后核对服务、工作区和落盘记录，失败回滚。其他空闲会话的句柄继续可用，外部服务不由 AAW 重启。
3. 独占当前 `~/.cac/projects/<slug>/<sessionId>.jsonl`，分块生成备份和替换文件。会话身份记录引用项目和工作区，读取旧记录时清除重复的关联目录字段。只替换唯一 `system/init.workspaceID` 的字符串值，保留原始正文、BOM、换行和未知字段。使用原 ID 重新读取会话和历史，建立本地记录后再确认。切换候选在交接时确认。确认前禁止发送或代答审批。
4. 当前会话确认补绑或正常打开后，后台从 AAW 的 CodeAgent 会话索引选取同项目旧会话，按原 ID 逐个独立补绑。按 [#766 F1](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/766#issuecomment-7797694554) 在本项目及同 ID 的其他项目中核对消息快照。旧目录、ACP 或 SDK 目录任一处存在 `messages.json` 才计入该项目，多个目录只算一次。不读取消息正文，不删除空壳、草稿或改动侧栏索引。没有可确认归属、多个项目有消息快照、实际工作目录不同的文件不改动。每批只解析一次工作区配置，提交时核对文件版本。先处理空闲文件，再持续重试占用项直至释放或本次服务退出。缺失或无法辨认的会话不标记为迁移成功，下次打开项目再试。全部完成后记录本次迁移的工作区 ID，重启时跳过已完成的批次。此后 ACP 新产生的未绑定会话在首次用 SDK 打开时复用项目工作区。
5. 未确认就关闭或恢复失败时按摘要回滚。进程异常退出后，下次打开先恢复未完成的事务。有外部追加时不覆盖。个别失败可单独重试，已成功的其他会话继续可用。

隔离回归覆盖一个与多个附加目录、同主目录分页匹配、创建碰撞、进程重启、另一会话占用、核验失败和外部写入。真实 CodeAgent 验收可用 `./scripts/test-agent-runtime.ps1 -RealCodeAgent -MultiDirectory`，仅使用新建的临时配置和会话，产生三次模型请求。还需在真实旧会话上检查关联目录可读、草稿保留和 ACP 双向续聊。

`projectID` 和正常审批的 `permission_mode` 均可能是 `default`，不得用它们构造工作区请求。HTTP 404 只附带接口名，便于区分会话、工作区、历史和事件订阅错误。

### 4.2 发送、流式消息与取消

1. 每个活跃项目实例共享一条 `event.subscribe`，先建立监听再发消息。全局流只处理必要的跨实例事件。同一事件不从两路重复投影。限制事件队列与历史分页，积压时合并同一片段的连续增量，审批、错误和终态不能丢。
2. 每轮分配本地标识并关联可用的原生消息 ID。先登记待发送，再调用 `promptAsync`。HTTP 204 只表示接收；事件可能早于响应。会话内串行派发，不阻塞其他会话。
3. `message.part.delta` 追加到对应字段，完整 `message.part.updated` 覆盖同一片段。按事件 ID 去重，不按文本去重。推理与工具各有独立片段，删除、重放和子任务更新必须可重复处理。
4. 匹配该轮活动证据后才处理 idle。合并 `session.status idle` 与 `session.idle`，错误保留原因，迟到的 idle 不结束下一轮。取消仅对目标会话调用 abort，等实际终态后释放写入权，超时进入状态核对，不杀共享 Server。
5. SSE 断开后，保留界面与草稿，退避重连。先接入新流并暂存新事件，再对照 status、messages、待审批和待答问题，按完整片段和稳定 ID 合并。不能证明增量是否已包含时重取该片段的完整消息，禁止盲目拼接。没有文档保证的断点续传或幂等性，不能自动重发 prompt、命令、审批或分叉。恢复失败提供重试和手动切换入口。

新会话从项目配置读取模型，缺少配置或请求失败时再查询全局配置。无法唯一匹配时只沿用本项目仍可用的手选模型，否则显示「选择模型」。用户可以直接发送，首次回复后显示实际模型。上下文优先使用会话返回的容量，缺失时只用当前选中模型的上限。每轮使用共用的用量卡，未核实的整轮数据留空并标注「待核实」，可逐条查看消息明细。

SDK 保持正常审批模式。AAW 的「自动放行」只对当前会话中已识别且具有明确目标的审批请求回答一次。工具调用标识可缺省，会话和请求标识必须有效。未知操作、范围不明确的操作和「每次询问」仍由用户确认。

- Bash 事件的 `patterns` 可能为空，清单里也可能只有 `addRules` 建议。此时使用 `metadata.command` 核对本次命令，自动答复只发 `once`，不写授权规则。危险标记、调用身份冲突或无有效目标时保留人工审批。
- 同一会话按类型和请求 ID 合并推送、恢复清单与轮询结果。字段顺序、建议规则和调用标识的补充不重开弹框。按 Esc 明确拒绝本次审批。内部撤回、停止、重连和旧界面清理不代表用户拒绝。无法确认已发答复的结果时不自动重发。

草稿阶段只预读项目的模型与命令清单。普通消息在用户提交后创建会话、绑定事件流并发送，不等待两份清单。以 `/` 开头的命令等待命令清单以确定路由。显式加载、分叉和定时任务仍会等待目录就绪以校验模型。清单迟到时只更新原会话。

恢复时若仅末条消息发生变化且分页锚点仍在，复用已读取的历史前缀。先处理本轮错误，再消费暂存的结束事件。审批及提问按连接、项目目录、工作区、会话和请求标识记录未确认答复，替换会话对象后也不重复答复。

### 4.3 SSH 项目与本机 MCP

同一启动配置复用一个原生 `serve`。创建进程时通过 `--plugin-dir` 注册临时公共入口 `plugin:aaw:session`，会话端点、凭据和浏览器授权留在各自的 Rust 会话里。公共清单只提供列出和调用工具两种操作。关闭会话会撤销对应的转发，其他会话继续使用同一进程。

可视化、任务看板和浏览器由 Rust 核对本机登记的端点和凭据。仅恢复旧会话时，如果临时插件仍等待连接，每个进程最多用独立临时目录创建一次空会话。先核实新会话身份，删除并查验已清理后才继续连接，不发送模型消息。

每次转发先核验当前进程和会话的写入连接，再把请求元数据与已认证事件流中的本次工具调用、参数和运行状态逐一匹配。HTTP 请求先到时，最多等 300 毫秒接收对应事件，超时、重放或撤权均不转发。调用凭证一次有效，缺少来源就拒绝转发。模型参数、当前焦点、目标令牌和 `Mcp-Session-Id` 均不能单独确定调用方。只有连接状态时显示可用性待核实。当前 `_meta.sessionID` 和 `_meta.callID` 是回环测试的候选约定，仍需 T04～T06 验证真实客户端。

现有 [project 目录映射](../../src/plugins/project/index.ts) 将虚拟远端路径映射到本机用户数据目录下的 `remote-projects/<projectId>`，用于会话状态和说明文件，不镜像源码。[remoteProject 工具绑定](../../src/plugins/remoteProject/session/sessionBridge.ts) 为每个远端根目录注册本机 HTTP MCP。实际远端读写及命令由本机 ops-sidecar 经 SSH/SFTP 完成。

- 按项目、SSH 连接、根目录、会话绑定工具，关联目录要求同一 SSH 连接。按绑定令牌路由审批，重连、恢复和分叉重新校验，撤销旧绑定。保留远程项目禁用本机整轮 Diff 与浏览器本地根目录的约束。
- [sessionTools](../../src/plugins/project/sessions/sessionTools.ts) 会记录可选工具提供方异常，允许跳过可选工具。单根和多根远端 MCP 均为必需工具，绑定不完整即停止派发并解绑已成功部分。不能退回本机文件或命令工具。
- #704 的 session.create 未列会话级 MCP 参数。promptAsync.tools 是工具开关。mcp.add 带持久配置作用域，不能直接等同于 ACP 按会话注入，严禁将临时令牌写入共享配置。需验证 SDK 能否做到临时工具注入、禁止本机工具、同项目不同会话隔离及可靠撤销。浏览器等动态 MCP 同样验证。
- 如果上述隔离未通过，SDK 模式在该项目明确提示限制，保留草稿，允许用户明确选择本机 ACP。禁止静默切换或改在远端部署 Server。

## 5. #704 接口逐项映射

共 55 个 HTTP 操作（含两个 SSE 流）和 5 个 Launcher 方法。链接指向对应原文。表中列出的路径是文档相对路径，Launcher 是 SDK 辅助方法。Rust 复现所需行为，五个方法共用服务生命周期逻辑。管理类操作需要显式触发。接口评估范围与默认开放范围分开。

消息接口遵循 [CodeAgent 1.2616.01 实测结果](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/733#issuecomment-7723776699)。历史加载和重连都由 [消息页解析](../../src/plugins/codeagentSdk/sessions/messagePage.ts) 读取 `{ data, cursor: { previous, next } }`，拒绝旧数组。会话列表、审批和提问仍返回数组。

ACP 与 SDK 互切只恢复当前会话，其他项目在打开时按原 ID 加载。候选连接核对会话身份、实际工作目录和关联目录，完成订阅和历史加载。CodeAgent 负责原生历史，AAW 直接展示目标端回放。消息 ID、条数、正文、附件描述、技能标记和工具回显的跨协议差异不阻断切换。若原会话有消息而目标端没有回放任何消息或工具记录，保留原连接和草稿，本地缓存不能代替回放。交接本地草稿后，提交前再次确认会话身份、当前选中项和连接状态。项目名和会话尾号只在本机的失败提示中显示。

SDK 每页最多 100 条，从最新一页开始，把 `cursor.previous` 作为下一次的 `before`，直到它为 `null`。短页仍可能有更早的消息。各页按消息 ID 去重后按时间正序回放。如果游标失效导致中途返回 HTTP 200 空页、游标重复或消息属于其他会话，保留已有历史并提示重试。

[1.2616.01 合并回复样本](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/737#issuecomment-7725712315)中，一轮的思考、工具和正文可能来自不同原始条目。分页和分叉用合并消息的 `info.id`。回放与流更新共同使用 `part.messageID` 和 `part.id` 定位片段。片段未提供来源 ID 时继承消息 ID，明确提供不同来源 ID 时必须同时提供匹配的会话 ID。空来源、错误类型和跨会话片段都中止回放。

| 序号 | SDK 接口及依据                                                                                                             | 方法与路径                               | Desktop 用法和验收重点                                        |
| ---- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------- |
| 1    | [`global.health`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704)                                            | `GET /global/health`                     | 服务健康与版本，健康不等于会话可用                            |
| 2    | [`global.event`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704)                                             | `GET (SSE) /global/event`                | 跨项目状态与安装变更，避免与项目流重复显示消息                |
| 3    | [`global.config.get`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684468490)                | `GET /global/config`                     | 读取全局默认值，敏感项脱敏                                    |
| 4    | [`global.config.update`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684468490)             | `PATCH /global/config`                   | 明确用户操作才写差量，提示影响范围，更新后重查实例            |
| 5    | [`session.list`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                     | `GET /session`                           | 按目录与工作区后台同步，保留本地首屏                          |
| 6    | [`session.create`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                   | `POST /session`                          | 按需新建，传实际工作区、权限与模型，预热不调用                |
| 7    | [`session.get`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                      | `GET /session/{sessionID}`               | 按 ID 核对身份、目录及恢复条件                                |
| 8    | [`session.update`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                   | `PATCH /session/{sessionID}`             | 修改标题等元数据，手动标题优先                                |
| 9    | [`session.delete`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                   | `DELETE /session/{sessionID}`            | 仅显式删除经确认的原生会话，关闭标签不调用                    |
| 10   | [`session.status`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                   | `GET /session/status`                    | 恢复时核对 busy、idle、retry，不能单独判定某轮成功            |
| 11   | [`session.messages`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/733#issuecomment-7723776699)                 | `GET /session/{sessionID}/message`       | 按 before、limit 分页恢复消息和工具片段                       |
| 12   | [`session.promptAsync`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)              | `POST /session/{sessionID}/prompt_async` | 流式发送，204 后继续等待轮次终态                              |
| 13   | [`session.abort`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                    | `POST /session/{sessionID}/abort`        | 仅停止指定会话，保留已执行工具结果                            |
| 14   | [`session.command`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                  | `POST /session/{sessionID}/command`      | 派发已发现的斜杠命令，结果未知不重发                          |
| 15   | [`session.context`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                  | `GET /session/{sessionID}/context`       | 读取上下文用量，区分缺失与零值                                |
| 16   | [`session.fork`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                     | `POST /session/{sessionID}/fork`         | 按目标消息分叉，独立登记并重绑工具                            |
| 17   | [`session.diff`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                     | `GET /session/{sessionID}/diff`          | 用 messageID 查询，先对照每轮变更与并发归属                   |
| 18   | [`session.summarize`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                | `POST /session/{sessionID}/summarize`    | 上下文压缩完成后刷新历史和用量                                |
| 19   | [`session.children`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                 | `GET /session/{sessionID}/children`      | 按父会话展示子任务，避免混入普通列表                          |
| 20   | [`session.revert`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684473766)                   | `POST /session/{sessionID}/revert`       | 按消息或片段回退，确认文件影响后再开放                        |
| 21   | [`workspaces.list`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684480589)                  | `GET /workspaces`                        | 分页查找已存在的工作区                                        |
| 22   | [`workspaces.create`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684480589)                | `POST /workspaces`                       | 按实际 cwd 与已授权 additional_roots 创建，环境和策略参与隔离 |
| 23   | [`workspaces.get`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684480589)                   | `GET /workspaces/{workspaceId}`          | 核对已有工作区与项目映射                                      |
| 24   | [`workspaces.agents`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684480589)                | `GET /workspaces/{workspaceId}/agents`   | 枚举该工作区可选 Agent                                        |
| 25   | [`workspaces.commands`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684480589)              | `GET /workspaces/{workspaceId}/commands` | 按工作区更新命令候选                                          |
| 26   | [`workspaces.skills`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684480589)                | `GET /workspaces/{workspaceId}/skills`   | 查询当前工作区技能                                            |
| 27   | [`workspaces.tools`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684480589)                 | `GET /workspaces/{workspaceId}/tools`    | 核对实际工具清单与权限范围                                    |
| 28   | [`find.files`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684483474)                       | `GET /find/file`                         | 可选项目查找，沿用 Desktop 路径授权，不替换远端搜索           |
| 29   | [`event.subscribe`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684485561)                  | `GET (SSE) /event`                       | 项目级流，按会话与消息片段分发                                |
| 30   | [`permission.list`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684487925)                  | `GET /permission`                        | 恢复未决审批                                                  |
| 31   | [`permission.reply`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684487925)                 | `POST /permission/{requestID}/reply`     | 按请求 ID 与授权范围作答，不扩大为始终允许                    |
| 32   | [`question.list`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684489840)                    | `GET /question`                          | 恢复未答问题                                                  |
| 33   | [`question.reply`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684489840)                   | `POST /question/{requestID}/reply`       | 提交结构化答案，等待写入确认                                  |
| 34   | [`question.reject`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684489840)                  | `POST /question/{requestID}/reject`      | 独立拒答，保留取消和拒绝区别                                  |
| 35   | [`provider.list`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684491567)                    | `GET /provider`                          | 发现可用模型与供应商                                          |
| 36   | [`provider.auth`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684491567)                    | `GET /provider/auth`                     | 读取认证方式，不将其视为登录完成                              |
| 37   | [`config.get`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684493189)                       | `GET /config`                            | 读取项目配置                                                  |
| 38   | [`config.update`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684493189)                    | `PATCH /config`                          | 明确范围后更新项目配置，读回核对                              |
| 39   | [`config.providers`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684493189)                 | `GET /config/providers`                  | 读取项目中实际生效的供应商摘要                                |
| 40   | [`mcp.status`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684495015)                       | `GET /mcp`                               | 获取管理状态，检测成功仍须验证工具可用                        |
| 41   | [`mcp.add`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684495015)                          | `POST /mcp`                              | 持久 MCP 管理，显式指定范围和覆盖策略，禁用临时凭据写入       |
| 42   | [`mcp.remove`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684495015)                       | `DELETE /mcp/{name}`                     | 按名称和归属移除，避免删除外部配置                            |
| 43   | [`mcp.connect`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684495015)                      | `POST /mcp/{name}/connect`               | 请求连接后核对状态和可用工具                                  |
| 44   | [`mcp.disconnect`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684495015)                   | `POST /mcp/{name}/disconnect`            | 断开指定连接，提示共享范围                                    |
| 45   | [`skill.list`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684496408)                       | `GET /skill`                             | 读取有效技能目录                                              |
| 46   | [`skills.add`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684498080)                       | `POST /skills/add`                       | 安装前核实管理权限与覆盖，禁止静默提权                        |
| 47   | [`skills.remove`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684498080)                    | `DELETE /skills`                         | 确认来源和范围后卸载                                          |
| 48   | [`skills.exists`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684498080)                    | `GET /skills/exists`                     | 安装前检查是否存在                                            |
| 49   | [`skills.enable`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684498080)                    | `POST /skills/enable`                    | 启用并核对生效范围                                            |
| 50   | [`skills.disable`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684498080)                   | `POST /skills/disable`                   | 禁用后核对已加载清单                                          |
| 51   | [`instance.dispose`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684499946)                 | `POST /instance/dispose`                 | 仅可销毁明确独占的空闲项目实例                                |
| 52   | [`app.log`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684501774)                          | `POST /log`                              | 仅显式诊断需要时写脱敏日志，默认不转发用户内容                |
| 53   | [`app.agents`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684501774)                       | `GET /agent`                             | 查询可用 Agent，和工作区内清单区分                            |
| 54   | [`command.list`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684503726)                     | `GET /command`                           | 查询命令及参数，工作区有覆盖时以实际范围为准                  |
| 55   | [`createCodeAgent`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684505676)                  | Launcher                                 | 应用入口语义，组合准备服务和客户端，不额外启动                |
| 56   | [`createCodeAgentServer`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684505676)            | Launcher                                 | 服务句柄及关闭语义，区分自建和外部                            |
| 57   | [`CodeAgentLauncher.start`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684505676)          | Launcher                                 | Rust 启动器行为对照，需实证启动协议                           |
| 58   | [`CodeAgentLauncher.connectOrStart`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684505676) | Launcher                                 | 发现与启动互斥，防同配置并发重复拉起                          |
| 59   | [`CodeAgentLauncher.discover`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684505676)       | Launcher                                 | 核验发现记录、进程与版本，不接管外部服务                      |
| 60   | [`server.reload`](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684507346)                    | `POST /server/reload`                    | 按 scope 与 types 定向热加载，失败保留配置并提示              |

[公共类型](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684509015)和[事件附录](https://github.com/pi-ixel/Awesome-Agent-Workflow/issues/704#issuecomment-7684510596)用作契约样例依据。注意新建会话的模型字段为 `id`，发送时为 `modelID`。分别映射。工作区名称、工作区 ID 和目录也分别传递。

## 6. 迁移顺序与回退

| 步骤           | 改动                                                                                                              | 退出条件                                                                      |
| -------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1 固化现状     | 收集现有 ACP 行为、事件样例及资源基线。同步准备模拟服务和真实 Launcher 所需资料                                   | ACP 的前后台、探测、审批、取消、恢复可重复验证                                |
| 2 提取公共接口 | 抽出能力、错误、事件、MCP 描述和会话租约。ACP 作为第一个实现，迁移 project、optimization、agents 探测和 bootstrap | 仅启 ACP 时无回归，现有建池约束保留，业务不导入 ACP 类型                      |
| 3 接入 SDK     | Rust 服务管理与 HTTP/SSE，独立运行插件，设置中分行选择 ACP 或 SDK，显示探测状态、版本、错误和重试                 | 模拟服务下覆盖全表，原生 Desktop 经真实 IPC 完成两路契约测试                  |
| 4 接入扩展     | 按能力迁移历史、Diff、上下文、子任务、MCP、Skills、命令、模型及管理页；单独验收远程工具隔离                       | 各能力有支持、明确不支持、异常三类行为。现有文件解析与 ACP 私有能力按来源保留 |
| 5 真实验收     | 真实 SDK、ACP 双向历史验证，SSH 回环、长期运行、资源对比                                                          | 逐项记录通过、失败、未测及版本。未满足条件的能力不宣称可用，保留 ACP 选择     |

回退采用手动切换接入方式或停用有问题的能力。已创建的 SDK 会话保留原始来源和历史；不自动重放未确认的写请求，不删除新旧数据，不强制把 SDK 会话交给 ACP。

## 7. 架构测试

1. 更新 [Cordis 架构测试](../../tests/architecture/cordisArchitecture.test.ts)、依赖图源及文档。禁止业务插件直接或通过再导出引入协议包、厂商类型和厂商事件。扫描类型导入与动态导入，新增插件默认纳入。用违规样例验证守卫确实失败。
2. 扩展 [ACP 池守卫](../../tests/architecture/acpPoolBoundary.test.ts)。保留 ACP 唯一建池点。公共服务和 SDK 不得引用连接池；SDK 预热路径统计 create 调用数必须为零。模型探测的行为由契约测试验证。
3. 扩展 [增强边界](../../tests/architecture/enhancementDependencies.test.ts)。禁止通用层按 Agent 名称选择厂商实现。只有 SDK 实现与对应宿主模块识别服务路径、令牌和 SSE 类型。用一个测试实现验证注册、能力发现、停用和注销均无需改业务插件。
4. 保留 [技能扫描时序](../../tests/architecture/skillScanBoundary.test.ts) 的 ACP 握手顺序。SDK 测试独立验证服务就绪和技能发现。更新 bootstrap 与项目测试夹具，必须经过实际注册和解析，防止单测绕开公共入口。
5. 定时任务、工作流节点、任务看板、优化任务、工具子会话、轨迹和诊断均跑公共契约。检查旧监听器释放、审批写入确认、项目切换、插件卸载、进程退出和 SDK 缺失时 ACP 独立可用。

## 8. 验收用例

模拟服务运行在随机回环端口，使用临时配置与项目，提供请求记录、事件脚本、断流、延迟、错误及实例重启。55 个 HTTP 操作按表验证方法、路径、作用域、请求体、响应和失败语义；5 个 Launcher 方法用受控测试进程覆盖。两种实现共用业务断言。以下是需要额外联测的行为。

| 编号 | 场景与操作                                                             | 预期结果                                                                       |
| ---- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A01  | SDK 选中后启动，两个窗口同时开同配置的三个本地项目，尚未发消息         | 在受控环境只启动一个服务，未创建会话，ACP 池不增长。本地历史不等待服务         |
| A02  | 更换配置目录、二进制、环境或凭据身份                                   | 不错误复用；重新选择原配置能安全恢复                                           |
| A03  | 已运行外部实例，另测错误版本、非法地址、失效令牌和端口复用             | 仅复用核实通过的实例；退出后外部服务仍可用，日志无秘密                         |
| A04  | 实例启动超时、准备期间切换、服务异常退出                               | 旧会话保持可用，失败的准备可重试，没有遗留订阅或重复进程                       |
| B01  | 同时运行两个前台会话、定时任务、工作流，交错返回相同片段 ID            | 文本、推理、工具、用量、未读和子任务均归属正确，后台不抢焦点                   |
| B02  | SSE 跨字节拆分中文、多行 data、心跳、未知类型，完整快照与重复增量交错  | 无乱码或重复，未知非关键事件可忽略，完整快照校正同一片段                       |
| B03  | 事件先于 204，或 204 后立即断流，恢复时同时收到两种 idle               | 无重复提交或提前结束，每轮只发布一次结束事件                                   |
| B04  | 工具已写文件但响应丢失；断流期间审批、提问仍待处理                     | 对账恢复内容及未决项，文件只写一次。无法确定结果时明确告知                     |
| B05  | 一轮取消期间另一会话持续生成，旧 idle 晚于下一轮到达                   | 仅取消目标轮次，不杀共享进程，不误结束下一轮                                   |
| B06  | 两个项目同时发出同名审批，回复超时、拒绝、重复点击、重连再答           | 不串答、不扩大权限，确认写入后才清除，处理过的请求不再提交                     |
| B07  | 文本、图片、文件、工具、中文推理与子任务混发，加载多页历史             | 恢复前后顺序一致，历史重放不制造未读，不重复触发工具                           |
| C01  | ACP 存量会话含手动标题、草稿和未读，切换 SDK，重启再切回               | 侧栏身份不分裂，不丢草稿。只有可验证的映射才允许跨模式续聊                     |
| C02  | 两项目同名、不同 worktree、同 ID 不同历史；模拟服务未装和超时          | 不误认领、不静默删记录，仍可用原方式恢复                                       |
| C03  | 同文件被其他会话和外部编辑器修改，按 messageID 查 Diff，随后分叉、回退 | 比较实际文件和历史。未证实隔离前不替换既有 Diff，不承诺文件回滚                |
| C04  | 探测模型、变更项目配置、修改技能和 MCP 后定向重载                      | 核对生效范围、覆盖和审批，失败不重复写，不影响邻接项目                         |
| D01  | 单根 SSH、同连接多根、不同连接多根分别绑定                             | 前两者操作正确远端根，后者拒绝。远端未启动 CodeAgent，本机状态目录不被用作源码 |
| D02  | 同一 SSH 项目两会话，交错审批、断开、恢复、分叉、关闭                  | 令牌和工具隔离，过期绑定失效，关闭一个不影响另一个                             |
| D03  | 单根绑定失败，多根部分成功，工具无法隔离或授权被拒绝                   | 不派发远端操作，不改本机文件，不遗留临时绑定或持久令牌                         |
| E01  | ACP 连接池耗尽、模型刷新、后台晋升、独立优化任务、插件关闭             | 旧资源上限和复用语义不变；SDK 不争用槽位                                       |
| E02  | 连续 100 次打开和释放、断流重连及项目切换，随后退出                    | 会话租约、监听器、审批与工具绑定回到基线；无遗留自建测试进程                   |

### 真实环境与性能

- [输入框派发测试](../../tests/plugins/agentRuntime/sdkDispatchLatency.test.tsx) 分别测 Enter 与点击发送，从提交事件到模拟宿主收到首个请求及 `session.promptAsync`，记录首发和后续 30 次的 P95。模型和命令清单在采样期间不返回，每条消息只能提交一次。
- [Rust 回环测试](../../src-tauri/src/codeagent_sdk/tests.rs) 中的 `prompt_dispatch_does_not_queue_behind_provider_list` 以本机 HTTP 接收请求头为终点，保留真实监听进程校验。两项均不计上游模型生成时间，分段统计无法覆盖 WebView IPC 和真实服务响应。

在 desktop 下运行 [验证脚本](../../scripts/verify-codeagent-sdk.ps1)。模拟模式启动本机测试服务，使用 Rust 宿主、Tauri Channel 和本机 HTTP/SSE。真实模式默认只检查健康、认证、列表、订阅和状态，不发送消息。`-ExerciseSession` 会创建真实测试会话和发送消息，可能消耗模型额度，需使用隔离配置。脚本没有自动启动原生窗口或登录远端。

```powershell
./scripts/verify-codeagent-sdk.ps1
./scripts/verify-codeagent-sdk.ps1 -Mock
./scripts/verify-codeagent-sdk.ps1 -MockLegacy
./scripts/verify-codeagent-sdk.ps1 -BinaryPath $exe -ConfigDir $isolatedConfig -DiscoveryPath $record
./scripts/verify-codeagent-sdk.ps1 -BinaryPath $exe -ConfigDir $isolatedConfig -LaunchArgs $confirmedArgs -ExerciseSession
```

模拟联调分别验证标准输出与 v2 接口（`-Mock`）、旧版发现文件与 v1 接口（`-MockLegacy`）。每轮使用 1 个受管服务进程，0 个预建会话，6 次消息派发。覆盖跨目录回复拒绝、断线核对、取消、丢失回执、共享实例销毁保护与退出回收。另有 [注册与切换回归](../../tests/plugins/agentRuntime/registry.test.ts)、[会话来源回归](../../tests/plugins/project/sessions/runtimeSource.test.ts) 和 [接入设置界面测试](../../tests/visual/agentRuntime.pw.ts)。

以下是需要真实环境继续执行的验收项。

- 先确认 CLI 启动、认证、服务发现、版本及退出所有权，再用固定样本执行 ACP 创建 → SDK 读取和续聊、SDK 创建 → ACP 恢复。核对原生 ID、消息、附件、目录、草稿和未读。双向独立判定。
- 在本机回环 SSH 上用两个远端测试根和一份本机哨兵文件，覆盖读写、执行、拒绝审批和断开恢复。校验远端预期改动及本机哨兵哈希，检查共享配置中无会话令牌。
- 同机、同版本、同工作区和模型，冷启动与热启动分开，分别测 1、2、4 并发。每种模拟工作负载重复 30 次，记录中位数和 P95。真实模型单列网络等待、请求次数及失败，禁止用模拟结果代替。
- 统计本地列表首屏、服务就绪、发送到受理、首个可见增量、取消到停止、断线恢复、进程数、进程树 CPU 与私有内存。外部复用服务单列，防止少算。功能硬门槛为零串会话、零重复副作用、零预建 SDK 会话、零误杀外部服务。性能以 ACP 同条件实测为基线，明显退化须定位并复测后才考虑调整默认方式。
