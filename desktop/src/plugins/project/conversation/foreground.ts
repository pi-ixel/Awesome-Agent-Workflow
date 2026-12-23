import type { AnnotationDraftService } from "../composer/annotationTypes.ts";
import type { ProjectForeground } from "./viewState.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import { createStoreView } from "./storeView.ts";
import { createApprovalStore } from "../interactions/approvalStore.ts";
import { createRuntimeStatusStore } from "./runtimeStatusStore.ts";
import { createSessionStore, timelineItemsOf } from "./sessionStore.ts";
import { createForegroundActivity } from "./activity.ts";
import { createLogger } from "../../../shared/logging/logger.ts";

export function createProjectForeground(
  annotationDrafts?: AnnotationDraftService,
  loggerFactory = createLogger,
) {
  let selected = createSessionStore(
    undefined, annotationDrafts, undefined, loggerFactory("session"), { playbackActive: false },
  );
  let following = false;
  let disposed = false;
  const session = createStoreView(selected);
  const setPlaybackFollowing = (next: boolean): void => {
    if (disposed) return;
    following = next;
    selected.getState().setPlaybackActive(next);
  };
  const approval = createStoreView(createApprovalStore(loggerFactory("approval")));
  const selectedStatus = createRuntimeStatusStore(loggerFactory("usage"));
  const runtime = createStoreView(selectedStatus);
  const activity = createForegroundActivity(loggerFactory("project"));
  const view = {
    session: session.view,
    approval: approval.view,
    runtime: runtime.view,
  };
  const sessionSnapshot = createSnapshotView(view.session, (state) => ({
    relatedProjects: state.relatedProjects,
    turnChanges: state.turnChanges,
    sessionChanges: state.sessionChanges,
    performanceTotals: state.performanceTotals,
    agentKey: state.agentKey,
    workingDirectory: state.workingDirectory,
    supportsImages: state.supportsImages,
    supportsFork: state.supportsFork,
    supportsForkCursor: state.supportsForkCursor,
    requiresReplyCursor: state.requiresReplyCursor,
    forkCursors: state.forkCursors,
    supportsSteer: state.supportsSteer,
    directSteering: state.directSteering,
    activeSteerIds: state.activeSteerIds,
    steerAgentId: state.steerAgentId,
    steerPhase: state.steerPhase,
    steerEditableId: state.steerEditableId,
    items: state.items,
    timelineItems: timelineItemsOf(state),
    historyPreview: state.historyPreview,
    taskSnapshot: state.taskSnapshot,
    hasCumulativePromptUsage: state.hasCumulativePromptUsage,
    recovery: state.recovery,
    connectionFailure: state.connectionFailure,
    queuedPrompts: state.queuedPrompts,
    handoff: state.handoff ?? null,
    queuePaused: state.queuePaused,
    isAgentRunning: state.isAgentRunning,
    turnState: state.turnState,
    isWaitingForActivity: state.isWaitingForActivity,
    isAwaitingUser: state.isAwaitingUser,
    lastStopReason: state.lastStopReason,
    modelLabel: state.modelLabel,
    availableModels: state.availableModels,
    modelCatalogState: state.modelCatalogState,
    currentModelId: state.currentModelId,
    pendingModelId: state.pendingModelId,
    refreshedModels: state.refreshedModels,
    isApplyingModel: state.isApplyingModel,
    modelSelectionError: state.modelSelectionError,
    availableModes: state.availableModes,
    pendingModeId: state.pendingModeId,
    thoughtLevel: state.thoughtLevel,
    approvalMode: state.approvalMode,
    isBound: state.isBound,
    sessions: state.sessions,
    sessionsByPath: state.sessionsByPath,
    activeSessionId: state.activeSessionId,
    openingSessionId: state.openingSessionId,
    isConnecting: state.isConnecting,
    operationsBlocked: state.operationsBlocked,
    isDraftPreparing: state.isDraftPreparing,
    turnError: state.turnError,
    agentCrashed: state.agentCrashed,
    lastError: state.lastError,
    queueSaveError: state.queueSaveError,
  }));
  const approvalSnapshot = createSnapshotView(
    view.approval,
    ({ pending, activeId, questionDrafts }) => ({ pending, activeId, questionDrafts }),
  );
  const runtimeSnapshot = createSnapshotView(view.runtime, (state) => ({
    runtime: state.runtime,
    usage: state.usage,
    cachedContext: state.cachedContext,
    usageSource: state.usageSource,
    availableCommands: state.availableCommands,
    isTurnActive: state.isTurnActive,
    runningToolCount: state.runningToolCount,
    lastSignal: state.lastSignal,
    lastSessionId: state.lastSessionId,
  }));
  const snapshot = {
    setPlaybackFollowing,
    session: sessionSnapshot.snapshot,
    approval: approvalSnapshot.snapshot,
    runtime: runtimeSnapshot.snapshot,
  } satisfies ProjectForeground;

  return {
    view,
    snapshot,
    activity,
    select(
      store: ReturnType<typeof createSessionStore>,
      approvals = createApprovalStore(loggerFactory("approval")),
      status = createRuntimeStatusStore(loggerFactory("usage")),
    ) {
      if (session.view.getState() !== store.getState()) session.view.getState().stopSteering();
      if (selected !== store) {
        selected.getState().setPlaybackActive(false);
        selected = store;
        store.getState().setPlaybackActive(following);
      }
      session.select(store);
      approval.select(approvals);
      runtime.select(status);
    },
    dispose() {
      setPlaybackFollowing(false);
      disposed = true;
      activity.dispose();
      session.dispose();
      approval.dispose();
      runtime.dispose();
      sessionSnapshot.dispose();
      approvalSnapshot.dispose();
      runtimeSnapshot.dispose();
    },
  };
}

export type ProjectForegroundStores = ReturnType<typeof createProjectForeground>["view"];
