# Workflow 插件

工作流引擎（`services/workflow-engine`，Rust 进程）在 Desktop 里的全部接入。设计决定见
[`docs/workflow/adr.md`](../../../../docs/workflow/adr.md)；引擎本身见
[`services/workflow-engine/README.md`](../../../../services/workflow-engine/README.md)。

- `engine/`：引擎客户端（专用 Tauri 命令 + NDJSON 协议，跨 WebView 重载存活）与线格式类型。
  WebView 重载后经 `announceHostAttached` 让引擎续跑被打断的节点（ADR 028）。
- `sessionHost/`：节点会话宿主（ADR 037），应答引擎的拉起 / 开始一轮 / 等结束 / 停止 /
  问题池帧。`nodeSessionHost.ts`：节点会话就是应用的普通会话，经 `project.sessions`
  打开、以插件消息发任务说明、订阅轮次与事件，不自己持有连接，也不转发用户消息；
  `sessionTools.ts` 给每个新建的会话带上工作流工具，把 Agent 的调用转给引擎，清单在
  `toolDefinitions.ts`（ADR 042）；
  `trackerRelay.ts` / `transport.ts` 持有问题池 tracker 进程。
- `status/`：`workflowService.ts` 是对外服务（工作流库、启动、继续、核验、重试、停止、
  运行列表、画布快照、会话关联）；`library.ts` 解析工作流库返回；`snapshot.ts` 把引擎
  运行详情投影为画布快照与节点状态。
- `ui/`：入口分工见 ADR 038——模板在左侧「工作流」功能区，运行在右栏 AAW 标签页，发起只在会话里。
  `workbench.tsx` 注册二者，经通用扩展位接入项目界面（ADR 037：`projectExtension` 给会话区、状态浮层与
  项目树的入口和状态，`agentSwitchGuard` 在切换 Agent 前停下进行中的运行；`workflowUi` 只供插件内部用），
  并向侧栏发布会话分组（ADR 027）。
  - 功能区：`WorkflowSidebar.tsx` 分类与「用 AI 新建」，`WorkflowWorkspace.tsx` 中间的
    `WorkflowLibrary.tsx` 工作流库、`WorkflowDetailView.tsx` 工作流（流程图 / 源码）、`DraftPage.tsx` AI 草稿；
    两者共用 `templateNavigation.ts` 的导航状态。
  - 右栏：`WorkflowPanel.tsx` 分运行管理 `RunManager.tsx` 与一次运行 `RunView.tsx`（流程图 `FlowStages.tsx`；
    节点检视器 `NodeDetail.tsx`）。
  - 发起（ADR 039）：没有表单。`workbench.tsx` 的 `entryCommands` 把每个起点做成「/」菜单的发送对象，
    `entryInputsOf` 把输入框里的文字交给起点的输入，`entryHint` 给出输入框提示。
  - `WorkflowSessionBanner.tsx` 节点会话回指条，`sessionGroups.ts` 运行 → 侧栏分组。
- `health/`：工作区健康检查（工作流服务、工作流库、节点 Agent）；`config.ts` 面板布局兼容。
