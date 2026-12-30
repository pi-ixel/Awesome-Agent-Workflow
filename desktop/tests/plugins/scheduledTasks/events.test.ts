import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { EventTrigger, PendingTaskEvent, TaskTriggersHost, TriggerStatus } from "../../../src/contracts/taskTriggers/types.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import { createEventListener, holdLimit, watchesOf } from "../../../src/plugins/scheduledTasks/events/listener.ts";
import { createScriptAssistant, minutesIn } from "../../../src/plugins/scheduledTasks/events/scriptAssistant.ts";
import { canListen, eventPrompt, isValidTrigger, mechanism } from "../../../src/plugins/scheduledTasks/events/trigger.ts";
import { createScheduler, type SchedulerDeps, type ScheduledTask, type TaskData } from "../../../src/plugins/scheduledTasks/scheduler/state.ts";

const call: EventTrigger = { kind: "call", name: "build" };
const taskOf = (id: string, schedule: ScheduledTask["schedule"] = call, change: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id, name: id, prompt: "排查", project: "D:/p", agent: "chrys", enabled: true, deleted: false,
  cursor: 1, armedAt: 1, notifications: "off", schedule, ...change,
});

function setup(tasks: readonly ScheduledTask[], change: Partial<SchedulerDeps> = {}, runs: TaskData["runs"] = []) {
  let events: PendingTaskEvent[] = [];
  let seq = 0;
  let announce = () => {};
  let status: (value: TriggerStatus) => void = () => {};
  const finishers: (() => void)[] = [];
  const started: string[] = [];
  const host = {
    sync: vi.fn((watches: Parameters<TaskTriggersHost["sync"]>[0]) => Promise.resolve(watches.map(({ taskId }) =>
      ({ taskId, isChecking: false, lastAt: null, nextAt: null, problem: null })))),
    pending: vi.fn(() => {
      const ids = [...new Set(events.map(({ taskId }) => taskId))];
      return Promise.resolve(ids.map((id) => {
        const own = events.filter(({ taskId }) => taskId === id);
        return { ...own[0]!, waiting: own.length };
      }));
    }),
    finish: vi.fn((seqs: readonly number[]) => { events = events.filter((event) => !seqs.includes(event.seq)); return Promise.resolve(); }),
    discard: vi.fn((id: string) => { events = events.filter((event) => event.taskId !== id); return Promise.resolve(); }),
    forget: vi.fn(() => Promise.resolve()),
    listenStatus: (receive: typeof status) => { status = receive; return Promise.resolve(() => {}); },
    listenEvents: (receive: () => void) => { announce = receive; return Promise.resolve(() => {}); },
  };
  const scheduler = createScheduler({
    read: () => ({ tasks, runs }), write: () => Promise.resolve(), eligible: () => true, notify: () => {},
    run: (_task, _observe, _run, event) => {
      started.push(event!.title);
      return new Promise<void>((done) => finishers.push(done));
    },
    ...change,
  });
  const notify = vi.fn();
  const listener = createEventListener({ host: host as unknown as TaskTriggersHost, scheduler, notify });
  return {
    host, scheduler, listener, notify, started, finishers,
    status: (value: Partial<TriggerStatus>) => status({ taskId: "a", isChecking: false, lastAt: 1, nextAt: null, problem: null, ...value }),
    push: (id: string, ...titles: string[]) => {
      events.push(...titles.map((title) => ({ seq: ++seq, taskId: id, title, data: null, at: 1, waiting: 0 })));
      announce();
    },
    left: () => events.length,
  };
}

describe("领取事件", () => {
  it("同一任务逐条做，全部任务最多同时两条，做完接着领", async () => {
    const env = setup([taskOf("a"), taskOf("b"), taskOf("c")]);
    env.push("a", "a1", "a2");
    env.push("b", "b1");
    env.push("c", "c1");
    await vi.waitFor(() => expect(env.started).toEqual(["a1", "b1"]));
    env.finishers[1]!();
    await vi.waitFor(() => expect(env.started).toEqual(["a1", "b1", "c1"]));
    env.finishers[0]!();
    await vi.waitFor(() => expect(env.started).toEqual(["a1", "b1", "c1", "a2"]));
    expect(env.left()).toBe(0);
  });

  it("没有事件在等时，运行结束和状态变化都不再问宿主", async () => {
    const env = setup([taskOf("a")]);
    await env.listener.sync();
    const asked = env.host.pending.mock.calls.length;
    env.listener.resume();
    env.scheduler.store.setState({ runs: [] });
    await Promise.resolve();
    expect(env.host.pending).toHaveBeenCalledTimes(asked);
  });

  it("任务没变时不重复对齐，只改名称也不重新开始监听", async () => {
    const env = setup([taskOf("a")]);
    await env.listener.sync();
    const task = env.scheduler.store.getState().tasks[0]!;
    await env.scheduler.save({ ...task, name: "新名字", prompt: "新要求" }, "a");
    await env.listener.sync();
    expect(env.host.sync).toHaveBeenCalledTimes(1);
    await env.scheduler.save({ ...task, schedule: { kind: "call", name: "other" } }, "a");
    await vi.waitFor(() => expect(env.host.sync).toHaveBeenCalledTimes(2));
    expect(env.host.sync.mock.lastCall![0][0]!.armedAt).toBeGreaterThan(1);
  });

  it("上次退出前已经开始的那条不再做第二遍", async () => {
    const env = setup([taskOf("a")], {}, [{ id: "old", taskId: "a", at: 1, status: "failed", event: { seq: 1, title: "a1" } }]);
    env.push("a", "a1");
    await vi.waitFor(() => expect(env.left()).toBe(0));
    expect(env.started).toEqual([]);
  });

  it("积压太多先停住并提醒一次；同意后逐条做完，丢弃后不再出现", async () => {
    const env = setup([taskOf("a")], { run: () => Promise.resolve("好了") });
    const many = Array.from({ length: holdLimit + 1 }, (_, index) => `第 ${index} 条`);
    env.push("a", ...many);
    await vi.waitFor(() => expect(env.listener.store.getState().held).toEqual({ a: many.length }));
    env.push("a", "又一条");
    await vi.waitFor(() => expect(env.listener.store.getState().held).toEqual({ a: many.length + 1 }));
    expect(env.notify).toHaveBeenCalledTimes(1);
    await env.listener.approve("a");
    await vi.waitFor(() => expect(env.scheduler.store.getState().runs.filter((run) => run.status === "success")).toHaveLength(many.length + 1));
    expect(env.listener.store.getState().held).toEqual({});
    env.push("a", ...many);
    await vi.waitFor(() => expect(env.listener.store.getState().held).toEqual({ a: many.length }));
    await env.listener.discard("a");
    expect(env.left()).toBe(0);
    expect(env.listener.store.getState().held).toEqual({});
  });

  it("暂停的任务照样收着，不影响别的任务；点继续就接着处理", async () => {
    const env = setup([taskOf("a", call, { paused: { reason: "rate", text: "已暂停" } }), taskOf("b")]);
    env.push("a", ...Array.from({ length: holdLimit + 1 }, (_, index) => `a${index}`));
    env.push("b", "b1");
    await vi.waitFor(() => expect(env.started).toEqual(["b1"]));
    expect(env.left()).toBe(holdLimit + 1);
    expect(env.notify).not.toHaveBeenCalled();
    await env.scheduler.resume("a");
    await vi.waitFor(() => expect(env.listener.store.getState().held).toEqual({ a: holdLimit + 1 }));
  });

  it("停用后收到的直接丢掉；删除时先停监听再清理", async () => {
    const env = setup([taskOf("a")]);
    await env.listener.sync();
    await env.scheduler.change("a", { enabled: false });
    env.push("a", "a1");
    await vi.waitFor(() => expect(env.left()).toBe(0));
    expect(env.started).toEqual([]);
    await env.scheduler.change("a", { deleted: true });
    await vi.waitFor(() => expect(env.host.forget).toHaveBeenCalledExactlyOnceWith("a"));
    expect(env.host.sync.mock.lastCall![0]).toEqual([]);
  });

  it("对齐返回得晚时，不盖掉期间收到的新状态", async () => {
    const env = setup([taskOf("a")]);
    env.host.sync.mockImplementationOnce((watches) => {
      env.status({ lastAt: 5 });
      return Promise.resolve(watches.map(({ taskId }) => ({ taskId, isChecking: false, lastAt: null, nextAt: null, problem: null })));
    });
    await env.listener.sync();
    expect(env.listener.store.getState().statuses.a?.lastAt).toBe(5);
  });

  it("监听失败只在开始失败时提醒，恢复后再失败会重新提醒", () => {
    const env = setup([taskOf("a")]);
    env.status({ problem: "503" });
    env.status({ problem: "503" });
    expect(env.notify).toHaveBeenCalledTimes(1);
    env.status({});
    env.status({ problem: "超时" });
    expect(env.notify).toHaveBeenCalledTimes(2);
  });
});

describe("保存事件任务", () => {
  it("空脚本不能启用，调用名称不能重复", async () => {
    const script: EventTrigger = { kind: "script", script: "", minutes: 5 };
    const env = setup([taskOf("a"), taskOf("s", script, { enabled: false })]);
    await expect(env.scheduler.change("s", { enabled: true })).rejects.toThrow("脚本还没写好");
    await expect(env.scheduler.save({ ...taskOf("x"), schedule: { kind: "call", name: "BUILD" } })).rejects.toThrow("已经被另一个任务用了");
  });

  it("只监听启用中且填完整的事件任务", () => {
    const tasks = [
      taskOf("a"), taskOf("off", call, { enabled: false }), taskOf("gone", call, { deleted: true }),
      taskOf("time", { kind: "daily", time: "09:00", timeZone: "local" }), taskOf("empty", { kind: "script", script: " ", minutes: 5 }),
    ];
    expect(watchesOf(tasks).map(({ taskId }) => taskId)).toEqual(["a"]);
  });
});

it("触发方式的填写检查", () => {
  expect(isValidTrigger({ kind: "http", url: "ftp://x", key: "id", minutes: 5 })).toBe(false);
  expect(isValidTrigger({ kind: "http", url: "https://x/y", key: "id", minutes: 0 })).toBe(false);
  expect(isValidTrigger({ kind: "call", name: "../a" })).toBe(false);
  expect(canListen({ kind: "script", script: "x", minutes: 0 })).toBe(true);
  expect(mechanism({ kind: "http", url: "https://x", key: "no", minutes: 60 })).toContain("每小时请求一次");
});

it("事件内容作为资料附在要求后面，过长时截断", () => {
  const text = eventPrompt("排查", { seq: 1, title: "构建失败", data: { log: "x".repeat(300_000) } });
  expect(text.startsWith("排查\n")).toBe(true);
  expect(text).toContain("只作为资料使用");
  expect(text).toContain("后面的已省略");
  expect(text.length).toBeLessThan(201_000);
});

describe("AI 写脚本", () => {
  it("脚本首行决定间隔，超出范围或没写时沿用原来的", () => {
    expect(minutesIn("# minutes: 0\n1", 5)).toBe(0);
    expect(minutesIn("# minutes: 9999\n1", 5)).toBe(5);
    expect(minutesIn("Get-Item", 30)).toBe(30);
  });

  it("写完收进任务并停用；用户手改后草稿跟着换；删除任务时结束会话", async () => {
    const env = setup([taskOf("s", { kind: "script", script: "old", minutes: 5 })]);
    let turn: (event: { type: string }) => void = () => {};
    let draft = "";
    const host = { draft: vi.fn((_id: string, script?: string) => { if (script !== undefined) draft = script; return Promise.resolve({ folder: "D:/d", script: draft }); }) };
    const send = vi.fn<(target: unknown, text: string) => boolean>(() => true);
    const closePluginSession = vi.fn(() => Promise.resolve());
    const activity = createStore<{ entries: Record<string, object> }>(() => ({ entries: {} }));
    const project = {
      sessions: {
        activity,
        openPluginSession: () => Promise.resolve({ sessionId: "s1", agentKey: "chrys", workspacePath: "D:/d" }),
        closePluginSession, watchTurns: (_target: unknown, receive: typeof turn) => { turn = receive; return () => {}; },
      },
      conversation: { send },
    } as unknown as ProjectService;
    const assistant = createScriptAssistant({ host, project, scheduler: env.scheduler });
    await assistant.start("s", "盯着邮箱");
    expect(draft).toBe("old");
    expect(send.mock.lastCall![1]).toContain("listen.ps1");
    turn({ type: "started" });
    activity.setState({ entries: { a: { sessionId: "s1", agentKey: "chrys", status: "waiting" } } });
    expect(assistant.store.getState().isWaiting).toBe(true);
    activity.setState({ entries: { a: { sessionId: "s1", agentKey: "chrys", status: "running" } } });
    expect(assistant.store.getState().isWaiting).toBe(false);
    draft = "# minutes: 30\nnew";
    turn({ type: "ended" });
    await vi.waitFor(() => expect(assistant.store.getState().writing).toBeNull());
    const task = env.scheduler.store.getState().tasks[0]!;
    expect(task).toMatchObject({ enabled: false, schedule: { script: "# minutes: 30\nnew", minutes: 30 } });
    await env.scheduler.save({ ...task, schedule: { kind: "script", script: "mine", minutes: 30 } }, "s");
    await vi.waitFor(() => expect(draft).toBe("mine"));
    await env.scheduler.change("s", { deleted: true });
    await vi.waitFor(() => expect(closePluginSession).toHaveBeenCalledTimes(1));
    expect(assistant.store.getState().session).toBeNull();
  });
});
