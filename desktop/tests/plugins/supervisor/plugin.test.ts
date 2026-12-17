/** 迭代 1 验收用例的 F 组和界面装配：用完整运行时，只模拟会话。 */
import { createElement } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Context } from "cordis";
import { beforeEach, expect, it, vi, type Mock } from "vitest";
import type { SessionTurnEvent } from "../../../src/plugins/project/service.ts";
import type {} from "../../../src/plugins/supervisor/service.ts";
import type {} from "../../../src/plugins/taskBoard/service.ts";
import type {} from "../../../src/plugins/workflow/service.ts";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";
import { installWorkbench as installWorkflowWorkbench } from "../../../src/plugins/workflow/index.ts";
import { isSessionInView } from "../../../src/plugins/workflow/ui/workbench.tsx";
import { workflowSummary } from "../workflow/helpers.ts";
import { ended, settle, web } from "./harness.ts";

beforeEach(() => {
  for (const key of [
    "task-board.v1",
    "supervisor.v1",
    "supervisor-view.v1",
    "supervisor-copies.v1",
  ])
    localStorage.removeItem(`aaw-desktop/${key}`);
});

async function withRuntime(
  run: (test: {
    readonly ctx: Context;
    readonly emit: (event: SessionTurnEvent) => void;
    readonly open: Mock;
  }) => Promise<void>,
  prepare?: (ctx: Context) => void,
) {
  let ctx!: Context;
  let open!: Mock;
  const listeners = new Set<(event: SessionTurnEvent) => void>();
  const emit = (event: SessionTurnEvent) =>
    [...listeners].forEach((listener) => listener(event));
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: async () => {} },
    undefined,
    (context) => {
      ctx = context;
      prepare?.(context);
      const { sessions, conversation } = context.project;
      open = vi.spyOn(sessions, "openPluginSession").mockResolvedValue({
        workspacePath: web,
        agentKey: "agent",
        sessionId: "s-1",
      });
      vi.spyOn(sessions, "readLiveSession").mockReturnValue(undefined);
      vi.spyOn(sessions, "pluginSessionReady").mockResolvedValue();
      vi.spyOn(sessions, "watchTurns").mockImplementation((_, listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      });
      vi.spyOn(conversation, "send").mockImplementation(() => {
        emit({ type: "started" });
        return true;
      });
    },
  );
  try {
    await runtime.ready;
    await run({ ctx, emit, open });
  } finally {
    await runtime.shutdown();
  }
}

const taskIn = (ctx: Context, id: string) =>
  ctx.taskBoard.store.getState().tasks.find((task) => task.id === id);
const items = (ctx: Context) => ctx.supervisor.store.getState().items;

function show(ctx: Context, section: string) {
  const entry = ctx.workbench
    .getSnapshot()
    .sidebar.find(({ id }) => id === section);
  return render(createElement(entry!.WorkArea!, { project: null }));
}

it("F1 F2 F6 待办交给 Supervisor：生成跟进项，待办上看得到状态，完成后一起完成", async () => {
  await withRuntime(async ({ ctx, emit, open }) => {
    const id = await ctx.taskBoard.create({
      title: "修复登录超时",
      notes: "看 auth 模块",
      project: web,
    });
    const view = show(ctx, "task-board");
    try {
      const todo = screen.getByRole("region", { name: "待办" });
      await userEvent.click(
        within(todo).getByRole("button", { name: "交给 Supervisor" }),
      );
      await screen.findByRole("button", { name: "跟进项：等你确认" });
      expect(items(ctx)).toHaveLength(1);
      const [item] = items(ctx);
      expect(item).toMatchObject({
        title: "修复登录超时",
        goal: "看 auth 模块",
        project: web,
        taskId: id,
        status: "proposed",
      });
      expect(open).not.toHaveBeenCalled();

      await act(async () => {
        await ctx.supervisor.start(item!.id);
        await settle();
      });
      expect(taskIn(ctx, id)).toMatchObject({
        column: "doing",
        sessions: [{ sessionId: "s-1" }],
      });
      await act(async () => {
        emit(ended("completed"));
        await settle();
      });
      await userEvent.click(
        screen.getByRole("button", { name: "跟进项：已停下" }),
      );
      expect(ctx.supervisor.store.getState().detail).toBe(item!.id);
      expect(ctx.workbench.navigation.getState().sidebarId).toBe("supervisor");

      await act(() => ctx.supervisor.complete(item!.id));
      expect(taskIn(ctx, id)?.column).toBe("done");
    } finally {
      view.unmount();
    }
  });
});

it("F5 F6 待办删掉后跟进项照常；还有别的没结束时待办不动", async () => {
  await withRuntime(async ({ ctx, emit }) => {
    const taskId = await ctx.taskBoard.create({ title: "改版", project: web });
    const first = await ctx.supervisor.create(
      { title: "第一步", project: web, taskId },
      "user",
    );
    const second = await ctx.supervisor.create(
      { title: "第二步", project: web, taskId },
      "user",
    );
    await ctx.supervisor.start(first);
    await settle();
    emit(ended("completed"));
    await settle();
    await ctx.supervisor.complete(first);
    expect(taskIn(ctx, taskId)?.column).toBe("doing");

    await ctx.taskBoard.remove(taskId);
    await ctx.supervisor.start(second);
    await settle();
    emit(ended("completed"));
    await settle();
    await ctx.supervisor.complete(second);
    expect(items(ctx).every((item) => item.status === "done")).toBe(true);
  });
});

it("A13 用工作流做：在跟进项的项目里启动，待办进入进行中，不另开会话", async () => {
  const start = vi.fn(() => Promise.resolve({ runId: "run-1" }));
  await withRuntime(
    async ({ ctx, open }) => {
      // 工作流的界面部分比 Supervisor 后装。
      await installWorkflowWorkbench(ctx);
      await vi.waitFor(() =>
        expect(ctx.workflowUi.delegate.options.getState()).toHaveLength(1),
      );
      const taskId = await ctx.taskBoard.create({
        title: "加导出",
        project: web,
      });
      const id = await ctx.supervisor.create(
        {
          title: "加导出",
          project: web,
          taskId,
          workflow: { id: "aaw-dev", entry: "dev", name: "AAW 轻量开发" },
        },
        "user",
      );
      await ctx.supervisor.start(id);
      await settle();
      expect(start).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          workflowId: "aaw-dev",
          entry: "dev",
          workspacePath: web,
          inputs: { requirement: "加导出" },
        }),
        expect.anything(),
      );
      expect(items(ctx)[0]).toMatchObject({
        status: "running",
        run: { project: web, runId: "run-1" },
      });
      expect(taskIn(ctx, taskId)?.column).toBe("doing");
      expect(open).not.toHaveBeenCalled();

      // 人在 Supervisor 页时，工作流推进到下一步不切走界面。
      ctx.workbench.navigation.getState().openSidebar(null);
      expect(isSessionInView(ctx.workbench)).toBe(true);
      ctx.supervisor.openFollowUp(id);
      expect(isSessionInView(ctx.workbench)).toBe(false);
    },
    ({ workflow }) => {
      vi.spyOn(workflow, "workflows").mockResolvedValue([workflowSummary()]);
      vi.spyOn(workflow, "preflight").mockResolvedValue({
        items: [
          {
            id: "a",
            label: "Agent",
            status: "pass",
            message: "已就绪",
            hint: "",
          },
        ],
      });
      vi.spyOn(workflow, "start").mockImplementation(start);
    },
  );
});

it("在简报上新建、修改、开始；角标是需要你的数量", async () => {
  await withRuntime(async ({ ctx }) => {
    const entry = ctx.workbench
      .getSnapshot()
      .sidebar.find(({ id }) => id === "supervisor")!;
    const view = show(ctx, "supervisor");
    const sidebar = render(createElement(entry.View, { project: null }));
    try {
      expect(screen.getByText("没有要你处理的事")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "新建跟进项" }));
      const creating = screen.getByRole("dialog", { name: "跟进项详情" });
      await userEvent.type(
        within(creating).getByRole("textbox", { name: "名称" }),
        "升级依赖",
      );
      await userEvent.click(
        within(creating).getByRole("button", { name: "创建" }),
      );
      await waitFor(() => expect(items(ctx)).toHaveLength(1));
      expect(entry.unread?.getCount()).toBe(1);
      const { id } = items(ctx)[0]!;
      expect(screen.getByRole("button", { name: "开始" })).toBeDisabled();

      await act(() => ctx.supervisor.edit(id, { project: web }, "user"));
      await userEvent.click(screen.getByRole("button", { name: "升级依赖" }));
      const detail = screen.getByRole("dialog", { name: "跟进项详情" });
      await userEvent.type(
        within(detail).getByRole("textbox", { name: "完成标准" }),
        "测试通过",
      );
      await userEvent.click(
        within(detail).getByRole("button", { name: "开始" }),
      );
      await waitFor(() => expect(items(ctx)[0]!.status).toBe("running"));
      expect(items(ctx)[0]!.approved?.criteria).toBe("测试通过");
      expect(entry.unread?.getCount()).toBe(0);
    } finally {
      sidebar.unmount();
      view.unmount();
    }
  });
});

it("F3 看板抽屉和 Supervisor 页面是同一段对话", async () => {
  await withRuntime(async ({ ctx, open }) => {
    ctx.taskBoard.store.setState({ assistantOpen: true });
    const placeholder = "说一件要做的事…";
    const board = show(ctx, "task-board");
    await userEvent.type(
      screen.getByPlaceholderText(placeholder, { exact: false }),
      "整理一下{Enter}",
    );
    await settle();
    board.unmount();
    const calls = open.mock.calls.length;
    const page = show(ctx, "supervisor");
    await settle();
    // 换到另一处打开，不会再建一个会话。
    expect(open.mock.calls).toHaveLength(calls);
    expect(
      screen.getByRole("complementary", { name: "Supervisor" }),
    ).toBeInTheDocument();
    page.unmount();
  });
});

it("D6 上次没来得及删的提问副本，启动后仍不出现在会话列表", async () => {
  const copy = { workspacePath: web, agentKey: "agent", sessionId: "copy" };
  localStorage.setItem(
    "aaw-desktop/supervisor-copies.v1",
    JSON.stringify([copy, { sessionId: 1 }]),
  );
  let exclude!: Mock;
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: async () => {} },
    undefined,
    (context) => {
      exclude = vi.spyOn(
        context.project.sessions,
        "excludeSessionsFromCatalog",
      );
    },
  );
  try {
    await runtime.ready;
    expect(exclude).toHaveBeenCalledWith([copy]);
  } finally {
    await runtime.shutdown();
  }
});
