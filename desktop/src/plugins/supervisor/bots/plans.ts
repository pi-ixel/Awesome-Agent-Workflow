/** 正在写的几份稿子：每段对话一份，先写盘再生效。建成的另存一份，留在当时那段对话里。 */
import { createStore } from "zustand/vanilla";
import type { TaskSchedule } from "../../scheduledTasks/service.ts";
import type { DocStore } from "../storage/docs.ts";
import type { BotLifecycle } from "./lifecycle.ts";
import { parseLook, type Bot, type BotLook } from "./model.ts";
import {
  draftOf,
  editsText,
  findPlace,
  revisePlan,
  type BotPlan,
} from "./plan.ts";

const kind = "botPlan";

export interface PlansState {
  readonly plans: Readonly<Record<string, BotPlan>>;
  /** 照着建成了的，旧的在前；同一段对话里可以有几份。 */
  readonly made: readonly BotPlan[];
}
/** 同一段对话再写新的一份时不会盖掉它。 */
const madeId = (botId: string) => `made-${botId}`;
const withMade = (made: readonly BotPlan[], plan: BotPlan) =>
  plan.status === "made" && plan.botId
    ? [...made.filter(({ botId }) => botId !== plan.botId), plan].sort(
        (a, b) => a.at - b.at,
      )
    : made;
const isPlan = (value: unknown): value is BotPlan => {
  const plan = value as Partial<BotPlan> | null;
  return (
    typeof plan?.threadId === "string" &&
    typeof plan.name === "string" &&
    plan.look !== null &&
    typeof plan.look === "object" &&
    plan.notes !== null &&
    typeof plan.notes === "object" &&
    [
      plan.parts,
      plan.facts,
      plan.takes,
      plan.leaves,
      plan.tools,
      plan.basics,
      plan.sources,
      plan.asks,
      plan.timers,
      plan.settled,
    ].every(Array.isArray)
  );
};

export function createPlans(deps: {
  readonly docs: DocStore;
  readonly lifecycle: Pick<BotLifecycle, "create">;
  readonly scheduleText: (schedule: TaskSchedule) => string;
  readonly now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const store = createStore<PlansState>(() => ({ plans: {}, made: [] }));
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  };
  /** 这段对话里的稿子，不管还开不开着。 */
  const latest = (threadId: string) => store.getState().plans[threadId];
  const get = (threadId: string): BotPlan | undefined => {
    const plan = latest(threadId);
    return plan?.status === "open" ? plan : undefined;
  };
  const show = (plan: BotPlan) =>
    store.setState(({ plans, made }) => ({
      plans: { ...plans, [plan.threadId]: plan },
      made: withMade(made, plan),
    }));
  const save = (plan: BotPlan) =>
    deps.docs.put(
      kind,
      [
        plan.threadId,
        ...(plan.status === "made" && plan.botId ? [madeId(plan.botId)] : []),
      ].map((id) => ({ id, state: plan.status, at: plan.at, data: plan })),
    );
  const need = (threadId: string): BotPlan => {
    const plan = get(threadId);
    if (!plan) throw new Error("这段对话里没有写着的稿子");
    return plan;
  };
  const close = (
    threadId: string,
    status: "made" | "dropped",
    botId?: string,
  ) =>
    enqueue(async () => {
      const plan = get(threadId);
      if (!plan) return;
      const next: BotPlan = {
        ...plan,
        status,
        notes: {},
        at: now(),
        ...(botId ? { botId } : {}),
      };
      await save(next);
      show(next);
    });

  /** 写的几处已经交给它，它还没改完。 */
  const sent = new Set<string>();
  /** 用户写在一处的话：马上显示，写盘排着。 */
  function note(threadId: string, place: string, text: string | undefined) {
    const plan = get(threadId);
    if (!plan || !findPlace(plan, place)) return;
    sent.delete(threadId);
    const notes = { ...plan.notes };
    if (text === undefined) delete notes[place];
    else notes[place] = text;
    const next: BotPlan = { ...plan, notes };
    show(next);
    void enqueue(async () => {
      const current = get(threadId);
      if (current) await save(current);
    }).catch(() => {});
  }

  /** 在稿子上直接调整形象：马上显示，写盘排着，改稿时保留。 */
  function setLook(threadId: string, look: BotLook) {
    const plan = get(threadId);
    if (!plan) return;
    const next: BotPlan = { ...plan, look };
    show(next);
    void enqueue(async () => {
      const current = get(threadId);
      if (current) await save(current);
    }).catch(() => {});
  }

  const making = new Map<string, Promise<Bot>>();

  return {
    store,
    get,
    latest,
    note,
    setLook,
    load: () =>
      enqueue(async () => {
        const { docs } = await deps.docs.list({ kind });
        const saved = docs.flatMap(({ id, data }) =>
          isPlan(data)
            ? [{ id, plan: { ...data, look: parseLook(data.look) } }]
            : [],
        );
        store.setState({
          plans: Object.fromEntries(
            saved
              .filter(({ id, plan }) => id === plan.threadId)
              .map(({ id, plan }) => [id, plan]),
          ),
          made: saved.reduce<readonly BotPlan[]>(
            (made, { plan }) => withMade(made, plan),
            [],
          ),
        });
      }),
    /** 交来新的一版；和上一版比出动了哪里。 */
    put: (
      plan: Omit<BotPlan, "at" | "status" | "notes" | "settled" | "facts">,
    ) =>
      enqueue(async () => {
        const next = revisePlan(
          {
            ...plan,
            facts: [],
            notes: {},
            settled: [],
            status: "open",
            at: now(),
          },
          get(plan.threadId),
          deps.scheduleText,
        );
        await save(next);
        sent.delete(plan.threadId);
        show(next);
        return next;
      }),
    drop: (threadId: string) => close(threadId, "dropped"),
    /** 说给它听的一份：写的几处已经单独交过去的，不再随别的话说一遍。 */
    unsent: (threadId: string) => {
      const plan = get(threadId);
      return plan && sent.has(threadId) ? { ...plan, notes: {} } : plan;
    },
    /** 把写的几处合成他说的一句话交出去；没写就为空。 */
    send: (threadId: string) => {
      const plan = get(threadId);
      const words = plan ? editsText(plan) : "";
      if (words) sent.add(threadId);
      return words;
    },
    /** 没送到：还算没交。 */
    unsend: (threadId: string) => void sent.delete(threadId),
    /** 照稿子建；连点两下只建一个。 */
    make(threadId: string): Promise<Bot> {
      const known = making.get(threadId);
      if (known) return known;
      const made = (async () => {
        const bot = await deps.lifecycle.create(draftOf(need(threadId), now()));
        await close(threadId, "made", bot.id);
        return bot;
      })().finally(() => making.delete(threadId));
      making.set(threadId, made);
      return made;
    },
    settled: () => queue.then(() => undefined),
  };
}

export type Plans = ReturnType<typeof createPlans>;
