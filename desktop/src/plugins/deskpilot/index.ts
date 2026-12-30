import type { Context } from "cordis";
import { createElement } from "react";
import { desktopSettingsKey } from "../configuration/service.ts";
import { createDeskPilotSessionTools } from "./session/sessionTools.ts";
import { DeskPilotSettings } from "./ui/Settings.tsx";
import type { DeskPilotService } from "./service.ts";
import type { DeskPilotHost } from "../host/service.ts";
import type { SessionTarget } from "../project/service.ts";

export const name = "deskpilot";
export const inject = [
  "host",
  "project",
  "workbench",
  "diagnostics",
  "configuration",
];

export function installWorkbench(ctx: Context): Promise<void> {
  void ctx;
  return Promise.resolve();
}

const activationWatchers = new Map<
  string,
  { activationId: string; active: boolean; stop: () => void }
>();

export function watchDeskPilotTurns(
  host: DeskPilotHost,
  sessions: Context["project"]["sessions"],
  target: SessionTarget,
  onError: (error: unknown) => void,
  activationId?: string,
) {
  if (!activationId) {
    return sessions.watchTurns(target, (event) => {
      if (event.type !== "ended" || !target.sessionId) return;
      void host.releaseLease(target.sessionId).catch(onError);
    });
  }
  const key = JSON.stringify([
    target.workspacePath,
    target.agentKey,
    target.sessionId,
  ]);
  const previous = activationWatchers.get(key);
  if (previous?.activationId === activationId) return previous.stop;
  if (previous) {
    previous.active = false;
    previous.stop();
  }
  const watcher = {
    activationId,
    active: true,
    stop: () => {},
  };
  const unsubscribe = sessions.watchTurns(target, (event) => {
    if (!watcher.active || event.type !== "ended" || !target.sessionId) return;
    const sessionId = target.sessionId;
    const release = host.releaseControl
      ? host.releaseControl(sessionId, activationId)
      : host.releaseLease(sessionId);
    void release.catch(onError);
    watcher.stop();
  });
  watcher.stop = () => {
    watcher.active = false;
    unsubscribe();
    if (activationWatchers.get(key) === watcher) activationWatchers.delete(key);
  };
  activationWatchers.set(key, watcher);
  return watcher.stop;
}

function stopDeskPilotTurns(target: SessionTarget, activationId: string): void {
  const key = JSON.stringify([
    target.workspacePath,
    target.agentKey,
    target.sessionId,
  ]);
  const watcher = activationWatchers.get(key);
  if (watcher?.activationId !== activationId) return;
  watcher.stop();
}

function clearDeskPilotWatchers(): void {
  for (const watcher of [...activationWatchers.values()]) watcher.stop();
}

export function apply(ctx: Context): void {
  const { host, project, workbench, diagnostics, configuration } = ctx;
  const native = host.deskpilot;
  const logger = diagnostics.createLogger("deskpilot");
  const settings = configuration.register(desktopSettingsKey, [
    "deskpilotEnabled",
  ]);
  const isEnabled = () => settings.read()?.deskpilotEnabled !== false;
  let currentSession = "";
  const targets = new Map<string, SessionTarget>();
  const stopWatching = clearDeskPilotWatchers;
  const requiredNative = () => {
    if (!native) throw new Error("DeskPilot 仅在 Desktop 原生环境可用");
    return native;
  };
  const service: DeskPilotService = {
    isEnabled,
    setEnabled: async (enabled) => {
      settings.update({ deskpilotEnabled: enabled });
      if (!enabled) {
        stopWatching();
        currentSession = "";
        await native?.shutdown();
      }
    },
    status: () => (native ? native.status() : Promise.resolve(null)),
    revoke: (sessionId) => requiredNative().revoke(sessionId),
    listAllowedApps: () =>
      native ? native.listAllowedApps() : Promise.resolve([]),
    addAllowedApp: (process) => requiredNative().addAllowedApp(process),
    removeAllowedApp: (process) => requiredNative().removeAllowedApp(process),
    exportAudit: (sessionId) => requiredNative().exportAudit(sessionId),
    cleanupAudit: (sessionId) => requiredNative().cleanupAudit(sessionId),
  };

  ctx.provide(name, service);
  ctx.effect(() => () => settings.dispose(), "deskpilot:configuration");
  ctx.effect(
    () =>
      workbench.register("settings", {
        id: "deskpilot",
        label: "Computer Use",
        group: "agent",
        Icon: () =>
          createElement(
            "span",
            { className: "text-ui-xs font-semibold" },
            "DP",
          ),
        View: () => createElement(DeskPilotSettings, { service }),
      }),
    "deskpilot:settings",
  );
  ctx.effect(
    () => () => {
      stopWatching();
      currentSession = "";
      void native?.shutdown().catch((error: unknown) => {
        logger.warn("DeskPilot 停用回收失败", { reason: String(error) });
      });
    },
    "deskpilot:resources",
  );
  if (!native) return;

  ctx.inject(["mcp"], (scoped) => {
    scoped.effect(
      () =>
        scoped.mcp.registerBuiltin({
          id: "deskpilot",
          name: "Computer Use",
          description: "按应用授权操作 Windows 桌面、UIA 和共管浏览器。",
          scope: "支持 HTTP MCP 的 Desktop 会话",
          probe: {
            transport: "http",
            acquire: async () => {
              const config = await requiredNative().provision("mcp-probe");
              return {
                server: {
                  type: "http",
                  name: config.name,
                  url: config.url,
                  headers: Object.entries(config.headers).map(
                    ([name, value]) => ({ name, value }),
                  ),
                },
                release: () => requiredNative().retire("mcp-probe"),
              };
            },
          },
        }),
      "deskpilot:mcp-catalog",
    );
  });

  ctx.effect(
    () =>
      project.sessions.registerSessionTools(
        createDeskPilotSessionTools(
          native,
          isEnabled,
          (sessionId, listener) =>
            project.sessions.watchTurns(sessionId, listener),
          (target) => project.conversation.cancel(target),
          (target) => {
            if (target.sessionId) targets.set(target.sessionId, target);
          },
        ),
      ),
    "deskpilot:session-tools",
  );
  ctx.effect(() => {
    const pending = [
      native.onLease(({ session_id: sessionId, active }) => {
        if (active) {
          currentSession = sessionId;
        } else if (currentSession === sessionId) {
          currentSession = "";
          stopWatching();
        }
      }),
      native.onTakeover(({ session_id: sessionId }) => {
        currentSession = sessionId;
      }),
      native.onControl?.(
        ({ session_id: sessionId, activation_id: activationId, active }) => {
          const target = targets.get(sessionId);
          if (!target) return;
          if (active) {
            watchDeskPilotTurns(
              native,
              project.sessions,
              target,
              (error) => {
                logger.warn("回合结束释放接管失败", {
                  sessionId,
                  activationId,
                  reason: String(error),
                });
              },
              activationId,
            );
          } else {
            stopDeskPilotTurns(target, activationId);
          }
        },
      ),
      native.onEscape((sessionId) => {
        if (sessionId !== currentSession) return;
        const takeover = native.takeoverActive
          ? native.takeoverActive()
          : native.takeover(sessionId);
        void takeover.catch((error: unknown) => {
          logger.warn("Esc 人工接管执行失败", {
            sessionId,
            reason: String(error),
          });
        });
      }),
    ];
    return () => {
      for (const release of pending) {
        if (release) void release.then((stop) => stop());
      }
    };
  }, "deskpilot:events");
}
