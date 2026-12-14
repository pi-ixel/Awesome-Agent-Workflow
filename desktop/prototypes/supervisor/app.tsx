/** 原型装配：真实的工作台外壳、项目树、看板与对话抽屉，接上内存数据。 */
import { createElement, type ComponentType } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { DesktopWorkbench } from "../../src/plugins/workbench/composition/workbench.ts";
import {
  bindWorkbenchAppearance,
  createWorkbenchAppearance,
} from "../../src/plugins/workbench/appearance/appearance.ts";
import { createConfigurationScope } from "../../src/plugins/configuration/storage/records.ts";
import { desktopSettingsKey } from "../../src/plugins/configuration/config.ts";
import { createHostExitGate } from "../../src/plugins/host/lifecycle/exitGate.ts";
import { WorkbenchWindow } from "../../src/plugins/workbench/ui/WorkbenchWindow.tsx";
import SettingsPage from "../../src/plugins/workbench/ui/SettingsPage.tsx";
import { workbenchSettings } from "../../src/plugins/workbench/ui/settingsContributions.tsx";
import { createProjectForeground } from "../../src/plugins/project/conversation/foreground.ts";
import { createSessionStore } from "../../src/plugins/project/conversation/sessionStore.ts";
import { createEmbeddedSessionView } from "../../src/plugins/project/conversation/ui/EmbeddedSessionView.tsx";
import { createProjectSessionIndexes } from "../../src/plugins/project/sessions/sessionIndexes.ts";
import {
  createWorkspaceStore,
  workspaceCommands,
} from "../../src/plugins/project/workspace/workspaceStore.ts";
import { createProjectSidebarState } from "../../src/plugins/project/ui/sidebarState.ts";
import { ProjectTree } from "../../src/plugins/project/ui/ProjectTree.tsx";
import {
  ProjectViewContext,
  type ProjectViewBinding,
} from "../../src/plugins/project/ui/bindings/projectView.tsx";
import type { ProjectPage } from "../../src/plugins/project/ui/bindings/projectPage.ts";
import type {
  ProjectService,
  SessionTurnEvent,
} from "../../src/plugins/project/service.ts";
import {
  createBoard,
  type BoardData,
  type BoardTask,
} from "../../src/plugins/taskBoard/board/state.ts";
import {
  BoardSidebar,
  BoardWorkspace,
} from "../../src/plugins/taskBoard/ui/BoardViews.tsx";
import { AssistantPane } from "../../src/plugins/taskBoard/assistant/AssistantPane.tsx";
import { createAssistantController } from "../../src/plugins/taskBoard/assistant/session.ts";
import { addDays, toDateKey } from "../../src/plugins/taskBoard/board/dates.ts";
import { pathKey } from "../../src/shared/panelPaths.ts";
import { EmptyState } from "../../src/shared/ui/EmptyState.tsx";
import {
  BotIcon,
  ClockIcon,
  KanbanIcon,
  MessageCircleIcon,
  PuzzleIcon,
  WorkflowIcon,
} from "../../src/shared/ui/icons.tsx";
import conversationsIcon from "../../src/shared/assets/activity-rail/conversations.webp";
import workflowIcon from "../../src/shared/assets/activity-rail/workflow.webp";
import taskBoardIcon from "../../src/shared/assets/activity-rail/task-board.webp";
import scheduledIcon from "../../src/shared/assets/activity-rail/scheduled-tasks.webp";
import pluginIcon from "../../src/shared/assets/activity-rail/plugin-management.webp";
import { agentKey, createModel, groupOf, repo, site } from "./model.ts";
import { respond } from "./chat.ts";
import { current, type PrototypeApp } from "./context.ts";
import {
  SessionPage,
  SupervisorSidebar,
  SupervisorWorkspace,
} from "./views.tsx";

const values = new Map<string, string>();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => void values.set(key, value),
  setConfigurationItems: (changes: Readonly<Record<string, string>>) => {
    for (const [key, value] of Object.entries(changes)) values.set(key, value);
    return Promise.resolve();
  },
};

const today = toDateKey(new Date());
const task = (
  id: string,
  column: BoardTask["column"],
  order: number,
  title: string,
  extra: Partial<BoardTask> = {},
): BoardTask => ({
  id,
  column,
  order,
  title,
  notes: "",
  project: repo,
  sessions: [],
  startDate: null,
  dueDate: null,
  createdAt: order,
  updatedAt: order,
  ...extra,
});
const seedTasks: readonly BoardTask[] = [
  task("t-login", "todo", 0, "修复登录页报错", {
    project: site,
    notes: "手机号登录时偶尔提示未知错误",
    dueDate: addDays(today, 1),
  }),
  task("t-release", "todo", 1, "整理发布说明", {
    notes: "按功能分组，附上已知问题",
    dueDate: today,
  }),
  task("t-coffee", "todo", 2, "买咖啡豆", { project: null }),
  task("t-export", "doing", 0, "给会话轨迹加导出", {
    dueDate: addDays(today, 4),
  }),
  task("t-tauri", "done", 0, "升级 Tauri 到 2.9"),
];

interface TargetRef {
  readonly sessionId?: string | null;
}

export function createPrototype() {
  const model = createModel();

  // ---- 看板 ----
  let saved: BoardData = { version: 1, tasks: seedTasks };
  const board = createBoard({
    read: () => JSON.stringify(saved),
    write: (data) => {
      saved = data;
      return Promise.resolve();
    },
  });

  // ---- 项目与会话 ----
  const workspace = createWorkspaceStore(storage, () => true);
  workspace.store.setState({
    activePath: repo,
    recentWorkspaces: [repo, site].map((path) => ({
      path,
      lastOpenedAt: new Date().toISOString(),
    })),
  });
  const sidebar = createProjectSidebarState(storage);
  sidebar.store.setState({
    treeViewMode: "projects",
    expandedOverrides: { [pathKey(repo)]: true, [pathKey(site)]: true },
  });
  const indexes = createProjectSessionIndexes(storage);
  model.sessions.subscribe(({ list }) => {
    indexes.catalog.store.setState({
      agentKey,
      statusByPath: {
        [pathKey(repo)]: { state: "ready" },
        [pathKey(site)]: { state: "ready" },
      },
      sessionsByPath: Object.fromEntries(
        [repo, site].map((path) => [
          path,
          list
            .filter((item) => item.project === path)
            .map((item, index) => ({
              id: item.id,
              title: item.title,
              updatedAt: new Date(Date.now() - index * 60_000).toISOString(),
            })),
        ]),
      ),
    });
    for (const item of list)
      indexes.activity.getState().update({
        agentKey,
        project: item.project,
        sessionId: item.id,
        status: item.status,
        unread: item.unread,
        pending: item.status === "waiting" ? 1 : 0,
        externallyManaged: true,
      });
  });

  // ---- Supervisor 对话：看板抽屉和 Supervisor 页面共用同一个 ----
  const chatId = "supervisor-chat";
  const chat = createSessionStore();
  const turnListeners = new Set<(event: SessionTurnEvent) => void>();
  let chatSequence = 0;
  let chatTurn = 0;
  const pushChat = (item: Record<string, unknown>) =>
    chat.setState((state) => ({
      items: [
        ...state.items,
        {
          id: `c-${++chatSequence}`,
          createdAt: new Date().toISOString(),
          ...item,
        } as never,
      ],
    }));
  const sendChat = (text: string, display?: { readonly visible?: string }) => {
    const request = display?.visible ?? text;
    const turn = ++chatTurn;
    for (const listener of turnListeners) listener({ type: "started" });
    pushChat({ kind: "user", text, display });
    chat.setState({ isAgentRunning: true });
    const selected = text.includes("【本次仅针对以下")
      ? [...text.matchAll(/^- \[[^\]]+\] (.+)（[^（）]+）$/gm)].map(
          (match) => match[1]!,
        )
      : [];
    setTimeout(() => {
      if (turn !== chatTurn) return;
      const reply = respond(model, request, {
        selected,
        tasks: board.store.getState().tasks,
        createTask: (title) =>
          void board
            .create({ title, project: repo })
            .then((id) => assistant.recordMutation([id])),
      });
      for (const title of reply.tools)
        pushChat({
          kind: "tool",
          toolCallId: `ct-${chatSequence}`,
          toolName: title,
          title,
          toolKind: "other",
          status: "completed",
          rawInput: {},
          rawOutput: null,
          inputSummary: "",
          resultSummary: "",
          startedAt: Date.now(),
          endedAt: Date.now(),
        });
      setTimeout(() => {
        if (turn !== chatTurn) return;
        pushChat({ kind: "assistant", text: reply.text, isStreaming: false });
        chat.setState({ isAgentRunning: false });
        for (const listener of turnListeners)
          listener({
            type: "ended",
            outcome: "completed",
            stopReason: null,
            error: null,
          });
      }, 500);
    }, 700);
    return true;
  };

  const foreground = createProjectForeground();
  const foregroundSession = createSessionStore();
  foreground.select(foregroundSession);
  const page = createStore<ProjectPage>(() => ({
    contextPath: repo,
    conversationPage: true,
    overlayOpen: false,
  }));
  const send = (
    target: TargetRef,
    text: string,
    _attachments?: unknown,
    options?: { readonly display?: { readonly visible?: string } },
  ) => {
    if (target.sessionId === chatId) return sendChat(text, options?.display);
    if (target.sessionId) model.message(target.sessionId, text);
    return true;
  };
  const cancel = (target: TargetRef) => {
    if (target.sessionId === chatId) {
      chatTurn++;
      chat.setState({ isAgentRunning: false });
    } else if (target.sessionId) model.cancelSession(target.sessionId);
  };
  const EmbeddedView = createEmbeddedSessionView({
    findStore: (target) =>
      target.sessionId === chatId
        ? chat
        : model.session(target.sessionId ?? null)?.store,
    send,
    cancel,
  });
  const project = {
    projects: {
      ...workspaceCommands(workspace.store),
      workspace: workspace.view,
    },
    sessions: {
      catalog: indexes.catalogView,
      activity: indexes.activityView,
      archive: indexes.archiveView,
      groups: indexes.groups.snapshot,
      archiveWithNotice: indexes.archive.getState().archiveWithNotice,
      dismissArchiveNotice: indexes.archive.getState().dismissNotice,
      unarchiveSession: indexes.archive.getState().unarchiveSession,
      busySessionIds: () => new Set<string>(),
      preloadSessionList: () => Promise.resolve(),
      startNewSession: (path: string) => {
        const created = model.addSession("新会话", path);
        model.patchSession(created.id, { status: "completed" });
        openSession(created.id);
        return Promise.resolve({ ok: true });
      },
      openSessionFromEntry: (_path: string, sessionId: string) => {
        openSession(sessionId);
        return Promise.resolve();
      },
      renameSession: () => {},
      openPluginSession: async () => {
        await new Promise((done) => setTimeout(done, 500));
        return { workspacePath: repo, agentKey, sessionId: chatId };
      },
      closePluginSession: () => {
        chatTurn++;
        chat.setState({ items: [], isAgentRunning: false });
        return Promise.resolve();
      },
      watchTurns: (
        target: TargetRef,
        listener: (event: SessionTurnEvent) => void,
      ) => {
        if (target.sessionId !== chatId) return () => {};
        turnListeners.add(listener);
        return () => turnListeners.delete(listener);
      },
    },
    conversation: {
      EmbeddedView,
      foreground: foreground.snapshot,
      send,
      cancel,
    },
  } as unknown as ProjectService;
  const assistant = createAssistantController({ board, project });

  // ---- 工作台 ----
  const scope = createConfigurationScope(storage, desktopSettingsKey);
  const appearance = createWorkbenchAppearance(scope);
  bindWorkbenchAppearance(document.documentElement, appearance);
  const chrome = createStore(() => false);
  const owner = new DesktopWorkbench(
    {
      listenForClose: () => Promise.resolve(() => {}),
      hide: () => Promise.resolve(),
      forceClose: () => Promise.resolve(),
    },
    appearance,
    storage,
    {
      exitGate: createHostExitGate(),
      Window: WorkbenchWindow,
      windowChrome: {
        getState: chrome.getState,
        getInitialState: chrome.getInitialState,
        subscribe: chrome.subscribe,
        minimize: () => {},
        toggleMaximize: () => {},
        requestClose: () => {},
      },
    },
  );
  const workbench = owner.service;
  const navigate = (id: string) =>
    workbench.navigation.getState().openSidebar(id);

  function openSession(id: string) {
    const target = model.session(id);
    if (!target) return;
    model.openSession(id);
    board.store.setState({ detail: null });
    foregroundSession.setState({ agentKey, activeSessionId: id });
    workspace.store.setState({ activePath: target.project });
    page.setState({ contextPath: target.project, conversationPage: true });
    workbench.navigation.getState().openView("session", target.project);
  }
  const app: PrototypeApp = {
    model,
    board,
    assistant,
    project,
    chat,
    notify: (text) => workbench.showToast({ message: text, variant: "info" }),
    toggleTheme: () =>
      appearance.setTheme(
        appearance.getSnapshot().theme === "warm" ? "dark" : "warm",
      ),
    openSupervisor: () => navigate("supervisor"),
    openBoard: () => navigate("task-board"),
    openFollowUp(id) {
      board.store.setState({ detail: null });
      navigate("supervisor");
      model.store.setState({ detail: id, filter: { kind: "all" } });
    },
    openSession,
    openTask(id) {
      model.store.setState({ detail: null });
      navigate("task-board");
      board.store.setState({ detail: id, filter: { kind: "all" } });
    },
    handOver(taskId) {
      const target = board.store
        .getState()
        .tasks.find((item) => item.id === taskId);
      if (!target) return;
      const open = model.store
        .getState()
        .items.find((item) => item.taskId === taskId && item.status !== "done");
      if (open) return app.openFollowUp(open.id);
      model.create(
        {
          title: target.title,
          goal: target.notes || target.title,
          project: target.project,
          taskId,
          origin: `看板待办：${target.title}`,
        },
        "user",
      );
    },
    restart() {
      model.restart();
      void assistant.reset();
      navigate("supervisor");
    },
    reset() {
      model.reset();
      indexes.activity.setState({ entries: {}, unreadReplies: {} });
      void assistant.reset();
      assistant.clearSelectedTasks();
      board.store.setState({
        detail: null,
        filter: { kind: "all" },
        assistantOpen: false,
        highlightedIds: [],
      });
      void board.restore(seedTasks);
    },
  };
  current.app = app;

  model.bind({
    onLinked(item, target) {
      if (!item.taskId) return;
      void board.link(
        item.taskId,
        {
          workspacePath: target.project,
          agentKey,
          sessionId: target.id,
          title: target.title,
        },
        true,
      );
    },
    onCompleted(item) {
      if (!item.taskId) return;
      const hasOpen = model.store
        .getState()
        .items.some(
          (other) => other.taskId === item.taskId && other.status !== "done",
        );
      const exists = board.store
        .getState()
        .tasks.some((other) => other.id === item.taskId);
      if (!hasOpen && exists) void board.move(item.taskId, "done");
    },
  });

  const binding = {
    project,
    sidebar: sidebar.snapshot,
    isActive: () => true,
    navigation: {
      page,
      showOverview: () => {},
      showConversation: () => {},
      selectOverview: () => {},
      renderEditProjectForm: () => null,
      renderAddProjectForm: () => null,
      expandSidebar: () => {},
    } as unknown as ProjectViewBinding["navigation"],
  } satisfies ProjectViewBinding;

  workbench.register("accessGates", {
    id: "prototype",
    View: ({ children }) => <>{children}</>,
  });
  workbench.register("pages", { id: "settings", View: SettingsPage });
  for (const settings of workbenchSettings)
    workbench.register("settings", settings);
  workbench.register("pages", {
    id: "session",
    default: true,
    View: SessionPage,
  });
  workbench.register("headers", {
    id: "session",
    View: function SessionTitle() {
      const selected = useStore(model.store, (state) => state.selectedSession);
      const title = useStore(
        model.sessions,
        (state) => state.list.find((item) => item.id === selected)?.title,
      );
      return (
        <span className="truncate text-ui-base font-semibold">
          {title ?? "会话"}
        </span>
      );
    },
  });
  workbench.register("sidebar", {
    id: "project-tree",
    label: "会话",
    panelLabel: "项目树",
    default: true,
    Icon: MessageCircleIcon,
    activeIconSrc: conversationsIcon,
    View: function Tree() {
      return (
        <ProjectViewContext.Provider value={binding}>
          <ProjectTree project={project} />
        </ProjectViewContext.Provider>
      );
    },
  });
  workbench.register("sidebar", {
    id: "supervisor",
    label: "Supervisor",
    order: 5,
    Icon: BotIcon,
    View: SupervisorSidebar,
    WorkArea: function WorkArea() {
      return <SupervisorWorkspace chat={<SupervisorChat app={app} />} />;
    },
    unread: {
      getCount: () =>
        model.store.getState().items.filter((item) => groupOf(item) === "need")
          .length,
      subscribe: (listener) => model.store.subscribe(listener),
    },
  });
  const placeholder = (
    id: string,
    label: string,
    order: number,
    Icon: ComponentType<{ className?: string }>,
    activeIconSrc: string,
  ) =>
    workbench.register("sidebar", {
      id,
      label,
      order,
      Icon,
      activeIconSrc,
      View: () => <div className="flex-1" />,
      WorkArea: () => (
        <EmptyState
          icon={createElement(Icon)}
          title="与现有应用相同，原型里没有内容"
          className="pt-28"
        />
      ),
    });
  placeholder("workflow", "工作流", 10, WorkflowIcon, workflowIcon);
  workbench.register("sidebar", {
    id: "task-board",
    label: "任务看板",
    order: 15,
    Icon: KanbanIcon,
    activeIconSrc: taskBoardIcon,
    View: function Sidebar() {
      return <BoardSidebar board={board} project={project} />;
    },
    WorkArea: function WorkArea() {
      return (
        <BoardWorkspace
          board={board}
          project={project}
          assistant={assistant}
          dispatch={(taskId, path) => {
            const target = board.store
              .getState()
              .tasks.find((item) => item.id === taskId)!;
            const workspacePath = target.project ?? path!;
            const created = model.addSession(target.title, workspacePath);
            model.message(
              created.id,
              [target.title, target.notes].filter(Boolean).join("\n\n"),
            );
            return board.link(
              taskId,
              {
                workspacePath,
                agentKey,
                sessionId: created.id,
                title: target.title,
              },
              true,
            );
          }}
          openSession={(link) => {
            openSession(link.sessionId);
            return Promise.resolve();
          }}
        />
      );
    },
  });
  placeholder("scheduled-tasks", "定时任务", 20, ClockIcon, scheduledIcon);
  placeholder("plugin-management", "插件管理", 30, PuzzleIcon, pluginIcon);
  navigate("supervisor");

  return { app, workbench };
}

function SupervisorChat({ app }: { readonly app: PrototypeApp }) {
  const width = useStore(app.model.store, (state) => state.chatWidth);
  return (
    <AssistantPane
      board={app.board}
      assistant={app.assistant}
      project={app.project}
      width={width ?? 360}
      onWidthChange={(chatWidth) => app.model.store.setState({ chatWidth })}
      onClose={() => app.model.store.setState({ chatOpen: false })}
    />
  );
}

/** 打开原型时的样子：几种常见状态各有一条。 */
export function seedDemo(app: PrototypeApp) {
  app.reset();
  const { model } = app;
  model.seed(
    {
      title: "升级 Tauri 到 2.9",
      project: repo,
      criteria: "三个平台都能打包",
      at: Date.now() - 86_400_000,
    },
    "done",
    { outcome: "completed" },
  );
  model.seed(
    {
      title: "升级构建依赖",
      goal: "把构建依赖升级到当前稳定版",
      project: repo,
      criteria: "构建和测试通过",
    },
    "review",
  );
  model.seed(
    {
      title: "整理发布说明",
      goal: "按功能分组，附上已知问题",
      project: repo,
      criteria: "每条都有对应 PR",
      taskId: "t-release",
    },
    "queued",
    { note: "升级构建依赖" },
  );
  model.seed(
    {
      title: "修复登录页报错",
      goal: "手机号登录时偶尔提示未知错误",
      project: site,
      criteria: "登录测试通过",
      taskId: "t-login",
      reason: "提到「登录」，属于 company-site",
      at: Date.now(),
    },
    "proposed",
  );
  model.store.setState({ sessionsCreated: 0 });
}
