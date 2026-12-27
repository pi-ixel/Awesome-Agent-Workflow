import type { AgentsService } from "../../agents/service.ts";

export interface KnownAgent {
  readonly id: string;
  readonly name: string;
  /** 确认这台机器上有：找到了程序、填过路径，或是在本机发现的、用户自己加的。 */
  readonly isInstalled: boolean;
}

type Agents = Pick<
  AgentsService,
  "configuration" | "executableConfiguration" | "listBuiltins"
>;

/** 应用里的 Agent：内置的、在本机发现的和用户自己加的。 */
export function knownAgents(agents: Agents): readonly KnownAgent[] {
  const { discoveredAgents, agents: custom } = agents.configuration.getState();
  return [
    ...agents.listBuiltins().map(({ id, displayName }) => {
      const found = agents.executableConfiguration(id);
      return {
        id,
        name: displayName,
        isInstalled:
          found !== undefined &&
          (Boolean(found.detectedPath) ||
            found.runtime?.value === "sdk" ||
            (Boolean(found.value.trim()) && !found.error)),
      };
    }),
    ...[...discoveredAgents, ...custom].map(({ id, name }) => ({
      id,
      name,
      isInstalled: true,
    })),
  ];
}

/** Supervisor 用哪个 Agent，以及别处存的 Agent 标识怎么对上。 */
export function createAgentPicker(deps: {
  readonly agents: Agents &
    Pick<AgentsService, "resolve" | "selectedId" | "selectionKey">;
  readonly toolPaths: () => Parameters<AgentsService["selectionKey"]>[0];
  /** 设置里定的；没定过时为空。 */
  readonly chosen: () => string;
}) {
  const { agents } = deps;
  /** 应用当前选中的，执行会话用它。 */
  const selected = () =>
    agents.configuration.getState().activeAgentId || agents.selectedId;
  const keyOf = (agentId: string) =>
    agents.selectionKey(deps.toolPaths(), agentId);
  return {
    selected,
    /** 它自己用的：设置里定的，没定过或已经卸载时跟着选中的。 */
    own: () => {
      const agentId = deps.chosen();
      return agentId && agents.resolve(agentId) ? agentId : selected();
    },
    keyOf,
    idOf: (agentKey: unknown) =>
      knownAgents(agents).find(({ id }) => keyOf(id) === agentKey)?.id,
    nameOf: (agentId: string) =>
      agents.resolve(agentId)?.displayName ?? agentId,
  };
}

/** 看看这台机器上有哪些 Agent；应用启动时只查过正在用的那个。 */
export function detectAgents(
  agents: Agents & Pick<AgentsService, "scan">,
): void {
  void agents.scan().catch(() => {});
  for (const { id } of agents.listBuiltins()) {
    const found = agents.executableConfiguration(id);
    // 其余的检测会改掉路径设置，留给用户在 Agent 设置里点。
    if (
      found &&
      !found.probing &&
      !found.detectedPath &&
      (found.autoProbe || found.runtime?.value === "acp")
    )
      void found.probe().catch(() => {});
  }
}
