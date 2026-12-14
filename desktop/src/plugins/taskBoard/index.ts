/**
 * 任务看板：记录待办，按需交给 Agent，并把任务和会话关联起来。
 *
 * - 任务按应用级保存，跨项目查看；三列固定（待办 / 进行中 / 已完成）；
 * - 交给 Agent 时用插件会话（ADR 037）新开普通会话：出现在项目侧栏，可以直接接着聊；
 * - 插件会话的完成提醒由打开它的插件负责（应用只提醒等你处理的），
 *   所以关联会话的一轮结束时由这里发系统通知，点开直达会话。
 */
import type { Context } from "cordis";
import { createElement } from "react";
import {
  flushNativeConfiguration,
  nativeConfigurationStatus,
} from "../host/service.ts";
import { KanbanIcon } from "../../shared/ui/icons.tsx";
import activeTaskBoardIcon from "../../shared/assets/activity-rail/task-board.webp";
import {
  assistantWidthBounds,
  createBoard,
  parseView,
  sameLink,
  type BoardData,
  type BoardState,
  type BoardView,
  type TaskSessionLink,
} from "./board/state.ts";
import {
  indexActivity,
  linkStatus,
  needsAttention,
} from "./board/sessionStatus.ts";
import { createAgentTools } from "./agent/agentTools.ts";
import { createBoardCapabilities } from "./assistant/capabilities.ts";
import { createAssistantController } from "./assistant/session.ts";
import type { TaskBoardService } from "./service.ts";
import type { SupervisorChatProps, TaskSupervisor } from "./types.ts";
import { AssistantPane } from "./assistant/AssistantPane.tsx";
import type { SessionTurnEvent } from "../project/service.ts";
import { BoardSidebar, BoardWorkspace } from "./ui/BoardViews.tsx";

export const name = "taskBoard";
export const inject = ["host", "project", "agents", "workbench"];

const storageKey = "aaw-desktop/task-board.v1";
const viewKey = "aaw-desktop/task-board-view.v2";
const assistantStorageKey = "aaw-desktop/task-board-assistant.v1";
const section = "task-board";

export function apply(ctx: Context) {
  const { host, project, agents, workbench } = ctx;
  let disposed = false;
  let sequence = 1_600_000_000;
  const board = createBoard({
    read: () => {
      if (host.isNative() && nativeConfigurationStatus.getState().error)
        throw new Error(
          `无法读取任务看板。${nativeConfigurationStatus.getState().error}`,
        );
      return host.storage.getItem(storageKey);
    },
    write: async (data: BoardData) => {
      host.storage.setItem(storageKey, JSON.stringify(data));
      await flushNativeConfiguration();
      const error = nativeConfigurationStatus.getState().error;
      if (error) throw new Error(error);
    },
  });

  // 收起的列、列宽与所选视图是外观偏好：单独保存，不进任务记录。
  board.store.setState(parseView(host.storage.getItem(viewKey)));
  const viewOf = (state: BoardState): BoardView => ({
    collapsed: state.collapsed,
    widths: state.widths,
    view: state.view,
    calendarMode: state.calendarMode,
    timelineScale: state.timelineScale,
    assistantOpen: state.assistantOpen,
    assistantWidth: state.assistantWidth,
  });
  ctx.effect(
    () =>
      board.store.subscribe((next, previous) => {
        const view = viewOf(next);
        const before = viewOf(previous);
        if (
          (Object.keys(view) as (keyof BoardView)[]).some(
            (key) => view[key] !== before[key],
          )
        )
          host.storage.setItem(viewKey, JSON.stringify(view));
      }),
    "taskBoard:view",
  );

  const openSession: TaskBoardService["openSession"] = async (link) => {
    if (
      workbench.navigationGuard.pending() &&
      !(await workbench.navigationGuard.confirm())
    )
      return;
    await project.sessions
      .openSessionFromEntry(link.workspacePath, link.sessionId, link.agentKey)
      .catch(async () => {
        const selected = agents.selectionKey(
          project.projects.workspace.getState().toolPaths,
        );
        if (selected !== link.agentKey)
          throw new Error("这个会话属于另一个 Agent，切换到它之后再打开");
        await project.sessions.openSessionFromEntry(
          link.workspacePath,
          link.sessionId,
        );
      });
    workbench.navigation.getState().openSidebar(null);
  };

  const send = async (taskId: string, workspacePath?: string) => {
    const task = board.store
      .getState()
      .tasks.find((item) => item.id === taskId);
    if (!task) throw new Error("任务已删除");
    const path = task.project ?? workspacePath;
    if (!path) throw new Error("请选择项目");
    const prompt = [task.title, task.notes.trim()].filter(Boolean).join("\n\n");
    const agentId =
      agents.configuration.getState().activeAgentId || agents.selectedId;
    const target = await project.sessions.openPluginSession({
      workspacePath: path,
      agentId,
      title: task.title,
    });
    const { sessionId } = target;
    if (!sessionId) throw new Error("会话没有建立");
    // 先关联再发消息：消息没发出去时，会话也已经挂在任务上，可以去会话里重发。
    await board.link(
      taskId,
      {
        workspacePath: target.workspacePath,
        agentKey: target.agentKey,
        sessionId,
        title: task.title,
      },
      true,
    );
    await project.sessions.pluginSessionReady(target);
    if (!project.conversation.send(target, prompt))
      throw new Error("消息没有发出，可以打开会话重新发送");
  };
  const dispatch: TaskBoardService["dispatch"] = async (
    taskId,
    workspacePath,
  ) => {
    if (board.store.getState().sending.includes(taskId)) return;
    board.store.setState(({ sending }) => ({ sending: [...sending, taskId] }));
    try {
      await send(taskId, workspacePath);
    } finally {
      board.store.setState(({ sending }) => ({
        sending: sending.filter((id) => id !== taskId),
      }));
    }
  };

  // 给 Agent 的任务工具：普通会话拿单任务 MCP，Supervisor 的对话拿全局看板 MCP。
  const toolsHost = host.taskBoardTools;
  // Supervisor 插件在看板之后装配，接上之前看板照常用。
  let supervisor: TaskSupervisor | undefined;
  const connected = () => {
    if (!supervisor) throw new Error("Supervisor 当前不可用");
    return supervisor;
  };
  const supervisorActions = {
    handOver: async (taskId: string, path?: string) =>
      connected().handOver(taskId, path),
    openFollowUp: (id: string) => connected().openFollowUp(id),
  };
  const mutationSink: { current?: (ids: readonly string[]) => void } = {};
  const capabilities = createBoardCapabilities({
    board,
    project,
    handOver: supervisorActions.handOver,
    runSupervisorTool: async (toolName, args) =>
      connected().runTool(toolName, args),
    onMutated: (ids) => mutationSink.current?.(ids),
  });
  const tools = toolsHost
    ? createAgentTools(
        board,
        toolsHost,
        {
          run: (name, args) => {
            const execute = () => capabilities.run(name, args);
            const target = assistant.store.getState().target;
            return supervisor && target
              ? supervisor.ledger.run({ name, args }, target, execute)
              : execute();
          },
        },
        (session) => supervisor?.ownsSession(session) ?? false,
      )
    : undefined;
  const assistant = createAssistantController({
    board,
    project,
    bindBoardTools: tools ? () => tools.bindBoardTools() : undefined,
    onSessionScope: tools?.setAssistantScope,
    onEvent: (event, target) => supervisor?.ledger.observe(event, target),
    onUndone: (count, target) => supervisor?.ledger.noteUndone(count, target),
    readQuickActions: () => host.storage.getItem(assistantStorageKey),
    writeQuickActions: (raw) => {
      host.storage.setItem(assistantStorageKey, raw);
      void flushNativeConfiguration();
    },
  });
  mutationSink.current = assistant.recordMutation;

  const { dispose: disposeBoard, ...operations } = board;
  ctx.provide("taskBoard", {
    ...operations,
    dispatch,
    openSession,
    bindBoardTools: tools?.bindBoardTools,
    bindFollowUpTools: tools?.bindFollowUpTools,
    SupervisorChat: ({
      title,
      width,
      onWidthChange,
      onClose,
    }: SupervisorChatProps) =>
      createElement(AssistantPane, {
        board,
        assistant,
        project,
        title,
        width: width ?? assistantWidthBounds.default,
        onWidthChange,
        onClose,
      }),
    async tellSupervisor(text) {
      if (!assistant.store.getState().target) return false;
      await assistant.send(text);
      return true;
    },
    attachSupervisor(next) {
      if (supervisor) throw new Error("看板已经接上 Supervisor");
      supervisor = next;
      const sync = () =>
        board.store.setState({ followUps: next.followUps.getState() });
      const stop = next.followUps.subscribe(sync);
      sync();
      return () => {
        stop();
        supervisor = undefined;
        board.store.setState({ followUps: {} });
      };
    },
  } satisfies TaskBoardService);

  if (tools) {
    ctx.effect(
      () => project.sessions.registerSessionTools(tools.provider),
      "taskBoard:session-tools",
    );
    ctx.effect(() => {
      const listening = tools.listen();
      return () => {
        void listening.then((stop) => stop()).catch(() => {});
      };
    }, "taskBoard:tool-calls");
    // 随会话下发的工具同时登记到 MCP 页面，用户能看到、能检测。
    ctx.inject(["mcp"], (scoped) => {
      scoped.effect(
        () =>
          scoped.mcp.registerBuiltin({
            id: "aaw-task-board",
            name: "任务看板",
            description:
              "查看、记录、排期会话关联的任务，标记完成，帮用户记新待办；Supervisor 的对话改用整个看板的工具。",
            scope: "支持 HTTP MCP 的 Desktop 会话",
            probe: { transport: "http", acquire: tools.probeServer },
          }),
        "taskBoard:mcp-catalog",
      );
    });
  }

  const attentionCount = () => {
    const lookup = indexActivity(project.sessions.activity.getState().entries);
    return board.store
      .getState()
      .tasks.filter(
        (task) =>
          task.column !== "done" &&
          task.sessions.some((link) =>
            needsAttention(linkStatus(lookup(link))),
          ),
      ).length;
  };
  ctx.effect(() =>
    workbench.register("sidebar", {
      id: section,
      label: "任务看板",
      order: 15,
      Icon: KanbanIcon,
      activeIconSrc: activeTaskBoardIcon,
      View: () => createElement(BoardSidebar, { board, project }),
      WorkArea: () =>
        createElement(BoardWorkspace, {
          board,
          project,
          dispatch,
          openSession,
          assistant,
          supervisor: supervisorActions,
        }),
      unread: {
        getCount: attentionCount,
        subscribe(listener) {
          const stopBoard = board.store.subscribe((next, previous) => {
            if (next.tasks !== previous.tasks) listener();
          });
          const stopActivity = project.sessions.activity.subscribe(listener);
          return () => {
            stopBoard();
            stopActivity();
          };
        },
      },
    }),
  );

  // 切换 Agent 会收掉对话所在的会话：重新开始，下一句话在新 Agent 上接着说。
  ctx.effect(
    () => agents.subscribeSelection(() => void assistant.reset()),
    "taskBoard:agent-selection",
  );

  // 关联会话开始一轮时，待办任务进入进行中；已完成的不因接着聊而退回。
  // 插件会话不走应用的完成提醒，结束时这里补上系统通知（窗口在前台时不打扰）。
  ctx.effect(() => {
    const watching = new Map<string, () => void>();
    const keyOf = (link: TaskSessionLink) =>
      JSON.stringify([link.agentKey, link.workspacePath, link.sessionId]);
    const notify = (link: TaskSessionLink, outcome: "completed" | "failed") => {
      if (
        !host.notifications.isAvailable() ||
        (document.hasFocus() && document.visibilityState !== "hidden")
      )
        return;
      const lookup = indexActivity(
        project.sessions.activity.getState().entries,
      );
      // 普通方式打开的会话由应用自己提醒，避免同一轮弹两次。
      if (lookup(link)?.externallyManaged !== true) return;
      if (supervisor?.ownsSession(link)) return;
      const task = board.store
        .getState()
        .tasks.find((item) =>
          item.sessions.some((other) => sameLink(other, link)),
        );
      if (!task) return;
      void (async () => {
        if (!(await host.notifications.ensurePermission()) || disposed) return;
        await host.notifications.send({
          id: ++sequence,
          title: outcome === "completed" ? "Agent 已回复" : "Agent 出错",
          body: task.title,
          tag: `task-board:${keyOf(link)}`,
          extra: {
            taskBoardProject: link.workspacePath,
            taskBoardSession: link.sessionId,
            taskBoardAgent: link.agentKey,
          },
        });
      })().catch(() => {});
    };
    const follow = (link: TaskSessionLink, event: SessionTurnEvent) => {
      const task = board.store
        .getState()
        .tasks.find((item) =>
          item.sessions.some((other) => sameLink(other, link)),
        );
      if (!task) return;
      // 一轮结束只说明 Agent 回复了，不代表任务做完：完成由你或 Agent（task_complete）来定。
      if (event.type === "started" && task.column === "todo")
        void board.move(task.id, "doing").catch(() => {});
    };
    const sync = () => {
      const wanted = new Map<string, TaskSessionLink>();
      for (const task of board.store.getState().tasks)
        for (const link of task.sessions) wanted.set(keyOf(link), link);
      for (const [key, stop] of watching)
        if (!wanted.has(key)) {
          stop();
          watching.delete(key);
        }
      for (const [key, link] of wanted) {
        if (watching.has(key)) continue;
        watching.set(
          key,
          project.sessions.watchTurns(link, (event) => {
            follow(link, event);
            if (event.type === "ended" && event.outcome !== "cancelled")
              notify(link, event.outcome);
          }),
        );
      }
    };
    sync();
    const stopBoard = board.store.subscribe((next, previous) => {
      if (next.tasks !== previous.tasks) sync();
    });
    const registration = host.notifications.isAvailable()
      ? host.notifications.listen(({ actionId, extra }) => {
          const workspacePath = extra?.taskBoardProject;
          const sessionId = extra?.taskBoardSession;
          const agentKey = extra?.taskBoardAgent;
          if (
            actionId !== "tap" ||
            typeof workspacePath !== "string" ||
            typeof sessionId !== "string" ||
            typeof agentKey !== "string"
          )
            return;
          void host.window
            .showAndFocus()
            .then(() =>
              disposed
                ? undefined
                : openSession({ workspacePath, sessionId, agentKey }),
            )
            .catch(() => {});
        })
      : undefined;
    void registration?.catch(() => {});
    return () => {
      disposed = true;
      stopBoard();
      for (const stop of watching.values()) stop();
      watching.clear();
      assistant.dispose();
      disposeBoard();
      void registration?.then((unlisten) => unlisten()).catch(() => {});
    };
  }, "taskBoard:resources");
}
