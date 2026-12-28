/** 从别的页面过去看一个会话：有没保存的先问，打开后切到会话页。 */
import type { AgentsService } from "../../agents/service.ts";
import type { WorkbenchService } from "../../workbench/service.ts";
import type { ProjectService } from "../service.ts";

export async function openSessionPage(
  {
    project: { projects, sessions },
    agents,
    workbench,
  }: {
    readonly project: Pick<ProjectService, "projects" | "sessions">;
    readonly agents: Pick<AgentsService, "selectionKey">;
    readonly workbench: Pick<
      WorkbenchService,
      "navigation" | "navigationGuard"
    >;
  },
  {
    workspacePath,
    agentKey,
    sessionId,
  }: {
    readonly workspacePath: string;
    readonly agentKey: string;
    readonly sessionId: string;
  },
): Promise<void> {
  if (
    workbench.navigationGuard.pending() &&
    !(await workbench.navigationGuard.confirm())
  )
    return;
  await sessions
    .openSessionFromEntry(workspacePath, sessionId, agentKey)
    .catch(async () => {
      const selected = agents.selectionKey(
        projects.workspace.getState().toolPaths,
      );
      if (selected !== agentKey)
        throw new Error("这个会话属于另一个 Agent，切换到它之后再打开");
      await sessions.openSessionFromEntry(workspacePath, sessionId);
    });
  workbench.navigation.getState().openSidebar(null);
}
