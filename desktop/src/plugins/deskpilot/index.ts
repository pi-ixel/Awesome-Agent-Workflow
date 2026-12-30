import type { Context } from "cordis";
import { createElement } from "react";
import { desktopSettingsKey } from "../configuration/service.ts";
import { createDeskPilotSessionTools } from "./session/sessionTools.ts";
import { DeskPilotSettings } from "./ui/Settings.tsx";
import type { DeskPilotService } from "./service.ts";
import type { DeskPilotHost } from "../host/service.ts";

export const name = "deskpilot";
export const inject = [
  "host",
  "project",
  "workbench",
  "diagnostics",
  "configuration",
];

export function watchDeskPilotTurns(
  host: DeskPilotHost,
  sessions: Context["project"]["sessions"],
  sessionId: string,
  onError: (error: unknown) => void,
  _activationId?: string,
) {
  void _activationId;
  return sessions.watchTurns(sessionId, (event) => {
    if (event.type !== "ended") return;
    void host.releaseLease(sessionId).catch(onError);
  });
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
  let stopWatching = () => {};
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
    listAllowedApps: () => requiredNative().listAllowedApps(),
    addAllowedApp: (process) => requiredNative().addAllowedApp(process),
    removeAllowedApp: (process) => requiredNative().removeAllowedApp(process),
    exportAudit: (sessionId) => requiredNative().exportAudit(sessionId),
    cleanupAudit: (sessionId) => requiredNative().cleanupAudit(sessionId),
  };

  const watchSession = (sessionId: string) => {
    stopWatching();
    stopWatching = watchDeskPilotTurns(
      requiredNative(),
      project.sessions,
      sessionId,
      (error) => {
        logger.warn("回合结束释放接管失败", {
          sessionId,
          reason: String(error),
        });
      },
    );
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

  ctx.effect(
    () =>
      project.sessions.registerSessionTools(
        createDeskPilotSessionTools(
          native,
          isEnabled,
          (sessionId, listener) =>
            project.sessions.watchTurns(sessionId, listener),
          (target) => project.conversation.cancel(target),
        ),
      ),
    "deskpilot:session-tools",
  );
  ctx.effect(() => {
    const pending = [
      native.onLease(({ session_id: sessionId, active }) => {
        if (active) {
          currentSession = sessionId;
          watchSession(sessionId);
        } else if (currentSession === sessionId) {
          currentSession = "";
          stopWatching();
          stopWatching = () => {};
        }
      }),
      native.onTakeover(({ session_id: sessionId }) => {
        currentSession = sessionId;
      }),
      native.onEscape((sessionId) => {
        if (sessionId !== currentSession) return;
        void native.takeover(sessionId).catch((error: unknown) => {
          logger.warn("Esc 人工接管执行失败", {
            sessionId,
            reason: String(error),
          });
        });
      }),
    ];
    return () => {
      for (const release of pending) void release.then((stop) => stop());
    };
  }, "deskpilot:events");
}
