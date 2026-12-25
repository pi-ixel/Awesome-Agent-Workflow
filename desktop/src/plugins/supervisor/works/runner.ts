/**
 * 执行会话：开会话、交代、转达、停下，把会话里发生的事告诉事项。
 *
 * - 一个事项可以有几个执行会话；同一个项目同时只有一个在改，其余排队；
 * - 用户优先：会话还在回复，或用户正看着它时，要说的话先放着，等它停下、用户离开再发；
 *   用户又说了话，放着的就作废，由 Supervisor 重新想；
 * - 用户停下的会话不再推进，直到用户说接着做；
 * - 收了工的会话仍然看着：用户又在里面说了话，就重新算在做，等着验收的先撤下；
 * - 这里只看会话停没停、出没出错，做得对不对由 Supervisor 判断。
 */
import { describeUnknownError } from "../../../shared/errors.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import {
  userWordsOf,
  type LiveSessionSnapshot,
  type ProjectService,
  type SessionTurnEvent,
} from "../../project/service.ts";
import {
  holdsWorkspace,
  isOpen,
  isReady,
  sameProject,
  sameSession,
  type Matter,
  type Outbox,
  type SessionRef,
  type Waiting,
  type Work,
  type WorkSession,
} from "../matters/model.ts";
import { traced, withWork, type MatterStore } from "../matters/store.ts";
import type { WorkflowSource } from "../workflows/source.ts";
import {
  briefMessage,
  sayMessage,
  supervisorSource,
  workflowBrief,
  type Outgoing,
} from "./brief.ts";

type SessionItem = LiveSessionSnapshot["items"][number];

/** 执行会话里发生的、要 Supervisor 看一眼的事。 */
export interface WorkEvent {
  readonly workId: string;
  readonly kind: "stopped" | "failed" | "interrupted";
  /** 用户这期间在会话里说的话。 */
  readonly userSaid: readonly string[];
  /** 用户说了新的话，原来要说的没有发。 */
  readonly dropped?: string;
  /** 本来在等用户验收，他又在会话里说了话，验收先撤下了。 */
  readonly isReviewWithdrawn?: true;
}

export interface RunnerDeps {
  readonly matters: MatterStore;
  readonly project: Pick<ProjectService, "sessions" | "conversation">;
  readonly workflows?: Pick<WorkflowSource, "current" | "subscribe">;
  /** 新会话用哪个 Agent。 */
  readonly agentId: () => string;
  /** 会话现在不能用的原因。 */
  readonly blockedReason?: (
    session: SessionRef,
    options: { readonly isFork: boolean; readonly startingFor: string },
  ) => string;
  /** 旧会话停下之后项目里的变化。 */
  readonly changesSince?: (session: SessionRef) => Promise<string>;
  /** 用户正看着这个会话。 */
  readonly isViewing: (session: WorkSession) => boolean;
  readonly watchViewing: (listener: () => void) => () => void;
  readonly onEvent: (matterId: string, event: WorkEvent) => void;
  /** 会话关联上了。 */
  readonly onLinked?: (matter: Matter, session: WorkSession) => void;
  readonly isExiting?: () => boolean;
  /** 停下多久没有接着开始才算停下：排队的话、连续的几轮不拆开算。 */
  readonly settleMs?: number;
}

const replyLimit = 4000;
const idleTimeoutMs = 20 * 60_000;
/** 连续推进几次没有新的标准做到，就停下找用户。 */
export const maxPushes = 3;

const clip = (text: string, limit: number) => {
  const chars = [...text.trim()];
  // 结论多在末尾，留尾巴多一些。
  return chars.length > limit
    ? `${chars.slice(0, Math.floor(limit / 3)).join("")}\n……\n${chars.slice(-Math.floor((limit * 2) / 3)).join("")}`
    : chars.join("");
};

const wordsIn = (items: readonly SessionItem[], since: number) =>
  items.flatMap((item) => {
    if (item.kind !== "user" || item.display?.source === supervisorSource)
      return [];
    const at = Date.parse(item.createdAt);
    if (since && Number.isFinite(at) && at <= since) return [];
    const words = userWordsOf(item.display?.visible || item.text);
    return words.own || words.quoted.length ? [words] : [];
  });

/** 用户自己写的话；应用替 Supervisor 发的、他引用别人的都不算。 */
export const userMessagesOf = (
  items: readonly SessionItem[],
  since = 0,
): readonly string[] =>
  wordsIn(items, since).map(({ own }) => own || "（只引用了一段，没有写别的）");

const quotedLimit = 300;
/** 同样这些话，写明他引用的是哪段，给 Supervisor 看懂用；引用的不能当成他说的。 */
const readableMessagesOf = (items: readonly SessionItem[], since: number) =>
  wordsIn(items, since).map(({ own, quoted }) =>
    [
      ...quoted.map(
        (text) => `（引用的原文，不是他说的：「${clip(text, quotedLimit)}」）`,
      ),
      own,
    ]
      .filter(Boolean)
      .join("\n"),
  );

/** 用户在执行会话里说过的话记进经过，会话关掉以后仍然查得到。 */
const saidPrefix = "在会话里说：";
export const saidInWork = (matter: Matter, workId: string, since = 0) =>
  matter.trace
    .filter(
      (entry) =>
        entry.by === "user" &&
        entry.workId === workId &&
        entry.at > since &&
        entry.text.startsWith(saidPrefix),
    )
    .map(({ text }) => text.slice(saidPrefix.length));

/** 这一轮最后的回复。 */
export function lastReplyOf(items: readonly SessionItem[]): string {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === "user") return "";
    if (item.kind === "assistant" && item.text.trim()) return item.text.trim();
  }
  return "";
}

const keyOf = (matterId: string, workId: string) => `${matterId}/${workId}`;

export function createWorkRunner(deps: RunnerDeps) {
  const { matters, project } = deps;
  const { sessions, conversation } = project;
  const settleMs = deps.settleMs ?? 1500;
  let disposed = false;
  let isStarted = false;

  const workOf = (matterId: string, workId: string) =>
    matters.get(matterId)?.works.find(({ id }) => id === workId);
  const live = (session: WorkSession) => sessions.readLiveSession?.(session);
  const isRunning = (session: WorkSession) =>
    live(session)?.isAgentRunning ?? false;

  const patch = (
    matterId: string,
    workId: string,
    change: Partial<Work> | ((work: Work) => Partial<Work>),
    text?: {
      readonly by: "session" | "system" | "supervisor" | "user";
      readonly text: string;
    },
  ) =>
    matters.note(matterId, (matter) => {
      const next = withWork(matter, workId, change);
      return text ? traced(next, { at: matters.now(), workId, ...text }) : next;
    });

  // ---- 看着会话 ----

  interface Watched {
    readonly session: WorkSession;
    readonly stop: () => void;
    timer?: ReturnType<typeof setTimeout>;
    /** 是程序让它停的，不算用户停下。 */
    isStopping?: boolean;
    /** 收了工又被叫起来：原来在等的事。结果不是用户说了话，就当没发生过。 */
    reopened?: { readonly waiting: Waiting | undefined };
  }
  const watched = new Map<string, Watched>();

  function watch(matterId: string, workId: string, session: WorkSession) {
    const key = keyOf(matterId, workId);
    const existing = watched.get(key);
    if (existing && sameSession(existing.session, session)) return existing;
    existing?.stop();
    const entry: Watched = {
      session,
      stop: () => {
        clearTimeout(entry.timer);
        stopTurns();
        watched.delete(key);
      },
    };
    const stopTurns = sessions.watchTurns(session, (event) => {
      clearTimeout(entry.timer);
      if (event.type === "started") {
        void onStarted(matterId, workId, entry);
        return;
      }
      entry.timer = setTimeout(() => {
        if (disposed || isRunning(session)) return;
        const isOwnStop = entry.isStopping === true;
        entry.isStopping = false;
        void onEnded(matterId, workId, entry, event, isOwnStop);
      }, settleMs);
    });
    watched.set(key, entry);
    return entry;
  }

  /** 收了工的会话动起来，算谁的：正在用它做别的就不算；几项都用过它的，算最后收工的那项。 */
  const isLatestUse = (matterId: string, workId: string) => {
    const work = workOf(matterId, workId);
    const { session } = work ?? {};
    if (!work || !session) return false;
    return matters.store
      .getState()
      .items.filter(isOpen)
      .flatMap(({ works }) => works)
      .filter(
        (other) =>
          other !== work &&
          other.session &&
          sameSession(other.session, session),
      )
      .every(
        (other) =>
          other.status === "closed" &&
          (other.endedAt ?? 0) <= (work.endedAt ?? 0),
      );
  };

  const onStarted = (matterId: string, workId: string, entry: Watched) =>
    matters.note(matterId, (matter) => {
      const work = matter.works.find(({ id }) => id === workId);
      if (!work || work.status === "running") return null;
      if (work.status === "closed") {
        if (!isLatestUse(matterId, workId)) return null;
        const { waiting } = matter;
        entry.reopened = { waiting };
        const isReview = waiting?.kind === "review";
        return {
          ...withWork(matter, workId, { status: "running" }),
          ...(isReview
            ? { waiting: undefined, answeredRecordId: waiting.recordId }
            : {}),
        };
      }
      // 用户自己在停下的会话里接着说了，就是接着做。
      const isResumed =
        matter.waiting?.workId === workId &&
        (matter.waiting.kind === "stopped" ||
          matter.waiting.kind === "session");
      return {
        ...withWork(matter, workId, { status: "running", note: "" }),
        ...(isResumed ? { waiting: undefined } : {}),
      };
    });

  async function onEnded(
    matterId: string,
    workId: string,
    entry: Watched,
    event: Extract<SessionTurnEvent, { type: "ended" }>,
    isOwnStop: boolean,
  ) {
    const { session, reopened } = entry;
    delete entry.reopened;
    await matters.settled();
    const work = workOf(matterId, workId);
    if (!work || work.status === "closed" || deps.isExiting?.()) return;
    const items = live(session)?.items ?? [];
    const userSaid = userMessagesOf(items, work.seenAt);
    const reply = clip(lastReplyOf(items), replyLimit);
    if (reopened && !userSaid.length) {
      await matters.note(matterId, (matter) => ({
        ...withWork(matter, workId, { status: "closed" }),
        waiting: matter.waiting ?? reopened.waiting,
      }));
      void pump();
      return;
    }
    const seen = { seenAt: matters.now(), endedAt: matters.now() };
    const said = userSaid.map((text) => ({
      at: matters.now(),
      by: "user" as const,
      workId,
      text: `${saidPrefix}${text}`,
    }));
    const withSaid = (matter: Matter): Matter => ({
      ...matter,
      trace: [...matter.trace, ...said],
    });

    if (event.outcome === "cancelled" && !isOwnStop) {
      await matters.note(matterId, (matter) => ({
        ...traced(
          withSaid(
            withWork(matter, workId, {
              ...seen,
              reply,
              status: "stopped",
              outbox: undefined,
            }),
          ),
          { at: matters.now(), by: "user", workId, text: "停下了会话" },
        ),
        waiting: {
          kind: "stopped",
          text: `「${work.title}」停下了。要接着做，在这里说一声，或直接在会话里说。`,
          workId,
          at: matters.now(),
        },
      }));
      void pump();
      return;
    }

    const isFailed = event.outcome === "failed";
    const outbox = work.outbox;
    const isDropped = outbox !== undefined && userSaid.length > 0;
    await matters.note(matterId, (matter) =>
      withSaid(
        withWork(matter, workId, (current) => ({
          ...seen,
          reply,
          status: isFailed ? "failed" : "idle",
          note: isFailed ? (event.error ?? "没有说明原因") : "",
          ...(isDropped ? { outbox: undefined } : {}),
          ...(userSaid.length ? { pushes: 0 } : {}),
          startedAt: current.startedAt,
        })),
      ),
    );
    // 停下时有话要说：直接接着说；用户正看着就等他离开。
    if (outbox && !isDropped && !isFailed) {
      await flush(matterId, workId);
      return;
    }
    if (isOwnStop && !userSaid.length) return;
    deps.onEvent(matterId, {
      workId,
      kind: isFailed ? "failed" : "stopped",
      userSaid: readableMessagesOf(items, work.seenAt),
      ...(isDropped ? { dropped: outbox.text } : {}),
      ...(reopened?.waiting?.kind === "review"
        ? { isReviewWithdrawn: true as const }
        : {}),
    });
    void pump();
  }

  /** 一项停在等用户的地方，请他去看。 */
  const askFor = (work: Work): Waiting => ({
    kind: "session",
    text: work.run
      ? `工作流「${work.workflow?.name ?? work.title}」在等你：${work.note}`
      : `「${work.title}」的会话在等你授权或回答`,
    workId: work.id,
    at: matters.now(),
  });
  /** 前一件处理完了，还有别的会话停着等他：接着请，不让它干等。 */
  function askNext() {
    for (const matter of matters.store.getState().items) {
      if (!isOpen(matter) || matter.waiting) continue;
      if (matter.works.some(({ status }) => status === "waiting"))
        void matters.note(matter.id, (current) => {
          const next = current.works.find(({ status }) => status === "waiting");
          return !isOpen(current) || current.waiting || !next
            ? null
            : { ...current, waiting: askFor(next) };
        });
    }
  }

  /** 会话停在等授权或回答的地方：直接请用户去看，处理完自己接着走。 */
  function syncWaiting() {
    const entries = Object.values(sessions.activity.getState().entries);
    for (const matter of matters.store.getState().items) {
      if (!isOpen(matter)) continue;
      for (const work of matter.works) {
        const { session } = work;
        if (!session) continue;
        const status = entries.find(
          (entry) =>
            entry.sessionId === session.sessionId &&
            entry.agentKey === session.agentKey,
        )?.status;
        if (status === "waiting" && work.status === "running")
          void matters.note(matter.id, (current) => ({
            ...withWork(current, work.id, { status: "waiting" }),
            // 已经在等用户决定别的事时，不盖掉它。
            waiting: current.waiting ?? askFor(work),
          }));
        else if (status !== "waiting" && work.status === "waiting" && !work.run)
          void matters.note(matter.id, (current) => ({
            ...withWork(current, work.id, {
              status: isRunning(session) ? "running" : "idle",
            }),
            waiting:
              current.waiting?.kind === "session" &&
              current.waiting.workId === work.id
                ? undefined
                : current.waiting,
          }));
      }
    }
  }

  // ---- 工作流 ----

  const syncingRuns = new Set<string>();
  async function syncRun(matter: Matter, work: Work) {
    const flow = deps.workflows?.current();
    const status = work.run && flow?.statusOf(work.run.runId);
    if (!flow || !work.run || !status) return;
    const key = keyOf(matter.id, work.id);
    if (syncingRuns.has(key)) return;
    syncingRuns.add(key);
    try {
      const note = [status.step, status.label].filter(Boolean).join("：");
      if (status.kind === "running" || status.kind === "stopping") {
        if (work.status !== "running" || work.note !== note)
          await matters.note(matter.id, (current) => ({
            ...withWork(current, work.id, { status: "running", note }),
            waiting:
              current.waiting?.workId === work.id &&
              ["session", "stopped"].includes(current.waiting.kind)
                ? undefined
                : current.waiting,
          }));
        return;
      }
      if (status.kind === "waiting") {
        if (work.status !== "waiting")
          await matters.note(matter.id, (current) => ({
            ...withWork(current, work.id, { status: "waiting", note }),
            waiting: current.waiting ?? askFor({ ...work, note }),
          }));
        return;
      }
      if (work.status !== "running" && work.status !== "waiting") return;
      if (status.kind === "stopped") {
        await matters.note(matter.id, (current) => ({
          ...withWork(current, work.id, { status: "stopped", note }),
          waiting: {
            kind: "stopped",
            text: `工作流「${work.workflow?.name ?? work.title}」停下了。要接着跑，在这里说一声。`,
            workId: work.id,
            at: matters.now(),
          },
        }));
        void pump();
        return;
      }
      const outcome = await flow
        .outcome(work.run.runId)
        .catch(() => ({ text: "", evidence: "", reason: "" }));
      const isFailed = status.kind !== "completed";
      await matters.note(matter.id, (current) => ({
        ...withWork(current, work.id, {
          status: isFailed ? "failed" : "idle",
          note: isFailed ? outcome.reason || note || "运行没有做完" : "",
          reply: clip(
            [outcome.text, outcome.evidence].filter(Boolean).join("\n\n"),
            replyLimit,
          ),
          endedAt: matters.now(),
        }),
        waiting:
          current.waiting?.kind === "session" &&
          current.waiting.workId === work.id
            ? undefined
            : current.waiting,
      }));
      deps.onEvent(matter.id, {
        workId: work.id,
        kind: isFailed ? "failed" : "stopped",
        userSaid: [],
      });
      void pump();
    } finally {
      syncingRuns.delete(key);
    }
  }
  function syncRuns() {
    for (const matter of matters.store.getState().items)
      if (isOpen(matter))
        for (const work of matter.works)
          if (work.run && work.status !== "closed") void syncRun(matter, work);
  }

  // ---- 开始 ----

  /** 正在新开会话的项目：会话还没有编号时据此认出它。 */
  const opening = new Map<string, number>();
  function markOpening(path: string): () => void {
    const key = pathKey(path);
    opening.set(key, (opening.get(key) ?? 0) + 1);
    let isDone = false;
    return () => {
      if (isDone) return;
      isDone = true;
      const left = (opening.get(key) ?? 1) - 1;
      if (left) opening.set(key, left);
      else opening.delete(key);
    };
  }

  /** 等会话这一轮结束；用户正在里面说话时不插进去。 */
  function whenIdle(session: WorkSession): Promise<void> {
    if (!isRunning(session)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        reject(new Error("会话一直在忙，没有等到它停下"));
      }, idleTimeoutMs);
      const stop = sessions.watchTurns(session, (event) => {
        if (event.type !== "ended") return;
        setTimeout(() => {
          if (isRunning(session)) return;
          clearTimeout(timer);
          stop();
          resolve();
        }, settleMs);
      });
    });
  }

  function send(session: WorkSession, message: Outgoing) {
    if (
      !conversation.send(session, message.text, undefined, {
        display: message.display,
      })
    )
      throw new Error("会话没有接收这条消息");
  }

  async function openSession(matter: Matter, work: Work): Promise<WorkSession> {
    const reused =
      work.session ?? (work.how === "continue" ? work.from : undefined);
    const stopOpening = markOpening(reused?.workspacePath ?? work.project);
    try {
      if (!work.session && work.how !== "new" && work.from) {
        const blocked = deps.blockedReason?.(work.from, {
          isFork: work.how === "fork",
          startingFor: matter.id,
        });
        if (blocked) throw new Error(blocked);
      }
      if (!work.session && work.how === "fork") {
        if (!work.from || !sessions.forkPluginSession)
          throw new Error("这个会话不能分出新会话");
        const target = await sessions.forkPluginSession({
          workspacePath: work.from.workspacePath,
          agentId: work.from.agentId,
          sessionId: work.from.sessionId,
          title: work.title,
          isWanted: () => workOf(matter.id, work.id)?.status === "running",
        });
        if (!target.sessionId) throw new Error("会话没有建立");
        return {
          workspacePath: target.workspacePath,
          agentKey: target.agentKey,
          agentId: work.from.agentId,
          sessionId: target.sessionId,
          title: work.title,
        };
      }
      const opened = work.session && live(work.session);
      if (work.session && (opened?.connectionFailure || opened?.agentCrashed))
        await sessions.recoverSession(work.session);
      const agentId = reused?.agentId ?? deps.agentId();
      const target = await sessions.openPluginSession({
        workspacePath: reused?.workspacePath ?? work.project,
        agentId,
        ...(reused
          ? { resumeSessionId: reused.sessionId }
          : { title: work.title }),
      });
      if (!target.sessionId) throw new Error("会话没有建立");
      return {
        workspacePath: target.workspacePath,
        agentKey: target.agentKey,
        agentId,
        sessionId: target.sessionId,
        title: reused?.title ?? work.title,
      };
    } finally {
      stopOpening();
    }
  }

  /** 会话关联到这一项；先记下再说话，说不出去时也找得到会话。 */
  async function link(matterId: string, workId: string, session: WorkSession) {
    const matter = await matters.note(matterId, (current) =>
      withWork(current, workId, { session }),
    );
    watch(matterId, workId, session);
    if (matter) deps.onLinked?.(matter, session);
  }

  const launching = new Set<string>();
  async function launch(matterId: string, workId: string) {
    const key = keyOf(matterId, workId);
    if (launching.has(key)) return;
    launching.add(key);
    try {
      const matter = await matters.note(matterId, (current) => {
        const work = current.works.find(({ id }) => id === workId);
        if (!work || !["planned", "queued"].includes(work.status)) return null;
        return traced(
          withWork(current, workId, {
            status: "running",
            note: "",
            startedAt: matters.now(),
            seenAt: matters.now(),
          }),
          {
            at: matters.now(),
            by: "system",
            workId,
            text: `「${work.title}」开始`,
          },
        );
      });
      const work = matter?.works.find(({ id }) => id === workId);
      if (!matter || work?.status !== "running") return;
      if (work.how === "workflow") {
        const flow = deps.workflows?.current();
        if (!flow || !work.workflow) throw new Error("工作流现在不能用");
        const { runId } = await flow.start({
          project: work.project,
          workflowId: work.workflow.id,
          entry: work.workflow.entry,
          title: work.title,
          text: workflowBrief(matter, work),
        });
        await patch(matterId, workId, {
          run: { project: work.project, runId },
          isSent: true,
        });
        syncRuns();
        return;
      }
      // 要在打开之前看：打开之后会话的最后活动时间就变了。
      const changes =
        work.from && !work.session
          ? await (deps.changesSince?.(work.from) ?? Promise.resolve("")).catch(
              () => "",
            )
          : "";
      const session = await openSession(matter, work);
      await link(matterId, workId, session);
      if (work.how === "continue")
        await Promise.resolve(
          sessions.unarchiveSession(
            session.workspacePath,
            session.sessionId,
            session.agentKey,
          ),
        );
      await whenIdle(session);
      await sessions.pluginSessionReady(session);
      const latest = matters.get(matterId);
      const ready = workOf(matterId, workId);
      if (!latest || !isOpen(latest) || ready?.status !== "running") return;
      send(session, briefMessage(latest, ready, changes));
      await patch(matterId, workId, { isSent: true, seenAt: matters.now() });
    } catch (cause) {
      const reason = describeUnknownError(cause);
      if (disposed || workOf(matterId, workId)?.status !== "running") return;
      await patch(
        matterId,
        workId,
        { status: "failed", note: reason },
        { by: "system", text: `没能开始：${reason}` },
      );
      deps.onEvent(matterId, { workId, kind: "failed", userSaid: [] });
    } finally {
      launching.delete(key);
    }
  }

  let pumping: Promise<void> = Promise.resolve();
  /** 开始能开始的：前面几项做完了，同一个项目里没有别的会话在改。 */
  const pump = (): Promise<void> => {
    pumping = pumping.then(runPump).catch(() => undefined);
    return pumping;
  };
  async function runPump() {
    if (disposed || !isStarted || deps.isExiting?.()) return;
    await matters.settled();
    const items = matters.store.getState().items;
    const busy = items
      .filter(isOpen)
      .flatMap(({ works }) => works)
      .filter(holdsWorkspace)
      .map(({ project: path }) => path);
    // 先建的事项先开始。
    for (const matter of [...items].sort((a, b) => a.createdAt - b.createdAt)) {
      if (!isOpen(matter) || !matter.approved) continue;
      for (const work of matter.works) {
        if (work.status !== "planned" && work.status !== "queued") continue;
        if (!isReady(matter, work)) continue;
        if (
          !work.isReadOnly &&
          busy.some((path) => sameProject(path, work.project))
        ) {
          if (work.status !== "queued")
            await patch(matter.id, work.id, { status: "queued" });
          continue;
        }
        if (!work.isReadOnly) busy.push(work.project);
        void launch(matter.id, work.id);
      }
    }
  }

  // ---- 说话 ----

  /** 发出放着的话。发不了（还在忙、用户又在看）时留着。 */
  async function flush(
    matterId: string,
    workId: string,
    isForced = false,
  ): Promise<boolean> {
    const matter = matters.get(matterId);
    const work = workOf(matterId, workId);
    if (!matter || !work?.outbox || !work.session) return false;
    const { session, outbox } = work;
    if (isRunning(session)) return false;
    if (!isForced && deps.isViewing(session)) {
      if (outbox.reason !== "viewing")
        await patch(matterId, workId, {
          outbox: { ...outbox, reason: "viewing" },
        });
      return false;
    }
    await patch(matterId, workId, { outbox: undefined });
    try {
      await deliver(matter, work, session, outbox.text);
      return true;
    } catch (cause) {
      await patch(matterId, workId, {
        status: "failed",
        note: `没有发出：${describeUnknownError(cause)}`,
      });
      deps.onEvent(matterId, { workId, kind: "failed", userSaid: [] });
      return false;
    }
  }

  async function deliver(
    matter: Matter,
    work: Work,
    known: WorkSession,
    text: string,
  ) {
    let session = known;
    const state = live(session);
    if (!state || state.connectionFailure || state.agentCrashed) {
      session = await openSession(matter, work);
      await link(matter.id, work.id, session);
    }
    await whenIdle(session);
    await sessions.pluginSessionReady(session);
    const latest = matters.get(matter.id) ?? matter;
    // 上次没能把交代发出去的，这次一起发。
    if (work.isSent) send(session, sayMessage(latest, text));
    else {
      const brief = briefMessage(latest, work);
      send(session, { ...brief, text: `${brief.text}\n\n补充：${text}` });
    }
    await matters.note(matter.id, (current) => ({
      ...traced(
        withWork(current, work.id, {
          status: "running",
          isSent: true,
          note: "",
          seenAt: matters.now(),
          startedAt: matters.now(),
        }),
        {
          at: matters.now(),
          by: "supervisor",
          workId: work.id,
          text: `对会话说：${text}`,
        },
      ),
      waiting:
        current.waiting?.workId === work.id || current.waiting?.kind === "limit"
          ? undefined
          : current.waiting,
    }));
  }

  /**
   * 对执行会话说一句。会话还在忙或用户正看着它时先放着，返回原因。
   * isUrgent：它正在做 Supervisor 交代的事时，先停下再说。
   * 会话还没打开过的，话补进交代里；上次没打开成的重新开始。
   */
  async function say(
    matterId: string,
    workId: string,
    text: string,
    isUrgent = false,
  ): Promise<Outbox["reason"] | "planned" | null> {
    const matter = matters.get(matterId);
    const work = workOf(matterId, workId);
    if (!matter || !work) throw new Error("没有这个执行会话");
    const { session } = work;
    if (work.run)
      throw new Error(
        "这一项由工作流在做，不能直接说话。要改要求，请用户在运行里处理",
      );
    if (!session) {
      await matters.change(matterId, (current) =>
        withWork(current, workId, (item) => ({
          status: item.status === "queued" ? "queued" : "planned",
          note: "",
          task: `${item.task}\n\n补充：${text}`,
          pushes: item.status === "failed" ? item.pushes + 1 : item.pushes,
        })),
      );
      void pump();
      return "planned";
    }
    const hold = async (reason: Outbox["reason"]) => {
      await matters.change(matterId, (current) =>
        withWork(current, workId, (item) => ({
          outbox: {
            // 放着的话合成一条，不丢前面的。
            text: item.outbox ? `${item.outbox.text}\n\n${text}` : text,
            reason,
            at: matters.now(),
          },
          pushes: item.pushes + 1,
        })),
      );
      return reason;
    };
    if (isRunning(session)) {
      await hold("busy");
      const isUserTurn =
        userMessagesOf(live(session)?.items ?? [], work.seenAt).length > 0;
      if (isUrgent && !isUserTurn && !deps.isViewing(session)) {
        const entry = watched.get(keyOf(matterId, workId));
        if (entry) entry.isStopping = true;
        conversation.cancel(session);
        return null;
      }
      return "busy";
    }
    if (deps.isViewing(session)) return hold("viewing");
    // 停下和读到用户的话之间有一小会儿：用户刚说的话还没看过，先看再说。
    await patch(matterId, workId, ({ pushes }) => ({ pushes: pushes + 1 }));
    await deliver(matter, work, session, text);
    return null;
  }

  async function dropOutbox(matterId: string, workId: string) {
    await patch(
      matterId,
      workId,
      { outbox: undefined },
      { by: "user", text: "没让 Supervisor 的话发出去" },
    );
  }

  /** 停下一项；由谁停的决定之后还推不推进。 */
  async function stop(
    matterId: string,
    workId: string,
    by: "user" | "supervisor",
    reason = "",
  ) {
    const work = workOf(matterId, workId);
    if (!work) throw new Error("没有这个执行会话");
    const isActive = work.status === "running" || work.status === "waiting";
    if (by === "supervisor" && !isActive && !work.isSent) {
      // 还没开始过的，就是不做它了。
      const waiting = matters
        .get(matterId)!
        .works.filter(
          (item) => item.after.includes(workId) && item.status !== "closed",
        );
      if (waiting.length)
        throw new Error(
          `「${waiting.map(({ title }) => title).join("」「")}」在等它。换一个会话来做，用 work_add 并在 replaces 写 ${workId}；都不做了，先停掉等它的`,
        );
      await patch(
        matterId,
        workId,
        { status: "closed", note: reason || "不做了" },
        {
          by,
          text: `不做「${work.title}」了${reason ? `：${reason}` : ""}`,
        },
      );
      void pump();
      return;
    }
    if (isActive && work.run)
      await deps.workflows?.current()?.stop(work.run.runId);
    else if (isActive && work.session && isRunning(work.session)) {
      const entry = watched.get(keyOf(matterId, workId));
      if (entry) entry.isStopping = true;
      conversation.cancel(work.session);
    }
    await patch(
      matterId,
      workId,
      {
        status: by === "user" ? "stopped" : work.isSent ? "idle" : "stopped",
        outbox: undefined,
        ...(reason ? { note: reason } : {}),
      },
      { by, text: `停下「${work.title}」${reason ? `：${reason}` : ""}` },
    );
    void pump();
  }

  /** 这一项做完了，等着它的可以开始。 */
  async function close(matterId: string, workId: string, summary: string) {
    const work = workOf(matterId, workId);
    if (!work) throw new Error("没有这个执行会话");
    if (work.status === "running" || work.status === "waiting")
      throw new Error("会话还在做，停下后再说做完了");
    await matters.change(matterId, (matter) =>
      traced(
        withWork(matter, workId, {
          status: "closed",
          note: summary,
          outbox: undefined,
        }),
        {
          at: matters.now(),
          by: "supervisor",
          workId,
          text: `「${work.title}」做完了：${summary}`,
        },
      ),
    );
    void pump();
  }

  // ---- 跟着事项变化 ----

  function sync() {
    const wanted = new Set<string>();
    for (const matter of matters.store.getState().items) {
      if (!isOpen(matter)) continue;
      for (const work of matter.works) {
        if (!work.session) continue;
        wanted.add(keyOf(matter.id, work.id));
        watch(matter.id, work.id, work.session);
      }
    }
    for (const [key, entry] of [...watched]) if (!wanted.has(key)) entry.stop();
  }

  /** 用户离开了正看着的会话：放着的话发出去。 */
  function onViewingChanged() {
    for (const matter of matters.store.getState().items)
      if (isOpen(matter))
        for (const work of matter.works)
          if (
            work.outbox?.reason === "viewing" &&
            work.session &&
            !deps.isViewing(work.session)
          )
            void flush(matter.id, work.id);
  }

  const stops: (() => void)[] = [];

  /** 事项读出来之后开始看着；应用关过的话，当时在跑的都断了。 */
  async function start() {
    if (isStarted || disposed) return;
    isStarted = true;
    for (const matter of matters.store.getState().items) {
      if (!isOpen(matter)) continue;
      for (const work of matter.works) {
        if (
          work.run ||
          (work.status !== "running" && work.status !== "waiting")
        )
          continue;
        // 设置里关掉又打开时，会话并没有停。
        if (work.session && isRunning(work.session)) continue;
        await patch(
          matter.id,
          work.id,
          {
            status: work.isSent ? "idle" : "planned",
            note: work.isSent ? "应用关闭时还没做完" : "",
            outbox: undefined,
          },
          { by: "system", text: `应用关闭时「${work.title}」还没做完` },
        );
        await matters.note(matter.id, (current) =>
          current.waiting?.kind === "session" &&
          current.waiting.workId === work.id
            ? { ...current, waiting: undefined }
            : null,
        );
        if (work.isSent)
          deps.onEvent(matter.id, {
            workId: work.id,
            kind: "interrupted",
            userSaid: [],
            ...(work.outbox ? { dropped: work.outbox.text } : {}),
          });
      }
    }
    sync();
    syncRuns();
    stops.push(
      matters.store.subscribe((next, previous) => {
        if (next.items === previous.items) return;
        sync();
        askNext();
      }),
      sessions.activity.subscribe(syncWaiting),
      deps.watchViewing(onViewingChanged),
      deps.workflows?.subscribe(syncRuns) ?? (() => {}),
    );
    void pump();
  }

  /** 这个会话由事项派出（正在新开时 sessionId 为空）。 */
  function isDispatched(session: {
    readonly workspacePath: string;
    readonly sessionId: string | null;
  }): boolean {
    if (session.sessionId === null)
      return opening.has(pathKey(session.workspacePath));
    const { sessionId } = session;
    return matters.store
      .getState()
      .items.some(
        (matter) =>
          isOpen(matter) &&
          matter.works.some(
            (work) =>
              work.status !== "closed" &&
              work.session !== undefined &&
              sameSession(work.session, { ...session, sessionId }),
          ),
      );
  }

  return {
    start,
    pump,
    say,
    sendNow: (matterId: string, workId: string) =>
      flush(matterId, workId, true),
    dropOutbox,
    stop,
    close,
    isDispatched,
    dispose: () => {
      disposed = true;
      stops.forEach((stopOne) => stopOne());
      for (const entry of [...watched.values()]) entry.stop();
    },
  };
}

export type WorkRunner = ReturnType<typeof createWorkRunner>;
