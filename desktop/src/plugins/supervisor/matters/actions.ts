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

/** 改写后的标准：内容没变的保留核对结果，改了的重新核对。 */
export function mergeCriteria(
  matter: Pick<Matter, "criteria" | "next">,
  wanted: readonly { readonly id?: string; readonly text: string }[],
): { readonly criteria: readonly Criterion[]; readonly next: number } {
  let { next } = matter;
  const criteria = wanted.map(({ id, text }): Criterion => {
    const same =
      matter.criteria.find((item) => item.id === id) ??
      matter.criteria.find((item) => item.text === text);
    if (same) return same.text === text ? same : { ...blank(same.id), text };
    return { ...blank(`c${next++}`), text };
  });
  return { criteria, next };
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

export function createMatterActions(deps: {
  readonly matters: MatterStore;
  readonly runner: Pick<WorkRunner, "pump" | "stop">;
  /** 决定的后来：用户通过、照建议回了，或另有安排。 */
  readonly onHandled?: (recordId: string, outcome: Outcome) => void;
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
  const handled = (matter: Matter, outcome: Outcome) => {
    const recordId = matter.waiting?.recordId ?? matter.answeredRecordId;
    if (recordId) deps.onHandled?.(recordId, outcome);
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

  /** 改名称、目标或标准，留下改动前后，可以撤回。 */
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
      const merged = wanted.criteria
        ? mergeCriteria(matter, wanted.criteria)
        : { criteria: matter.criteria, next: matter.next };
      const after: MatterTerms = {
        title: wanted.title?.trim() || matter.title,
        goal: wanted.goal?.trim() || matter.goal,
        criteria: merged.criteria,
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
        next: merged.next + 1,
        changes: [
          ...matter.changes,
          {
            id: `v${merged.next}`,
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

  /** 撤回一次改动：回到改之前的内容，后来核对过的重新核对。 */
  async function undo(id: string, changeId: string) {
    const matter = must(id);
    const change = matter.changes.find((item) => item.id === changeId);
    if (!change || change.isUndone) throw new Error("这次改动已经撤回过");
    if (matter.changes.some((item) => item.at > change.at && !item.isUndone))
      throw new Error("之后又改过，请先撤回后面的改动");
    await matters.change(id, (current) => ({
      ...traced(current, {
        at: matters.now(),
        by: "user",
        text: `撤回了改动：${change.basis}`,
      }),
      ...change.before,
      changes: current.changes.map((item) =>
        item.id === changeId ? { ...item, isUndone: true as const } : item,
      ),
    }));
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
            isUnseen: true,
          }
        : null,
    );
  }

  /** 用户回应了：不再等他。 */
  async function answered(id: string, outcome: Outcome = "overridden") {
    const matter = matters.get(id);
    if (!matter?.waiting || matter.waiting.kind === "start") return;
    // 会话自己在等授权的，要到会话里处理；停下的要明确说接着做。
    if (matter.waiting.kind === "session" || matter.waiting.kind === "stopped")
      return;
    handled(matter, outcome);
    await matters.note(id, (current) => ({
      ...current,
      waiting: undefined,
      answeredRecordId:
        current.waiting?.kind === "review"
          ? current.waiting.recordId
          : undefined,
      works: current.works.map((work) => ({ ...work, pushes: 0 })),
    }));
  }

  async function finish(
    id: string,
    outcome: NonNullable<Matter["outcome"]>,
    result: string,
    by: Actor,
    recordId?: string,
  ) {
    const matter = must(id);
    if (!isOpen(matter)) return;
    if (by === "user")
      handled(matter, outcome === "completed" ? "accepted" : "overridden");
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
      ...(by === "supervisor" ? { isUnseen: true as const } : {}),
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
    undo,
    wait,
    answered,
    finish,
    reopen,
    markSeen,
  };
}

export type MatterActions = ReturnType<typeof createMatterActions>;
