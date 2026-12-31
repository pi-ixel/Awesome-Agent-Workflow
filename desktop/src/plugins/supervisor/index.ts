/**
 * Supervisor：替用户记着手上的每一件事，商量清楚后交给会话做，核实结果。
 * 用户还能自己建 Bot，各管一类固定的工作；活由 Supervisor 分派，做完交回给它。
 *
 * - 一段主对话，每个事项各一段对话，都开在它自己的工作目录里，用应用的主会话视图显示；
 * - Bot 和 Supervisor 用同一套程序，差别只在配置：各有各的定位、技能、规则、权限和定时任务；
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
import { pathKey } from "../../shared/panelPaths.ts";
import { BotIcon, ClockIcon, FlagIcon } from "../../shared/ui/icons.tsx";
import {
  flushNativeConfiguration,
  nativeConfigurationStatus,
} from "../host/service.ts";
import {
  openSessionPage,
  type PendingConversationProps,
  type ProjectConversationViewProps,
  type SessionTarget,
} from "../project/service.ts";
import type { PanelViewProps } from "../workbench/types.ts";
import { createAskTools } from "./agent/askTools.ts";
import { createBotTools } from "./agent/botTools.ts";
import { createConfigTools } from "./agent/configTools.ts";
import { toolsKeyOf } from "./agent/definitions.ts";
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
import { createBotAdvisor } from "./bots/advisor.ts";
import { createBreaches } from "./bots/breaches.ts";
import { createConstraints, reminderText } from "./bots/constraints.ts";
import { inspectSkill, skillText } from "./bots/library.ts";
import { basisText, createBotConfig, editText } from "./bots/config.ts";
import { createBotLifecycle } from "./bots/lifecycle.ts";
import { createStanding } from "./bots/standing.ts";
import { hasTool, mainBot, type Bot } from "./bots/model.ts";
import { rulesForWork } from "./bots/prompt.ts";
import { createBots } from "./bots/store.ts";
import { createChat } from "./chat/chat.ts";
import {
  askRules,
  asksOf,
  createLedger,
  isAskFirst,
  needsAcceptance,
  permissionsKey,
} from "./ledger/ledger.ts";
import { createRecorder, ownToolTitle } from "./ledger/recorder.ts";
import { createMatterActions } from "./matters/actions.ts";
import { askText, plainAsk } from "./matters/asks.ts";
import { calledIn, describeFollowUp } from "./matters/describe.ts";
import { legacyKey, migrateLegacy } from "./matters/migrate.ts";
import {
  hasMovingWork,
  isOpen,
  statusText,
  waitingLabel,
  type Matter,
  type WorkSession,
} from "./matters/model.ts";
import { createMatterStore } from "./matters/store.ts";
import { createNotifier, type NoticeTarget } from "./notify/notifier.ts";
import { watchStopped } from "./notify/stopped.ts";
import { createRuns } from "./runs/runs.ts";
import { createRunConversations } from "./schedules/conversation.ts";
import { createExecutor } from "./schedules/executor.ts";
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
import { createThreadOwner } from "./threads/owner.ts";
import { seedTurns } from "./threads/seed.ts";
import { createThreads, isLeadThread, mainThread } from "./threads/threads.ts";
import { createCreation } from "./ui/create/creation.ts";
import { createUnread } from "./ui/notice.ts";
import { ProgressTab, ProjectLead, RunTab } from "./ui/panels.tsx";
import { createPlace, progressPanel, runPanel } from "./ui/place.ts";
import { SupervisorSidebar } from "./ui/SupervisorSidebar.tsx";
import { SupervisorWorkspace } from "./ui/SupervisorWorkspace.tsx";
import {
  SupervisorUiContext,
  type SupervisorUi,
} from "./ui/supervisorHooks.ts";
import { createView, serializeView } from "./ui/view.ts";
import { createSlashExtension } from "./workflows/slash.ts";
import { createWorkflowSource } from "./workflows/source.ts";
import { createDelegation } from "./works/delegation.ts";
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
/** 新建 Bot 时，上次看出来的几类反复在做的工作。 */
const ideasKey = "aaw-desktop/supervisor-bot-ideas.v1";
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
  const permissions = () => ledger.store.getState().permissions;
  const bots = createBots({ docs, legacy: () => settings.store.getState() });
  const config = createBotConfig({
    docs,
    bots,
    setAsk: async (botId, before, after, basis) => {
      const bot = botId === mainBot ? undefined : botId;
      const asks = asksOf(permissions(), bot);
      const old = asks.find(({ action }) => action === before);
      if (old && after) return void (await ledger.rename(old.id, after));
      if (old) await ledger.revoke(old.id);
      if (after && !asks.some(({ action }) => action === after))
        await ledger.allow({
          action: after,
          isAsk: true,
          project: null,
          reason: basisText(basis),
          ...(bot ? { bot } : {}),
        });
    },
    removeTimer: (id) => scheduledTasks.change(id, { deleted: true }),
    onEdited: (bot, { edit }) => {
      // 改先问的事，账本已经记了一条。
      if (edit.kind === "ask") return;
      void ledger
        .create({
          by: "user",
          source: "setting",
          title: `${bot.name}：${editText(edit)}`,
          status: "done",
          isAction: true,
        })
        .catch(() => {});
    },
  });
  const ownerOf = createThreadOwner({ bots, matters, threads: () => threads });
  /** 这段对话归谁；事项的对话跟着事项。 */
  const botOf = (threadId: string): Bot =>
    bots.get(ownerOf(threadId)) ?? bots.main();
  /** 归哪个 Bot 管的名字；Supervisor 管的为空。 */
  const botNameOf = ({ owner }: Pick<Matter, "owner">) =>
    owner ? bots.get(owner)?.name : undefined;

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
    void place.openRun(id).catch(() => {});
  };
  const openSession = (
    session: Pick<WorkSession, "workspacePath" | "agentKey" | "sessionId">,
  ) => openSessionPage({ project, agents, workbench }, session);
  const checkFile = async (_root: string, path: string) => {
    const found = await host.files.stat(path);
    return {
      path: found.path,
      kind: found.directory ? ("directory" as const) : ("file" as const),
    };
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
  const notifier = createNotifier(host);
  ctx.effect(
    () =>
      notifier.listen(({ kind, id }) => {
        if (kind === "matter") openMatter(id);
        else if (kind === "thread") openThread(id);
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
  });
  /** 没单独选过的 Bot 和 Supervisor 用同一个。 */
  const agentOf = (threadId: string) =>
    picker.own(botOf(threadId).agentId || bots.main().agentId);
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
  /** 交给 Bot 的那一份。要用到的几样在后面才建，到用时再取。 */
  const delegation = createDelegation({
    matters,
    actions: {
      finish: (...args) => actions.finish(...args),
      reopen: (id) => actions.reopen(id),
    },
    stopWork: (...args) => runner.stop(...args),
    threads: {
      ensure: (...args) => threads.ensure(...args),
      hush: (id) => threads.hush(id),
    },
    wake: (id, event) => waker.wake(id, event),
    forget: (id) => waker.forget(id),
    hasBot: (id) => bots.get(id) !== undefined,
  });
  const runner = createWorkRunner({
    matters,
    project,
    workflows,
    delegation,
    saidIn: ({ id }) => {
      const target = threads.targetOf(id);
      return target ? userMessagesOf(live(target)?.items ?? []) : [];
    },
    speakerOf: (matter) => botNameOf(matter) ?? "Supervisor",
    rulesOf: ({ id }) => rulesForWork(botOf(id), bots.store.getState().common),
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
  /** 不开会话、由它自己做的。 */
  const isOwnWork = ({ owner }: Matter) => {
    const bot = owner ? bots.get(owner) : undefined;
    return bot !== undefined && !hasTool(bot, "works");
  };
  /** 用户就这件事说过的、点过头的，和账本里允许过的：判断对外的操作是不是他要做的。 */
  const saidFor = (session: {
    readonly workspacePath: string;
    readonly sessionId: string;
  }): string | undefined => {
    const threadId = threads.threadOf(session.sessionId);
    const matter = threadId
      ? matters.get(threadId)
      : matterOfSession(items(), session);
    if (!threadId && !matter) return undefined;
    const parent = matter?.parent && matters.get(matter.parent.matterId);
    const places = threadId
      ? [threadId]
      : [matter, parent].flatMap((item) => item?.id ?? []);
    return [
      ...[matter, parent].flatMap((item) =>
        item
          ? [
              item.origin.text,
              item.approved?.basis,
              item.goal,
              ...item.criteria.map(({ text }) => text),
              ...item.decisions.flatMap(({ text, basis }) => [text, basis]),
              ...item.changes.map(({ basis }) => basis),
            ]
          : [],
      ),
      ...places.flatMap((id) => {
        const target = threads.targetOf(id);
        return target ? userMessagesOf(live(target)?.items ?? []) : [];
      }),
      ...permissions()
        .filter(({ status, isAsk }) => status === "allowed" && !isAsk)
        .map(({ action }) => action),
    ].join("\n");
  };
  const standing = createStanding({ bots, matters: items });
  const actions = createMatterActions({
    matters,
    runner,
    isOwnWork,
    hush: (id) => threads.hush(id),
    onTermsShared: (matterId, { workId, words, basis }) =>
      waker.wake(matterId, {
        workId,
        kind: "changed",
        userSaid: [],
        text: `${words.join("；")}。${basis}`,
      }),
    onDecided: (matterId, workId, words) =>
      waker.wake(matterId, {
        workId,
        kind: "decided",
        userSaid: [],
        text: words.map((said) => `- ${said}`).join("\n"),
      }),
    onHandled: (recordId, outcome, said) =>
      void ledger.markOutcome(recordId, outcome, said).catch(() => {}),
    onApproved: (matter) => {
      tasks.started(matter);
      // 在这件事自己的对话里点头的，它接着就做；在别处的，叫它过来做。
      if (isOwnWork(matter) && !threads.isRunning(matter.id))
        waker.wake(matter.id, { workId: "", kind: "assigned", userSaid: [] });
    },
    onEnded: (matter, next) => {
      // 交给 Bot 的那几份由原来那件事一起说。
      if (matter.outcome !== "completed" || matter.parent) return;
      for (const id of new Set([
        matter.owner,
        ...matter.works.map(({ bot }) => bot?.id),
      ]))
        if (id) void standing.settle(id).catch(() => {});
      if (matter.owner && next) void relay(matter, next);
      tasks.completed(matter);
      if (settings.store.getState().notifyDone)
        notifyMatter(matter, `${matter.title}\n${matter.result}`);
    },
    onReopened: (matter) => tasks.started(matter),
  });
  /** Bot 之间不直接交接：用户直接交代的做完了，后面的叫 Supervisor 来安排。 */
  const relay = async (matter: Matter, next: string) => {
    const name = botNameOf(matter) ?? "Bot";
    const line = `「${name}」做完了「${matter.title}」，看看后面怎么安排`;
    await threads
      .say(mainThread, {
        visible: line,
        folded: describeFollowUp(
          matter,
          name,
          next,
          calledIn(matter, bots.others()).map((bot) => bot.name),
        ),
        trigger: { kind: "work", text: line },
      })
      .catch(() => {});
  };
  const notifyMatter = (matter: Matter, body: string) =>
    notifier.send({
      title: [
        botNameOf(matter),
        statusText(
          matter,
          false,
          threads.store.getState().asking.includes(matter.id),
        ),
      ]
        .filter(Boolean)
        .join("："),
      body,
      tag: `supervisor:${matter.id}`,
      target: { kind: "matter", id: matter.id },
    });

  // ---- 对话 ----

  /** 首页上问他的那句话。 */
  const askOf = (matter: Matter) => {
    const isOwn = threads.store.getState().asking.includes(matter.id);
    const session = isOwn
      ? threads.targetOf(matter.id)
      : matter.works.find(({ status }) => status === "waiting")?.session;
    return askText(matter, {
      projectName: (path) => projects.nameOf(path) ?? path,
      request: session && project.conversation.readRequest?.(session),
      isOwn,
    });
  };
  const ledgerHost = host.supervisorLedger;
  const briefing = createBriefing({
    matters,
    ledger,
    bots,
    ownerOf,
    asking: () => threads.store.getState().asking,
    askOf,
    projects: projects.readable,
  });
  const constraints = createConstraints({
    bots: bots.store,
    ledger: ledger.store,
  });
  ctx.effect(() => constraints.dispose, "supervisor:constraints");
  const breaches = createBreaches({ botOf: (threadId) => botOf(threadId) });
  const reminder = (threadId: string) =>
    reminderText(constraints.of(botOf(threadId).id), breaches.latest(threadId));
  const threads = createThreads({
    docs,
    project,
    ...(records ? { records } : {}),
    directory: (name) =>
      ledgerHost
        ? ledgerHost.home(name)
        : Promise.reject(new Error("只有桌面端能和 Supervisor 对话")),
    ownerOf,
    agentId: agentOf,
    toolsOf: (threadId) => toolsKeyOf(botOf(threadId)),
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
    reminder,
    scopeOf: ({ agentId, sessionId }, workspacePath) =>
      scopeOf({ agentId, workspacePath, sessionId }),
    isShown: (threadId) => chat.store.getState().shown?.threadId === threadId,
    isWatched: (threadId) =>
      document.hasFocus() && chat.store.getState().shown?.threadId === threadId,
    onTurnStarted: (turn) => {
      runs.started(turn);
      breaches.started(turn.threadId);
      // 第一次用时定下用哪个 Agent，之后不跟着应用切换。
      if (!bots.main().agentId)
        void bots
          .change(mainBot, ({ agentId }) =>
            agentId ? null : { agentId: picker.own("") },
          )
          .catch(() => {});
      if (turn.trigger.kind === "user") {
        void actions.answered(turn.threadId, turn.trigger.text);
        void ledger.explain(turn.threadId, turn.trigger.text);
      }
    },
    onTurnEnded: (turn) => {
      void runs.ended(turn).catch(() => {});
      void waker.settle(turn).catch(() => {});
    },
    onEvent: (threadId, target, event) => {
      toolset?.observe(threadId, target, event);
      breaches.observe(threadId, event);
    },
  });
  const runs = createRuns({
    docs,
    matterOf: (threadId) => matters.get(threadId),
    version: briefing.rulesVersion,
    botOf: (threadId) => {
      const { id, name } = botOf(threadId);
      return id === mainBot ? undefined : { id, name };
    },
    agentOf: (sessionId) => {
      const threadId = threads.threadOf(sessionId) ?? mainThread;
      const agentId = threads
        .get(threadId)
        ?.segments.find((segment) => segment.sessionId === sessionId)?.agentId;
      return picker.nameOf(agentId ?? agentOf(threadId));
    },
    onSaved: () => runsVersion.setState((count) => count + 1, true),
  });
  const runsVersion = createStore<number>(() => 0);

  const waker = createWaker({
    matters,
    actions,
    threads,
    settings: (owner) => bots.get(owner) ?? bots.main(),
    startsDirectly: () => bots.main().startMode === "direct",
    asks: (owner) =>
      askRules(permissions(), owner === mainBot ? undefined : owner),
    nameOf: (owner) => (bots.get(owner) ?? bots.main()).name,
    hasSessions: (owner) =>
      owner === mainBot || hasTool(bots.get(owner) ?? bots.main(), "works"),
    readUsage: () => {
      const {
        day,
        used,
        bots: each,
      } = parseRecord(host.storage.getItem(usageKey));
      return typeof day === "string" && typeof used === "number"
        ? ({
            day,
            used,
            ...(typeof each === "object" && each !== null
              ? { bots: each as Readonly<Record<string, number>> }
              : {}),
          } satisfies WakeUsage)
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

  /** 主对话或定时任务停在这一步，要他允许或回答。 */
  const notifyStopped = (
    name: string,
    session: SessionTarget | undefined,
    target: NoticeTarget,
  ) => {
    const request = session && project.conversation.readRequest?.(session);
    notifier.send({
      title: `${name}：${waitingLabel("session")}`,
      body:
        request?.kind === "permission"
          ? `要做这一步，你允许吗？\n${request.text}`
          : (request?.text ?? "停下来在等你处理。"),
      tag: `supervisor:${target.id}`,
      target,
    });
  };
  ctx.effect(
    () =>
      watchStopped({
        threads,
        scheduledTasks,
        onThread: (id) => {
          if (!settings.store.getState().notifyNeeds) return;
          const matter = matters.get(id);
          if (matter) notifyMatter(matter, plainAsk(askOf(matter)));
          else
            notifyStopped(botOf(id).name, threads.targetOf(id), {
              kind: "thread",
              id,
            });
        },
        onRun: (run) => {
          if (!settings.store.getState().notifyNeeds) return;
          const task = scheduledTasks.store
            .getState()
            .tasks.find(({ id }) => id === run.taskId);
          notifyStopped(task?.name ?? "定时任务", run.session, {
            kind: "run",
            id: run.id,
          });
        },
      }),
    "supervisor:stopped",
  );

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
    bots: () => bots.store.getState().bots,
    schedules: () => scheduleFields(scheduledTasks),
    agentId: agentOf,
  });
  const toolset = host.agentTools
    ? createToolset({
        host: host.agentTools,
        home: () => home,
        threads,
        isMatter: (threadId) => matters.get(threadId) !== undefined,
        ownerOf: (threadId) => {
          const bot = botOf(threadId ?? mainThread);
          return { bot, isLead: bot.id === mainBot };
        },
        canLook: projects.canLook,
        saidFor,
        refuses: runner.refuses,
        reminder,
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
              get: matters.get,
              nameOf: (matter) => botNameOf(matter) ?? "Supervisor",
              foldersOf: async ({ id, owner }) => {
                if (!owner || !ledgerHost) return [];
                const { folder } = botOf(id);
                return [...(folder ? [folder] : []), await ledgerHost.home(id)];
              },
            }),
            consultant,
            workflows: workflows.options.getState,
            resolveProject: projects.find,
            projects: projects.readable,
            taskTitle: (id) => board.find(id)?.title,
            live,
            ...(records
              ? { toolCalls: (request) => records.toolCalls(request) }
              : {}),
            gitStatus: (path) => host.git.status(path),
            bots,
            tellBot: (...said) => delegation.tell(...said),
            standing,
            pace: () => {
              const main = bots.main();
              return {
                startMode: main.startMode,
                reviewMode: main.reviewMode,
                inspectGuide: skillText(
                  main.skills.find(({ id }) => id === inspectSkill) ?? {
                    id: inspectSkill,
                    isOn: true,
                  },
                )!.text,
              };
            },
            stallLimitOf: (botId) =>
              (bots.get(botId ?? mainBot) ?? bots.main()).stallLimit,
            needsAcceptance: (botId) => needsAcceptance(permissions(), botId),
            isAskFirst: (category, botId) =>
              isAskFirst(permissions(), category, botId),
            seedOf: ({ target, threadId }, request) => ({
              from: isLeadThread(threadId) ? "主对话" : "另一段对话",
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
            setAsk: async ({ bot, threadId }, before, after, basis) =>
              void (await config.edit(
                bot?.id ?? mainBot,
                {
                  kind: "ask",
                  ...(before === undefined ? {} : { before }),
                  ...(after === undefined ? {} : { after }),
                },
                { basis, threadId },
              )),
            onRequested: ({ id, action, sessionId, bot }) =>
              notifier.send({
                title: `${(bot && bots.get(bot)?.name) || "Supervisor"} 申请许可`,
                body: action,
                tag: `supervisor-permission:${id}`,
                target: { kind: "permission", id: sessionId ?? "" },
              }),
          }),
          schedules: createScheduleTools({
            scheduledTasks,
            onAdded: async ({ id, name: title }, { bot, threadId, turn }) =>
              void (await config.edit(
                bot?.id ?? mainBot,
                { kind: "timer", taskId: id, name: title },
                { basis: turn?.text ?? "", threadId },
              )),
          }),
          config: createConfigTools({ bots, config, recorder }),
          bots: createBotTools({
            bots,
            config,
            // 要用到的几样在后面才建，到用时再取。
            lifecycle: {
              create: (draft) => lifecycle.create(draft),
              remove: (id) => lifecycle.remove(id),
            },
            recorder,
            matters: items,
            findPath: async (path) => {
              const found = await host.files.stat(path).catch(() => {
                throw new Error(
                  `没有这个文件或目录：${path}。写真实的完整路径`,
                );
              });
              return found.path;
            },
          }),
          board: board.runTool,
          projects: projects.readable,
          workflows: workflows.options.getState,
          guidesOf: ({ bot }) => ({
            bot: bot ?? bots.main(),
            roster: bots.roster(),
          }),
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
    agentId: agentOf,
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
  /** 到点由谁来做；bot 为空是 Supervisor。 */
  const executorFor = (bot?: Bot) =>
    createExecutor({
      ...(bot ? { bot } : {}),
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
    });
  ctx.effect(
    () => scheduledTasks.registerExecutor(executorFor()),
    "supervisor:schedules",
  );
  const lifecycle = createBotLifecycle({
    bots,
    ledger,
    scheduledTasks,
    matters,
    actions,
    threads,
    executorFor,
  });

  // ---- 新建 Bot ----

  /** 它这次说的话，每多一点就交出到目前为止的全文。 */
  function watchText(
    session: SessionTarget,
    onText: (soFar: string) => void,
  ): () => void {
    const parts = new Map<string, string>();
    return sessions.watchEvents(session, (event) => {
      if (event.type !== "agent_message_chunk") return;
      const id = event.partId ?? event.messageId ?? "";
      if (event.removed) parts.delete(id);
      else
        parts.set(
          id,
          event.replace ? event.text : (parts.get(id) ?? "") + event.text,
        );
      onText([...parts.values()].join(""));
    });
  }

  /** 只要一段回答的提问：在单独的目录里问，不带工具，问完就删。 */
  async function askOnce(
    text: string,
    signal: AbortSignal,
    onText?: (soFar: string) => void,
  ): Promise<string> {
    if (!ledgerHost) throw new Error("只有桌面端能起草");
    const workspacePath = await ledgerHost.home("draft");
    const release = project.projects.registerPrivateWorkspace(workspacePath);
    const isStuck = new AbortController();
    let opened: SessionTarget | undefined;
    let stopWatching = () => {};
    try {
      return await sessions.runBackgroundPrompt(
        {
          workspacePath,
          agentId: picker.own(bots.main().agentId),
          title: "新建 Bot 的建议",
          text,
          model: threads.get(mainThread)?.segments.at(-1)?.model,
          // 用户在等，草稿也还会自己改，不用想太久。
          isQuick: true,
          signal: AbortSignal.any([signal, isStuck.signal]),
        },
        (session, isWaiting) => {
          if (!opened && onText) {
            stopWatching = watchText(session, onText);
            onText("");
          }
          opened = session;
          // 没有人在场回答，要授权就算没问成。
          if (isWaiting) isStuck.abort(new Error("它停下来要授权"));
          return Promise.resolve();
        },
      );
    } finally {
      stopWatching();
      release();
      if (opened?.sessionId)
        void sessions
          .deleteArchivedSession?.({ ...opened, sessionId: opened.sessionId })
          .catch(() => {});
    }
  }
  /** 用户在界面里新建的：Supervisor 接着看以前怎么做这类活，把缺的补上。 */
  const coach = ({ name }: Bot) => {
    const line = `新建了「${name}」，看看以前怎么做这类活，帮它补上`;
    void threads
      .say(mainThread, {
        visible: line,
        folded: [
          `用户刚新建了 Bot「${name}」，已经能用了。先读 guide_read 的 coach，用 bot_read 看它现在有什么，再做这几步：`,
          "- 用 session_find 找用户以前做这类活的会话，读一两个最像的：他怎么要求、改过哪里、最后认可的是什么样。没有就不勉强。",
          "- 它的工作方法里没有、而每次都用得上的，用 bot_improve 补上；真实存在、动手前要看的资料也加上。没有值得补的就不补。",
          "- 只有用户知道、补上最有用的那一件，用 wish 记下来。",
          `最后用两三句话告诉用户：给「${name}」补了什么，最想请他补的是哪一件、有了它能多做到什么。`,
        ].join("\n"),
        trigger: { kind: "work", text: line },
      })
      .catch(() => {});
  };
  const creation = createCreation({
    bots,
    lifecycle: {
      create: async (draft) => {
        const bot = await lifecycle.create(draft);
        // 用户停用了「培养 Bot」，就不主动补。
        if (bots.main().skills.some(({ id, isOn }) => id === "coach" && isOn))
          coach(bot);
        return bot;
      },
    },
    advisor: createBotAdvisor({
      search: records && ((request) => records.search(request)),
      excludedProjects: () =>
        settings.store.getState().excluded.map((path) => pathKey(path)),
      copies: copies.ids,
      projectName: (path) => projects.nameOf(path) ?? path,
      bots: bots.others,
      ask: askOnce,
      saved: {
        read: () => host.storage.getItem(ideasKey),
        write: (raw) => host.storage.setItem(ideasKey, raw),
      },
    }),
  });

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
    Pending?: ComponentType<PendingConversationProps>;
    Reconnect?: ComponentType;
  }>(() => ({}));
  ctx.inject(["projectViews"], (scoped) => {
    scoped.effect(() => {
      const { ConversationView, PendingConversation, Reconnect } =
        scoped.projectViews;
      conversationView.setState({
        View: ConversationView,
        Pending: PendingConversation,
        Reconnect,
      });
      return () =>
        conversationView.setState({
          View: undefined,
          Pending: undefined,
          Reconnect: undefined,
        });
    }, "supervisor:conversation-view");
  });
  const slash = createStore<{
    readonly extension: ProjectConversationViewProps["extension"];
  }>(() => ({ extension: null }));
  ctx.inject(["projectExtension"], (scoped) => {
    scoped.effect(() => {
      const { extension, dispose } = createSlashExtension(
        scoped.projectExtension,
        threads,
      );
      slash.setState({ extension });
      return () => {
        slash.setState({ extension: null });
        dispose();
      };
    }, "supervisor:slash-workflows");
  });
  const place = createPlace({
    workbench,
    project,
    scheduledTasks,
    matters,
    threads,
    view,
    home: () => home,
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
      await Promise.all([matters.load(), bots.load(), config.load()]);
      const { error: botError } = bots.store.getState();
      if (botError) view.setState({ error: botError });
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
      for (const { id, name: title } of bots.others())
        await threads.ensure(id, title);
      // 上次停在的对话已经没有了，就回到主对话。
      if (!threads.get(view.getState().threadId))
        view.setState({ threadId: mainThread });
      if (!bots.get(view.getState().botId)) view.setState({ botId: mainBot });
      await runner.start();
      await actions.closeOrphans();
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
    bots,
    config,
    lifecycle,
    creation,
    ledger,
    navigation: workbench.navigation,
    breaches: breaches.store,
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
    fileActions: {
      verify: checkFile,
      open: place.openPath,
      openUrl: place.openPath,
    },
    place,
    slash,
    pickFolder: (title) => host.dialogs.pickDirectory(title),
    pickFiles: (title) => host.dialogs.pickFiles(title),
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
  const wrapPanel = (View: ComponentType<PanelViewProps>) =>
    function SupervisorPanel(props: PanelViewProps) {
      return createElement(
        SupervisorUiContext,
        { value: ui },
        createElement(View, props),
      );
    };
  ctx.effect(
    () =>
      workbench.register("sidebar", {
        id: section,
        label: "Supervisor",
        order: 5,
        Icon: BotIcon,
        View: wrap(SupervisorSidebar),
        WorkArea: wrap(SupervisorWorkspace),
        frame: place.frame,
        PanelLead: wrap(ProjectLead),
        unread: createUnread({ matters, threads, ledger, scheduledTasks }),
      }),
    "supervisor:sidebar",
  );
  /** 只在事项的对话里能从新标签页打开。 */
  const isMatterShown = () => {
    const { page, threadId } = view.getState();
    return (
      place.store.getState().project !== null &&
      page === "chat" &&
      items().some(({ id }) => id === threadId)
    );
  };
  ctx.effect(
    () =>
      workbench.register("panels", {
        id: progressPanel,
        launcher: {
          label: "进展",
          description: "目标、完成标准、证据和执行会话",
          searchHint: "progress 进展 标准",
          Icon: FlagIcon,
          order: -30,
          availability: {
            subscribe: place.store.subscribe,
            available: isMatterShown,
          },
        },
        View: wrap(ProgressTab),
      }),
    "supervisor:progress-panel",
  );
  ctx.effect(
    () =>
      workbench.register("panels", {
        id: runPanel,
        present: () => ({
          title: "任务结果",
          typeLabel: "定时任务的结果",
          searchHint: "run 定时任务 结果",
          icon: createElement(ClockIcon, { className: "ui-icon-14 shrink-0" }),
        }),
        View: wrapPanel(RunTab),
      }),
    "supervisor:run-panel",
  );

  ctx.effect(
    () => () => {
      disposed = true;
      clearTimeout(highlightTimer);
      consultant.dispose();
      waker.dispose();
      runner.dispose();
      lifecycle.dispose();
      chat.dispose();
      place.dispose();
      threads.dispose();
      tasks.dispose();
    },
    "supervisor:resources",
  );
}
