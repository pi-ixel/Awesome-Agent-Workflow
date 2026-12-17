/**
 * 跟进项的派发、排队和状态跟踪。人在界面上的操作和 Supervisor 的工具都走这里。
 *
 * - start / resume / retry 由人点；Supervisor 的工具只能建立和修改建议，
 *   用户交代时说了直接开始的，整理好就替他开始，记在跟进项上；
 * - 先保存、建立会话并关联，再发送内容；发送失败保留会话，重试不新建；
 * - 安排了旧会话时打开它接着做，或从它分出新会话，先告诉它这期间的变化；
 *   打不开、分不出来就回到等人确认，不自动新建；
 * - 会话开始、停下、等人处理都由程序记到跟进项上；开了主动跟进时先等 Supervisor
 *   看一眼，它在人确认过的目标内让会话接着做、替人回答或结束，或交给人；
 *   替人回答和结束都记成决定，人可以撤回或纠正；
 * - 安排了工作流时启动一次运行，之后跟着这次运行走，暂停和继续对应它的停止和继续；
 * - 项目空出来后，按排队先后自动开始下一条。
 */
import { pathKey } from "../../../shared/panelPaths.ts";
import {
  pluginMessage,
  type MessageDisplay,
} from "../../../shared/messageDisplay.ts";
import type {
  LiveSessionSnapshot,
  ProjectService,
  SessionTurnEvent,
} from "../../project/service.ts";
import type { DelegatedRun } from "../../workflow/types.ts";
import type { WorkflowSource } from "../workflows/source.ts";
import {
  canReply,
  isStarted,
  manualOrigin,
  maxRounds,
  planText,
  resultText,
  samePlan,
  sameProject,
  sameSession,
  type ArrangedSession,
  type ArrangedWorkflow,
  type Decision,
  type FollowUp,
  type FollowUpSession,
  type FollowUpStore,
  type LookReason,
  type Reference,
  type TraceEntry,
  type TraceKind,
} from "./state.ts";

export interface FollowUpDraft {
  readonly title: string;
  readonly goal?: string;
  readonly criteria?: string;
  readonly project?: string | null;
  readonly reason?: string;
  readonly origin?: string;
  readonly taskId?: string | null;
  readonly arrangement?: ArrangedSession | null;
  /** 用工作流做；与 arrangement 只能有一个。 */
  readonly workflow?: ArrangedWorkflow | null;
  readonly references?: readonly Reference[];
}

export type FollowUpPatch = Partial<
  Pick<FollowUp, "title" | "goal" | "criteria" | "project" | "reason">
> & {
  /** 用哪个旧会话；null 改成新建，也不再用工作流。 */
  readonly arrangement?: ArrangedSession | null;
  /** 改成用工作流做。 */
  readonly workflow?: ArrangedWorkflow;
  readonly references?: readonly Reference[];
};

export interface FollowUpEngineDeps {
  readonly followUps: FollowUpStore;
  readonly project: Pick<
    ProjectService,
    "projects" | "sessions" | "conversation"
  >;
  /** 新派发的会话用哪个 Agent。 */
  readonly agentId: () => string;
  /** 现在不能接着用这个会话的原因；能用时为空。 */
  readonly blockedReason?: (
    session: ArrangedSession,
    id: string,
    canWait?: boolean,
  ) => string;
  /** 会话停下之后项目里的变化，没有变化时为空。 */
  readonly changesSince?: (session: ArrangedSession) => Promise<string>;
  /** 可用的工作流；没有时不能安排工作流。 */
  readonly workflows?: Pick<
    WorkflowSource,
    "options" | "current" | "subscribe"
  >;
  /** 应用正在退出：会话被收掉不算人停下的，留给下次启动时标为中断。 */
  readonly isExiting: () => boolean;
  /** 会话已建立：关联到待办。 */
  readonly onLinked?: (
    item: FollowUp,
    session: FollowUpSession,
  ) => Promise<void>;
  /** 交给工作流了，没有一个会话可以关联。 */
  readonly onRunStarted?: (item: FollowUp) => Promise<void>;
  /** 完成了（人验收或 Supervisor 结束）：处理关联的待办。 */
  readonly onCompleted?: (item: FollowUp) => Promise<void>;
  /** 人撤回了 Supervisor 的结束：关联的待办回到进行中。 */
  readonly onReopened?: (item: FollowUp) => Promise<void>;
  /** 人撤回或纠正了 Supervisor 的一个决定。 */
  readonly onRevisited?: (
    decision: Decision,
    outcome: NonNullable<Decision["outcome"]>,
  ) => void;
  /** 人处理了 Supervisor 交来的事；recordId 是账本里交给人的那次决定。 */
  readonly onHandled?: (recordId: string, outcome: HandledOutcome) => void;
  /** 要人看一眼：停下等验收，或出错。 */
  readonly onNeedsUser?: (item: FollowUp) => void;
  /** 先让 Supervisor 看一眼，而不是直接叫人。 */
  readonly wantsLook?: (item: FollowUp) => boolean;
  /** 运行中的会话多久没有动静，就让 Supervisor 看一眼。 */
  readonly stallMs?: number;
  /** 会话停下后多久没有接着跑，才算真的停了（引导会先停再接着发）。 */
  readonly settleMs?: number;
}

const noteLimit = 500;
const replyPreviewLimit = 300;
const idleTimeoutMs = 10_000;

function clip(value: string, limit: number): string {
  const trimmed = value.trim();
  const chars = [...trimmed];
  return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : trimmed;
}

const clockText = (at: number) =>
  new Date(at).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** 跟进项上按纯文字显示，去掉代码和加粗的标记。 */
const plain = (text: string) =>
  text.replace(/`/g, "").replace(/\*\*(.+?)\*\*/g, "$1");

const reportGuide =
  "这件事由 Supervisor 跟进。用户不看会话，靠你的汇报了解情况：弄清现状后，先用 follow_up_report 汇报一句打算怎么做（kind 为 progress），之后每完成一个阶段再汇报一句；做完或做不下去时，用它汇报结果和证据（kind 为 result），例如跑了哪些测试、结果如何；结果用一句话说做成了什么，证据用一两句话写依据，两边不重复，也不逐个列出改了哪些代码；和要求不一样或需要用户留意的，写在结果里。需要用户决定或补充才能继续时，用一两句话把问题和选项汇报清楚（kind 为 question），然后停下等回复；只问用户才能定的，命名、写法之类自己定，写在结果里。目标里提到的东西在项目里找不到时，不要去项目外面翻找，直接汇报缺什么。没有这个工具时，在最后一条回复开头说明结果。";

const arrangementGuide = ({ isFork, title }: ArrangedSession) =>
  isFork
    ? `你是从会话「${title}」分出来的，带着它到那时为止的内容；原会话保持原样，它没做完的事不归你。这是交给你的一件新的事，以这次的目标和完成标准为准。`
    : "这是交给你的一件新的事，沿用你在这个会话里已经了解的背景。之前的目标不再继续，以这次的目标和完成标准为准。";

const referencesGuide = (references: readonly Reference[] = []) =>
  references.length
    ? [
        "下面是从别的会话问来的参考，说的是当时的情况，动手前先核对：",
        ...references.map(
          ({ session, source, at, question, answer }) =>
            `- 来自会话「${session.title}」${source === "record" ? "的记录" : ""}（${new Date(at).toLocaleString("zh-CN", { hour12: false })} 问的）\n  问：${question}\n  答：${answer.replace(/\n/g, "\n  ")}`,
        ),
      ].join("\n")
    : "";

const requirementText = (item: FollowUp) =>
  [
    item.title,
    item.goal !== item.title ? item.goal : "",
    item.criteria
      ? `完成标准：${item.criteria.includes("\n") ? "\n" : ""}${item.criteria}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

/** 内容里只给人看得懂的目标和标准，给 Agent 的汇报说明收起来。 */
function dispatchMessage(
  item: FollowUp,
  changes = "",
): {
  readonly text: string;
  readonly display: MessageDisplay;
} {
  return pluginMessage({
    source: "supervisor",
    foldLabel: `${[changes && "这期间的变化", item.references?.length && "参考"]
      .filter(Boolean)
      .map((name) => `${name}、`)
      .join("")}汇报说明`,
    visible: requirementText(item),
    folded: [
      item.arrangement && arrangementGuide(item.arrangement),
      changes,
      referencesGuide(item.references),
      reportGuide,
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
}

const continueMessage = pluginMessage({
  source: "supervisor",
  foldLabel: "汇报说明",
  visible: "继续完成刚才的工作",
  folded: `刚才的执行中断了。先看已经做到哪一步，再接着做。\n\n${reportGuide}`,
});

interface Nudge {
  readonly text: string;
  readonly by: "supervisor" | "user";
}

const nudgeMessage = ({ text, by }: Nudge) =>
  pluginMessage({
    source: "supervisor",
    foldLabel: "汇报说明",
    visible: text,
    folded: `${
      by === "user"
        ? "这是用户在跟进项上写给你的，和原来的目标不一致时以这条为准。"
        : "这条由 Supervisor 发出，目标和完成标准不变。"
    }做完后汇报整件事的结果，不只写这次补的。\n\n${reportGuide}`,
  });

/** 人处理过了：Supervisor 重新跟进，次数从头算。 */
const handedBack = { isTakenOver: undefined, rounds: undefined } as const;

const marked = (
  decisions: readonly Decision[] = [],
  id: string,
  outcome: NonNullable<Decision["outcome"]>,
) =>
  decisions.map((other) => (other.id === id ? { ...other, outcome } : other));

/** 人怎么处理 Supervisor 交来的事：直接通过、照它拟的回答发出、另有安排。 */
export type HandledOutcome = "accepted" | "followed" | "overridden";

export function createFollowUpEngine(deps: FollowUpEngineDeps) {
  const { followUps, project } = deps;
  const { store, now, get } = followUps;
  const settleMs = deps.settleMs ?? 1500;
  const stallMs = deps.stallMs ?? 20 * 60_000;
  let disposed = false;
  let sequence = 0;
  /** 正在建立会话或发送内容的派发；暂停、放弃后作废。 */
  const launches = new Map<string, object>();
  /** 下一次「开始一轮」是程序发的消息引起的。 */
  const expecting = new Set<string>();
  /** 内容还没发出：会话里此刻的动静不是这件事的。 */
  const preparing = new Set<string>();
  const settling = new Map<string, ReturnType<typeof setTimeout>>();
  /** 要发给会话的话，发出去为止。 */
  const nudges = new Map<string, Nudge>();
  /** 会话最近一次有动静的时间，以及这之后判断过几次“还在等”。 */
  const pulses = new Map<string, { at: number; waits: number }>();

  const entry = (
    kind: TraceKind,
    text: string,
    isIntervention = false,
  ): TraceEntry => ({
    at: now(),
    kind,
    text,
    ...(isIntervention ? { isIntervention: true } : {}),
  });

  /** 改一条跟进项；update 返回 null 表示这次不用改。 */
  const onItem =
    (
      id: string,
      update: (
        item: FollowUp,
        items: readonly FollowUp[],
      ) => readonly [Partial<FollowUp>, ...TraceEntry[]] | null,
    ) =>
    (items: readonly FollowUp[]) => {
      const item = items.find((other) => other.id === id);
      const next = item && update(item, items);
      if (!next) return items;
      const [patch, ...trace] = next;
      // 状态一变，等着看的和之前的建议就过时了。
      const outdated =
        "status" in patch
          ? {
              pendingLook: undefined,
              advice: undefined,
              suggestedReply: undefined,
              adviceCategory: undefined,
              adviceRecord: undefined,
            }
          : {};
      return items.map((other) =>
        other === item
          ? {
              ...item,
              ...outdated,
              ...patch,
              trace: [...item.trace, ...trace],
            }
          : other,
      );
    };

  const runOf = (item: FollowUp | undefined): DelegatedRun | undefined =>
    item?.run && deps.workflows?.current()?.statusOf(item.run.runId);

  const live = (session: FollowUpSession): LiveSessionSnapshot | undefined =>
    project.sessions.readLiveSession?.(session);

  // ---- 占用与排队 ----

  function sessionTitle(path: string, sessionId: string): string {
    const listed = Object.entries(
      project.sessions.catalog.getState().sessionsByPath,
    ).find(([key]) => pathKey(key) === pathKey(path))?.[1];
    return (
      listed?.find((session) => session.id === sessionId)?.title || "其他会话"
    );
  }

  /** 正占着这个项目的工作：没结束且没被人暂停的跟进项，或正在运行的会话。 */
  function blockerOf(
    item: FollowUp,
    items: readonly FollowUp[] = store.getState().items,
  ): { readonly title: string; readonly id?: string } | undefined {
    const holder = items.find(
      (other) =>
        other.id !== item.id &&
        sameProject(other.project, item.project) &&
        (other.status === "running" ||
          other.status === "attention" ||
          other.status === "review" ||
          (other.status === "paused" && other.isInterrupted === true)),
    );
    if (holder) return { title: holder.title, id: holder.id };
    const own = runOf(item)?.sessionIds;
    const busy = Object.values(
      project.sessions.activity.getState().entries,
    ).find(
      (session) =>
        (session.status === "running" || session.status === "waiting") &&
        !session.isEphemeral &&
        !own?.includes(session.sessionId) &&
        sameProject(session.project, item.project) &&
        !(
          item.session?.sessionId === session.sessionId &&
          (session.agentKey === undefined ||
            session.agentKey === item.session.agentKey)
        ),
    );
    return busy && { title: sessionTitle(busy.project, busy.sessionId) };
  }

  /** 轮到它了就运行，否则排队。 */
  function admit(
    item: FollowUp,
    items: readonly FollowUp[],
    isImmediate: boolean,
    why: string,
  ): readonly [Partial<FollowUp>, TraceEntry] {
    const ahead = isImmediate ? undefined : blockerOf(item, items);
    if (ahead)
      return [
        {
          status: "queued",
          isAsking: undefined,
          isInterrupted: undefined,
          attention: undefined,
          queuedAt: now(),
        },
        entry("system", `同项目的「${ahead.title}」还在进行，开始排队`),
      ];
    return [
      {
        status: "running",
        isAsking: undefined,
        isInterrupted: undefined,
        isStuck: undefined,
        attention: undefined,
        queuedAt: undefined,
        result: undefined,
        startedAt: now(),
        // 停下再继续时，之前的进展还有用；出错的原因则已过时。
        note: !isStarted(item)
          ? item.workflow
            ? "正在启动工作流"
            : item.arrangement
              ? item.arrangement.isFork
                ? "正在分出会话"
                : "正在打开会话"
              : "正在启动会话"
          : item.status === "paused"
            ? item.note
            : "",
      },
      entry(
        "system",
        `${why}，${item.run ? "工作流接着跑" : item.session ? "在原会话继续" : planText(item)}`,
      ),
    ];
  }

  const nextQueued = () =>
    [...store.getState().items]
      .filter((item) => item.status === "queued" && !blockerOf(item))
      .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))[0];

  let pumping = false;
  /** 项目空出来后自动开始排队的；存不下就停，等下一次变化再试。 */
  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      for (;;) {
        if (disposed || deps.isExiting()) return;
        const next = nextQueued();
        if (!next) return;
        await followUps.change(
          onItem(next.id, (item, items) =>
            item.status === "queued" && !blockerOf(item, items)
              ? admit(item, items, false, "前面的工作已结束，自动开始")
              : null,
          ),
        );
        if (get(next.id)?.status === "running") void launch(next.id);
      }
    } catch {
      // 原因已经显示在界面上。
    } finally {
      pumping = false;
    }
  }

  // ---- 派发 ----

  /** 会话还在收尾（如刚停下）时等它这一轮结束。 */
  function whenIdle(
    session: FollowUpSession,
    timeoutMs?: number,
  ): Promise<void> {
    return new Promise((resolve) => {
      if (!live(session)?.isAgentRunning) return resolve();
      const finish = () => {
        clearTimeout(timer);
        stop();
        resolve();
      };
      const stop = project.sessions.watchTurns(session, (event) => {
        if (event.type === "ended") finish();
      });
      const timer =
        timeoutMs === undefined ? undefined : setTimeout(finish, timeoutMs);
    });
  }

  /** 同一条的派发逐个来：前一次还在建立会话时暂停又继续，不会建出第二个会话。 */
  const launching = new Map<string, Promise<void>>();
  function launch(id: string): Promise<void> {
    const token = {};
    launches.set(id, token);
    const run = (launching.get(id) ?? Promise.resolve()).then(() =>
      runLaunch(id, token),
    );
    launching.set(id, run);
    void run.finally(() => {
      if (launching.get(id) === run) launching.delete(id);
    });
    return run;
  }

  /** 中途被暂停或放弃时也要关联：会话已经在侧栏里了，得找得到来处。 */
  async function link(item: FollowUp, session: FollowUpSession) {
    const isSaved = await followUps.record(
      onItem(item.id, () => [{ session }]),
    );
    if (!isSaved) throw new Error("会话关联没有保存");
    await deps.onLinked?.(get(item.id) ?? item, session).catch(() => {});
  }

  /** 从安排的会话分出新会话并关联。 */
  async function fork(
    item: FollowUp,
    { workspacePath, agentId, sessionId }: ArrangedSession,
    isWanted: () => boolean,
  ): Promise<FollowUpSession> {
    if (!project.sessions.forkPluginSession)
      throw new Error("当前会话无法分支");
    const stopOpening = markOpening(workspacePath);
    try {
      const target = await project.sessions.forkPluginSession({
        workspacePath,
        agentId,
        sessionId,
        title: item.title,
        isWanted,
      });
      if (!target.sessionId) throw new Error("会话没有建立");
      const session = { ...target, agentId, sessionId: target.sessionId };
      await link(item, session);
      return session;
    } finally {
      stopOpening();
    }
  }

  const stops = new Map<string, Promise<void>>();
  /** 启动一次运行，或让停下的运行接着跑；之后的情况由 syncRuns 跟着。 */
  async function launchRun(
    item: FollowUp,
    isWanted: () => boolean,
  ): Promise<void> {
    const workflows = deps.workflows?.current();
    if (!workflows) throw new Error("工作流现在不能用");
    const { run, workflow, project: path } = item;
    if (run) {
      // 刚点过暂停时，等它停下再看。
      await stops.get(item.id);
      const { kind, isStuck } = runOf(item) ?? {};
      // 还在跑、停在等你确认的地方或已经跑完的，跟着它现在的情况就行。
      if (
        kind !== "running" &&
        kind !== "waiting" &&
        kind !== "completed" &&
        !isStuck
      )
        await workflows.resume(run.project, run.runId);
      return;
    }
    const { runId, warnings } = await workflows.start({
      project: path!,
      workflowId: workflow!.id,
      entry: workflow!.entry,
      title: item.title,
      text: [requirementText(item), referencesGuide(item.references)]
        .filter(Boolean)
        .join("\n\n"),
    });
    await followUps.record(
      onItem(item.id, (current) => [
        {
          run: { project: path!, runId },
          isSent: true,
          ...(current.status === "running" ? { note: "" } : {}),
        },
        ...(warnings.length
          ? [entry("system", `启动时的提醒：${warnings.join("；")}`)]
          : []),
      ]),
    );
    // 启动途中被暂停或放弃：运行已经建立，让它停下。
    if (!isWanted()) await workflows.stop(runId).catch(() => {});
    else await deps.onRunStarted?.(get(item.id) ?? item).catch(() => {});
  }

  async function runLaunch(id: string, token: object): Promise<void> {
    const current = () =>
      !disposed && launches.get(id) === token && get(id)?.status === "running";
    try {
      const item = get(id);
      if (!item?.project || !current()) return;
      if (item.workflow) return await launchRun(item, current);
      preparing.add(id);
      let previous = item.session;
      const planned = previous ? undefined : item.arrangement;
      const blocked = planned && deps.blockedReason?.(planned, id, true);
      if (blocked) throw new Error(blocked);
      // 要在打开之前看：打开之后会话的最后活动时间就变了。
      const unsent = item.isSent ? undefined : item.arrangement;
      const changes =
        (unsent &&
          (await deps.changesSince?.(unsent).catch(() => undefined))) ??
        "";
      if (!current()) return;
      if (planned?.isFork) {
        previous = await fork(item, planned, current);
        if (!current()) return;
      }
      const arranged = previous ? undefined : planned;
      if (previous) {
        const opened = live(previous);
        if (opened?.connectionFailure || opened?.agentCrashed)
          await project.sessions.recoverSession(previous);
      }
      const reused = previous ?? arranged;
      const agentId = reused?.agentId ?? deps.agentId();
      const stopOpening = previous
        ? undefined
        : arranged
          ? markRecalling(arranged)
          : markOpening(item.project);
      const target = await project.sessions
        .openPluginSession({
          workspacePath: reused?.workspacePath ?? item.project,
          agentId,
          ...(reused
            ? { resumeSessionId: reused.sessionId }
            : { title: item.title }),
          // 会话可能正开着：声明一份工具，让它重新载入时拿到汇报工具。
          ...(arranged ? { tools: () => [] } : {}),
        })
        .catch((cause: unknown) => {
          stopOpening?.();
          throw cause;
        });
      if (!target.sessionId) {
        stopOpening?.();
        throw new Error("会话没有建立");
      }
      const session: FollowUpSession = {
        workspacePath: target.workspacePath,
        agentKey: target.agentKey,
        agentId,
        sessionId: target.sessionId,
      };
      if (!previous || !sameSession(previous, session))
        await link(item, session).finally(() => stopOpening?.());
      if (arranged)
        await project.sessions.unarchiveSession(
          session.workspacePath,
          session.sessionId,
          session.agentKey,
        );
      // 人可能正在旧会话里说话，等那一轮说完。
      await whenIdle(session, arranged ? undefined : idleTimeoutMs);
      await project.sessions.pluginSessionReady(session);
      const ready = get(id);
      if (!ready || !current()) return;
      // 人写好、等这一轮停下再发的话，也走这里。
      const isPending =
        ready.isSent && !nudges.has(id) && Boolean(ready.pendingReply);
      const nudge =
        nudges.get(id) ??
        (isPending
          ? { text: ready.pendingReply ?? "", by: "user" as const }
          : undefined);
      const message = !ready.isSent
        ? dispatchMessage(ready, changes)
        : nudge
          ? nudgeMessage(nudge)
          : continueMessage;
      preparing.delete(id);
      expecting.add(id);
      if (
        !project.conversation.send(session, message.text, undefined, {
          display: message.display,
        })
      )
        throw new Error("会话没有接收这条消息");
      nudges.delete(id);
      await followUps.record(
        onItem(id, (sent) =>
          !sent.isSent
            ? [{ isSent: true, note: "" }]
            : isPending
              ? [{ pendingReply: undefined }]
              : null,
        ),
      );
    } catch (cause) {
      expecting.delete(id);
      if (!current()) return;
      const reason = errorText(cause);
      await followUps.record(
        onItem(id, (item) =>
          item.status === "running"
            ? !isStarted(item) && (item.arrangement || item.workflow)
              ? [
                  // 换一个还是新建，由人决定：旧会话里的背景不能悄悄丢掉。
                  {
                    status: "proposed",
                    approved: undefined,
                    startedAt: undefined,
                    note: `没能${planText(item)}：${reason}`,
                  },
                  entry("system", `没能${planText(item)}：${reason}`),
                ]
              : item.run
                ? runFailed(item, reason, "没能继续")
                : [
                    { status: "attention", attention: "unsent", note: reason },
                    entry("system", `内容没有发出：${reason}`),
                  ]
            : null,
        ),
      );
      const stopped = get(id);
      if (stopped && (stopped.status === "proposed" || nudges.has(id)))
        deps.onNeedsUser?.(stopped);
    } finally {
      preparing.delete(id);
      if (launches.get(id) === token) launches.delete(id);
      syncRun(id);
    }
  }

  /** 正在为跟进项新建会话的项目：会话工具据此给出汇报工具。 */
  const opening = new Map<string, number>();
  function markOpening(path: string): () => void {
    const key = pathKey(path);
    opening.set(key, (opening.get(key) ?? 0) + 1);
    return () => {
      const left = (opening.get(key) ?? 1) - 1;
      if (left) opening.set(key, left);
      else opening.delete(key);
    };
  }

  /** 正在打开、还没关联上的旧会话：载入时就要给它汇报工具。 */
  const recalling = new Map<string, number>();
  const recallKey = (session: {
    readonly workspacePath: string;
    readonly sessionId: string;
  }) => JSON.stringify([pathKey(session.workspacePath), session.sessionId]);
  function markRecalling(session: ArrangedSession): () => void {
    const key = recallKey(session);
    recalling.set(key, (recalling.get(key) ?? 0) + 1);
    return () => {
      const left = (recalling.get(key) ?? 1) - 1;
      if (left) recalling.set(key, left);
      else recalling.delete(key);
    };
  }

  const blockedText = ({ title, isFork }: ArrangedSession, reason: string) =>
    isFork
      ? `现在不能从「${title}」分出会话：${reason}`
      : `「${title}」现在不能接着用：${reason}`;

  /** 旧会话只能在它自己的项目里用。 */
  function checkArrangement(
    arrangement: ArrangedSession | null | undefined,
    project: string | null,
    id: string,
  ) {
    if (!arrangement) return;
    if (!sameProject(arrangement.workspacePath, project))
      throw new Error("这个会话属于别的项目，不能用来做这件事");
    const blocked = deps.blockedReason?.(arrangement, id);
    if (blocked) throw new Error(blockedText(arrangement, blocked));
  }

  function checkWorkflow(workflow: ArrangedWorkflow | null | undefined) {
    const isUsable = deps.workflows?.options
      .getState()
      .some(
        (option) =>
          option.workflowId === workflow?.id && option.entry === workflow.entry,
      );
    if (workflow && !isUsable)
      throw new Error(`工作流「${workflow.name}」现在不能用`);
  }

  async function dispatchIfRunning(
    id: string,
    apply: Parameters<typeof onItem>[1],
  ): Promise<void> {
    let admitted = false;
    await followUps.change(
      onItem(id, (item, items) => {
        const next = apply(item, items);
        admitted = next?.[0].status === "running";
        return next;
      }),
    );
    if (admitted) void launch(id);
  }

  // ---- 人的操作 ----

  async function create(
    draft: FollowUpDraft,
    by: "user" | "supervisor",
  ): Promise<string> {
    const title = draft.title.trim();
    if (!title) throw new Error("请填写名称");
    const id = `follow-${now().toString(36)}-${(++sequence).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const { arrangement, workflow } = draft;
    if (arrangement && workflow)
      throw new Error("用旧会话还是用工作流，只能选一个");
    checkWorkflow(workflow);
    const project = draft.project ?? arrangement?.workspacePath ?? null;
    checkArrangement(arrangement, project, id);
    const item: FollowUp = {
      id,
      title,
      goal: draft.goal?.trim() ?? "",
      criteria: draft.criteria?.trim() ?? "",
      project,
      ...(arrangement ? { arrangement } : {}),
      ...(workflow ? { workflow } : {}),
      ...(draft.references?.length ? { references: draft.references } : {}),
      reason: draft.reason?.trim() ?? "",
      origin: draft.origin?.trim() || manualOrigin,
      taskId: draft.taskId ?? null,
      status: "proposed",
      note: "",
      createdAt: now(),
      trace: [
        by === "user"
          ? entry("user", "新建跟进项")
          : entry("supervisor", "Supervisor 整理成跟进项"),
      ],
    };
    await followUps.change((items) => [item, ...items]);
    return id;
  }

  const fieldNames = {
    title: "名称",
    goal: "目标",
    criteria: "完成标准",
    project: "项目",
    reason: "安排理由",
  } as const;

  /** 开始之前都能改；已确认的只有人能改，改完以新内容为准。 */
  function edit(
    id: string,
    patch: FollowUpPatch,
    by: "user" | "supervisor",
  ): Promise<void> {
    return followUps.change(
      onItem(id, (item) => {
        if (
          item.status !== "proposed" &&
          !(item.status === "queued" && by === "user")
        ) {
          if (by === "supervisor")
            throw new Error("跟进项已经确认，只有用户能修改");
          return null;
        }
        const { arrangement, workflow, references, ...fields } = patch;
        const started = isStarted(item);
        const next = { ...fields };
        if (next.title !== undefined && !next.title.trim()) delete next.title;
        // 已有会话或运行的跟进项不能换项目：它们就在原来的项目里。
        if (started) delete next.project;
        const changed = (
          Object.keys(next) as (keyof typeof fieldNames)[]
        ).filter((key) => next[key] !== undefined && next[key] !== item[key]);
        const path = next.project === undefined ? item.project : next.project;
        // 换了项目，原来安排的旧会话就用不上了。
        const arranged = started
          ? item.arrangement
          : workflow
            ? undefined
            : arrangement !== undefined
              ? (arrangement ?? undefined)
              : item.arrangement &&
                  sameProject(item.arrangement.workspacePath, path)
                ? item.arrangement
                : undefined;
        const plan = {
          arrangement: arranged,
          workflow:
            started || arrangement === undefined
              ? (!started && workflow) || item.workflow
              : undefined,
        };
        const isRearranged = !samePlan(plan, item);
        const before = new Set(item.references?.map((entry) => entry.id));
        const after = new Set(references?.map((entry) => entry.id));
        const referenceText =
          references &&
          [
            references.some((entry) => !before.has(entry.id)) && "添加参考",
            item.references?.some((entry) => !after.has(entry.id)) &&
              "删除参考",
          ]
            .filter(Boolean)
            .join("，");
        if (!changed.length && !isRearranged && !referenceText) return null;
        if (isRearranged) {
          checkArrangement(
            arranged,
            path ?? arranged?.workspacePath ?? null,
            id,
          );
          checkWorkflow(plan.workflow);
        }
        const merged = {
          ...item,
          ...next,
          project: path ?? arranged?.workspacePath ?? null,
        };
        const isProjectChanged =
          item.status === "queued" && merged.project !== item.project;
        return [
          {
            ...next,
            project: merged.project,
            ...plan,
            ...(references
              ? { references: references.length ? references : undefined }
              : {}),
            // 上次没能接着用的原因，改过之后就过时了。
            ...(item.status === "proposed" ? { note: "" } : {}),
            ...(item.approved
              ? {
                  approved: {
                    at: now(),
                    goal: merged.goal,
                    criteria: merged.criteria,
                  },
                }
              : {}),
            ...(isProjectChanged ? { queuedAt: now() } : {}),
          },
          entry(
            by,
            [
              changed.length &&
                `修改${changed.map((key) => fieldNames[key]).join("、")}`,
              isRearranged && `安排由${planText(item)}改为${planText(plan)}`,
              referenceText,
            ]
              .filter(Boolean)
              .join("，"),
            Boolean(item.approved),
          ),
        ];
      }),
    );
  }

  /** 会话正忙时照常排队；被别的事占着或用不了时要换一个。 */
  function checkStartable(item: FollowUp) {
    const { arrangement } = item;
    if (isStarted(item)) return;
    checkWorkflow(item.workflow);
    if (!arrangement) return;
    const blocked = deps.blockedReason?.(arrangement, item.id, true);
    if (blocked)
      throw new Error(
        `${blockedText(arrangement, blocked)}。请换一个会话，或改成新建`,
      );
  }

  /** asked：用户交代时说了直接开始，由 Supervisor 照办，不再等人点。 */
  function start(
    id: string,
    isImmediate = false,
    asked = false,
  ): Promise<void> {
    return dispatchIfRunning(id, (item, items) => {
      if (!item.project) return null;
      if (item.status === "proposed") {
        checkStartable(item);
        const [patch, system] = admit(item, items, isImmediate, "开始");
        return [
          {
            ...patch,
            approved: {
              at: now(),
              goal: item.goal,
              criteria: item.criteria,
            },
          },
          asked
            ? entry("supervisor", "你说了直接开始，整理好就开始")
            : entry("user", "确认开始"),
          system,
        ];
      }
      if (item.status !== "queued" || !isImmediate || asked) return null;
      const [patch, system] = admit(item, items, true, "开始");
      return [patch, entry("user", "不再等待，立即开始"), system];
    });
  }

  const resume = (id: string) =>
    dispatchIfRunning(id, (item, items) => {
      if (item.status !== "paused") return null;
      const [patch, system] = admit(item, items, false, "继续");
      return [{ ...patch, ...handedBack }, entry("user", "继续执行"), system];
    });

  /** 出错或没发出去时再来一次，仍用同一个会话；项目本来就由它占着，不用排队。 */
  const retry = (id: string) =>
    dispatchIfRunning(id, (item, items) => {
      if (
        item.status !== "attention" ||
        item.attention === "waiting" ||
        item.attention === "stalled"
      )
        return null;
      const [patch, system] = admit(item, items, true, "重试");
      return [
        { ...patch, ...handedBack },
        entry("user", item.attention === "unsent" ? "重新发送" : "重试"),
        system,
      ];
    });

  /** Supervisor 对照完成标准有证据，自己结束；人可以撤回。 */
  async function settle(
    id: string,
    text: string,
    decision: Pick<Decision, "id" | "basis" | "category">,
  ): Promise<void> {
    let completed: FollowUp | undefined;
    await followUps.change(
      onItem(id, (item) => {
        if (item.pendingLook !== "stopped" || item.status !== "review")
          throw new Error(
            "会话不是做完停下的，不能结束。选 continue 或 ask_user",
          );
        completed = item;
        return [
          {
            status: "done",
            outcome: "completed",
            decisions: [
              ...(item.decisions ?? []),
              { ...decision, at: now(), kind: "complete", text },
            ],
          },
          entry(
            "supervisor",
            `Supervisor 结束：${clip(text, noteLimit)}（依据：${decision.basis}）`,
          ),
        ];
      }),
    );
    if (!completed) return;
    markRead(completed);
    await deps.onCompleted?.(completed);
  }

  /** 人撤回 Supervisor 的结束：回到等验收，人写还差什么。 */
  async function withdraw(id: string, decisionId: string): Promise<void> {
    let decision: Decision | undefined;
    await followUps.change(
      onItem(id, (item) => {
        const last = item.decisions?.at(-1);
        if (
          item.status !== "done" ||
          item.outcome !== "completed" ||
          last?.id !== decisionId ||
          last.kind !== "complete" ||
          last.outcome
        )
          throw new Error("这件事后来有了变化，已经不能撤回");
        decision = last;
        return [
          {
            status: "review",
            outcome: undefined,
            ...handedBack,
            decisions: marked(item.decisions, decisionId, "withdrawn"),
          },
          entry("user", "撤回 Supervisor 的结束", true),
        ];
      }),
    );
    if (!decision) return;
    deps.onRevisited?.(decision, "withdrawn");
    const reopened = get(id);
    if (reopened) await deps.onReopened?.(reopened).catch(() => {});
  }

  /** 人纠正 Supervisor 替他做的回答：会话停着就马上发，在做就等这一轮停下。 */
  async function correct(
    id: string,
    decisionId: string,
    input: string,
  ): Promise<void> {
    const text = input.trim();
    if (!text) throw new Error("请先写内容");
    let decision: Decision | undefined;
    let wasDone = false;
    await dispatchIfRunning(id, (item, items) => {
      const found = item.decisions?.find((other) => other.id === decisionId);
      if (found?.kind !== "answer" || found.outcome)
        throw new Error("这个回答已经处理过");
      if (item.outcome === "dropped" || !item.session)
        throw new Error("这件事已经放弃了");
      decision = found;
      const decisions = marked(item.decisions, decisionId, "corrected");
      const said = entry("user", `纠正 Supervisor 的回答：${text}`, true);
      if (!canReply(item) && item.status !== "done")
        return [{ ...handedBack, decisions, pendingReply: text }, said];
      wasDone = item.status === "done";
      nudges.set(id, { text, by: "user" });
      const [patch] = admit(item, items, true, "继续");
      return [
        {
          ...patch,
          ...handedBack,
          outcome: undefined,
          decisions,
          pendingReply: undefined,
        },
        said,
      ];
    });
    if (decision) deps.onRevisited?.(decision, "corrected");
    // 做完了又接着改：待办跟着回到进行中，和撤回一样。
    const reopened = wasDone ? get(id) : undefined;
    if (reopened) await deps.onReopened?.(reopened).catch(() => {});
  }

  /** 会话停着时回它一句，接着做；不算接手，Supervisor 照常跟进。 */
  /** 人处理了 Supervisor 交来的事：记下照没照它的建议。 */
  function noteHandled(item: FollowUp, outcome: HandledOutcome) {
    if (item.adviceRecord) deps.onHandled?.(item.adviceRecord, outcome);
  }

  async function reply(id: string, input: string): Promise<void> {
    const text = input.trim();
    if (!text) throw new Error("请先写内容");
    let handled: FollowUp | undefined;
    await dispatchIfRunning(id, (item, items) => {
      if (!canReply(item)) throw new Error("会话已经在执行，这句没有发出");
      handled = item;
      nudges.set(id, { text, by: "user" });
      const [patch] = admit(item, items, true, "继续");
      return [
        { ...patch, ...handedBack },
        item.isAsking
          ? entry("user", `回答：${text}`)
          : entry("user", `要求继续改：${text}`, true),
      ];
    });
    if (handled)
      noteHandled(
        handled,
        handled.suggestedReply?.trim() === text ? "followed" : "overridden",
      );
  }

  function stopSession(item: FollowUp | undefined) {
    launches.delete(item?.id ?? "");
    if (item?.run) {
      // 停在等你确认的地方时本来就没有在跑，停止会报错，不用管。
      const stopped = deps.workflows?.current()?.stop(item.run.runId);
      stops.set(item.id, stopped?.catch(() => {}) ?? Promise.resolve());
    }
    if (!item?.session) return;
    try {
      project.conversation.cancel(item.session);
    } catch {
      // 会话没有打开，也就没有在执行。
    }
  }

  const isWorking = (item: FollowUp) =>
    item.status === "running" ||
    (item.status === "attention" &&
      (item.attention === "stalled" ||
        (item.attention === "waiting" && !item.isAsking)));

  async function pause(id: string): Promise<void> {
    let wasWorking = false;
    await followUps.change(
      onItem(id, (item) => {
        if (item.status !== "running" && item.status !== "attention")
          return null;
        wasWorking = isWorking(item);
        return [
          {
            status: "paused",
            attention: undefined,
            isAsking: undefined,
            note: progressOf(item),
          },
          entry(
            "user",
            wasWorking
              ? `暂停，停止${item.workflow ? "工作流" : "会话"}`
              : "暂停",
            true,
          ),
        ];
      }),
    );
    if (wasWorking) stopSession(get(id));
  }

  /** 结果已经在跟进项上看过，会话不再单独标未读。 */
  function markRead({ session }: FollowUp) {
    if (session) project.sessions.markSessionRead?.(session);
  }

  async function complete(id: string): Promise<void> {
    let completed: FollowUp | undefined;
    await followUps.change(
      onItem(id, (item) => {
        if (item.status !== "review") return null;
        completed = item;
        return [
          { status: "done", outcome: "completed" },
          entry("user", "验收通过，完成"),
        ];
      }),
    );
    if (!completed) return;
    noteHandled(completed, "accepted");
    markRead(completed);
    await deps.onCompleted?.(completed);
  }

  async function drop(id: string): Promise<void> {
    let wasWorking = false;
    let handled: FollowUp | undefined;
    await followUps.change(
      onItem(id, (item) => {
        if (item.status === "done") return null;
        wasWorking = isWorking(item);
        handled = item;
        return [
          {
            status: "done",
            outcome: "dropped",
            attention: undefined,
            isAsking: undefined,
            isInterrupted: undefined,
            queuedAt: undefined,
            pendingReply: undefined,
          },
          entry(
            "user",
            item.run
              ? "放弃，已有改动保留"
              : item.session
                ? "放弃，会话和已有改动保留"
                : "放弃",
            Boolean(item.approved),
          ),
        ];
      }),
    );
    if (handled) noteHandled(handled, "overridden");
    const dropped = get(id);
    if (wasWorking) stopSession(dropped);
    if (dropped) markRead(dropped);
  }

  /** 为这件事问过哪个会话、得到什么，记在过程里。 */
  async function noteAsked(
    id: string,
    asked: Pick<Reference, "session" | "question" | "answer" | "source"> & {
      readonly by: "user" | "supervisor";
      readonly note: string;
    },
  ): Promise<void> {
    const { session, question, answer, source, note } = asked;
    await followUps.record(
      onItem(id, () => [
        {},
        entry(
          asked.by,
          `向「${session.title}」提问：${question}\n${
            answer
              ? `${source === "record" ? `${note}，从会话记录里找到` : "回答"}：${clip(answer, 200)}`
              : `没有得到回答：${note}`
          }`,
        ),
      ]),
    );
  }

  // ---- Supervisor 看过之后 ----

  /** 现在停在哪种要看一眼的情况；还在跑、没开始或人暂停的不用看。 */
  const reasonOf = (item: FollowUp): LookReason | undefined =>
    item.status === "review"
      ? "stopped"
      : item.status !== "attention"
        ? undefined
        : item.attention === "failed"
          ? "failed"
          : item.isAsking
            ? "asking"
            : undefined;

  /** 停下来的这一步要不要先让 Supervisor 看。 */
  const lookPatch = (item: FollowUp): Partial<FollowUp> => {
    const reason = reasonOf(item);
    return reason && deps.wantsLook?.(item) ? { pendingLook: reason } : {};
  };

  /** 在人确认过的目标内，让会话接着做；只有正等着看的才行。回答提问时记成决定。 */
  async function continueWith(
    id: string,
    text: string,
    decision?: Pick<Decision, "id" | "basis" | "category">,
  ): Promise<void> {
    await dispatchIfRunning(id, (item, items) => {
      if (!item.pendingLook) throw new Error("用户已经在处理了");
      if (item.pendingLook === "stalled")
        throw new Error("会话还在运行，不能插话。选 wait 或 ask_user");
      const rounds = item.rounds ?? 0;
      if (rounds >= maxRounds)
        throw new Error(
          `已经让它接着做过 ${rounds} 次，请选 ask_user 交给用户`,
        );
      nudges.set(id, { text, by: "supervisor" });
      const [patch] = admit(item, items, true, "继续");
      const isAnswer = item.pendingLook === "asking" && decision !== undefined;
      return [
        {
          ...patch,
          rounds: rounds + 1,
          ...(isAnswer
            ? {
                decisions: [
                  ...(item.decisions ?? []),
                  { ...decision, at: now(), kind: "answer" as const, text },
                ],
              }
            : {}),
        },
        entry(
          "supervisor",
          isAnswer
            ? `Supervisor 替你回答：${text}（依据：${decision.basis}）`
            : `Supervisor 让会话接着做：${text}`,
        ),
      ];
    });
  }

  /** 交给人：带上 Supervisor 的说明；没看成时只写原因。 */
  async function handOver(
    id: string,
    advice: string,
    {
      failure,
      suggestedReply,
      category,
      recordId,
    }: {
      readonly failure?: string;
      readonly suggestedReply?: string;
      readonly category?: string;
      /** 账本里记这次决定的那条。 */
      readonly recordId?: string;
    } = {},
  ): Promise<void> {
    let isHanded = false;
    const said = clip(plain(advice), noteLimit);
    await followUps.record(
      onItem(id, (item) => {
        if (!item.pendingLook) return null;
        const isStalled = item.pendingLook === "stalled";
        // 只是关掉了主动跟进时，还在跑的会话不算要人处理。
        const isMarked = isStalled && Boolean(said || failure);
        isHanded = !isStalled || isMarked;
        return [
          {
            ...(isMarked
              ? {
                  status: "attention" as const,
                  attention: "stalled" as const,
                  note: `最后一次有动静是 ${clockText(pulses.get(id)?.at ?? now())}`,
                }
              : {}),
            pendingLook: undefined,
            advice: said || undefined,
            suggestedReply:
              (item.isAsking && said && suggestedReply?.trim()) || undefined,
            adviceCategory: (said && category?.trim()) || undefined,
            adviceRecord: (said && recordId) || undefined,
          },
          ...(said
            ? [entry("supervisor", `Supervisor 看过：${said}`)]
            : failure
              ? [entry("system", `Supervisor 没看成：${failure}`)]
              : []),
        ];
      }),
    );
    const item = get(id);
    if (isHanded && item) deps.onNeedsUser?.(item);
  }

  /** 会话只是在等，过更久再看。 */
  async function keepWaiting(id: string, text: string): Promise<void> {
    await followUps.change(
      onItem(id, (item) => {
        if (item.pendingLook !== "stalled")
          throw new Error("会话已经停下，选 continue 或 ask_user");
        return [
          { pendingLook: undefined },
          entry(
            "supervisor",
            `Supervisor 看过，继续等：${clip(text, noteLimit)}`,
          ),
        ];
      }),
    );
    const pulse = pulses.get(id);
    if (pulse) pulse.waits += 1;
  }

  const noteLook = (id: string, look: NonNullable<FollowUp["look"]>) =>
    followUps.record(onItem(id, () => [{ look }]));

  /** 人接手之后交还：已经停着的马上看一眼。 */
  const handBack = (id: string) =>
    followUps.change(
      onItem(id, (item) =>
        item.isTakenOver && item.status !== "done"
          ? [
              { ...handedBack, ...lookPatch({ ...item, ...handedBack }) },
              entry("user", "交还给 Supervisor"),
            ]
          : null,
      ),
    );

  /** 会话有动静了：之前说的“没动静”不再成立。 */
  function onPulse(id: string) {
    pulses.set(id, { at: now(), waits: 0 });
    const item = get(id);
    if (item?.pendingLook !== "stalled" && item?.attention !== "stalled")
      return;
    void followUps.record(
      onItem(id, (current) =>
        current.attention === "stalled"
          ? [
              { status: "running", attention: undefined, note: "" },
              entry("session", "会话又有动静了"),
            ]
          : current.pendingLook === "stalled"
            ? [{ pendingLook: undefined }]
            : null,
      ),
    );
  }

  function checkStalled() {
    if (disposed || deps.isExiting()) return;
    const isStalled = (item: FollowUp) => {
      const pulse = pulses.get(item.id);
      return (
        item.status === "running" &&
        !item.pendingLook &&
        item.session !== undefined &&
        !launches.has(item.id) &&
        live(item.session)?.isAgentRunning === true &&
        pulse !== undefined &&
        // 说过还在等的，下次等更久再看。
        now() - pulse.at >= stallMs * 2 ** pulse.waits &&
        deps.wantsLook?.(item) === true
      );
    };
    for (const { id } of store.getState().items.filter(isStalled))
      void followUps.record(
        onItem(id, (item) =>
          isStalled(item) ? [{ pendingLook: "stalled" }] : null,
        ),
      );
  }
  const stallTimer = setInterval(checkStalled, Math.min(stallMs, 60_000));

  // ---- 会话带来的变化 ----

  /** 会话用工具汇报；同一句话只记一次。 */
  async function report(
    id: string,
    input: {
      readonly kind: "progress" | "question" | "result";
      readonly text: string;
      readonly evidence?: string;
    },
  ): Promise<void> {
    const text = clip(plain(input.text), noteLimit);
    const evidence = clip(plain(input.evidence ?? ""), noteLimit);
    await followUps.record(
      onItem(id, (item) => {
        if (item.status === "done") return null;
        if (input.kind !== "result") {
          const isAsking = input.kind === "question" || undefined;
          return item.note === text && item.isAsking === isAsking
            ? null
            : [
                { note: text, isAsking, result: undefined },
                entry("session", `${isAsking ? "提问" : "汇报进展"}：${text}`),
              ];
        }
        if (
          item.result?.isReported &&
          item.result.text === text &&
          (item.result.evidence ?? "") === evidence
        )
          return null;
        return [
          {
            isAsking: undefined,
            result: { text, isReported: true, ...(evidence && { evidence }) },
          },
          entry("session", resultText({ text, evidence })),
        ];
      }),
    );
  }

  /**
   * 汇报记到哪一条。有的 Agent 在同一目录的会话之间共用工具，收到的调用不一定
   * 来自 session：以正在运行的会话为准，都没在运行时不认。
   */
  function reporterOf(
    session: Pick<FollowUpSession, "workspacePath" | "agentKey" | "sessionId">,
  ): FollowUp | undefined {
    const running = store
      .getState()
      .items.filter(
        (item) =>
          item.status !== "done" &&
          item.session?.agentKey === session.agentKey &&
          sameProject(item.session.workspacePath, session.workspacePath) &&
          live(item.session)?.isAgentRunning,
      );
    return (
      running.find(
        (item) => item.session && sameSession(item.session, session),
      ) ?? (running.length === 1 ? running[0] : undefined)
    );
  }

  function lastReply(session: FollowUpSession): string {
    const items = live(session)?.items ?? [];
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]!;
      if (item.kind === "user") break;
      if (item.kind === "assistant" && item.text.trim())
        return clip(plain(item.text), replyPreviewLimit);
    }
    return "";
  }

  /** 做到哪了：会话汇报过的进展；没汇报时用它最后说的一句。 */
  const progressOf = (item: FollowUp): string =>
    item.note || (item.session && item.isSent ? lastReply(item.session) : "");

  const doingText: Readonly<Record<string, string>> = {
    read: "正在读取",
    edit: "正在编辑",
    execute: "正在运行",
    search: "正在搜索",
    fetch: "正在抓取",
  };
  /** 还没有进展可说时，会话手上正在做的一步。 */
  function doingOf(item: FollowUp): string {
    const last = item.session && live(item.session)?.items.at(-1);
    if (last?.kind === "thought") return "正在思考";
    const label =
      last?.kind === "tool" && last.toolKind && doingText[last.toolKind];
    return label ? `${label} ${clip(last.title, 120)}` : "";
  }

  function lastUserText(session: FollowUpSession): string {
    const items = live(session)?.items ?? [];
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]!;
      if (item.kind === "user")
        return clip(item.display?.visible ?? item.text, 120);
    }
    return "";
  }

  function clearSettling(id: string) {
    const timer = settling.get(id);
    if (timer !== undefined) clearTimeout(timer);
    settling.delete(id);
  }

  async function onTurn(
    id: string,
    session: FollowUpSession,
    event: SessionTurnEvent,
  ): Promise<void> {
    if (disposed || deps.isExiting() || preparing.has(id)) return;
    clearSettling(id);
    if (event.type === "started") {
      if (expecting.delete(id)) return;
      nudges.delete(id);
      const text = lastUserText(session);
      await followUps.record(
        onItem(id, (item) =>
          item.status === "done"
            ? null
            : [
                {
                  status: "running",
                  attention: undefined,
                  isAsking: undefined,
                  isInterrupted: undefined,
                  queuedAt: undefined,
                  result: undefined,
                  startedAt: now(),
                  note: "",
                  isTakenOver: true,
                  rounds: undefined,
                  pendingReply: undefined,
                },
                entry(
                  "user",
                  text ? `在会话里发消息：${text}` : "在会话里继续",
                  true,
                ),
              ],
        ),
      );
      return;
    }
    if (event.outcome === "cancelled") {
      settling.set(
        id,
        setTimeout(() => {
          settling.delete(id);
          if (disposed || deps.isExiting()) return;
          void followUps.record(
            onItem(id, (item) =>
              isWorking(item)
                ? [
                    {
                      status: "paused",
                      attention: undefined,
                      isAsking: undefined,
                      note: progressOf(item),
                    },
                    entry("user", "在会话里停止执行", true),
                  ]
                : null,
            ),
          );
        }, settleMs),
      );
      return;
    }
    const reply = event.outcome === "completed" ? lastReply(session) : "";
    const reason = event.error?.trim() || "会话中断";
    const endOfTurn = (
      item: FollowUp,
    ): readonly [Partial<FollowUp>, TraceEntry] => {
      if (event.outcome === "failed")
        return [
          {
            status: "attention",
            attention: "failed",
            isAsking: undefined,
            note: clip(reason, noteLimit),
          },
          entry("session", `执行出错：${clip(reason, noteLimit)}`),
        ];
      if (item.isAsking)
        return [
          { status: "attention", attention: "waiting" },
          entry("session", "会话停下，等你回答"),
        ];
      return [
        {
          status: "review",
          attention: undefined,
          note: "",
          result: item.result ?? { text: reply, isReported: false },
        },
        entry(
          "session",
          item.result ? "会话停下，等待验收" : "会话停下，没有汇报",
        ),
      ];
    };
    let changed = false;
    let isResent = false;
    await followUps.record(
      onItem(id, (item, items) => {
        if (!isWorking(item)) return null;
        // 人纠正过的话在等这一轮停下：接着发，不用看也不用叫人。
        if (event.outcome === "completed" && item.pendingReply) {
          isResent = true;
          const [patch] = admit(item, items, true, "继续");
          return [patch, entry("system", "会话停下，发出你的纠正")];
        }
        changed = true;
        const [patch, end] = endOfTurn(item);
        return [{ ...patch, ...lookPatch({ ...item, ...patch }) }, end];
      }),
    );
    if (isResent) return void launch(id);
    const item = get(id);
    if (changed && item && !item.pendingLook) deps.onNeedsUser?.(item);
  }

  /** 会话在等授权或回答时标出来，处理完恢复运行。 */
  function syncWaiting() {
    if (disposed || deps.isExiting()) return;
    const entries = Object.values(project.sessions.activity.getState().entries);
    const statusOf = (item: FollowUp) =>
      item.session &&
      entries.find(
        (other) =>
          other.sessionId === item.session!.sessionId &&
          other.agentKey === item.session!.agentKey &&
          pathKey(other.project) === pathKey(item.session!.workspacePath),
      )?.status;
    const change = (item: FollowUp) => {
      const status = statusOf(item);
      if (
        (item.status === "running" || item.attention === "stalled") &&
        status === "waiting"
      )
        return [
          {
            status: "attention",
            attention: "waiting",
          },
          entry("session", "等待授权或回答"),
        ] as const;
      if (
        item.status === "attention" &&
        item.attention === "waiting" &&
        !item.isAsking &&
        status === "running"
      )
        return [
          { status: "running", attention: undefined },
          entry("user", "已在会话里处理"),
        ] as const;
      return null;
    };
    for (const item of store.getState().items)
      if (!preparing.has(item.id) && change(item))
        void followUps.record(onItem(item.id, change));
  }

  // ---- 工作流带来的变化 ----

  /** 上一次看到的情况：停着的运行重新跑起来，说明人在工作流里继续了。 */
  const seenRuns = new Map<string, DelegatedRun["kind"]>();

  const runWaitingText = ({ step, label }: DelegatedRun) =>
    step ? `「${step}」${label}` : label;

  /** 记录已经删掉的运行不能再继续，重试时重新启动一次。 */
  function runFailed(
    item: FollowUp,
    reason: string,
    what: string,
  ): readonly [Partial<FollowUp>, TraceEntry] {
    const text = clip(plain(reason), noteLimit) || "没有说明原因";
    return [
      {
        status: "attention",
        attention: "failed",
        isInterrupted: undefined,
        isStuck: runOf(item)?.isStuck,
        note: text,
        ...(runOf(item)?.kind === "gone"
          ? { run: undefined, isSent: undefined }
          : {}),
      },
      entry("session", `${what}：${text}`),
    ];
  }

  /** 这条还跟着运行走：人暂停的、已经有结果的不再跟。 */
  const isFollowingRun = (item: FollowUp) =>
    isWorking(item) ||
    (item.status === "paused" && item.isInterrupted === true);

  async function settleRun(id: string): Promise<void> {
    const before = get(id);
    const run = runOf(before);
    if (!before?.run || !run || launches.has(id)) return;
    const hasOutcome = run.kind === "completed" || run.kind === "failed";
    const outcome = hasOutcome
      ? await deps.workflows?.current()?.outcome(before.run.runId)
      : undefined;
    if (disposed || deps.isExiting() || runOf(get(id))?.kind !== run.kind)
      return;
    await followUps.record(
      onItem(id, (item) => {
        if (!isFollowingRun(item)) return null;
        switch (run.kind) {
          case "waiting": {
            const note = runWaitingText(run);
            return item.status === "attention" && item.note === note
              ? null
              : [
                  {
                    status: "attention",
                    attention: "waiting",
                    isInterrupted: undefined,
                    note,
                  },
                  entry("session", note),
                ];
          }
          case "completed": {
            const result = {
              text: clip(plain(outcome?.text ?? ""), noteLimit) || "已跑完",
              evidence: clip(plain(outcome?.evidence ?? ""), noteLimit),
            };
            return [
              {
                status: "review",
                attention: undefined,
                isInterrupted: undefined,
                note: "",
                result: {
                  text: result.text,
                  isReported: true,
                  ...(result.evidence ? { evidence: result.evidence } : {}),
                },
              },
              entry("session", resultText(result)),
              entry("session", "工作流跑完，等待验收"),
            ];
          }
          case "failed":
            // 重开后直接说明要处理什么；能接着跑的仍等人点继续。
            return item.status === "paused" && !run.isStuck
              ? null
              : runFailed(item, outcome?.reason ?? "", "执行出错");
          case "gone":
            return runFailed(item, "这次运行的记录已经删除", "没能继续");
          case "stopped":
            return item.status === "paused"
              ? null
              : [
                  { status: "paused", attention: undefined },
                  entry(
                    run.label === "停止" ? "user" : "system",
                    run.label === "停止" ? "在工作流里停止" : "工作流中断",
                    run.label === "停止",
                  ),
                ];
          default:
            return null;
        }
      }),
    );
  }

  function syncRun(id: string) {
    if (disposed || deps.isExiting()) return;
    const item = get(id);
    const run = runOf(item);
    if (!item || !run || item.status === "done") return;
    const previous = seenRuns.get(id);
    seenRuns.set(id, run.kind);
    if (launches.has(id)) return;
    if (run.kind !== "running") {
      // 步骤之间会短暂停一下，过一会儿还是这样才算数。
      if (isFollowingRun(item) && !settling.has(id))
        settling.set(
          id,
          setTimeout(() => {
            settling.delete(id);
            void settleRun(id);
          }, settleMs),
        );
      return;
    }
    clearSettling(id);
    const isRestarted =
      item.isInterrupted === true ||
      (previous !== undefined &&
        previous !== "running" &&
        previous !== "stopping");
    const change = (current: FollowUp) => {
      if (current.status === "running")
        return run.step && run.step !== current.note
          ? ([
              { note: run.step },
              entry("session", `做到「${run.step}」`),
            ] as const)
          : null;
      if (!isRestarted || current.status === "done") return null;
      return [
        {
          status: "running",
          attention: undefined,
          isInterrupted: undefined,
          isStuck: undefined,
          queuedAt: undefined,
          result: undefined,
          note: run.step,
          ...(current.status === "attention" ? {} : { startedAt: now() }),
        },
        entry(
          "user",
          current.attention === "waiting"
            ? "已在工作流里处理"
            : "在工作流里继续",
          current.attention !== "waiting",
        ),
      ] as const;
    };
    if (change(item)) void followUps.record(onItem(id, change));
  }

  function syncRuns() {
    for (const item of store.getState().items) if (item.run) syncRun(item.id);
  }

  const watching = new Map<string, () => void>();
  function syncWatching() {
    const wanted = new Map<string, readonly [string, FollowUpSession]>();
    for (const item of store.getState().items)
      if (item.session && item.status !== "done")
        wanted.set(JSON.stringify([item.id, item.session]), [
          item.id,
          item.session,
        ]);
    for (const [key, stop] of watching)
      if (!wanted.has(key)) {
        stop();
        watching.delete(key);
      }
    for (const [key, [id, session]] of wanted)
      if (!watching.has(key)) watching.set(key, watch(id, session));
  }
  function watch(id: string, session: FollowUpSession): () => void {
    const stopTurns = project.sessions.watchTurns(session, (event) => {
      onPulse(id);
      void onTurn(id, session, event);
    });
    const stopEvents = project.sessions.watchEvents(session, () => onPulse(id));
    return () => {
      stopTurns();
      stopEvents();
    };
  }

  syncWatching();
  const stopItems = store.subscribe((next, previous) => {
    if (next.items === previous.items) return;
    syncWatching();
    syncWaiting();
    syncRuns();
    void pump();
  });
  const stopRuns = deps.workflows?.subscribe(() => {
    syncRuns();
    void pump();
  });
  const stopActivity = project.sessions.activity.subscribe(() => {
    syncWaiting();
    void pump();
  });

  return {
    create,
    edit,
    reply,
    settle,
    withdraw,
    correct,
    start,
    pause,
    resume,
    retry,
    complete,
    drop,
    continueWith,
    handOver,
    keepWaiting,
    noteLook,
    handBack,
    checkStalled,
    noteAsked,
    report,
    reporterOf,
    blockerOf,
    progressOf,
    doingOf,
    /** 启动完成后调用一次：上次排着队、现在没有东西挡着的开始执行。 */
    pump,
    /** 会话是不是跟进项派发的；正在新建、还没有 ID 的按项目认。 */
    isDispatched: (session: {
      readonly workspacePath: string;
      readonly agentKey: string;
      readonly sessionId: string | null;
    }) => {
      const { sessionId } = session;
      return sessionId
        ? recalling.has(recallKey({ ...session, sessionId })) ||
            store
              .getState()
              .items.some(
                (item) =>
                  item.session &&
                  sameSession(item.session, { ...session, sessionId }),
              )
        : opening.has(pathKey(session.workspacePath));
    },
    dispose() {
      disposed = true;
      clearInterval(stallTimer);
      stopItems();
      stopActivity();
      stopRuns?.();
      for (const stop of watching.values()) stop();
      watching.clear();
      for (const id of [...settling.keys()]) clearSettling(id);
      launches.clear();
      followUps.dispose();
    },
  };
}

export type FollowUpEngine = ReturnType<typeof createFollowUpEngine>;
