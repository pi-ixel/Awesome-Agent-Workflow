import type { Context } from "cordis";
import { createStore } from "zustand";
import { OptimizationRuntime } from "./engine/runtime.ts";
import type { OptimizationService, OptimizationState } from "./service.ts";

export const name = "optimization";
export const inject = ["host", "agents", "acpRuntime", "workbench"];
export function apply(ctx: Context): void {
  const { host, agents, acpRuntime, workbench } = ctx;
  const unavailable = () =>
    Promise.reject(new Error("请在 Desktop 中使用能力优化"));
  const runtime = host.optimization
    ? new OptimizationRuntime({
        host: host.optimization,
        agents,
        acp: acpRuntime,
        process: host.process,
        notify: (message, isError) =>
          workbench.showToast({ message, variant: isError ? "danger" : "ok" }),
      })
    : null;
  ctx.provide(name, {
    state:
      runtime?.state ??
      createStore<OptimizationState>(() => ({
        jobs: [],
        selectedId: null,
        draftTarget: null,
        error: null,
        isReady: true,
        permission: null,
      })),
    View: () => null,
    create: runtime?.create.bind(runtime) ?? unavailable,
    plan: runtime?.plan ?? unavailable,
    savePlan: runtime?.savePlan.bind(runtime) ?? unavailable,
    start: runtime?.start ?? unavailable,
    stop: runtime?.stop.bind(runtime) ?? unavailable,
    apply: runtime?.apply.bind(runtime) ?? unavailable,
    restore: runtime?.restore.bind(runtime) ?? unavailable,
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
