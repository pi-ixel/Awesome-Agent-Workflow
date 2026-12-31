/**
 * 账本：Supervisor 和各个 Bot 做过的事，和人允许过的事。
 *
 * - 记录只追加，一行一条；同一件事先记开始、后记结果，读取时按 ID 合并；
 * - 许可是人的决定，只能由人在界面上给出和撤回，每次变化也记一条；
 * - 许可管两类：允许它亲自动手做的事，和要先问人的几类事（标签）；没列的由它自己定；
 * - 许可给谁就只有谁能用；先问人的几类也各写各的，收不回来的那几类对谁都一样；
 * - 会改动东西的操作先记再做，记不进去就不做。
 */
import { createStore } from "zustand/vanilla";

/** 程序执行工具时记的、程序从会话里看到的、Supervisor 自己登记的、许可的变化、人改的设置。 */
export type LedgerSource = "tool" | "seen" | "self" | "permission" | "setting";

export interface LedgerChange {
  /** followUp 是以前的跟进项，编号沿用到事项。 */
  readonly kind: "task" | "matter" | "followUp" | "schedule" | "bot";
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
  /** 哪个 Bot 做的；没写是 Supervisor。名字留着，它被删掉后还看得懂。 */
  readonly bot?: { readonly id: string; readonly name: string };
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

/** 对会话说话时，它自己替用户拿的主意；没有时为空。 */
export function choiceOf({ ownChoice }: Readonly<Record<string, unknown>>) {
  if (!isRecord(ownChoice)) return undefined;
  const read = (name: string) => {
    const value = ownChoice[name];
    return typeof value === "string" ? value.trim() : "";
  };
  const choice = {
    what: read("what"),
    basis: read("basis"),
    category: read("category"),
  };
  return choice.what || choice.basis || choice.category ? choice : undefined;
}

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
  return {
    text:
      (isRecord(args) && choiceOf(args)?.what) ||
      read("text") ||
      read("result"),
    suggestion: read("reply"),
  };
}

/** 它替人定的一件事。以前只要写了依据就算，没写是哪类事的多半只是让会话接着做。 */
export const isOwnChoice = (record: LedgerRecord) =>
  record.decision === "continue" &&
  record.status === "done" &&
  Boolean(record.category);

/** 收不回来的，始终先问人，去不掉；推送可以按项目放开，见 pushAction。 */
export const fixedAsks = ["删除", "推送", "对外发送", "花钱"] as const;
/** 按项目放开的推送：只限功能分支，存成一条长期许可。 */
export const pushAction = "推送功能分支";
const pushes = /推送|推到|推上|push/i;
/** 推送里仍要每次先问的：主分支、强制推送、合入和发布。 */
export const isGuardedPush = (action: string) =>
  /main|master|主分支|主干|release|发布|发版|合并|合入|merge|强制|force|--?f\b/i.test(
    action,
  );
const cannotRepeat =
  /删除|删掉|清空|清理|丢弃|覆盖|\brm\b|delete|drop|发送|发给|发到|发邮件|群发|对外|通知客户|花钱|付款|支付|购买|充值|下单|扣款/i;
/** 这条申请能不能一直允许：收不回来的只能一次一次给，推送只能放开到功能分支。 */
export const lastingOf = ({
  action,
  project,
}: Pick<Permission, "action" | "project">): "any" | "push" | "none" =>
  cannotRepeat.test(action)
    ? "none"
    : pushes.test(action)
      ? project !== null && !isGuardedPush(action)
        ? "push"
        : "none"
      : isGuardedPush(action) && /发布|发版|合并|合入|merge/i.test(action)
        ? "none"
        : "any";
/** 申请能怎么批：收不回来的没有长期允许，推送写明只放开功能分支。 */
export const choicesOf = (
  permission: Pick<Permission, "action" | "project">,
): readonly {
  readonly choice: "once" | "always" | "deny";
  readonly label: string;
}[] => {
  const lasting = lastingOf(permission);
  return [
    { choice: "once", label: "允许一次" },
    ...(lasting === "none"
      ? []
      : [
          {
            choice: "always" as const,
            label: lasting === "push" ? "该项目功能分支一直允许" : "一直允许",
          },
        ]),
    { choice: "deny", label: "拒绝" },
  ];
};
/** 哪些项目可以直接推送功能分支。 */
export const pushProjects = (
  permissions: readonly Permission[],
  botId?: string,
): readonly (Permission & { readonly project: string })[] =>
  permissions.flatMap((item) =>
    item.action === pushAction &&
    item.project !== null &&
    !item.isAsk &&
    isUsable(item) &&
    isFor(item, botId)
      ? [{ ...item, project: item.project }]
      : [],
  );
/** 写给它看的一句；没有放开的为空。 */
export const pushText = (
  permissions: readonly Permission[],
  botId?: string,
): string => {
  const names = pushProjects(permissions, botId).map(({ project }) => project);
  return names.length
    ? `推送功能分支已经允许的项目：${names.join("、")}。只限功能分支，用 ledger_list 里的那条许可登记后直接推；推主分支、强制推送、合入和发布仍须先征得同意。`
    : "";
};
/** 做完要由人看过才算。程序按它决定能不能自己结束，不靠模型记得。 */
export const acceptanceAsk = "结果验收";
/** 添加时列出来选的常见几类。 */
export const commonAsks: readonly string[] = [
  "功能取舍",
  acceptanceAsk,
  "代码写法",
  "命名",
  "修改接口",
  "修改表结构",
  "安装依赖",
  "修改配置",
  "升级版本",
];
/** 只在改代码时才碰得到的几类。 */
export const codeAsks: readonly string[] = [
  "代码写法",
  "修改接口",
  "修改表结构",
  "安装依赖",
  "修改配置",
  "升级版本",
];
/** 没设过的从这几类起步。 */
const firstAsks: readonly string[] = [
  "功能取舍",
  acceptanceAsk,
  "修改接口",
  "修改表结构",
  "安装依赖",
];

export interface Permission {
  readonly id: string;
  /** 允许它亲自动手做什么；要先问人的，是哪类事。 */
  readonly action: string;
  /** 这类事要先问人，不由它定。 */
  readonly isAsk?: true;
  /** 给哪个 Bot 的；没写是 Supervisor。 */
  readonly bot?: string;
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

/** 判断一条权限申请是否正待处理；给定对话 ID 时仅匹配该对话发起的申请。 */
export function isPendingPermissionForThread(
  item: Pick<Permission, "status" | "sessionId">,
  threadOf: (sessionId: string) => string | undefined,
  threadId?: string,
): boolean {
  return (
    item.status === "pending" &&
    (threadId === undefined ||
      (item.sessionId !== undefined && threadOf(item.sessionId) === threadId))
  );
}

/** 给人和它看的一句话。 */
export const permissionText = ({ isAsk, action }: Permission) =>
  isAsk ? `先问我：${action}` : action;

/** 是不是给它的；botId 为空是 Supervisor。 */
export const isFor = ({ bot }: Pick<Permission, "bot">, botId?: string) =>
  bot === botId;

/** 它要先问人的几类事，先加的在前。 */
export const asksOf = (
  permissions: readonly Permission[],
  botId?: string,
): readonly Permission[] =>
  permissions
    .filter(
      (item) => item.isAsk && item.status === "allowed" && isFor(item, botId),
    )
    .reverse();

/** 说法不同也算同一类：「命名」和「变量命名」。 */
export const isSameAsk = (a: string, b: string) =>
  a === b || a.includes(b) || b.includes(a);

/** 做完要不要由人通过。 */
export const needsAcceptance = (
  permissions: readonly Permission[],
  botId?: string,
) => asksOf(permissions, botId).some(({ action }) => action.includes("验收"));

/** 这类事要不要先问人：收不回来的，和设了要先问的。 */
export const isAskFirst = (
  permissions: readonly Permission[],
  category: string,
  botId?: string,
) =>
  category !== "" &&
  [
    ...fixedAsks,
    ...asksOf(permissions, botId).map(({ action }) => action),
  ].some((action) => isSameAsk(action, category));

/** 什么时候问人，写给它看的。Bot 拿不准的先到 Supervisor 那里，不直接占用人的注意力。 */
export const askRules = (
  permissions: readonly Permission[],
  botId?: string,
): string =>
  [
    `先问用户的事：${[...fixedAsks, ...asksOf(permissions, botId).map(({ action }) => action)].join("、")}。`,
    "- 要拿的主意属于其中一类，就问用户，等他答了再做。",
    botId
      ? "- 不属于的：怎么做、怎么写你自己定；会影响结果、交代里又没写明的，用 matter_ask 问，会送到 Supervisor 那里。"
      : "- 不属于的，你自己定，不去问他；只有超出了这件事的目标、你又拿不准时才问。",
    ...[pushText(permissions, botId)]
      .filter(Boolean)
      .map((line) => `- ${line}`),
  ].join("\n");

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

const ask = (action: string, at: number): Permission => ({
  id: `ask-${action}`,
  action,
  isAsk: true,
  project: null,
  reason: "",
  status: "allowed",
  askedAt: at,
  decidedAt: at,
});

/** 以前按三档放手，照原来的意思换成要先问的几类，不能换得比人原来定的更放手。 */
const stanceAsks: Readonly<Record<string, readonly string[]>> = {
  ask: ["代码写法", "命名", "功能取舍", acceptanceAsk],
  routine: ["功能取舍"],
  free: [],
};
const strictness = ["ask", "routine", "free"];

/** 第一版的记录：三档放手、不用问的几类事，都换成要先问的几类。 */
function upgrade(
  list: readonly Record<string, unknown>[],
  environments: number,
): readonly Permission[] {
  const isAllowed = (item: Record<string, unknown>) =>
    item.status === "allowed";
  const stances = list.filter(
    (item) => item.scope === "stance" && isAllowed(item),
  );
  // 更早按执行环境分别设：用过但没设的算都问人。
  const byEnvironment = stances.filter((item) => "environment" in item);
  const picked = [
    ...stances.map(({ stance }) => String(stance)),
    ...(byEnvironment.length && byEnvironment.length < environments
      ? ["ask"]
      : []),
  ].sort((a, b) => strictness.indexOf(a) - strictness.indexOf(b))[0];
  const free = list.flatMap((item) =>
    item.scope === "decision" && !item.isAsk && isAllowed(item)
      ? [String(item.action)]
      : [],
  );
  const kept = list
    .filter(({ scope, isAsk }) => scope === undefined || isAsk === true)
    .map(
      (item) =>
        Object.fromEntries(
          Object.entries(item).filter(
            ([key]) => key !== "scope" && key !== "isFree",
          ),
        ) as unknown as Permission,
    );
  const at = Math.max(0, ...kept.map(({ askedAt }) => askedAt));
  return [
    ...(picked === undefined ? firstAsks : (stanceAsks[picked] ?? []))
      .filter(
        (action) =>
          !free.some((other) => isSameAsk(other, action)) &&
          !kept.some(
            (item) =>
              item.isAsk &&
              item.status === "allowed" &&
              isSameAsk(item.action, action),
          ),
      )
      .map((action) => ask(action, at))
      .reverse(),
    ...kept,
  ];
}

const version = 2;

export function parsePermissions(raw: string | null): readonly Permission[] {
  if (!raw) return firstAsks.map((action) => ask(action, 0)).reverse();
  const value: unknown = JSON.parse(raw);
  const list = isRecord(value) ? value.permissions : undefined;
  if (!isRecord(value) || !Array.isArray(list)) throw new Error("格式不对");
  const items = list.filter(
    (item): item is Record<string, unknown> =>
      isRecord(item) &&
      typeof item.id === "string" &&
      typeof item.action === "string" &&
      typeof item.status === "string",
  );
  return value.version === version
    ? (items as unknown as readonly Permission[])
    : upgrade(
        items,
        Array.isArray(value.environments) ? value.environments.length : 0,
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
  const save = (next: readonly Permission[]): Promise<void> =>
    deps.writePermissions(JSON.stringify({ version, permissions: next }));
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
        await save(kept);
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

  type Entry = Pick<Permission, "action" | "project"> &
    Partial<Pick<Permission, "isAsk" | "bot">>;

  return {
    store,
    load,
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
      changePermission(entry.isAsk ? "设定" : "允许", "user", () => ({
        id: crypto.randomUUID(),
        reason: "",
        status: "allowed",
        askedAt: now(),
        decidedAt: now(),
        ...entry,
      })),
    /** 换个说法，还是那一条，先后不变。 */
    rename: async (id: string, action: string) =>
      changePermission("修改", "user", () => ({ ...permission(id), action })),
    decide: async (id: string, choice: "once" | "always" | "deny") => {
      const label = { once: "允许一次", always: "一直允许", deny: "拒绝" };
      return changePermission(label[choice], "user", () => {
        const found = permission(id);
        if (found.status !== "pending") throw new Error("这条申请已经处理过");
        const lasting = lastingOf(found);
        if (choice === "always" && lasting === "none")
          throw new Error("这类操作难以挽回，只能允许一次");
        return {
          ...found,
          // 放开的是这个项目的功能分支，不是申请里写的那一次。
          ...(choice === "always" && lasting === "push"
            ? { action: pushAction }
            : {}),
          status: choice === "deny" ? "denied" : "allowed",
          decidedAt: now(),
          ...(choice === "once" ? { isOnce: true as const } : {}),
        };
      });
    },
    revoke: async (id: string) =>
      changePermission(permission(id).isAsk ? "去掉" : "撤回", "user", () => ({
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
