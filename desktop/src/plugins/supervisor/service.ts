import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { MatterState } from "./matters/store.ts";

import type {} from "cordis";

declare module "cordis" {
  interface Context {
    supervisor: SupervisorService;
  }
}

/** 事项的只读状态；要改动的在 Supervisor 页面上做，或对它说。 */
export interface SupervisorService {
  readonly matters: ReadonlySnapshot<MatterState>;
  /** 切到 Supervisor 并打开这个事项。 */
  openMatter(id: string): void;
}
