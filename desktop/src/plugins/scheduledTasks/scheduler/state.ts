import { createStore } from "zustand/vanilla";
import type { TaskSchedule } from "./schedule.ts";
import { isValidSchedule, nextOccurrence } from "./schedule.ts";

export interface TaskInput {
  readonly name: string;
  readonly prompt: string;
  /** 由登记的执行者来做（如 Supervisor），不填时在项目里开普通会话；有执行者时 project 和 agent 留空。 */
  readonly executor?: string;
  readonly project: string;
  readonly agent: string;
  readonly model?: string;
  readonly effort?: string;
  readonly schedule: TaskSchedule;
  readonly notifications: "all" | "failures" | "off";
}

export interface ScheduledTask extends TaskInput {
  readonly id: string;
  readonly enabled: boolean;
  readonly deleted: boolean;
  readonly cursor: number;
}

export interface RunSession {
  readonly sessionId: string;
  readonly agentKey: string;
  readonly workspacePath: string;
}

export type RunStatus = "running" | "waiting" | "success" | "failed" | "missed" | "skipped" | "interrupted";

export interface TaskRun {
  readonly id: string;
  readonly taskId: string;
  readonly at: number;
  readonly status: RunStatus;
  readonly agentId?: string;
  readonly unread?: true;
  readonly session?: RunSession;
  readonly error?: string;
  /** 执行者交回的结果；每个任务只留最近一些，更早的到会话里看。 */
  readonly result?: string;
  /** 过了原定时间才补上的。 */
  readonly isLate?: true;
  /** 补这一次时，前面还错过了几次。 */
  readonly missedBefore?: number;
}

export interface TaskData {
  readonly tasks: readonly ScheduledTask[];
  readonly runs: readonly TaskRun[];
}

export interface SchedulerDeps {
  readonly read: () => TaskData;
  readonly write: (data: TaskData) => Promise<void>;
  readonly upgradeWindow?: { from: number; until: number };
  readonly eligible: () => boolean;
  /** 执行者登记了没有；没登记时先不触发，登记后补上。 */
  readonly hasExecutor?: (id: string) => boolean;
  readonly run: (
    task: ScheduledTask,
    observe: (state: Pick<TaskRun, "session" | "status" | "agentId">) => Promise<void>,
    run: TaskRun,
  ) => Promise<string | void>;
  readonly notify: (task: ScheduledTask, run: TaskRun) => void;
  readonly now?: () => number;
}

const resultLimit = 30;
/** 偶尔晚几秒不算补。 */
const lateAfter = 60_000;

/** 有执行者时不需要项目和 Agent。 */
const hasTarget = (task: TaskInput) => Boolean(task.executor || (task.project && task.agent));

const activeRun = (status: RunStatus) => status === "running" || status === "waiting";

function validateData(data: TaskData): void {
  const validTasks = data.tasks.every((task) => task &&
    [task.id, task.name, task.prompt].every((value) => typeof value === "string" && value.length > 0) &&
    [task.project, task.agent, task.executor ?? ""].every((value) => typeof value === "string") && hasTarget(task) &&
    typeof task.enabled === "boolean" && typeof task.deleted === "boolean" && Number.isFinite(task.cursor) &&
    ["all", "failures", "off"].includes(task.notifications) && task.schedule && isValidSchedule(task.schedule));
  const validRuns = data.runs.every((run) => run && typeof run.id === "string" && typeof run.taskId === "string" &&
    Number.isFinite(run.at) && ["running", "waiting", "success", "failed", "missed", "skipped", "interrupted"].includes(run.status) &&
    (!run.session || [run.session.sessionId, run.session.agentKey, run.session.workspacePath].every((value) => typeof value === "string" && value.length > 0)));
  if (!validTasks || !validRuns || new Set(data.tasks.map((task) => task.id)).size !== data.tasks.length ||
    new Set(data.runs.map((run) => run.id)).size !== data.runs.length) throw new Error("定时任务记录损坏，请检查存储中的任务配置");
}

export function createScheduler(deps: SchedulerDeps) {
  const now = deps.now ?? Date.now;
  let initial: TaskData = { tasks: [], runs: [] };
  let loadError = "";
  try {
    const data = deps.read();
    validateData(data);
    initial = data;
  } catch (error) {
    loadError = error instanceof Error ? error.message : String(error);
  }
  const store = createStore(() => ({
    ...initial,
    error: loadError,
    selected: null as string | null,
    openedRun: null as string | null,
    editing: undefined as string | null | undefined,
    clock: now(),
    /** 登记了的执行者；交给没登记的执行者的任务不显示，也不运行。 */
    executors: [] as readonly string[],
  }));
  let queue: Promise<unknown> = Promise.resolve();
  let pendingBegins = 0;
  let lastPoll = now();
  let paused = Boolean(loadError);
  let disposed = false;
  const settlements = new Map<string, { task: ScheduledTask; outcome: Partial<TaskRun> }>();

  function serial<T>(action: () => Promise<T>): Promise<T> {
    const operation = queue.then(action);
    queue = operation.catch((error: unknown) => {
      if (!disposed) store.setState({ error: error instanceof Error ? error.message : String(error) });
    });
    return operation;
  }

  function assertAvailable() {
    if (disposed || paused) throw new Error(loadError || "定时任务记录当前不可用");
  }

  async function persist(data: TaskData) {
    await deps.write({ tasks: data.tasks, runs: data.runs });
    if (!disposed) store.setState({ tasks: data.tasks, runs: data.runs, error: "" });
  }

  const recover = serial(async () => {
    if (!initial.runs.some((item) => activeRun(item.status))) return;
    await persist({
      tasks: initial.tasks,
      runs: initial.runs.map((run) => activeRun(run.status)
        ? { ...run, status: "interrupted", unread: true, error: "Desktop 退出时运行尚未结束。" }
        : run),
    });
  });
  void recover.catch(() => { paused = true; });

  function updateRun(id: string, patch: Partial<TaskRun>): Promise<TaskRun | undefined> {
    return serial(() => persistRun(id, patch));
  }

  async function persistRun(id: string, patch: Partial<TaskRun>): Promise<TaskRun | undefined> {
    if (disposed) return;
    const data = store.getState();
    const current = data.runs.find((run) => run.id === id);
    if (!current) return;
    const updated: TaskRun = { ...current, ...patch };
    const next = activeRun(current.status) && !activeRun(updated.status)
      ? { ...updated, unread: true as const }
      : updated;
    let results = 0;
    const runs = data.runs.map((run) => run.id === id ? next : run).map((run) => {
      if (run.result === undefined || run.taskId !== next.taskId || ++results <= resultLimit) return run;
      const trimmed = { ...run };
      delete trimmed.result;
      return trimmed;
    });
    await persist({ tasks: data.tasks, runs });
    return next;
  }

  async function settle(id: string, task: ScheduledTask, outcome: Partial<TaskRun>) {
    const result = await persistRun(id, outcome);
    settlements.delete(id);
    if (result && (task.notifications === "all" || (result.status === "failed" && task.notifications === "failures")))
      deps.notify(task, result);
  }

  async function execute(task: ScheduledTask, run: TaskRun) {
    let outcome: Partial<TaskRun> = { status: "success" };
    try {
      const result = await deps.run(task, async (value) => { await updateRun(run.id, value); }, run);
      if (result) outcome = { status: "success", result };
    } catch (error) {
      outcome = { status: "failed", error: error instanceof Error ? error.message : String(error) };
    }
    // Persistence and notification failures must not rewrite the Agent's outcome.
    settlements.set(run.id, { task, outcome });
    await serial(() => settle(run.id, task, outcome));
  }

  async function begin(task: ScheduledTask, at: number, status: RunStatus, cursor = task.cursor, reason?: string, late?: Pick<TaskRun, "isLate" | "missedBefore">) {
    const data = store.getState();
    const busy = data.runs.some((run) => run.taskId === task.id && activeRun(run.status));
    const skipped = busy && status === "running";
    const outcome = skipped ? "skipped" : status;
    const run: TaskRun = {
      id: crypto.randomUUID(), taskId: task.id, agentId: task.agent || undefined, at, status: outcome, ...late,
      unread: activeRun(outcome) ? undefined : true,
      error: skipped ? "上一次运行尚未结束。" : reason,
    };
    if (!deps.eligible()) return;
    pendingBegins++;
    try {
      await persist({
        tasks: data.tasks.map((item) => item.id === task.id ? { ...item, cursor } : item),
        runs: [run, ...data.runs],
      });
    } finally {
      pendingBegins--;
    }
    if (!disposed && run.status === "running") {
      if (deps.eligible()) void execute(task, run).catch(() => {});
      else void updateRun(run.id, { status: "interrupted", error: "Desktop 已退出或当前未登录。" }).catch(() => {});
    }
  }

  /** 交给执行者的任务：错过了就补，不论错过几次都只补最近一次；上一次还没跑完时等它跑完。 */
  async function tickExecutor(task: ScheduledTask, executor: string, current: number) {
    if (!deps.hasExecutor?.(executor)) return;
    let due: number | undefined;
    let count = 0;
    for (let next = nextOccurrence(task.schedule, task.cursor); next && next.at <= current; next = nextOccurrence(task.schedule, next.at)) {
      due = next.at;
      count++;
    }
    if (due === undefined || store.getState().runs.some((run) => run.taskId === task.id && activeRun(run.status))) return;
    await begin(task, due, "running", due, undefined, current - due > lateAfter
      ? { isLate: true, ...(count > 1 ? { missedBefore: count - 1 } : {}) }
      : undefined);
  }

  function tick(): Promise<void> {
    return serial(async () => {
      if (disposed || paused || !deps.eligible()) return;
      for (const [id, { task, outcome }] of settlements) await settle(id, task, outcome);
      const current = now();
      store.setState({ clock: current });
      const last = lastPoll;
      lastPoll = current;
      for (const task of store.getState().tasks) {
        if (!task.enabled || task.deleted) continue;
        if (task.executor) {
          await tickExecutor(task, task.executor, current);
          continue;
        }
        let occurrence = nextOccurrence(task.schedule, task.cursor);
        while (occurrence && occurrence.at <= current) {
          if (!deps.eligible()) return;
          const window = deps.upgradeWindow;
          const duringUpgrade = window && occurrence.at >= window.from && occurrence.at <= window.until;
          if (duringUpgrade && store.getState().runs.some((run) => run.taskId === task.id && activeRun(run.status))) break;
          const missed = occurrence.missingTime || (!duringUpgrade && (occurrence.at <= last || current - last > 30_000));
          await begin(
            task, occurrence.at, missed ? "missed" : "running", occurrence.at,
            !missed ? undefined : occurrence.missingTime ? "该本地时间因夏令时调整而不存在。" : "Desktop 未能在计划时间触发。",
          );
          occurrence = nextOccurrence(task.schedule, occurrence.at);
        }
      }
    });
  }

  return {
    store,
    hasActiveRuns: () => pendingBegins > 0 || store.getState().runs.some((run) => activeRun(run.status)),
    tick,
    openRunDetails(id: string) {
      if (disposed || !store.getState().runs.some((run) => run.id === id)) return Promise.resolve();
      store.setState({ openedRun: id });
      return serial(async () => {
        const run = store.getState().runs.find((entry) => entry.id === id);
        if (run?.unread && !activeRun(run.status)) await persistRun(id, { unread: undefined });
      });
    },
    save(input: TaskInput, id?: string) {
      return serial(async () => {
        assertAvailable();
        if (!input.name.trim() || !input.prompt.trim() || !hasTarget(input) || !isValidSchedule(input.schedule)) {
          throw new Error(input.executor ? "请填写任务名称、描述和有效时间" : "请填写任务名称、指令、项目、Agent 和有效时间");
        }
        if (input.schedule.kind === "once" && !nextOccurrence(input.schedule, now()))
          throw new Error("一次性任务需选择未来的时间");
        const data = store.getState();
        const existing = data.tasks.find((task) => task.id === id && !task.deleted);
        const task = {
          ...input, id: existing?.id ?? crypto.randomUUID(), enabled: existing?.enabled ?? true,
          deleted: false, cursor: Math.max(existing?.cursor ?? 0, now()),
        };
        await persist({ ...data, tasks: existing ? data.tasks.map((item) => item.id === task.id ? task : item) : [...data.tasks, task] });
        return task.id;
      });
    },
    change(id: string, change: { enabled: boolean } | { deleted: true }) {
      return serial(async () => {
        assertAvailable();
        const data = store.getState();
        await persist({
          ...data,
          tasks: data.tasks.map((task) => task.id === id ? {
            ...task, ...change, cursor: Math.max(task.cursor, now()),
          } : task),
        });
      });
    },
    /** 立即运行；重跑某一次时给出它原定的时间。 */
    runNow(id: string, at?: number) {
      return serial(async () => {
        if (disposed || paused || !deps.eligible()) throw new Error("桌面任务目前无法运行");
        const task = store.getState().tasks.find((item) => item.id === id && !item.deleted);
        if (!task) return;
        if (task.executor && !deps.hasExecutor?.(task.executor)) throw new Error("执行者当前不可用");
        await begin(task, at ?? now(), "running");
      });
    },
    dispose: () => { disposed = true; },
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
