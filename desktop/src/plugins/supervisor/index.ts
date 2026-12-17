/**
 * Supervisor：人把事情交代给它，整理成跟进项，人确认后新建会话执行。
 *
 * - 跟进项应用级保存，与看板待办分开，互相只存关联；
 * - 派发由人点「开始」触发；用户交代时说了直接开始的，Agent 整理好就替他开始；
 * - 工作流插件可有可无：有可用的工作流时，跟进项可以交给它做；
 * - Supervisor 有自己的工作目录（私有工作区），对话都开在那里，用应用的主会话显示在本页面上；
 *   看板插件给这些对话看板工具，这里接上跟进项工具；
 * - 计时由定时任务插件负责，到点另开一段对话来做；
 * - 开了主动跟进时，会话停下、出错或很久没动静，先另开一段对话看一眼再叫人。
 */
import type { Context } from "cordis";
import { createElement, type ComponentType } from "react";
import { createStore } from "zustand/vanilla";
import type { ProjectConversationViewProps } from "../project/service.ts";
import { createHomeChat } from "./chat/homeChat.ts";
import {
  flushNativeConfiguration,
  nativeConfigurationStatus,
} from "../host/service.ts";
import { pathKey } from "../../shared/panelPaths.ts";
import { createSnapshotView } from "../../shared/state/readonlySnapshot.ts";
import { basenameOf } from "../../shared/workspaceText.ts";
import { BotIcon } from "../../shared/ui/icons.tsx";
import { readSessionContext } from "./sessions/context.ts";
import { createConsultant } from "./sessions/consult.ts";
import { createSessionFinder, toArranged } from "./sessions/finder.ts";
import type { SessionRecordTurn } from "../host/types.ts";
import type { TaskFollowUp, TaskSupervisor } from "../taskBoard/types.ts";
import { createSessionTools, scopeOf } from "./agent/sessionTools.ts";
import {
  createFollowUpTools,
  resolveProject,
  type KnownProject,
} from "./agent/tools.ts";
import type { TaskRun } from "../scheduledTasks/service.ts";
import { createScheduleTools, isScheduleTool } from "./agent/scheduleTools.ts";
import {
  createExecutor,
  executorId,
  savedConversation,
} from "./schedules/executor.ts";
import { createLedgerTools, isLedgerTool } from "./agent/ledgerTools.ts";
import { createLedger, permissionsKey } from "./ledger/ledger.ts";
import { createRecorder } from "./ledger/recorder.ts";
import { createFollowUpEngine } from "./followUps/engine.ts";
import {
  createOverseer,
  oversightKey,
  type Overseer,
} from "./oversight/overseer.ts";
import {
  createFollowUpStore,
  followUpOfTask,
  needsYou,
  parseSupervisorView,
  statusText,
  type FollowUp,
} from "./followUps/state.ts";
import type { SupervisorService } from "./service.ts";
import { createWorkflowSource } from "./workflows/source.ts";
import { reviewKey, seedReview } from "./schedules/review.ts";
import { SupervisorSidebar } from "./ui/SupervisorSidebar.tsx";
import { SupervisorWorkspace } from "./ui/SupervisorWorkspace.tsx";
import {
  SupervisorUiContext,
  type SupervisorUi,
} from "./ui/supervisorHooks.ts";

export const name = "supervisor";
export const inject = [
  "host",
  "project",
  "agents",
  "workbench",
  "taskBoard",
  "scheduledTasks",
];

const storageKey = "aaw-desktop/supervisor.v1";
/** 提问用的临时副本（有的 Agent 删不掉）和主动跟进的对话：记下来一直不显示。 */
const copiesKey = "aaw-desktop/supervisor-copies.v1";
const viewKey = "aaw-desktop/supervisor-view.v1";
const section = "supervisor";
const highlightMs = 2400;

/** 本次运行里装过 Supervisor 的宿主。 */
const loadedHosts = new WeakSet<object>();

const recordPages = 5;
const recordPageTurns = 10;

interface SessionCopy {
  readonly workspacePath: string;
  readonly agentKey: string;
  readonly sessionId: string;
}

function parseCopies(raw: string | null): readonly SessionCopy[] {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item: unknown): item is SessionCopy =>
        typeof item === "object" &&
        item !== null &&
        ["workspacePath", "agentKey", "sessionId"].every(
          (key) => typeof (item as Record<string, unknown>)[key] === "string",
        ),
    );
  } catch {
    return [];
  }
}

export function apply(ctx: Context) {
  const { host, project, agents, workbench, taskBoard, scheduledTasks } = ctx;
  let disposed = false;
  let sequence = 1_700_000_000;

  const readSaved = (key: string) => {
    const { error } = nativeConfigurationStatus.getState();
    if (host.isNative() && error) throw new Error(error);
    return host.storage.getItem(key);
  };
  /** 存下了才算成功。 */
  const save = async (key: string, raw: string) => {
    if (host.storage.setConfigurationItems)
      return host.storage.setConfigurationItems({ [key]: raw });
    host.storage.setItem(key, raw);
    await flushNativeConfiguration();
    const { error } = nativeConfigurationStatus.getState();
    if (error) throw new Error(error);
  };
  // 同一个宿主上第二次装上，是在设置里关掉又打开了：会话没有跟着停。
  const reloaded = loadedHosts.has(host)
    ? {
        isLive: (item: FollowUp) => {
          if (item.run) return true;
          const session = item.session;
          if (!session) return false;
          return Object.values(
            project.sessions.activity.getState().entries,
          ).some(
            (entry) =>
              entry.sessionId === session.sessionId &&
              entry.agentKey === session.agentKey &&
              (entry.status === "running" || entry.status === "waiting"),
          );
        },
      }
    : undefined;
  loadedHosts.add(host);
  const followUps = createFollowUpStore({
    read: () => readSaved(storageKey),
    write: (data) => save(storageKey, JSON.stringify(data)),
    reloaded,
  });
  const { store } = followUps;

  // 右侧面板的展开和宽度、上次看简报的时间是界面状态：单独保存，不进跟进项记录。
  store.setState(parseSupervisorView(host.storage.getItem(viewKey)));
  ctx.effect(
    () =>
      store.subscribe(({ isPanelOpen, panelWidth, seenAt }, previous) => {
        if (
          isPanelOpen !== previous.isPanelOpen ||
          panelWidth !== previous.panelWidth ||
          seenAt !== previous.seenAt
        )
          host.storage.setItem(
            viewKey,
            JSON.stringify({ isPanelOpen, panelWidth, seenAt }),
          );
      }),
    "supervisor:view",
  );
  // 简报只列上次看过之后的：开始看时定下起点，离开时记下这次开始看的时间。
  ctx.effect(() => {
    let viewingSince: number | null = null;
    const sync = () => {
      const isViewing =
        workbench.navigation.getState().sidebarId === section &&
        store.getState().isPanelOpen &&
        store.getState().page === "brief";
      if (isViewing && viewingSince === null) {
        viewingSince = Date.now();
        store.setState({ since: store.getState().seenAt ?? 0 });
      } else if (!isViewing && viewingSince !== null) {
        store.setState({ seenAt: viewingSince });
        viewingSince = null;
      }
    };
    sync();
    const stops = [
      workbench.navigation.subscribe(sync),
      store.subscribe((next, previous) => {
        if (
          next.page !== previous.page ||
          next.isPanelOpen !== previous.isPanelOpen
        )
          sync();
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, "supervisor:brief");

  const taskOf = (id: string | null) =>
    id === null
      ? undefined
      : taskBoard.store.getState().tasks.find((task) => task.id === id);

  const openFollowUp = (id: string) => {
    taskBoard.store.setState({ detail: null });
    store.setState({
      filter: { kind: "all" },
      page: "followUps",
      isPanelOpen: true,
      detail: id,
    });
    workbench.navigation.getState().openSidebar(section);
  };
  // ---- 定时任务 ----

  const agentId = () =>
    agents.configuration.getState().activeAgentId || agents.selectedId;
  const scheduleTasks = () =>
    scheduledTasks.store
      .getState()
      .tasks.filter((task) => task.executor === executorId);
  const scheduleRuns = () => {
    const ids = new Set(scheduleTasks().map(({ id }) => id));
    return scheduledTasks.store
      .getState()
      .runs.filter((run) => ids.has(run.taskId));
  };
  const chat = createHomeChat({
    project,
    storage: host.storage,
    selectedAgentKey: () =>
      agents.selectionKey(project.projects.workspace.getState().toolPaths),
    persist: () => void flushNativeConfiguration(),
  });
  /** 在页面上显示 Supervisor 的一段对话；以前开在项目里的，到项目里打开。 */
  const showChat = async (session: {
    readonly workspacePath: string;
    readonly agentKey: string;
    readonly sessionId: string;
  }) => {
    const { home } = chat.state.getState();
    if (!home || pathKey(session.workspacePath) !== pathKey(home))
      return taskBoard.openSession(session);
    store.setState({ detail: null });
    workbench.navigation.getState().openSidebar(section);
    await chat.show(session);
  };
  const showRun = (run: Pick<TaskRun, "id">) => {
    taskBoard.store.setState({ detail: null });
    store.setState({
      page: "schedules",
      isPanelOpen: true,
      detail: null,
      error: "",
    });
    workbench.navigation.getState().openSidebar(section);
    void scheduledTasks.openRunDetails(run.id).catch(() => {});
  };
  const openRunChat = async (run: TaskRun) => {
    const saved = savedConversation(
      scheduleTasks().find(({ id }) => id === run.taskId),
      run,
    );
    if (!saved) throw new Error("这次运行没有留下对话");
    await showChat(saved);
  };

  const openTask = (id: string) => {
    store.setState({ detail: null });
    taskBoard.store.setState({ filter: { kind: "all" }, detail: id });
    workbench.navigation.getState().openSidebar("task-board");
  };

  /** 停下待验收或出错时提醒；等授权由应用统一提醒，窗口在前台时不打扰。 */
  const notify = (message: {
    readonly title: string;
    readonly body: string;
    readonly tag: string;
    readonly extra: Readonly<Record<string, string>>;
  }) => {
    if (
      !host.notifications.isAvailable() ||
      (document.hasFocus() && document.visibilityState !== "hidden")
    )
      return;
    void (async () => {
      if (!(await host.notifications.ensurePermission()) || disposed) return;
      await host.notifications.send({
        id: ++sequence,
        ...message,
      });
    })().catch(() => {});
  };

  // 桌面端之外没有账本文件，只在这次打开期间保留。
  const ledger = createLedger({
    append: (line) => host.supervisorLedger?.append(line) ?? Promise.resolve(),
    read: (limit) =>
      host.supervisorLedger?.read(limit) ??
      Promise.resolve({ lines: [], hasMore: false }),
    readPermissions: () => readSaved(permissionsKey),
    writePermissions: (raw) => save(permissionsKey, raw),
  });
  void ledger.load();
  const recorder = createRecorder({
    ledger,
    environmentOf: (followUpId) =>
      oversight.overseer?.environmentOf(followUpId)?.label,
    sessions: project.sessions,
    tasks: () => taskBoard.store.getState().tasks,
    followUps: () => store.getState().items,
    schedules: () =>
      new Map(
        scheduleTasks()
          .filter((task) => !task.deleted)
          .map((task) => [
            task.id,
            {
              title: task.name,
              fields: {
                名称: task.name,
                时间: scheduledTasks.scheduleText(task.schedule),
                要求: task.prompt,
                状态: task.enabled ? "启用" : "停用",
              },
            },
          ]),
      ),
    agentId,
  });

  const agentKeyOf = (agentId: string) =>
    agents.selectionKey(
      project.projects.workspace.getState().toolPaths,
      agentId,
    );
  const copies = new Map<string, SessionCopy>(
    parseCopies(host.storage.getItem(copiesKey)).map((copy) => [
      copy.sessionId,
      copy,
    ]),
  );
  if (copies.size)
    project.sessions.excludeSessionsFromCatalog([...copies.values()]);
  const saveCopies = () =>
    host.storage.setItem(copiesKey, JSON.stringify([...copies.values()]));
  const finder = createSessionFinder({
    copies: () => [
      ...copies.keys(),
      // 自动运行的对话是它自己的，不算人做过的事。
      ...scheduleRuns().flatMap(({ session }) =>
        session ? [session.sessionId] : [],
      ),
    ],
    taskTitles: ({ workspacePath, sessionId }) =>
      taskBoard.store
        .getState()
        .tasks.filter((task) =>
          task.sessions.some(
            (link) =>
              link.sessionId === sessionId &&
              pathKey(link.workspacePath) === pathKey(workspacePath),
          ),
        )
        .map((task) => task.title),
    search: host.taskBoardTools?.searchSessions,
    project,
    projects: () => knownProjects(),
    items: () => store.getState().items,
    agent: (agentId) => {
      const adapter = agents.resolve(agentId);
      return (
        adapter && {
          key: agentKeyOf(agentId),
          name: adapter.displayName,
        }
      );
    },
    contextUsage: (session) => readSessionContext(host.storage, session),
    git: host.git,
  });

  const workflows = createWorkflowSource();
  ctx.inject(["workflowUi"], (scoped) => {
    scoped.effect(
      () => workflows.attach(scoped.workflowUi.delegate),
      "supervisor:workflows",
    );
  });

  const oversight: { overseer?: Overseer } = {};
  const engine = createFollowUpEngine({
    onHandled: (recordId, outcome) =>
      void ledger.markOutcome(recordId, outcome),
    wantsLook: (item) => oversight.overseer?.wants(item) ?? false,
    followUps,
    project,
    workflows,
    blockedReason: finder.blockedReason,
    changesSince: finder.changesSince,
    agentId,
    isExiting: () => host.exitGate.isExiting(),
    onLinked: async (item, session) => {
      const task = taskOf(item.taskId);
      if (!task) return;
      await taskBoard.link(
        task.id,
        {
          workspacePath: session.workspacePath,
          agentKey: session.agentKey,
          sessionId: session.sessionId,
          title: item.title,
        },
        true,
      );
    },
    onRunStarted: async (item) => {
      const task = taskOf(item.taskId);
      if (task?.column === "todo") await taskBoard.move(task.id, "doing");
    },
    // 待办上还有别的没结束的跟进项时不动它。
    onCompleted: async (item) => {
      const task = taskOf(item.taskId);
      const isShared = store
        .getState()
        .items.some(
          (other) => other.taskId === item.taskId && other.status !== "done",
        );
      if (task && task.column !== "done" && !isShared)
        await taskBoard.move(task.id, "done");
    },
    onReopened: async (item) => {
      const task = taskOf(item.taskId);
      if (task?.column === "done") await taskBoard.move(task.id, "doing");
    },
    onRevisited: (decision, outcome) =>
      void ledger.markOutcome(decision.id, outcome).catch(() => {}),
    onNeedsUser: (item) =>
      notify({
        title: item.attention === "failed" ? "执行出错" : statusText(item),
        body: item.advice ? `${item.title}\n${item.advice}` : item.title,
        tag: `supervisor:${item.id}`,
        extra: { supervisorFollowUp: item.id },
      }),
  });

  const overseer = createOverseer({
    followUps,
    engine,
    ledger,
    environmentOf: ({ session }) => {
      if (!session) return { key: "workflow", label: "工作流" };
      const agent =
        agents.resolve(session.agentId)?.displayName ?? session.agentId;
      const model = project.sessions.readLiveSession?.(session)?.model;
      return model
        ? {
            key: `${session.agentId}/${model.id}`,
            label: `${agent} · ${model.name}`,
          }
        : { key: session.agentId, label: agent };
    },
    run: (request) => taskBoard.runConversation(request),
    cancel: (session) => {
      try {
        project.conversation.cancel(session);
      } catch {
        // 对话已经关掉。
      }
    },
    agentId,
    isExiting: () => host.exitGate.isExiting(),
    read: () => host.storage.getItem(oversightKey),
    write: (raw) => host.storage.setItem(oversightKey, raw),
    onOpened: ({ workspacePath, agentKey, sessionId }) => {
      const own = { workspacePath, agentKey, sessionId };
      copies.set(sessionId, own);
      saveCopies();
      project.sessions.excludeSessionsFromCatalog([own]);
    },
  });
  oversight.overseer = overseer;
  const openLookChat = async ({ look }: FollowUp) => {
    if (!look) throw new Error("没有留下对话");
    await showChat(look);
  };

  const readRecords = host.taskBoardTools?.readSessionRecords;
  const consultant = createConsultant({
    project,
    readTurns: async (session) => {
      if (!readRecords) return [];
      const scopes = [scopeOf(session)];
      const turns: SessionRecordTurn[] = [];
      const [latest] = await readRecords({ scopes, recentTurns: 1 });
      // 一次读不完长会话，从最近的往前分几次读。
      let to = latest?.totalTurns ?? 0;
      for (let page = 0; page < recordPages && to > 0; page++) {
        const fromTurn = Math.max(1, to - recordPageTurns + 1);
        const [read] = await readRecords({
          scopes,
          fromTurn,
          toTurn: to,
          maxChars: 900,
        });
        turns.unshift(...(read?.turns ?? []));
        to = fromTurn - 1;
      }
      return turns;
    },
    onCopied: (copy) => {
      copies.set(copy.sessionId, copy);
      saveCopies();
    },
    onDeleted: (copy) => {
      copies.delete(copy.sessionId);
      saveCopies();
    },
    onSettled: (asked) => {
      if (asked.followUpId) void engine.noteAsked(asked.followUpId, asked);
    },
  });

  const knownProjects = (): readonly KnownProject[] => {
    const workspace = project.projects.workspace.getState();
    const paths = [
      workspace.activePath,
      workspace.selectedPath,
      ...workspace.pinnedPaths,
      ...workspace.recentWorkspaces.map(({ path }) => path),
    ].filter((path): path is string => Boolean(path));
    return [
      ...new Map(paths.map((path) => [pathKey(path), path])).values(),
    ].map((path) => ({
      path,
      name: workspace.projectFolders?.[pathKey(path)]?.name || basenameOf(path),
    }));
  };

  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  const highlight = (id: string) => {
    clearTimeout(highlightTimer);
    store.setState({ highlighted: id });
    highlightTimer = setTimeout(
      () => store.setState({ highlighted: null }),
      highlightMs,
    );
  };

  const tools = createFollowUpTools({
    followUps,
    engine,
    finder,
    sessions: createSessionTools({
      finder,
      read: readRecords,
      live: (session) => project.sessions.readLiveSession?.(session),
      resolveProject: (input) => resolveProject(input, knownProjects()),
      projectName: (path) =>
        knownProjects().find((item) => pathKey(item.path) === pathKey(path))
          ?.name,
      taskSessions: (id) =>
        taskOf(id)?.sessions.map(({ sessionId }) => sessionId),
    }),
    consultant,
    workflows,
    projects: knownProjects,
    taskTitle: (id) => taskOf(id)?.title,
    onProposed: highlight,
  });

  const runLedgerTool = createLedgerTools({
    ledger,
    recorder,
    resolveProject: (input) => resolveProject(input, knownProjects()),
    projectName: (path) =>
      knownProjects().find((item) => pathKey(item.path) === pathKey(path))
        ?.name ?? path,
    onRequested: (permission) =>
      notify({
        title: "Supervisor 申请许可",
        body: permission.action,
        tag: `supervisor-permission:${permission.id}`,
        extra: { supervisorLedger: permission.id },
      }),
  });
  const runScheduleTool = createScheduleTools({
    scheduledTasks,
    executor: executorId,
  });

  // ---- 接到看板 ----

  const linkedFollowUps = createSnapshotView(store, ({ items }) => {
    const result: Record<string, TaskFollowUp> = {};
    for (const { taskId } of items) {
      if (!taskId || result[taskId]) continue;
      const item = followUpOfTask(items, taskId);
      if (item)
        result[taskId] = {
          id: item.id,
          label: statusText(item),
          isOpen: item.status !== "done",
        };
    }
    return result;
  });
  const handOver: TaskSupervisor["handOver"] = async (taskId, path) => {
    const task = taskOf(taskId);
    if (!task) throw new Error("任务已删除");
    const current = followUpOfTask(store.getState().items, taskId);
    if (current && current.status !== "done") return;
    const id = await engine.create(
      {
        title: task.title,
        goal: task.notes.trim() || task.title,
        project: task.project ?? path ?? null,
        origin: `看板待办：${task.title}`,
        taskId,
      },
      "user",
    );
    highlight(id);
  };
  const attach = (home?: string) =>
    taskBoard.attachSupervisor({
      ...(home ? { home } : {}),
      openPage: () => workbench.navigation.getState().openSidebar(section),
      followUps: linkedFollowUps.snapshot,
      handOver,
      openFollowUp,
      ownsSession: engine.isDispatched,
      runTool: (name, args) =>
        isScheduleTool(name)
          ? runScheduleTool(name, args)
          : tools.runChatTool(name, args),
      ledger: {
        run: ({ name, args }, target, execute) =>
          isLedgerTool(name)
            ? runLedgerTool(name, args, target)
            : recorder.record({ name, args }, target, (started) =>
                name === "follow_up_decide"
                  ? overseer.decide(args, target, started?.id)
                  : execute(),
              ),
        observe: recorder.observe,
      },
    });
  // 先准备好自己的工作目录再接到看板：它的对话都开在那里。
  ctx.effect(() => {
    let alive = true;
    let detach: (() => void) | undefined;
    let unregister: (() => void) | undefined;
    const ledger = host.supervisorLedger;
    if (!ledger) detach = attach();
    else
      void ledger
        .home()
        .then((home) => {
          if (!alive) return;
          unregister = project.projects.registerPrivateWorkspace(home);
          chat.state.setState({ home });
          detach = attach(home);
        })
        .catch((cause: unknown) => {
          if (!alive) return;
          chat.state.setState({
            error: `Supervisor 的工作目录没有准备好：${cause instanceof Error ? cause.message : String(cause)}`,
          });
          detach = attach();
        });
    return () => {
      alive = false;
      detach?.();
      unregister?.();
      chat.state.setState({ home: null });
    };
  }, "supervisor:task-board");
  const conversationView = createStore<{
    View?: ComponentType<ProjectConversationViewProps>;
  }>(() => ({}));
  ctx.inject(["projectViews"], (scoped) => {
    scoped.effect(() => {
      conversationView.setState({ View: scoped.projectViews.ConversationView });
      return () => conversationView.setState({ View: undefined });
    }, "supervisor:conversation-view");
  });
  void seedReview({
    scheduledTasks,
    read: () => host.storage.getItem(reviewKey),
    write: (raw) => host.storage.setItem(reviewKey, raw),
  }).catch(() => {});
  ctx.effect(
    () =>
      scheduledTasks.registerExecutor(
        createExecutor({
          taskBoard,
          activity: project.sessions.activity,
          agentId,
          show: showRun,
          onWaiting: (task, run) =>
            notify({
              title: "Supervisor 等你处理",
              body: task.name,
              tag: `supervisor-run:${run.id}`,
              extra: { supervisorRun: run.id },
            }),
        }),
      ),
    "supervisor:schedules",
  );

  // ---- 项目侧栏的会话菜单 ----

  /** 为这个会话新建跟进项；用不了时仍打开新建，说明原因。 */
  const handSession = async (target: {
    readonly workspacePath: string;
    readonly sessionId: string;
    readonly title: string;
  }) => {
    const found = await finder
      .get(target.sessionId, { workspacePath: target.workspacePath })
      .catch(() => undefined);
    if (disposed) return;
    taskBoard.store.setState({ detail: null });
    store.setState({
      filter: { kind: "all" },
      page: "followUps",
      isPanelOpen: true,
      handed: {
        project: target.workspacePath,
        session: found && !found.blocked ? toArranged(found) : null,
      },
      detail: "new",
      error:
        found && !found.blocked
          ? ""
          : `「${found?.title ?? target.title}」现在不能接着用：${found?.blocked ?? "本机没有它的记录"}`,
    });
    workbench.navigation.getState().openSidebar(section);
  };
  if (finder.isAvailable)
    ctx.effect(
      () =>
        project.sessions.registerSessionAction({
          id: "supervisor",
          label: "交给 Supervisor",
          Icon: BotIcon,
          run: (session) => void handSession(session),
        }),
      "supervisor:session-action",
    );

  // ---- 派发出去的会话 ----

  const bind = taskBoard.bindFollowUpTools;
  if (bind) {
    ctx.effect(
      () =>
        project.sessions.registerSessionTools(tools.createReportProvider(bind)),
      "supervisor:session-tools",
    );
    ctx.inject(["mcp"], (scoped) => {
      scoped.effect(
        () =>
          scoped.mcp.registerBuiltin({
            id: "aaw-supervisor",
            name: "Supervisor",
            description: "派发出去的会话用它汇报进展、结果和证据。",
            scope: "Supervisor 派发的会话",
            probe: { transport: "http", acquire: tools.probe(bind) },
          }),
        "supervisor:mcp-catalog",
      );
    });
  }

  const { create, edit, start, pause, resume, retry, complete, drop } = engine;
  ctx.provide("supervisor", {
    store,
    create,
    edit,
    start,
    pause,
    resume,
    retry,
    complete,
    drop,
    openFollowUp,
  } satisfies SupervisorService);

  // ---- 界面 ----

  const ui: SupervisorUi = {
    store,
    engine,
    overseer,
    openLookChat,
    ledger,
    decide: async (id, choice) => {
      const { action, isOnce, sessionId } = await ledger.decide(id, choice);
      const text =
        choice === "deny"
          ? `拒绝：${action}`
          : `允许：${action}${isOnce ? "（只这一次）" : ""}`;
      // 让等着的对话接着往下走。
      if (await taskBoard.tellSupervisor(text, sessionId)) return;
      // 对话已经关了：拒绝了就不用再叫醒它；允许了就打开它再说。
      if (choice === "deny" || !sessionId) return;
      const run = scheduleRuns().find(
        ({ session }) => session?.sessionId === sessionId,
      );
      const looked = store
        .getState()
        .items.find(({ look }) => look && look.sessionId === sessionId);
      if (run) await openRunChat(run);
      else if (looked) await openLookChat(looked);
      else await chat.show({ sessionId });
      await taskBoard.tellSupervisor(text, sessionId);
    },
    scheduledTasks,
    openRunChat,
    finder,
    consultant,
    workflows,
    project,
    taskBoard,
    chat,
    conversationView,
    openTask,
    openSession: (session) => taskBoard.openSession(session),
    openArranged: ({ workspacePath, agentId, sessionId }) =>
      taskBoard.openSession({
        workspacePath,
        agentKey: agentKeyOf(agentId),
        sessionId,
      }),
  };
  ctx.effect(
    () =>
      workbench.register("sidebar", {
        id: section,
        label: "Supervisor",
        order: 5,
        Icon: BotIcon,
        View: () =>
          createElement(
            SupervisorUiContext,
            { value: ui },
            createElement(SupervisorSidebar),
          ),
        WorkArea: () =>
          createElement(
            SupervisorUiContext,
            { value: ui },
            createElement(SupervisorWorkspace),
          ),
        unread: {
          getCount: () =>
            store.getState().items.filter(needsYou).length +
            ledger.store
              .getState()
              .permissions.filter(({ status }) => status === "pending").length +
            scheduleRuns().filter(({ unread }) => unread).length,
          subscribe: (listener) => {
            const stops = [
              store.subscribe((next, previous) => {
                if (next.items !== previous.items) listener();
              }),
              ledger.store.subscribe((next, previous) => {
                if (next.permissions !== previous.permissions) listener();
              }),
              scheduledTasks.store.subscribe((next, previous) => {
                if (next.runs !== previous.runs) listener();
              }),
            ];
            return () => stops.forEach((stop) => stop());
          },
        },
      }),
    "supervisor:sidebar",
  );

  ctx.effect(() => {
    const registration = host.notifications.isAvailable()
      ? host.notifications.listen(({ actionId, extra }) => {
          const id = extra?.supervisorFollowUp;
          const isLedger = typeof extra?.supervisorLedger === "string";
          const runId = extra?.supervisorRun;
          const isRun = typeof runId === "string";
          if (
            actionId !== "tap" ||
            (typeof id !== "string" && !isLedger && !isRun)
          )
            return;
          void host.window
            .showAndFocus()
            .then(() => {
              if (disposed) return;
              if (typeof id === "string") openFollowUp(id);
              else if (isRun) showRun({ id: runId });
              else workbench.navigation.getState().openSidebar(section);
            })
            .catch(() => {});
        })
      : undefined;
    void registration?.catch(() => {});
    void engine.pump();
    overseer.sync();
    return () => {
      disposed = true;
      clearTimeout(highlightTimer);
      consultant.dispose();
      overseer.dispose();
      engine.dispose();
      linkedFollowUps.dispose();
      void registration?.then((unlisten) => unlisten()).catch(() => {});
    };
  }, "supervisor:resources");
}
