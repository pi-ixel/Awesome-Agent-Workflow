import type { Context } from "cordis";
import { createRuntime } from "./core/registry.ts";
export const name = "agentRuntime";
export const inject: string[] = [];
export function apply(ctx: Context): void {
  const runtime = createRuntime();
  ctx.provide(name, runtime);
  ctx.effect(() => () => runtime.shutdown(), "agentRuntime:resources");
}
