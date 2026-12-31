import { projectFolderPath } from "../../shared/panelPaths.ts";
/**
 * workflow 插件入口（ADR 024 §4）。
 *
 * 装配链（apply 一次完成）：
 * 1. **engine**：WorkflowClient（IPC 三件套经 host.workflowEngine 注入——
 *    workflow_service_* 专用命令，跨 WebView 重载存活，ADR 024 §6 修正 1；
 *    装配时按宿主真相重建活动运行集，重载后退出闸门不失忆）；
 * 2. **sessionHost**：节点会话宿主（ADR 037）。节点会话是应用的普通会话，
 *    宿主经 project.sessions 打开、发任务说明、订阅轮次与事件；问题池
 *    tracker 经 host.acpProcess 拉起；
 * 3. **status**：引擎 run-detail → 画布快照的 WorkflowService，
 *    ctx.provide("workflow", service)。
 *
 * 感知面与生命周期（ADR 024 §3/§4）：
 * - registerSessionTools：每个会话新建时就带上工作流工具（ADR 042），调用转给引擎；
 * - registerWorkspaceHealthCheck：工作流服务、工作流库与节点 Agent 三项
 *   （health/healthChecks.ts）；
 * - 退出闸门：活动运行存在时参与退出（对齐旧 App.tsx 192-252 行语义——
 *   退出准备阶段先 `workflow_service_shutdown`，8s 预算）。平台机制是
 *   workbench 的退出参与者（HostExitGate 只有 isExiting/begin，无法登记
 *   参与者；terminal 插件同型），经 ctx.inject 挂到 workbench Fiber。
 */
import type { Context } from "cordis";
import { WorkflowClient, type WorkflowPlatform } from "./engine/client.ts";
import { createTrackerTransport } from "./sessionHost/trackerRelay.ts";
import { attachNodeSessionHost, type NodeSessionPort } from "./sessionHost/nodeSessionHost.ts";
import { createWorkflowTools } from "./sessionHost/sessionTools.ts";
import { createWorkflowService } from "./status/workflowService.ts";
import { createNodePlans } from "./status/nodePlans.ts";
import { attachWorkflowNotifications, openRunFromNotification } from "./status/notifications.ts";
import type { TrackerStartParamsWire } from "./types.ts";
import { pathKey, preferredPath } from "../../shared/panelPaths.ts";
import { isPrivateWorkspace } from "../project/service.ts";
import type {} from "../mcp/service.ts";

export const name = "workflow";
export const inject = [
  "host",
  "project",
  "agents",
  "configuration",
  "diagnostics",
];

export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.tsx"));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function apply(ctx: Context): void {
  const host = ctx.host;
  const project = ctx.project;
  const agents = ctx.agents;
  const logger = ctx.diagnostics.createLogger("aaw");
  // Tauri 边界归 host：引擎 IPC 三件套经 host.workflowEngine 注入
  // （workflow_service_* 命令 / aaw://workflow-service* 事件白名单），
  // 本插件不直接 import @tauri-apps（cordisArchitecture 守门）。
  const platform: WorkflowPlatform = {
    invoke<T>(command: string, args?: Record<string, unknown>) {
      return host.workflowEngine.invoke<T>(command, args);
    },
    isTauriEnv: () => host.isNative(),
    listen<T>(event: string, handler: (event: { payload: T }) => void) {
      return host.workflowEngine.listen<T>(event, handler);
    },
  };
  const client = new WorkflowClient(platform, host.exitGate.isExiting);
  // WebView 重载后的活动运行重建（宿主真相；旧线 linkedRuntime
  // rebuildActiveRuns 语义）：重载后的新 client 没有事件历史，退出闸门
  // 的 isBusy 靠这次探测把引擎侧仍在运行的 runId 补回 activeRuns
  // （ADR 024 §11「运行中退出」与「WebView 重载后插件重建」两条对策）。
  let runsKnown = false;
  let nextProbe = 0;
  function knownWorkflowState() {
    if (!runsKnown && Date.now() >= nextProbe) {
      nextProbe = Infinity;
      void client.rebuildActiveRunsFromHost().then((known) => {
        runsKnown = known;
        nextProbe = Date.now() + 5_000;
      });
    }
    return runsKnown;
  }
  knownWorkflowState();

  // 节点 Agent 启动信封：当前选中 agent 的启动命令（单 Agent 原则：新运行
  // 的全部节点用同一个 Agent，模型用 Agent 的默认模型）。
  function agentLaunch(_runId?: string, _workflowId?: string, agentId?: string) {
    const adapter = agents.resolve(agentId);
    if (adapter === null) {
      throw new Error("未找到所选 ACP Agent，请先检查 Agent 配置。");
    }
    const state = project.projects.workspace.getState();
    const launch = agents.buildLaunch(adapter, state.toolPaths, state.activePath ? projectFolderPath(state.activePath) : null);
    if (Object.keys(launch.extraEnv).length > 0) {
      throw new Error("当前工作流服务尚不支持此 Agent 的额外环境变量配置。");
    }
    return { command: launch.command, mcpServers: [], agentId: adapter.id };
  }

  // 会话与运行的归属里可能是比较用的小写写法，打开项目要用登记的真实路径。
  const projectPath = (path: string): string => preferredPath(path,
    ...project.projects.workspace.getState().recentWorkspaces.map((entry) => entry.path));
  const legacyProject = (cwd: string, ids: readonly string[]): { project: string; agentId?: string } | null => {
    const evidence = project.sessions.workflowOwner(cwd, ids);
    if (evidence !== undefined) return evidence && { ...evidence, project: preferredPath(projectPath(evidence.project), cwd) };
    const single = project.projects.findProjectByFolders(cwd, []);
    return single ? { project: single } : null;
  };

  const { service, project: projectEvent, dispose } = createWorkflowService({
    client,
    logger,
    agentLaunch,
    legacyProject,
    projectPath,
    sessionAgentKey: (id) => agents.selectionKey(project.projects.workspace.getState().toolPaths, id),
    sessionAgentId: (key) => {
      const parsed: unknown = JSON.parse(key);
      return Array.isArray(parsed) && typeof parsed[0] === "string" ? parsed[0] : undefined;
    },
    plans: createNodePlans(host.storage),
    // 会话是唯一来源（ADR 040）：节点「在干什么」读会话视图用的同一份会话活动。
    sessionActivity: project.sessions.activity,
  });

  // 节点会话就是普通会话（ADR 037）：宿主经 project 的会话能力打开、发任务说明、订阅轮次。
  const sessions: NodeSessionPort = {
    open: (options) => project.sessions.openPluginSession(options),
    send: (target, message) => project.conversation.send(target, message.text, undefined, { display: message.display }),
    cancel: (target) => project.conversation.cancel(target),
    isRunning: (target) =>
      target.sessionId !== null && project.sessions.busySessionIds(target.agentKey, target.workspacePath).has(target.sessionId),
    watchTurns: (target, listener) => project.sessions.watchTurns(target, listener),
    watchEvents: (target, listener) => project.sessions.watchEvents(target, listener),
  };
  const tools = host.agentTools
    ? createWorkflowTools({
        host: host.agentTools,
        logger,
        isExcluded: (path) => isPrivateWorkspace(project.projects.workspace.getState(), path),
        async call({ workspacePath, sessionId, agentId }, name, args) {
          // 普通会话里误调用时不为它启动工作流服务。运行列表还没为这个项目加载时
          // （如应用刚启动就接着用停着的节点会话）说不准，直接问引擎。
          const links = service.sessionLinks();
          const isLoaded = links.workspace !== null && pathKey(links.workspace) === pathKey(workspacePath);
          const isLinked = links.runs.some((run) => run.status !== "completed" && run.links.some((link) => link.sessionId === sessionId));
          if (isLoaded && !isLinked && !(await client.isServiceRunning()))
            return { isError: true, content: [{ type: "text", text: "当前没有活动的工作流动作。这组工具只在执行工作流步骤时使用" }] };
          const cwd = projectFolderPath(workspacePath);
          const legacy = legacyProject(cwd, [sessionId]);
          return client.callSessionTool({
            cwd, sessionId, desktopProject: pathKey(workspacePath), agentId, name, arguments: args,
            allowLegacy: !!legacy && pathKey(legacy.project) === pathKey(workspacePath) && legacy.agentId === agentId,
          });
        },
      })
    : undefined;
  // 登记在没结束的运行上的会话（所有项目）：运行停着也一直报它们的状态（ADR 040）。
  const registeredSessions = () => [
    { project: service.sessionLinks().workspace, runs: service.sessionLinks().runs },
    ...service.otherSessionLinks(),
  ].flatMap(({ project: path, runs }) => !path ? [] : runs.flatMap((run) => {
    if (run.status === "completed") return [];
    const owner = run.desktopOwner ?? legacyProject(projectFolderPath(path), run.links.map((link) => link.sessionId));
    if (!owner?.agentId || pathKey(owner.project) !== pathKey(path)) return [];
    const agentKey = agents.selectionKey(project.projects.workspace.getState().toolPaths, owner.agentId);
    return run.links.map(({ sessionId }) => ({ runId: run.runId, target: { workspacePath: path, agentKey, sessionId } }));
  }));
  const detachHost = platform.isTauriEnv()
    ? attachNodeSessionHost({
        workflow: client,
        sessions,
        ...(tools ? { tools } : {}),
        registered: {
          sessions: registeredSessions,
          subscribe: (listener) => service.subscribe((event) => { if (event.type === "runs-changed") listener(); }),
        },
        onEvent: projectEvent,
        logger,
        openTrackerTransport: (params: TrackerStartParamsWire) =>
          host.acpProcess === undefined
            ? Promise.reject(new Error("ACP_PROCESS_UNAVAILABLE"))
            : createTrackerTransport(host.acpProcess, params),
      })
    : () => {};
  // 宿主已订阅宿主回调帧：宣告上线，让引擎续跑被 WebView 重载打断的节点轮次。
  void client.announceHostAttached().catch((error: unknown) =>
    logger.warn("节点会话宿主上线宣告失败", {
      reason: error instanceof Error ? error.message : String(error),
    }),
  );
  if (tools) {
    ctx.effect(() => project.sessions.registerSessionTools(tools.provider), "workflow:session-tools");
    ctx.effect(() => {
      const listening = tools.listen().catch((error: unknown) => {
        logger.warn("工作流工具的调用监听失败", { reason: error instanceof Error ? error.message : String(error) });
        return () => {};
      });
      return () => {
        void listening.then((stop) => stop());
        tools.release();
      };
    }, "workflow:tool-calls");
  }

  ctx.provide(name, service);
  ctx.inject(["mcp"], (scoped) => {
    scoped.effect(
      () =>
        scoped.mcp.registerBuiltin({
          id: "aaw-workflow-authoring",
          name: "工作流编写",
          description: "为 AI 编写工作流提供草稿校验工具。",
          scope: "工作流草稿编辑会话",
          probe: {
            transport: "stdio",
            acquire: () => Promise.resolve({
              server: { type: "stdio", service: "workflow-authoring" },
            }),
          },
        }),
      "workflow:authoring-mcp-catalog",
    );
    if (tools) {
      scoped.effect(
        () =>
          scoped.mcp.registerBuiltin({
            id: "aaw-workflow-result",
            name: "工作流执行",
            description: "执行工作流步骤时查看工单、读取知识和结果、交付本步结果。",
            scope: "支持 HTTP MCP 的 Desktop 会话",
            probe: { transport: "http", acquire: tools.probeServer },
          }),
        "workflow:result-mcp-catalog",
      );
    }
  });
  ctx.effect(() => () => {
    detachHost();
    dispose();
  }, "workflow:resources");
  ctx.inject(["workbench", "workflowUi"], (scoped) => {
    scoped.effect(() => attachWorkflowNotifications({
      client,
      notifications: host.notifications,
      window: host.window,
      storage: host.storage,
      warn: (message) => logger.warn(message),
      openRun: (path, runId) => openRunFromNotification(scoped.workbench, scoped.workflowUi.openRun, path, runId),
      legacyProject,
      openSession: (path, sessionId, agentId) => project.sessions.openSessionFromEntry(path, sessionId,
        agentId ? agents.selectionKey(project.projects.workspace.getState().toolPaths, agentId) : undefined),
    }), "workflow:notifications");
  });
  ctx.inject(["workbench"], function workflowExitGate(scoped) {
    scoped.effect(
      () => scoped.workbench.registerExit({
        id: "workflow",
        // 只在更新时提示：窗口关闭不打断运行——引擎进程归 Rust 层，跨
        // WebView 生命周期存活（ADR 024 §6 修正 1）。
        subscribeWork: (changed) => client.subscribe(changed),
        describeWork: (reason) =>
          reason !== "window" && (client.hasActiveRuns() || (reason === "idle-update" && !knownWorkflowState()))
            ? "有工作流正在运行，更新会中断当前节点，之后可在工作流面板继续运行。"
            : null,
        prepare: async () => {
          await Promise.race([
            platform.invoke("workflow_service_shutdown", {}).catch(() => {}),
            delay(8_000),
          ]);
        },
      }),
      "workflow:exit-gate",
    );
  });
}
