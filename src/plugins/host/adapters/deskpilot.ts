import type { McpHttpConfig } from "../../../contracts/mcp/management.ts";
import { listen } from "@tauri-apps/api/event";
import type { NativeInvoke } from "./invoke.ts";

export interface DeskPilotApproval {
  readonly approval_id: string;
  readonly session_id: string;
  readonly tool: string;
  readonly process: string;
  readonly level: string;
}

export interface DeskPilotLeaseEvent {
  readonly session_id: string;
  readonly active: boolean;
  readonly paused: boolean;
}

export interface DeskPilotTakeoverEvent {
  readonly session_id: string;
  readonly paused: boolean;
}

export interface DeskPilotControlEvent {
  readonly session_id: string;
  readonly activation_id: string;
  readonly active: boolean;
}

export interface DeskPilotStatus {
  readonly running: boolean;
  readonly generation?: string;
  readonly sessions: number;
  readonly authorized_sessions?: readonly string[];
  readonly lease?: {
    readonly session_id: string;
    readonly generation: string;
    readonly expires_epoch: number;
  } | null;
  readonly paused?: boolean;
  readonly paused_session_id?: string | null;
  readonly terminated_sessions?: readonly string[];
  readonly control_sessions?: readonly {
    session_id: string;
    activation_id: string;
  }[];
  readonly control_target?: string | null;
  readonly overlay_mode?: "Structured" | "Physical";
  readonly control_diagnostics?: string | null;
}

export interface DeskPilotHost {
  provision(this: void, sessionId: string): Promise<McpHttpConfig>;
  retire(this: void, sessionId: string): Promise<void>;
  decideApproval(
    this: void,
    approvalId: string,
    approved: boolean,
    sessionId?: string,
    mode?: "ask" | "auto-allow",
  ): Promise<void>;
  takeover(this: void, sessionId: string): Promise<void>;
  takeoverActive?(this: void): Promise<void>;
  releaseControl?(
    this: void,
    sessionId: string,
    activationId: string,
  ): Promise<boolean>;
  beginTurn(this: void, sessionId: string): Promise<void>;
  releaseLease(this: void, sessionId: string): Promise<void>;
  resume(this: void, sessionId: string): Promise<void>;
  rebind(this: void, previous: string, current: string): Promise<void>;
  status(this: void): Promise<DeskPilotStatus>;
  exportAudit(this: void, sessionId: string): Promise<string>;
  cleanupAudit(this: void, sessionId: string): Promise<void>;
  upgrade(
    this: void,
    executable: string,
    expectedSha256: string,
  ): Promise<void>;
  shutdown(this: void): Promise<void>;
  revoke(this: void, sessionId: string): Promise<void>;
  listAllowedApps(this: void): Promise<readonly string[]>;
  addAllowedApp(
    this: void,
    process: string,
    mode?: "ask" | "auto-allow",
  ): Promise<void>;
  removeAllowedApp(this: void, process: string): Promise<void>;
  onApproval(
    this: void,
    listener: (approval: DeskPilotApproval) => void | Promise<void>,
  ): Promise<() => void>;
  onLease(
    this: void,
    listener: (event: DeskPilotLeaseEvent) => void,
  ): Promise<() => void>;
  onTakeover(
    this: void,
    listener: (event: DeskPilotTakeoverEvent) => void | Promise<void>,
  ): Promise<() => void>;
  onControl?(
    this: void,
    listener: (event: DeskPilotControlEvent) => void | Promise<void>,
  ): Promise<() => void>;
  onEscape(
    this: void,
    listener: (sessionId: string) => void,
  ): Promise<() => void>;
}

export function createDeskPilotHost(invoke: NativeInvoke): DeskPilotHost {
  return {
    provision: (sessionId) => invoke("deskpilot_provision", { sessionId }),
    retire: (sessionId) => invoke("deskpilot_retire", { sessionId }),
    decideApproval: (approvalId, approved, sessionId, mode) =>
      invoke("deskpilot_decide_approval", {
        approvalId,
        approved,
        sessionId,
        mode,
      }),
    takeover: (sessionId) => invoke("deskpilot_takeover", { sessionId }),
    takeoverActive: () => invoke("deskpilot_takeover_active"),
    releaseControl: (sessionId, activationId) =>
      invoke("deskpilot_release_control", { sessionId, activationId }),
    beginTurn: (sessionId) => invoke("deskpilot_begin_turn", { sessionId }),
    releaseLease: (sessionId) =>
      invoke("deskpilot_release_lease", { sessionId }),
    resume: (sessionId) => invoke("deskpilot_resume", { sessionId }),
    rebind: (previous, current) =>
      invoke("deskpilot_rebind", { previous, current }),
    status: () => invoke("deskpilot_status"),
    exportAudit: (sessionId) => invoke("deskpilot_export_audit", { sessionId }),
    cleanupAudit: (sessionId) =>
      invoke("deskpilot_cleanup_audit", { sessionId }),
    upgrade: (executable, expectedSha256) =>
      invoke("deskpilot_upgrade", { executable, expectedSha256 }),
    shutdown: () => invoke("deskpilot_shutdown"),
    revoke: (sessionId) => invoke("deskpilot_revoke", { sessionId }),
    listAllowedApps: () => invoke("deskpilot_list_allowed_apps"),
    addAllowedApp: (process, mode) =>
      invoke("deskpilot_add_allowed_app", { process, mode }),
    removeAllowedApp: (process) =>
      invoke("deskpilot_remove_allowed_app", { process }),
    onApproval: (listener) =>
      listen<DeskPilotApproval>("deskpilot://approval", ({ payload }) => {
        void listener(payload);
      }),
    onLease: (listener) =>
      listen<DeskPilotLeaseEvent>("deskpilot://lease", ({ payload }) =>
        listener(payload),
      ),
    onTakeover: (listener) =>
      listen<DeskPilotTakeoverEvent>("deskpilot://takeover", ({ payload }) => {
        void listener(payload);
      }),
    onControl: (listener) =>
      listen<DeskPilotControlEvent>("deskpilot://control", ({ payload }) => {
        void listener(payload);
      }),
    onEscape: (listener) =>
      listen<string>("deskpilot://escape", ({ payload }) => listener(payload)),
  };
}
