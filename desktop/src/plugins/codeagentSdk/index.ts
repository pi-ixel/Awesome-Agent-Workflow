import type { Context } from "cordis";
import { createSdkProvider } from "./sessions/provider.ts";
export const name = "codeagentSdk";
export const inject = ["agentRuntime", "agents", "host"];
export function apply(ctx: Context): void {
  const provider = createSdkProvider(ctx.host, ctx.agents);
  ctx.provide(name, { shutdown: () => provider.service.shutdown() });
  ctx.effect(
    () => ctx.agentRuntime.register(provider),
    "codeagentSdk:provider",
  );
  ctx.effect(() => () => provider.service.shutdown(), "codeagentSdk:resources");
}
