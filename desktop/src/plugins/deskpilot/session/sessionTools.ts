import type {
  SessionTarget,
  SessionToolProvider,
} from "../../project/service.ts";
import type { DeskPilotApproval, DeskPilotHost } from "../../host/service.ts";
import type { Context } from "cordis";
import { createLogger } from "../../../shared/logging/logger.ts";

export function createDeskPilotSessionTools(
  host: DeskPilotHost,
  isEnabled: () => boolean = () => true,
  watchTurns: Context["project"]["sessions"]["watchTurns"] = () => () => {},
  onTakeover: (target: SessionTarget) => void = () => {},
  onTarget: (target: SessionTarget) => void = () => {},
): SessionToolProvider {
  const logger = createLogger("deskpilot");
  return async (context) => {
    if (!isEnabled()) return [];
    const initial = context.sessionId ?? `pending:${crypto.randomUUID()}`;
    let established = context.sessionId;
    let binding = Promise.resolve();
    let stopWatching = () => {};
    const watch = (sessionId: string) => {
      stopWatching();
      const target = {
        workspacePath: context.workspacePath,
        agentKey: context.agentKey,
        sessionId,
      };
      onTarget(target);
      stopWatching = watchTurns(target, (event) => {
        if (event.type !== "started") return;
        void host.provision(sessionId).catch((error: unknown) => {
          logger.warn("DeskPilot 回合启动恢复失败", {
            sessionId,
            reason: String(error),
          });
        });
      });
    };
    if (established) watch(established);
    if (context.sessionId === null) {
      context.onEstablished?.((sessionId) => {
        established = sessionId;
        binding = host.rebind(initial, sessionId).catch((error: unknown) => {
          logger.warn("DeskPilot 会话身份绑定失败", {
            sessionId,
            reason: String(error),
          });
          throw error;
        });
        watch(sessionId);
      });
    }
    const config = await host.provision(initial);
    let disposed = false;
    const releaseApproval = await host.onApproval(async (payload) => {
      if (payload.session_id !== established || disposed) return;
      await binding;
      if (disposed) return;
      const { toolCall, options } = deskPilotApprovalToolCall(payload);
      let approved: boolean;
      try {
        const outcome = context.requestPermission
          ? await context.requestPermission(toolCall, options)
          : { outcome: "cancelled" as const };
        approved =
          outcome.outcome === "selected" && outcome.optionId === "allow";
        if (approved && payload.process.trim()) {
          const normalized = payload.process
            .trim()
            .replace(/\\/g, "/")
            .split("/")
            .pop()!
            .toLowerCase();
          const existing = await host.listAllowedApps();
          if (payload.level === "L3" || !existing.includes(normalized)) {
            const mode = context.getApprovalMode?.();
            if (mode) {
              await host.addAllowedApp(payload.process, mode);
            } else {
              await host.addAllowedApp(payload.process);
            }
          }
        }
      } catch (error) {
        approved = false;
        logger.warn("DeskPilot 审批通道失败，已拒绝操作", {
          sessionId: established,
          reason: String(error),
        });
      }
      await nativeDecision(
        host,
        payload.approval_id,
        approved,
        established,
        context.getApprovalMode?.(),
      );
    });
    const releaseTakeover = await host.onTakeover(async (payload) => {
      if (payload.session_id !== established || disposed) return;
      await binding;
      if (disposed) return;
      onTakeover({
        workspacePath: context.workspacePath,
        agentKey: context.agentKey,
        sessionId: established,
      });
    });
    context.onDispose?.(async () => {
      if (disposed) return;
      disposed = true;
      stopWatching();
      releaseApproval();
      void releaseTakeover();
      try {
        await binding;
      } finally {
        await host.retire(established ?? initial);
      }
    });
    return [
      {
        type: "http",
        name: config.name,
        url: config.url,
        headers: Object.entries(config.headers).map(([name, value]) => ({
          name,
          value,
        })),
      },
    ];
  };
}

export async function nativeDecision(
  host: DeskPilotHost,
  approvalId: string,
  approved: boolean,
  sessionId?: string,
  mode?: "ask" | "auto-allow",
) {
  if (mode) {
    await host.decideApproval(approvalId, approved, sessionId, mode);
  } else {
    await host.decideApproval(approvalId, approved, sessionId);
  }
}

export function deskPilotPermissionOptions() {
  return [
    { optionId: "allow", name: "允许", kind: "allow_once" as const },
    { optionId: "reject", name: "拒绝", kind: "reject_once" as const },
  ];
}

export function deskPilotApprovalToolCall(approval: DeskPilotApproval) {
  const target = approval.process.trim() || "桌面";
  const title = `允许 Agent 操作“${target}”吗？允许后，此应用的启动、点击、输入、拖拽及其他桌面操作默认放行，并用于后续会话。`;
  return {
    toolCall: {
      toolCallId: approval.approval_id,
      title,
      kind: "other",
      toolName: "deskpilot",
      rawInput: {
        source: "deskpilot",
        process: approval.process,
        level: approval.level,
      },
    },
    options: deskPilotPermissionOptions(),
  };
}
