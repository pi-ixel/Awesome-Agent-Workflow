import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { ExperimentId, Experiments } from "./types.ts";

import type {} from "cordis";

export type { ExperimentId, Experiments };

declare module "cordis" {
  interface Context {
    experiments: ExperimentsService;
  }
}

/** 实验性功能的开关；打开后由启动装配装上对应插件。 */
export interface ExperimentsService {
  readonly store: ReadonlySnapshot<Experiments>;
  /** 存下了才切换。 */
  change(id: ExperimentId, isOn: boolean): Promise<void>;
}
