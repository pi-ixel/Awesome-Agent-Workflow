import type { Context } from "cordis";
import type { OfficeService } from "./service.ts";
import type {} from "../host/service.ts";

export const name = "office";
export const inject = ["host"];

export function apply(ctx: Context): void {
  ctx.provide(name, {
    presentation: ctx.host.presentation,
  } satisfies OfficeService);
}

export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.tsx"));
}
