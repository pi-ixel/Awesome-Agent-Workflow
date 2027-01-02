# AGENTS.md

AI 编码代理在本项目工作的指南。本文件只承载项目模型、目录地图与验证门禁；细节一律以被链接的权威文档为准，避免两处漂移。

## 1. 项目概览

AAW Desktop 是 AI Agent Workspace：通过共享会话服务承载 ACP（Agent Client Protocol）和本机 CodeAgent SDK 会话，采用 Cordis 插件化架构，提供文件 / Git / 终端 / 文档等面板生态，内置通用工作流引擎，持续接入新能力。

**给 Desktop 加功能 = 写插件**：业务能力以 Cordis 插件形式装配进 `src/plugins/`，不写散装代码、不绕过插件依赖规则。

**复用优先**：界面、基础能力与业务功能都先查既有实现——UI 层查共享控件与语义 token，基础能力查 `src/shared/`、host 服务与 `src-tauri/` 既有命令，业务功能查既有插件；已覆盖就复用或组合，未覆盖才新建，不为迁就复用改变功能边界。

## 2. 目录地图

| 目录                                                                      | 是什么                                                                | 技术栈              |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------- |
| `src/plugins/`                                                            | Cordis 插件（34 个），全部业务能力所在                                | TypeScript          |
| `src/contracts/`                                                          | 协议契约与报文校验（含标准 ACP 协议 `acp/`）                          | TypeScript          |
| `src/shared/`                                                             | 跨插件共享代码与主题样式（token 源在 `styles/index.css`）             | TypeScript + CSS    |
| `src/bootstrap/`                                                          | 启动装配层                                                            | TypeScript          |
| `src-tauri/`                                                              | Rust 桌面壳：Agent 子进程、自动更新、通知、面板原生运行时             | Rust                |
| `services/workflow-engine/`                                               | 通用工作流引擎服务（独立进程）                                        | Rust                |
| `services/question-tracker/`                                              | 工作流问题池 MCP，保留 Windows 和 Linux 预编译文件                    | Go                  |
| `services/presentation/`、`services/voice-input/`                         | 演示文稿编辑器和本地语音输入                                          | Rust                |
| `services/agent-browser/`、`services/ops-sidecar/`、`services/deskpilot/` | 浏览器、运维和桌面操作组件                                            | 外部依赖与分发资源  |
| `skills/tool-dev/`                                                        | 工具开发指南和参考卡，运行 `npm run tools:guide-skill` 从前端真源生成 | Markdown、JS        |
| `tools/`                                                                  | 工具调试与 Java 导航验证                                              | JS、Rust            |
| `tests/`                                                                  | 分层测试：`architecture/`、`plugins/`、`integration/`、`visual/`      | Vitest + Playwright |
| `scripts/`                                                                | 开发与构建脚本（dev-web、build-workflow-service 等）                  | Node                |
| `docs/`                                                                   | 文档：architecture / engineering / features / workflow / history      | —                   |

所有命令默认从仓库根目录运行。路径迁移只影响源码，不能改变安装目录内的资源名、更新标签和应用标识。

宿主和工作流的 Rust 测试分别位于 `src-tauri/` 与 `services/workflow-engine/` 各自 crate 内。

## 3. 架构：两个承重概念

### Cordis 插件

前端能力全部以插件组织在 `src/plugins/`（34 个）：account、acpConnection、acpRuntime、agentRuntime、agents、browser、codeagentSdk、configuration、deskpilot、diagnostics、documents、experiments、festival、git、host、marketplace、mcp、office、optimization、project、trace、remoteProject、scheduledTasks、skills、supervisor、taskBoard、terminal、tools、updates、visual、voiceInput、workbench、workflow、wrapped。每个插件声明服务、依赖与资源所有权；`workbench` 提供根界面、布局与导航，`host` 承载进程、文件等原生能力入口。

装配主链为 `project → agentRuntime`。acpRuntime 和 codeagentSdk 向公共服务注册，前者通过 acpConnection 使用宿主，后者通过 host 使用 Rust 本机服务。依赖图以 `docs/architecture/cordis-plugin-dependencies.mmd` 为源，`tests/architecture/cordisArchitecture.test.ts` 核对图源、文档表格与实际装配三者一致——改插件依赖必须同步 `.mmd` 与依赖文档，否则测试失败。

新增能力路径：确认既有插件与 `src-tauri/` 命令未覆盖需求后，创建插件并登记装配 → 更新依赖图 `.mmd` 与依赖文档 → 通过架构测试。详见 [Cordis 插件架构](docs/architecture/cordis-plugin-architecture.md)。

### ACP 与 Agent 方言

默认通过标准 ACP（JSON-RPC over stdio）连接 Agent。ACP 方言给选中的 Agent 增加专有消息支持。CodeAgent 也可在设置中选择 SDK 模式，共享会话数据放在 `src/contracts/agent/`。详见 [多运行方式架构](docs/architecture/agent-runtime-codeagent-sdk.md)。内置宿主为 iCode（适配器 ID 为 `chrys`，配置目录 `%APPDATA%/chrys`），ACP 启动命令为 `icode acp`。另内置 Antigravity（`agy acp`）与 Codex（`codex app-server`，由增强层把原生协议桥接成 ACP），见 `src/plugins/agents/enhancements/` 下各自 README。Rust 侧 `src-tauri/src/acp_process.rs` 管理 Agent 子进程，Windows 用 Job Object 管理进程树。

接入新 Agent 三步：先跑标准连接（不说 ACP 的用适配器 `createTransport` 桥接）→ 有专有能力时在 `src/plugins/agents/enhancements/<厂商>/` 写方言（`translateNotification` / `serverRequestHandlers` / `enhanceEvent`）→ 注册适配器并做对照验证。详见 [ACP 架构与方言扩展](docs/architecture/acp-architecture.md)。

语言边界：前端 TypeScript 在 `src/plugins/`；桌面壳与原生能力 Rust 在 `src-tauri/`；工作流引擎是独立 Rust 服务，在 `services/workflow-engine/`，与 Desktop 经 NDJSON over stdio 通信（`src-tauri/src/workflow_service.rs`）。

## 4. 验证与门禁

代码编辑与智能辅助按[实机验收与证据](docs/code-editor/acceptance.md)分层验证。按 PR、候选与发布阶段核对必测范围，附本次执行证据。

工作台编辑、导航与输入框改动需保留真实交互回归。Windows Edge 分片自动运行 `tests/visual/editorWorkbench.pw.ts`。从生产工作台入口用鼠标与键盘验证点击行、输入、打开和关闭设置、切换文件及草稿内容。禁止直接写组件状态或用脚本点击代替用户动作。浏览器中的文件系统替身不能替代隔离 Tauri 窗口验收。

| 命令                       | 作用                                                          |
| -------------------------- | ------------------------------------------------------------- |
| `npm run check`            | 改动后的快速检查：类型、lint、受影响的测试同时跑              |
| `npm run typecheck`        | TypeScript 类型检查（主项目 + node 配置）                     |
| `npm run lint`             | ESLint（含禁 `any` 的类型感知规则）                           |
| `npm run format:check`     | Prettier 校验                                                 |
| `npm run test`             | Vitest 全量（含架构测试）                                     |
| `npm run test:visual`      | Playwright 视觉测试（`tests/visual/`）                        |
| `npm run services:prepare` | 准备浏览器、运维组件，供本地 Tauri 开发和测试使用             |
| `npm run workflow:build`   | 构建工作流引擎服务二进制                                      |
| `cargo test`               | Rust 测试（`src-tauri/`、`services/workflow-engine/` 内执行） |

开发中每次改动跑 `npm run check`（`npm run check -- <提交>` 检查相对该提交的全部改动）；界面用例只跑相关的，如 `npm run test:visual -- agentRuntime`。下面的全量检查在提交前跑。

提交前改什么必须跑什么：

- 改前端代码 → `typecheck` + `lint` + `format:check` + `test`
- 改插件装配或依赖 → 同步 `.mmd` 与依赖文档，跑架构测试
- 改 `src-tauri/` → `cargo test`
- 改 `services/workflow-engine/` → `cargo test` + `npm run workflow:build`
- 改界面观感 → `npm run test:visual`

CI（`.github/workflows/desktop.yml`）对面向 main 的常规代码 PR 并行执行 TypeScript、ESLint、Vitest、Edge 回归、前端生产构建和 Rust 测试。Windows 安装包构建与验证见 [CI/CD](docs/engineering/CI-CD.md)。

编码硬约束（依据[工程约定](docs/engineering/conventions.md)与[前端风格约束](docs/engineering/frontend-style.md)）：TypeScript strict、禁 `any`；界面文案与代码注释一律中文，标识符用英文；布尔命名 `is/has/can` 前缀；zustand 一域一 store（`use<域>Store`）；界面复用语义 token 与既有控件（`ToggleSwitch`、`SegmentedControl`、`Listbox`），新增颜色先检查两套主题下同用途 token；提交信息格式 `type(scope): 中文描述`。

## 5. 文档阅读优先级

| 主题                   | 权威文档                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| 插件架构与依赖         | `docs/architecture/cordis-plugin-architecture.md`、`cordis-plugin-dependencies.md`                        |
| ACP 与方言             | `docs/architecture/acp-architecture.md`                                                                   |
| 代码编辑与智能辅助     | [产品定稿、技术设计与五仓实施计划](docs/code-editor/README.md)                                            |
| Agent 运行方式设计     | [十领域重构方案与验收记录](docs/architecture/agent-runtime-design.md)                                     |
| CodeAgent SDK 需求     | [会话、用量与工具恢复规格](docs/需求单/002-CodeAgent-SDK-740.md)                                          |
| CodeAgent ACP 信息流   | [工作组与工具明细规格](docs/需求单/003-CodeAgent-ACP-781.md)                                              |
| Desktop 本地语音输入   | [双版本、独立插件和安装版验收规格](docs/需求单/006-Desktop-本地语音输入.md)                               |
| 会话数据归属与升级迁移 | `docs/architecture/session-storage.md`                                                                    |
| 工程与风格             | `docs/engineering/conventions.md`、`frontend-style.md`、`development.md`（开发入口与 ACP 宿主）           |
| Desktop 主题与控件准入 | [主题与组件治理方案](docs/engineering/desktop-theme.md)                                                   |
| 工作流引擎             | `services/workflow-engine/README.md`、`services/workflow-engine/docs/workflow-format.md`                  |
| 功能现状               | `docs/features/`                                                                                          |
| 会话整轮变更           | [轮末净 diff、撤销与恢复](docs/features/turn-changes.md)                                                  |
| 会话轨迹               | [CodeAgent 与 Chrys 三视图、数据来源与刷新](docs/features/trace.md)                                       |
| 技能管理               | [技能清单、操作反馈与内置技能清理](docs/features/skills.md)                                               |
| 企业市场               | [AgentCenter 浏览、预检与 CodeAgent 安装](docs/features/agentcenter-marketplace.md)                       |
| 能力优化               | [技能 RSI 验证、应用与恢复](docs/features/optimization.md)                                                |
| 任务看板               | [待办记录、日期计划（日历 / 时间线）、交给 Agent、会话关联与 Agent 任务工具](docs/features/task-board.md) |
| 自动任务               | [触发方式、事件监听与运行规则](docs/features/automatic-tasks.md)                                          |
| Supervisor             | [固定的对话、事项、三方配合、核对证据与运行记录](docs/features/supervisor.md)                             |
| 玻璃效果               | [材质分层、多窗口同步与回退](docs/features/glass.md)                                                      |
| Supervisor 进度与迭代  | [做到哪一步、试用、已知问题与后续迭代](docs/super-agent/iterations.md)                                    |
| SuperAgent 演进方向    | [定位、架构决定与分阶段路线（规划，非现状）](docs/super-agent/plan.md)                                    |
| 发布                   | `docs/engineering/CI-CD.md`                                                                               |

`docs/history/` 与 `docs/` 下的阶段性设计、验收记录是过程记录，查找现状以上表为准。

Git 工作区的阶段范围与验收见 [Git 工作区规格](docs/features/git-workspace.md)。

## 6. 维护

- 新增插件、Agent 方言或关键文档时，同步更新本文对应条目与被引用的架构文档。
- 本文件只写稳定事实；命令参数、实现细节留在被链接的文档里。
