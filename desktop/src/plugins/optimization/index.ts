import type { Context } from "cordis";
import { createStore } from "zustand";
import { OptimizationRuntime } from "./engine/runtime.ts";
import type { OptimizationService, OptimizationState } from "./service.ts";

export const name = "optimization";
export const inject = ["host", "agents", "agentRuntime", "workbench"];
export function apply(ctx: Context): void {
  const { host, agents, agentRuntime, workbench } = ctx;
  const unavailable = () =>
    Promise.reject(new Error("请在 Desktop 中使用能力优化"));
  const runtime = host.optimization
    ? new OptimizationRuntime({
        host: host.optimization,
        agents,
        acp: agentRuntime,
        process: host.process,
        notify: (message, isError) =>
          workbench.showToast({ message, variant: isError ? "danger" : "ok" }),
      })
    : null;
  let active = 0;
  async function run<T extends unknown[]>(
    action: ((...args: T) => Promise<void>) | undefined,
    ...args: T
  ) {
    if (!action) return unavailable();
    if (host.exitGate.isExiting()) throw new Error("Desktop 正在退出");
    active++;
    runtime?.state.setState({ isWorking: true });
    try {
      await action(...args);
    } finally {
      active--;
      runtime?.state.setState({ isWorking: active > 0 });
    }
  }
  ctx.provide(name, {
    state:
      runtime?.state ??
      createStore<OptimizationState>(() => ({
        jobs: [],
        selectedId: null,
        draftTarget: null,
        error: null,
        isReady: true,
        isWorking: false,
        permission: null,
      })),
    View: () => null,
    create: runtime?.create.bind(runtime) ?? unavailable,
    plan: (id) => run(runtime?.plan, id),
    savePlan: runtime?.savePlan.bind(runtime) ?? unavailable,
    start: (id, plan) => run(runtime?.start, id, plan),
    stop: runtime?.stop.bind(runtime) ?? unavailable,
    apply: (id, round) => run(runtime?.apply.bind(runtime), id, round),
    restore: (id) => run(runtime?.restore.bind(runtime), id),
    respondPermission: runtime?.respondPermission ?? (() => {}),
    select: runtime?.select ?? (() => {}),
    shortcut: runtime?.shortcut ?? (() => {}),
    onNavigate: runtime?.onNavigate ?? (() => () => {}),
    shutdown: runtime?.shutdown.bind(runtime) ?? (() => Promise.resolve()),
  } satisfies OptimizationService);
  ctx.effect(() => () => runtime?.shutdown(), "optimization:resources");
}
export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.tsx"));
}
