import type {} from "cordis";
import type { AgentAdapter, AgentLaunch } from "../agents/types.ts";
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
export { configModels, configModes } from "./core/configOptions.ts";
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
  readonly handlesAllHistory?: boolean;
  retireAgent?(agentId: string): Promise<void>;
  id: string;
  service: RuntimeService;
  supports?(agentId: string): boolean;
  selected?(agentId: string): boolean;
  probe?(adapter: AgentAdapter, paths: object): Promise<string>;
}
export interface AgentRuntimeService extends RuntimeService {
  register(provider: RuntimeProvider): () => void;
  probe(adapter: AgentAdapter, paths: object, mode: string): Promise<string>;
}
