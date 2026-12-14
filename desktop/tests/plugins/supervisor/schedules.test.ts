/** 定时任务（迭代 3 第三步）：到点另开一段对话来做，不影响人正在用的那段。 */
import { createStore } from "zustand/vanilla";
import { describe, expect, it, vi } from "vitest";
import { createScheduleTools } from "../../../src/plugins/supervisor/agent/scheduleTools.ts";
import {
  createExecutor,
  runNote,
  savedConversation,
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
import { createBoard } from "../../../src/plugins/taskBoard/board/state.ts";
import { createAssistantController } from "../../../src/plugins/taskBoard/assistant/session.ts";
import type { ToolRunner } from "../../../src/plugins/taskBoard/types.ts";
import type {
  ProjectService,
  SessionTurnEvent,
} from "../../../src/plugins/project/service.ts";
import { ended, settle, web } from "./harness.ts";

const origin = { id: "run-1", title: "写日报" };

function setupChat() {
  const live = new Map<
    string,
    { items: { kind: string; text: string }[]; isAgentRunning: boolean }
  >();
  const turns = new Map<string, (event: SessionTurnEvent) => void>();
  const events = new Map<string, (event: unknown) => void>();
  let count = 0;
  const opened = vi.fn((options: { resumeSessionId?: string }) => {
    const sessionId = options.resumeSessionId ?? `s-${++count}`;
    if (!live.has(sessionId))
      live.set(sessionId, { items: [], isAgentRunning: false });
    return Promise.resolve({ workspacePath: web, agentKey: "any", sessionId });
  });
  const closed: string[] = [];
  const project = {
    projects: {
      workspace: createStore(() => ({
        activePath: web,
        selectedPath: null,
        pinnedPaths: [],
        recentWorkspaces: [],
      })),
    },
    sessions: {
      openPluginSession: opened,
      closePluginSession: ({ sessionId }: { sessionId: string }) => {
        closed.push(sessionId);
        return Promise.resolve();
      },
      readLiveSession: ({ sessionId }: { sessionId: string }) =>
        live.get(sessionId),
      watchTurns: (
        { sessionId }: { sessionId: string },
        listener: (event: SessionTurnEvent) => void,
      ) => {
        turns.set(sessionId, listener);
        return () => turns.delete(sessionId);
      },
      watchEvents: (
        { sessionId }: { sessionId: string },
        listener: (event: unknown) => void,
      ) => {
        events.set(sessionId, listener);
        return () => events.delete(sessionId);
      },
    },
    conversation: {
      send: ({ sessionId }: { sessionId: string }, text: string) => {
        const session = live.get(sessionId)!;
        session.items.push({ kind: "user", text });
        session.isAgentRunning = true;
        turns.get(sessionId)?.({ type: "started" });
        return true;
      },
    },
  } as unknown as ProjectService;
  let call!: ToolRunner;
  const callers: (string | undefined)[] = [];
  const assistant = createAssistantController({
    board: createBoard({ read: () => null, write: () => Promise.resolve() }),
    project,
    bindBoardTools: (run) => {
      call = run;
      return Promise.resolve({
        server: { type: "http", name: "board", url: "", headers: [] },
        release: () => Promise.resolve(),
      });
    },
    runTool: (_name, _args, target) => {
      callers.push(target?.origin?.title ?? target?.sessionId ?? undefined);
      return Promise.resolve("");
    },
  });
  return {
    assistant,
    opened,
    closed,
    callers,
    call: (name: string) => call(name, {}),
    said: (id: string) => live.get(id)!.items,
    emit: (id: string, event: unknown) => events.get(id)?.(event),
    reply: (id: string, text: string) => {
      const session = live.get(id)!;
      session.items.push({ kind: "assistant", text });
      session.isAgentRunning = false;
      turns.get(id)?.(ended("completed"));
    },
    end: (id: string, event: SessionTurnEvent) => {
      live.get(id)!.isAgentRunning = false;
      turns.get(id)?.(event);
    },
    die: (id: string) => live.delete(id),
    run: () =>
      assistant.run({
        origin,
        agentId: "any",
        text: "写今天的日报",
        note: "用户现在不在",
        onOpened: () => Promise.resolve(),
      }),
  };
}

describe("对话", () => {
  it("自动运行另开一段，收回最后的回复后关掉，人的对话不受影响", async () => {
    const test = setupChat();
    await test.assistant.send("在忙什么");
    const result = test.run();
    await settle();
    expect(test.opened).toHaveBeenCalledTimes(2);
    expect(test.said("s-2")[0]!.text).toContain("用户现在不在");
    expect(test.assistant.store.getState()).toMatchObject({
      origin: null,
      target: { sessionId: "s-1" },
    });
    test.reply("s-2", "### 今日进展");
    expect(await result).toBe("### 今日进展");
    expect(test.closed).toEqual(["s-2"]);
    expect(test.said("s-1")).toHaveLength(1);
  });

  it("出错、被停止、没写结果和换 Agent 都说明原因", async () => {
    const test = setupChat();
    const failed = test.run();
    await settle();
    test.end("s-1", { ...ended("failed"), error: "网络断开" } as never);
    await expect(failed).rejects.toThrow("网络断开");
    const stopped = test.run();
    await settle();
    test.end("s-2", ended("cancelled"));
    await expect(stopped).rejects.toThrow("已停止");
    const empty = test.run();
    await settle();
    test.end("s-3", ended("completed"));
    await expect(empty).rejects.toThrow("没有写出结果");
    const switched = test.run();
    await settle();
    test.die("s-4");
    await test.assistant.restart();
    await expect(switched).rejects.toThrow("切换 Agent");
  });

  it("打开某次运行接着说，返回后回到自己的对话", async () => {
    const test = setupChat();
    await test.assistant.send("在忙什么");
    test.reply("s-1", "没什么");
    const saved = {
      workspacePath: web,
      agentKey: "any",
      sessionId: "s-9",
      agentId: "any",
      origin,
    };
    await test.assistant.open(saved);
    expect(test.opened).toHaveBeenLastCalledWith(
      expect.objectContaining({ resumeSessionId: "s-9", agentId: "any" }),
    );
    expect(test.assistant.store.getState().origin?.title).toBe("写日报");
    await test.assistant.send("精简一点");
    expect(test.said("s-9")[0]!.text).toBe("精简一点");
    // 还在回复时返回，等它说完再关。
    test.assistant.back();
    expect(test.assistant.store.getState().target?.sessionId).toBe("s-1");
    expect(test.closed).toEqual([]);
    test.reply("s-9", "好");
    expect(test.closed).toEqual(["s-9"]);
  });

  it("共用连接的 Agent：按正在执行工具的那段对话记，不看是谁的连接", async () => {
    const test = setupChat();
    await test.assistant.send("在忙什么");
    void test.run().catch(() => {});
    await settle();
    test.emit("s-1", {
      type: "tool_call",
      toolCallId: "1",
      title: "aaw-task-board_board_move_task",
      status: "pending",
    });
    await test.call("board_move_task");
    // 两段都在跑又认不出时，按没人在场的那段算。
    await test.call("session_find");
    test.reply("s-1", "好");
    await test.call("session_find");
    expect(test.callers).toEqual(["s-1", "写日报", "写日报"]);
  });
});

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
  const executor = createExecutor({
    taskBoard: {
      runConversation: async ({ onOpened }) => {
        await onOpened({ workspacePath: web, agentKey: "any", sessionId: "s" });
        const entry = (status: string) => ({
          entries: { s: { sessionId: "s", agentKey: "any", status } },
        });
        activity.setState(entry("waiting"));
        activity.setState(entry("running"));
        return "好了";
      },
    },
    activity: activity,
    agentId: () => "any",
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
  expect(savedConversation(rule, item)).toBeUndefined();
});

it("在对话里建、改、停用定时任务，和界面上是同一份", async () => {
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
  const run = createScheduleTools({
    executor: "supervisor",
    scheduledTasks: {
      ...scheduler,
      scheduleText,
      nextAt: (task) =>
        nextOccurrence(task.schedule, Math.max(task.cursor, Date.now()))?.at ??
        null,
    },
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
