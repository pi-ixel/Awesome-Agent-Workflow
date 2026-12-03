import { createElement } from "react";
import type { Context } from "cordis";
import { MarketPage } from "./ui/MarketPage.tsx";
import type { MarketplaceService } from "./service.ts";
import type { MarketplaceHost } from "../../contracts/marketplace/types.ts";

export const name = "marketplace";
export const inject = ["host", "agents", "workbench"];

export function apply(ctx: Context): void {
  const { host, agents, workbench } = ctx;
  const native = host.marketplace;
  const sessions = new Set<() => Promise<void>>();
  let active = true;
  const marketHost: MarketplaceHost | undefined = native && {
    async open(kind) {
      if (!active) throw new Error("企业市场已关闭");
      const pending = native.open(kind);
      const release = () => {
        if (!sessions.delete(release)) return Promise.resolve();
        return pending.then(
          (session) => session.close(),
          () => {},
        );
      };
      sessions.add(release);
      try {
        const session = await pending;
        if (!sessions.has(release)) throw new Error("企业市场已关闭");
        return { ...session, close: release };
      } catch (error) {
        sessions.delete(release);
        throw error;
      }
    },
  };
  ctx.effect(
    () => async () => {
      active = false;
      await Promise.allSettled([...sessions].map((release) => release()));
    },
    "marketplace:resources",
  );
  async function checkCodeAgent() {
    const configuration = agents.executableConfiguration("codeagent");
    if (!configuration) return false;
    const detected = configuration.detectedPath;
    if (detected && (await host.commands.pathExists(detected))) return true;
    await configuration.probe();
    return !!agents.executableConfiguration("codeagent")?.detectedPath;
  }
  ctx.provide("marketplace", {
    Page: marketHost
      ? ({ onViewLocal, onConfigureMcp, ...props }) =>
          createElement(MarketPage, {
            ...props,
            host: marketHost,
            checkCodeAgent,
            onOpenExternal: host.shell.openExternal,
            onConfigure: () => {
              onViewLocal();
              workbench.navigation.getState().openSettingsTab("agents");
            },
            onViewLocal(name) {
              if (agents.configuration.getState().activeAgentId !== "codeagent")
                agents.select("codeagent");
              onViewLocal(name);
            },
            onConfigureMcp:
              onConfigureMcp &&
              ((configuration) => {
                if (
                  agents.configuration.getState().activeAgentId !== "codeagent"
                )
                  agents.select("codeagent");
                onConfigureMcp(configuration);
              }),
          })
      : null,
  } satisfies MarketplaceService);
}
