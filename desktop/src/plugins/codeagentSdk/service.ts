import type {} from "cordis";
export interface CodeagentSdkService {
  shutdown(): Promise<void>;
}
declare module "cordis" {
  interface Context {
    codeagentSdk: CodeagentSdkService;
  }
}
