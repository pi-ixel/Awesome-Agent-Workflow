import {
  createSessionCoordinator,
  type ProjectSessionDependencies,
} from "./sessionCoordinator.ts";
import type { ProjectOperations } from "../lifecycle/project.ts";

/** 项目服务的产品操作由同一个会话协调器负责。 */
export function createProjectOperations(
  dependencies: ProjectSessionDependencies,
): ProjectOperations {
  return projectOperationsFrom(
    createSessionCoordinator(dependencies),
    dependencies.workspace,
  );
}

export function projectOperationsFrom(
  coordinator: ReturnType<typeof createSessionCoordinator>,
  workspace: ProjectSessionDependencies["workspace"],
): ProjectOperations {
  return {
    promptSkills: coordinator.promptSkills,
    registerEditorContext: coordinator.registerEditorContext,
    registerProject: (path, folders) =>
      workspace.getState().registerProject(path, folders),
    beginDraft: coordinator.beginDraftWorkspace,
    focusSession: coordinator.focusExistingSession,
    selectedAgentKey: coordinator.selectedAgentKey,
    preloadSessionList: coordinator.preloadSessionList,
    renameSession: coordinator.renameCatalogSession,
    recoverSession: coordinator.recoverSessionRuntime,
    stopRecovery: coordinator.stopSessionRecoveryRuntime,
    switchAgent: coordinator.switchRuntimeAgent,
    attachPreloading: coordinator.attachSessionPreloading,
    hasRunningSessions: coordinator.hasRunningSessions,
    flushSessionLogs: coordinator.flushSessionLogs,
    busySessionIds: coordinator.busyRuntimeSessionIds,
    foregroundSessionSource: coordinator.foregroundSessionSource,
    runtimeDebugSnapshot: coordinator.runtimeDebugSnapshot,
    getSessionMcp: coordinator.getSessionMcp,
    readSessionCatalog: coordinator.readSessionCatalog,
    deleteArchivedSession: coordinator.deleteArchivedSession,
    canDeleteArchivedSession: coordinator.canDeleteArchivedSession,
    close: coordinator.closeRealRuntime,
    dispose: coordinator.dispose,
    openSession: coordinator.openRealWorkspace,
    runBackgroundPrompt: coordinator.runBackgroundPrompt,
    backgroundPromptOptions: coordinator.backgroundPromptOptions,
    refreshModels: coordinator.refreshModels,
    forkSession: coordinator.forkSession,
    forkPluginSession: coordinator.forkPluginSession,
    askSessionCopy: coordinator.askSessionCopy,
    setSessionReadOnly: coordinator.setSessionReadOnly,
    reviewFork: coordinator.reviewFork,
    registerSessionTools: coordinator.registerSessionTools,
    openPluginSession: coordinator.openPluginSessionRuntime,
    closePluginSession: coordinator.closePluginSessionRuntime,
    pluginSessionReady: coordinator.pluginSessionReady,
    watchTurns: coordinator.watchSessionTurns,
    watchEvents: coordinator.watchSessionEvents,
    closeProject: coordinator.closeProjectRuntime,
    findSession: ({ workspacePath, agentKey, sessionId }) =>
      coordinator.findSessionRuntime(workspacePath, agentKey, sessionId),
  };
}
