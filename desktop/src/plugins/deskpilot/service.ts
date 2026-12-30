import type {} from "cordis";
import type { DeskPilotStatus } from "../host/service.ts";

declare module "cordis" {
  interface Context {
    deskpilot: DeskPilotService;
  }
}

export interface DeskPilotService {
  isEnabled(this: void): boolean;
  setEnabled(this: void, enabled: boolean): Promise<void>;
  status(this: void): Promise<DeskPilotStatus | null>;
  revoke(this: void, sessionId: string): Promise<void>;
  listAllowedApps(this: void): Promise<readonly string[]>;
  addAllowedApp(this: void, process: string): Promise<void>;
  removeAllowedApp(this: void, process: string): Promise<void>;
  exportAudit(this: void, sessionId: string): Promise<string>;
  cleanupAudit(this: void, sessionId: string): Promise<void>;
}
