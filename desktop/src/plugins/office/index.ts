import type { Context } from "cordis";
import { createOfficeService } from "./service.ts";

export const name = "office";
export const inject = ["host"];

export function apply(ctx: Context): void {
  const office = createOfficeService(ctx.host.office);
  ctx.provide(name, office);
  ctx.effect(() => () => office.flush(), "office:resources");
}

export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.tsx"));
}
