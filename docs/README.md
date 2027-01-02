# Desktop 文档

## 演进方向

- [代码编辑与智能辅助](code-editor/README.md)汇总产品定稿、技术设计、五仓实施计划及实机验收目标。
- [进度与迭代](super-agent/iterations.md)：Supervisor 做到哪一步、试用看什么、已知问题和后续迭代。接着做从这里看起。
- [Supervisor 功能设计](super-agent/feature-design.md)：要做到什么，包括需求、功能、智能体、架构、性能和评测，问答在文末。
- [SuperAgent 演进方案](super-agent/plan.md)：长远的定位、架构决定和路线。

## 架构

- [Cordis 插件架构与职责](architecture/cordis-plugin-architecture.md)说明各插件服务、依赖和资源所有权。
- [插件依赖图](architecture/cordis-plugin-dependencies.md)列出插件之间的依赖。原始图源为同目录的 `cordis-plugin-dependencies.mmd`，架构测试会核对两者及实际装配。
- [ACP 架构与 Agent 方言扩展](architecture/acp-architecture.md)说明协议分层和 Agent 增强。
- [agentRuntime 十领域重构方案](architecture/agent-runtime-design.md)包含 ACP 与 SDK 接入、历史会话切换、测试与性能验收计划。
- [CodeAgent SDK 需求单 002](需求单/002-CodeAgent-SDK-740.md)定义模型选择、每轮用量、MCP 与技能恢复、会话分支及候选包验收要求。
- [CodeAgent ACP 信息流需求单 003](需求单/003-CodeAgent-ACP-781.md)定义工作组标题、任务明细、整轮统计及两种信息流模式的验收条件。
- [Desktop 本地语音输入需求单 006](需求单/006-Desktop-本地语音输入.md)定义双版本分发、听写交互和安装版验收要求。

## 开发与维护

- [工程约定](engineering/conventions.md)和[前端风格约束](engineering/frontend-style.md)。
- [工作流界面修改指导](workflow/ui-guide.md)说明改工作流界面时怎么想、怎么查、怎么改、怎么验。
- [节点会话即普通会话](workflow/session-as-consumer.md)：ADR 037 的详细设计，工作流只发消息、订阅事件。
- [Windows CI/CD](engineering/CI-CD.md)说明构建、签名和发布。
- [开发运行与 ACP 宿主](engineering/development.md)说明开发入口和原生进程管理。
- [Desktop 项目入口](../README.md)列出本地开发命令。

## 功能说明

- [会话右栏记忆与恢复](需求单/014-Desktop-会话右栏记忆与恢复.md)说明各会话的独立布局、工具恢复、未保存修改保护和归档清理规则。
- [界面功能参考](features/ui-reference.md)。
- 工具专栏：开发规范与红线见仓库内 [工具开发技能手册](../../skills/tool-dev/SKILL.md)；架构设计、变更清单与各轮整改记录统一收录在独立文档仓库，不在本代码仓维护。
- [文档批注](features/document-annotations.md)。
- [回复引用](features/reply-quotes.md)。
- [自动任务](features/automatic-tasks.md)：触发方式、事件监听与运行规则。
- [Supervisor](features/supervisor.md)：固定的对话、事项、三方配合、核对证据与运行记录。
- [会话状态悬浮卡](features/session-status-card.md)。
- [会话整轮工作区变更](features/turn-changes.md)：轮末净 diff、消息边界、撤销与恢复。
- [CodeAgent 压缩历史验收](codeagent-compaction-acceptance.md)。
- [用户登录](features/auth-login/README.md)。
- [MCP 管理设计](mcp-management-design.md)记录统一卡片页与 iCode 首版的实现基线。
- [DeskPilot 内置 MCP 集成工作纲要](features/deskpilot-integration/README.md)记录接入、浏览器分工、无抢占、控制权、安全与交付方向；[需求分析说明书](features/deskpilot-integration/需求分析/11需求分析说明书.md)规定实现分类、三批交付和验收门禁；[UML 需求分析评审包](features/deskpilot-integration/需求分析/00全景需求与UML交互.md)包含全景及八方向场景、图表和决策记录；[权限与玻璃层技术穿刺](features/deskpilot-integration/需求分析/12权限与玻璃层技术穿刺.md)说明 AAW 统一权限和用户输入优先策略；[技术穿刺计划](features/deskpilot-integration/需求分析/13技术穿刺计划.md)覆盖全部关键不确定项及阶段门禁。

## 历史记录

- [Cordis 迁移与验收记录](history/cordis-plugin-migration.md)。
- [ACP Runtime 阶段设计与实施记录](history/acp-runtime-design.md)。
- [迁移前架构](history/architecture.md)、[历史交接手册](history/HANDBOOK.md)、[旧界面参考](history/ui-reference-legacy.md)和[右栏第一版规则](history/right-panel-v1.md)。这些记录保留当时的状态和验证证据。
- 旧版 Supervisor 的[迭代计划](history/supervisor-v1/iterations.md)、[重构设计](history/supervisor-v1/redesign.md)，以及迭代 [1](history/supervisor-v1/iteration-1-design.md)、[2](history/supervisor-v1/iteration-2-design.md)、[3](history/supervisor-v1/iteration-3-design.md)、[4](history/supervisor-v1/iteration-4-design.md) 的设计。
