import type { Context } from "cordis";
import { openTrace, type TraceReader } from "./service.ts";
import { openChrysTrace } from "./chrys/reader.ts";
export const name = "trace";
export const inject = ["host"];
export function apply(ctx: Context) {
  const host = ctx.host.trace;
  let active: { key: string; reader: TraceReader } | undefined;
  let disposed = false;
  ctx.provide(name, {
    open(target) {
      if (!host || disposed) return undefined;
      const archive = host.archive;
      if (target.agentId === "chrys" && !archive) return undefined;
      const key = JSON.stringify([
        target.agentId,
        target.sessionId,
        target.cwd,
      ]);
      return {
        refresh(current = () => true) {
          if (disposed || !current()) return Promise.resolve(undefined);
          if (active?.key !== key)
            active = {
              key,
              reader:
                target.agentId === "chrys" && archive
                  ? openChrysTrace(archive, target)
                  : openTrace(host, target),
            };
          const owner = active;
          return owner.reader.refresh(() => current() && owner === active);
        },
        detail(source, offset, hash, block) {
          return active?.key === key
            ? active.reader.detail(source, offset, hash, block)
            : Promise.reject(new Error("会话已切换"));
        },
      };
    },
  });
  ctx.effect(
    () => () => {
      disposed = true;
      active = undefined;
    },
    "trace:resources",
  );
}
export async function installWorkbench(ctx: Context) {
  await ctx.plugin(await import("./ui/workbench.tsx"));
}
