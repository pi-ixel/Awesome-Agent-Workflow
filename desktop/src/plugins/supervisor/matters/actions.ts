/**
 * 事项上的动作：人在界面上点的，和 Supervisor 用工具做的，走同一套。
 * 每个动作写明是谁做的、凭什么，记进经过里。
 */
import type { Outcome } from "../ledger/ledger.ts";
import type { WorkRunner } from "../works/runner.ts";
import {
  isOpen,
  type Criterion,
  type Matter,
  type MatterTerms,
  type Waiting,
} from "./model.ts";
import { traced, type MatterStore } from "./store.ts";

export type Actor = "user" | "supervisor";

const newId = (prefix: string) =>
  `${prefix}-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
export const newMatterId = () => newId("m");

/** 接着用过的最大编号往下排：原来有 c1 到 c8，新的就是 c9。 */
export const nextNumber = (ids: readonly string[]) =>
  1 + Math.max(0, ...ids.map((id) => Number(/\d+$/.exec(id)?.[0] ?? 0)));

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
    if (same) return same.text === text ? same : { ...blank(same.id), text };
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

export function createMatterActions(deps: {
  readonly matters: MatterStore;
  readonly runner: Pick<WorkRunner, "pump" | "stop">;
  /** 决定的后来：用户通过、照建议回了，或自己回了话；said 是他的原话。 */
  readonly onHandled?: (
    recordId: string,
    outcome: Outcome,
    said?: string,
  ) => void;
  readonly onApproved?: (matter: Matter) => void;
  readonly onEnded?: (matter: Matter) => void;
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
    if (!matter.works.length) throw new Error("还没有安排由谁来做");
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
    await matters.change(id, (matter) => {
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
    return isChanged;
  }

  /** 停下来等用户；有执行会话在做时照样做着。 */
  async function wait(id: string, waiting: Omit<Waiting, "at">) {
    await matters.note(id, (matter) =>
      isOpen(matter)
        ? {
            ...traced(matter, {
              at: matters.now(),
              by:
                waiting.kind === "question" || waiting.kind === "review"
                  ? "supervisor"
                  : "system",
              text: `找用户：${waiting.text}`,
            }),
            waiting: { ...waiting, at: matters.now() },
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
        waiting.kind !== "stopped";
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
      if (!waiting || !isOpen(matter)) return null;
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
    }: { readonly recordId?: string; readonly said?: string } = {},
  ) {
    const matter = must(id);
    if (!isOpen(matter)) return;
    if (by === "user") {
      if (outcome === "completed") handled(matter, "accepted", said);
      else handled(matter, "replied", said ?? "不做了");
    }
    for (const work of matter.works)
      if (work.status === "running" || work.status === "waiting")
        await deps.runner.stop(id, work.id, "supervisor", "事项结束了");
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
      isUnseen: by === "supervisor" ? true : undefined,
      ...(recordId ? { endRecordId: recordId } : {}),
    }));
    if (saved) deps.onEnded?.(saved);
    void deps.runner.pump();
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
      // 执行会话还在，说一句就能接着做。
      works: current.works.map((work) =>
        work.session ? { ...work, status: "idle" as const, pushes: 0 } : work,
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
    wait,
    decided,
    unask,
    askAgain,
    shelve,
    answered,
    finish,
    reopen,
    markSeen,
  };
}

export type MatterActions = ReturnType<typeof createMatterActions>;
