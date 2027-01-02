import type { FestivalId } from "./types.ts";

import type {} from "cordis";

export type { FestivalId };

declare module "cordis" {
  interface Context {
    festival: FestivalService;
  }
}

export interface FestivalService {
  /** 正在过的节；平常的日子为 null。 */
  current(): FestivalId | null;
}
