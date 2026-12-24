import type { AgentsService } from "../../agents/service.ts";

export interface KnownAgent {
  readonly id: string;
  readonly name: string;
  /** 找过了，这台机器上没有。 */
  readonly isMissing: boolean;
}

/** 应用里的 Agent：内置的、在本机发现的和用户自己加的。 */
export function knownAgents(
  agents: Pick<
    AgentsService,
    "configuration" | "executableConfiguration" | "listBuiltins"
  >,
): readonly KnownAgent[] {
  const { discoveredAgents, agents: custom } = agents.configuration.getState();
  return [
    ...agents.listBuiltins().map(({ id, displayName }) => {
      const found = agents.executableConfiguration(id);
      return {
        id,
        name: displayName,
        isMissing: Boolean(found?.error && !found.detectedPath),
      };
    }),
    ...[...discoveredAgents, ...custom].map(({ id, name }) => ({
      id,
      name,
      isMissing: false,
    })),
  ];
}
