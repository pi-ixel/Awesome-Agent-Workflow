/**
 * 事项的保存：一条一行，逐个排队写入。
 *
 * - 先写盘再更新界面，写不进去时这次改动不生效；
 * - 会话已经发生的变化是事实（isFact），写不进去也照样显示，下次保存时一起写入；
 * - 读出来的内容有坏的就停在只读，不覆盖原数据。
 */
import { createStore } from "zustand/vanilla";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { SupervisorDoc } from "../../host/types.ts";
import type { DocStore } from "../storage/docs.ts";
import {
  parseMatter,
  statusOf,
  withNotice,
  type Matter,
  type MatterStatus,
  type MatterTrace,
  type Work,
} from "./model.ts";

export interface MatterState {
  /** 最近有变化的在前。 */
  readonly items: readonly Matter[];
  readonly isLoaded: boolean;
  readonly error: string;
  /** 已结束的一共多少条，没有全部读进来。 */
  readonly endedTotal: number;
}

const kind = "matter";
const openStates: readonly MatterStatus[] = [
  "idea",
  "discussing",
  "active",
  "waiting",
];
const endedPage = 40;
const traceLimit = 300;

const toDoc = (matter: Matter): SupervisorDoc => ({
  id: matter.id,
  state: statusOf(matter),
  at: matter.updatedAt,
  data: matter,
});

const sorted = (items: readonly Matter[]) =>
  [...items].sort((a, b) => b.updatedAt - a.updatedAt);

export function createMatterStore(deps: {
  readonly docs: DocStore;
  readonly now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const store = createStore<MatterState>(() => ({
    items: [],
    isLoaded: false,
    error: "",
    endedTotal: 0,
  }));
  let queue: Promise<unknown> = Promise.resolve();
  let isBroken = false;

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  }

  const get = (id: string) =>
    store.getState().items.find((item) => item.id === id);
  const show = (matter: Matter) =>
    store.setState(({ items }) => ({
      items: sorted([matter, ...items.filter(({ id }) => id !== matter.id)]),
    }));

  function read(docs: readonly SupervisorDoc[]): readonly Matter[] {
    return docs.flatMap(({ data }) => {
      const matter = parseMatter(data);
      if (!matter) isBroken = true;
      return matter ? [matter] : [];
    });
  }

  const load = () =>
    enqueue(async () => {
      try {
        const [ended, ...open] = await Promise.all([
          deps.docs.list({ kind, state: "ended", limit: endedPage }),
          ...openStates.map((state) => deps.docs.list({ kind, state })),
        ]);
        const items = read([ended, ...open].flatMap(({ docs }) => docs));
        store.setState({
          items: sorted(items),
          isLoaded: true,
          endedTotal: ended.total,
          error: isBroken
            ? "有几条事项读不出来，暂时只能查看，不会改动原数据"
            : "",
        });
      } catch (cause) {
        isBroken = true;
        store.setState({
          isLoaded: true,
          error: `事项读不出来：${describeUnknownError(cause)}`,
        });
      }
    });

  /** 再往前读一页已结束的。 */
  const loadEnded = () =>
    enqueue(async () => {
      const count = store
        .getState()
        .items.filter((item) => statusOf(item) === "ended").length;
      const { docs, total } = await deps.docs.list({
        kind,
        state: "ended",
        limit: count + endedPage,
      });
      const known = new Set(store.getState().items.map(({ id }) => id));
      store.setState(({ items }) => ({
        items: sorted([
          ...items,
          ...read(docs).filter(({ id }) => !known.has(id)),
        ]),
        endedTotal: total,
      }));
    });

  /** 没有开着的也能查到，如很久以前结束的。 */
  async function find(id: string): Promise<Matter | undefined> {
    const known = get(id);
    if (known) return known;
    const { docs } = await deps.docs.list({ kind, id, limit: 1 });
    const [matter] = read(docs);
    if (matter) show(matter);
    return matter;
  }

  async function write(matter: Matter, isFact: boolean): Promise<void> {
    try {
      if (isBroken)
        throw new Error(store.getState().error || "事项现在只能查看");
      await deps.docs.put(kind, [toDoc(matter)]);
      if (store.getState().error) store.setState({ error: "" });
    } catch (cause) {
      if (!isFact) throw cause;
      store.setState({
        error: `事项没有存下：${describeUnknownError(cause)}`,
      });
    }
    show(matter);
  }

  const create = (matter: Matter): Promise<Matter> =>
    enqueue(async () => {
      await write(matter, false);
      return matter;
    });

  /** 改一条；update 返回 null 时不改。找不到时返回空。 */
  const change = (
    id: string,
    update: (matter: Matter) => Matter | null,
    options: { readonly isFact?: boolean; readonly isQuiet?: boolean } = {},
  ): Promise<Matter | undefined> =>
    enqueue(async () => {
      const current = get(id);
      if (!current) return undefined;
      const next = update(current);
      if (!next || next === current) return current;
      const saved: Matter = {
        ...withNotice(current, next),
        trace: next.trace.slice(-traceLimit),
        updatedAt: options.isQuiet ? current.updatedAt : now(),
      };
      await write(saved, options.isFact ?? false);
      const ended =
        Number(saved.outcome !== undefined) -
        Number(current.outcome !== undefined);
      if (ended)
        store.setState(({ endedTotal }) => ({
          endedTotal: Math.max(0, endedTotal + ended),
        }));
      return saved;
    });

  /** 记下已经发生的事：写不进去也照样显示。 */
  const note = (
    id: string,
    update: (matter: Matter) => Matter | null,
    options: { readonly isQuiet?: boolean } = {},
  ) => change(id, update, { ...options, isFact: true });

  return {
    store,
    now,
    load,
    loadEnded,
    get,
    find,
    create,
    change,
    note,
    /** 排在前面的写入都完成。 */
    settled: () => queue.then(() => undefined),
  };
}

export type MatterStore = ReturnType<typeof createMatterStore>;

export const traced = (matter: Matter, entry: MatterTrace): Matter => ({
  ...matter,
  trace: [...matter.trace, entry],
});

export const withWork = (
  matter: Matter,
  workId: string,
  patch: Partial<Work> | ((work: Work) => Partial<Work>),
): Matter => ({
  ...matter,
  works: matter.works.map((work) =>
    work.id === workId
      ? { ...work, ...(typeof patch === "function" ? patch(work) : patch) }
      : work,
  ),
});
