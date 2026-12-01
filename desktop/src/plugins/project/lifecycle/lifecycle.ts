import type { ProjectService } from "../service.ts";
import type { WorkbenchExit } from "../../workbench/types.ts";

export function registerProjectExit(
  exit: WorkbenchExit,
  project: Pick<ProjectService, "prepareExit"> & {
    readonly sessions: Pick<ProjectService["sessions"], "hasRunningSessions"> &
      Partial<Pick<ProjectService["sessions"], "activity">>;
    readonly conversation: Pick<ProjectService["conversation"], "foreground">;
  },
): () => void {
  return exit.registerExit({
    id: "project",
    subscribeWork: (listener) => {
      const { session, approval } = project.conversation.foreground;
      const stopSession = session.subscribe(listener);
      const stopApproval = approval.subscribe(listener);
      const stopBackground = project.sessions.activity?.subscribe(listener);
      return () => {
        stopSession();
        stopApproval();
        stopBackground?.();
      };
    },
    flushForUpdate: () => project.prepareExit("idle-update", false),
    describeWork: (reason) => {
      const { session, approval } = project.conversation.foreground;
      if (approval.getState().pending.length > 0)
        return "有审批等待处理，更新会关闭对应会话。";
      const state = session.getState();
      if (
        reason === "idle-update" &&
        (state.isConnecting || state.queuedPrompts.length || state.steerPhase)
      )
        return "会话有待执行的消息或操作";
      if (state.isAgentRunning) return "有会话正在执行，更新会中断该会话。";
      return project.sessions.hasRunningSessions(reason === "idle-update")
        ? "后台仍有会话、审批或重连正在处理，更新会中断这些操作。"
        : null;
    },
    prepare: (reason, force) => project.prepareExit(reason, force),
  });
}
