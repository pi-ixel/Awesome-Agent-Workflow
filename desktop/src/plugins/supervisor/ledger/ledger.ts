/**
 * 账本：Supervisor 做过的事和人允许过的事。
 *
 * - 记录只追加，一行一条；同一件事先记开始、后记结果，读取时按 ID 合并；
 * - 许可是人的决定，只能由人在界面上给出和撤回，每次变化也记一条；
 * - 会改动东西的操作先记再做，记不进去就不做。
 */
import { createStore } from "zustand/vanilla";

/** 程序执行工具时记的、程序从会话里看到的、Supervisor 自己登记的、许可的变化。 */
export type LedgerSource = "tool" | "seen" | "self" | "permission";

export interface LedgerChange {
  readonly kind: "task" | "followUp" | "schedule";
  readonly id: string;
  readonly title: string;
  readonly isNew?: true;
  readonly fields: readonly {
    readonly name: string;
    readonly before: string;
    readonly after: string;
  }[];
}

/** 由哪句话、或哪次到点引起；同一个起因的归在一起。 */
export interface LedgerTrigger {
  readonly id: string;
  readonly text: string;
  /** 定时任务到点自动开始的，text 是任务名称。 */
  readonly isScheduled?: true;
  /** 因哪条跟进项的变化自动开始的，text 是它的名称。 */
  readonly followUpId?: string;
  readonly agentId?: string;
  readonly sessionId?: string;
}

export interface LedgerRecord {
  readonly id: string;
  readonly at: number;
  readonly by: "supervisor" | "user";
  readonly source: LedgerSource;
  readonly title: string;
  readonly status: "started" | "done" | "failed";
  /** 会改动东西，或说不清会不会改动。 */
  readonly isAction?: true;
  readonly trigger?: LedgerTrigger;
  readonly project?: string | null;
  /** 工具收到的内容和给出的结果，过长时截断。 */
  readonly input?: string;
  readonly output?: string;
  readonly changes?: readonly LedgerChange[];
  readonly permissionId?: string;
  /** 凭什么可以做：许可的内容，或用户的原话。 */
  readonly basis?: string;
  /** 替人做的决定后来被人撤回或纠正了。 */
  readonly outcome?: "withdrawn" | "corrected";
}

export interface Permission {
  readonly id: string;
  /** 允许做什么。 */
  readonly action: string;
  readonly project: string | null;
  readonly reason: string;
  readonly status: "pending" | "allowed" | "denied" | "revoked";
  /** 只允许一次。 */
  readonly isOnce?: true;
  readonly usedAt?: number;
  /** 在哪段对话里申请的，决定后告诉它。 */
  readonly sessionId?: string;
  readonly askedAt: number;
  readonly decidedAt?: number;
}

export const isUsable = (permission: Permission) =>
  permission.status === "allowed" &&
  !(permission.isOnce && permission.usedAt !== undefined);

export interface LedgerState {
  /** 新的在前。 */
  readonly records: readonly LedgerRecord[];
  readonly hasMore: boolean;
  readonly permissions: readonly Permission[];
  readonly error: string;
}

export interface LedgerDeps {
  /** 追加一行；写不进去时抛出原因。 */
  readonly append: (line: string) => Promise<void>;
  /** 最后 limit 行，旧的在前。 */
  readonly read: (limit: number) => Promise<{
    readonly lines: readonly string[];
    readonly hasMore: boolean;
  }>;
  readonly readPermissions: () => string | null;
  readonly writePermissions: (raw: string) => Promise<void>;
  readonly now?: () => number;
}

/** 许可保存在应用配置里，键要在 host/storage 登记。 */
export const permissionsKey = "aaw-desktop/supervisor-permissions.v1";

const pageSize = 400;
/** 决定过、已经不能再用的许可留最近这些；全过程在记录里。 */
const closedPermissionLimit = 50;

const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseLines(lines: readonly string[]): readonly LedgerRecord[] {
  const merged = new Map<string, LedgerRecord>();
  for (const line of lines) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue; // 写到一半就断电的那一行。
    }
    if (
      !isRecord(value) ||
      typeof value.id !== "string" ||
      typeof value.title !== "string" ||
      typeof value.at !== "number"
    )
      continue;
    // 每一行都是完整的内容，后写的是更新的。
    merged.set(value.id, value as unknown as LedgerRecord);
  }
  return [...merged.values()].reverse();
}

export function parsePermissions(raw: string | null): readonly Permission[] {
  if (!raw) return [];
  const value: unknown = JSON.parse(raw);
  const list = isRecord(value) ? value.permissions : undefined;
  if (!Array.isArray(list)) throw new Error("格式不对");
  return list.filter(
    (item): item is Permission =>
      isRecord(item) &&
      typeof item.id === "string" &&
      typeof item.action === "string" &&
      typeof item.status === "string",
  );
}

export function createLedger(deps: LedgerDeps) {
  const now = deps.now ?? Date.now;
  let permissions: readonly Permission[] = [];
  let loadError = "";
  try {
    permissions = parsePermissions(deps.readPermissions());
  } catch (cause) {
    loadError = `许可记录无法读取：${reasonOf(cause)}`;
  }
  const store = createStore<LedgerState>(() => ({
    records: [],
    hasMore: false,
    permissions,
    error: loadError,
  }));
  let queue: Promise<unknown> = Promise.resolve();
  let limit = pageSize;

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  }

  const load = () =>
    enqueue(async () => {
      try {
        const { lines, hasMore } = await deps.read(limit);
        store.setState({ records: parseLines(lines), hasMore });
      } catch (cause) {
        store.setState({ error: `账本读不出来：${reasonOf(cause)}` });
      }
    });

  function show(record: LedgerRecord) {
    store.setState(({ records }) => ({
      records: records.some(({ id }) => id === record.id)
        ? records.map((item) => (item.id === record.id ? record : item))
        : [record, ...records],
    }));
  }

  async function append(record: LedgerRecord): Promise<LedgerRecord> {
    try {
      await deps.append(JSON.stringify(record));
    } catch (cause) {
      const error = `账本写不进去：${reasonOf(cause)}`;
      store.setState({ error });
      throw new Error(error, { cause });
    }
    show(record);
    return record;
  }

  const create = (
    entry: Omit<LedgerRecord, "id" | "at">,
  ): Promise<LedgerRecord> =>
    enqueue(() => append({ id: crypto.randomUUID(), at: now(), ...entry }));

  /** 补上结果；事情已经发生，写不进去时只在界面上提示。 */
  const finish = (
    record: LedgerRecord,
    result: Partial<Omit<LedgerRecord, "id" | "at">>,
  ): Promise<LedgerRecord> =>
    enqueue(async () => {
      const next = { ...record, ...result };
      await append(next).catch(() => show(next));
      return next;
    });

  /** 标上决定后来怎样了；记录不在已读出的范围里时不补。 */
  const markOutcome = (
    id: string,
    outcome: NonNullable<LedgerRecord["outcome"]>,
  ) =>
    enqueue(async () => {
      const found = store.getState().records.find((item) => item.id === id);
      if (!found) return;
      const next = { ...found, outcome };
      await append(next).catch(() => show(next));
    });

  function changePermission(
    title: string,
    by: LedgerRecord["by"],
    update: () => Permission,
    trigger?: LedgerTrigger,
  ): Promise<Permission> {
    return enqueue(async () => {
      if (loadError) throw new Error(loadError);
      // 排到自己时再看状态，连点两下只算一次。
      const next = update();
      const current = store.getState().permissions;
      const record = await append({
        id: crypto.randomUUID(),
        at: now(),
        by,
        source: "permission",
        ...(trigger ? { trigger } : {}),
        title,
        status: "done",
        // 用掉许可时，做的那件事另有一条。
        ...(next.usedAt === undefined ? { isAction: true as const } : {}),
        project: next.project,
        permissionId: next.id,
        ...(next.status === "pending" ? { basis: `原因：${next.reason}` } : {}),
      });
      const all = current.some(({ id }) => id === next.id)
        ? current.map((item) => (item.id === next.id ? next : item))
        : [next, ...current];
      const dropped = new Set(
        all
          .filter((item) => item.status !== "pending" && !isUsable(item))
          .slice(closedPermissionLimit),
      );
      const kept = all.filter((item) => !dropped.has(item));
      try {
        await deps.writePermissions(
          JSON.stringify({ version: 1, permissions: kept }),
        );
      } catch (cause) {
        // 许可没有存下，账本里也要写明没做成。
        const failed = {
          ...record,
          status: "failed" as const,
          output: reasonOf(cause),
        };
        await append(failed).catch(() => show(failed));
        throw cause;
      }
      store.setState({ permissions: kept });
      return next;
    });
  }

  const permission = (id: string): Permission => {
    const found = store.getState().permissions.find((item) => item.id === id);
    if (!found) throw new Error(`没有找到许可：${id}`);
    return found;
  };

  return {
    store,
    load,
    loadMore: () => {
      limit += pageSize;
      return load();
    },
    create,
    finish,
    markOutcome,
    permission,
    request: (
      entry: Pick<Permission, "action" | "project" | "reason">,
      trigger?: LedgerTrigger,
    ) =>
      changePermission(
        `申请：${entry.action}`,
        "supervisor",
        () => ({
          id: crypto.randomUUID(),
          status: "pending",
          askedAt: now(),
          ...(trigger?.sessionId ? { sessionId: trigger.sessionId } : {}),
          ...entry,
        }),
        trigger,
      ),
    /** 人直接写下的长期许可。 */
    allow: (entry: Pick<Permission, "action" | "project">) =>
      changePermission(`允许：${entry.action}`, "user", () => ({
        id: crypto.randomUUID(),
        reason: "",
        status: "allowed",
        askedAt: now(),
        decidedAt: now(),
        ...entry,
      })),
    decide: async (id: string, choice: "once" | "always" | "deny") => {
      const label = { once: "允许一次", always: "一直允许", deny: "拒绝" };
      return changePermission(
        `${label[choice]}：${permission(id).action}`,
        "user",
        () => {
          const found = permission(id);
          if (found.status !== "pending") throw new Error("这条申请已经处理过");
          return {
            ...found,
            status: choice === "deny" ? "denied" : "allowed",
            decidedAt: now(),
            ...(choice === "once" ? { isOnce: true as const } : {}),
          };
        },
      );
    },
    revoke: async (id: string) =>
      changePermission(`撤回：${permission(id).action}`, "user", () => ({
        ...permission(id),
        status: "revoked",
        decidedAt: now(),
      })),
    /** 用掉只有一次的许可。 */
    use: async (id: string, trigger?: LedgerTrigger) =>
      changePermission(
        `用掉这次许可：${permission(id).action}`,
        "supervisor",
        () => {
          const found = permission(id);
          if (!isUsable(found)) throw new Error("这条许可已经不能用了");
          return { ...found, usedAt: now() };
        },
        trigger,
      ),
    clearError: () => store.setState({ error: loadError }),
  };
}

export type Ledger = ReturnType<typeof createLedger>;
