/** 定时任务：到点另开一段对话来做，不影响人正在用的那段。 */
import { createStore } from "zustand/vanilla";
import { expect, it, vi } from "vitest";
import { createScheduleTools } from "../../../src/plugins/supervisor/agent/scheduleTools.ts";
import {
  createExecutor,
  runNote,
  type RunConversation,
} from "../../../src/plugins/supervisor/schedules/executor.ts";
import {
  nextOccurrence,
  scheduleText,
} from "../../../src/plugins/scheduledTasks/scheduler/schedule.ts";
import {
  createScheduler,
  type ScheduledTask,
  type TaskData,
  type TaskRun,
} from "../../../src/plugins/scheduledTasks/scheduler/state.ts";
import { web } from "./harness.ts";

const rule: ScheduledTask = {
  id: "rule",
  name: "写日报",
  prompt: "写今天的日报",
  executor: "supervisor",
  project: "",
  agent: "",
  schedule: { kind: "daily", time: "18:00", timeZone: "local" },
  notifications: "all",
  enabled: true,
  deleted: false,
  cursor: 0,
};
const at = new Date(2026, 11, 11, 18).getTime();
const item: TaskRun = { id: "run-1", taskId: "rule", at, status: "running" };

it("把原定时间和没人在场的约束交给它；等授权时标出来", async () => {
  const note = runNote(rule, { ...item, isLate: true });
  expect(note).toContain("2026/12/11");
  expect(note).toContain("现在补上");
  const activity = createStore(() => ({
    entries: {},
    unreadReplies: {},
  }));
  const observed: boolean[] = [];
  const onWaiting = vi.fn();
  const runConversation = vi.fn<RunConversation>(async ({ onOpened }) => {
    await onOpened({
      workspacePath: web,
      agentKey: "any",
      agentId: "any",
      sessionId: "s",
    });
    const entry = (status: string) => ({
      entries: { s: { sessionId: "s", agentKey: "any", status } },
    });
    activity.setState(entry("waiting"));
    activity.setState(entry("running"));
    return "好了";
  });
  const executor = createExecutor({
    runConversation,
    activity: activity,
    show: () => {},
    onWaiting,
  });
  expect(
    await executor.run(rule, item, ({ isWaiting }) => {
      observed.push(isWaiting);
      return Promise.resolve();
    }),
  ).toBe("好了");
  expect(observed).toEqual([false, true, false]);
  expect(onWaiting).toHaveBeenCalledOnce();
  expect(runConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      runId: "run-1",
      title: "写日报",
      text: "写今天的日报",
    }),
  );
});

it("在对话里建、改、停用、去掉定时任务，和界面上是同一份", async () => {
  let saved: TaskData = { tasks: [], runs: [] };
  const scheduler = createScheduler({
    read: () => saved,
    write: (data) => {
      saved = data;
      return Promise.resolve();
    },
    eligible: () => true,
    run: () => Promise.resolve(),
    notify: () => {},
  });
  const tool = createScheduleTools({
    scheduledTasks: {
      ...scheduler,
      scheduleText,
      nextAt: (task) =>
        nextOccurrence(task.schedule, Math.max(task.cursor, Date.now()))?.at ??
        null,
    },
  });
  const run = (name: string, args: Readonly<Record<string, unknown>>) =>
    tool(name, args, {
      threadId: "main",
      target: { workspacePath: "", agentKey: "", sessionId: "s-main" },
      matterId: null,
      isUnattended: false,
    });
  expect(
    await run("schedule_save", {
      name: "写日报",
      request: "写今天的日报",
      repeat: "weekly",
      weekdays: [1, 2, 3, 4, 5],
      time: "18:00",
    }),
  ).toContain("工作日 18:00");
  const { id } = saved.tasks[0]!;
  expect(saved.tasks[0]).toMatchObject({
    executor: "supervisor",
    notifications: "all",
  });
  expect(await run("schedule_save", { id, time: "09:30" })).toContain(
    "工作日 09:30",
  );
  expect(await run("schedule_save", { id, isEnabled: false })).toContain(
    "已停用",
  );
  expect(saved.tasks).toHaveLength(1);
  expect(await run("schedule_list", {})).toContain("写今天的日报");
  await expect(
    run("schedule_save", {
      name: "a",
      request: "b",
      repeat: "weekly",
      time: "18:00",
    }),
  ).rejects.toThrow("weekdays");
  await expect(
    run("schedule_save", {
      name: "a",
      request: "b",
      repeat: "daily",
      time: "6点",
    }),
  ).rejects.toThrow("HH:MM");
  await expect(run("schedule_delete", { id: "没有的" })).rejects.toThrow(
    "没有找到定时任务",
  );
  expect(await run("schedule_delete", { id })).toContain("去掉「写日报」");
  expect(await run("schedule_list", {})).not.toContain("写今天的日报");
  scheduler.dispose();
});

it("时间写成一眼能懂的样子", () => {
  const weekly = (weekdays: number[]) =>
    scheduleText({
      kind: "weekly",
      weekdays,
      time: "18:00",
      timeZone: "local",
    });
  expect(weekly([5, 1, 2, 3, 4])).toBe("工作日 18:00");
  expect(weekly([0, 1])).toBe("每周一、日 18:00");
});
