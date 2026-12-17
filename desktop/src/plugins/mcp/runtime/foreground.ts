import type { RuntimeMcp } from "../../../contracts/mcp/runtime.ts";
import {
  isAbsolutePath,
  isRemoteProjectPath,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import type { AgentsService } from "../../agents/service.ts";
import type { ProjectService } from "../../project/service.ts";

export interface McpProject {
  workspace: string;
  runtime?: RuntimeMcp;
}

export function activeMcpProject(
  project: ProjectService,
  agents: AgentsService,
  agentId: string,
): McpProject | undefined {
  const state = agents.configuration.getState();
  const { activePath, toolPaths } = project.projects.workspace.getState();
  if (
    !activePath ||
    isRemoteProjectPath(activePath) ||
    state.activeAgentId !== agentId
  )
    return;
  const workspace = projectFolderPath(activePath);
  if (!isAbsolutePath(workspace)) return;
  const session = project.conversation.foreground.session.getState();
  const runtime =
    session.agentKey === agents.selectionKey(toolPaths, agentId)
      ? project.sessions.getSessionMcp?.(activePath)
      : undefined;
  // 已选 SDK 尚未连接时也要保留用户选择的项目，真正的写入须等端口就绪。
  if (runtime || (agentId === "codeagent" && state.codeagentRuntime === "sdk"))
    return { workspace, runtime };
}

/** 与管理页挂载无关，项目切换时只激活当前会话。预加载、候选连接不会取得写权限。 */
export function watchForegroundMcp(
  project: ProjectService,
  agents: AgentsService,
) {
  let current: RuntimeMcp | undefined;
  let release: (() => void) | undefined;
  let isClosed = false;
  let scheduled = false;
  const select = () => {
    if (scheduled || isClosed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (isClosed) return;
      const next = activeMcpProject(
        project,
        agents,
        agents.configuration.getState().activeAgentId,
      )?.runtime;
      if (current === next) return;
      release?.();
      current = next;
      release = next?.activate();
    });
  };
  const stop = [
    project.projects.workspace.subscribe(select),
    project.conversation.foreground.session.subscribe(select),
    agents.configuration.subscribe(select),
  ];
  select();
  return () => {
    isClosed = true;
    release?.();
    for (const off of stop) off();
  };
}
