/**
 * 交给 Bot 的那一份：在它那边就是一件归它管的事，有自己的对话、标准和会话，走同一套程序。
 *
 * - 交过去时把目标、它负责的标准和已定的决定一起带上，用户同意过一次就够；
 * - 它交回、问问题、用户在那边不做了，都变成原来那件事里这一份的变化；
 * - 收下时，它核对过的证据原样带上来，不用从头再验一遍。
 */
import { newMatterId, type MatterActions } from "../matters/actions.ts";
import {
  isOpen,
  isProven,
  ownersOf,
  type Criterion,
  type Matter,
  type Waiting,
  type Work,
  type WorkStatus,
} from "../matters/model.ts";
import { traced, type MatterStore } from "../matters/store.ts";
import type { Threads } from "../threads/threads.ts";
import { assignText } from "./brief.ts";
import type { WorkEvent } from "./runner.ts";

export interface Delegation {
  /** 在它那边建好这件事，叫它开始；返回那件事的编号。 */
  start(matter: Matter, work: Work): Promise<string>;
  /** 对它说一句。isAnswer：转达用户对它那个问题的回答。 */
  say(
    work: Work,
    text: string,
    options: { readonly isUrgent: boolean; readonly isAnswer: boolean },
  ): Promise<void>;
  /** 停下：它开的会话、它正在说的都停。返回什么时候停的。 */
  stop(work: Work, by: "user" | "supervisor", reason: string): Promise<number>;
  /** 收下它交回的，它那边就此结束。 */
  accept(child: Matter): Promise<void>;
  /** 对它自己的一件事说一句：Supervisor 交去的、用户直接交代的都行。 */
  tell(
    child: Matter,
    text: string,
    options: { readonly isUrgent: boolean; readonly isAnswer: boolean },
  ): Promise<void>;
}

/** 它那边现在怎样，换成原来那件事里这一份的样子。 */
export function botStateOf({ outcome, waiting, result, updatedAt }: Matter): {
  readonly status: WorkStatus;
  readonly note: string;
  readonly reply?: string;
  /** 要告诉 Supervisor 的；at 用来认出是不是同一次。 */
  readonly news?: { readonly kind: WorkEvent["kind"]; readonly at: number };
} {
  if (outcome)
    return outcome === "dropped"
      ? {
          status: "stopped",
          note: result,
          news: { kind: "dropped", at: updatedAt },
        }
      : {
          status: "idle",
          note: "",
          reply: result,
          news: { kind: "handed", at: updatedAt },
        };
  if (!waiting) return { status: "running", note: "" };
  switch (waiting.kind) {
    case "handed":
      return {
        status: "idle",
        note: "",
        reply: waiting.result ?? waiting.text,
        news: { kind: "handed", at: waiting.at },
      };
    case "upward":
      return {
        status: "idle",
        note: "",
        reply: waiting.text,
        news: { kind: "asked", at: waiting.at },
      };
    case "stopped":
      return { status: "stopped", note: waiting.text };
    default:
      return { status: "waiting", note: waiting.text };
  }
}

/**
 * 它核对过的标准，带到原来那件事对应的几条上。
 * 几份都负责的那条，要别的几份也做到了才算。
 */
export function carriedUp(
  matter: Matter,
  work: Work,
  child: Matter,
  get: (id: string) => Matter | undefined,
): readonly Criterion[] {
  const provenIn = (one: Matter | undefined, id: string) =>
    one?.criteria.find((item) => item.of === id && isProven(item));
  return matter.criteria.map((item) => {
    const found = provenIn(child, item.id);
    if (!found?.evidence || isProven(item)) return item;
    const isShared = ownersOf(matter, item.id).some(
      (other) =>
        other.id !== work.id &&
        !(
          other.status === "closed" &&
          (!other.matterId || provenIn(get(other.matterId), item.id))
        ),
    );
    if (isShared) return item;
    return {
      ...item,
      state: "met",
      note: found.note,
      evidence: { ...found.evidence, by: work.bot?.name ?? "Bot" },
      ...(found.checkedAt ? { checkedAt: found.checkedAt } : {}),
    };
  });
}

const goalChars = 60;
/** 交代的第一句，界面上认得出是什么事。 */
const goalOf = ({ task, title }: Work) => {
  const [first = ""] = /^[^。！？\n]+/.exec(task.trim()) ?? [];
  return [...first].length > goalChars
    ? `${[...first].slice(0, goalChars).join("")}…`
    : first || title;
};

export function createDelegation(deps: {
  readonly matters: MatterStore;
  readonly actions: Pick<MatterActions, "finish" | "reopen">;
  readonly stopWork: (
    matterId: string,
    workId: string,
    by: "user" | "supervisor",
    reason: string,
  ) => Promise<void>;
  readonly threads: Pick<Threads, "ensure" | "hush">;
  /** 叫它来看这件事。 */
  readonly wake: (matterId: string, event: WorkEvent) => void;
  /** 还没看的不用看了。 */
  readonly forget: (matterId: string) => void;
  /** 这个 Bot 还在不在。 */
  readonly hasBot: (id: string) => boolean;
}): Delegation {
  const { matters, actions, threads } = deps;
  const childOf = (work: Work): Matter => {
    const child = work.matterId ? matters.get(work.matterId) : undefined;
    if (!child) throw new Error(`「${work.title}」在 Bot 那边的记录找不到了`);
    return child;
  };

  const tell: Delegation["tell"] = async (
    child,
    text,
    { isUrgent, isAnswer },
  ) => {
    if (!isOpen(child)) await actions.reopen(child.id);
    await matters.change(child.id, (current) => ({
      ...traced(current, {
        at: matters.now(),
        by: "system",
        text: `Supervisor 说：${text}`,
      }),
      // 它在等用户的，要是转达用户的话才算有了答案。
      waiting:
        isAnswer || !isForUser(current.waiting) ? undefined : current.waiting,
      ...(isAnswer ? { asked: undefined } : {}),
      works: current.works.map((one) => ({ ...one, pushes: 0 })),
    }));
    deps.wake(child.id, { workId: "", kind: "told", userSaid: [], text });
    if (isUrgent) threads.hush(child.id);
  };

  return {
    tell,

    async start(matter, work) {
      const { bot } = work;
      if (!bot || !deps.hasBot(bot.id))
        throw new Error(
          `「${bot?.name ?? "Bot"}」已经删除了，换一个 Bot 或直接开会话来做`,
        );
      // 上次建好了、还没来得及记下就关了应用的，接着用。
      const existing = matters.store
        .getState()
        .items.find(
          (item) =>
            isOpen(item) &&
            item.parent?.matterId === matter.id &&
            item.parent.workId === work.id,
        );
      if (existing) return existing.id;
      const at = matters.now();
      const own = matter.criteria.filter(({ id }) =>
        ownersOf(matter, id).some((owner) => owner.id === work.id),
      );
      const project = work.project || matter.project;
      const child: Matter = {
        id: newMatterId(),
        owner: bot.id,
        parent: { matterId: matter.id, workId: work.id },
        title: work.title,
        goal: goalOf(work),
        criteria: own.map(({ id, text }, index) => ({
          id: `c${index + 1}`,
          text,
          state: "open",
          note: "",
          of: id,
        })),
        decisions: matter.decisions.map((decision, index) => ({
          ...decision,
          id: `d${index + 1}`,
        })),
        sources: [],
        unsure: [],
        works: [],
        origin: { kind: "supervisor", text: work.task },
        taskId: null,
        ...(project ? { project } : {}),
        approved: { at, basis: matter.approved?.basis ?? "Supervisor 交来的" },
        result: "",
        changes: [],
        trace: [{ at, by: "system", text: "Supervisor 交来的" }],
        next: 1 + matter.decisions.length,
        createdAt: at,
        updatedAt: at,
      };
      await threads.ensure(child.id, child.title);
      await matters.create(child);
      deps.wake(child.id, {
        workId: "",
        kind: "assigned",
        userSaid: [],
        text: assignText(matter, work),
      });
      return child.id;
    },

    say: async (work, text, options) => tell(childOf(work), text, options),

    async stop(work, by, reason) {
      const child = childOf(work);
      const at = matters.now();
      // 先记下停了，它正在说的那一轮结束时就不会再当成没有结论。
      const waiting: Waiting =
        by === "user"
          ? {
              kind: "stopped",
              text: "你让它停下了。要接着做，在这里说一声。",
              at,
            }
          : { kind: "handed", text: `停下了：${reason || "不用接着做"}`, at };
      await matters.note(child.id, (current) =>
        isOpen(current)
          ? {
              ...traced(current, {
                at,
                by: by === "user" ? "user" : "system",
                text: `${by === "user" ? "" : "Supervisor 让它"}停下了${reason ? `：${reason}` : ""}`,
              }),
              waiting,
              asked: undefined,
            }
          : null,
      );
      deps.forget(child.id);
      threads.hush(child.id);
      for (const own of child.works)
        if (["running", "waiting", "queued"].includes(own.status))
          await deps.stopWork(child.id, own.id, by, reason);
      return at;
    },

    accept: (child) =>
      actions.finish(
        child.id,
        "completed",
        child.waiting?.result ?? child.result,
        "supervisor",
        { isFromParent: true },
      ),
  };
}

const isForUser = (waiting: Waiting | undefined) =>
  waiting !== undefined &&
  waiting.kind !== "handed" &&
  waiting.kind !== "upward";
