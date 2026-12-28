/**
 * Supervisor：替用户记着手上的每一件事，商量清楚后交给会话做，核实结果。
 *
 * - 一段主对话，每个事项各一段对话，都开在它自己的工作目录里，用应用的主会话视图显示；
 * - 程序只保存事实、传递变化、守住规则，下一步做什么由它判断；
 * - 只拥有自己的事项、对话、账本和设置。会话归项目、计时归定时任务、待办归看板，
 *   它只通过对方公开的服务读和请求，不改对方的状态，对方也不依赖它；
 * - 看板、工作流可有可无，接上了才用，没有时其余照常。
 *
 * 这里只做装配，每件事怎么做在各自的目录里。
 */
import type { Context } from "cordis";
import { createElement, type ComponentType } from "react";
import { createStore } from "zustand/vanilla";
import { BotIcon } from "../../shared/ui/icons.tsx";
import {
  flushNativeConfiguration,
  nativeConfigurationStatus,
} from "../host/service.ts";
import {
  openSessionPage,
  type ProjectConversationViewProps,
  type SessionTarget,
} from "../project/service.ts";
import { createAskTools } from "./agent/askTools.ts";
import { createEvidence } from "./agent/evidence.ts";
import { createLedgerTools, isLedgerTool } from "./agent/ledgerTools.ts";
import { createMatterTools } from "./agent/matterTools.ts";
import { createProjectList } from "./agent/projects.ts";
import { createScheduleTools } from "./agent/scheduleTools.ts";
import { createSessionTools, scopeOf } from "./agent/sessionTools.ts";
import { createToolRunner } from "./agent/tools.ts";
import { createToolset } from "./agent/toolset.ts";
import { createTaskMatters } from "./board/matters.ts";
import { createBoardSource } from "./board/source.ts";
import { createChat } from "./chat/chat.ts";
import {
  createLedger,
  needsAcceptance,
  permissionsKey,
} from "./ledger/ledger.ts";
import { createRecorder, ownToolTitle } from "./ledger/recorder.ts";
import { createMatterActions } from "./matters/actions.ts";
import { askText, plainAsk } from "./matters/asks.ts";
import { legacyKey, migrateLegacy } from "./matters/migrate.ts";
import {
  hasMovingWork,
  isOpen,
  statusText,
  type Matter,
  type WorkSession,
} from "./matters/model.ts";
import { createMatterStore } from "./matters/store.ts";
import { createNotifier } from "./notify/notifier.ts";
import { createRuns } from "./runs/runs.ts";
import { createRunConversations } from "./schedules/conversation.ts";
import { createExecutor, executorId } from "./schedules/executor.ts";
import { ownSchedules, scheduleFields } from "./schedules/own.ts";
import { reviewKey, seedReview } from "./schedules/review.ts";
import type { SupervisorService } from "./service.ts";
import { createConsultant } from "./sessions/consult.ts";
import { readSessionContext } from "./sessions/context.ts";
import { createSessionCopies } from "./sessions/copies.ts";
import { createSessionFinder } from "./sessions/finder.ts";
import { createOwnerSource, matterOfSession } from "./sessions/owner.ts";
import { recentTurns } from "./sessions/turns.ts";
import { createViewing } from "./sessions/viewing.ts";
import { createSettings, settingsKey } from "./settings/settings.ts";
import { createMemoryDocs } from "./storage/docs.ts";
import { createAgentPicker } from "./threads/agents.ts";
import { createBriefing } from "./threads/briefing.ts";
import { seedTurns } from "./threads/seed.ts";
import { createThreads, mainThread } from "./threads/threads.ts";
import { createUnread } from "./ui/notice.ts";
import { SupervisorSidebar } from "./ui/SupervisorSidebar.tsx";
import { SupervisorWorkspace } from "./ui/SupervisorWorkspace.tsx";
import {
  SupervisorUiContext,
  type SupervisorUi,
} from "./ui/supervisorHooks.ts";
import { createView, serializeView } from "./ui/view.ts";
import { createWorkflowSource } from "./workflows/source.ts";
import { createEnvironments } from "./works/environment.ts";
import { createWorkRunner, userMessagesOf } from "./works/runner.ts";
import { createWaker, type WakeUsage } from "./works/wake.ts";

export const name = "supervisor";
export const inject = [
  "host",
  "project",
  "agents",
  "workbench",
  "scheduledTasks",
];

const viewKey = "aaw-desktop/supervisor-view.v1";
/** 今天自己看了几次。 */
const usageKey = "aaw-desktop/supervisor-oversight.v1";
/** 旧版最后看的那段对话。 */
const legacyChatKey = "aaw-desktop/supervisor-chat.v1";
const section = "supervisor";
const highlightMs = 2400;
/** 应用刚打开时先让别的先做，再整理会话索引。 */
const indexDelayMs = 8_000;
const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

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

export function apply(ctx: Context) {
  const { host, project, agents, workbench, scheduledTasks } = ctx;
  const { sessions } = project;
  let disposed = false;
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

  // ---- 自己的状态 ----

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
  const ledger = createLedger({
    append: (line) => host.supervisorLedger?.append(line) ?? Promise.resolve(),
    read: (limit) =>
      host.supervisorLedger?.read(limit) ??
      Promise.resolve({ lines: [], hasMore: false }),
    readPermissions: () => readSaved(permissionsKey),
    writePermissions: (raw) => save(permissionsKey, raw),
  });
  void ledger.load();

  // ---- 去哪一页 ----

  const openPage = () => workbench.navigation.getState().openSidebar(section);
  const openThread = (threadId: string) => {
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
  const openInbox = () => {
    view.setState({ page: "inbox", error: "", recordsOf: null });
    openPage();
  };
  const openRun = (id: string) => {
    openInbox();
    void scheduledTasks.openRunDetails(id).catch(() => {});
  };
  const openSession = (
    session: Pick<WorkSession, "workspacePath" | "agentKey" | "sessionId">,
  ) => openSessionPage({ project, agents, workbench }, session);
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  const highlight = (id: string) => {
    clearTimeout(highlightTimer);
    view.setState({ highlighted: id });
    highlightTimer = setTimeout(
      () => view.setState({ highlighted: null }),
      highlightMs,
    );
  };
  const notifier = createNotifier(host);
  ctx.effect(
    () =>
      notifier.listen(({ kind, id }) => {
        if (kind === "matter") openMatter(id);
        else if (kind === "run") openRun(id);
        else {
          const target = threads.threadOf(id);
          if (target && target !== mainThread) openThread(target);
          else openInbox();
        }
      }),
    "supervisor:notifications",
  );

  // ---- 别的插件：可有可无的接上才用 ----

  const board = createBoardSource();
  const workflows = createWorkflowSource();
  ctx.inject(["workflowUi"], (scoped) => {
    scoped.effect(
      () => workflows.attach(scoped.workflowUi.delegate),
      "supervisor:workflows",
    );
  });
  const picker = createAgentPicker({
    agents,
    toolPaths: () => project.projects.workspace.getState().toolPaths,
    chosen: () => settings.store.getState().agentId,
  });
  const projects = createProjectList({
    workspace: project.projects.workspace,
    home: () => home,
    excluded: () => settings.store.getState().excluded,
  });
  const live = (target: SessionTarget) => sessions.readLiveSession?.(target);

  // ---- 会话 ----

  const records = host.sessionRecords;
  const copies = createSessionCopies(host.storage, sessions);
  const finder = createSessionFinder({
    copies: copies.ids,
    home: () => home,
    excluded: () => settings.store.getState().excluded,
    taskTitles: board.titlesOf,
    search: records && ((request) => records.search(request)),
    project,
    projects: projects.readable,
    matters: items,
    agent: (agentId) => {
      const adapter = agents.resolve(agentId);
      return (
        adapter && { key: picker.keyOf(agentId), name: adapter.displayName }
      );
    },
    contextUsage: (session) => readSessionContext(host.storage, session),
    git: host.git,
  });
  const consultant = createConsultant({
    project,
    readTurns: (session) => recentTurns(records, session),
    onCopied: copies.add,
    onDeleted: copies.remove,
  });

  // ---- 执行会话和事项 ----

  const isExiting = () => host.exitGate.isExiting();
  const environments = createEnvironments({
    matters,
    live,
    agentName: picker.nameOf,
  });
  const runner = createWorkRunner({
    matters,
    project,
    workflows,
    agentId: picker.selected,
    blockedReason: finder.blockedReason,
    changesSince: finder.changesSince,
    ...createViewing({ project, navigation: workbench.navigation }),
    onEvent: (matterId, event) => {
      environments.note(matterId, event.workId);
      waker.wake(matterId, event);
    },
    onLinked: (matter, session) => tasks.dispatched(matter, session),
    isExiting,
  });
  const actions = createMatterActions({
    matters,
    runner,
    onHandled: (recordId, outcome, said) =>
      void ledger.markOutcome(recordId, outcome, said).catch(() => {}),
    onApproved: (matter) => tasks.started(matter),
    onEnded: (matter) => {
      if (matter.outcome !== "completed") return;
      tasks.completed(matter);
      if (settings.store.getState().notifyDone)
        notifyMatter(matter, `${matter.title}\n${matter.result}`);
    },
    onReopened: (matter) => tasks.started(matter),
  });
  const notifyMatter = (matter: Matter, body: string) =>
    notifier.send({
      title: statusText(matter),
      body,
      tag: `supervisor:${matter.id}`,
      target: { kind: "matter", id: matter.id },
    });

  // ---- 对话 ----

  /** 首页上问他的那句话。 */
  const askOf = (matter: Matter) => {
    const session = matter.works.find(
      ({ status }) => status === "waiting",
    )?.session;
    return askText(matter, {
      projectName: (path) => projects.nameOf(path) ?? path,
      request: session && project.conversation.readRequest?.(session),
    });
  };
  const ledgerHost = host.supervisorLedger;
  const briefing = createBriefing({
    matters,
    ledger,
    settings,
    asking: () => threads.store.getState().asking,
    askOf,
  });
  const threads = createThreads({
    docs,
    project,
    ...(records ? { records } : {}),
    directory: (threadId) =>
      ledgerHost
        ? ledgerHost.home(threadId)
        : Promise.reject(new Error("只有桌面端能和 Supervisor 对话")),
    agentId: picker.own,
    agentKeyOf: picker.keyOf,
    agentName: picker.nameOf,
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
    ...briefing,
    scopeOf: ({ agentId, sessionId }, workspacePath) =>
      scopeOf({ agentId, workspacePath, sessionId }),
    isShown: (threadId) => chat.store.getState().shown?.threadId === threadId,
    isWatched: (threadId) =>
      document.hasFocus() && chat.store.getState().shown?.threadId === threadId,
    onTurnStarted: (turn) => {
      runs.started(turn);
      // 第一次用时定下用哪个 Agent，之后不跟着应用切换。
      if (!settings.store.getState().agentId)
        void settings.change({ agentId: picker.own() }).catch(() => {});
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
    version: briefing.rulesVersion,
    agentOf: (sessionId) => {
      const thread = threads.get(threads.threadOf(sessionId) ?? "");
      const agentId = thread?.segments.find(
        (segment) => segment.sessionId === sessionId,
      )?.agentId;
      return picker.nameOf(agentId ?? picker.own());
    },
    onSaved: () => runsVersion.setState((count) => count + 1, true),
  });
  const runsVersion = createStore<number>(() => 0);

  const waker = createWaker({
    matters,
    actions,
    threads,
    settings: () => settings.store.getState(),
    permissions: () => ledger.store.getState().permissions,
    readUsage: () => {
      const { day, used } = parseRecord(host.storage.getItem(usageKey));
      return typeof day === "string" && typeof used === "number"
        ? ({ day, used } satisfies WakeUsage)
        : null;
    },
    writeUsage: (usage) =>
      host.storage.setItem(usageKey, JSON.stringify(usage)),
    onNeedsUser: (matter) => {
      if (settings.store.getState().notifyNeeds)
        notifyMatter(matter, plainAsk(askOf(matter)));
    },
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

  // ---- 看板 ----

  const tasks = createTaskMatters({
    board,
    matters,
    threads,
    openMatter,
    openThread,
  });
  ctx.inject(["taskBoard"], (scoped) => {
    scoped.effect(
      () =>
        board.attach(scoped.taskBoard, {
          matters: tasks.linked,
          handOver: tasks.handOver,
          openMatter,
          openPage,
          ownsSession: (session) =>
            threads.isHome(session.workspacePath) ||
            runner.isDispatched(session),
        }),
      "supervisor:task-board",
    );
  });

  // ---- 工具 ----

  const recorder = createRecorder({
    ledger,
    userMessages: ({ target }) => userMessagesOf(live(target)?.items ?? []),
    environmentOf: environments.labelOf,
    tasks: board.tasks.getState,
    matters: items,
    schedules: () => scheduleFields(scheduledTasks),
    agentId: picker.own,
  });
  const toolset = host.agentTools
    ? createToolset({
        host: host.agentTools,
        home: () => home,
        threads,
        isMatter: (threadId) => matters.get(threadId) !== undefined,
        extras: board.tools,
        run: createToolRunner({
          matters: createMatterTools({
            matters,
            actions,
            runner,
            threads,
            finder,
            evidence: createEvidence({
              ...(records ? { records } : {}),
              live,
              readFile: (path) => host.archives.readTextFile(path),
            }),
            consultant,
            workflows: workflows.options.getState,
            resolveProject: projects.find,
            taskTitle: (id) => board.find(id)?.title,
            live,
            ...(records
              ? { toolCalls: (request) => records.toolCalls(request) }
              : {}),
            gitStatus: (path) => host.git.status(path),
            needsAcceptance: () =>
              needsAcceptance(ledger.store.getState().permissions),
            seedOf: ({ target, threadId }, request) => ({
              from: threadId === mainThread ? "主对话" : "另一段对话",
              at: Date.now(),
              turns: seedTurns(live(target)?.items ?? [], request),
            }),
            onOpened: (matter) => highlight(matter.id),
          }),
          sessions: createSessionTools({
            finder,
            read: records && ((request) => records.read(request)),
            live,
            resolveProject: projects.find,
            projectName: projects.nameOf,
            taskSessions: (id) =>
              board.find(id)?.sessions.map(({ sessionId }) => sessionId),
          }),
          asks: createAskTools({ finder, consultant, matters }),
          ledger: createLedgerTools({
            ledger,
            recorder,
            resolveProject: projects.find,
            projectName: (path) => projects.nameOf(path) ?? path,
            onRequested: ({ id, action, sessionId }) =>
              notifier.send({
                title: "Supervisor 申请许可",
                body: action,
                tag: `supervisor-permission:${id}`,
                target: { kind: "permission", id: sessionId ?? "" },
              }),
          }),
          schedules: createScheduleTools({
            scheduledTasks,
            executor: executorId,
          }),
          board: board.runTool,
          workflows: workflows.options.getState,
          settings: settings.store.getState,
        }),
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

  const own = () => ownSchedules(scheduledTasks.store.getState());
  const conversations = createRunConversations({
    threads,
    ready: async () => {
      await ready;
      if (disposed) throw new Error("应用正在关闭");
    },
    home: () => home,
    agentId: picker.own,
    agentIdOf: picker.idOf,
    taskName: (id) => own().tasks.find((task) => task.id === id)?.name,
    openThread,
    openSession,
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
          runConversation: conversations.run,
          activity: sessions.activity,
          show: ({ id }) => openRun(id),
          onWaiting: (task, run) =>
            notifier.send({
              title: "定时任务待授权",
              body: task.name,
              tag: `supervisor-run:${run.id}`,
              target: { kind: "run", id: run.id },
            }),
        }),
      ),
    "supervisor:schedules",
  );

  // ---- 项目里的会话 ----

  const releaseOwner = sessions.registerSessionOwner?.(
    createOwnerSource(matters, openMatter),
  );
  if (releaseOwner) ctx.effect(() => releaseOwner, "supervisor:session-owner");
  const releaseLabel = project.conversation.registerToolLabel?.(ownToolTitle);
  if (releaseLabel) ctx.effect(() => releaseLabel, "supervisor:tool-label");
  if (finder.isAvailable)
    ctx.effect(
      () =>
        sessions.registerSessionAction({
          id: "supervisor",
          label: "交给 Supervisor",
          Icon: BotIcon,
          run: (session) => {
            const matter = matterOfSession(items(), session);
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
    const agentId = picker.idOf(agentKey);
    if (
      typeof sessionId === "string" &&
      typeof agentKey === "string" &&
      agentId
    ) {
      await threads.adopt(mainThread, "主对话", {
        agentId,
        agentKey,
        sessionId,
        at: Date.now(),
        reason: "",
        hasTalked: true,
        isClosed: true,
      });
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
    board,
    conversationView,
    home: () => home,
    openThread,
    openMatter,
    openRunChat: conversations.open,
    openSession,
    openSource: ({ workspacePath, agentId, sessionId }) =>
      openSession({
        workspacePath,
        sessionId,
        agentKey: picker.keyOf(agentId),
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
        unread: createUnread({ matters, threads, ledger, scheduledTasks }),
      }),
    "supervisor:sidebar",
  );

  ctx.effect(
    () => () => {
      disposed = true;
      clearTimeout(highlightTimer);
      consultant.dispose();
      waker.dispose();
      runner.dispose();
      chat.dispose();
      threads.dispose();
      tasks.dispose();
    },
    "supervisor:resources",
  );
}
