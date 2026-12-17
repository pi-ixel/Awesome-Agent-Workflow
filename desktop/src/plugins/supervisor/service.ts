import type { FollowUpEngine } from "./followUps/engine.ts";
import type { FollowUpState } from "./followUps/state.ts";
import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";

import type {} from "cordis";

declare module "cordis" {
  interface Context {
    supervisor: SupervisorService;
  }
}

/** 跟进项的只读状态和人能做的操作；界面与这里用的是同一套。 */
export interface SupervisorService extends Pick<
  FollowUpEngine,
  | "create"
  | "edit"
  | "start"
  | "pause"
  | "resume"
  | "retry"
  | "complete"
  | "drop"
> {
  readonly store: ReadonlySnapshot<FollowUpState>;
  /** 切到 Supervisor 并打开这条跟进项。 */
  openFollowUp(id: string): void;
}
