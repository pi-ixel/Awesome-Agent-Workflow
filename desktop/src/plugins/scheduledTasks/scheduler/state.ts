import { createStore } from "zustand/vanilla";
import type { TaskEvent } from "../../../contracts/taskTriggers/types.ts";
import { canListen, isEventTrigger } from "../events/trigger.ts";
import { guardRun, limitsOf, type TaskLimits } from "./limits.ts";
import type { TaskTrigger } from "./schedule.ts";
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
  readonly schedule: TaskTrigger;
  /** Agent 要授权时怎么办；不填跟随会话设置。 */
  readonly approval?: "ask" | "auto-allow";
  readonly notifications: "all" | "failures" | "off";
  /** 运行限制；没设过的用默认值。交给执行者的由执行者自己管。 */
  readonly limits?: TaskLimits;
}

/** 碰到运行限制后停下来等人看一眼；事件照收，继续后接着处理。 */
export interface TaskPause {
  readonly reason: "rate" | "failures";
  readonly text: string;
}

export interface ScheduledTask extends TaskInput {
  readonly id: string;
  readonly enabled: boolean;
  readonly deleted: boolean;
  readonly cursor: number;
  /** 开始监听的时间；重新启用或换了来源才变，此前已有的内容不触发。 */
  readonly armedAt?: number;
  readonly paused?: TaskPause;
  /** 从这时起重新计次数和失败；启用或继续时更新。 */
  readonly countedFrom?: number;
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
  /** 人点的“立即运行”，不受次数和并发限制。 */
  readonly isManual?: true;
  /** 积压时人同意逐条处理的，不算进每小时次数。 */
  readonly isApproved?: true;
  /** 补这一次时，前面还错过了几次。 */
  readonly missedBefore?: number;
  /** 触发这一次的事件；seq 用来认出已经领过的。 */
  readonly event?: { readonly seq: number; readonly title: string };
  readonly endedAt?: number;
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
    event: TaskEvent | undefined,
    /** 超过时限时中止。 */
    signal: AbortSignal,
  ) => Promise<string | void>;
  readonly notify: (task: ScheduledTask, run: TaskRun) => void;
  /** 任务暂停，或一次运行等人太久：不论通知怎么设都要告诉人。 */
  readonly alert?: (task: ScheduledTask, text: string, run?: TaskRun) => void;
  readonly now?: () => number;
}

const resultLimit = 30;
/** 事件可能很频繁，每个事件任务只留最近这些记录；会话本身不受影响。 */
const eventRunLimit = 200;
/** 自动启动的最多同时占用这么多条 Agent 连接，给用户自己的会话留余量。 */
const parallelism = 2;
const hour = 3_600_000;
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
    new Set(data.runs.map((run) => run.id)).size !== data.runs.length) throw new Error("自动任务记录损坏，请检查存储中的任务配置");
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
    /** 到点了但 Agent 连接还没空出来，正在排队的任务。 */
    queued: [] as readonly string[],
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
    if (disposed || paused) throw new Error(loadError || "自动任务记录当前不可用");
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
    if (result?.status === "failed" && !result.isManual) await pauseOnFailures(task.id);
    if (result && (task.notifications === "all" || (result.status === "failed" && task.notifications === "failures")))
      deps.notify(task, result);
  }

  async function execute(task: ScheduledTask, run: TaskRun, event?: TaskEvent) {
    let outcome: Partial<TaskRun> = { status: "success" };
    const guard = guardRun(limitsOf(task.limits), () => deps.alert?.(task, "Agent 在等你授权或回答，已经等了 10 分钟", run));
    // 执行者有自己的会话和停止办法，这里停了它也不知道，所以不计时。
    if (task.executor) guard.stop();
    try {
      const running = deps.run(task, async (value) => {
        if (guard.signal.aborted) return;
        if (!task.executor) guard.setWaiting(value.status === "waiting");
        await updateRun(run.id, value);
      }, run, event, guard.signal);
      const result = await Promise.race([running, guard.expired]);
      if (result) outcome = { status: "success", result };
    } catch (error) {
      outcome = { status: "failed", error: error instanceof Error ? error.message : String(error) };
    } finally {
      guard.stop();
    }
    outcome = { ...outcome, endedAt: now() };
    // Persistence and notification failures must not rewrite the Agent's outcome.
    settlements.set(run.id, { task, outcome });
    await serial(() => settle(run.id, task, outcome));
    if (store.getState().queued.length) void tick().catch(() => {});
  }

  /** 自动启动的运行，从新到旧；人点的、没真正启动的不算。 */
  const countedRuns = (task: ScheduledTask) => store.getState().runs.filter((run) => run.taskId === task.id && !run.isManual &&
    run.at >= (task.countedFrom ?? 0) && !["missed", "skipped", "interrupted"].includes(run.status));

  async function pause(id: string, paused: TaskPause) {
    const data = store.getState();
    const task = data.tasks.find((item) => item.id === id && !item.deleted && item.enabled && !item.paused);
    if (!task) return;
    await persist({ ...data, tasks: data.tasks.map((item) => item.id === id ? { ...item, paused } : item) });
    deps.alert?.(task, paused.text);
  }

  async function pauseOnFailures(id: string) {
    const task = store.getState().tasks.find((item) => item.id === id);
    if (!task || task.executor) return;
    const { failures } = limitsOf(task.limits);
    const latest = countedRuns(task).filter((run) => !activeRun(run.status)).slice(0, failures);
    if (latest.length === failures && latest.every((run) => run.status === "failed"))
      await pause(id, { reason: "failures", text: `连续失败 ${failures} 次，已暂停` });
  }

  /** 次数用完就暂停；返回能不能再启动一次。 */
  async function hasQuota(task: ScheduledTask): Promise<boolean> {
    const { hourlyRuns } = limitsOf(task.limits);
    const from = now() - hour;
    if (countedRuns(task).filter((run) => run.at > from && !run.isApproved).length < hourlyRuns) return true;
    await pause(task.id, { reason: "rate", text: `一小时内运行了 ${hourlyRuns} 次，已暂停` });
    return false;
  }

  const freeSlots = () => {
    const { runs, tasks } = store.getState();
    const handed = new Set(tasks.filter((task) => task.executor).map((task) => task.id));
    return parallelism - runs.filter((run) => activeRun(run.status) && !run.isManual && !handed.has(run.taskId)).length;
  };

  async function begin(task: ScheduledTask, at: number, status: RunStatus, cursor = task.cursor, reason?: string, extra?: Pick<TaskRun, "isLate" | "missedBefore" | "isManual" | "isApproved">, event?: TaskEvent): Promise<boolean> {
    const data = store.getState();
    const busy = data.runs.some((run) => run.taskId === task.id && activeRun(run.status));
    const skipped = busy && status === "running";
    const outcome = skipped ? "skipped" : status;
    const run: TaskRun = {
      id: crypto.randomUUID(), taskId: task.id, agentId: task.agent || undefined, at, status: outcome, ...extra,
      event: event && { seq: event.seq, title: event.title },
      unread: activeRun(outcome) ? undefined : true,
      error: skipped ? "上一次运行尚未结束。" : reason,
    };
    if (!deps.eligible()) return false;
    pendingBegins++;
    try {
      await persist({
        tasks: data.tasks.map((item) => item.id === task.id ? { ...item, cursor } : item),
        runs: event ? trimEventRuns([run, ...data.runs], task.id) : [run, ...data.runs],
      });
    } finally {
      pendingBegins--;
    }
    if (!disposed && run.status === "running") {
      if (deps.eligible()) void execute(task, run, event).catch(() => {});
      else void updateRun(run.id, { status: "interrupted", error: "Desktop 已退出或当前未登录。" }).catch(() => {});
    }
    return true;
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
      const waiting = store.getState().queued;
      const queued: string[] = [];
      for (const task of store.getState().tasks) {
        if (!task.enabled || task.deleted || task.paused) continue;
        if (task.executor) {
          await tickExecutor(task, task.executor, current);
          continue;
        }
        let occurrence = nextOccurrence(task.schedule, task.cursor);
        let isQueued = waiting.includes(task.id);
        while (occurrence && occurrence.at <= current) {
          if (!deps.eligible()) return;
          const window = deps.upgradeWindow;
          const duringUpgrade = window && occurrence.at >= window.from && occurrence.at <= window.until;
          if (duringUpgrade && store.getState().runs.some((run) => run.taskId === task.id && activeRun(run.status))) break;
          const missed = occurrence.missingTime || (!duringUpgrade && !isQueued && (occurrence.at <= last || current - last > 30_000));
          const isBusy = store.getState().runs.some((run) => run.taskId === task.id && activeRun(run.status));
          // 连接被别的自动任务占着：排队，不算错过。
          if (!missed && !isBusy && freeSlots() <= 0) {
            queued.push(task.id);
            break;
          }
          isQueued = false;
          await begin(
            task, occurrence.at, missed ? "missed" : "running", occurrence.at,
            !missed ? undefined : occurrence.missingTime ? "该本地时间因夏令时调整而不存在。" : "Desktop 未能在计划时间触发。",
          );
          occurrence = nextOccurrence(task.schedule, occurrence.at);
        }
      }
      if (queued.length || waiting.length) store.setState({ queued });
    });
  }

  return {
    store,
    hasActiveRuns: () => pendingBegins > 0 || store.getState().runs.some((run) => activeRun(run.status)),
    tick,
    closeRunDetails() {
      store.setState({ openedRun: null });
    },
    openRunDetails(id: string) {
      if (disposed || !store.getState().runs.some((run) => run.id === id)) return Promise.resolve();
      store.setState({ openedRun: id });
      return serial(async () => {
        const run = store.getState().runs.find((entry) => entry.id === id);
        if (run?.unread && !activeRun(run.status)) await persistRun(id, { unread: undefined });
      });
    },
    hasRoomForEvent: () => !disposed && !paused && deps.eligible() && freeSlots() > store.getState().queued.length,
    /** 领一条事件去做：busy 表示现在不行、之后再来，gone 表示任务已经不需要它了。 */
    runEvent(id: string, event: TaskEvent, isApproved = false): Promise<"accepted" | "busy" | "gone"> {
      return serial(async () => {
        if (disposed || paused || !deps.eligible()) return "busy";
        const { tasks, runs } = store.getState();
        if (runs.some((run) => run.taskId === id && run.event?.seq === event.seq)) return "accepted";
        const task = tasks.find((item) => item.id === id && !item.deleted && item.enabled);
        if (!task || !isEventTrigger(task.schedule)) return "gone";
        // 到点的任务先来，事件给它们让位。
        if (task.paused || runs.some((run) => run.taskId === id && activeRun(run.status)) ||
          freeSlots() <= store.getState().queued.length || (!isApproved && !await hasQuota(task))) return "busy";
        return await begin(task, now(), "running", task.cursor, undefined, isApproved ? { isApproved } : undefined, event) ? "accepted" : "busy";
      });
    },
    /** 不给 enabled 时保持原来的启停；新任务默认启用。 */
    save(input: TaskInput, id?: string, enabled?: boolean) {
      return serial(async () => {
        assertAvailable();
        if (!input.name.trim() || !input.prompt.trim() || !hasTarget(input) || !isValidSchedule(input.schedule)) {
          throw new Error(input.executor ? "请填写任务名称、描述和有效时间" : "请填写任务名称、指令、项目、Agent 和有效时间");
        }
        if (input.schedule.kind === "once" && !nextOccurrence(input.schedule, now()))
          throw new Error("一次性任务需选择未来的时间");
        const data = store.getState();
        const existing = data.tasks.find((task) => task.id === id && !task.deleted);
        const { schedule } = input;
        const isEnabled = enabled ?? existing?.enabled ?? true;
        if (isEventTrigger(schedule)) {
          if (isEnabled && !canListen(schedule)) throw new Error("脚本还没写好，不能启用");
          if (schedule.kind === "call" && data.tasks.some((task) => !task.deleted && task.id !== id &&
            task.schedule.kind === "call" && task.schedule.name.toLowerCase() === schedule.name.toLowerCase()))
            throw new Error(`名称 ${schedule.name} 已经被另一个任务用了`);
        }
        // 只改名称或要求时继续原来的监听，不会漏掉这期间的内容。
        const isSameSource = existing?.enabled === isEnabled && JSON.stringify(existing.schedule) === JSON.stringify(schedule);
        const isIdTaken = data.tasks.some((task) => task.id === id);
        const task: ScheduledTask = {
          ...input, id: existing?.id ?? (id && !isIdTaken ? id : crypto.randomUUID()), enabled: isEnabled,
          deleted: false, cursor: Math.max(existing?.cursor ?? 0, now()),
          ...(input.executor ? { limits: undefined } : { limits: limitsOf(input.limits) }),
          paused: existing?.paused, countedFrom: existing?.countedFrom,
          ...(isEventTrigger(schedule) && { armedAt: isSameSource ? existing.armedAt : now() }),
        };
        await persist({ ...data, tasks: existing ? data.tasks.map((item) => item.id === task.id ? task : item) : [...data.tasks, task] });
        return task.id;
      });
    },
    change(id: string, change: { enabled: boolean } | { deleted: true }) {
      return serial(async () => {
        assertAvailable();
        const data = store.getState();
        const isEnabling = "enabled" in change && change.enabled;
        const current = data.tasks.find((task) => task.id === id);
        if (isEnabling && current && isEventTrigger(current.schedule) && !canListen(current.schedule))
          throw new Error("脚本还没写好，不能启用");
        await persist({
          ...data,
          tasks: data.tasks.map((task) => task.id === id ? {
            ...task, ...change, cursor: Math.max(task.cursor, now()),
            ...(isEnabling && { paused: undefined, countedFrom: now() }),
            ...(isEnabling && isEventTrigger(task.schedule) && { armedAt: now() }),
          } : task),
        });
      });
    },
    /** 暂停后继续：次数和失败重新计，存着的事件接着处理。 */
    resume(id: string) {
      return serial(async () => {
        assertAvailable();
        const data = store.getState();
        await persist({ ...data, tasks: data.tasks.map((task) => task.id === id
          ? { ...task, paused: undefined, countedFrom: now(), cursor: Math.max(task.cursor, now()) } : task) });
      });
    },
    /** 立即运行；重跑某一次时给出它原定的时间。 */
    runNow(id: string, at?: number) {
      return serial(async () => {
        if (disposed || paused || !deps.eligible()) throw new Error("桌面任务目前无法运行");
        const task = store.getState().tasks.find((item) => item.id === id && !item.deleted);
        if (!task) return;
        if (task.executor && !deps.hasExecutor?.(task.executor)) throw new Error("执行者当前不可用");
        await begin(task, at ?? now(), "running", task.cursor, undefined, { isManual: true });
      });
    },
    dispose: () => { disposed = true; },
  };
}

/** 正在进行的一直留着。 */
function trimEventRuns(runs: readonly TaskRun[], taskId: string): readonly TaskRun[] {
  let count = 0;
  return runs.filter((run) => run.taskId !== taskId || ++count <= eventRunLimit || activeRun(run.status));
}

export type Scheduler = ReturnType<typeof createScheduler>;
