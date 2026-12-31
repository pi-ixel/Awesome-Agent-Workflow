import { expect, it, vi } from "vitest";
import { createAgentTools } from "../../../src/plugins/taskBoard/agent/agentTools.ts";
import { createBoard } from "../../../src/plugins/taskBoard/board/state.ts";
import type { SessionToolContext } from "../../../src/plugins/project/service.ts";
import type {
  AgentToolCall,
  AgentToolsHost,
} from "../../../src/plugins/host/types.ts";

function setup(
  http?: boolean,
  ownsSession?: Parameters<typeof createAgentTools>[2],
) {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const unbind = vi.fn(() => Promise.resolve());
  const host: AgentToolsHost = {
    bind: vi.fn(() =>
      Promise.resolve({
        name: "aaw-task-board",
        url: "http://127.0.0.1:1/mcp",
        token: "tok",
      }),
    ),
    unbind,
    listen: vi.fn(() => Promise.resolve(() => {})),
    onListed: vi.fn(() => Promise.resolve(() => {})),
    reply: vi.fn(() => Promise.resolve()),
  };
  const tools = createAgentTools(board, host, ownsSession);
  let established: ((id: string) => void) | undefined;
  let dispose: (() => Promise<void>) | undefined;
  const context = {
    workspacePath: "D:/repo",
    agentKey: "chrys",
    agentId: "chrys",
    sessionId: null,
    agent: {
      agentCapabilities: {
        mcpCapabilities: http === undefined ? {} : { http },
      },
    },
    onEstablished: (listener: (id: string) => void) => {
      established = listener;
    },
    onDispose: (listener: () => Promise<void>) => {
      dispose = listener;
    },
  } as unknown as SessionToolContext;
  const call = (name: string, args: Record<string, unknown> = {}) =>
    tools.run({
      callId: "c",
      token: "tok",
      name,
      arguments: args,
    } satisfies AgentToolCall);
  return {
    board,
    unbind,
    tools,
    context,
    call,
    establish: (id: string) => established?.(id),
    dispose: () => dispose?.(),
  };
}

it("按 HTTP 下发并带会话令牌，Agent 明确不支持 HTTP 时不给", async () => {
  const { tools, context } = setup(false);
  expect(await tools.provider(context)).toEqual([]);
  const ready = setup();
  expect(await ready.tools.provider(ready.context)).toEqual([
    {
      type: "http",
      name: "aaw-task-board",
      url: "http://127.0.0.1:1/mcp",
      headers: [{ name: "Authorization", value: "Bearer tok" }],
    },
  ]);
});

it("Supervisor 派发的会话不给看板工具，免得绕过验收", async () => {
  const { tools, context } = setup(
    undefined,
    ({ workspacePath }) => workspacePath === "D:/repo",
  );
  expect(await tools.provider(context)).toEqual([]);
  expect(
    await tools.provider({ ...context, workspacePath: "D:/other" }),
  ).toHaveLength(1);
});

it("查看、记备注、标完成都作用在本会话关联的任务上", async () => {
  const { board, tools, context, call, establish } = setup();
  await tools.provider(context);
  establish("s-1");
  await expect(call("task_view")).rejects.toThrow("本会话还没有关联任务");
  const id = await board.create({
    title: "修登录",
    notes: "看 auth",
    project: "D:/repo",
  });
  await board.link(
    id,
    {
      workspacePath: "D:/repo",
      agentKey: "chrys",
      sessionId: "s-1",
      title: "修登录",
    },
    true,
  );
  expect(await call("task_view")).toContain("状态：进行中");
  await call("task_update_notes", { text: "原因是令牌过期" });
  await call("task_complete", { summary: "改了刷新逻辑" });
  const task = board.store.getState().tasks[0]!;
  expect(task.notes).toBe(
    "看 auth\n\n原因是令牌过期\n\n完成说明：改了刷新逻辑",
  );
  expect(task.column).toBe("done");
  await call("task_update_notes", { text: "重写", mode: "replace" });
  expect(board.store.getState().tasks[0]!.notes).toBe("重写");
});

it("记待办放进待办列并归入会话的项目；会话关闭后令牌失效", async () => {
  const { board, unbind, tools, context, call, establish, dispose } = setup();
  await tools.provider(context);
  establish("s-2");
  expect(
    await call("task_create", { title: "补测试", notes: "边界情况" }),
  ).toContain("补测试");
  const task = board.store.getState().tasks[0]!;
  expect([task.column, task.project, task.notes]).toEqual([
    "todo",
    "D:/repo",
    "边界情况",
  ]);
  await expect(call("task_create", {})).rejects.toThrow("请提供任务标题");
  await dispose();
  expect(unbind).toHaveBeenCalledWith("tok");
  await expect(call("task_view")).rejects.toThrow("这个会话已关闭");
});

it("排期：记待办可带日期，task_set_dates 设起止或清除，格式不对时报错", async () => {
  const { board, tools, context, call, establish } = setup();
  await tools.provider(context);
  establish("s-3");
  await call("task_create", { title: "发版", dueDate: "2026-12-05" });
  const id = board.store.getState().tasks[0]!.id;
  expect(board.store.getState().tasks[0]!.dueDate).toBe("2026-12-05");
  await expect(
    call("task_create", { title: "坏日期", dueDate: "12/05" }),
  ).rejects.toThrow("YYYY-MM-DD");
  await expect(
    call("task_set_dates", { dueDate: "2026-12-05" }),
  ).rejects.toThrow("本会话还没有关联任务");
  await board.link(id, {
    workspacePath: "D:/repo",
    agentKey: "chrys",
    sessionId: "s-3",
    title: "发版",
  });
  await call("task_set_dates", {
    startDate: "2026-12-01",
    dueDate: "2026-12-04",
  });
  const task = () =>
    board.store.getState().tasks.find((item) => item.id === id)!;
  expect([task().startDate, task().dueDate]).toEqual([
    "2026-12-01",
    "2026-12-04",
  ]);
  expect(await call("task_view")).toMatch(/日期：.*12月1日 – .*12月4日/);
  await expect(
    call("task_set_dates", { startDate: "2026-12-09", dueDate: "2026-12-04" }),
  ).rejects.toThrow("开始日不能晚于截止日");
  await expect(
    call("task_set_dates", { startDate: "2026-12-01" }),
  ).rejects.toThrow("截止日");
  expect(await call("task_set_dates", {})).toBe("已清除日期");
  expect(task().dueDate).toBeNull();
});

it("MCP 页面检测：临时领令牌给出 HTTP 端点，检测完释放", async () => {
  const { tools, unbind } = setup();
  const { server, release } = await tools.probeServer();
  expect(server).toEqual({
    type: "http",
    name: "aaw-task-board",
    url: "http://127.0.0.1:1/mcp",
    headers: [{ name: "Authorization", value: "Bearer tok" }],
  });
  expect(unbind).not.toHaveBeenCalled();
  await release();
  expect(unbind).toHaveBeenCalledWith("tok");
});
