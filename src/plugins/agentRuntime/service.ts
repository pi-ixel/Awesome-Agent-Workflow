import type { Declarations } from "./core/capabilities.ts";
import type { InlineEdit } from "./core/inlineEdit.ts";
import type { InlineProvider } from "./core/inlineQualification.ts";
export type * from "./core/inlineEdit.ts";
export type * from "./core/inlineQualification.ts";
export { InlineEditError } from "./core/inlineEdit.ts";
import type { Activity } from "./core/domains.ts";
export {
  operationKeys,
  operations,
  capability,
  declaration,
  checkDeclarations,
  supportsRelatedDirectories,
} from "./core/capabilities.ts";
export type * from "./core/capabilities.ts";
export type { Activity } from "./core/domains.ts";
export type { Inventory } from "../../contracts/agent/inventory.ts";
export {
  sessionDomains,
  draftModelDomain,
  resourceDomains,
  interactionDomain,
} from "./core/domains.ts";
import type {} from "cordis";
import type {
  AgentAdapter,
  AgentLaunch,
  ConnectionTestResult,
} from "../agents/types.ts";
import type {
  RuntimeResources,
  RuntimeSessionOptions,
  SessionPort,
} from "./types.ts";

declare module "cordis" {
  interface Context {
    agentRuntime: AgentRuntimeService;
  }
}
export { RuntimeDispatchError } from "./core/errors.ts";
export type * from "./core/extensions.ts";
export { configModels, configModes, configThoughtLevel, type ThoughtLevel } from "./core/configOptions.ts";
export * from "./core/elicitation.ts";
export {
  SessionClosedError,
  SessionError,
} from "../../contracts/agent/errors.ts";

export interface RuntimeService {
  readonly protocol: RuntimeResources;
  openIsolated?(
    adapter: AgentAdapter,
    launch: AgentLaunch,
    options: RuntimeSessionOptions,
  ): Promise<{
    session: SessionPort;
    request(
      this: void,
      method: string,
      params: Record<string, unknown>,
    ): Promise<unknown>;
    dispose(): Promise<void>;
  }>;
  shutdown(options?: { force?: boolean }): Promise<void>;
}
export interface RuntimeProvider {
  readonly inlineEdit?: InlineProvider;
  readonly declarations: Declarations;
  readonly isDefault?: boolean;
  defaultFor?(agentId: string): boolean;
  retireAgent?(agentId: string): Promise<void>;
  id: string;
  service: RuntimeService;
  supports?(agentId: string): boolean;
  selected?(agentId: string): boolean;
  probe?(
    adapter: AgentAdapter,
    paths: object,
    onStep?: (step: string) => void,
  ): Promise<string | ConnectionTestResult>;
}
export interface AgentRuntimeService extends RuntimeService {
  readonly inlineEdit: InlineEdit;
  diagnostics(): readonly Readonly<Activity & { provider: string }>[];
  register(provider: RuntimeProvider): () => void;
  probe(
    adapter: AgentAdapter,
    paths: object,
    mode: string,
    onStep?: (step: string) => void,
  ): Promise<string | ConnectionTestResult>;
}
