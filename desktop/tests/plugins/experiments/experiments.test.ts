import type { Context } from "cordis";
import { afterEach, expect, it } from "vitest";
import type {} from "../../../src/plugins/experiments/service.ts";
import type {} from "../../../src/plugins/scheduledTasks/service.ts";
import type {} from "../../../src/plugins/supervisor/service.ts";
import type {} from "../../../src/plugins/taskBoard/service.ts";
import { parseExperiments } from "../../../src/plugins/experiments/types.ts";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";

const key = "aaw-desktop/experiments.v1";

afterEach(() => localStorage.removeItem(key));

async function withRuntime(run: (ctx: Context) => void | Promise<void>) {
  let ctx!: Context;
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: async () => {} },
    undefined,
    (context) => {
      ctx = context;
    },
  );
  try {
    await runtime.ready;
    await run(ctx);
  } finally {
    await runtime.shutdown();
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("Supervisor 默认关闭：没有入口，看板不显示它的对话", async () => {
  localStorage.setItem(key, JSON.stringify({ supervisor: false }));
  await withRuntime((ctx) => {
    expect(ctx.experiments.store.getState().supervisor).toBe(false);
    expect(ctx.get("supervisor")).toBeUndefined();
    expect(ctx.taskBoard.store.getState().hasSupervisor).toBe(false);
    const view = ctx.workbench.getSnapshot();
    expect(view.sidebar.map(({ id }) => id)).not.toContain("supervisor");
    expect(view.settings.map(({ id }) => id)).toContain("experiments");
  });
});

it("在设置里打开就装上，关掉就卸载，开关记下来", async () => {
  localStorage.setItem(key, JSON.stringify({ supervisor: false }));
  await withRuntime(async (ctx) => {
    await ctx.experiments.change("supervisor", true);
    await settle();
    expect(ctx.get("supervisor")).toBeDefined();
    expect(ctx.taskBoard.store.getState().hasSupervisor).toBe(true);
    // 交给它做的定时任务跟着显示和运行。
    expect(ctx.scheduledTasks.store.getState().executors).toContain(
      "supervisor",
    );
    expect(ctx.workbench.getSnapshot().sidebar.map(({ id }) => id)).toContain(
      "supervisor",
    );
    expect(JSON.parse(localStorage.getItem(key) ?? "{}")).toEqual({
      supervisor: true,
    });

    await ctx.experiments.change("supervisor", false);
    await settle();
    expect(ctx.get("supervisor")).toBeUndefined();
    expect(ctx.taskBoard.store.getState().hasSupervisor).toBe(false);
    expect(ctx.scheduledTasks.store.getState().executors).not.toContain(
      "supervisor",
    );
    expect(
      ctx.workbench.getSnapshot().sidebar.map(({ id }) => id),
    ).not.toContain("supervisor");
  });
});

it("读不懂的记录按全部关闭处理", () => {
  expect(parseExperiments(null)).toEqual({ supervisor: false });
  expect(parseExperiments("{")).toEqual({ supervisor: false });
  expect(parseExperiments('{"supervisor":"yes"}')).toEqual({
    supervisor: false,
  });
  expect(parseExperiments('{"supervisor":true}')).toEqual({ supervisor: true });
});
