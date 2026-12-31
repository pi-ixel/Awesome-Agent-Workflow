/**
 * 事项上的动作：人在界面上点的，和 Supervisor 用工具做的，走同一套。
 * 每个动作写明是谁做的、凭什么，记进经过里。
 */
import type { Outcome } from "../ledger/ledger.ts";
import type { WorkRunner } from "../works/runner.ts";
import {
  isOpen,
  isUpward,
  type Criterion,
  type Matter,
  type MatterDecision,
  type MatterTerms,
  type Waiting,
} from "./model.ts";
import { nextNumber } from "./numbers.ts";
import { sharedTerms, type TermsShift } from "./sharedTerms.ts";
import { traced, type MatterStore } from "./store.ts";

export type Actor = "user" | "supervisor";

const newId = (prefix: string) =>
  `${prefix}-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
export const newMatterId = () => newId("m");

/** 改写后的标准：内容没变的保留核对结果，改了的重新核对；去掉过的编号不再用。 */
export function mergeCriteria(
  { criteria, changes }: Pick<Matter, "criteria" | "changes">,
  wanted: readonly { readonly id?: string; readonly text: string }[],
): readonly Criterion[] {
  let next = nextNumber(
    [
      ...criteria,
      ...changes.flatMap(({ before, after }) => [
        ...before.criteria,
        ...after.criteria,
      ]),
    ].map(({ id }) => id),
  );
  return wanted.map(({ id, text }): Criterion => {
    const same =
      criteria.find((item) => item.id === id) ??
      criteria.find((item) => item.text === text);
    if (same)
      return same.text === text
        ? same
        : { ...blank(same.id), text, ...(same.of ? { of: same.of } : {}) };
    return { ...blank(`c${next++}`), text };
  });
}
const blank = (id: string): Criterion => ({
  id,
  text: "",
  state: "open",
  note: "",
});

const termsOf = ({ title, goal, criteria }: MatterTerms): MatterTerms => ({
  title,
  goal,
  criteria,
});
const sameTerms = (a: MatterTerms, b: MatterTerms) =>
  a.title === b.title &&
  a.goal === b.goal &&
  a.criteria.length === b.criteria.length &&
  a.criteria.every((item, index) => item.text === b.criteria[index]!.text);

const agreement =
  /^(行|好|可以|没问题|同意|就这么|就这样|按你说的|照你说的|嗯|对|是的|ok|yes|加|装|改|开始)/i;
const longestAgreement = 12;
/** 只说了一句行：照它打算的办，不算他改了什么。 */
const isAgreement = (said: string) =>
  [...said.trim()].length <= longestAgreement &&
  agreement.test(said.trim()) &&
  !/[？?]|不|别|但/.test(said);

/** Bot 交回来的：做成了什么、凭什么、要留意什么、接着还要谁做什么。 */
export type Handover = Pick<
  Waiting,
  "deliverables" | "attention" | "next" | "isAccepted"
> & { readonly result: string };

export function createMatterActions(deps: {
  readonly matters: MatterStore;
  readonly runner: Pick<WorkRunner, "pump" | "stop">;
  /** 由负责的 Bot 亲自做，不用安排会话。 */
  readonly isOwnWork?: (matter: Matter) => boolean;
  /** 不用它再说了：它正在这件事的对话里回复时停下。 */
  readonly hush?: (id: string) => void;
  /** 用户在 Bot 那边改了要求，交代它的那件事已经跟着改了，叫 Supervisor 看看别的几份。 */
  readonly onTermsShared?: (matterId: string, shift: TermsShift) => void;
  /** 用户在 Bot 那边定了一件事，别的几份可能用得上。 */
  readonly onDecided?: (
    matterId: string,
    workId: string,
    words: readonly string[],
  ) => void;
  /** 决定的后来：用户通过、照建议回了，或自己回了话；said 是他的原话。 */
  readonly onHandled?: (
    recordId: string,
    outcome: Outcome,
    said?: string,
  ) => void;
  readonly onApproved?: (matter: Matter) => void;
  /** next 是做完之后还要别人接着做的；交回给交代它的那件事的，不在这里说。 */
  readonly onEnded?: (matter: Matter, next?: string) => void;
  readonly onReopened?: (matter: Matter) => void;
}) {
  const { matters } = deps;
  const must = (id: string) => {
    const matter = matters.get(id);
    if (!matter) throw new Error("没有这个事项");
    return matter;
  };
  const handled = (matter: Matter, outcome: Outcome, said?: string) => {
    const recordId = matter.waiting?.recordId ?? matter.answeredRecordId;
    if (recordId) deps.onHandled?.(recordId, outcome, said);
  };

  async function approve(id: string, basis: string) {
    const matter = must(id);
    if (matter.approved) return;
    if (!matter.goal || !matter.criteria.length)
      throw new Error("目标和完成标准还没有写清");
    if (!matter.works.length && !deps.isOwnWork?.(matter))
      throw new Error("还没有安排由谁来做");
    const saved = await matters.change(id, (current) => ({
      ...traced(current, { at: matters.now(), by: "user", text: basis }),
      approved: { at: matters.now(), basis },
      isIdea: undefined,
      waiting: undefined,
    }));
    if (saved) deps.onApproved?.(saved);
    void deps.runner.pump();
  }

  /** 改名称、目标或标准，留下改动前后。 */
  async function changeTerms(
    id: string,
    wanted: {
      readonly title?: string;
      readonly goal?: string;
      readonly criteria?: readonly {
        readonly id?: string;
        readonly text: string;
      }[];
    },
    by: Actor,
    basis: string,
  ): Promise<boolean> {
    let isChanged = false;
    let before: Matter | undefined;
    const saved = await matters.change(id, (matter) => {
      before = matter;
      const after: MatterTerms = {
        title: wanted.title?.trim() || matter.title,
        goal: wanted.goal?.trim() || matter.goal,
        criteria: wanted.criteria
          ? mergeCriteria(matter, wanted.criteria)
          : matter.criteria,
      };
      if (sameTerms(matter, after)) return null;
      isChanged = true;
      return {
        ...traced(matter, {
          at: matters.now(),
          by,
          text: `改了要求：${basis}`,
        }),
        ...after,
        next: matter.next + 1,
        changes: [
          ...matter.changes,
          {
            id: `v${matter.next}`,
            at: matters.now(),
            by,
            basis,
            before: termsOf(matter),
            after,
          },
        ],
      };
    });
    if (isChanged && before && saved)
      await shareTerms(before, saved, by, basis);
    return isChanged;
  }

  /**
   * 定下的事，原来那件事和交给 Bot 的几份都记上：别的几份用得上，收下时也不会再问一遍。
   * isByUser 是用户在 Bot 那边刚定的，叫 Supervisor 看看要不要告诉已经在做的几份。
   */
  async function shareDecisions(
    id: string,
    decided: readonly MatterDecision[],
    isByUser: boolean,
  ) {
    const matter = matters.get(id);
    if (!matter || !decided.length) return;
    const parent = matter.parent && matters.get(matter.parent.matterId);
    const top = parent && isOpen(parent) ? parent : matter;
    const add = (one: string) =>
      matters.change(one, (current) => {
        const fresh = decided.filter(
          ({ text }) => !current.decisions.some((old) => old.text === text),
        );
        return !isOpen(current) || !fresh.length
          ? null
          : {
              ...current,
              decisions: [
                ...current.decisions,
                ...fresh.map((item, index) => ({
                  ...item,
                  id: `d${current.next + index}`,
                })),
              ],
              next: current.next + fresh.length,
            };
      });
    if (top !== matter) await add(top.id);
    const others = top.works.filter(
      ({ matterId, id: workId }) =>
        matterId !== id && workId !== matter.parent?.workId,
    );
    for (const { matterId } of others) if (matterId) await add(matterId);
    // 还没开始的，开始时会带上；都没有别的份，等交回时再看。
    if (
      isByUser &&
      top !== matter &&
      others.some(
        ({ status }) => !["planned", "queued", "stopped"].includes(status),
      )
    )
      deps.onDecided?.(
        top.id,
        matter.parent!.workId,
        decided.map(({ text }) => text),
      );
  }

  /** 一件事和它交给 Bot 的几份，说的是同一条标准时一起变，不靠谁记得去改另一边。 */
  async function shareTerms(
    before: Matter,
    after: Matter,
    by: Actor,
    basis: string,
  ) {
    for (const shift of sharedTerms(before, after, matters.get)) {
      const { matterId, update, words } = shift;
      const other = matters.get(matterId);
      if (!other || !isOpen(other)) continue;
      const saved = await matters.change(matterId, (current) => {
        const next = update(current);
        return next === current
          ? null
          : {
              ...traced(next, {
                at: matters.now(),
                by,
                text: `${shift.isUp ? "跟着那边改了要求" : "要求变了"}：${basis}`,
              }),
              next: current.next + 1,
              changes: [
                ...current.changes,
                {
                  id: `v${current.next}`,
                  at: matters.now(),
                  by,
                  basis,
                  before: termsOf(current),
                  after: termsOf(next),
                },
              ],
            };
      });
      if (!shift.isUp || !saved) continue;
      if (shift.link) await matters.change(after.id, shift.link);
      deps.onTermsShared?.(matterId, { ...shift, words, basis });
      // 原来那件事变了，它交给别的 Bot 的几份里同一条也跟着变。
      await shareTerms(other, saved, by, basis);
    }
  }

  /** 停下来等用户；有执行会话在做时照样做着。 */
  async function wait(id: string, waiting: Omit<Waiting, "at">) {
    await matters.note(id, (matter) =>
      isOpen(matter)
        ? {
            ...traced(matter, {
              at: matters.now(),
              by:
                waiting.kind === "question" ||
                waiting.kind === "review" ||
                isUpward(waiting.kind)
                  ? "supervisor"
                  : "system",
              text: `${waiting.kind === "handed" ? "交回" : waiting.kind === "upward" ? "问 Supervisor" : "找用户"}：${waiting.text}`,
            }),
            waiting: { ...waiting, at: matters.now() },
            ...(waiting.kind === "review"
              ? { reviews: (matter.reviews ?? 0) + 1 }
              : {}),
            answeredRecordId: undefined,
            // 只是没看完或到了上限，问题还在。
            asked:
              waiting.kind === "question" || waiting.kind === "review"
                ? undefined
                : matter.asked,
          }
        : null,
    );
  }

  /** Bot 做完交回：停在等交代它的一方核对，那边收下才算结束。 */
  const handBack = (id: string, { result, ...rest }: Handover) =>
    wait(id, { kind: "handed", text: result, result, ...rest });

  /** 照他说的办了：那个问题定下来了。 */
  const decided = (id: string) =>
    matters.note(
      id,
      (matter) => (matter.asked ? { ...matter, asked: undefined } : null),
      { isQuiet: true },
    );

  /** 问过他的不用他定了：处理完了，或情况变了。要不要开始、会话在等授权的不归这里管。 */
  async function unask(id: string): Promise<boolean> {
    let isAsked = false;
    await matters.change(id, (matter) => {
      const { waiting } = matter;
      isAsked =
        waiting !== undefined &&
        waiting.kind !== "start" &&
        waiting.kind !== "session" &&
        waiting.kind !== "stopped" &&
        waiting.kind !== "handed";
      return isAsked
        ? {
            ...traced(matter, {
              at: matters.now(),
              by: "supervisor",
              text: "问你的那件事不用等了",
            }),
            waiting: undefined,
            asked: undefined,
          }
        : null;
    });
    return isAsked;
  }

  /** 他回了话，事情还没定下来（反问、“我去办”）：接着等他，带上他说的，不再催。 */
  async function askAgain(id: string, said: string): Promise<boolean> {
    let isAsked = false;
    await matters.note(id, (matter) => {
      if (!matter.asked || matter.waiting || !isOpen(matter)) return null;
      isAsked = true;
      return {
        ...matter,
        waiting: {
          ...matter.asked,
          ...(said ? { said, isHeard: true as const } : {}),
        },
        asked: undefined,
      };
    });
    return isAsked;
  }

  /** 他说晚点再说、先放着：不催了，问题还留着，等他再提起。 */
  async function shelve(id: string, said: string): Promise<boolean> {
    let isShelved = false;
    await matters.note(id, (matter) => {
      const waiting = matter.waiting ?? matter.asked;
      if (!waiting || isUpward(waiting.kind) || !isOpen(matter)) return null;
      isShelved = true;
      return {
        ...traced(matter, {
          at: matters.now(),
          by: "user",
          text: `先放着${said ? `：${said}` : ""}`,
        }),
        waiting: { ...waiting, isHeard: true, ...(said ? { said } : {}) },
        asked: undefined,
      };
    });
    return isShelved;
  }

  /** 用户回应了：不再等他。said 是他的原话。 */
  async function answered(id: string, said = "") {
    const matter = matters.get(id);
    if (!matter) return;
    const { waiting } = matter;
    if (!waiting) {
      if (matter.asked?.recordId)
        deps.onHandled?.(matter.asked.recordId, "replied", said);
      return;
    }
    if (waiting.kind === "start") return;
    // 会话自己在等授权的，要到会话里处理；停下的要明确说接着做。
    if (waiting.kind === "session" || waiting.kind === "stopped") return;
    // 已经交回或在问交代它的一方：他说一句不等于那边答了，由 Bot 看着办。
    if (isUpward(waiting.kind)) return;
    handled(matter, isAgreement(said) ? "followed" : "replied", said);
    await matters.note(id, (current) => ({
      ...current,
      waiting: undefined,
      answeredRecordId:
        waiting.kind === "review" ? waiting.recordId : undefined,
      asked: waiting.recordId ? waiting : current.asked,
      works: current.works.map((work) => ({ ...work, pushes: 0 })),
    }));
  }

  async function finish(
    id: string,
    outcome: NonNullable<Matter["outcome"]>,
    result: string,
    by: Actor,
    {
      recordId,
      said,
      isFromParent = false,
      handover = {},
    }: {
      readonly recordId?: string;
      readonly said?: string;
      /** 交代它的那件事收下了，或结束了。 */
      readonly isFromParent?: boolean;
      /** 用户通过之后要交回的，带上这些。 */
      readonly handover?: Partial<Omit<Handover, "result">>;
    } = {},
  ) {
    const matter = must(id);
    if (!isOpen(matter)) return;
    if (by === "user") {
      if (outcome === "completed") handled(matter, "accepted", said);
      else handled(matter, "replied", said ?? "不做了");
    }
    const { parent } = matter;
    // 用户在 Bot 那边通过了结果：交回给交代它的那件事，由那边收下。
    if (parent && outcome === "completed" && !isFromParent) {
      // 他说了“可以”之后，等他看的那份先收在 asked 里。
      const shown = matter.waiting ?? matter.asked;
      if (shown?.kind === "handed") return;
      const { deliverables, attention, next } = { ...shown, ...handover };
      await handBack(id, {
        result: result || shown?.result || shown?.text || matter.goal,
        ...(deliverables ? { deliverables } : {}),
        ...(attention ? { attention } : {}),
        ...(next ? { next } : {}),
        isAccepted: true,
      });
      return;
    }
    for (const work of matter.works)
      if (
        work.how !== "bot" &&
        (work.status === "running" || work.status === "waiting")
      )
        await deps.runner.stop(id, work.id, "supervisor", "事项结束了");
    if (isFromParent) deps.hush?.(id);
    const saved = await matters.change(id, (current) => ({
      ...traced(current, {
        at: matters.now(),
        by,
        text:
          outcome === "completed"
            ? by === "user"
              ? "通过了结果"
              : `完成：${result}`
            : `不做了${result ? `：${result}` : ""}`,
      }),
      outcome,
      result:
        result ||
        current.waiting?.result ||
        current.result ||
        current.waiting?.text ||
        "",
      waiting: undefined,
      works: current.works.map((work) => ({
        ...work,
        status: "closed" as const,
        outbox: undefined,
      })),
      isUnseen: by === "supervisor" && !isFromParent ? true : undefined,
      ...(recordId ? { endRecordId: recordId } : {}),
    }));
    if (saved)
      deps.onEnded?.(
        saved,
        handover.next ?? (matter.waiting ?? matter.asked)?.next,
      );
    // 这边先结束，再停交给 Bot 的几份，免得它们的变化又把人叫来。
    for (const child of childrenOf(id))
      await finish(
        child.id,
        outcome,
        outcome === "completed" ? (child.waiting?.result ?? "") : result,
        "supervisor",
        { isFromParent: true },
      );
    void deps.runner.pump();
  }

  const childrenOf = (id: string) =>
    matters.store
      .getState()
      .items.filter((item) => item.parent?.matterId === id && isOpen(item));

  /** 原来那件事已经结束、它交出去的还开着：上次结束到一半应用就关了。 */
  async function closeOrphans() {
    for (const item of matters.store.getState().items) {
      const parent = item.parent && matters.get(item.parent.matterId);
      if (isOpen(item) && parent?.outcome)
        await finish(item.id, parent.outcome, "", "supervisor", {
          isFromParent: true,
        });
    }
  }

  /** 结束了又要接着做。 */
  async function reopen(id: string) {
    const matter = must(id);
    if (isOpen(matter)) return;
    if (matter.endRecordId) deps.onHandled?.(matter.endRecordId, "withdrawn");
    const saved = await matters.change(id, (current) => ({
      ...traced(current, { at: matters.now(), by: "user", text: "重新打开" }),
      outcome: undefined,
      endRecordId: undefined,
      // 执行会话、交给 Bot 的那一份还在，说一句就能接着做。
      works: current.works.map((work) =>
        work.session || work.matterId
          ? { ...work, status: "idle" as const, pushes: 0 }
          : work,
      ),
    }));
    if (saved) deps.onReopened?.(saved);
  }

  const markSeen = (id: string) =>
    matters.note(
      id,
      (matter) => (matter.isUnseen ? { ...matter, isUnseen: undefined } : null),
      { isQuiet: true },
    );

  return {
    approve,
    changeTerms,
    shareDecisions,
    wait,
    handBack,
    decided,
    unask,
    askAgain,
    shelve,
    answered,
    finish,
    closeOrphans,
    reopen,
    markSeen,
  };
}

export type MatterActions = ReturnType<typeof createMatterActions>;
