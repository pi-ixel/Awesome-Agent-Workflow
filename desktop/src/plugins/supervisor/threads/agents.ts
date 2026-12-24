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
