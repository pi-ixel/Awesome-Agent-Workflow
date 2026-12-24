/**
 * 唤醒：执行会话有了变化，叫 Supervisor 到事项自己的对话里看一眼。
 *
 * - 同一个事项的变化合成一次看；后台同时只看一件；
 * - 开始前重读现状，会话又在做了、事项结束了的不再看；
 * - 用户正在这个对话里说话时等他那一轮结束；
 * - 每天有次数上限，单次有时限；用完了或没看完，都转成「等你」，不悄悄停住。
 */
import { createStore } from "zustand/vanilla";
import { describeUnknownError } from "../../../shared/errors.ts";
import {
  decisionRules,
  stanceLabel,
  type Permission,
  type Stance,
} from "../ledger/ledger.ts";
import type { MatterActions } from "../matters/actions.ts";
import { describeMatter } from "../matters/describe.ts";
import {
  hasMovingWork,
  holdsWorkspace,
  isOpen,
  sameProject,
  type Matter,
} from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import type { SupervisorSettings } from "../settings/settings.ts";
import type { EndedTurn, Threads } from "../threads/threads.ts";
import type { WorkEvent } from "./runner.ts";

export const stanceRules: Readonly<Record<Stance, string>> = {
  ask: "只有答案在目标、标准、已定的决定或代码里写明的提问才替用户回答；做完了由用户通过。",
  routine:
    "命名、写法、实现方式这类常规取舍替用户回答，功能范围和产品取舍交给用户；标准逐条都有证据时自己结束。",
  free: "能回答的替用户回答；标准逐条都有证据就自己结束。只有拿不准、超出目标的才找用户。",
};

export interface Judgment {
  readonly label: string;
  readonly stance: Stance;
  readonly permissions: readonly Permission[];
}

const eventText = (matter: Matter, event: WorkEvent): string => {
  const work = matter.works.find(({ id }) => id === event.workId);
  const title = `「${work?.title ?? event.workId}」（${event.workId}）`;
  const beside = matter.works.filter(
    (other) =>
      other.id !== event.workId &&
      holdsWorkspace(other) &&
      sameProject(other.project, work?.project ?? null),
  );
  return [
    event.kind === "failed"
      ? `${title}出错了：${work?.note || "没有说明原因"}`
      : event.kind === "interrupted"
        ? `应用关过，${title}当时还没做完。先看它做到哪了，再让它接着做。`
        : `${title}停下了。`,
    ...(event.userSaid.length
      ? [
          `用户这期间在这个会话里说了：\n${event.userSaid.map((said) => `> ${said.replace(/\n/g, "\n> ")}`).join("\n")}\n先分清是改了要求、只是问一句，还是在指点做法。改了要求的，别的会话做的和已经记成做到的标准也要跟着核对。`,
        ]
      : []),
    ...(event.isReviewWithdrawn
      ? [
          "这件事本来在等用户验收，他又在会话里说了话，验收先撤下了。弄清之后重新请他验收，或接着做。",
        ]
      : []),
    ...(beside.length
      ? [
          `同一个项目里「${beside.map(({ title }) => title).join("」「")}」也在改，看有没有互相覆盖。`,
        ]
      : []),
    ...(event.dropped
      ? [
          `你原来想对它说、还没发出的话已经作废，需要的话重新说：${event.dropped}`,
        ]
      : []),
    ...(work?.reply ? [`它最后说：\n${work.reply}`] : []),
  ].join("\n\n");
};

export function wakeNote(
  matter: Matter,
  events: readonly WorkEvent[],
  { label, stance, permissions }: Judgment,
): string {
  const { allowed, asks } = decisionRules(permissions);
  const rule = ({ id, action }: Permission) => `[${id}] ${action}`;
  return [
    "这次是程序叫你来看的，用户不一定在。",
    ...(events.length
      ? []
      : [
          "应用关过，你上次可能没看完。没有返回结果的那一步不算做过，现在工具可以正常用了：该核对的重新核对、该说的重新说，不用跟用户解释重启的事。",
        ]),
    ...events.map((event) => eventText(matter, event)),
    ...(matter.waiting?.kind === "question" || matter.waiting?.kind === "review"
      ? [
          "你之前问用户的还挂在「等你」里。已经不用他定了的，用 matter_update 的 isSettled 撤下；情况变了的，用 matter_ask 重新问。",
        ]
      : []),
    `现在的记录：\n${describeMatter(matter)}`,
    [
      `放手程度（${label}）：${stanceLabel(stance)}。${stanceRules[stance]}`,
      ...(allowed.length
        ? [`用户授权你自己定的几类：${allowed.map(rule).join("；")}`]
        : []),
      ...(asks.length
        ? [`用户要你问他的几类：${asks.map(rule).join("；")}`]
        : []),
    ].join("\n"),
    "看清楚之后落到一处：让会话接着做、问用户，或结束。最后用一两句话写给用户看：现在怎么样、你做了什么。",
  ].join("\n\n");
}

/** 用户在对话里看到的那一行。 */
export function wakeLine(matter: Matter, events: readonly WorkEvent[]): string {
  if (!events.length) return "应用重新打开了，接着看这件事";
  const names = [
    ...new Set(
      events.map(
        ({ workId }) =>
          `「${matter.works.find(({ id }) => id === workId)?.title ?? workId}」`,
      ),
    ),
  ].join("、");
  if (events.some(({ kind }) => kind === "failed"))
    return `${names}出错了，来看一下`;
  if (events.some(({ kind }) => kind === "interrupted"))
    return `应用重新打开了，${names}还没做完`;
  return events.some(({ userSaid }) => userSaid.length)
    ? `${names}停下了，你在里面说过话`
    : `${names}停下了，来核对`;
}

export interface WakeUsage {
  readonly day: string;
  readonly used: number;
}
const dayOf = (at: number) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
};

export function createWaker(deps: {
  readonly matters: MatterStore;
  readonly actions: Pick<MatterActions, "wait" | "askAgain">;
  readonly threads: Pick<Threads, "ask" | "ensure" | "isRunning" | "store">;
  readonly settings: () => Pick<SupervisorSettings, "isAuto" | "dailyLimit">;
  readonly judgmentOf: (matter: Matter) => Judgment;
  readonly readUsage: () => WakeUsage | null;
  readonly writeUsage: (usage: WakeUsage) => void;
  /** 要用户处理：提醒他。 */
  readonly onNeedsUser: (matter: Matter) => void;
  readonly isExiting?: () => boolean;
  readonly timeoutMs?: number;
}) {
  const { matters, actions, threads } = deps;
  const timeoutMs = deps.timeoutMs ?? 10 * 60_000;
  const store = createStore<{
    /** 正在看的事项。 */
    readonly looking: string | null;
    readonly pending: readonly string[];
  }>(() => ({ looking: null, pending: [] }));
  const waiting = new Map<string, WorkEvent[]>();
  let disposed = false;
  let isBusy = false;

  const usedToday = () => {
    const usage = deps.readUsage();
    return usage?.day === dayOf(matters.now()) ? usage.used : 0;
  };
  const showPending = () => store.setState({ pending: [...waiting.keys()] });

  function wake(matterId: string, event?: WorkEvent) {
    if (disposed || deps.isExiting?.()) return;
    const events = waiting.get(matterId) ?? [];
    waiting.delete(matterId);
    // 同一个会话的几次变化，用户说过的话都留着，情况以最后一次为准。
    const same = events.find(({ workId }) => workId === event?.workId);
    waiting.set(matterId, [
      ...events.filter((item) => item !== same),
      ...(event
        ? [
            {
              ...event,
              userSaid: [...(same?.userSaid ?? []), ...event.userSaid],
              ...((event.dropped ?? same?.dropped)
                ? { dropped: event.dropped ?? same?.dropped }
                : {}),
              ...((event.isReviewWithdrawn ?? same?.isReviewWithdrawn)
                ? { isReviewWithdrawn: true as const }
                : {}),
            },
          ]
        : []),
    ]);
    showPending();
    void pump();
  }

  async function handOver(
    matterId: string,
    text: string,
    kind: "failed" | "limit",
  ) {
    await actions.wait(matterId, { kind, text });
    const latest = matters.get(matterId);
    if (latest) deps.onNeedsUser(latest);
  }

  async function pump(): Promise<void> {
    if (isBusy || disposed) return;
    isBusy = true;
    try {
      for (;;) {
        // 用户正在哪个对话里说话，就先看别的；都在忙就等下一次。
        const next = [...waiting.keys()].find((id) => !threads.isRunning(id));
        if (next === undefined || disposed || deps.isExiting?.()) return;
        const events = waiting.get(next) ?? [];
        waiting.delete(next);
        showPending();
        store.setState({ looking: next });
        try {
          await look(next, events);
        } finally {
          store.setState({ looking: null });
        }
      }
    } finally {
      isBusy = false;
    }
  }

  async function look(matterId: string, events: readonly WorkEvent[]) {
    await matters.settled();
    const matter = matters.get(matterId);
    if (!matter || !isOpen(matter) || !matter.approved) return;
    // 会话又在做了：等它停下再看。
    const current = events.filter((event) => {
      const status = matter.works.find(({ id }) => id === event.workId)?.status;
      return (
        status !== "running" && status !== "closed" && status !== "stopped"
      );
    });
    if (events.length ? !current.length : hasMovingWork(matter)) return;
    const { isAuto, dailyLimit } = deps.settings();
    const used = usedToday();
    if (!isAuto || (dailyLimit > 0 && used >= dailyLimit)) {
      await handOver(
        matterId,
        `${wakeLine(matter, current)}。${isAuto ? "今天的自动推进次数用完了" : "没有开自动推进"}，说一声我就接着看。`,
        "limit",
      );
      return;
    }
    deps.writeUsage({ day: dayOf(matters.now()), used: used + 1 });
    try {
      await threads.ensure(matter.id, matter.title);
      await threads.ask(
        matter.id,
        {
          visible: wakeLine(matter, current),
          folded: wakeNote(matter, current, deps.judgmentOf(matter)),
          trigger: {
            kind: "work",
            text: wakeLine(matter, current),
          },
        },
        timeoutMs,
      );
    } catch (cause) {
      if (disposed || deps.isExiting?.()) return;
      await handOver(
        matterId,
        `Supervisor 没能看：${describeUnknownError(cause)}`,
        "failed",
      );
    }
  }

  /** 事项对话里一轮结束：没有落到任何一处的，转成等用户，不悄悄停住。 */
  async function settle(turn: EndedTurn) {
    await matters.settled();
    const matter = matters.get(turn.threadId);
    if (!matter || !isOpen(matter) || !matter.approved || deps.isExiting?.())
      return;
    const isMoving = hasMovingWork(matter) || waiting.has(matter.id);
    if (matter.waiting) {
      if (turn.trigger.kind !== "user" && !isMoving) deps.onNeedsUser(matter);
      return;
    }
    if (isMoving) return;
    // 他在这一轮里说过话，已经知道情况；后台来看的才算有新情况。
    const said = turn.trigger.kind === "user" ? turn.trigger.text : "";
    if (turn.outcome !== "failed" && (await actions.askAgain(matter.id, said)))
      return;
    const reason =
      turn.outcome === "completed"
        ? turn.reply || "看过了，没有写下结论"
        : turn.outcome === "cancelled"
          ? "你让它停下了。要接着推进，说一声就行。"
          : `没能看完：${turn.error || "Agent 出错"}`;
    await actions.wait(matter.id, {
      kind: turn.outcome === "failed" ? "failed" : "question",
      ...(said && turn.outcome !== "failed" ? { isHeard: true as const } : {}),
      text: reason.length > 400 ? `${reason.slice(0, 400)}…` : reason,
    });
    const latest = matters.get(matter.id);
    if (latest && turn.trigger.kind !== "user") deps.onNeedsUser(latest);
  }

  // 对话空下来了，看排着的。
  const stop = threads.store.subscribe((next, previous) => {
    if (next.running !== previous.running && waiting.size) void pump();
  });

  return {
    store,
    wake,
    settle,
    usedToday,
    dispose: () => {
      disposed = true;
      stop();
    },
  };
}

export type Waker = ReturnType<typeof createWaker>;
