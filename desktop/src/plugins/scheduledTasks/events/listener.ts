/**
 * 事件任务的前端一侧：把启用中的任务交给宿主去监听，有事件时逐条领来启动 Agent。
 *
 * 平时什么也不做：宿主有新事件才通知，运行结束才看下一条，不定时查询。
 */
import { createStore } from "zustand/vanilla";
import type { TaskTriggersHost, TriggerStatus, TriggerWatch } from "../../../contracts/taskTriggers/types.ts";
import type { ScheduledTask, Scheduler } from "../scheduler/state.ts";
import { canListen, isEventTrigger } from "./trigger.ts";

/** 一下子积了这么多就先停住，让人决定要不要都处理。 */
export const holdLimit = 20;

const messageOf = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

export interface ListenerState {
  readonly statuses: Readonly<Record<string, TriggerStatus>>;
  /** 停住的任务和它积了几条。 */
  readonly held: Readonly<Record<string, number>>;
  readonly error: string;
}

export function watchesOf(tasks: readonly ScheduledTask[]): readonly TriggerWatch[] {
  return tasks.flatMap(({ id, enabled, deleted, project, schedule, armedAt, cursor }) =>
    enabled && !deleted && isEventTrigger(schedule) && canListen(schedule)
      ? [{ taskId: id, cwd: project, armedAt: armedAt ?? cursor, source: schedule }]
      : []);
}

export function createEventListener(deps: {
  readonly host: TaskTriggersHost;
  readonly scheduler: Pick<Scheduler, "store" | "runEvent" | "hasRoomForEvent">;
  /** 需要人来看一眼：监听连着失败，或积压太多。 */
  readonly notify: (task: ScheduledTask, text: string) => void;
}) {
  const { host, scheduler } = deps;
  const store = createStore<ListenerState>(() => ({ statuses: {}, held: {}, error: "" }));
  const approved = new Set<string>();
  /** 对齐期间收到的状态，比对齐返回的快照新。 */
  const fresh = new Map<string, TriggerStatus>();
  let disposed = false;
  let synced = "";
  let queue: Promise<unknown> = Promise.resolve();
  let draining: Promise<void> | undefined;
  let isDrainWanted = false;
  /** 还有事件在等：只有这时才值得在任务状态变化后再看一眼。 */
  let hasWaiting = true;

  const taskOf = (id: string) => scheduler.store.getState().tasks.find((task) => task.id === id && !task.deleted);

  function receive(status: TriggerStatus) {
    if (disposed) return;
    fresh.set(status.taskId, status);
    const previous = store.getState().statuses[status.taskId];
    store.setState(({ statuses }) => ({ statuses: { ...statuses, [status.taskId]: status } }));
    if (!status.problem || previous?.problem) return;
    const task = taskOf(status.taskId);
    if (task) deps.notify(task, `监听没有成功：${status.problem}`);
  }

  /** 任务有变化时对齐一次；内容没变不打扰宿主。 */
  function sync(): Promise<void> {
    const watches = watchesOf(scheduler.store.getState().tasks);
    const key = JSON.stringify(watches);
    if (disposed || key === synced) return Promise.resolve();
    synced = key;
    const operation = queue.then(async () => {
      if (disposed) return;
      fresh.clear();
      const statuses = await host.sync(watches);
      store.setState({
        statuses: Object.fromEntries(statuses.map((status) => [status.taskId, fresh.get(status.taskId) ?? status])),
        error: "",
      });
    });
    queue = operation.catch((cause: unknown) => {
      // 没对齐成功，下次有变化时要重新来过。
      if (synced === key) synced = "";
      store.setState({ error: messageOf(cause) });
    });
    return operation.then(drain, () => {});
  }

  async function drainOnce(): Promise<void> {
    if (!scheduler.hasRoomForEvent()) return;
    const heads = await host.pending();
    hasWaiting = heads.length > 0;
    const held: Record<string, number> = {};
    for (const event of heads) {
      if (disposed) return;
      const task = taskOf(event.taskId);
      // 暂停的先存着，等人点继续。
      if (task?.enabled && task.paused) continue;
      const isApproved = approved.has(event.taskId);
      if (event.waiting > holdLimit && !isApproved) {
        if (task?.enabled) {
          held[event.taskId] = event.waiting;
          if (!store.getState().held[event.taskId]) deps.notify(task, `一下子来了 ${event.waiting} 条，已停下等你决定`);
          continue;
        }
      }
      if (event.waiting === 1) approved.delete(event.taskId);
      const outcome = await scheduler.runEvent(event.taskId, event, isApproved);
      if (outcome === "gone") await host.discard(event.taskId);
      // 运行记录已经写好才算领走；中途退出时靠记录里的编号认出来，不会做两遍。
      if (outcome !== "accepted") continue;
      await host.finish([event.seq]);
    }
    store.setState({ held });
  }

  function drain(): Promise<void> {
    isDrainWanted = true;
    draining ??= (async () => {
      try {
        while (isDrainWanted && !disposed) {
          isDrainWanted = false;
          await drainOnce();
        }
        store.setState({ error: "" });
      } catch (cause) {
        store.setState({ error: messageOf(cause) });
      } finally {
        draining = undefined;
      }
    })();
    return draining;
  }

  const stopWatching = scheduler.store.subscribe((next, previous) => {
    if (next.tasks !== previous.tasks) {
      const deleted = next.tasks.filter((task) => task.deleted && isEventTrigger(task.schedule) &&
        previous.tasks.some((before) => before.id === task.id && !before.deleted));
      // 先停下监听，再清掉它的记录、请求头和脚本。
      void sync().then(async () => {
        for (const { id } of deleted) await host.forget(id);
      }).catch(() => {});
    }
    const isFreed = next.queued.length < previous.queued.length || next.tasks !== previous.tasks &&
      previous.tasks.some((task) => task.paused && !next.tasks.find(({ id }) => id === task.id)?.paused);
    if ((isFreed || next.runs !== previous.runs) && hasWaiting && scheduler.hasRoomForEvent()) void drain();
  });
  const registrations = [host.listenStatus(receive), host.listenEvents(() => { hasWaiting = true; void drain(); })];
  for (const registration of registrations) void registration.catch((cause: unknown) => store.setState({ error: messageOf(cause) }));

  return {
    store,
    sync,
    drain,
    /** 登录、退出确认等条件变化后再看一眼；没有事件在等时不问宿主。 */
    resume: () => { if (hasWaiting) void drain(); },
    approve(id: string) {
      approved.add(id);
      return drain();
    },
    async discard(id: string) {
      await host.discard(id);
      return drain();
    },
    dispose() {
      disposed = true;
      stopWatching();
      for (const registration of registrations) void registration.then((stop) => stop()).catch(() => {});
    },
  };
}

export type EventListener = ReturnType<typeof createEventListener>;
