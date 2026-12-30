import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Context } from "cordis";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";
import type {} from "../../../src/plugins/taskBoard/service.ts";
import type { SessionTurnEvent } from "../../../src/plugins/project/service.ts";

beforeEach(() => localStorage.removeItem("aaw-desktop/task-board.v1"));

function start(setup?: (ctx: Context) => void) {
  let context: Context | undefined;
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: async () => {} },
    undefined,
    (ctx) => {
      context = ctx;
      setup?.(ctx);
    },
  );
  return { runtime, ctx: () => context! };
}

it("新建与编辑共用详情：取消即放弃，点「创建」才落盘，再打开是编辑", async () => {
  const { runtime } = start();
  try {
    const { workbench } = await runtime.ready;
    const entry = workbench
      .getSnapshot()
      .sidebar.find(({ id }) => id === "task-board");
    expect(entry?.label).toBe("任务看板");
    const view = render(createElement(entry!.WorkArea!, { project: null }));
    try {
      await userEvent.click(
        screen.getByRole("button", { name: "在待办中新建任务" }),
      );
      const dialog = screen.getByRole("dialog", { name: "任务详情" });
      expect(
        within(dialog).queryByRole("button", { name: "删除任务" }),
      ).toBeNull();
      expect(
        within(dialog).getByRole("button", { name: "创建" }),
      ).toBeDisabled();
      await userEvent.type(
        within(dialog).getByRole("textbox", { name: "任务标题" }),
        "不要了",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "取消" }),
      );
      expect(screen.queryByRole("dialog", { name: "任务详情" })).toBeNull();
      expect(screen.queryByText("不要了")).toBeNull();

      await userEvent.click(
        screen.getByRole("button", { name: "在待办中新建任务" }),
      );
      const creating = screen.getByRole("dialog", { name: "任务详情" });
      await userEvent.type(
        within(creating).getByRole("textbox", { name: "任务标题" }),
        "整理发布说明",
      );
      await userEvent.click(
        within(creating).getByRole("button", { name: "创建" }),
      );
      const todo = screen.getByRole("region", { name: "待办" });
      await waitFor(() =>
        expect(within(todo).getByText("整理发布说明")).toBeInTheDocument(),
      );
      expect(screen.queryByRole("dialog", { name: "任务详情" })).toBeNull();
      // 再打开就是编辑：有删除和「完成」，标题保留。
      await userEvent.click(within(todo).getByText("整理发布说明"));
      const editing = screen.getByRole("dialog", { name: "任务详情" });
      expect(
        within(editing).getByRole("button", { name: "删除任务" }),
      ).toBeInTheDocument();
      expect(
        within(editing).getByRole("button", { name: "完成" }),
      ).toBeInTheDocument();
      expect(
        within(editing).getByRole("textbox", { name: "任务标题" }),
      ).toHaveValue("整理发布说明");
    } finally {
      view.unmount();
    }
  } finally {
    await runtime.shutdown();
  }
});

it("交给 Agent：直接发标题和备注，先关联再发消息，任务进入进行中", async () => {
  const target = {
    workspacePath: "D:/repo",
    agentKey: "chrys",
    sessionId: "s-1",
  };
  const open = vi.fn(() => Promise.resolve(target));
  const send = vi.fn(() => true);
  const { runtime, ctx } = start((context) => {
    vi.spyOn(context.project.sessions, "openPluginSession").mockImplementation(
      open,
    );
    vi.spyOn(
      context.project.sessions,
      "pluginSessionReady",
    ).mockResolvedValue();
    vi.spyOn(context.project.conversation, "send").mockImplementation(send);
  });
  try {
    await runtime.ready;
    const board = ctx().taskBoard;
    const id = await board.create({
      title: "修复登录超时",
      notes: "看 auth 模块",
    });
    await board.dispatch(id, "D:/repo");
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: "D:/repo",
        title: "修复登录超时",
      }),
    );
    expect(send).toHaveBeenCalledWith(target, "修复登录超时\n\n看 auth 模块");
    const task = board.store.getState().tasks.find((item) => item.id === id)!;
    expect(task.column).toBe("doing");
    expect(task.project).toBe("D:/repo");
    expect(task.sessions.map(({ sessionId }) => sessionId)).toEqual(["s-1"]);
  } finally {
    await runtime.shutdown();
  }
});

it("消息没发出时会话仍挂在任务上", async () => {
  const target = {
    workspacePath: "D:/repo",
    agentKey: "chrys",
    sessionId: "s-2",
  };
  const { runtime, ctx } = start((context) => {
    vi.spyOn(context.project.sessions, "openPluginSession").mockResolvedValue(
      target,
    );
    vi.spyOn(
      context.project.sessions,
      "pluginSessionReady",
    ).mockResolvedValue();
    vi.spyOn(context.project.conversation, "send").mockReturnValue(false);
  });
  try {
    await runtime.ready;
    const board = ctx().taskBoard;
    const id = await board.create({ title: "补测试" });
    await expect(board.dispatch(id, "D:/repo")).rejects.toThrow("消息没有发出");
    expect(
      board.store.getState().tasks.find((item) => item.id === id)!.sessions,
    ).toHaveLength(1);
  } finally {
    await runtime.shutdown();
  }
});

it("关联会话开始一轮时待办进入进行中，一轮结束不判定完成，已完成不因接着聊退回", async () => {
  const listeners: ((event: SessionTurnEvent) => void)[] = [];
  const { runtime, ctx } = start((context) => {
    vi.spyOn(context.project.sessions, "watchTurns").mockImplementation(
      (_target, listener) => {
        listeners.push(listener);
        return () => {};
      },
    );
  });
  try {
    await runtime.ready;
    const board = ctx().taskBoard;
    const id = await board.create({ title: "补文档" });
    await board.link(id, {
      workspacePath: "D:/repo",
      agentKey: "chrys",
      sessionId: "s-3",
      title: "补文档",
    });
    const column = () =>
      board.store.getState().tasks.find((item) => item.id === id)!.column;
    await waitFor(() => expect(listeners).toHaveLength(1));
    const emit = (event: SessionTurnEvent) =>
      listeners.forEach((listener) => listener(event));
    emit({ type: "started" });
    await waitFor(() => expect(column()).toBe("doing"));
    emit({ type: "ended", outcome: "failed", stopReason: null, error: "断网" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(column()).toBe("doing");
    emit({
      type: "ended",
      outcome: "completed",
      stopReason: "end_turn",
      error: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(column()).toBe("doing");
    await board.move(id, "done");
    emit({ type: "started" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(column()).toBe("done");
  } finally {
    await runtime.shutdown();
  }
});

it("详情开着时任务被别处改了：没动过的输入框跟着变，关闭时不覆盖", async () => {
  const { runtime, ctx } = start();
  try {
    const { workbench } = await runtime.ready;
    const board = ctx().taskBoard;
    const id = await board.create({ title: "查日志", notes: "原备注" });
    const entry = workbench
      .getSnapshot()
      .sidebar.find(({ id: section }) => section === "task-board");
    const view = render(createElement(entry!.WorkArea!, { project: null }));
    try {
      await userEvent.click(screen.getByRole("button", { name: "查日志" }));
      const dialog = screen.getByRole("dialog", { name: "任务详情" });
      await act(() => board.change(id, { notes: "Agent 写的进展" }));
      expect(within(dialog).getByRole("textbox", { name: "备注" })).toHaveValue(
        "Agent 写的进展",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "关闭" }),
      );
      await waitFor(() =>
        expect(
          board.store.getState().tasks.find((task) => task.id === id)!.notes,
        ).toBe("Agent 写的进展"),
      );
    } finally {
      view.unmount();
    }
  } finally {
    await runtime.shutdown();
  }
});
