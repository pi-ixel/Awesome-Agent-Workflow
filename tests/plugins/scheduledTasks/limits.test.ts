import { afterEach, describe, expect, it, vi } from "vitest";
import { limitsOf, type TaskLimits } from "../../../src/plugins/scheduledTasks/scheduler/limits.ts";
import { createScheduler, type SchedulerDeps, type ScheduledTask } from "../../../src/plugins/scheduledTasks/scheduler/state.ts";

const minute = 60_000;
const start = Date.parse("2026-11-17T01:00Z");
const taskOf = (id: string, limits: Partial<TaskLimits> = {}, change: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id, name: id, prompt: "排查", project: "D:/p", agent: "chrys", enabled: true, deleted: false, cursor: start - 5000,
  notifications: "off", schedule: { kind: "call", name: id }, limits: limitsOf(limits), ...change,
});
const daily = (id: string, change: Partial<ScheduledTask> = {}) =>
  taskOf(id, {}, { schedule: { kind: "daily", time: "09:00", timeZone: "Asia/Shanghai" }, ...change });

function setup(tasks: readonly ScheduledTask[], run: SchedulerDeps["run"]) {
  vi.useFakeTimers({ now: start - 1000 });
  const alert = vi.fn();
  const scheduler = createScheduler({ read: () => ({ tasks, runs: [] }), write: () => Promise.resolve(), eligible: () => true, notify: () => {}, alert, run });
  let seq = 0;
  const send = async (id: string, isApproved?: boolean) => {
    const outcome = await scheduler.runEvent(id, { seq: ++seq, title: `第 ${seq} 条`, data: null }, isApproved);
    await vi.advanceTimersByTimeAsync(0);
    return outcome;
  };
  const state = () => scheduler.store.getState();
  return { scheduler, alert, send, task: (id: string) => state().tasks.find((task) => task.id === id)!, latest: (id: string) => state().runs.find((run) => run.taskId === id), state };
}
const forever = () => new Promise<void>(() => {});
afterEach(() => { vi.useRealTimers(); });

describe("次数和失败", () => {
  it("一小时内到了次数就暂停并提醒一次，这条事件不领走；继续后重新计数", async () => {
    const env = setup([taskOf("a", { hourlyRuns: 2 })], () => Promise.resolve());
    expect([await env.send("a"), await env.send("a"), await env.send("a"), await env.send("a")]).toEqual(["accepted", "accepted", "busy", "busy"]);
    expect(env.task("a").paused?.reason).toBe("rate");
    expect(env.alert).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * 60 * minute);
    expect(await env.send("a")).toBe("busy");
    await env.scheduler.resume("a");
    expect(await env.send("a")).toBe("accepted");
  });

  it("间隔开的不受影响；人同意处理的积压和手动运行不占次数", async () => {
    const env = setup([taskOf("a", { hourlyRuns: 1 })], () => Promise.resolve());
    expect(await env.send("a", true)).toBe("accepted");
    await env.scheduler.runNow("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(await env.send("a")).toBe("accepted");
    await vi.advanceTimersByTimeAsync(61 * minute);
    expect(await env.send("a")).toBe("accepted");
    expect(env.task("a").paused).toBeUndefined();
  });

  it("连续失败才暂停，中间成功一次重新计；重新启用后清掉", async () => {
    const results = ["坏", "坏", "", "坏", "坏", "坏"];
    const env = setup([taskOf("a", { failures: 3 })], () => {
      const reason = results.shift();
      return reason ? Promise.reject(new Error(reason)) : Promise.resolve();
    });
    for (let index = 0; index < 5; index++) expect(await env.send("a")).toBe("accepted");
    expect(env.task("a").paused).toBeUndefined();
    await env.send("a");
    expect(env.task("a").paused?.reason).toBe("failures");
    expect(await env.send("a")).toBe("busy");
    await env.scheduler.save({ ...env.task("a"), name: "改名" }, "a");
    expect(env.task("a").paused?.reason).toBe("failures");
    await env.scheduler.change("a", { enabled: false });
    await env.scheduler.change("a", { enabled: true });
    expect(env.task("a").paused).toBeUndefined();
    expect(await env.send("a")).toBe("accepted");
  });
});

describe("时长", () => {
  it("运行太久就中止，迟到的状态不改结果，也让出位置", async () => {
    let signal: AbortSignal | undefined;
    let report: () => Promise<void> = () => Promise.resolve();
    const env = setup([taskOf("a", { runMinutes: 5 })], (_task, observe, _run, _event, given) => {
      signal = given;
      report = () => observe({ status: "running" });
      return forever();
    });
    await env.send("a");
    await vi.advanceTimersByTimeAsync(5 * minute - 1);
    expect(env.latest("a")?.status).toBe("running");
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await report();
    expect(env.latest("a")).toMatchObject({ status: "failed", error: "运行超过 5 分钟，已停止" });
  });

  it("等授权单独计时：先提醒一次，不占运行时间，超过上限才结束", async () => {
    let report: (status: "waiting" | "running") => Promise<void> = () => Promise.resolve();
    const env = setup([taskOf("a", { runMinutes: 5, waitMinutes: 30 })], (_task, observe) => {
      report = (status) => observe({ status });
      return forever();
    });
    await env.send("a");
    await vi.advanceTimersByTimeAsync(4 * minute);
    await report("waiting");
    await vi.advanceTimersByTimeAsync(20 * minute);
    expect(env.alert).toHaveBeenCalledTimes(1);
    await report("running");
    await vi.advanceTimersByTimeAsync(minute / 2);
    expect(env.latest("a")?.status).toBe("running");
    await report("waiting");
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(env.latest("a")?.error).toBe("等你授权超过 30 分钟，已结束");
  });
});

describe("同时运行", () => {
  it("到点的任务也最多两条，多的排队而不是错过，并且排在事件前面", async () => {
    const finishers: (() => void)[] = [];
    const env = setup([daily("t1"), daily("t2"), daily("t3"), taskOf("e")], () => new Promise<void>((done) => finishers.push(done)));
    await vi.advanceTimersByTimeAsync(1000);
    await env.scheduler.tick();
    expect(env.state().runs.map(({ taskId, status }) => [taskId, status])).toEqual([["t2", "running"], ["t1", "running"]]);
    expect(env.state().queued).toEqual(["t3"]);
    await vi.advanceTimersByTimeAsync(10 * minute);
    await env.scheduler.tick();
    expect(env.state().queued).toEqual(["t3"]);
    expect(await env.send("e")).toBe("busy");
    // 人点的立即运行不用排队，也不占别人的位置。
    await env.scheduler.runNow("e");
    expect(env.latest("e")).toMatchObject({ status: "running", isManual: true });
    finishers[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.latest("t3")?.status).toBe("running");
    expect(env.state().queued).toEqual([]);
  });
});

it("没设过或填得离谱的限制，用默认值和边界补齐", () => {
  expect(limitsOf(undefined)).toEqual({ hourlyRuns: 10, failures: 3, runMinutes: 60, waitMinutes: 120 });
  expect(limitsOf({ hourlyRuns: 0, failures: 999, runMinutes: Number.NaN })).toEqual({ hourlyRuns: 1, failures: 20, runMinutes: 60, waitMinutes: 120 });
});
