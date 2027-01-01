/**
 * 和 Supervisor、和每个 Bot 的对话：各有一段主对话，每个事项各一段。
 *
 * - 每个对话有固定的指向，背后是一段普通会话；切页面、重启之后还是它；
 * - 归谁管就用谁配的 Agent；给它的工具变了，也换一段接着聊；
 * - 换了 Agent、会话打不开、上下文快用满时换一段接着聊，新的一段带上记录和最近说过的话，
 *   前面的仍然能看；Agent 连不上时不换，提示原因，免得悄悄把前面的丢下；
 * - Supervisor 的主对话一直开着；其余的放着不用时关掉，让出 Agent 连接，用到再恢复；
 * - 每个对话有自己的目录：同一目录的会话会共用工具连接，分不清是谁在调用工具。
 */
import { createStore } from "zustand/vanilla";
import { describeUnknownError } from "../../../shared/errors.ts";
import { pluginMessage } from "../../../shared/messageDisplay.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import type {
  SessionRecordsHost,
  SessionRecordTurn,
} from "../../host/types.ts";
import type {
  ProjectService,
  SessionPreamble,
  SessionTarget,
} from "../../project/service.ts";
import type { DocStore } from "../storage/docs.ts";
import { lastReplyOf, userMessagesOf } from "../works/runner.ts";
import { supervisorSource } from "../works/brief.ts";

export const mainThread = "main";
/** 和 Supervisor 或某个 Bot 的主对话，编号就是它自己的编号。 */
export const isLeadThread = (threadId: string) =>
  threadId === mainThread || threadId.startsWith("bot-");
/** 专门用来新建 Bot 的对话。 */
export const isCreateThread = (threadId: string) =>
  threadId.startsWith("new-bot-");
/** 用户第一句话附上的工作说明：这句话仍是用户说的。 */
const rulesSource = "supervisorRules";
const foldLabel = "Supervisor 工作说明";

export type SegmentReason =
  | ""
  /** 换了 Agent。 */
  | "agent"
  /** 上一段打不开了。 */
  | "lost"
  /** 上一段的上下文快用满了。 */
  | "context"
  /** 旧版的对话，工具和说明都换过了。 */
  | "upgrade"
  /** 能用的工具变了。 */
  | "tools"
  /** 用户自己要的新一段。 */
  | "user";

export interface Segment {
  readonly agentId: string;
  readonly agentKey: string;
  readonly sessionId: string;
  readonly at: number;
  readonly reason: SegmentReason;
  /** 说过话。没说过话的打不开时直接换掉，不算换段。 */
  readonly hasTalked?: true;
  /** 只能看，不再接着聊。 */
  readonly isClosed?: true;
  /** 在这个对话的第几个目录里；没写是第一个。 */
  readonly room?: number;
  /** 输入框里选着的模型和推理强度：恢复这一段、换到下一段时照着选。 */
  readonly model?: string;
  readonly thoughtLevel?: string;
}
type Choice = Pick<Segment, "model" | "thoughtLevel">;

/** 建立时带进来的背景：这件事在哪段对话里谈的，当时说过的几轮。 */
export interface ThreadSeed {
  readonly from: string;
  readonly at: number;
  readonly turns: readonly SeedTurn[];
}
export interface SeedTurn {
  readonly user: string;
  /** 开始这一轮的是程序的提示，不是用户说的。 */
  readonly isNotice?: boolean;
  readonly assistant: string;
}

export interface Thread {
  readonly id: string;
  readonly title: string;
  readonly segments: readonly Segment[];
  /** 归哪个 Bot；事项的对话跟着事项走，不写。 */
  readonly owner?: string;
  readonly seed?: ThreadSeed;
  /** 到什么时候为止的变化它已经知道：之后的随用户下一句话告诉它。 */
  readonly toldAt?: number;
  /** 有回复用户还没看。 */
  readonly isUnread?: true;
  /** 当前这段看过的工作说明是哪一版；应用升级、用户改了准则后要重新说一遍。 */
  readonly rules?: string;
  readonly updatedAt: number;
}

export type ThreadTarget = SessionTarget & { readonly sessionId: string };

/** 这一轮为什么开始：用户说的，还是程序叫它来的。 */
export interface TurnTrigger {
  readonly kind: "user" | "work" | "schedule" | "program";
  readonly text: string;
  readonly id?: string;
}

export interface ThreadTurn {
  readonly threadId: string;
  readonly target: ThreadTarget;
  readonly trigger: TurnTrigger;
  readonly startedAt: number;
}

/** 程序说一句之后等多久：一直有动静就让它做，等用户允许的时间不算。 */
export interface TurnLimit {
  /** 这么久没有动静，就当它停住了。 */
  readonly quietMs: number;
  /** 总共最多做这么久，免得来回打转。 */
  readonly totalMs: number;
}

export interface EndedTurn extends ThreadTurn {
  readonly outcome: "completed" | "cancelled" | "failed";
  readonly error: string;
  readonly reply: string;
  readonly endedAt: number;
}

export interface ThreadsState {
  readonly threads: Readonly<Record<string, Thread>>;
  readonly isLoaded: boolean;
  /** 正在打开的。 */
  readonly opening: readonly string[];
  /** 没打开的原因。 */
  readonly errors: Readonly<Record<string, string>>;
  /** 正在回复的。 */
  readonly running: readonly string[];
  /** 回复到一半，停在等用户授权或回答的地方。 */
  readonly asking: readonly string[];
}

/** 两次查看之间隔了这么久以上的，是电脑睡着了。 */
const maxGapMs = 2 * 60_000;
const minutesText = (ms: number) =>
  `${Math.max(1, Math.round(ms / 60_000))} 分钟`;

/** 带进事项对话的背景，说给 Agent 时最多这么长。 */
const seedChars = 4000;

const asError = (cause: unknown) =>
  cause instanceof Error ? cause : new Error(String(cause));
const kind = "thread";
const contextLimit = 85;
const handoverTurns = 8;
const restMs = 30 * 60_000;
/** 上下文占用在一轮结束后才写下来。 */
const usageDelayMs = 1_500;

const segmentText: Readonly<Record<SegmentReason, string>> = {
  "": "",
  agent: "换了 Agent",
  lost: "上一段会话打不开了",
  context: "上一段的内容太长，快放不下了",
  upgrade: "Supervisor 换了新版",
  tools: "能用的工具变了",
  user: "你开了新的一段",
};
export const segmentReason = (reason: SegmentReason) => segmentText[reason];

export function createThreads(deps: {
  readonly docs: DocStore;
  readonly project: Pick<ProjectService, "sessions" | "conversation">;
  readonly records?: Pick<SessionRecordsHost, "read">;
  /** Supervisor 的目录；给出名字时是里面某个对话的目录。 */
  readonly directory: (name?: string) => Promise<string>;
  /** 归谁：Supervisor 或哪个 Bot 的编号。 */
  readonly ownerOf?: (threadId: string) => string;
  readonly agentId: (threadId: string) => string;
  /** 给这个对话的是哪些工具；变了就要换一段。 */
  readonly toolsOf?: (threadId: string) => string;
  readonly agentKeyOf: (agentId: string) => string;
  readonly agentName: (agentId: string) => string;
  readonly contextPercent: (
    segment: Segment,
    home: string,
  ) => Promise<number | null>;
  /** 工作说明；handover 是接着上一段时要带上的内容，hasRecord 时消息里已经写了事项的记录。 */
  readonly preamble: (
    threadId: string,
    handover: string,
    hasRecord: boolean,
  ) => string;
  /** 每轮都附在消息最末尾的约束；对话再长也不会被忘记。 */
  readonly reminder?: (threadId: string) => string;
  /** 工作说明现在是哪一版。 */
  readonly rulesVersion?: (threadId: string) => string;
  /** 这个对话该知道的变化，从 since 起；没有时为空。since 为空是还没说过话。 */
  readonly news: (threadId: string, since: number | undefined) => string;
  readonly scopeOf: (segment: Segment, home: string) => string;
  /** 界面上开着这个对话。 */
  readonly isShown?: (threadId: string) => boolean;
  /** 用户正看着这个对话：开着，应用也在前台。 */
  readonly isWatched?: (threadId: string) => boolean;
  /** 放着多久没用就关掉。 */
  readonly restMs?: number;
  readonly onTurnStarted?: (turn: ThreadTurn) => void;
  readonly onTurnEnded?: (turn: EndedTurn) => void;
  /** 会话里发生的每件事，用来记账。 */
  readonly onEvent?: (
    threadId: string,
    target: ThreadTarget,
    event: SessionEvent,
  ) => void;
  readonly now?: () => number;
}) {
  const { project } = deps;
  const { sessions, conversation } = project;
  const now = deps.now ?? Date.now;
  const store = createStore<ThreadsState>(() => ({
    threads: {},
    isLoaded: false,
    opening: [],
    errors: {},
    running: [],
    asking: [],
  }));
  let home: string | null = null;
  let disposed = false;

  const get = (id: string) => store.getState().threads[id];
  const show = (thread: Thread) =>
    store.setState(({ threads }) => ({
      threads: { ...threads, [thread.id]: thread },
    }));
  async function save(thread: Thread) {
    show(thread);
    await deps.docs.put(kind, [
      { id: thread.id, at: thread.updatedAt, data: thread },
    ]);
  }
  const without = (list: readonly string[], id: string) =>
    list.filter((item) => item !== id);
  const setError = (id: string, error: string) =>
    store.setState(({ errors }) => ({ errors: { ...errors, [id]: error } }));

  const isHome = (path: string) =>
    home !== null && pathKey(path) === pathKey(home);
  const targetOf = (segment: Segment): ThreadTarget => ({
    workspacePath: home!,
    agentKey: segment.agentKey,
    sessionId: segment.sessionId,
  });
  const live = (target: SessionTarget) => sessions.readLiveSession?.(target);

  /** 会话属于哪个对话。 */
  function threadOf(sessionId: string): string | undefined {
    return Object.values(store.getState().threads).find((thread) =>
      thread.segments.some((segment) => segment.sessionId === sessionId),
    )?.id;
  }
  function syncAsking() {
    const asking = Object.values(sessions.activity.getState().entries)
      .filter(({ pending }) => pending > 0)
      .flatMap(({ sessionId }) => threadOf(sessionId) ?? []);
    if (asking.join() !== store.getState().asking.join())
      store.setState({ asking });
  }
  const stopActivity = sessions.activity.subscribe(syncAsking);
  /** 目录名就是对话的编号，换过目录的后面多一个序号；会话还没有编号时靠它认。 */
  const threadOfDirectory = (cwd: string | undefined) => {
    const name = /[\\/]threads[\\/]([^\\/]+)[\\/]?$/.exec(cwd ?? "")?.[1];
    return !name || get(name) ? name : name.replace(/--\d+$/, "");
  };

  // ---- 每一轮 ----

  interface Current {
    trigger: TurnTrigger;
    /** 程序发起的，起因以发起时说的为准。 */
    isExpected: boolean;
    startedAt: number;
  }
  const watched = new Map<
    string,
    { readonly agentKey: string; readonly stop: () => void }
  >();
  const turns = new Map<string, Current>();
  /** 程序说的话会引起下一轮。 */
  const expected = new Map<string, TurnTrigger>();
  const waiters = new Map<string, Set<(turn: EndedTurn) => void>>();

  const lastUserText = (target: SessionTarget) =>
    userMessagesOf(live(target)?.items ?? []).at(-1) ?? "";

  function watch(threadId: string, target: ThreadTarget) {
    const { sessionId, agentKey } = target;
    const watching = watched.get(sessionId);
    if (watching?.agentKey === agentKey) return;
    watching?.stop();
    const stop = sessions.watchTurns(target, (event) => {
      if (event.type === "started") {
        const wanted = expected.get(sessionId);
        const trigger = wanted ?? {
          kind: "user" as const,
          text: lastUserText(target),
        };
        expected.delete(sessionId);
        const startedAt = now();
        turns.set(sessionId, {
          trigger,
          isExpected: wanted !== undefined,
          startedAt,
        });
        store.setState(({ running }) => ({
          running: [...without(running, threadId), threadId],
        }));
        condensed.delete(sessionId);
        markStarted(threadId, sessionId);
        deps.onTurnStarted?.({ threadId, target, trigger, startedAt });
        return;
      }
      const current = turns.get(sessionId);
      turns.delete(sessionId);
      store.setState(({ running }) => ({
        running: without(running, threadId),
      }));
      const ended: EndedTurn = {
        threadId,
        target,
        // 开始时用户的话可能还没写进记录，结束时再读一次。
        trigger: current?.isExpected
          ? current.trigger
          : { kind: "user", text: lastUserText(target) },
        startedAt: current?.startedAt ?? now(),
        endedAt: now(),
        outcome: event.outcome,
        error: event.error ?? "",
        reply: lastReplyOf(live(target)?.items ?? []),
      };
      markEnded(ended);
      rest(threadId);
      setTimeout(() => void checkContext(threadId, sessionId), usageDelayMs);
      for (const resolve of [...(waiters.get(sessionId) ?? [])]) resolve(ended);
      deps.onTurnEnded?.(ended);
    });
    const stopEvents = deps.onEvent
      ? sessions.watchEvents(target, (event) =>
          deps.onEvent?.(threadId, target, event),
        )
      : () => {};
    watched.set(sessionId, {
      agentKey,
      stop: () => {
        stop();
        stopEvents();
      },
    });
  }

  /**
   * 记下它知道到哪了、用户看到哪了。
   * 事项自己的对话里，变化多半是它这一轮做的；主对话在回复时，别处可能也在变。
   * 后台来核对的那几轮不算新回复：要用户处理的由事项自己提醒。
   */
  function markEnded({
    threadId,
    target,
    startedAt,
    endedAt,
    trigger,
    reply,
    outcome,
  }: EndedTurn) {
    const thread = get(threadId);
    if (!thread) return;
    const isLead = isLeadThread(threadId);
    const toldAt = isLead ? startedAt : endedAt;
    const isNew =
      (reply !== "" || outcome === "failed") &&
      (isLead || trigger.kind === "user") &&
      !deps.isWatched?.(threadId);
    void save({
      ...withChoice(thread, target.sessionId),
      toldAt,
      ...(isNew ? { isUnread: true as const } : {}),
    }).catch(() => {});
  }

  /** 用户看到了。 */
  function markRead(threadId: string) {
    const thread = get(threadId);
    if (!thread?.isUnread) return;
    void save({ ...thread, isUnread: undefined }).catch(() => {});
  }

  /** 说过话了，工作说明也跟着这句话送到了。 */
  function markStarted(threadId: string, sessionId: string) {
    const thread = get(threadId);
    if (!thread) return;
    const rules = deps.rulesVersion?.(threadId);
    const hasTalked = thread.segments.find(
      (segment) => segment.sessionId === sessionId,
    )?.hasTalked;
    void save({
      ...withChoice(thread, sessionId, { hasTalked: true }),
      ...(rules === undefined ? {} : { rules }),
      updatedAt: hasTalked ? thread.updatedAt : now(),
    }).catch(() => {});
  }

  // ---- 模型和推理强度：在输入框里选，和项目会话一样 ----

  /** 这一段的输入框里选着什么；会话没开着时是上次记下的。 */
  function choiceOf(segment: Segment): Choice {
    const state = live(targetOf(segment));
    return {
      model: state?.chosenModelId ?? segment.model,
      thoughtLevel: state?.thoughtLevel ?? segment.thoughtLevel,
    };
  }
  const withChoice = (
    thread: Thread,
    sessionId: string,
    extra: Partial<Segment> = {},
  ): Thread => ({
    ...thread,
    segments: thread.segments.map((segment) =>
      segment.sessionId === sessionId
        ? { ...segment, ...choiceOf(segment), ...extra }
        : segment,
    ),
  });
  /** 照着选上；Agent 没有的不选，用它默认的。 */
  function choose(target: ThreadTarget, { model, thoughtLevel }: Choice) {
    if (model) conversation.switchModel(target, model);
    if (thoughtLevel) conversation.switchThoughtLevel(target, thoughtLevel);
    return target;
  }

  // ---- 被 Agent 压缩过 ----

  const levels = new Map<string, number>();
  /** 压缩后还没重新说过人设和底线的。 */
  const condensed = new Set<string>();
  /** 没有哪个协议事件说明压缩过；上下文占用忽然少了一大截就是。 */
  async function checkContext(threadId: string, sessionId: string) {
    const segment = get(threadId)?.segments.at(-1);
    if (disposed || !home || segment?.sessionId !== sessionId) return;
    const percent = await deps.contextPercent(segment, home).catch(() => null);
    if (percent === null) return;
    const before = levels.get(sessionId) ?? 0;
    levels.set(sessionId, percent);
    if (before - percent >= 20) condensed.add(sessionId);
  }

  // ---- 不用时关掉 ----

  const resting = new Map<string, ReturnType<typeof setTimeout>>();
  function rest(threadId: string) {
    if (threadId === mainThread || disposed) return;
    clearTimeout(resting.get(threadId));
    resting.set(
      threadId,
      setTimeout(() => {
        resting.delete(threadId);
        const thread = get(threadId);
        const last = thread?.segments.at(-1);
        const target = last && home ? targetOf(last) : undefined;
        const state = target && live(target);
        if (!thread || !target || !state) return;
        const { opening, asking } = store.getState();
        if (
          state.isAgentRunning ||
          opening.includes(threadId) ||
          asking.includes(threadId) ||
          deps.isShown?.(threadId)
        )
          return rest(threadId);
        void save(withChoice(thread, target.sessionId)).catch(() => {});
        void sessions.closePluginSession?.(target).catch(() => {});
      }, deps.restMs ?? restMs),
    );
  }

  // ---- 打开 ----

  /** 新的一段第一句话要带上的：上一段最近说过的话。 */
  const handovers = new Map<string, string>();

  const turnLine = ({ user, assistant, isNotice }: SeedTurn) =>
    [
      user && `${isNotice ? "程序提示" : "用户"}：${user}`,
      assistant && `你：${assistant}`,
    ]
      .filter(Boolean)
      .join("\n");

  async function recentTalk(segment: Segment): Promise<string> {
    if (!deps.records || !home) return "";
    const [reading] = await deps.records
      .read({
        scopes: [deps.scopeOf(segment, home)],
        recentTurns: handoverTurns,
        maxChars: 900,
      })
      .catch(() => []);
    return (reading?.turns ?? [])
      .slice(-handoverTurns)
      .map(turnLine)
      .join("\n\n");
  }

  function seedText({ from, turns }: ThreadSeed): string {
    const talk = turns.map(turnLine).join("\n\n");
    return `这件事是在${from}里谈的，当时说过：\n${talk.length > seedChars ? `……${talk.slice(-seedChars)}` : talk}`;
  }

  async function handoverOf(thread: Thread): Promise<string> {
    const previous = [...thread.segments]
      .slice(0, -1)
      .reverse()
      .find(({ hasTalked }) => hasTalked);
    if (!previous) return thread.seed ? seedText(thread.seed) : "";
    const talk = await recentTalk(previous);
    return [
      `这个对话接着上一段（${segmentText[thread.segments.at(-1)?.reason ?? ""] || "换了一段"}），用户看到的是同一个对话，不用重新介绍自己。`,
      talk && `最近说过的：\n${talk}`,
      `更早的内容用 session_read 读会话 ${previous.sessionId}。`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /** 归它的主对话在前，用来跟着选模型。 */
  const leadSegments = (threadId: string) =>
    [...new Set([mainThread, deps.ownerOf?.(threadId) ?? mainThread])].flatMap(
      (id) => get(id)?.segments ?? [],
    );

  /** 新开的一段：接着用这个对话在同一个 Agent 里选过的模型，没选过的跟归它的主对话一样。 */
  function segmentOf(
    thread: Thread,
    opened: ThreadTarget,
    agentId: string,
    reason: SegmentReason,
    room: number,
  ): Segment {
    const choice = [...leadSegments(thread.id), ...thread.segments]
      .filter((segment) => segment.agentId === agentId)
      .map(choiceOf)
      .filter(({ model }) => model)
      .at(-1);
    if (choice) choose(opened, choice);
    return {
      agentId,
      agentKey: opened.agentKey,
      sessionId: opened.sessionId,
      at: now(),
      reason,
      ...(room > 1 ? { room } : {}),
      ...choice,
    };
  }

  /** 这次打开应用以来，每个目录里的会话领到的是哪些工具。 */
  const given = new Map<string, string>();
  /**
   * 用哪个目录：有的 Agent 按目录留着工具连接，领过的工具换不掉，
   * 所以工具变了要换一个目录，开新的一段。
   */
  function roomOf({ id, segments }: Thread) {
    const room = segments.at(-1)?.room ?? 1;
    const nameOf = (count: number) => (count > 1 ? `${id}--${count}` : id);
    const tools = deps.toolsOf?.(id) ?? "";
    const isRetooled = (given.get(nameOf(room)) ?? tools) !== tools;
    const next = isRetooled ? room + 1 : room;
    return {
      room: next,
      isRetooled,
      name: nameOf(next),
      /** 打开了，这个目录就一直是这些工具。 */
      keep: () => void given.set(nameOf(next), tools),
    };
  }

  /** 应用查到 Agent 程序在哪之后，同一个 Agent 的标识会变；会话按打开时的那个找。 */
  function keepKey(
    threadId: string,
    segment: Segment,
    agentKey: string,
  ): ThreadTarget {
    const thread = get(threadId);
    if (thread && agentKey !== segment.agentKey)
      void save({
        ...thread,
        segments: thread.segments.map((one) =>
          one.sessionId === segment.sessionId ? { ...one, agentKey } : one,
        ),
      }).catch(() => {});
    return targetOf({ ...segment, agentKey });
  }

  async function connect(thread: Thread): Promise<ThreadTarget> {
    home ??= await deps.directory();
    const { room, isRetooled, name, keep } = roomOf(thread);
    const cwd = await deps.directory(name);
    const last = thread.segments.at(-1);
    const agentId = deps.agentId(thread.id);
    let reason: SegmentReason = "";
    let failure: unknown;
    if (last) {
      const target = targetOf(last);
      const state = live(target);
      if (state?.isAgentRunning) return target;
      if (last.isClosed) reason = "upgrade";
      else if (last.agentId !== agentId) reason = "agent";
      else if (isRetooled) reason = "tools";
      else if (
        last.hasTalked &&
        ((await deps.contextPercent(last, home).catch(() => null)) ?? 0) >=
          contextLimit
      )
        reason = "context";
      else {
        if (state && !state.connectionFailure && !state.agentCrashed)
          return target;
        try {
          if (state) {
            await sessions.recoverSession(target);
            return target;
          }
          const opened = await sessions.openPluginSession({
            workspacePath: home,
            cwd,
            agentId,
            resumeSessionId: last.sessionId,
          });
          if (opened.sessionId !== last.sessionId)
            throw new Error("恢复出来的不是原来的会话");
          keep();
          return choose(keepKey(thread.id, last, opened.agentKey), last);
        } catch (cause) {
          failure = cause;
          reason = "lost";
        }
      }
    }
    let opened: SessionTarget;
    try {
      opened = await sessions.openPluginSession({
        workspacePath: home,
        cwd,
        agentId,
        title: thread.title,
      });
    } catch (cause) {
      // 新的也开不了，说明是 Agent 连不上：留在原来那段，好了再接着聊。
      throw asError(failure ?? cause);
    }
    const { sessionId } = opened;
    if (!sessionId) throw asError(failure ?? new Error("没有建立对话"));
    keep();
    const talked = thread.segments.filter(({ hasTalked }) => hasTalked);
    const segment = segmentOf(
      thread,
      { ...opened, sessionId },
      agentId,
      talked.length ? reason : "",
      room,
    );
    await save({ ...thread, updatedAt: now(), segments: [...talked, segment] });
    return targetOf(segment);
  }

  /** 现在就接着、不用再连的那一段；没接上、该换一段的为空。 */
  function ready(threadId: string): ThreadTarget | undefined {
    const thread = get(threadId);
    const last = thread?.segments.at(-1);
    if (!thread || !last || !home || pending.has(threadId)) return undefined;
    if (last.isClosed || last.agentId !== deps.agentId(threadId))
      return undefined;
    const target = targetOf(last);
    const state = live(target);
    return state &&
      !state.connectionFailure &&
      !state.agentCrashed &&
      !roomOf(thread).isRetooled
      ? target
      : undefined;
  }

  const pending = new Map<string, Promise<ThreadTarget>>();
  /** 打开一个对话的当前一段；已经开着时直接返回。 */
  function open(threadId: string): Promise<ThreadTarget> {
    const running = pending.get(threadId);
    if (running) return running;
    const task = (async () => {
      const thread = get(threadId);
      if (!thread) throw new Error("没有这个对话");
      store.setState(({ opening }) => ({
        opening: [...without(opening, threadId), threadId],
      }));
      try {
        const target = await connect(thread);
        watch(threadId, target);
        await prepare(threadId, target);
        setError(threadId, "");
        rest(threadId);
        return target;
      } catch (cause) {
        setError(threadId, describeUnknownError(cause));
        throw cause;
      } finally {
        store.setState(({ opening }) => ({
          opening: without(opening, threadId),
        }));
      }
    })();
    pending.set(threadId, task);
    void task
      .catch(() => {})
      .finally(() => {
        if (pending.get(threadId) === task) pending.delete(threadId);
      });
    return task;
  }

  const isFresh = (target: SessionTarget) =>
    !(live(target)?.items ?? []).some((item) => item.kind === "user");
  /** 压缩掉了，或后来换了一版：下一句话重新带上工作说明。 */
  const needsRules = (threadId: string, sessionId: string) =>
    condensed.has(sessionId) ||
    get(threadId)?.rules !== deps.rulesVersion?.(threadId);

  /** 还没说过话的一段，先备好要带上的内容：第一句话发出时来不及现读。 */
  async function prepare(threadId: string, target: ThreadTarget) {
    const thread = get(threadId);
    if (!thread || !isFresh(target) || handovers.has(target.sessionId)) return;
    handovers.set(target.sessionId, await handoverOf(thread));
  }

  const newsOf = (threadId: string) =>
    deps.news(threadId, get(threadId)?.toldAt);
  const preambleOf = (threadId: string, sessionId: string, hasRecord = false) =>
    [
      deps.preamble(threadId, handovers.get(sessionId) ?? "", hasRecord),
      // 事项的对话，说明里已经写了它现在的记录。
      isLeadThread(threadId) || isCreateThread(threadId)
        ? newsOf(threadId)
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

  const preamble = (
    target: SessionTarget,
    isFirst: boolean,
  ): SessionPreamble | undefined => {
    if (!isHome(target.workspacePath) || !target.sessionId) return undefined;
    const threadId = threadOf(target.sessionId);
    if (!threadId) return undefined;
    const isWhole = isFirst || needsRules(threadId, target.sessionId);
    const folded = [
      isWhole ? preambleOf(threadId, target.sessionId) : newsOf(threadId),
      deps.reminder?.(threadId),
    ]
      .filter(Boolean)
      .join("\n\n");
    return folded
      ? {
          source: rulesSource,
          // 变化是说给它听的，用户在首页和进展里看，不摆在自己说的话下面。
          foldLabel: isWhole ? foldLabel : "",
          folded,
        }
      : undefined;
  };

  /** 建一个对话；已经有了就用原来的。 */
  async function ensure(
    id: string,
    title: string,
    seed?: ThreadSeed,
    owner?: string,
  ): Promise<Thread> {
    const existing = get(id);
    if (existing) return existing;
    const thread: Thread = {
      id,
      title,
      segments: [],
      ...(owner && owner !== mainThread ? { owner } : {}),
      ...(seed?.turns.length ? { seed } : {}),
      updatedAt: now(),
    };
    await save(thread);
    return thread;
  }

  /** 丢开现在这段，下次打开时开新的一段。 */
  async function renew(threadId: string): Promise<void> {
    const thread = get(threadId);
    const last = thread?.segments.at(-1);
    if (!thread || !last?.hasTalked) return;
    if (live(targetOf(last))?.isAgentRunning)
      throw new Error("它还在回复，停下后再开新的一段");
    home ??= await deps.directory();
    const agentId = deps.agentId(threadId);
    const { room, name, keep } = roomOf(thread);
    const opened = await sessions.openPluginSession({
      workspacePath: home,
      cwd: await deps.directory(name),
      agentId,
      title: thread.title,
    });
    const { sessionId } = opened;
    if (!sessionId) throw new Error("没有建立对话");
    keep();
    const segment = segmentOf(
      thread,
      { ...opened, sessionId },
      agentId,
      "user",
      room,
    );
    await save({
      ...thread,
      updatedAt: now(),
      segments: [...thread.segments, segment],
    });
  }

  /** 程序替用户叫它来看：用户看到一行，其余收起。 */
  async function say(
    threadId: string,
    message: {
      readonly visible: string;
      readonly folded: string;
      readonly trigger: TurnTrigger;
    },
  ): Promise<ThreadTarget> {
    const target = await open(threadId);
    // 用户正在说话、它还在回复时，等这一轮结束。
    await whenIdle(target);
    const { text, display } = pluginMessage({
      source: supervisorSource,
      visible: message.visible,
      // 说给它听的，界面上不显示。
      foldLabel: "",
      folded: [
        message.folded,
        isFresh(target) || needsRules(threadId, target.sessionId)
          ? preambleOf(
              threadId,
              target.sessionId,
              message.trigger.kind === "work",
            )
          : "",
        deps.reminder?.(threadId),
      ]
        .filter(Boolean)
        .join("\n\n"),
      isNotice: message.trigger.kind !== "user",
    });
    expected.set(target.sessionId, message.trigger);
    if (!conversation.send(target, text, undefined, { display })) {
      expected.delete(target.sessionId);
      throw new Error("消息没有发出");
    }
    return target;
  }

  /** 不用它把这一轮说完了：停下。用户正在和它说话时不打断。 */
  function hush(threadId: string) {
    const target = currentOf(threadId);
    if (!target || !live(target)?.isAgentRunning) return;
    if (turns.get(target.sessionId)?.trigger.kind !== "user")
      conversation.cancel(target);
  }

  /** 用户在界面上点出来的一句话，等于他自己在对话里说；它还在回复时排着，看得到、撤得掉。 */
  async function tell(threadId: string, text: string): Promise<void> {
    const target = await open(threadId);
    if (!conversation.enqueue(target, text)) throw new Error("消息没有发出");
  }

  /** 等到这一轮结束；没等到时是原因。 */
  const nextTurn = (
    threadId: string,
    target: ThreadTarget,
    { quietMs, totalMs }: TurnLimit,
  ) => {
    let cancel = () => {};
    const ended = new Promise<EndedTurn | string>((resolve) => {
      const set = waiters.get(target.sessionId) ?? new Set();
      waiters.set(target.sessionId, set);
      const settle = (turn: EndedTurn | string) => {
        clearInterval(timer);
        stopEvents();
        set.delete(settle);
        resolve(turn);
      };
      const spent = { quiet: 0, total: 0 };
      let last = Date.now();
      const timer = setInterval(
        () => {
          // 电脑睡着的那一长段不算。
          const passed = Math.min(Date.now() - last, maxGapMs);
          last = Date.now();
          if (store.getState().asking.includes(threadId)) {
            spent.quiet = 0;
            return;
          }
          spent.quiet += passed;
          spent.total += passed;
          if (spent.quiet >= quietMs)
            settle(`${minutesText(quietMs)}没有动静，已经停下`);
          else if (spent.total >= totalMs)
            settle(`${minutesText(totalMs)}还没有做完，已经停下`);
        },
        Math.min(5000, quietMs / 4, totalMs / 4),
      );
      const stopEvents = sessions.watchEvents(target, () => {
        spent.quiet = 0;
      });
      cancel = () => settle("");
      set.add(settle);
    });
    return { ended, cancel };
  };

  /** 说一句并等它这一轮结束；停住了、做得太久，就让它停下。 */
  async function ask(
    threadId: string,
    message: Parameters<typeof say>[1],
    limit: TurnLimit,
    onOpened?: (target: ThreadTarget) => Promise<void> | void,
  ): Promise<EndedTurn> {
    const target = await open(threadId);
    await onOpened?.(target);
    await whenIdle(target);
    const { ended, cancel } = nextTurn(threadId, target, limit);
    try {
      await say(threadId, message);
    } catch (cause) {
      cancel();
      throw cause;
    }
    const turn = await ended;
    if (typeof turn !== "string") return turn;
    if (!disposed) conversation.cancel(target);
    throw new Error(turn);
  }

  function whenIdle(target: ThreadTarget): Promise<void> {
    if (!live(target)?.isAgentRunning) return Promise.resolve();
    return new Promise((resolve) => {
      const stop = sessions.watchTurns(target, (event) => {
        if (event.type !== "ended") return;
        setTimeout(() => {
          if (live(target)?.isAgentRunning) return;
          stop();
          resolve();
        }, 500);
      });
    });
  }

  /** 前面几段的内容，只读；当前一段由会话界面显示。 */
  async function transcript(
    segment: Segment,
  ): Promise<readonly SessionRecordTurn[]> {
    home ??= await deps.directory();
    if (!deps.records) return [];
    const [reading] = await deps.records.read({
      scopes: [deps.scopeOf(segment, home)],
      recentTurns: 80,
      maxChars: 6000,
    });
    return reading?.turns ?? [];
  }

  /** 当前一段的会话；还没建立时为空。 */
  function currentOf(threadId: string): ThreadTarget | undefined {
    const last = get(threadId)?.segments.at(-1);
    return last && home ? targetOf(last) : undefined;
  }

  /** 用户在这段对话里说过的话，旧的在前。 */
  const userMessages = (target: SessionTarget): readonly string[] =>
    userMessagesOf(live(target)?.items ?? []);

  /** 收进一段以前的对话。 */
  async function adopt(
    id: string,
    title: string,
    segment: Segment,
  ): Promise<void> {
    if (!get(id))
      await save({ id, title, segments: [segment], updatedAt: segment.at });
  }

  return {
    store,
    /** 是不是它自己的工作目录。 */
    isHome,
    get,
    adopt,
    async load() {
      const { docs } = await deps.docs.list({ kind });
      const threads = Object.fromEntries(
        docs.flatMap(({ id, data }) =>
          typeof data === "object" && data !== null && "segments" in data
            ? [[id, data as Thread]]
            : [],
        ),
      );
      store.setState({ threads, isLoaded: true });
      home ??= await deps.directory().catch(() => null);
      if (!home) return;
      for (const thread of Object.values(threads)) {
        const last = thread.segments.at(-1);
        // 关掉又打开设置时会话可能还开着。
        if (last && live(targetOf(last))) watch(thread.id, targetOf(last));
      }
    },
    ensure,
    open,
    ready,
    renew,
    say,
    tell,
    ask,
    hush,
    preamble,
    threadOf,
    threadOfDirectory,
    transcript,
    userMessages,
    markRead,
    currentTurn: (sessionId: string) => turns.get(sessionId),
    targetOf: currentOf,
    isRunning: (threadId: string) =>
      store.getState().running.includes(threadId),
    dispose: () => {
      disposed = true;
      stopActivity();
      for (const timer of resting.values()) clearTimeout(timer);
      resting.clear();
      for (const { stop } of watched.values()) stop();
      watched.clear();
    },
  };
}

export type Threads = ReturnType<typeof createThreads>;
