/** 用模拟会话跑事项：保存、派发、排队、核对和唤醒都走正式实现。 */
import { createStore } from "zustand/vanilla";
import type { ToolArgs } from "../../../src/plugins/supervisor/agent/caller.ts";
import type { Caller } from "../../../src/plugins/supervisor/agent/caller.ts";
import { createAskTools } from "../../../src/plugins/supervisor/agent/askTools.ts";
import { createEvidence } from "../../../src/plugins/supervisor/agent/evidence.ts";
import { createMatterTools } from "../../../src/plugins/supervisor/agent/matterTools.ts";
import { createSessionTools } from "../../../src/plugins/supervisor/agent/sessionTools.ts";
import {
  createMemoryDocs,
  type DocStore,
} from "../../../src/plugins/supervisor/storage/docs.ts";
import { createMatterActions } from "../../../src/plugins/supervisor/matters/actions.ts";
import {
  defaultPace,
  type Pace,
} from "../../../src/plugins/supervisor/bots/model.ts";
import type {
  Matter,
  Work,
} from "../../../src/plugins/supervisor/matters/model.ts";
import { createMatterStore } from "../../../src/plugins/supervisor/matters/store.ts";
import { createConsultant } from "../../../src/plugins/supervisor/sessions/consult.ts";
import { createSessionFinder } from "../../../src/plugins/supervisor/sessions/finder.ts";
import {
  mainThread,
  type ThreadTarget,
} from "../../../src/plugins/supervisor/threads/threads.ts";
import { createWorkflowSource } from "../../../src/plugins/supervisor/workflows/source.ts";
import {
  createWorkRunner,
  type WorkEvent,
} from "../../../src/plugins/supervisor/works/runner.ts";
import type {
  GitCommit,
  GitSnapshot,
  SessionReading,
  SessionReadRequest,
  SessionRecordsHost,
  SessionRecordTurn,
  SessionSearchHit,
  SessionSearchRequest,
} from "../../../src/plugins/host/types.ts";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import type { SessionItem } from "../../../src/plugins/project/conversation/types.ts";
import type {
  LiveSessionSnapshot,
  ProjectService,
  SessionCopyQuestion,
  SessionGroupsState,
  SessionTarget,
  SessionTurnEvent,
} from "../../../src/plugins/project/service.ts";
import type { SessionActivity } from "../../../src/plugins/project/types.ts";
import type {
  DelegatedOutcome,
  DelegatedRun,
  WorkflowDelegation,
  WorkflowOption,
} from "../../../src/plugins/workflow/types.ts";
import { encodeAnnotationMessage } from "../../../src/plugins/project/composer/annotationMessage.ts";
import type { MessageDisplay } from "../../../src/shared/messageDisplay.ts";
import { pathKey } from "../../../src/shared/panelPaths.ts";

export const web = "D:/work/web";
export const api = "D:/work/api";
/** Supervisor 自己的工作目录。 */
export const home = "C:/data/supervisor";

export const ended = (
  outcome: "completed" | "failed" | "cancelled",
  error: string | null = null,
): SessionTurnEvent => ({ type: "ended", outcome, stopReason: null, error });

/** 等排着队的保存和派发都跑完。 */
export const settle = (ms = 25) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface Opened {
  readonly workspacePath: string;
  readonly agentId?: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly model?: string;
  readonly resumeSessionId?: string;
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

let itemSequence = 0;
/** 会话里的一条：用户说的、Agent 回的，或跑过的一条命令。 */
export const said = (
  text: string,
  display?: MessageDisplay,
  at = Date.now() + 1,
) =>
  ({
    id: `u-${++itemSequence}`,
    kind: "user",
    text,
    createdAt: new Date(at).toISOString(),
    ...(display ? { display } : {}),
  }) as unknown as SessionItem;
/** 用户选中一段回复，写了意见（可以空着）再发。 */
export const quoting = (quote: string, comment: string, text = "") =>
  encodeAnnotationMessage(
    text,
    [],
    [],
    [{ id: "q1", replyId: "r1", quote, prefix: "", suffix: "", comment }],
  );
export const replied = (text: string) =>
  ({ id: `a-${++itemSequence}`, kind: "assistant", text }) as SessionItem;
export const ran = (
  title: string,
  output: string,
  exitCode = 0,
  at = Date.now() + 1,
) =>
  ({
    id: `t-${++itemSequence}`,
    kind: "tool",
    title,
    status: "completed",
    startedAt: at,
    endedAt: at,
    rawOutput: { output, exitCode },
  }) as unknown as SessionItem;

/** 会话、发送和活动状态的替身：发出的话记进会话内容，和真的一样能读回来。 */
export function fakeProject() {
  let sequence = 0;
  const opened: Opened[] = [];
  const forked: { readonly sessionId: string; readonly title: string }[] = [];
  const sent: {
    readonly sessionId: string;
    readonly text: string;
    readonly display?: MessageDisplay;
  }[] = [];
  const cancelled: string[] = [];
  const watchers = new Map<string, Set<(event: SessionEvent) => void>>();
  /** Agent 自己的只读模式开着的会话。 */
  const readOnly = new Set<string>();
  const queued: { readonly sessionId: string; readonly text: string }[] = [];
  const recovered: string[] = [];
  const closed: string[] = [];
  const unarchived: string[] = [];
  const asked: SessionCopyQuestion[] = [];
  const busy = new Set<string>();
  /** 开着的会话；没开的读不到内容。 */
  const open = new Set<string>();
  /** 会话打开时 Agent 的标识；拿别的标识找不到它。 */
  const keys = new Map<string, string>();
  /** 各会话的输入框里选着的模型和推理强度。 */
  const models = new Map<string, string>();
  const levels = new Map<string, string>();
  const items = new Map<string, readonly SessionItem[]>();
  const listeners = new Map<
    string,
    Set<{
      readonly agentKey: string;
      readonly tell: (event: SessionTurnEvent) => void;
    }>
  >();
  const isFound = (sessionId: string, agentKey: string) =>
    (keys.get(sessionId) ?? agentKey) === agentKey;
  const flags = {
    canSend: true,
    /** 应用查到 Agent 程序在哪之后，标识会变。 */
    agentKey: "",
    openError: "",
    forkError: "",
    /** 恢复旧会话时报的错。 */
    resumeError: "",
    answer: (() => Promise.resolve("因为网关会重试")) as (
      question: SessionCopyQuestion,
    ) => Promise<string>,
  };
  const forkSupport: Record<string, boolean> = {};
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
    else busy.delete(sessionId);
    for (const { agentKey, tell } of [...(listeners.get(sessionId) ?? [])])
      if (isFound(sessionId, agentKey)) tell(event);
  };
  const add = (sessionId: string, ...more: readonly SessionItem[]) => {
    open.add(sessionId);
    items.set(sessionId, [...(items.get(sessionId) ?? []), ...more]);
  };

  const service = {
    sessions: {
      activity,
      groups,
      catalog: createStore(() => ({
        forkSupport,
        sessionsByPath: { [web]: [{ id: "manual", title: "手动开的会话" }] },
      })),
      unarchiveSession: (_path: string, sessionId: string) => {
        unarchived.push(sessionId);
        return Promise.resolve();
      },
      openPluginSession: async (request: Opened) => {
        opened.push(request);
        await Promise.resolve();
        if (flags.openError) throw new Error(flags.openError);
        if (request.resumeSessionId && flags.resumeError)
          throw new Error(flags.resumeError);
        const sessionId = request.resumeSessionId ?? `s-${++sequence}`;
        const agentKey = flags.agentKey || (request.agentId ?? "agent");
        open.add(sessionId);
        keys.set(sessionId, agentKey);
        return { workspacePath: request.workspacePath, agentKey, sessionId };
      },
      forkPluginSession: async (request: {
        readonly workspacePath: string;
        readonly agentId: string;
        readonly sessionId: string;
        readonly title: string;
      }) => {
        forked.push(request);
        await Promise.resolve();
        if (flags.forkError) throw new Error(flags.forkError);
        const sessionId = `f-${++sequence}`;
        open.add(sessionId);
        return {
          workspacePath: request.workspacePath,
          agentKey: request.agentId,
          sessionId,
        };
      },
      askSessionCopy: (question: SessionCopyQuestion) => {
        asked.push(question);
        return flags.answer(question);
      },
      pluginSessionReady: () => Promise.resolve(),
      recoverSession: ({ sessionId }: { readonly sessionId: string }) => {
        recovered.push(sessionId);
        return Promise.resolve();
      },
      closePluginSession: ({ sessionId }: { readonly sessionId: string }) => {
        closed.push(sessionId);
        open.delete(sessionId);
        models.delete(sessionId);
        levels.delete(sessionId);
        return Promise.resolve();
      },
      watchEvents: (
        { sessionId }: SessionTarget & { readonly sessionId: string },
        tell: (event: SessionEvent) => void,
      ) => {
        const set = watchers.get(sessionId) ?? new Set();
        watchers.set(sessionId, set.add(tell));
        return () => set.delete(tell);
      },
      setSessionReadOnly: (
        { sessionId }: { readonly sessionId: string },
        isReadOnly: boolean,
      ) => {
        if (isReadOnly) readOnly.add(sessionId);
        else readOnly.delete(sessionId);
        return Promise.resolve(true);
      },
      watchTurns: (
        { sessionId, agentKey }: SessionTarget & { readonly sessionId: string },
        tell: (event: SessionTurnEvent) => void,
      ) => {
        const set = listeners.get(sessionId) ?? new Set();
        const listener = { agentKey, tell };
        listeners.set(sessionId, set.add(listener));
        return () => set.delete(listener);
      },
      readLiveSession: ({
        sessionId,
        agentKey,
      }: SessionTarget & { readonly sessionId: string }) => {
        const model = models.get(sessionId);
        return open.has(sessionId) && isFound(sessionId, agentKey)
          ? ({
              items: items.get(sessionId) ?? [],
              isAgentRunning: busy.has(sessionId),
              model: model ? { id: model, name: model } : null,
              chosenModelId: model ?? null,
              thoughtLevel: levels.get(sessionId) ?? null,
            } as unknown as LiveSessionSnapshot)
          : undefined;
      },
    },
    conversation: {
      switchModel: (
        { sessionId }: { readonly sessionId: string },
        model: string,
      ) => {
        models.set(sessionId, model);
      },
      switchThoughtLevel: (
        { sessionId }: { readonly sessionId: string },
        level: string,
      ) => {
        levels.set(sessionId, level);
      },
      send: (
        { sessionId }: { readonly sessionId: string },
        text: string,
        _attachments?: unknown,
        options?: { readonly display?: MessageDisplay },
      ) => {
        if (!flags.canSend) return false;
        sent.push({
          sessionId,
          text,
          ...(options?.display ? { display: options.display } : {}),
        });
        add(sessionId, said(text, options?.display));
        emit(sessionId, { type: "started" });
        return true;
      },
      /** 还在回复就排着，否则直接发，和真实的一样。 */
      enqueue: (target: { readonly sessionId: string }, text: string) => {
        if (!busy.has(target.sessionId))
          return service.conversation.send(target as never, text);
        queued.push({ sessionId: target.sessionId, text });
        return true;
      },
      cancel: ({ sessionId }: { readonly sessionId: string }) => {
        cancelled.push(sessionId);
        emit(sessionId, ended("cancelled"));
      },
    },
  } as unknown as ProjectService;

  return {
    service,
    opened,
    forked,
    sent,
    cancelled,
    queued,
    recovered,
    closed,
    unarchived,
    asked,
    busy,
    open,
    models,
    levels,
    items,
    flags,
    forkSupport,
    groups,
    activity,
    setActivity,
    emit,
    readOnly,
    /** Agent 要用工具，应用看到了。 */
    act: (sessionId: string, call: object) => {
      for (const tell of watchers.get(sessionId) ?? [])
        tell({ type: "tool_call", sessionId, ...call } as SessionEvent);
    },
    add,
    /** 会话回了一句，停下。 */
    reply(sessionId: string, text: string, ...more: readonly SessionItem[]) {
      add(sessionId, ...more, replied(text));
      emit(sessionId, ended("completed"));
    },
    /** 应用关掉：开着的会话都没了，订阅也没了。 */
    shutDown() {
      open.clear();
      keys.clear();
      models.clear();
      levels.clear();
      busy.clear();
      listeners.clear();
    },
  };
}
export type FakeProject = ReturnType<typeof fakeProject>;

/** 工作流插件的替身：记下启动和停止，运行的情况由用例给。 */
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
  const stopped: string[] = [];
  const control = {
    startError: "",
    outcome: { text: "", evidence: "", reason: "" } as DelegatedOutcome,
  };
  const delegate: WorkflowDelegation = {
    options,
    start: (request) => {
      started.push(request);
      return control.startError
        ? Promise.reject(new Error(control.startError))
        : Promise.resolve({ runId: `run-${started.length}`, warnings: [] });
    },
    resume: () => Promise.resolve(),
    stop: (runId) => {
      stopped.push(runId);
      return Promise.resolve();
    },
    open: () => {},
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
    stopped,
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

export interface HarnessOptions {
  /** 接着用上一次的数据，模拟重启。 */
  readonly docs?: DocStore;
  readonly fake?: FakeProject;
  readonly sessions?: readonly SessionSearchHit[];
  readonly commits?: readonly GitCommit[];
  /** 工作区里还没提交的文件。 */
  readonly dirty?: readonly string[];
  /** 本机记录里的对话。 */
  readonly turns?: readonly SessionRecordTurn[];
  readonly records?: Pick<SessionRecordsHost, "findQuote" | "toolCalls">;
  /** 磁盘上的文件。 */
  readonly files?: Readonly<Record<string, string>>;
  /** 看板任务关联的会话。 */
  readonly taskSessions?: Readonly<Record<string, readonly string[]>>;
  readonly askTimeoutMs?: number;
  /** 做完要由用户验收。 */
  readonly needsAcceptance?: boolean;
  readonly hasWorkflows?: boolean;
  /** 用户在设置里选的：要不要等同意、审查范围、几次没进展就停。 */
  readonly pace?: Partial<Pace>;
  readonly now?: () => number;
}

export async function createHarness(options: HarnessOptions = {}) {
  const docs = options.docs ?? createMemoryDocs();
  const fake = options.fake ?? fakeProject();
  const project = fake.service;
  const events: { readonly matterId: string; readonly event: WorkEvent }[] = [];
  const handled: (readonly string[])[] = [];
  const searches: SessionSearchRequest[] = [];
  const reads: SessionReadRequest[] = [];
  const ensured: (readonly [string, string, string])[] = [];
  const history = [...(options.sessions ?? [])];
  const files: Record<string, string> = { ...options.files };
  const viewing = createStore<{ readonly sessionId: string | null }>(() => ({
    sessionId: null,
  }));
  const control = {
    isExiting: false,
    isSearchIncomplete: false,
    needsAcceptance: options.needsAcceptance ?? false,
  };
  const matters = createMatterStore({
    docs,
    ...(options.now ? { now: options.now } : {}),
  });
  await matters.load();

  const finder = createSessionFinder({
    search: (request) => {
      searches.push(request);
      const found = history.filter(
        (hit) =>
          (!request.projects || request.projects.includes(hit.project)) &&
          (!request.sessionIds || request.sessionIds.includes(hit.sessionId)) &&
          !request.excluded?.includes(hit.sessionId) &&
          (!request.query ||
            `${hit.title}${hit.snippet ?? ""}`.includes(request.query)),
      );
      const offset = request.offset ?? 0;
      return Promise.resolve({
        total: found.length,
        hits: found.slice(offset, offset + (request.limit ?? 20)),
        isIncomplete: control.isSearchIncomplete,
      });
    },
    project,
    home: () => home,
    projects: () => [{ path: web }, { path: api }],
    matters: () => matters.store.getState().items,
    agent: (id) =>
      id === "gone" ? null : { key: id, name: id === "agent" ? "Agent" : id },
    contextUsage: () => Promise.resolve({ capacity: 200, used: 82 }),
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

  const runner = createWorkRunner({
    matters,
    project,
    workflows,
    agentId: () => "agent",
    blockedReason: finder.blockedReason,
    changesSince: finder.changesSince,
    isViewing: ({ sessionId }) => viewing.getState().sessionId === sessionId,
    watchViewing: (listener) => viewing.subscribe(listener),
    onEvent: (matterId, event) => events.push({ matterId, event }),
    isExiting: () => control.isExiting,
    settleMs: 5,
  });
  const actions = createMatterActions({
    matters,
    runner,
    onHandled: (recordId, outcome, said) =>
      handled.push([recordId, outcome, ...(said ? [said] : [])]),
  });
  const consultant = createConsultant({
    project,
    readTurns: () => Promise.resolve(options.turns ?? []),
    ...(options.askTimeoutMs ? { timeoutMs: options.askTimeoutMs } : {}),
  });
  const mainTarget: ThreadTarget = {
    workspacePath: home,
    agentKey: "agent",
    sessionId: "main-session",
  };
  fake.open.add(mainTarget.sessionId);
  const threadTarget = (threadId: string): ThreadTarget =>
    threadId === mainThread
      ? mainTarget
      : { ...mainTarget, sessionId: `thread-${threadId}` };
  const projects = [
    { path: web, name: "web" },
    { path: api, name: "api" },
  ];
  const runTool = createMatterTools({
    matters,
    actions,
    runner,
    threads: {
      ensure: (id, title, seed) => {
        ensured.push([id, title, seed?.turns[0]?.user ?? ""]);
        return Promise.resolve({ id, title, segments: [], updatedAt: 0 });
      },
      targetOf: (threadId) => threadTarget(threadId),
    },
    finder,
    evidence: createEvidence({
      ...(options.records ? { records: options.records } : {}),
      live: (target) => project.sessions.readLiveSession?.(target),
      readFile: (path) =>
        files[path] === undefined
          ? Promise.reject(new Error("没有这个文件"))
          : Promise.resolve(files[path]),
    }),
    consultant,
    workflows: () => workflows.options.getState(),
    resolveProject: (input) => resolveProject(input),
    taskTitle: () => undefined,
    live: (target) => project.sessions.readLiveSession?.(target),
    ...(options.records
      ? { toolCalls: (request) => options.records!.toolCalls(request) }
      : {}),
    gitStatus: (path) =>
      Promise.resolve({
        repoRoot: path,
        changes: (options.dirty ?? []).map((file) => ({ path: file })),
      } as unknown as GitSnapshot),
    needsAcceptance: () => control.needsAcceptance,
    pace: () => ({
      ...defaultPace,
      ...options.pace,
      inspectGuide: "- 最坏会出什么事",
    }),
    stallLimitOf: () => options.pace?.stallLimit ?? defaultPace.stallLimit,
    seedOf: (_, request) => ({
      from: "主对话",
      at: 0,
      turns: [{ user: request, assistant: "" }],
    }),
    onOpened: () => {},
    ...(options.now ? { now: options.now } : {}),
  });
  const resolveProject = (input: string) =>
    projects.find(
      ({ path, name }) => name === input || pathKey(path) === pathKey(input),
    )?.path ?? null;
  const sessionTools = createSessionTools({
    finder,
    read: (request) => {
      reads.push(request);
      const turns = options.turns ?? [];
      return Promise.resolve(
        request.scopes.map((scope): SessionReading => ({
          scope,
          found: options.turns !== undefined,
          totalTurns: turns.length,
          matchedTurns: turns.length,
          turns,
        })),
      );
    },
    live: (session) => project.sessions.readLiveSession?.(session),
    resolveProject,
    projectName: (path) =>
      projects.find((item) => pathKey(item.path) === pathKey(path))?.name,
    taskSessions: (id) => options.taskSessions?.[id],
    now: () => new Date(2026, 11, 14, 15, 20),
  });
  const askTools = createAskTools({ finder, consultant, matters });
  await runner.start();

  /** 在某段对话里用工具；用户刚说过的话算在这段对话里。 */
  const callerIn = (threadId: string = mainThread): Caller => ({
    threadId,
    target: threadTarget(threadId),
    matterId: threadId === mainThread ? null : threadId,
    turn: { kind: "user", text: "" },
    isUnattended: false,
  });
  const tool = (name: string, args: ToolArgs = {}, threadId?: string) => {
    const caller = callerIn(threadId);
    switch (name) {
      case "session_find":
        return sessionTools.find(args);
      case "session_read":
        return sessionTools.read(args);
      case "session_ask":
        return askTools.ask(args, caller);
      case "session_ask_result":
        return askTools.result(args);
      default:
        return runTool(name, args, caller);
    }
  };
  /** 用户在对话里说一句。 */
  const say = (text: string, threadId: string = mainThread) =>
    fake.add(threadTarget(threadId).sessionId, said(text));

  const only = (): Matter => matters.store.getState().items[0]!;
  const matter = (id?: string): Matter => (id ? matters.get(id)! : only());
  const work = (workId: string, id?: string): Work =>
    matter(id).works.find((item) => item.id === workId)!;

  return {
    ...fake,
    fake,
    docs,
    files,
    control,
    viewing,
    events,
    handled,
    searches,
    reads,
    ensured,
    history,
    matters,
    actions,
    runner,
    finder,
    consultant,
    workflows,
    workflow,
    runTool,
    callerIn,
    tool,
    say,
    matter,
    work,
    /** 用工具记下一件事；works 默认是在 web 里新开一个会话。 */
    async plan(extra: ToolArgs = {}): Promise<Matter> {
      await tool("matter_open", {
        title: "满减",
        goal: "满 300 减 50",
        criteria: ["折后满 300 减 50", "测试全部通过"],
        request: "做个满减",
        works: [{ title: "写满减", task: "实现满减", project: "web" }],
        ...extra,
      });
      return only();
    },
    /** 记下并经用户同意开始。 */
    async begin(extra: ToolArgs = {}): Promise<Matter> {
      await this.plan(extra);
      say("可以，开始吧");
      const id = only().id;
      await tool("matter_start", { id, userSaid: "可以，开始吧" });
      await settle();
      return matters.get(id)!;
    },
    dispose() {
      runner.dispose();
      consultant.dispose();
    },
  };
}
export type Harness = Awaited<ReturnType<typeof createHarness>>;
