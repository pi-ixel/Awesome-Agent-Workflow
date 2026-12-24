/**
 * Supervisor：替用户记着手上的每一件事，商量清楚后交给会话做，核实结果。
 *
 * - 一段主对话，每个事项各一段对话，都开在它自己的工作目录里，用应用的主会话视图显示；
 * - 程序只保存事实、传递变化、守住规则，下一步做什么由它判断；
 * - 看板、工作流可有可无：看板的工具并进它的一组，有可用的工作流时可以交给工作流做；
 * - 计时由定时任务插件负责，到点另开一段对话来做。
 */
import type { Context } from "cordis";
import { createElement, type ComponentType } from "react";
import { createStore } from "zustand/vanilla";
import { pathKey } from "../../shared/panelPaths.ts";
import { createSnapshotView } from "../../shared/state/readonlySnapshot.ts";
import { BotIcon } from "../../shared/ui/icons.tsx";
import { basenameOf } from "../../shared/workspaceText.ts";
import {
  flushNativeConfiguration,
  nativeConfigurationStatus,
} from "../host/service.ts";
import type { SessionRecordTurn } from "../host/types.ts";
import type {
  ProjectConversationViewProps,
  SessionTarget,
} from "../project/service.ts";
import type { TaskRun } from "../scheduledTasks/service.ts";
import type { TaskMatter } from "../taskBoard/types.ts";
import { createAskTools, workflowsText } from "./agent/askTools.ts";
import type { Caller } from "./agent/caller.ts";
import { assemble, readGuide, type ThreadKind } from "./agent/content.ts";
import { createEvidence } from "./agent/evidence.ts";
import { isQuoteOf } from "./agent/quotes.ts";
import { createLedgerTools, isLedgerTool } from "./agent/ledgerTools.ts";
import { createMatterTools } from "./agent/matterTools.ts";
import { resolveProject, type KnownProject } from "./agent/projects.ts";
import { createScheduleTools, isScheduleTool } from "./agent/scheduleTools.ts";
import { createSessionTools, scopeOf } from "./agent/sessionTools.ts";
import { createToolset, type ToolRunner } from "./agent/toolset.ts";
import { countNotices } from "./ui/notice.ts";
import { createChat } from "./chat/chat.ts";
import { createMemoryDocs } from "./storage/docs.ts";
import {
  createLedger,
  permissionsKey,
  stanceOf,
  type Environment,
  type Stance,
} from "./ledger/ledger.ts";
import { createRecorder } from "./ledger/recorder.ts";
import { createMatterActions, newMatterId } from "./matters/actions.ts";
import { describeMatter, describeNews } from "./matters/describe.ts";
import { legacyKey, migrateLegacy } from "./matters/migrate.ts";
import {
  hasMovingWork,
  isOpen,
  sameSession,
  statusText,
  type Matter,
  type Work,
  type WorkSession,
} from "./matters/model.ts";
import { createMatterStore, withWork } from "./matters/store.ts";
import { createRuns } from "./runs/runs.ts";
import {
  createExecutor,
  executorId,
  type RunConversation,
} from "./schedules/executor.ts";
import { reviewKey, seedReview } from "./schedules/review.ts";
import type { SupervisorService } from "./service.ts";
import { createConsultant } from "./sessions/consult.ts";
import { readSessionContext } from "./sessions/context.ts";
import { createSessionFinder } from "./sessions/finder.ts";
import { createSettings, settingsKey } from "./settings/settings.ts";
import { knownAgents } from "./threads/agents.ts";
import {
  createThreads,
  mainThread,
  type SeedTurn,
  type Segment,
  type ThreadSeed,
} from "./threads/threads.ts";
import { SupervisorSidebar } from "./ui/SupervisorSidebar.tsx";
import { SupervisorWorkspace } from "./ui/SupervisorWorkspace.tsx";
import {
  SupervisorUiContext,
  type SupervisorUi,
} from "./ui/supervisorHooks.ts";
import { createView, serializeView } from "./ui/view.ts";
import { createWorkflowSource } from "./workflows/source.ts";
import {
  createWorkRunner,
  lastReplyOf,
  userMessagesOf,
} from "./works/runner.ts";
import { createWaker, type WakeUsage } from "./works/wake.ts";

export const name = "supervisor";
export const inject = [
  "host",
  "project",
  "agents",
  "workbench",
  "taskBoard",
  "scheduledTasks",
];

/** 提问用的临时副本（有的 Agent 删不掉）：记下来一直不显示。 */
const copiesKey = "aaw-desktop/supervisor-copies.v1";
const viewKey = "aaw-desktop/supervisor-view.v1";
/** 今天自己看了几次。 */
const usageKey = "aaw-desktop/supervisor-oversight.v1";
/** 旧版最后看的那段对话。 */
const legacyChatKey = "aaw-desktop/supervisor-chat.v1";
const section = "supervisor";
const highlightMs = 2400;
/** 应用刚打开时先让别的先做，再整理会话索引。 */
const indexDelayMs = 8_000;
const scheduleTimeoutMs = 30 * 60_000;
const recordPages = 5;
const recordPageTurns = 10;
/** 从主对话带进事项对话的内容。 */
const seedRounds = 6;
/** 主对话换了新的一段时，提起多久以内结束的事项。 */
const recentMs = 3 * 24 * 60 * 60_000;

const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

interface SessionCopy {
  readonly workspacePath: string;
  readonly agentKey: string;
  readonly sessionId: string;
}

function parseRecord(raw: string | null): Readonly<Record<string, unknown>> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    return typeof value === "object" && value !== null
      ? (value as Readonly<Record<string, unknown>>)
      : {};
  } catch {
    return {};
  }
}

function parseCopies(raw: string | null): readonly SessionCopy[] {
  const value: unknown = parseRecord(raw);
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item: unknown): item is SessionCopy =>
      typeof item === "object" &&
      item !== null &&
      ["workspacePath", "agentKey", "sessionId"].every(
        (key) => typeof (item as Record<string, unknown>)[key] === "string",
      ),
  );
}

const runThread = (runId: string) =>
  `run-${runId.replace(/[^A-Za-z0-9_-]/g, "-")}`.slice(0, 80);
const isRunThread = (threadId: string) => threadId.startsWith("run-");

export function apply(ctx: Context) {
  const { host, project, agents, workbench, taskBoard, scheduledTasks } = ctx;
  const { sessions } = project;
  let disposed = false;
  let sequence = 1_700_000_000;
  let home: string | null = null;
  let markReady = () => {};
  /** 事项和对话读出来了，工作目录也登记好了。 */
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });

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

  // ---- 状态 ----

  const view = createView(host.storage.getItem(viewKey));
  ctx.effect(
    () =>
      view.subscribe((next, previous) => {
        const raw = serializeView(next);
        if (raw !== serializeView(previous)) host.storage.setItem(viewKey, raw);
      }),
    "supervisor:view",
  );
  const settings = createSettings({
    read: () => host.storage.getItem(settingsKey),
    write: (raw) => save(settingsKey, raw),
  });
  // 桌面端之外没有数据库，只在这次打开期间保留。
  const docs = host.supervisorDocs ?? createMemoryDocs();
  const matters = createMatterStore({ docs });
  const items = () => matters.store.getState().items;

  const openPage = () => workbench.navigation.getState().openSidebar(section);
  const openThread = (threadId: string) => {
    taskBoard.store.setState({ detail: null });
    view.setState({ page: "chat", threadId, error: "" });
    openPage();
  };
  const openMatter = (id: string) => {
    void (async () => {
      const matter = await matters.find(id);
      if (!matter || disposed) return;
      await threads.ensure(id, matter.title);
      openThread(id);
    })().catch((cause: unknown) => view.setState({ error: errorText(cause) }));
  };
  const openTask = (id: string) => {
    taskBoard.store.setState({ filter: { kind: "all" }, detail: id });
    workbench.navigation.getState().openSidebar("task-board");
  };

  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  const highlight = (id: string) => {
    clearTimeout(highlightTimer);
    view.setState({ highlighted: id });
    highlightTimer = setTimeout(
      () => view.setState({ highlighted: null }),
      highlightMs,
    );
  };

  /** 窗口在前台时不打扰。 */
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
      await host.notifications.send({ id: ++sequence, ...message });
    })().catch(() => {});
  };

  // ---- Agent ----

  const selectedAgent = () =>
    agents.configuration.getState().activeAgentId || agents.selectedId;
  /** Supervisor 用的 Agent：设置里定的；没定过、已经卸载时用当前选中的。 */
  const ownAgent = () => {
    const { agentId } = settings.store.getState();
    return agentId && agents.resolve(agentId) ? agentId : selectedAgent();
  };
  const agentKeyOf = (agentId: string) =>
    agents.selectionKey(
      project.projects.workspace.getState().toolPaths,
      agentId,
    );
  const agentIdOf = (agentKey: unknown) =>
    knownAgents(agents).find(({ id }) => agentKeyOf(id) === agentKey)?.id;
  const agentName = (agentId: string) =>
    agents.resolve(agentId)?.displayName ?? agentId;
  const environmentOf = ({ session, environment }: Work): Environment => {
    if (!session) return { key: "workflow", label: "工作流" };
    const model = sessions.readLiveSession?.(session)?.model;
    const agent = agentName(session.agentId);
    return model
      ? {
          key: `${session.agentId}/${model.id}`,
          label: `${agent} · ${model.name}`,
        }
      : (environment ?? { key: session.agentId, label: agent });
  };
  /** 记下这一项用的执行环境：设置里按它分别设替用户定多少。 */
  const noteEnvironment = (matterId: string, workId: string) => {
    const work = matters.get(matterId)?.works.find(({ id }) => id === workId);
    if (!work?.session && !work?.run) return;
    const environment = environmentOf(work);
    void ledger.noteEnvironment(environment);
    if (work.environment?.key !== environment.key)
      void matters
        .note(matterId, (matter) => withWork(matter, workId, { environment }))
        .catch(() => {});
  };
  const strictness: readonly Stance[] = ["ask", "routine", "free"];
  /** 一件事用了几个执行环境时，按最严的那个来。 */
  const judgmentOf = (matter: Matter) => {
    const { permissions } = ledger.store.getState();
    const environments = matter.works
      .filter((work) => work.session || work.run)
      .map(environmentOf);
    const stance = environments.reduce<Stance>(
      (strictest, { key }) => {
        const next = stanceOf(permissions, key);
        return strictness.indexOf(next) < strictness.indexOf(strictest)
          ? next
          : strictest;
      },
      environments.length ? "free" : "ask",
    );
    return {
      label:
        [...new Set(environments.map(({ label }) => label))].join("、") ||
        "还没有执行会话",
      stance,
      permissions,
    };
  };

  // ---- 项目和看板 ----

  const isExcluded = (path: string) =>
    settings.store
      .getState()
      .excluded.some((excluded) => pathKey(excluded) === pathKey(path));
  const knownProjects = (): readonly KnownProject[] => {
    const workspace = project.projects.workspace.getState();
    const paths = [
      workspace.activePath,
      workspace.selectedPath,
      ...workspace.pinnedPaths,
      ...workspace.recentWorkspaces.map(({ path }) => path),
    ].filter(
      (path): path is string =>
        Boolean(path) && (!home || pathKey(path!) !== pathKey(home)),
    );
    return [
      ...new Map(paths.map((path) => [pathKey(path), path])).values(),
    ].map((path) => ({
      path,
      name: workspace.projectFolders?.[pathKey(path)]?.name || basenameOf(path),
    }));
  };
  const readableProjects = () =>
    knownProjects().filter(({ path }) => !isExcluded(path));
  const projectName = (path: string) =>
    knownProjects().find((item) => pathKey(item.path) === pathKey(path))?.name;
  const findProject = (input: string) =>
    resolveProject(input, readableProjects());

  const taskOf = (id: string | null) =>
    id === null
      ? undefined
      : taskBoard.store.getState().tasks.find((task) => task.id === id);
  /** 待办上还有别的没结束的事项时不动它。 */
  const isTaskShared = (matter: Matter) =>
    items().some(
      (other) =>
        other.id !== matter.id &&
        other.taskId === matter.taskId &&
        isOpen(other),
    );

  // ---- 账本 ----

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
  const ledger = createLedger({
    append: (line) => host.supervisorLedger?.append(line) ?? Promise.resolve(),
    read: (limit) =>
      host.supervisorLedger?.read(limit) ??
      Promise.resolve({ lines: [], hasMore: false }),
    readPermissions: () => readSaved(permissionsKey),
    writePermissions: (raw) => save(permissionsKey, raw),
  });
  void ledger.load();
  const userSaidIn = (target: SessionTarget) =>
    userMessagesOf(sessions.readLiveSession?.(target)?.items ?? []);
  const recorder = createRecorder({
    ledger,
    userMessages: ({ target }) => userSaidIn(target),
    environmentOf: (matterId) => {
      const matter = matters.get(matterId);
      return matter && judgmentOf(matter).label;
    },
    tasks: () => taskBoard.store.getState().tasks,
    matters: items,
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
    agentId: ownAgent,
  });

  // ---- 会话 ----

  const copies = new Map<string, SessionCopy>(
    parseCopies(host.storage.getItem(copiesKey)).map((copy) => [
      copy.sessionId,
      copy,
    ]),
  );
  if (copies.size) sessions.excludeSessionsFromCatalog([...copies.values()]);
  const saveCopies = () =>
    host.storage.setItem(copiesKey, JSON.stringify([...copies.values()]));
  const records = host.sessionRecords;
  const finder = createSessionFinder({
    copies: () => [...copies.keys()],
    home: () => home,
    excluded: () => settings.store.getState().excluded,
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
    search: records && ((request) => records.search(request)),
    project,
    projects: readableProjects,
    matters: items,
    agent: (agentId) => {
      const adapter = agents.resolve(agentId);
      return adapter && { key: agentKeyOf(agentId), name: adapter.displayName };
    },
    contextUsage: (session) => readSessionContext(host.storage, session),
    git: host.git,
  });
  const consultant = createConsultant({
    project,
    readTurns: async (session) => {
      if (!records) return [];
      const scopes = [scopeOf(session)];
      const turns: SessionRecordTurn[] = [];
      const [latest] = await records.read({ scopes, recentTurns: 1 });
      // 一次读不完长会话，从最近的往前分几次读。
      let to = latest?.totalTurns ?? 0;
      for (let page = 0; page < recordPages && to > 0; page++) {
        const fromTurn = Math.max(1, to - recordPageTurns + 1);
        const [read] = await records.read({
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
  });

  const workflows = createWorkflowSource();
  ctx.inject(["workflowUi"], (scoped) => {
    scoped.effect(
      () => workflows.attach(scoped.workflowUi.delegate),
      "supervisor:workflows",
    );
  });

  // ---- 执行会话 ----

  const { foreground } = project.conversation;
  const isViewing = ({ workspacePath, sessionId }: WorkSession) =>
    document.hasFocus() &&
    foreground.session.getState().activeSessionId === sessionId &&
    sessions.isConversationVisible(workspacePath);
  const watchViewing = (listener: () => void) => {
    const stops = [
      foreground.session.subscribe((next, previous) => {
        if (next.activeSessionId !== previous.activeSessionId) listener();
      }),
      workbench.navigation.subscribe(listener),
    ];
    window.addEventListener("focus", listener);
    window.addEventListener("blur", listener);
    return () => {
      for (const stop of stops) stop();
      window.removeEventListener("focus", listener);
      window.removeEventListener("blur", listener);
    };
  };
  const isExiting = () => host.exitGate.isExiting();
  const runner = createWorkRunner({
    matters,
    project,
    workflows,
    agentId: selectedAgent,
    blockedReason: finder.blockedReason,
    changesSince: finder.changesSince,
    isViewing,
    watchViewing,
    onEvent: (matterId, event) => {
      noteEnvironment(matterId, event.workId);
      waker.wake(matterId, event);
    },
    onLinked: (matter, session) => {
      const task = taskOf(matter.taskId);
      if (!task) return;
      const { workspacePath, agentKey, sessionId, title } = session;
      void taskBoard
        .link(task.id, { workspacePath, agentKey, sessionId, title }, true)
        .catch(() => {});
    },
    isExiting,
  });
  const moveTask = (matter: Matter, to: "doing" | "done") => {
    const task = taskOf(matter.taskId);
    if (task && task.column !== to)
      void taskBoard.move(task.id, to).catch(() => {});
  };
  const actions = createMatterActions({
    matters,
    runner,
    onHandled: (recordId, outcome, said) =>
      void ledger.markOutcome(recordId, outcome, said).catch(() => {}),
    onApproved: (matter) => moveTask(matter, "doing"),
    onEnded: (matter) => {
      if (matter.outcome !== "completed") return;
      if (!isTaskShared(matter)) moveTask(matter, "done");
      if (settings.store.getState().notifyDone)
        notify({
          title: "做完了",
          body: `${matter.title}\n${matter.result}`,
          tag: `supervisor:${matter.id}`,
          extra: { supervisorMatter: matter.id },
        });
    },
    onReopened: (matter) => moveTask(matter, "doing"),
  });

  // ---- 对话 ----

  const ledgerHost = host.supervisorLedger;
  const kindOf = (threadId: string): ThreadKind =>
    threadId === mainThread ? "main" : isRunThread(threadId) ? "run" : "matter";
  const promptOf = (threadId: string) =>
    assemble(kindOf(threadId), settings.store.getState());
  const threads = createThreads({
    docs,
    project,
    ...(records ? { records } : {}),
    directory: (threadId) =>
      ledgerHost
        ? ledgerHost.home(threadId)
        : Promise.reject(new Error("只有桌面端能和 Supervisor 对话")),
    agentId: ownAgent,
    model: () => settings.store.getState().model,
    agentKeyOf,
    agentName,
    contextPercent: async (segment, workspace) => {
      const usage = await readSessionContext(host.storage, {
        workspace,
        agent: segment.agentId,
        session: segment.sessionId,
      });
      return usage?.used && usage.capacity
        ? Math.round((usage.used / usage.capacity) * 100)
        : null;
    },
    preamble: (threadId, handover, hasRecord) => {
      const matter = matters.get(threadId);
      return [
        promptOf(threadId).text,
        ...(matter && !hasRecord
          ? [`这段对话只谈这一件事，现在的记录：\n${describeMatter(matter)}`]
          : []),
        ...(handover ? [`前面说过的：\n${handover}`] : []),
      ].join("\n\n");
    },
    rulesVersion: (threadId) => promptOf(threadId).version,
    news: (threadId, since) => {
      const matter = matters.get(threadId);
      if (matter)
        return matter.updatedAt > (since ?? 0)
          ? `这件事现在的记录（你上次说话之后有变化，以这里为准）：\n${describeMatter(matter)}`
          : "";
      if (threadId !== mainThread) return "";
      const from = since ?? Date.now() - recentMs;
      return describeNews(
        items().filter(
          (item) =>
            item.updatedAt > from || (since === undefined && isOpen(item)),
        ),
        since,
      );
    },
    scopeOf: ({ agentId, sessionId }, workspacePath) =>
      scopeOf({ agentId, workspacePath, sessionId }),
    isShown: (threadId) => chat.store.getState().shown?.threadId === threadId,
    isWatched: (threadId) =>
      document.hasFocus() && chat.store.getState().shown?.threadId === threadId,
    onTurnStarted: (turn) => {
      runs.started(turn);
      // 第一次用时定下用哪个 Agent，之后不跟着应用切换。
      if (!settings.store.getState().agentId)
        void settings.change({ agentId: ownAgent() }).catch(() => {});
      if (turn.trigger.kind === "user") {
        void actions.answered(turn.threadId, turn.trigger.text);
        void ledger.explain(turn.threadId, turn.trigger.text);
      }
    },
    onTurnEnded: (turn) => {
      void runs.ended(turn).catch(() => {});
      void waker.settle(turn).catch(() => {});
    },
    onEvent: (threadId, target, event) =>
      toolset?.observe(threadId, target, event),
  });
  const runs = createRuns({
    docs,
    matterOf: (threadId) => matters.get(threadId),
    version: (threadId) => promptOf(threadId).version,
    agentOf: (sessionId) => {
      const thread = threads.get(threads.threadOf(sessionId) ?? "");
      const agentId = thread?.segments.find(
        (segment) => segment.sessionId === sessionId,
      )?.agentId;
      return agentName(agentId ?? ownAgent());
    },
    onSaved: () => runsVersion.setState((count) => count + 1, true),
  });
  const runsVersion = createStore<number>(() => 0);

  const needsUser = (matter: Matter) => {
    if (!settings.store.getState().notifyNeeds) return;
    notify({
      title: statusText(matter),
      body: `${matter.title}\n${matter.waiting?.text ?? ""}`,
      tag: `supervisor:${matter.id}`,
      extra: { supervisorMatter: matter.id },
    });
  };
  const waker = createWaker({
    matters,
    actions,
    threads,
    settings: () => settings.store.getState(),
    judgmentOf,
    readUsage: () => {
      const { day, used } = parseRecord(host.storage.getItem(usageKey));
      return typeof day === "string" && typeof used === "number"
        ? ({ day, used } satisfies WakeUsage)
        : null;
    },
    writeUsage: (usage) =>
      host.storage.setItem(usageKey, JSON.stringify(usage)),
    onNeedsUser: needsUser,
    isExiting,
  });

  const chat = createChat({
    project,
    storage: host.storage,
    threads,
    view,
    home: () => home,
    persist: () => void flushNativeConfiguration(),
  });

  // ---- 工具 ----

  const sessionTools = createSessionTools({
    finder,
    read: records && ((request) => records.read(request)),
    live: (session) => sessions.readLiveSession?.(session),
    resolveProject: findProject,
    projectName,
    taskSessions: (id) =>
      taskOf(id)?.sessions.map(({ sessionId }) => sessionId),
  });
  const askTools = createAskTools({ finder, consultant, matters });
  /** 谈这件事的那几轮，带进事项自己的对话：从用户提出它的那句起，找不到就取最近几轮。 */
  const seedOf = (
    { target, threadId }: Caller,
    request: string,
  ): ThreadSeed => {
    const rounds: SeedTurn[] = [];
    const said = sessions.readLiveSession?.(target)?.items ?? [];
    for (let end = said.length - 1; end >= 0 && rounds.length < seedRounds;) {
      let start = end;
      while (start > 0 && said[start]!.kind !== "user") start -= 1;
      const round = said.slice(start, end + 1);
      const user = userMessagesOf(round).at(-1) ?? "";
      const assistant = lastReplyOf(round);
      if (user || assistant) rounds.unshift({ user, assistant });
      if (user && isQuoteOf(user, request)) break;
      end = start - 1;
    }
    return {
      from: threadId === mainThread ? "主对话" : "另一段对话",
      at: Date.now(),
      turns: rounds,
    };
  };
  const matterTools = createMatterTools({
    matters,
    actions,
    runner,
    threads,
    finder,
    evidence: createEvidence({
      ...(records ? { records } : {}),
      live: (target) => sessions.readLiveSession?.(target),
      readFile: (path) => host.archives.readTextFile(path),
    }),
    consultant,
    workflows: () => workflows.options.getState(),
    resolveProject: findProject,
    taskTitle: (id) => taskOf(id)?.title,
    live: (target) => sessions.readLiveSession?.(target),
    ...(records ? { toolCalls: (request) => records.toolCalls(request) } : {}),
    gitStatus: (path) => host.git.status(path),
    stanceOf: (matter) => judgmentOf(matter).stance,
    seedOf,
    onOpened: (matter) => highlight(matter.id),
  });
  const runLedgerTool = createLedgerTools({
    ledger,
    recorder,
    resolveProject: findProject,
    projectName: (path) => projectName(path) ?? path,
    onRequested: (permission) =>
      notify({
        title: "Supervisor 申请许可",
        body: permission.action,
        tag: `supervisor-permission:${permission.id}`,
        extra: { supervisorPermission: permission.sessionId ?? "" },
      }),
  });
  const runScheduleTool = createScheduleTools({
    scheduledTasks,
    executor: executorId,
  });
  const runTool: ToolRunner = async (toolName, args, caller, started) => {
    if (isLedgerTool(toolName)) return runLedgerTool(toolName, args, caller);
    if (isScheduleTool(toolName)) return runScheduleTool(toolName, args);
    if (toolName.startsWith("matter_") || toolName.startsWith("work_"))
      return matterTools(toolName, args, caller, started?.id);
    if (toolName.startsWith("board_"))
      return taskBoard.tools.run(toolName, args);
    switch (toolName) {
      case "session_find":
        return sessionTools.find(args);
      case "session_read":
        return sessionTools.read(args);
      case "session_ask":
        return askTools.ask(args, caller);
      case "session_ask_result":
        return askTools.result(args);
      case "workflow_list":
        return workflowsText(workflows.options.getState());
      case "guide_read":
        return readGuide(
          typeof args.id === "string" ? args.id.trim() : "",
          settings.store.getState(),
        );
      default:
        throw new Error(`未知工具：${toolName}`);
    }
  };
  const toolset = host.agentTools
    ? createToolset({
        host: host.agentTools,
        home: () => home,
        threads,
        isMatter: (threadId) => matters.get(threadId) !== undefined,
        extras: taskBoard.tools.definitions,
        run: runTool,
        recorder: {
          // 账本自己的工具不另记一条。
          record: (call, caller, run) =>
            isLedgerTool(call.name)
              ? run()
              : recorder.record(call, caller, run),
          observe: recorder.observe,
        },
        runs,
      })
    : undefined;
  if (toolset) {
    ctx.effect(() => {
      const unregister = sessions.registerSessionTools(toolset.provider);
      return () => {
        unregister();
        toolset.release();
      };
    }, "supervisor:tools");
    ctx.effect(() => {
      const listening = toolset.listen();
      return () => {
        void listening.then((stop) => stop()).catch(() => {});
      };
    }, "supervisor:tool-calls");
    // 随会话下发的工具同时登记到 MCP 页面，用户能看到、能检测。
    ctx.inject(["mcp"], (scoped) => {
      scoped.effect(
        () =>
          scoped.mcp.registerBuiltin({
            id: "aaw-supervisor",
            name: "Supervisor",
            description:
              "找会话和读会话、记事项、安排和推进执行会话、核对证据、看板、定时任务和账本。",
            scope: "Supervisor 自己的对话",
            probe: { transport: "http", acquire: toolset.probeServer },
          }),
        "supervisor:mcp-catalog",
      );
    });
  }
  ctx.effect(
    () => sessions.registerPreamble(threads.preamble),
    "supervisor:preamble",
  );

  // ---- 定时任务 ----

  const showRun = (run: Pick<TaskRun, "id">) => {
    taskBoard.store.setState({ detail: null });
    view.setState({ page: "schedules", error: "" });
    openPage();
    void scheduledTasks.openRunDetails(run.id).catch(() => {});
  };
  const runConversation: RunConversation = async (request) => {
    // 应用一打开就会补跑错过的，这时工作目录和对话可能还没准备好。
    await ready;
    if (disposed) throw new Error("应用正在关闭");
    const threadId = runThread(request.runId);
    await threads.ensure(threadId, request.title);
    const turn = await threads.ask(
      threadId,
      {
        visible: request.text,
        folded: request.note,
        trigger: { kind: "schedule", text: request.title, id: request.runId },
      },
      scheduleTimeoutMs,
      (target) => request.onOpened({ ...target, agentId: ownAgent() }),
    );
    if (turn.outcome !== "completed")
      throw new Error(
        turn.error || (turn.outcome === "cancelled" ? "被停下了" : "没有做完"),
      );
    if (!turn.reply) throw new Error("没有写出结果");
    return turn.reply;
  };
  const openRunChat = async (run: TaskRun) => {
    const threadId = runThread(run.id);
    const { session } = run;
    if (!threads.get(threadId)) {
      if (!session) throw new Error("这次运行没有留下对话");
      if (!home || pathKey(session.workspacePath) !== pathKey(home))
        return taskBoard.openSession(session);
      const agentId = agentIdOf(session.agentKey);
      await threads.adopt(
        threadId,
        scheduleTasks().find(({ id }) => id === run.taskId)?.name ?? "定时任务",
        {
          agentId: agentId ?? ownAgent(),
          agentKey: session.agentKey,
          sessionId: session.sessionId,
          at: run.at,
          reason: "",
          hasTalked: true,
        },
      );
    }
    openThread(threadId);
  };
  void seedReview({
    scheduledTasks,
    read: () => host.storage.getItem(reviewKey),
    write: (raw) => host.storage.setItem(reviewKey, raw),
  }).catch(() => {});
  ctx.effect(
    () =>
      scheduledTasks.registerExecutor(
        createExecutor({
          runConversation,
          activity: sessions.activity,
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

  // ---- 看板、会话和事项之间的来去 ----

  const linkedMatters = createSnapshotView(matters.store, ({ items: all }) => {
    const result: Record<string, TaskMatter> = {};
    for (const matter of all) {
      const { taskId } = matter;
      // 一条待办上有几件时，看没结束的那件。
      if (!taskId || (result[taskId] && !isOpen(matter))) continue;
      if (result[taskId]?.isOpen) continue;
      result[taskId] = {
        id: matter.id,
        label: statusText(matter),
        isOpen: isOpen(matter),
      };
    }
    return result;
  });
  /** 把待办交给它：先记成在商量的事项，到事项自己的对话里谈。 */
  const handOver = async (taskId: string) => {
    const task = taskOf(taskId);
    if (!task) throw new Error("任务已删除");
    const current = items().find(
      (matter) => matter.taskId === taskId && isOpen(matter),
    );
    if (current) return openMatter(current.id);
    const at = Date.now();
    const matter: Matter = {
      id: newMatterId(),
      title: task.title,
      goal: task.notes.trim() || task.title,
      criteria: [],
      decisions: [],
      sources: [],
      unsure: [],
      works: [],
      origin: { kind: "task", text: `看板待办：${task.title}` },
      taskId,
      result: "",
      changes: [],
      trace: [{ at, by: "user", text: "从看板交给 Supervisor" }],
      next: 1,
      createdAt: at,
      updatedAt: at,
    };
    await threads.ensure(matter.id, matter.title);
    await matters.create(matter);
    openThread(matter.id);
    await threads.say(matter.id, {
      visible: `看板待办「${task.title}」交给你`,
      folded: [
        "用户刚从看板把这条待办交给你，已经记成事项，还没有完成标准和安排。",
        `待办：${task.title}\n备注：${task.notes.trim() || "（无）"}\n项目：${task.project ?? "没有写"}\n关联的会话：${task.sessions.map(({ title, sessionId }) => `${title}（${sessionId}）`).join("、") || "没有"}`,
        "先找相关的会话弄清情况，再用 matter_update 写上完成标准和安排，把目标、安排和拿不准的说给用户听，问要不要开始。",
      ].join("\n\n"),
      foldLabel: "待办的内容",
      trigger: { kind: "user", text: `看板待办「${task.title}」交给你` },
    });
  };
  ctx.effect(
    () =>
      taskBoard.attachSupervisor({
        matters: linkedMatters.snapshot,
        handOver,
        openMatter,
        openPage,
        ownsSession: (session) =>
          (home !== null && pathKey(session.workspacePath) === pathKey(home)) ||
          runner.isDispatched(session),
      }),
    "supervisor:task-board",
  );
  /** 会话属于哪个事项：没结束的优先。 */
  const matterOfSession = (session: {
    readonly workspacePath: string;
    readonly sessionId: string | null;
  }) => {
    const { workspacePath, sessionId } = session;
    if (!sessionId) return undefined;
    const target = { workspacePath, sessionId };
    const found = items().filter((matter) =>
      matter.works.some(
        (work) => work.session && sameSession(work.session, target),
      ),
    );
    return found.find(isOpen) ?? found[0];
  };
  const releaseOwner = sessions.registerSessionOwner?.({
    find: (session) => {
      const matter = matterOfSession(session);
      return (
        matter && {
          title: matter.title,
          hint: `事项「${matter.title}」：${statusText(matter)}`,
          Icon: BotIcon,
          open: () => openMatter(matter.id),
        }
      );
    },
    subscribe: (listener) =>
      matters.store.subscribe((next, previous) => {
        if (next.items !== previous.items) listener();
      }),
  });
  if (releaseOwner) ctx.effect(() => releaseOwner, "supervisor:session-owner");
  if (finder.isAvailable)
    ctx.effect(
      () =>
        sessions.registerSessionAction({
          id: "supervisor",
          label: "交给 Supervisor",
          Icon: BotIcon,
          run: (session) => {
            const matter = matterOfSession(session);
            if (matter && isOpen(matter)) return openMatter(matter.id);
            openThread(mainThread);
            // 由用户补上要做什么再发。
            chat.fill(
              `会话「${session.title}」（${session.sessionId}）接下来要`,
            );
          },
        }),
      "supervisor:session-action",
    );

  // ---- 打开 ----

  const conversationView = createStore<{
    View?: ComponentType<ProjectConversationViewProps>;
  }>(() => ({}));
  ctx.inject(["projectViews"], (scoped) => {
    scoped.effect(() => {
      conversationView.setState({ View: scoped.projectViews.ConversationView });
      return () => conversationView.setState({ View: undefined });
    }, "supervisor:conversation-view");
  });

  /** 旧版的对话接到主对话前面，仍然能看。 */
  async function ensureMain() {
    if (threads.get(mainThread)) return;
    const { sessionId, agentKey } = parseRecord(
      host.storage.getItem(legacyChatKey),
    );
    const agentId = agentIdOf(agentKey);
    if (
      typeof sessionId === "string" &&
      typeof agentKey === "string" &&
      agentId
    ) {
      const legacy: Segment = {
        agentId,
        agentKey,
        sessionId,
        at: Date.now(),
        reason: "",
        hasTalked: true,
        isClosed: true,
      };
      await threads.adopt(mainThread, "主对话", legacy);
    } else await threads.ensure(mainThread, "主对话");
  }

  const isIdle = (matter: Matter) =>
    isOpen(matter) &&
    matter.approved !== undefined &&
    !matter.waiting &&
    !hasMovingWork(matter);
  ctx.effect(() => {
    let unregister: (() => void) | undefined;
    void (async () => {
      try {
        await migrateLegacy({ docs, read: () => readSaved(legacyKey) });
      } catch (cause) {
        view.setState({
          error: `以前的跟进项没有转过来，原来的数据没有动：${errorText(cause)}`,
        });
      }
      await matters.load();
      if (disposed) return;
      if (ledgerHost)
        try {
          home = await ledgerHost.home();
          unregister = project.projects.registerPrivateWorkspace(home);
        } catch (cause) {
          view.setState({
            error: `Supervisor 的工作目录没有准备好：${errorText(cause)}`,
          });
        }
      if (disposed) return unregister?.();
      await threads.load();
      await ensureMain();
      // 上次停在的对话已经没有了，就回到主对话。
      if (!threads.get(view.getState().threadId))
        view.setState({ threadId: mainThread });
      await runner.start();
      if (disposed) return;
      markReady();
      // 上次看到一半应用就关了的，接着看。
      for (const matter of items()) if (isIdle(matter)) waker.wake(matter.id);
      await runs.prune(settings.store.getState().keepDays);
    })()
      .catch((cause: unknown) => {
        if (!disposed) view.setState({ error: errorText(cause) });
      })
      // 没准备好也放行，由打开对话时说明原因。
      .finally(markReady);
    const indexing = setTimeout(
      () => void records?.buildIndex().catch(() => {}),
      indexDelayMs,
    );
    return () => {
      clearTimeout(indexing);
      unregister?.();
    };
  }, "supervisor:start");

  ctx.provide("supervisor", {
    matters: matters.store,
    openMatter,
  } satisfies SupervisorService);

  // ---- 界面 ----

  const ui: SupervisorUi = {
    view,
    matters,
    actions,
    runner,
    threads,
    waker,
    chat,
    settings,
    ledger,
    runs,
    runsVersion,
    scheduledTasks,
    project,
    agents,
    taskBoard,
    conversationView,
    home: () => home,
    judgmentOf,
    openThread,
    openMatter,
    openTask,
    openRunChat,
    openSession: (session) => taskBoard.openSession(session),
    openSource: ({ workspacePath, agentId, sessionId }) =>
      taskBoard.openSession({
        workspacePath,
        sessionId,
        agentKey: agentKeyOf(agentId),
      }),
    decide: async (id, choice) => {
      const { action, isOnce, sessionId } = await ledger.decide(id, choice);
      const threadId = sessionId ? threads.threadOf(sessionId) : undefined;
      if (!threadId) return;
      const text =
        choice === "deny"
          ? `拒绝：${action}`
          : `允许：${action}${isOnce ? "（只这一次）" : ""}`;
      // 让等着的对话接着往下走。
      await threads.say(threadId, {
        visible: text,
        folded: "用户刚处理了你的申请，按这个决定接着做。",
        trigger: { kind: "user", text },
      });
    },
    saveFile: async (name, contents) => {
      const path = await host.dialogs.saveFile({
        defaultPath: name,
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (!path) return false;
      await host.skills.writeTextFile(path, contents);
      return true;
    },
  };
  const wrap = (View: ComponentType) => () =>
    createElement(SupervisorUiContext, { value: ui }, createElement(View));
  ctx.effect(
    () =>
      workbench.register("sidebar", {
        id: section,
        label: "Supervisor",
        order: 5,
        Icon: BotIcon,
        View: wrap(SupervisorSidebar),
        WorkArea: wrap(SupervisorWorkspace),
        unread: {
          getCount: () =>
            countNotices(threads.store.getState(), items()) +
            ledger.store
              .getState()
              .permissions.filter(({ status }) => status === "pending").length +
            scheduleRuns().filter(({ unread }) => unread).length,
          subscribe: (listener) => {
            const stops = [
              matters.store.subscribe((next, previous) => {
                if (next.items !== previous.items) listener();
              }),
              ledger.store.subscribe((next, previous) => {
                if (next.permissions !== previous.permissions) listener();
              }),
              threads.store.subscribe((next, previous) => {
                if (
                  next.asking !== previous.asking ||
                  next.threads !== previous.threads
                )
                  listener();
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
          const matterId = extra?.supervisorMatter;
          const permissionOf = extra?.supervisorPermission;
          const runId = extra?.supervisorRun;
          if (
            actionId !== "tap" ||
            ![matterId, permissionOf, runId].some(
              (value) => typeof value === "string",
            )
          )
            return;
          void host.window
            .showAndFocus()
            .then(() => {
              if (disposed) return;
              if (typeof matterId === "string") openMatter(matterId);
              else if (typeof runId === "string") showRun({ id: runId });
              else
                openThread(
                  threads.threadOf(String(permissionOf)) ?? mainThread,
                );
            })
            .catch(() => {});
        })
      : undefined;
    void registration?.catch(() => {});
    return () => {
      disposed = true;
      clearTimeout(highlightTimer);
      consultant.dispose();
      waker.dispose();
      runner.dispose();
      chat.dispose();
      threads.dispose();
      linkedMatters.dispose();
      void registration?.then((unlisten) => unlisten()).catch(() => {});
    };
  }, "supervisor:resources");
}
