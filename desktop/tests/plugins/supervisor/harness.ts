/** 用模拟会话跑跟进项：派发、排队、会话事件和汇报工具都走正式实现。 */
import { createStore } from "zustand/vanilla";
import type {
  LiveSessionSnapshot,
  ProjectService,
  SessionCopyQuestion,
  SessionToolContext,
  SessionTurnEvent,
} from "../../../src/plugins/project/service.ts";
import type { SessionActivity } from "../../../src/plugins/project/types.ts";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import type { ToolRunner } from "../../../src/plugins/taskBoard/types.ts";
import { createConsultant } from "../../../src/plugins/supervisor/sessions/consult.ts";
import { createSessionFinder } from "../../../src/plugins/supervisor/sessions/finder.ts";
import type {
  GitCommit,
  GitSnapshot,
  SessionSearchHit,
  SessionReading,
  SessionReadRequest,
  SessionRecordTurn,
  SessionSearchRequest,
} from "../../../src/plugins/host/types.ts";
import type { SessionGroupsState } from "../../../src/plugins/project/service.ts";
import { createSessionTools } from "../../../src/plugins/supervisor/agent/sessionTools.ts";
import {
  createFollowUpTools,
  resolveProject,
} from "../../../src/plugins/supervisor/agent/tools.ts";
import type {
  DelegatedOutcome,
  DelegatedRun,
  WorkflowDelegation,
  WorkflowOption,
} from "../../../src/plugins/workflow/types.ts";
import { createWorkflowSource } from "../../../src/plugins/supervisor/workflows/source.ts";
import { createOverseer } from "../../../src/plugins/supervisor/oversight/overseer.ts";
import {
  createLedger,
  type Permission,
  type Stance,
} from "../../../src/plugins/supervisor/ledger/ledger.ts";

/** 测试里跟进项都在这个执行环境里做。 */
export const environment = { key: "agent/m1", label: "Agent · M1" };
import type { ConversationRequest } from "../../../src/plugins/taskBoard/types.ts";
import { createFollowUpEngine } from "../../../src/plugins/supervisor/followUps/engine.ts";
import {
  createFollowUpStore,
  type FollowUp,
} from "../../../src/plugins/supervisor/followUps/state.ts";

export const web = "D:/work/web";
export const api = "D:/work/api";

export const ended = (
  outcome: "completed" | "failed" | "cancelled",
  error: string | null = null,
): SessionTurnEvent => ({ type: "ended", outcome, stopReason: null, error });

/** 等排着队的保存和派发都跑完。 */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

export interface Opened {
  readonly workspacePath: string;
  readonly agentId?: string;
  readonly title?: string;
  readonly resumeSessionId?: string;
}

export interface Forked {
  readonly workspacePath: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly title: string;
  readonly isWanted?: () => boolean;
}

/** 本机记录里的一个旧会话。 */
export const oldSession = (
  sessionId: string,
  extra: Partial<SessionSearchHit> = {},
): SessionSearchHit => ({
  agentId: "agent",
  project: pathKey(web),
  sessionId,
  title: `旧会话 ${sessionId}`,
  isArchived: false,
  updatedAt: "2026-12-01T08:00:00Z",
  cwd: null,
  totalTurns: 3,
  snippet: null,
  turn: null,
  editedFiles: [],
  ...extra,
});

/** 工作流插件的替身：记下启动、继续和停止，运行的情况由用例给。 */
export function fakeWorkflows() {
  const options = createStore<readonly WorkflowOption[]>(() => [
    {
      workflowId: "dev",
      entry: "full",
      name: "轻量开发",
      description: "设计、开发、检查",
    },
  ]);
  const listeners = new Set<() => void>();
  const runs = new Map<string, DelegatedRun>();
  const started: Parameters<WorkflowDelegation["start"]>[0][] = [];
  const resumed: string[] = [];
  const stopped: string[] = [];
  const openedRuns: string[] = [];
  const control = {
    startError: "",
    warnings: [] as string[],
    outcome: { text: "", evidence: "", reason: "" } as DelegatedOutcome,
    /** 启动要等它。 */
    gate: Promise.resolve(),
  };
  const delegate: WorkflowDelegation = {
    options,
    async start(request) {
      started.push(request);
      await control.gate;
      if (control.startError) throw new Error(control.startError);
      return { runId: `run-${started.length}`, warnings: control.warnings };
    },
    resume: (_project, runId) => {
      if (runs.get(runId)?.kind === "gone")
        return Promise.reject(new Error("这次运行的记录已经删除"));
      resumed.push(runId);
      return Promise.resolve();
    },
    stop: (runId) => {
      stopped.push(runId);
      return Promise.resolve();
    },
    open: (_project, runId) => void openedRuns.push(runId),
    statusOf: (runId) => runs.get(runId),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    outcome: () => Promise.resolve(control.outcome),
  };
  return {
    delegate,
    options,
    control,
    started,
    resumed,
    stopped,
    openedRuns,
    setRun(
      runId: string,
      kind: DelegatedRun["kind"],
      step = "",
      extra: Partial<DelegatedRun> = {},
    ) {
      runs.set(runId, { kind, step, label: "", sessionIds: [], ...extra });
      for (const listener of listeners) listener();
    },
  };
}

export function createHarness(
  options: {
    readonly saved?: string | null;
    /** 同一次运行里重新装上，见 createFollowUpStore。 */
    readonly reloaded?: { readonly isLive: (item: FollowUp) => boolean };
    readonly write?: (raw: string) => Promise<void>;
    readonly sessions?: readonly SessionSearchHit[];
    readonly hasUsage?: boolean;
    readonly commits?: readonly GitCommit[];
    /** 工作区里还没提交的文件。 */
    readonly dirty?: readonly string[];
    /** 副本怎么回答；默认答“因为网关会重试”。 */
    readonly answer?: (question: SessionCopyQuestion) => Promise<string>;
    /** 本机记录里的对话。 */
    readonly turns?: readonly SessionRecordTurn[];
    /** 看板任务关联的会话。 */
    readonly taskSessions?: Readonly<Record<string, readonly string[]>>;
    readonly askTimeoutMs?: number;
    readonly hasWorkflows?: boolean;
    /** 主动跟进的设置；不给时没有开。 */
    readonly oversight?: string;
    /** 这个执行环境的默认处理；不给时是都问我。 */
    readonly stance?: Stance;
    /** 账本里已有的许可。 */
    readonly permissions?: readonly Permission[];
    readonly lookTimeoutMs?: number;
    readonly now?: () => number;
  } = {},
) {
  let saved = options.saved ?? null;
  let sequence = 0;
  const opened: Opened[] = [];
  const forked: Forked[] = [];
  const sent: { readonly sessionId: string; readonly text: string }[] = [];
  const cancelled: string[] = [];
  const needsUser: string[] = [];
  const reopened: string[] = [];
  /** 人处理 Supervisor 交来的事后标的结果。 */
  const handled: (readonly [string, string])[] = [];
  const readSessions: string[] = [];
  const listeners = new Map<string, Set<(event: SessionTurnEvent) => void>>();
  const pulseListeners = new Map<string, Set<() => void>>();
  const replies = new Map<string, readonly unknown[]>();
  const asked: SessionCopyQuestion[] = [];
  const flags = {
    isExiting: false,
    canSend: true,
    openError: "",
    forkError: "",
  };
  /** 连接过的 Agent 支不支持分出会话。 */
  const forkSupport: Record<string, boolean> = {};
  const history = [...(options.sessions ?? [])];
  const searches: SessionSearchRequest[] = [];
  const reads: SessionReadRequest[] = [];
  const unarchived: string[] = [];
  const busy = new Set<string>();
  const groups = createStore<SessionGroupsState>(() => ({ byPath: {} }));
  const activity = createStore<{
    entries: Record<string, SessionActivity>;
  }>(() => ({ entries: {} }));

  const setActivity = (
    sessionId: string,
    status: SessionActivity["status"],
    project = web,
    extra: Partial<SessionActivity> = {},
  ) =>
    activity.setState(({ entries }) => ({
      entries: {
        ...entries,
        [sessionId]: {
          agentKey: "agent",
          project,
          sessionId,
          status,
          unread: false,
          pending: status === "waiting" ? 1 : 0,
          ...extra,
        },
      },
    }));
  const emit = (sessionId: string, event: SessionTurnEvent) => {
    if (event.type === "started") busy.add(sessionId);
    else if (event.type === "ended") busy.delete(sessionId);
    for (const listener of listeners.get(sessionId) ?? []) listener(event);
  };

  const project = {
    sessions: {
      activity,
      groups,
      unarchiveSession: (_path: string, sessionId: string) => {
        unarchived.push(sessionId);
        return Promise.resolve();
      },
      catalog: createStore(() => ({
        forkSupport,
        sessionsByPath: { [web]: [{ id: "manual", title: "手动开的会话" }] },
      })),
      openPluginSession: async (request: Opened) => {
        opened.push(request);
        await Promise.resolve();
        if (flags.openError) throw new Error(flags.openError);
        return {
          workspacePath: request.workspacePath,
          agentKey: request.agentId ?? "agent",
          sessionId: request.resumeSessionId ?? `s-${++sequence}`,
        };
      },
      forkPluginSession: async (request: Forked) => {
        forked.push(request);
        await Promise.resolve();
        if (flags.forkError) throw new Error(flags.forkError);
        return {
          workspacePath: request.workspacePath,
          agentKey: request.agentId,
          sessionId: `f-${++sequence}`,
        };
      },
      askSessionCopy: (question: SessionCopyQuestion) => {
        asked.push(question);
        return options.answer?.(question) ?? Promise.resolve("因为网关会重试");
      },
      pluginSessionReady: () => Promise.resolve(),
      recoverSession: () => Promise.resolve(),
      markSessionRead: ({ sessionId }: { readonly sessionId: string }) =>
        readSessions.push(sessionId),
      watchEvents: (
        target: { readonly sessionId: string },
        listener: () => void,
      ) => {
        const set = pulseListeners.get(target.sessionId) ?? new Set();
        pulseListeners.set(target.sessionId, set.add(listener));
        return () => set.delete(listener);
      },
      watchTurns: (
        target: { readonly sessionId: string },
        listener: (event: SessionTurnEvent) => void,
      ) => {
        const set = listeners.get(target.sessionId) ?? new Set();
        listeners.set(target.sessionId, set.add(listener));
        return () => set.delete(listener);
      },
      readLiveSession: ({ sessionId }: { readonly sessionId: string }) =>
        ({
          items: replies.get(sessionId) ?? [],
          isAgentRunning: busy.has(sessionId),
        }) as unknown as LiveSessionSnapshot,
    },
    conversation: {
      send: ({ sessionId }: { readonly sessionId: string }, text: string) => {
        if (!flags.canSend) return false;
        sent.push({ sessionId, text });
        emit(sessionId, { type: "started" });
        return true;
      },
      cancel: ({ sessionId }: { readonly sessionId: string }) => {
        cancelled.push(sessionId);
        emit(sessionId, ended("cancelled"));
      },
    },
  } as unknown as ProjectService;

  const followUps = createFollowUpStore({
    read: () => saved,
    ...(options.reloaded ? { reloaded: options.reloaded } : {}),
    ...(options.now ? { now: options.now } : {}),
    write: async (data) => {
      const raw = JSON.stringify(data);
      await options.write?.(raw);
      saved = raw;
    },
  });
  const finder = createSessionFinder({
    search: (request) => {
      searches.push(request);
      const found = history.filter(
        (hit) =>
          (!request.projects || request.projects.includes(hit.project)) &&
          (!request.sessionIds || request.sessionIds.includes(hit.sessionId)) &&
          (!request.query ||
            `${hit.title}${hit.snippet ?? ""}`.includes(request.query)),
      );
      const offset = request.offset ?? 0;
      return Promise.resolve({
        total: found.length,
        hits: found.slice(offset, offset + (request.limit ?? 20)),
      });
    },
    project,
    projects: () => [{ path: web }, { path: api }],
    items: () => followUps.store.getState().items,
    agent: (id) =>
      id === "gone" ? null : { key: id, name: id === "agent" ? "Agent" : id },
    contextUsage: () =>
      Promise.resolve(
        options.hasUsage === false ? null : { capacity: 200, used: 82 },
      ),
    git: {
      status: (root) =>
        Promise.resolve({
          repoRoot: root,
          changes: (options.dirty ?? []).map((path) => ({ path })),
        } as unknown as GitSnapshot),
      commitsSince: () => Promise.resolve(options.commits ?? []),
    },
  });
  const workflows = createWorkflowSource();
  const workflow = fakeWorkflows();
  if (options.hasWorkflows) workflows.attach(workflow.delegate);
  const oversight: { overseer?: ReturnType<typeof createOverseer> } = {};
  const engine = createFollowUpEngine({
    followUps,
    project,
    workflows,
    blockedReason: finder.blockedReason,
    changesSince: finder.changesSince,
    agentId: () => "agent",
    isExiting: () => flags.isExiting,
    onNeedsUser: (item) => needsUser.push(item.id),
    onReopened: (item) => {
      reopened.push(item.id);
      return Promise.resolve();
    },
    onHandled: (recordId, outcome) => handled.push([recordId, outcome]),
    wantsLook: (item) => oversight.overseer?.wants(item) ?? false,
    settleMs: 5,
  });
  /** Supervisor 看过的每一段对话；finish 给出最后的回复。 */
  const looks: {
    readonly request: ConversationRequest;
    readonly finish: (reply: string) => void;
    readonly fail: (reason: string) => void;
  }[] = [];
  const lookCancelled: string[] = [];
  let savedOversight = options.oversight ?? null;
  let savedPermissions = JSON.stringify({
    version: 1,
    permissions: [
      ...(options.stance
        ? [
            {
              id: "p-stance",
              action: options.stance,
              scope: "stance",
              environment,
              stance: options.stance,
              project: null,
              reason: "",
              status: "allowed",
              askedAt: 0,
            },
          ]
        : []),
      ...(options.permissions ?? []),
    ],
  });
  const ledger = createLedger({
    append: () => Promise.resolve(),
    read: () => Promise.resolve({ lines: [], hasMore: false }),
    readPermissions: () => savedPermissions,
    writePermissions: (raw) => {
      savedPermissions = raw;
      return Promise.resolve();
    },
  });
  oversight.overseer = createOverseer({
    followUps,
    engine,
    ledger,
    environmentOf: () => environment,
    run: (request) =>
      new Promise((resolve, reject) => {
        const index = looks.push({
          request,
          finish: resolve,
          fail: (reason) => reject(new Error(reason)),
        });
        void request
          .onOpened({
            workspacePath: web,
            agentKey: "agent",
            sessionId: `look-${index}`,
          })
          .catch(reject);
      }),
    cancel: ({ sessionId }) => lookCancelled.push(sessionId),
    agentId: () => "agent",
    isExiting: () => flags.isExiting,
    read: () => savedOversight,
    write: (raw) => {
      savedOversight = raw;
    },
    ...(options.lookTimeoutMs ? { timeoutMs: options.lookTimeoutMs } : {}),
  });
  const overseer = oversight.overseer;
  const consultant = createConsultant({
    project,
    readTurns: () => Promise.resolve(options.turns ?? []),
    onSettled: (done) => {
      if (done.followUpId) void engine.noteAsked(done.followUpId, done);
    },
    timeoutMs: options.askTimeoutMs,
  });
  const projects = [
    { path: web, name: "web" },
    { path: api, name: "api" },
  ];
  const tools = createFollowUpTools({
    followUps,
    engine,
    finder,
    sessions: createSessionTools({
      finder,
      read: (request) => {
        reads.push(request);
        return Promise.resolve(
          request.scopes.map((scope): SessionReading => {
            const turns = options.turns ?? [];
            return {
              scope,
              found: options.turns !== undefined,
              totalTurns: turns.length,
              matchedTurns: turns.length,
              turns,
            };
          }),
        );
      },
      live: (session) => project.sessions.readLiveSession?.(session),
      resolveProject: (input) => resolveProject(input, projects),
      projectName: (path) =>
        projects.find((item) => pathKey(item.path) === pathKey(path))?.name,
      taskSessions: (id) => options.taskSessions?.[id],
      now: () => new Date(2026, 11, 14, 15, 20),
    }),
    consultant,
    workflows,
    projects: () => projects,
    taskTitle: () => undefined,
  });

  const item = (id: string): FollowUp => followUps.get(id)!;
  return {
    engine,
    overseer,
    ledger,
    handled,
    looks,
    lookCancelled,
    savedOversight: () => savedOversight,
    /** 会话里有一点动静。 */
    pulse: (sessionId: string) =>
      pulseListeners.get(sessionId)?.forEach((listener) => listener()),
    /** 正在看的那段对话交出决定。 */
    decide: (
      decision: string,
      text: string,
      reply?: string,
      extra: Readonly<Record<string, unknown>> = {},
    ) => {
      const { origin } = looks.at(-1)!.request;
      return overseer.decide(
        {
          id: origin.followUpId,
          decision,
          text,
          reply,
          basis: "完成标准",
          category: "补做验证",
          ...extra,
        },
        { workspacePath: web, agentKey: "agent", sessionId: "look", origin },
      );
    },
    workflow,
    workflows,
    finder,
    consultant,
    asked,
    history,
    searches,
    reads,
    unarchived,
    busy,
    groups,
    tools,
    followUps,
    store: followUps.store,
    item,
    opened,
    forked,
    forkSupport,
    sent,
    cancelled,
    needsUser,
    reopened,
    readSessions,
    flags,
    emit,
    setActivity,
    saved: () => saved,
    setItems: (sessionId: string, items: readonly unknown[]) =>
      replies.set(sessionId, items),
    /** 建一条并开始，返回 ID。 */
    async begin(title: string, path = web): Promise<string> {
      const id = await engine.create({ title, project: path }, "user");
      await engine.start(id);
      await settle();
      return id;
    },
    /** 派发出去的会话拿到的汇报工具。 */
    async reportTool(sessionId: string, path = web): Promise<ToolRunner> {
      let runner: ToolRunner | undefined;
      const provide = tools.createReportProvider((run) => {
        runner = run;
        return Promise.resolve({
          server: {
            type: "http",
            name: "aaw-supervisor",
            url: "",
            headers: [],
          },
          release: () => Promise.resolve(),
        });
      });
      await provide({
        workspacePath: path,
        agentKey: "agent",
        sessionId,
        agent: null,
      } as unknown as SessionToolContext);
      if (!runner) throw new Error("这个会话没有汇报工具");
      return runner;
    },
  };
}
