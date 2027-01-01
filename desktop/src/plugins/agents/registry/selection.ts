import type { AgentAdapter } from "./adapterTypes.ts";
import { agentAdapters, resolveAgentAdapter } from "./registry.ts";
import type { AgentConfigurationState } from "../configuration/types.ts";

type AgentSelection = Pick<
  AgentConfigurationState,
  "agents" | "discoveredAgents" | "activeAgentId"
>;

export function resolveConfiguredAgent(
  state: AgentSelection,
  id = state.activeAgentId,
  adapters = agentAdapters,
): AgentAdapter | null {
  return (
    resolveAgentAdapter(id, state.agents, state.discoveredAgents, adapters)
      ?.adapter ?? null
  );
}

export function buildAgentLaunch(
  adapter: AgentAdapter,
  settings: object,
  toolPaths: object,
  workspacePath: string | null,
) {
  return adapter.buildLaunch({
    workspacePath,
    executablePath: adapter.configuredExecutable?.(settings, toolPaths),
  });
}

/** 草稿与目录的身份投影可以在 ACP 服务启动前计算。 */
export function agentSelectionKey(
  state: AgentSelection,
  toolPaths: object,
  adapters = agentAdapters,
  agentId = state.activeAgentId,
): string {
  // 扫描只是查清程序在哪，不是换了 Agent：算进来的话，扫一次就会让用着的连接对不上。
  const adapter = resolveConfiguredAgent(
    { ...state, discoveredAgents: [] },
    agentId,
    adapters,
  );
  if (!adapter) return JSON.stringify([agentId, null]);
  const { command, cwd, extraEnv } = buildAgentLaunch(
    adapter,
    state,
    toolPaths,
    null,
  );
  // 会话目录沿用同一身份。宿主启动策略由连接池自己的配置键区分。
  return JSON.stringify([agentId, { command, cwd, extraEnv }]);
}
