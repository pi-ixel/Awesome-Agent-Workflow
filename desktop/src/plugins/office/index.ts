import type { Context } from "cordis";
import type { OfficeService } from "./service.ts";
import type {} from "../host/service.ts";

export const name = "office";
export const inject = ["host"];

export function apply(ctx: Context): void {
  const host = ctx.host.presentation;
  const leases = new Set<string>();
  let disposed = false;
  ctx.effect(() => async () => {
    disposed = true;
    const active = [...leases];
    leases.clear();
    if (host) await Promise.allSettled(active.map((lease) => host.release(lease)));
  }, "office:resources");
  ctx.provide(name, {
    presentation: host && {
      ...host,
      async open(path, createDraft) {
        if (disposed) throw new Error("演示文稿服务已关闭");
        const handle = await host.open(path, createDraft);
        if (disposed) {
          await host.release(handle.lease);
          throw new Error("演示文稿服务已关闭");
        }
        leases.add(handle.lease);
        return handle;
      },
      async release(lease) {
        if (leases.delete(lease)) await host.release(lease);
      },
    },
  } satisfies OfficeService);
}

export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.tsx"));
}
