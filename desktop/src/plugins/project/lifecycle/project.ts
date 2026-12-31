import { pluginMessage } from "../../../shared/messageDisplay.ts";
import { flushTextDrafts } from "../composer/draftStore.ts";
import type { SessionHandoff } from "../conversation/types.ts";
import type { SendOptions } from "../conversation/sessionStore.ts";
import { removeSessionDraft } from "../composer/draftStore.ts";
import {
  sameSessionAgent,
  sessionAgentId,
  type DeleteSessionTarget,
} from "../sessions/sessionDeletion.ts";
import { draftScopeKey } from "../composer/scope.ts";
import { managedProjectStorage } from "./persistence.ts";
import { flushContextUsageWrites } from "../conversation/contextUsageStorage.ts";
import { sessionLogKey } from "../conversation/snapshotStorage.ts";
import { queuePrefix } from "../conversation/queuePersistence.ts";
import { createSessionActions } from "../sessions/sessionActions.ts";
import { removeSessionTitles } from "../sessions/sessionTitles.ts";
import { parseSessionPinKey } from "../sessions/sessionPin.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
import type { createProjectForeground } from "../conversation/foreground.ts";
import type { createMessageImageHistory } from "../conversation/messageImageHistory.ts";
import type { createProjectComposer } from "../composer/service.ts";
import { createConversationExpansion } from "../conversation/expansion.ts";
import type { createAnnotationDraftStore } from "../composer/annotationDraftStore.ts";
import { createAnnotationEditing } from "../composer/annotationEditing.ts";
import type { ExitReason, WorkbenchLayout } from "../../workbench/types.ts";
import type { HostDialogs } from "../../host/types.ts";
import type { FormResponse } from "../../../contracts/agent/elicitation.ts";
import type { ContentBlock } from "../../../contracts/agent/session.ts";
import type { ForegroundSessionListener } from "../events.ts";
import type { ForegroundSessionTarget } from "../conversation/viewState.ts";
import type { QuestionDraft } from "../interactions/types.ts";
import type {
  ProjectCloseParticipant,
  ProjectPreferences,
  SessionDraft,
  SessionSelection,
} from "../types.ts";
import type {
  ProjectService,
  ProjectConversation,
  ProjectWorkspace,
  ProjectSessions,
  SessionOrigin,
  SessionOwnerSource,
  SessionPreambleProvider,
} from "../service.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type {
  OpenSessionOptions,
  SessionForkProgress,
  SessionTarget,
} from "../sessions/types.ts";
import { SessionForkCreatedError } from "../sessions/types.ts";
import { type createSessionStore, flushSavedSessionLog } from "../conversation/sessionStore.ts";
import { createCostumeRack } from "../conversation/costume.ts";
import { createSessionStatusView } from "../conversation/sessionStatusUiStore.ts";
import type { createApprovalStore } from "../interactions/approvalStore.ts";
import type { createElicitationQueue } from "../interactions/elicitationStore.ts";
import { startSessionAutoArchiveScheduler } from "../sessions/sessionArchive.ts";
import type { createWorkspaceStore } from "../workspace/workspaceStore.ts";
import { createWorkspaceActivity } from "../workspace/workspaceActivity.ts";
import { startNewSession } from "../sessions/sessionStart.ts";
import { isPrivateWorkspace } from "../workspace/knownPaths.ts";
import type { createInlineInspection } from "../workspace/inlineEligibility.ts";
import { projectConversationPageId } from "../workspace/pageIds.ts";
import { openSessionFromEntry } from "../sessions/sessionEntry.ts";
import { deliverToSession } from "../sessions/sessionDelivery.ts";
import { SessionNavigationQueue } from "../sessions/sessionNavigationQueue.ts";
import type { createProjectSessionIndexes } from "../sessions/sessionIndexes.ts";
import type {
  AgentRuntimeSwitch,
  AgentSwitchProgressListener,
} from "../types.ts";
import { createEmbeddedSessionView } from "../conversation/ui/EmbeddedSessionView.tsx";
import { describeRequest } from "../interactions/sessionRequest.ts";
import { describeDoing } from "../conversation/sessionDoing.ts";
import { registerToolLabel } from "../conversation/ui/workflowToolLabel.ts";
import { createSessionRequestDialog } from "../interactions/ui/SessionRequestDialog.tsx";

interface ProjectSessionView {
  readonly disposed: boolean;
  readonly recovering?: boolean;
  readonly store: ReturnType<typeof createSessionStore>;
  readonly approval: ReturnType<typeof createApprovalStore>;
}

/** 项目操作与现有会话资源之间的装配端口。 */
export type ProjectOperations = Pick<ProjectWorkspace, "registerProject"> &
  Pick<ProjectConversation, "promptSkills" | "registerEditorContext"> &
  Pick<
    ProjectSessions,
    | "renameSession"
    | "preloadSessionList"
    | "hasRunningSessions"
    | "busySessionIds"
    | "foregroundSessionSource"
    | "runtimeDebugSnapshot"
    | "getSessionMcp"
    | "readSessionCatalog"
    | "openSession"
    | "registerSessionTools"
    | "openPluginSession"
    | "pluginSessionReady"
    | "watchTurns"
    | "watchEvents"
    | "recoverSession"
    | "stopRecovery"
    | "switchAgent"
  > & {
    flushSessionLogs?(): Promise<void>;
    canDeleteArchivedSession?: (agentKey: string) => boolean;
    deleteArchivedSession?: (
      target: DeleteSessionTarget,
      cleanup: () => Promise<void>,
      hasNativeDirectory?: boolean,
    ) => Promise<void>;
    closePluginSession?: ProjectSessions["closePluginSession"];
    forkPluginSession?: ProjectSessions["forkPluginSession"];
    askSessionCopy?: ProjectSessions["askSessionCopy"];
    setSessionReadOnly?: ProjectSessions["setSessionReadOnly"];
  } & Partial<Pick<ProjectSessions, "runBackgroundPrompt" | "backgroundPromptOptions">> & {
    attachPreloading(): () => void;
    beginDraft(path: string): SessionDraft;
    focusSession(path: string, sessionId: string, agentKey?: string): boolean;
    selectedAgentKey?(): string;
    close(options?: { force?: boolean }): Promise<void>;
    closeProject(path: string): Promise<void>;
    dispose?(options?: { force?: boolean }): Promise<void>;
    findSession(target: SessionTarget): ProjectSessionView | undefined;
    refreshModels?(target: SessionTarget): Promise<void>;
    forkSession?(
      target: SessionTarget,
      title: string,
      replyId?: string,
      onStage?: SessionForkProgress["onStage"],
    ): Promise<string>;
    reviewFork?: ProjectSessions["reviewFork"];
  };

export class DesktopProject {
  readonly service: ProjectService;
  private readonly navigationQueue = new SessionNavigationQueue();
  private readonly sessionEntryListeners = new Set<(path: string) => void>();
  private readonly sessionOwners = new Set<SessionOwnerSource>();
  private readonly ownerListeners = new Set<() => void>();
  private readonly sessionOrigins = new Set<(session: SessionTarget) => SessionOrigin | undefined>();
  private readonly sessionActions = createSessionActions();
  private readonly preambles = new Set<SessionPreambleProvider>();
  private readonly statusViewOwner = createSessionStatusView();
  private readonly costumes = createCostumeRack();
  private readonly expansionOwner = createConversationExpansion();
  readonly expansion: ProjectService["conversation"]["expansion"] =
    this.expansionOwner;
  readonly catalog: ProjectService["sessions"]["catalog"];
  readonly archive: ReturnType<typeof createProjectSessionIndexes>["archive"];
  readonly foreground: ReturnType<typeof createProjectForeground>["view"];
  readonly composer: ProjectService["drafts"]["composer"];
  private readonly annotationEditing: ReturnType<
    typeof createAnnotationEditing
  >;
  readonly workspace: ReturnType<typeof createWorkspaceStore>["store"];
  private readonly workspaceActivity: ReturnType<
    typeof createWorkspaceActivity
  >;
  private detachPreloading?: () => void;
  private stopping = false;
  private pendingStarts = 0;
  private shutdownTask?: Promise<void>;
  private stopArchive?: () => void;
  private readonly closeParticipants = new Map<
    string,
    ProjectCloseParticipant
  >();
  private readonly removingProjects = new Map<string, Promise<boolean>>();

  constructor(
    private readonly operations: ProjectOperations,
    readonly preferences: ProjectPreferences,
    private readonly formQueue: ReturnType<typeof createElicitationQueue>,
    private readonly indexes: ReturnType<typeof createProjectSessionIndexes>,
    private readonly workspaceOwner: ReturnType<typeof createWorkspaceStore>,
    private readonly annotationOwner: ReturnType<
      typeof createAnnotationDraftStore
    >,
    private readonly foregroundOwner: ReturnType<
      typeof createProjectForeground
    >,
    private readonly composerOwner: ReturnType<typeof createProjectComposer>,
    private readonly messageImages: ReturnType<
      typeof createMessageImageHistory
    >,
    private readonly getLayout: () => WorkbenchLayout | undefined,
    private readonly dialogs: HostDialogs,
    inspectInline: ReturnType<typeof createInlineInspection>,
    private readonly loggerFactory = createLogger,
    private readonly isExiting = () => false,
  ) {
    this.foreground = foregroundOwner.view;
    this.composer = composerOwner.service;
    this.annotationEditing = createAnnotationEditing(
      annotationOwner.service,
      workspaceOwner.view,
      foregroundOwner.snapshot.session,
      {
        showConversation: this.showConversation.bind(this),
        startNewSession: this.startNewSession.bind(this),
      },
    );
    this.catalog = indexes.catalog.store;
    this.archive = indexes.archive;
    this.workspace = workspaceOwner.store;
    this.workspaceActivity = createWorkspaceActivity(
      workspaceOwner.view,
      foregroundOwner.snapshot.session,
    );
    const { dismissNotice, archiveWithNotice, unarchiveSession } =
      this.archive.getState();
    const deleteArchivedSession = (target: DeleteSessionTarget) => {
      this.assertOpen();
      if (!operations.deleteArchivedSession)
        return Promise.reject(new Error("会话删除不可用"));
      const managed = managedProjectStorage();
      return operations.deleteArchivedSession(
        target,
        () => this.removeSessionData(target),
        managed?.available() === true,
      );
    };
    this.service = {
      projects: {
        workspace: workspaceOwner.view,
        inspectInlineEdit: (project, agentId) =>
          inspectInline(
            this.isActive() ? workspaceOwner.view.getState() : undefined,
            project,
            agentId,
          ),
        subscribeWorkspaceActivity: this.workspaceActivity.subscribe,
        ...workspaceOwner.commands,
        pickDirectory: this.pickDirectory.bind(this),
        registerProject: this.registerProject.bind(this),
        removeProject: this.removeProject.bind(this),
        registerProjectClose: this.registerProjectClose.bind(this),
      },
      sessions: {
        catalog: indexes.catalogView,
        deletions: indexes.deletionView,
        canDeleteArchivedSession: (agentKey) =>
          operations.canDeleteArchivedSession?.(agentKey) ?? false,
        resumePendingDeletions: () => {
          for (const entry of Object.values(
            indexes.deletions.store.getState().entries,
          )) {
            if (entry.phase !== "done" && !entry.error)
              void this.service.sessions
                .deleteArchivedSession?.(entry)
                .catch(() => {});
          }
        },
        deleteArchivedSession,
        deleteArchivedSessions: async (targets) => {
          this.assertOpen();
          const agentKey = indexes.catalog.store.getState().agentKey;
          if (!agentKey || !operations.canDeleteArchivedSession?.(agentKey))
            throw new Error("当前 Agent 不支持批量彻底删除会话");
          await indexes.deletions.runBatch(
            agentKey,
            targets,
            deleteArchivedSession,
            () => !this.stopping,
          );
        },
        activity: indexes.activityView,
        archive: indexes.archiveView,
        groups: indexes.groups.snapshot,
        registerSessionGroups: () => indexes.groups.register(),
        sessionActions: this.sessionActions.list,
        registerSessionAction: this.sessionActions.register,
        excludeSessionsFromCatalog: (sessions) => indexes.catalog.excludeSessions(sessions, true),
        registerSessionOrigin: (find) => {
          this.sessionOrigins.add(find);
          return () => { this.sessionOrigins.delete(find); };
        },
        sessionOrigin: (session) => {
          for (const find of this.sessionOrigins) {
            const origin = find(session);
            if (origin) return origin;
          }
          return undefined;
        },
        registerSessionOwner: (source) => {
          const notify = () => {
            for (const listener of [...this.ownerListeners]) listener();
          };
          this.sessionOwners.add(source);
          const stop = source.subscribe(notify);
          notify();
          return () => {
            stop();
            this.sessionOwners.delete(source);
            notify();
          };
        },
        sessionOwner: (session) => {
          for (const source of this.sessionOwners) {
            const owner = source.find(session);
            if (owner) return owner;
          }
          return undefined;
        },
        subscribeSessionOwners: (listener) => {
          this.ownerListeners.add(listener);
          return () => {
            this.ownerListeners.delete(listener);
          };
        },
        relocateProjectSessions: async (from, to) => {
          this.assertOpen();
          this.workspace.getState().relocateSessionPins(from, to);
          await indexes.relocateProjectSessions(from, to);
        },
        dismissArchiveNotice: dismissNotice,
        archiveWithNotice: (path,session) => {
          const layout = this.getLayout();
          const owner = this.catalog.getState().agentKey;
          if (!layout || !owner) return archiveWithNotice(path,session);
          const closing = layout.panels.getState().closingSession(path,{agent:sessionAgentId(owner) ?? owner, session});
          if (!closing.tabs.length) return archiveWithNotice(path,session);
          return layout.navigationGuard.confirm(closing).then(allowed => {
            if (allowed && this.isActive() && this.catalog.getState().agentKey === owner)
              return archiveWithNotice(path,session);
          });
        },
        unarchiveSession,
        startNewSession: this.startNewSession.bind(this),
        lendForeground: this.lendForeground.bind(this),
        placeForeground: this.annotationEditing.place,
        showConversation: this.showConversation.bind(this),
        runBackgroundPrompt: (request, observe) => {
          if (this.stopping || this.isExiting() || !this.operations.runBackgroundPrompt)
            return Promise.reject(new Error("后台会话当前不可用"));
          const start = this.operations.runBackgroundPrompt;
          return this.startSessionWork(() => start(request, observe));
        },
        backgroundPromptOptions: (path, agentId) =>
          this.operations.backgroundPromptOptions?.(path, agentId) ?? Promise.reject(new Error("后台会话当前不可用")),
        isConversationVisible: this.isConversationVisible.bind(this),
        openSessionFromEntry: this.openSessionFromEntry.bind(this),
        onSessionEntryOpened: (listener) => {
          this.sessionEntryListeners.add(listener);
          return () => { this.sessionEntryListeners.delete(listener); };
        },
        reviewFork: operations.reviewFork,
        forkSession: async (target, title, replyId, progress) => {
          this.assertOpen();
          if (!this.operations.forkSession) throw new Error("当前会话无法分支");
          const id = await this.operations.forkSession(
            target,
            title,
            replyId,
            progress?.onStage,
          );
          try {
            await progress?.beforeOpen();
            await this.openSessionFromEntry(
              target.workspacePath,
              id,
              target.agentKey,
            );
          } catch (error) {
            throw new SessionForkCreatedError(
              "分支已创建，请从原项目的会话列表重新打开。",
              { cause: error },
            );
          }
        },
        workflowOwner: (cwd, ids) => indexes.workflowOwner(cwd, ids),
        deliverToSession: this.deliverToSession.bind(this),
        renameSession: this.renameSession.bind(this),
        renameDisplayedSession: this.renameDisplayedSession.bind(this),
        preloadSessionList: this.preloadSessionList.bind(this),
        openSession: this.openSession.bind(this),
        registerSessionTools: (provider) => this.operations.registerSessionTools(provider),
        registerPreamble: (provider) => {
          this.preambles.add(provider);
          return () => {
            this.preambles.delete(provider);
          };
        },
        openPluginSession: (options) => {
          this.assertOpen();
          return this.startSessionWork(() => this.operations.openPluginSession(options));
        },
        forkPluginSession: (options) => {
          this.assertOpen();
          const fork = this.operations.forkPluginSession;
          return fork
            ? this.startSessionWork(() => fork(options))
            : Promise.reject(new Error("当前会话无法分支"));
        },
        askSessionCopy: (question) => {
          this.assertOpen();
          return (
            this.operations.askSessionCopy?.(question) ??
            Promise.reject(new Error("当前会话无法分支"))
          );
        },
        setSessionReadOnly: (target, isReadOnly) =>
          this.operations.setSessionReadOnly?.(target, isReadOnly) ??
          Promise.resolve(false),
        closePluginSession: (target) =>
          this.operations.closePluginSession?.(target) ?? Promise.resolve(),
        pluginSessionReady: (target) => this.operations.pluginSessionReady(target),
        watchTurns: (target, listener) => this.operations.watchTurns(target, listener),
        watchEvents: (target, listener) => this.operations.watchEvents(target, listener),
        markSessionRead: ({ workspacePath, agentKey, sessionId }) => {
          if (sessionId)
            indexes.activity.getState().read(workspacePath, sessionId, agentKey);
        },
        recoverSession: this.recoverSession.bind(this),
        stopRecovery: this.stopRecovery.bind(this),
        switchAgent: this.switchAgent.bind(this),
        subscribeSessionActivity: this.subscribeSessionActivity.bind(this),
        hasRunningSessions: this.hasRunningSessions.bind(this),
        busySessionIds: this.busySessionIds.bind(this),
        readLiveSession: (target) => {
          const view = this.operations.findSession(target);
          if (!view || view.disposed) return undefined;
          const state = view.store.getState();
          return {
            items: state.items,
            isAgentRunning: state.isAgentRunning,
            isAwaitingUser: state.isAwaitingUser,
            connectionFailure: state.connectionFailure,
            turnError: state.turnError?.message ?? null,
            agentCrashed: state.agentCrashed?.reason ?? null,
            model: state.currentModelId
              ? {
                  id: state.currentModelId,
                  name:
                    state.availableModels.find(({ modelId }) => modelId === state.currentModelId)?.name ??
                    state.currentModelId,
                }
              : null,
            chosenModelId: state.pendingModelId ?? state.currentModelId,
            thoughtLevel: state.thoughtLevel?.current ?? null,
          };
        },
        foregroundSessionSource: (project) => this.operations.foregroundSessionSource?.(project),
        runtimeDebugSnapshot: this.runtimeDebugSnapshot.bind(this),
        getSessionMcp: this.operations.getSessionMcp,
        readSessionCatalog: this.operations.readSessionCatalog,
      },
      conversation: {
        promptSkills: this.operations.promptSkills,
        registerEditorContext: this.operations.registerEditorContext,
        foreground: foregroundOwner.snapshot,
        expansion: this.expansion,
        statusView: this.statusViewOwner.view,
        setStatusMode: this.statusViewOwner.setMode,
        costume: this.costumes.store,
        wearCostume: this.costumes.wear,
        EmbeddedView: createEmbeddedSessionView({
          findStore: (target) => {
            const view = this.operations.findSession(target);
            return view && !view.disposed ? view.store : undefined;
          },
          findApproval: (target) => {
            const view = this.operations.findSession(target);
            return view && !view.disposed ? view.approval : undefined;
          },
          send: (target, text) => this.send(target, text),
          cancel: (target) => this.cancel(target),
        }),
        readRequest: (target) => {
          const view = this.operations.findSession(target);
          const item =
            view && !view.disposed
              ? view.approval.getState().pending.find(({ stale }) => !stale)
              : undefined;
          return item && describeRequest(item);
        },
        readDoing: (target) => {
          const view = this.operations.findSession(target);
          return view && !view.disposed
            ? describeDoing(view.store.getState().items)
            : undefined;
        },
        registerToolLabel,
        RequestDialog: createSessionRequestDialog((target) => {
          const view = this.operations.findSession(target);
          return view && !view.disposed ? view.approval : undefined;
        }),
        clear: this.clear.bind(this),
        dismissTurnError: this.dismissTurnError.bind(this),
        reportCommandFailure: this.reportCommandFailure.bind(this),
        setHandoff: this.setHandoff.bind(this),
        send: this.send.bind(this),
        enqueue: this.enqueue.bind(this),
        steer: this.steer.bind(this),
        stopSteering: this.stopSteering.bind(this),
        clearQueue: this.clearQueue.bind(this),
        removeQueuedPrompt: this.removeQueuedPrompt.bind(this),
        removeQueuedPromptById: this.removeQueuedPromptById.bind(this),
        moveQueuedPrompt: this.moveQueuedPrompt.bind(this),
        promoteQueuedPrompt: this.promoteQueuedPrompt.bind(this),
        switchModel: this.switchModel.bind(this),
        switchThoughtLevel: this.switchThoughtLevel.bind(this),
        refreshModels: (target) =>
          this.operations.refreshModels?.(target) ??
          Promise.reject(new Error("当前会话无法刷新模型")),
        switchMode: this.switchMode.bind(this),
        cancel: this.cancel.bind(this),
        retry: this.retry.bind(this),
        continueQueue: this.continueQueue.bind(this),
        retryQueueSave: (target) => {
          const session = this.session(target);
          if (!session.disposed) session.store.getState().retryQueueSave();
        },
      },
      drafts: {
        annotationDrafts: annotationOwner.composer,
        annotationEditor: this.annotationEditing.editor,
        composer: this.composer,
      },
      interactions: {
        forms: formQueue.view,
        selectForm: formQueue.selectForm,
        progressForm: formQueue.progressForm,
        editForm: formQueue.editForm,
        activateForm: formQueue.activateForm,
        selectQuestion: this.selectQuestion.bind(this),
        setQuestionDraft: this.setQuestionDraft.bind(this),
        answerForm: this.answerForm.bind(this),
        decidePermission: this.decidePermission.bind(this),
        cancelPermission: this.cancelPermission.bind(this),
        submitAnswers: this.submitAnswers.bind(this),
        cancelQuestions: this.cancelQuestions.bind(this),
      },
      preferences,
      isActive: this.isActive.bind(this),
      prepareExit: this.prepareExit.bind(this),
      shutdown: this.shutdown.bind(this),
    };
  }

  startAutoArchive(): () => void {
    this.assertOpen();
    this.stopArchive?.();
    const stop = startSessionAutoArchiveScheduler(
      this.preferences,
      this,
      (agentKey) => this.operations.busySessionIds(agentKey),
      this.loggerFactory("session-archive"),
      (path, session) => {
        const layout = this.getLayout();
        const owner = this.catalog.getState().agentKey;
        if (!layout || !owner) return false;
        return (
          layout.navigationGuard.hasUnsaved?.(() =>
            layout.panels
              .getState()
              .closingSession(path, {
                agent: sessionAgentId(owner) ?? owner,
                session,
              }),
          ) ?? false
        );
      },
    );
    const release = () => {
      if (this.stopArchive !== release) return;
      this.stopArchive = undefined;
      stop();
    };
    this.stopArchive = release;
    return release;
  }

  private async removeSessionData(target: DeleteSessionTarget): Promise<void> {
    const { workspacePath: path, sessionId: id, agentKey: agent } = target;
    const paths = [...new Set([path, pathKey(path)])];
    const historyScope = `${pathKey(path)}#${id}`;
    const managed = managedProjectStorage();
    const native = managed?.available() === true;
    const scopes = paths.flatMap((value) => {
      const scope = `${value}#${id}`;
      return [scope, JSON.stringify([agent, scope])];
    });
    const draftScopes = paths.flatMap((value) => [
      draftScopeKey(value, id, agent),
      draftScopeKey(value, id),
    ]);
    for (const scope of new Set(scopes)) {
      localStorage.removeItem(sessionLogKey(scope));
      localStorage.removeItem(queuePrefix + encodeURIComponent(scope));
      await this.messageImages.removeSession(scope, !native);
    }
    await this.composerOwner.imageDrafts.removeScopes(draftScopes, !native);
    for (const scope of draftScopes) {
      removeSessionDraft(scope);
      this.annotationOwner.removeScope(scope);
    }
    for (const value of paths)
      this.composer.history.removeSession?.(value, id, agent);
    if (!native) await removeSessionTitles(id, agent);
    const belongs = (key: string) => {
      const owner = parseSessionPinKey(key);
      return (
        owner?.sessionId === id &&
        pathKey(owner.path) === pathKey(path) &&
        (owner.agentKey === undefined ||
          sameSessionAgent(owner.agentKey, agent))
      );
    };
    for (const key of this.workspace
      .getState()
      .pinnedSessions.filter(belongs)) {
      const owner = parseSessionPinKey(key)!;
      this.workspace
        .getState()
        .toggleSessionPinned(owner.path, id, owner.agentKey);
    }
    for (const key of this.workspace
      .getState()
      .starredSessions.filter(belongs)) {
      const owner = parseSessionPinKey(key)!;
      this.workspace
        .getState()
        .toggleSessionStarred(owner.path, id, owner.agentKey);
    }
    const activity = Object.fromEntries(
      Object.entries(this.indexes.activity.getState().entries).filter(
        ([, entry]) =>
          entry.sessionId !== id ||
          pathKey(entry.project) !== pathKey(path) ||
          (entry.agentKey !== undefined &&
            !sameSessionAgent(entry.agentKey, agent)),
      ),
    );
    this.indexes.activity.setState({ entries: activity });
    if (native) {
      await managed.request("session_data_finish_deletion", {
        scope: JSON.stringify([agent, historyScope]),
        legacyScopes: [...new Set(scopes)],
      });
    }
  }

  private assertOpen(): void {
    if (this.stopping) throw new Error("Project service is stopping");
  }

  isActive(): boolean {
    return !this.stopping;
  }

  async pickDirectory(): Promise<string | null> {
    if (!this.isActive()) return null;
    const path = await this.dialogs.pickDirectory("选择项目目录");
    return this.isActive() ? path : null;
  }

  registerProject(
    ...args: Parameters<ProjectWorkspace["registerProject"]>
  ): string {
    this.assertOpen();
    return this.operations.registerProject(...args);
  }

  beginDraft(path: string) {
    this.assertOpen();
    return this.operations.beginDraft(path);
  }

  startNewSession(path: string) {
    const layout = this.getLayout();
    if (!layout)
      return Promise.resolve({ ok: false as const, reason: "工作台尚未就绪" });
    return startNewSession(
      this,
      layout,
      path,
      () => !this.stopping && this.getLayout() === layout,
    );
  }

  /**
   * 插件页面借用当前会话：返回归还函数。归还时当前会话还在私有工作区（用户没去别处开会话），
   * 就回到借用前的项目会话，不切页面。
   */
  lendForeground(): () => void {
    const before = this.foreground.session.getState();
    const path = this.workspace.getState().activePath;
    const previous = path && !isPrivateWorkspace(this.workspace.getState(), path)
      ? { path, sessionId: before.activeSessionId, agentKey: before.agentKey }
      : null;
    return () => {
      this.annotationEditing.place(null);
      const layout = this.getLayout();
      const workspace = this.workspace.getState();
      // 用户已经去开别的会话（正在打开的也算）时不动。
      if (!layout || !this.isActive() || !workspace.activePath ||
          !isPrivateWorkspace(workspace, workspace.activePath) ||
          this.foreground.session.getState().openingSessionId !== null)
        return;
      if (previous?.sessionId &&
          this.focusSession(previous.path, previous.sessionId, previous.agentKey)) {
        workspace.openWorkspace(previous.path);
        return;
      }
      const page = layout.navigation.getState();
      if (previous && page.viewId === projectConversationPageId &&
          pathKey(page.contextPath ?? "") === pathKey(previous.path)) {
        void startNewSession(
          this,
          layout,
          previous.path,
          () => !this.stopping && this.getLayout() === layout,
          true,
        );
        return;
      }
      workspace.closeWorkspace();
    };
  }

  showConversation(path: string): void {
    const layout = this.getLayout();
    if (!layout || !this.isActive()) return;
    layout.navigation
      .getState()
      .openView(
        projectConversationPageId,
        path,
        () => this.isActive() && this.getLayout() === layout,
      );
  }

  isConversationVisible(path: string): boolean {
    if (!this.isActive()) return false;
    const page = this.getLayout()?.navigation.getState();
    return (
      page?.overlay === null &&
      page.viewId === projectConversationPageId &&
      pathKey(page.contextPath ?? "") === pathKey(path)
    );
  }

  openSessionFromEntry(path: string, sessionId: string, agentKey?: string) {
    const layout = this.getLayout();
    if (!layout) return Promise.resolve();
    return openSessionFromEntry(
      this,
      layout,
      path,
      sessionId,
      agentKey,
      () => !this.stopping && this.getLayout() === layout,
      () => this.navigationQueue.supersede(),
      this.loggerFactory("app"),
      () => {
        const owner = agentKey ?? this.catalog.getState().agentKey;
        if (owner)
          layout.panels
            .getState()
            .selectScope(path, {
              agent: sessionAgentId(owner) ?? owner,
              session: sessionId,
            });
        for (const listener of this.sessionEntryListeners) listener(path);
      },
    );
  }

  deliverToSession(
    path: string,
    selection: SessionSelection,
    isActive: () => boolean,
    deliver: (owner: SessionTarget, queued: boolean) => boolean,
  ) {
    if (this.stopping)
      return Promise.resolve({ ok: false as const, reason: "项目服务已关闭" });
    const layout = this.getLayout();
    if (!layout?.navigationGuard.isActive())
      return Promise.resolve({ ok: false as const, reason: "工作台尚未就绪" });
    return deliverToSession(
      this,
      layout,
      path,
      selection,
      () => !this.stopping && this.getLayout() === layout && isActive(),
      deliver,
    );
  }

  enqueueSessionNavigation<T>(
    task: (isLatest: () => boolean) => Promise<T>,
    cancelled: T,
  ) {
    return this.navigationQueue.enqueue(task, cancelled);
  }
  isAgentSelected(agentKey: string): boolean {
    return this.operations.selectedAgentKey?.() === agentKey;
  }
  focusSession(path: string, sessionId: string, agentKey?: string): boolean {
    this.assertOpen();
    return this.operations.focusSession(path, sessionId, agentKey);
  }
  renameSession(agentKey: string, sessionId: string, title: string, workspacePath?: string): void | Promise<void> {
    this.assertOpen();
    return workspacePath
      ? this.operations.renameSession(agentKey, sessionId, title, workspacePath)
      : this.operations.renameSession(agentKey, sessionId, title);
  }
  renameDisplayedSession(
    path: string,
    agentKey: string | undefined,
    sessionId: string,
    title: string,
  ): void | Promise<void> {
    const contextPath = this.getLayout()?.navigation.getState().contextPath;
    const session = this.foreground.session.getState();
    if (
      !this.stopping &&
      contextPath &&
      pathKey(contextPath) === pathKey(path) &&
      session.agentKey === agentKey &&
      (session.openingSessionId ?? session.activeSessionId) === sessionId
    )
      return session.renameSession(sessionId, title);
  }

  private currentForeground(target: ForegroundSessionTarget) {
    const session = this.foreground.session.getState();
    if (
      !this.stopping &&
      this.workspace.getState().activePath === target.workspacePath &&
      session.agentKey === target.agentKey &&
      session.activeSessionId === target.sessionId
    )
      return session;
  }

  clear(target: ForegroundSessionTarget): void {
    this.currentForeground(target)?.clear();
  }

  dismissTurnError(target: ForegroundSessionTarget): void {
    this.currentForeground(target)?.clearTurnError();
  }

  reportCommandFailure(target: ForegroundSessionTarget, reason: string): void {
    this.currentForeground(target)?.setLastError(reason);
  }

  selectQuestion(target: ForegroundSessionTarget, id: string): void {
    if (this.currentForeground(target))
      this.foreground.approval.getState().select(id);
  }

  setQuestionDraft(
    target: ForegroundSessionTarget,
    id: string,
    draft: QuestionDraft,
  ): void {
    if (this.currentForeground(target))
      this.foreground.approval.getState().setQuestionDraft(id, draft);
  }
  preloadSessionList(path: string, retry = false): Promise<void> {
    this.assertOpen();
    return this.operations.preloadSessionList(path, retry);
  }
  openSession(path: string, options?: OpenSessionOptions) {
    this.assertOpen();
    if (this.isExiting()) return Promise.resolve(null);
    return this.startSessionWork(() => this.operations.openSession(path, options));
  }
  private async startSessionWork<T>(start: () => Promise<T>): Promise<T> {
    if (this.isExiting()) throw new Error("Desktop 正在退出");
    this.pendingStarts++;
    try { return await start(); }
    finally { this.pendingStarts--; }
  }
  recoverSession(target: SessionTarget): Promise<void> {
    this.assertOpen();
    return this.startSessionWork(() => this.operations.recoverSession(target));
  }
  stopRecovery(target: SessionTarget): Promise<void> {
    this.assertOpen();
    return this.operations.stopRecovery(target);
  }
  switchAgent(
    agentId: string,
    onProgress?: AgentSwitchProgressListener,
    runtime?: AgentRuntimeSwitch,
    signal?: AbortSignal,
  ): Promise<void> {
    this.assertOpen();
    return this.operations.switchAgent(agentId, onProgress, runtime, signal);
  }
  removeProject(path: string, isCurrent = () => true): Promise<boolean> {
    this.assertOpen();
    const key = pathKey(path);
    const existing = this.removingProjects.get(key);
    if (existing) return existing;
    const isActive = () => !this.stopping && isCurrent();
    const task = Promise.resolve()
      .then(async () => {
        const participants = [...this.closeParticipants.values()];
        const isRegistered = (participant: ProjectCloseParticipant) =>
          this.closeParticipants.get(participant.id) === participant;
        for (const participant of participants) {
          if (
            !isActive() ||
            !isRegistered(participant) ||
            !(await participant.check(path))
          )
            return false;
        }
        if (
          !isActive() ||
          participants.length !== this.closeParticipants.size ||
          !participants.every(isRegistered)
        )
          return false;
        await this.operations.closeProject(path);
        const results = await Promise.allSettled(
          participants.map(async (participant) => {
            if (isRegistered(participant)) await participant.closed(path);
          }),
        );
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason as unknown] : [],
        );
        if (failures.length)
          throw new AggregateError(failures, "项目资源释放失败");
        if (this.stopping) return false;
        await this.workspace.getState().removeFromRecent(path);
        return true;
      })
      .finally(() => this.removingProjects.delete(key));
    this.removingProjects.set(key, task);
    return task;
  }
  registerProjectClose(participant: ProjectCloseParticipant): () => void {
    this.assertOpen();
    if (this.closeParticipants.has(participant.id))
      throw new Error(`Duplicate project close participant: ${participant.id}`);
    this.closeParticipants.set(participant.id, participant);
    return () => {
      if (this.closeParticipants.get(participant.id) === participant)
        this.closeParticipants.delete(participant.id);
    };
  }
  subscribeSessionActivity(listener: ForegroundSessionListener): () => void {
    this.assertOpen();
    return this.foregroundOwner.activity.subscribe(listener);
  }
  hasRunningSessions(includePending = false): boolean {
    return (includePending && this.pendingStarts > 0) || this.operations.hasRunningSessions(includePending);
  }
  prepareExit(reason: ExitReason, force: boolean): void | Promise<void> {
    const { session, approval } = this.foregroundOwner.view;
    const active = session.getState();
    if (reason === "idle-update") return this.flushForUpdate();
    if (reason === "update") {
      const save = active.flushSessionLog();
      return save ? save.then(() => this.closeProjects({ force })) : this.closeProjects({ force });
    }
    if (active.isAgentRunning) active.requestCancel();
    const approvals = approval.getState();
    for (const item of approvals.pending) {
      if (item.kind === "permission") approvals.cancelPermission(item.id);
      else approvals.cancelQuestions(item.id);
    }
  }
  private async flushForUpdate(): Promise<void> {
    flushTextDrafts();
    if (this.operations.flushSessionLogs) await this.operations.flushSessionLogs();
    else await flushSavedSessionLog(this.foregroundOwner.view.session);
    await Promise.all([
      this.messageImages.flushForUpdate(),
      this.composerOwner.imageDrafts.flushForUpdate(),
    ]);
    const managed = managedProjectStorage();
    await managed?.flush();
    const error = this.annotationOwner.composer.getState().error || managed?.configurationError() || managed?.conversationError();
    if (error) throw new Error(error);
  }
  busySessionIds(agentKey?: string, path?: string): ReadonlySet<string> {
    return this.operations.busySessionIds(agentKey, path);
  }
  runtimeDebugSnapshot() {
    return this.operations.runtimeDebugSnapshot();
  }
  private closeProjects(options?: { force?: boolean }): Promise<void> {
    this.assertOpen();
    return this.operations.close(options);
  }
  answerForm(id: string, action: FormResponse["action"]): void {
    this.assertOpen();
    this.formQueue.store.getState().answer(id, action);
  }
  private session(target: SessionTarget) {
    this.assertOpen();
    const session = this.operations.findSession(target);
    if (!session)
      throw new Error("Session is not open for this Agent and project");
    return session;
  }
  decidePermission(target: SessionTarget, id: string, optionId: string): void {
    const session = this.session(target);
    if (
      !session.disposed &&
      !session.recovering &&
      !session.store.getState().operationsBlocked
    )
      session.approval.getState().decidePermission(id, optionId);
  }
  cancelPermission(target: SessionTarget, id: string): void {
    const session = this.session(target);
    if (!session.disposed) session.approval.getState().cancelPermission(id);
  }
  submitAnswers(
    target: SessionTarget,
    id: string,
    selections: readonly (readonly string[])[],
    notes?: readonly (string | undefined)[],
  ): void {
    const session = this.session(target);
    if (
      !session.disposed &&
      !session.recovering &&
      !session.store.getState().operationsBlocked
    )
      session.approval.getState().submitAnswers(id, selections, notes);
  }
  cancelQuestions(target: SessionTarget, id: string): void {
    const session = this.session(target);
    if (!session.disposed) session.approval.getState().cancelQuestions(id);
  }
  setHandoff(target: SessionTarget, handoff: SessionHandoff | null): void {
    const session = this.session(target);
    if (!session.disposed) session.store.getState().setHandoff(handoff);
  }
  send(
    target: SessionTarget,
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ): boolean {
    if (this.isExiting()) return false;
    const session = this.session(target);
    if (session.disposed) return false;
    const message = this.withPreamble(target, session, text, options);
    return session.store
      .getState()
      .sendPrompt(message.text, attachments, message.options);
  }
  /** 用户的消息带上登记的前言；插件自己组好显示方式的消息不再加。 */
  private withPreamble(
    target: SessionTarget,
    session: { readonly store: { getState(): { readonly items: readonly { readonly kind: string }[] } } },
    text: string,
    options?: SendOptions,
  ): { readonly text: string; readonly options?: SendOptions } {
    if (options?.display || !text.trim()) return { text, options };
    const isFirst = !session.store
      .getState()
      .items.some((item) => item.kind === "user");
    for (const provide of this.preambles) {
      const preamble = provide(target, isFirst);
      if (!preamble) continue;
      const message = pluginMessage({ ...preamble, visible: text });
      return {
        text: message.text,
        options: { ...options, display: message.display },
      };
    }
    return { text, options };
  }
  steer(
    target: SessionTarget,
    text: string,
    attachments?: readonly ContentBlock[],
    ...options: [options?: SendOptions]
  ): boolean {
    if (this.isExiting()) return false;
    // During promotion, ACP can already have an ID while the foreground still
    // owns the draft scope. Route the early supplement through that exact view.
    const foreground = this.currentForeground(target);
    return (
      foreground?.supportsSteer === true &&
      foreground.steerPrompt(text, attachments, ...options)
    );
  }
  stopSteering(target: SessionTarget): void {
    this.session(target).store.getState().stopSteering();
  }
  enqueue(
    target: SessionTarget,
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ): boolean {
    if (this.isExiting()) return false;
    const session = this.session(target);
    if (session.disposed || session.store.getState().operationsBlocked)
      return false;
    const message = this.withPreamble(target, session, text, options);
    return session.store
      .getState()
      .enqueuePrompt(message.text, attachments, message.options);
  }
  clearQueue(target: SessionTarget): void {
    const session = this.session(target);
    if (!session.disposed) session.store.getState().clearQueue();
  }
  removeQueuedPrompt(target: SessionTarget, index: number): void {
    const session = this.session(target);
    if (!session.disposed) session.store.getState().removeQueuedPrompt(index);
  }
  removeQueuedPromptById(target: SessionTarget, id: string): boolean {
    const session = this.session(target);
    return (
      !session.disposed && session.store.getState().removeQueuedPromptById(id)
    );
  }
  moveQueuedPrompt(
    target: SessionTarget,
    id: string,
    targetId: string,
    position: "before" | "after",
  ): boolean {
    const session = this.session(target);
    return (
      !session.disposed &&
      session.store.getState().moveQueuedPrompt(id, targetId, position)
    );
  }
  promoteQueuedPrompt(target: SessionTarget, id: string): boolean {
    const session = this.session(target);
    return (
      !session.disposed && session.store.getState().promoteQueuedPrompt(id)
    );
  }
  switchModel(target: SessionTarget, modelId: string): void {
    const session = this.session(target);
    if (!session.disposed && !session.store.getState().operationsBlocked)
      session.store.getState().switchModel(modelId);
  }
  switchThoughtLevel(target: SessionTarget, value: string): void {
    const session = this.session(target);
    if (!session.disposed && !session.store.getState().operationsBlocked)
      session.store.getState().switchThoughtLevel(value);
  }
  switchMode(target: SessionTarget, modeId: string): void {
    const session = this.session(target);
    if (!session.disposed && !session.store.getState().operationsBlocked)
      session.store.getState().switchMode(modeId);
  }
  cancel(target: SessionTarget): void {
    const session = this.session(target);
    session.store.getState().requestCancel();
  }
  retry(target: SessionTarget): void {
    const session = this.session(target);
    session.store.getState().retryLastPrompt();
  }
  continueQueue(target: SessionTarget): void {
    const session = this.session(target);
    session.store.getState().resumeQueue();
  }
  startPreloading(): () => void {
    this.assertOpen();
    this.detachPreloading ??= this.operations.attachPreloading();
    return () => this.stopPreloading();
  }
  private stopPreloading(): void {
    const detach = this.detachPreloading;
    this.detachPreloading = undefined;
    detach?.();
  }
  shutdown(options?: { force?: boolean }): Promise<void> {
    if (this.shutdownTask) return this.shutdownTask;
    this.stopping = true;
    this.annotationEditing.dispose();
    this.shutdownTask = (async () => {
      try {
        const deleting = this.indexes.deletions.settle();
        if (deleting) await deleting;
        this.navigationQueue.dispose();
        this.formQueue.dispose();
        this.stopArchive?.();
        this.indexes.dispose();
        this.closeParticipants.clear();
        this.stopPreloading();
      } finally {
        this.workspaceActivity.dispose();
        this.foregroundOwner.dispose();
        const flushImageDrafts = this.composerOwner.dispose();
        this.expansionOwner.dispose();
        this.workspaceOwner.dispose();
        this.annotationOwner.dispose();
        this.statusViewOwner.dispose();
        try {
          if (this.operations.dispose) await this.operations.dispose(options);
          else await this.operations.close(options);
        } finally {
          await Promise.all([
            flushImageDrafts,
            this.messageImages.dispose(),
            flushContextUsageWrites(),
          ]);
        }
      }
    })();
    return this.shutdownTask;
  }
}
