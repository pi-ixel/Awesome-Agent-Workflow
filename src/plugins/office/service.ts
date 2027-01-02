import type { PresentationHost } from "../host/service.ts";
import type {} from "cordis";

declare module "cordis" {
  interface Context {
    office: OfficeService;
  }
}

export interface OfficeService {
  readonly presentation?: PresentationHost;
}
