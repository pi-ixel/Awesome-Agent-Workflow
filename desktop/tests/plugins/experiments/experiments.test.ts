import { Context, type Plugin } from "cordis";
import { afterEach, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { bindExperiments } from "../../../src/bootstrap/experiments.ts";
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
    await vi.waitFor(() => expect(ctx.get("supervisor")).toBeDefined());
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

/** 加载多久、成不成由用例决定。 */
function withLoader(load: () => Promise<Plugin>) {
  const store = createStore(() => ({ supervisor: true }));
  const root = new Context();
  root.provide("experiments", {
    store,
    change: (_id, supervisor) => {
      store.setState({ supervisor });
      return Promise.resolve();
    },
  });
  const ready = bindExperiments(root, { supervisor: load });
  return { store, ready };
}

it("加载期间关了又打开，加载完照样装上，只装一次；关着就不装", async () => {
  let finish!: (plugin: Plugin) => void;
  const load = vi.fn(
    () => new Promise<Plugin>((resolve) => (finish = resolve)),
  );
  const apply = vi.fn();
  const { store, ready } = withLoader(load);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  store.setState({ supervisor: false });
  store.setState({ supervisor: true });
  finish({ name: "late", apply });
  await ready;
  await settle();
  expect(load).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledTimes(1);

  store.setState({ supervisor: false });
  store.setState({ supervisor: true });
  store.setState({ supervisor: false });
  finish({ name: "late", apply });
  await settle();
  expect(apply).toHaveBeenCalledTimes(1);
});

it("没加载成不挡启动，关掉再打开会重新加载", async () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const apply = vi.fn();
  const load = vi
    .fn<() => Promise<Plugin>>()
    .mockRejectedValueOnce(new Error("断了"))
    .mockResolvedValue({ name: "retry", apply });
  const { store, ready } = withLoader(load);
  await ready;
  expect(report).toHaveBeenCalledOnce();
  store.setState({ supervisor: false });
  store.setState({ supervisor: true });
  await vi.waitFor(() => expect(apply).toHaveBeenCalledOnce());
  report.mockRestore();
});

it("读不懂的记录按全部关闭处理", () => {
  expect(parseExperiments(null)).toEqual({ supervisor: false });
  expect(parseExperiments("{")).toEqual({ supervisor: false });
  expect(parseExperiments('{"supervisor":"yes"}')).toEqual({
    supervisor: false,
  });
  expect(parseExperiments('{"supervisor":true}')).toEqual({ supervisor: true });
});
