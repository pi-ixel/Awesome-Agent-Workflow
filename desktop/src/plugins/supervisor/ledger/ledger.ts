/**
 * 账本：Supervisor 做过的事和人允许过的事。
 *
 * - 记录只追加，一行一条；同一件事先记开始、后记结果，读取时按 ID 合并；
 * - 许可是人的决定，只能由人在界面上给出和撤回，每次变化也记一条；
 * - 许可管三类：动作、一类决定（它自己定或要问人）、某个执行环境的默认处理；
 * - 会改动东西的操作先记再做，记不进去就不做。
 */
import { createStore } from "zustand/vanilla";

/** 程序执行工具时记的、程序从会话里看到的、Supervisor 自己登记的、许可的变化。 */
export type LedgerSource = "tool" | "seen" | "self" | "permission";

export interface LedgerChange {
  /** followUp 是以前的跟进项，编号沿用到事项。 */
  readonly kind: "task" | "matter" | "followUp" | "schedule";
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
  /** 在哪个事项的对话里。 */
  readonly matterId?: string;
  /** 以前记的：因哪条跟进项的变化开始，编号沿用到事项。 */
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
  /** 决定后来怎样了：它定的被人撤回或纠正；交给人的，人直接通过、照它的建议回了或自己回了话。 */
  readonly outcome?: Outcome;
  /** 人当时的原话；反问后又说的接在后面。 */
  readonly said?: string;
  /** 替用户做的哪种决定。 */
  readonly decision?: "continue" | "complete" | "ask_user";
  /** 替人做的决定属于哪类事。 */
  readonly category?: string;
  /** 替人做决定时，事情是在哪个执行环境里做的。 */
  readonly environment?: string;
}

/** overridden 是以前记的，没有留下原话；现在记 replied 和原话。 */
export type Outcome =
  | "withdrawn"
  | "corrected"
  | "accepted"
  | "followed"
  | "replied"
  | "overridden";
export const outcomeLabels: Readonly<Record<Outcome, string>> = {
  withdrawn: "你撤回了",
  corrected: "你纠正了",
  accepted: "你直接通过",
  followed: "你照建议回了",
  replied: "你回了",
  overridden: "你回了",
};

/** 它定了什么，或问了什么、建议怎么回；取自工具收到的内容，太长被截断的读不出来。 */
export function decisionContent({ input }: LedgerRecord): {
  readonly text: string;
  readonly suggestion: string;
} {
  let args: unknown;
  try {
    args = JSON.parse(input ?? "");
  } catch {
    // 当作没有。
  }
  const read = (name: string) => {
    const value = isRecord(args) ? args[name] : undefined;
    return typeof value === "string" ? value.trim() : "";
  };
  return { text: read("text") || read("result"), suggestion: read("reply") };
}

/** 没登记的决定怎么处理：都问人、常规的自己定、尽量不找人。 */
export type Stance = "ask" | "routine" | "free";
export const stances: readonly {
  readonly value: Stance;
  readonly label: string;
}[] = [
  { value: "ask", label: "都问我" },
  { value: "routine", label: "常规的自己定" },
  { value: "free", label: "尽量别找我" },
];
export const stanceLabel = (stance: Stance) =>
  stances.find(({ value }) => value === stance)?.label ?? "";

/** 派给会话时用的 Agent 和模型；能扛多少事按它分别磨合。 */
export interface Environment {
  readonly key: string;
  readonly label: string;
}

export interface Permission {
  readonly id: string;
  /** 允许做什么；一类决定时是那类事，默认处理时是档位的名称。 */
  readonly action: string;
  /** 没有时管的是动作。 */
  readonly scope?: "decision" | "stance";
  /** 一类决定：这类事要问人，不由它定。 */
  readonly isAsk?: true;
  /** 默认处理：哪个执行环境、哪一档。 */
  readonly environment?: Environment;
  readonly stance?: Stance;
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

/** 给人和它看的一句话。 */
export function permissionText(permission: Permission): string {
  if (permission.scope === "stance")
    return `${permission.environment?.label ?? ""} 放手程度：${stanceLabel(permission.stance ?? "ask")}`;
  if (permission.scope === "decision")
    return `${permission.isAsk ? "这类事要问我" : "这类事你自己定"}：${permission.action}`;
  return permission.action;
}

/** 人对一类决定的授权：它自己定的、要问人的。 */
export function decisionRules(permissions: readonly Permission[]) {
  const rules = permissions.filter(
    (item) => item.scope === "decision" && item.status === "allowed",
  );
  return {
    allowed: rules.filter(({ isAsk }) => !isAsk),
    asks: rules.filter(({ isAsk }) => isAsk),
  };
}

/** 这个执行环境的默认处理；没设过的从都问我起步。 */
export function stanceOf(
  permissions: readonly Permission[],
  environment: string,
): Stance {
  return (
    permissions.find(
      (item) =>
        item.scope === "stance" &&
        item.status === "allowed" &&
        item.environment?.key === environment,
    )?.stance ?? "ask"
  );
}

export interface LedgerState {
  /** 新的在前。 */
  readonly records: readonly LedgerRecord[];
  readonly hasMore: boolean;
  readonly permissions: readonly Permission[];
  /** 用过的执行环境，新的在前。 */
  readonly environments: readonly Environment[];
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
const environmentLimit = 30;
const saidLimit = 400;
/** 复盘时最多往回读这么多行。 */
const maxScan = 25_600;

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

export function parseEnvironments(raw: string | null): readonly Environment[] {
  if (!raw) return [];
  const value: unknown = JSON.parse(raw);
  const list = isRecord(value) ? value.environments : undefined;
  return Array.isArray(list)
    ? list.filter(
        (item): item is Environment =>
          isRecord(item) &&
          typeof item.key === "string" &&
          typeof item.label === "string",
      )
    : [];
}

export function createLedger(deps: LedgerDeps) {
  const now = deps.now ?? Date.now;
  let permissions: readonly Permission[] = [];
  let environments: readonly Environment[] = [];
  let loadError = "";
  try {
    const raw = deps.readPermissions();
    permissions = parsePermissions(raw);
    environments = parseEnvironments(raw);
  } catch (cause) {
    loadError = `许可记录无法读取：${reasonOf(cause)}`;
  }
  const store = createStore<LedgerState>(() => ({
    records: [],
    hasMore: false,
    permissions,
    environments,
    error: loadError,
  }));
  const save = (
    next: Pick<LedgerState, "permissions" | "environments">,
  ): Promise<void> =>
    deps.writePermissions(JSON.stringify({ version: 1, ...next }));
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

  /** 这段时间以来的记录，新的在前；不动界面上显示的那些。 */
  const recordsSince = async (at: number): Promise<readonly LedgerRecord[]> => {
    for (let count = pageSize; ; count *= 2) {
      const { lines, hasMore } = await deps.read(count);
      const records = parseLines(lines);
      if (!hasMore || (records.at(-1)?.at ?? 0) < at || count >= maxScan)
        return records.filter((record) => record.at >= at);
    }
  };

  /** 刚撤回或纠正、还没说为什么的几条。 */
  const unexplained = new Set<string>();

  /** 标上决定后来怎样了和人的原话；记录不在已读出的范围里时不补。 */
  const markOutcome = (id: string, outcome: Outcome, said = "") =>
    enqueue(async () => {
      const found = store.getState().records.find((item) => item.id === id);
      if (!found) return;
      const words = said.trim().slice(0, saidLimit);
      if (!words && (outcome === "withdrawn" || outcome === "corrected"))
        unexplained.add(id);
      // 同一句话会从几处传来，只记一次。
      const isNew = words !== "" && !found.said?.includes(words);
      if (!isNew && found.outcome === outcome) return;
      const next = {
        ...found,
        outcome,
        ...(isNew
          ? { said: [found.said, words].filter(Boolean).join("\n") }
          : {}),
      };
      await append(next).catch(() => show(next));
    });

  /** 人撤回或纠正之后，在那个事项里接着说的第一句就是原因。 */
  async function explain(matterId: string, said: string) {
    for (const record of store.getState().records) {
      if (!unexplained.has(record.id) || !record.outcome) continue;
      const isAbout =
        record.trigger?.matterId === matterId ||
        record.changes?.some(({ id }) => id === matterId);
      if (!isAbout) continue;
      unexplained.delete(record.id);
      await markOutcome(record.id, record.outcome, said);
    }
  }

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
      const text = permissionText(next);
      const current = store.getState().permissions;
      const record = await append({
        id: crypto.randomUUID(),
        at: now(),
        by,
        source: "permission",
        ...(trigger ? { trigger } : {}),
        title: `${title}：${text}`,
        status: "done",
        // 用掉许可时，做的那件事另有一条。
        ...(next.usedAt === undefined ? { isAction: true as const } : {}),
        project: next.project,
        permissionId: next.id,
        ...(next.status === "pending" ? { basis: `原因：${next.reason}` } : {}),
      });
      // 一个环境只有一个默认处理，新设的替掉旧的。
      const isReplacing = next.scope === "stance" && next.status === "allowed";
      const all = (
        current.some(({ id }) => id === next.id)
          ? current.map((item) => (item.id === next.id ? next : item))
          : [next, ...current]
      ).map((item) =>
        isReplacing &&
        item !== next &&
        item.scope === "stance" &&
        item.status === "allowed" &&
        item.environment?.key === next.environment?.key
          ? { ...item, status: "revoked" as const, decidedAt: now() }
          : item,
      );
      const dropped = new Set(
        all
          .filter((item) => item.status !== "pending" && !isUsable(item))
          .slice(closedPermissionLimit),
      );
      const kept = all.filter((item) => !dropped.has(item));
      try {
        await save({
          permissions: kept,
          environments: store.getState().environments,
        });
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

  /** 记下用过的执行环境，账本页按它列出默认处理。 */
  const noteEnvironment = (environment: Environment) =>
    enqueue(async () => {
      if (loadError) return;
      const state = store.getState();
      const found = state.environments.find(
        ({ key }) => key === environment.key,
      );
      if (found?.label === environment.label) return;
      const next = [
        environment,
        ...state.environments.filter(({ key }) => key !== environment.key),
      ].slice(0, environmentLimit);
      await save({ permissions: state.permissions, environments: next });
      store.setState({ environments: next });
    }).catch(() => undefined);

  type Entry = Pick<Permission, "action" | "project"> &
    Partial<Pick<Permission, "scope" | "isAsk" | "environment" | "stance">>;

  return {
    store,
    load,
    noteEnvironment,
    loadMore: () => {
      limit += pageSize;
      return load();
    },
    create,
    finish,
    recordsSince,
    markOutcome,
    explain,
    permission,
    request: (
      entry: Entry & Pick<Permission, "reason">,
      trigger?: LedgerTrigger,
    ) =>
      changePermission(
        "申请",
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
    /** 人直接写下的长期许可；reason 写来由，如从哪次决定点出来的。 */
    allow: (entry: Entry & Partial<Pick<Permission, "reason">>) =>
      changePermission(
        entry.scope === "stance" ? "设定" : "允许",
        "user",
        () => ({
          id: crypto.randomUUID(),
          reason: "",
          status: "allowed",
          askedAt: now(),
          decidedAt: now(),
          ...entry,
        }),
      ),
    decide: async (id: string, choice: "once" | "always" | "deny") => {
      const found = permission(id);
      const label = {
        once: "允许一次",
        always: found.scope ? "批准" : "一直允许",
        deny: "拒绝",
      };
      return changePermission(label[choice], "user", () => {
        const found = permission(id);
        if (found.status !== "pending") throw new Error("这条申请已经处理过");
        if (choice === "once" && found.scope)
          throw new Error("这条申请不能只允许一次");
        return {
          ...found,
          status: choice === "deny" ? "denied" : "allowed",
          decidedAt: now(),
          ...(choice === "once" ? { isOnce: true as const } : {}),
        };
      });
    },
    revoke: async (id: string) =>
      changePermission("撤回", "user", () => ({
        ...permission(id),
        status: "revoked",
        decidedAt: now(),
      })),
    /** 用掉只有一次的许可。 */
    use: async (id: string, trigger?: LedgerTrigger) =>
      changePermission(
        "用掉这次许可",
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
