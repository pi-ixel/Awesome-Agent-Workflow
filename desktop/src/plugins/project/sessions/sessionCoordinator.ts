import { activateRuntimeStore } from "./runtimeStore.ts";
import { draftModelDomain, sessionDomains, resourceDomains } from "../../agentRuntime/service.ts";
import { restoreForSwitch } from "./restoreForSwitch.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import { createProjectTurnChangesSession } from "../conversation/changes/service.ts";
import {
  createSessionTools,
  restoreSetup,
  type SessionToolProvider,
  type SessionToolsResolution,
} from "./sessionTools.ts";
import {
  deletionKey,
  sessionAgentId,
  sameSessionAgent,
  type DeleteSessionTarget,
} from "./sessionDeletion.ts";
import { sessionArchiveKey } from "./sessionArchiveStore.ts";
import { projectConversationPageId } from "../workspace/pageIds.ts";
import type { WorkbenchUiState } from "../../workbench/types.ts";
import type { SessionPort } from "../../agentRuntime/types.ts";
import { withDeadline } from "../../../shared/asyncDeadline.ts";
import {
  isRemoteProjectPath,
  parseRemoteProjectPath,
  pathName,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import type {
  OpenSessionOptions,
  PluginForkOptions,
  SessionCopyQuestion,
  PluginSessionOptions,
  SessionForkStage,
  SessionTurnEvent,
  OpenSessionResult,
  SessionTarget,
} from "./types.ts";
import { SessionForkCreatedError, SessionForkPendingError } from "./types.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import type {
  ApprovalMode,
  ProjectPreferences,
  ProjectRuntimeDebugEntry,
} from "../types.ts";
import type {
  RuntimeResources,
  RuntimeSessionOptions,
} from "../../agentRuntime/types.ts";
import {
  RecoveryCleanupError,
  type SessionRuntime,
  type SessionRuntimeResources,
} from "../conversation/SessionRuntime.ts";
import { ProjectFactory } from "../workspace/ProjectFactory.ts";
import { SessionFactory } from "../conversation/SessionFactory.ts";
import { agentSessionTitle, displayTitleOf } from "./sessionTitles.ts";
import { sessionListEntries, type CatalogOwner } from "./catalog.ts";
import type { createElicitationQueue } from "../interactions/elicitationStore.ts";
import { isPrivateWorkspace, knownWorkspacePaths } from "../workspace/knownPaths.ts";
import type { SessionListStatus } from "./indexTypes.ts";
import type { createProjectSessionIndexes } from "./sessionIndexes.ts";
import { SessionError } from "../../agentRuntime/service.ts";
import { isAbsolutePath, pathKey } from "../../../shared/panelPaths.ts";
import type { createProjectForeground } from "../conversation/foreground.ts";
import { createSessionStore, flushSavedSessionLog } from "../conversation/sessionStore.ts";
import { createPromptSkills } from "../composer/promptSkills.ts";
import { createEditorVerifier } from "../conversation/editorContext.ts";
import { replyForkPoint, type SessionItem } from "../conversation/types.ts";
import { restoreMessageImages } from "../conversation/messageImageHistory.ts";
import { createApprovalStore } from "../interactions/approvalStore.ts";
import { createRuntimeStatusStore } from "../conversation/runtimeStatusStore.ts";
import { sessionActivityKey } from "./sessionActivityStore.ts";
import { setManualTitle } from "./sessionTitles.ts";
import type { ProjectSessions } from "../service.ts";
import type {
  AgentRuntimeSwitch,
  AgentSwitchProgressEvent,
  AgentSwitchProgressListener,
} from "../types.ts";
type ProjectSessionsPort = ProjectSessions;
/**
 * 主窗口会话装配：项目视图通过 ACP 运行时使用共享连接。
 * 物理资源由注入的 acpConnection 服务及其连接池分配和回收。
 *
 * - agent 选择与启动描述来自 agents 注册表（findAgentAdapter +
 *   buildLaunch），不在本层手写 argv；
 * - 进程承载走 AcpTransport（Tauri webview 用 IPC 实现；dev 浏览器
 *   用 dev bridge 实现；vitest 等其余环境如实报告不可用，不伪造会话）；
 * - SessionPort 走完整握手（initialize → 恢复或新建会话）：
 *   后台 session/list 获取列表，点击时复用 Pool 并载入点名的会话；
 *   chrys 方言经 adapter.createDialect 注入，审批/提问进 approvalStore；
 * - 事件流接入项目会话投影，发布按项目标识的前台活动供工作流服务订阅；
 * - UI 消息历史的本地快照（sessionStore 的 session-log）在打开成功后
 *   灌回，作为 loadSession 回放之外的第二重恢复来源。
 *
 * 生命周期与视图解耦：切换或离开项目只改变聚焦，显式退出才关闭所有会话。
 */
import {
  createLogger,
  type LoggerFactory,
} from "../../../shared/logging/logger.ts";
import { SESSION_FORK_WAIT_MS, type SessionInfo } from "../../../contracts/agent/session.ts";
import type { AgentAdapter } from "../../agents/types.ts";
import type { AgentsService } from "../../agents/service.ts";
import {
  sessionTitleOf,
  type SessionSummary,
} from "../conversation/sessionStore.ts";
import type { WorkspaceStoreState } from "../workspace/types.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import type { HostService } from "../../host/service.ts";
import type { createMessageImageHistory } from "../conversation/messageImageHistory.ts";
import type { AnnotationDraftService } from "../composer/annotationTypes.ts";
import { attachSessionViews } from "../conversation/projection.ts";
import { attachContextUsage } from "../conversation/contextUsageProjection.ts";
import { deleteContextUsage } from "../conversation/contextUsageStorage.ts";
import {
  completeSessionIdentity,
  prepareDraftPromotion,
} from "../composer/draftPromotion.ts";
import {
  allowPermissionOnce,
  rejectPermission,
  resolveAutoPermission,
} from "../interactions/permissionPolicy.ts";
import { attachBrowserApprovals } from "../interactions/browserApprovalBridge.ts";
import { asRecord } from "../../../shared/valueGuards.ts";
import { SWITCH_CANCELLED, untilCancelled } from "./switchCancellation.ts";
import { createSessionOwnership } from "./sessionOwnership.ts";
import {
  isRelatedScopeBlocked,
  readRelatedProjects,
  saveRelatedProjects,
  sameRelatedPaths,
  type RelatedProjects,
} from "./relatedProjects.ts";

export type RealWorkspaceOpenResult = NonNullable<OpenSessionResult>;

export interface ProjectSessionDependencies {
  readonly workspace: ReadonlySnapshot<WorkspaceStoreState>;
  readonly annotationDrafts: AnnotationDraftService;
  readonly flushDraftImages?: () => Promise<void>;
  readonly messageImages: ReturnType<typeof createMessageImageHistory>;
  readonly foreground: Pick<
    ReturnType<typeof createProjectForeground>,
    "view" | "select" | "activity"
  >;
  readonly indexes: ReturnType<typeof createProjectSessionIndexes>;
  readonly forms: ReturnType<typeof createElicitationQueue>;
  readonly getProtocol: () => RuntimeResources;
  readonly getAgents: () => AgentsService;
  readonly getBrowser: () => HostService["browser"];
  readonly getDeskPilot?: () => HostService["deskpilot"] | undefined;
  readonly resolveSessionCwd?: (workspacePath: string) => Promise<string>;
  readonly getTurnChanges?: () => HostService["turnChanges"];
  readonly getApprovalMode: () => ApprovalMode;
  readonly interactionPreferences?: Pick<
    ProjectPreferences,
    "getState" | "subscribe"
  >;
  readonly loggerFactory?: LoggerFactory;
  readonly navigation: {
    promoteDraft?(path: string, agent: string, session: string): void;
    getState(): Pick<WorkbenchUiState, "viewId" | "contextPath" | "openView">;
  };
}

/** 项目 Fiber 持有的会话协调状态，协议资源通过运行时端口申请。 */
export async function disposeBrowserSession(
  browser: HostService["browser"],
  sessionId: string,
  endpointId?: string,
): Promise<void> {
  await browser.closeSession(sessionId);
  if (endpointId) await browser.revokeMcpEndpoint(endpointId);
}

export function createSessionCoordinator({
  workspace: workspaceStore,
  indexes,
  forms,
  annotationDrafts,
  flushDraftImages,
  messageImages,
  foreground,
  getProtocol,
  getAgents,
  getBrowser,
  getDeskPilot,
  resolveSessionCwd = (workspacePath) => Promise.resolve(projectFolderPath(workspacePath)),
  getTurnChanges,
  getApprovalMode,
  interactionPreferences,
  navigation,
  loggerFactory = createLogger,
}: ProjectSessionDependencies) {
  const logger = loggerFactory("app");
  const sessionLogger = loggerFactory("session");
  const approvalLogger = loggerFactory("approval");
  const usageLogger = loggerFactory("usage");
  const { catalog: directory, activity } = indexes;
  const catalogStore = directory.store;
  const foregroundSession = foreground.view.session;
  /** 活跃视图与后台执行分开；每条会话保留独立状态，共享连接由 Pool 持有。 */
  let activeRuntime: SessionRuntime | null = null;
  let focusRevision = 0;
  const projectFactory = new ProjectFactory<SessionRuntime>();
  const sessionTools = createSessionTools(logger);
  const promptSkills = createPromptSkills();
  const editorVerifier = createEditorVerifier();
  const toolDisposals = new WeakMap<
    SessionPort,
    Set<(strict?: boolean) => Promise<void>>
  >();
  const disposedToolSessions = new WeakSet<SessionPort>();
  interactionPreferences?.subscribe((next, previous) => {
    if (
      next.approvalMode === previous.approvalMode ||
      next.approvalMode !== "auto-allow"
    ) {
      return;
    }
    for (const runtime of projectFactory.sessions()) {
      const pending = runtime.approval.getState().pending;
      for (const item of pending) {
        if (item.kind === "permission" && item.toolName === "deskpilot") {
          runtime.approval.getState().decidePermission(item.id, "allow");
        }
      }
    }
  });
  const scopeOverrides = new WeakMap<SessionRuntime, readonly string[]>();
  const pendingScopeClosures = new WeakMap<
    SessionRuntime,
    Set<SessionPort>
  >();

  const scopeUpdates = new WeakMap<SessionRuntime, Promise<void>>();
  const primaryOnlyScopes = new WeakMap<SessionRuntime, readonly string[]>();

  function projectScope(path: string): readonly string[] {
    return (
      workspaceStore.getState().projectFolders?.[pathKey(path)]?.relatedPaths ??
      []
    );
  }

  const isProjectSession = createSessionOwnership({
    isOwnershipUncertain: indexes.isOwnershipUncertain,
    isModelProbe: (workspacePath, agentKey, sessionId) =>
      indexes.isModelProbe({ workspacePath, agentKey, sessionId }),
    ownerOf: indexes.ownerOf,
    relatedPaths: projectScope,
    projectFolderPath,
    hasRelatedRecord: (root, agent, id) => Boolean(readRelatedProjects(root, agent, id)),
    knownWorkspaces: () => knownWorkspacePaths(workspaceStore.getState()),
  });

  // 新建或分叉的原生 ID 在登记完成前就可能通过事件暴露，不能借此改动其他来源的入口。
  const verifiedSessionIds = new WeakMap<SessionPort, string>();
  // 只对明确恢复的同一 ID 保留登记来源。新建、分叉仍严格检查来源冲突。
  const restoredSources = new WeakMap<
    SessionPort,
    { id: string; source: string }
  >();
  function storageSource(session: SessionPort, id: string) {
    const restored = restoredSources.get(session);
    return restored?.id === id ? restored.source : (session.runtimeId ?? "acp");
  }
  function historyRuntime(agentId: string, source: string) {
    return getProtocol().historyRuntime?.(agentId, source) ?? source;
  }
  function matchesSessionSource(runtime: SessionRuntime, id: string): boolean {
    if (verifiedSessionIds.get(runtime.session) === id) return true;
    const source = indexes.runtimeOf(runtime.workspacePath, runtime.agentKey, id);
    if (source === undefined) return true;
    if (source !== storageSource(runtime.session, id)) return false;
    verifiedSessionIds.set(runtime.session, id);
    return true;
  }

  function requestedScope(runtime: SessionRuntime): readonly string[] {
    const configured = projectScope(runtime.workspacePath);
    const primaryOnly = primaryOnlyScopes.get(runtime);
    return primaryOnly && sameRelatedPaths(configured, primaryOnly)
      ? []
      : configured;
  }

  function validateProjectScope(
    runtime: SessionRuntime,
    paths: readonly string[],
  ) {
    if (!isRemoteProjectPath(runtime.workspacePath)) return;
    const connection = sessionTools.connectionForProject(runtime.workspacePath);
    if (
      paths.some(
        (path) =>
          !connection || sessionTools.connectionForProject(path) !== connection,
      )
    )
      throw new Error("关联目录必须位于同一远程主机");
  }

  function setRelatedScope(
    runtime: SessionRuntime,
    scope: RelatedProjects,
    error?: string,
    isApplying?: boolean,
  ): void {
    runtime.store.setState({
      relatedProjects: {
        ...scope,
        primary: projectFolderPath(runtime.workspacePath),
        error,
        isApplying,
        retry: () => {
          primaryOnlyScopes.delete(runtime);
          return applyRelatedScope(
            runtime,
            projectScope(runtime.workspacePath),
          );
        },
        usePrimaryOnly: () => {
          primaryOnlyScopes.set(runtime, projectScope(runtime.workspacePath));
          return applyRelatedScope(runtime, []);
        },
      },
    });
  }

  function canUseRelatedDirectories(
    runtime: SessionRuntime,
    session: SessionPort,
  ): boolean {
    return (
      isRemoteProjectPath(runtime.workspacePath) ||
      sessionDomains(session).tools.supportsRelated
    );
  }

  // 当前项目决定运行目录。旧会话保存的路径仅用于展示历史文件。
  function initializeRelatedScope(
    runtime: SessionRuntime,
    sessionId: string | null,
  ): void {
    const requested = projectScope(runtime.workspacePath);
    let scope: RelatedProjects = { paths: requested };
    try {
      const saved =
        sessionId === null
          ? undefined
          : readRelatedProjects(
              runtime.workspacePath,
              runtime.agentKey,
              sessionId,
            );
      if (saved) {
        scope = {
          paths: requested,
          historyPaths: [
            ...new Set([...(saved.historyPaths ?? []), ...saved.paths]),
          ],
        };
      }
      if (requested.length) {
        validateProjectScope(runtime, requested);
        if (!canUseRelatedDirectories(runtime, runtime.session))
          throw new Error("当前 Agent 不支持关联目录");
      }
      setRelatedScope(runtime, scope);
    } catch (error) {
      setRelatedScope(
        runtime,
        { ...scope, paths: [], pending: requested },
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async function applyRelatedScope(
    runtime: SessionRuntime,
    paths: readonly string[],
  ): Promise<void> {
    const state = runtime.store.getState();
    const old = state.relatedProjects;
    if (
      !old ||
      old.isApplying ||
      runtime.disposed ||
      runtime.recovering ||
      state.isConnecting
    )
      return;
    const sessionId = runtime.session.sessionId ?? state.activeSessionId;
    const historyPaths = [
      ...new Set([...(old.historyPaths ?? []), ...old.paths]),
    ];
    const scope = { paths: old.paths, pending: paths, historyPaths };
    const { workspacePath, agentKey } = runtime;
    setRelatedScope(runtime, scope, undefined, true);
    try {
      await whenIdle(runtime);
      if (runtime.recovering) await recoverRuntime(runtime, true);
      if (runtime.disposed) return;
      validateProjectScope(runtime, paths);
      const canApply = canUseRelatedDirectories(runtime, runtime.session);
      if (paths.length && !canApply)
        throw new Error("当前 Agent 不支持关联目录");
      const mustRestore =
        sessionId &&
        (canApply ||
          old.paths.length > 0 ||
          runtime.session.sessionId !== sessionId);
      if (mustRestore) {
        scopeOverrides.set(runtime, paths);
        if (
          runtime.session.sessionId === sessionId &&
          isRemoteProjectPath(workspacePath)
        ) {
          const listeners = toolDisposals.get(runtime.session);
          for (const dispose of [...(listeners ?? [])]) {
            await dispose(true);
            listeners?.delete(dispose);
          }
        }
        await recoverRuntime(runtime, true, true);
        if (runtime.disposed) return;
        const recovery = runtime.store.getState().recovery;
        if (
          recovery.state !== "idle" ||
          runtime.session.sessionId !== sessionId
        )
          throw new Error(recovery.reason || "原会话重连失败");
      }
      if (sessionId && (paths.length || historyPaths.length))
        await saveRelatedProjects(workspacePath, agentKey, sessionId, {
          paths,
          historyPaths,
        });
      setRelatedScope(runtime, { paths, historyPaths });
    } catch (error) {
      setRelatedScope(
        runtime,
        scope,
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      scopeOverrides.delete(runtime);
    }
  }

  function updateProjectScope(runtime: SessionRuntime) {
    if (
      runtime.disposed ||
      runtime.listOnly ||
      runtime.ephemeral ||
      scopeUpdates.has(runtime)
    )
      return;
    const state = runtime.store.getState();
    if (
      !state.relatedProjects ||
      state.isConnecting ||
      runtime.recovering ||
      state.relatedProjects.isApplying
    )
      return;
    const initial = requestedScope(runtime);
    if (
      sameRelatedPaths(
        initial,
        state.relatedProjects.pending ?? state.relatedProjects.paths,
      )
    )
      return;
    const task = (async () => {
      let requested = initial;
      for (;;) {
        await applyRelatedScope(runtime, requested);
        if (runtime.disposed) return;
        const latest = requestedScope(runtime);
        if (sameRelatedPaths(latest, requested)) break;
        requested = latest;
      }
    })();
    scopeUpdates.set(runtime, task);
    void task.finally(() => scopeUpdates.delete(runtime));
  }

  const switchCandidates = new WeakSet<SessionRuntime>();
  /** 会话的附加工具：打开它的插件给的在前，登记方给的在后；同名只留第一个。 */
  const toolsFor = async (
    runtime: SessionRuntime,
    sessionId: string | null,
    session = runtime.session,
  ) => {
    const desired = scopeOverrides.get(runtime);
    if (!runtime.ephemeral && !runtime.store.getState().relatedProjects) {
      initializeRelatedScope(runtime, sessionId);
    }
    const scope = runtime.store.getState().relatedProjects;
    if (
      desired === undefined &&
      sessionId === null &&
      isRelatedScopeBlocked(scope)
    )
      throw new Error(scope?.error ?? "关联目录尚未生效");
    if (session.runtimeId === "sdk" && scope?.error) throw new Error(scope.error);
    const related = desired ?? (scope?.error ? [] : scope?.paths) ?? [];
    validateProjectScope(runtime, related);
    if (related.length && !canUseRelatedDirectories(runtime, session))
      throw new Error("当前 Agent 不支持关联目录");
    const remote = isRemoteProjectPath(runtime.workspacePath);
    if (
      !sessionDomains(session).tools.acceptsSessionTools &&
      remote
    )
      throw new Error("远程工具尚无法确认会话归属，已阻止本机执行");
    const explicit = runtime.openTools?.(session.agentInfo) ?? [];
    const resolved: SessionToolsResolution = !sessionDomains(session).tools.acceptsSessionTools
      ? { servers: [], establish: () => {} }
      : await sessionTools.resolve({
          runtimeId: session.runtimeId,
          workspacePath: runtime.workspacePath,
          cwd: runtime.cwd,
          agentKey: runtime.agentKey,
          agentId: runtime.adapter.id,
          sessionId,
          relatedProjects: remote ? related : undefined,
          agent: session.agentInfo,
          getApprovalMode,
          requestExtension: sessionDomains(session).tools.requestExtension,
          requestPermission: (toolCall, options) => {
            const sessionId = session.sessionId;
            if (runtime.disposed || runtime.session !== session || !sessionId) {
              return Promise.resolve({ outcome: "cancelled" });
            }
            const automatic = resolveAutoPermission(runtime.approvalMode ?? getApprovalMode(), options, toolCall);
            if (automatic !== null) return Promise.resolve(automatic);
            runtime.store.getState().sealStreamingItems();
            return runtime.approval.getState().offerPermission({ sessionId, toolCall, options });
          },
          onDispose: (listener) => {
            if (disposedToolSessions.has(session)) {
              void listener().catch(() => undefined);
              return;
            }
            const listeners = toolDisposals.get(session) ?? new Set();
            listeners.add(listener);
            toolDisposals.set(session, listeners);
          },
        });
    const tools = [...explicit, ...resolved.servers];
    return {
      ...resolved,
      additionalDirectories:
        remote ||
        (!related.length &&
          desired === undefined &&
          !scope?.historyPaths?.length)
          ? undefined
          : related,
      establish: async (establishedId: string) => {
        if (!runtime.ephemeral && !switchCandidates.has(runtime))
          await indexes.claimSessionProject(
            runtime.workspacePath,
            runtime.agentKey,
            establishedId,
            runtime.cwd,
            storageSource(session, establishedId),
          );
        if (!switchCandidates.has(runtime) && session === runtime.session)
          await activateRuntimeStore(runtime,establishedId,session.runtimeId??"acp",sessionId===null);
        if (
          !switchCandidates.has(runtime) &&
          desired === undefined &&
          !scope?.error &&
          (related.length || scope?.historyPaths?.length)
        ) {
          await saveRelatedProjects(
            runtime.workspacePath,
            runtime.agentKey,
            establishedId,
            {
              paths: related,
              historyPaths: scope?.historyPaths,
            },
          );
        }
        await resolved.establish(establishedId);
      },
      servers: tools.filter(
        (tool, index) =>
          tools.findIndex((other) => other.name === tool.name) === index,
      ),
    };
  };
  /** 会话原始事件的订阅方（按会话）。 */
  const eventWatchers = new Map<
    string,
    Set<(event: SessionEvent) => void>
  >();
  /** 会话轮次事件的订阅方（按 Agent、项目和会话 ID）。 */
  const turnWatchers = new Map<
    string,
    Set<(event: SessionTurnEvent) => void>
  >();
  const sessionFactory = new SessionFactory(
    (...args) => getAgents().readArchive(...args),
    messageImages,
    loggerFactory,
    (...args) =>
      getAgents().readHistoryEvidence?.(...args) ?? Promise.resolve(null),
    toolsFor,
  );
  const projectClosures = new Map<string, Promise<void>>();
  let loadingSession: {
    workspacePath: string;
    sessionId: string;
    store: ReturnType<typeof createSessionStore>;
    approval: ReturnType<typeof createApprovalStore>;
    status: ReturnType<typeof createRuntimeStatusStore>;
    runtime: SessionRuntime | null;
  } | null = null;
  let openQueue: Promise<unknown> = Promise.resolve();
  let closing = false;
  let retired = false;
  const recoveryTimers = new Set<ReturnType<typeof setTimeout>>();
  let closeTask: Promise<void> | null = null;
  /** 退出收口的形态：graceful（默认，切会话等场景也用它）或 force（用户在
   * 关闭确认中已同意丢弃本轮进度 → 直杀进程树，不再优雅等待）。 */
  let exitForce = false;

  function selectForeground(
    store: ReturnType<typeof createSessionStore>,
    approvals = createApprovalStore(approvalLogger),
    status = createRuntimeStatusStore(usageLogger),
  ): void {
    forms.setActiveOwner(approvals);
    foreground.select(store, approvals, status);
  }
  /** 用户接管预加载会话：提升排队请求及后续请求，不改变连接总并发上限。 */
  function promoteUserRuntime(runtime: SessionRuntime): void {
    // 恢复中的旧租约不能再参与调度。
    const state = runtime.store.getState();
    if (
      runtime.disposed ||
      runtime.recovering ||
      state.connectionFailure ||
      state.agentCrashed
    )
      return;
    const protocol = getProtocol();
    if (protocol.has(runtime.session))
      resourceDomains(protocol).execution.promote(runtime.session);
  }
  function focusRuntime(runtime: SessionRuntime): void {
    promoteUserRuntime(runtime);
    if (runtime.store.getState().connectionFailure && !runtime.recovering)
      scheduleRecovery(runtime);
    focusRevision += 1;
    const catalog = catalogStore.getState();
    if (catalog.agentKey === runtime.agentKey) {
      runtime.store.setState({ sessionsByPath: catalog.sessionsByPath });
    }
    activeRuntime = runtime;
    selectForeground(runtime.store, runtime.approval, runtime.status);
    const id =
      runtime.session.sessionId ?? runtime.store.getState().activeSessionId;
    if (id && matchesSessionSource(runtime, id))
      activity.getState().read(runtime.workspacePath, id, runtime.agentKey);
  }
  function observeRuntime(runtime: SessionRuntime): () => void {
    let wasRunning = runtime.store.getState().isAgentRunning;
    const update = () => {
      const state = runtime.store.getState(),
        id =
          runtime.session.sessionId ?? runtime.store.getState().activeSessionId;
      if (!id || !matchesSessionSource(runtime, id)) return;
      if (runtime.cwd)
        indexes.rememberWorkingDirectory(runtime.workspacePath, runtime.agentKey, id, runtime.cwd);
      const pending =
        runtime.approval.getState().pending.filter((item) => !item.stale)
          .length +
        forms.store
          .getState()
          .pending.filter(
            (item) => item.owner === runtime.approval && !item.stale,
          ).length;
      const old =
        activity.getState().entries[
          sessionActivityKey(runtime.workspacePath, id, runtime.agentKey)
        ];
      const finished = wasRunning && !state.isAgentRunning;
      const status =
        state.recovery.state === "reconnecting"
          ? "running"
          : state.recovery.state === "failed" ||
              state.recovery.state === "stopped" ||
              state.connectionFailure
            ? "failed"
            : pending
              ? "waiting"
              : state.isAgentRunning
                ? "running"
                : state.agentCrashed || state.turnError
                  ? "failed"
                  : state.turnState === "cancelled"
                    ? "cancelled"
                    : finished
                      ? "completed"
                      : old?.status === "completed" || old?.status === "failed"
                        ? old.status
                        : "idle";
      wasRunning = state.isAgentRunning;
      const view = navigation.getState();
      const visible =
        activeRuntime === runtime &&
        // 私有工作区的会话只在登记它的插件页面上成为当前会话。
        (isPrivateWorkspace(workspaceStore.getState(), runtime.workspacePath) ||
          (view.viewId === projectConversationPageId &&
            pathKey(view.contextPath ?? "") === pathKey(runtime.workspacePath))) &&
        document.hasFocus() &&
        document.visibilityState !== "hidden";
      let answered = false;
      if (finished) {
        for (let i = state.items.length - 1; i >= 0; i--) {
          const item = state.items[i];
          if (item?.kind === "user") break;
          if (item?.kind === "assistant" && (item.text.length > 0 || item.attachments?.length)) {
            answered = true;
            break;
          }
        }
      }
      activity.getState().update({
        agentKey: runtime.agentKey,
        externallyManaged:
          runtime.pluginOpened === true || runtime.scheduled === true,
        ...(runtime.ephemeral ? { isEphemeral: true } : {}),
        project: runtime.workspacePath,
        sessionId: id,
        status,
        pending,
        unread:
          !visible &&
          !runtime.ephemeral &&
          (finished ||
            (status === "failed" && old?.status !== "failed") ||
            pending > 0 ||
            old?.unread === true),
      }, {
        agentId: runtime.adapter.id,
        unreadReply:
          visible || runtime.scheduled || runtime.ephemeral
            ? false
            : answered
              ? true
              : undefined,
      });
    };
    const stopState = runtime.store.subscribe((state, previous) => {
        if (state.isAgentRunning !== previous.isAgentRunning) {
          const sessionId = runtime.session.sessionId ?? state.activeSessionId;
          const watchers = sessionId
            ? turnWatchers.get(sessionActivityKey(runtime.workspacePath, sessionId, runtime.agentKey))
            : undefined;
          const event: SessionTurnEvent = state.isAgentRunning
            ? { type: "started" }
            : {
                type: "ended",
                outcome:
                  state.turnState === "completed"
                    ? "completed"
                    : state.turnState === "cancelled"
                      ? "cancelled"
                      : "failed",
                stopReason: state.lastStopReason,
                error: state.lastError ?? state.turnError?.message ?? null,
              };
          for (const watcher of [...(watchers ?? [])]) {
            try {
              watcher(event);
            } catch (error) {
              logger.warn("轮次事件订阅方出错", {
                sessionId,
                reason: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
        if (
          state.turnState === "cancelled" &&
          previous.turnState !== "cancelled"
        ) {
          const sessionId = runtime.session.sessionId ?? state.activeSessionId;
          if (sessionId) {
            forms.dismissSession(runtime.approval, sessionId);
            const approval = runtime.approval.getState();
            for (const item of approval.pending) {
              if (item.kind === "questions" && item.sessionId === sessionId)
                approval.cancelQuestions(item.id);
            }
          }
        }
        update();
      }),
      stopApproval = runtime.approval.subscribe(update),
      stopForms = forms.store.subscribe(update);
    update();
    return () => {
      stopState();
      stopApproval();
      stopForms();
    };
  }
  let switchingAgent = false;
  let agentSwitchRevision = 0;
  let resumeSwitch: (() => void) | undefined;
  const previousSwitchState = new WeakMap<
    SessionRuntime,
    {
      operationsBlocked: boolean;
      isConnecting: boolean;
      queuePaused: boolean;
    }
  >();
  let agentSwitchQueue: Promise<void> = Promise.resolve();
  const openingRuntimes = new Map<string, SessionRuntime>();
  const backgroundOpening = new Set<string>();

  async function prepareProtocol(
    adapter: AgentAdapter,
    agentKey: string,
  ): Promise<RuntimeResources> {
    const protocol = getProtocol();
    await resourceDomains(protocol).connection.prepare(
      adapter,
      agentKey,
      workspaceStore.getState().toolPaths,
    );
    return protocol;
  }

  // 默认来源的历史也要准备前台连接池，避免冷启动时所有会话挤在同一条后台连接。
  // 跨来源恢复绕过默认方式的启动和列表查询，定时任务重连继续使用后台租约。
  function needsSeparateHistoryProvider(
    source: string | undefined,
    agentId: string,
    scheduled = false,
  ): boolean {
    if (source === undefined) return false;
    const protocol = getProtocol();
    if (!protocol.openHistory) return false;
    if (scheduled) return true;
    return (
      protocol.selectedRuntime?.(agentId) !== historyRuntime(agentId, source)
    );
  }

  async function releaseSessionResources(
    session: SessionPort,
  ): Promise<void> {
    try {
      sessionDomains(session).conversation.cancel();
    } catch {
      /* already closed */
    }
    await getProtocol().release(session);
  }

  function recoverSessionResources(session: SessionPort): Promise<void> {
    return resourceDomains(getProtocol()).connection.recover(session);
  }

  function switchRuntimeAgent(
    agentId: string,
    onProgress?: AgentSwitchProgressListener,
    targetRuntime?: AgentRuntimeSwitch,
    signal?: AbortSignal,
  ): Promise<void> {
    if (closing) return Promise.reject(new Error("应用正在退出"));
    const request = ++agentSwitchRevision;
    resumeSwitch?.();
    const report = (event: AgentSwitchProgressEvent) => {
      if (request !== agentSwitchRevision) return;
      try {
        onProgress?.(event);
      } catch {
        /* Progress is observational. */
      }
    };
    report({ type: "stage", stage: "queued" });
    switchingAgent = true;
    const focused =
      targetRuntime && activeRuntime?.adapter.id === agentId
        ? activeRuntime
        : undefined;
    const resumeId =
      focused?.session.sessionId ?? focused?.store.getState().activeSessionId;
    for (const runtime of projectFactory.sessions()) {
      if (runtime.scheduled) continue;
      const { operationsBlocked, isConnecting, queuePaused } =
        runtime.store.getState();
      if (!previousSwitchState.has(runtime))
        previousSwitchState.set(runtime, {
          operationsBlocked,
          isConnecting,
          queuePaused,
        });
      runtime.store.setState({
        operationsBlocked: true,
        isConnecting: true,
        queuePaused: true,
      });
    }
    // Confirmation supersedes preparation. A commit already in progress finishes atomically;
    // the newest request follows it without reopening business operations in between.
    const task = agentSwitchQueue
      .then(() =>
        performAgentSwitch(agentId, request, report, targetRuntime, signal),
      )
      .finally(() => {
        if (request !== agentSwitchRevision) return;
        switchingAgent = false;
        if (closing) return;
        for (const runtime of projectFactory.sessions()) {
          const previous = previousSwitchState.get(runtime);
          previousSwitchState.delete(runtime);
          if (!runtime.disposed && !runtime.scheduled)
            runtime.store.setState(targetRuntime && previous ? previous : {
              operationsBlocked: false, isConnecting: false, queuePaused: true,
            });
        }
      });
    agentSwitchQueue = task.catch(() => {});
    return task.then(async () => {
      if (request !== agentSwitchRevision || closing) return;
      if (focused && resumeId && focused.disposed && !activeRuntime) {
        // 只恢复原 ID。不会替用户创建新会话或补发队列中的消息。
        await openRealWorkspace(focused.workspacePath, { sessionId: resumeId });
        if (request !== agentSwitchRevision || closing) return;
      }
      const paths = projectFactory.preloadPaths(
        knownWorkspacePaths(workspaceStore.getState()),
      );
      if (targetRuntime) {
        // 切换已准备好正式连接。后台串行刷新列表，避免并发预热拉起更多进程。
        const protocol = getProtocol();
        void (async () => {
          for (const path of paths) {
            if (request !== agentSwitchRevision || closing) return;
            await ensureProjectCatalog(path, false, protocol);
          }
        })().catch((error: unknown) =>
          logger.warn("切换后刷新项目列表失败", { reason: String(error) }),
        );
        return;
      }
      for (const path of paths)
        void preloadProject(path).catch((error: unknown) =>
          logger.warn("项目预热失败", { path, reason: String(error) }),
        );
    });
  }

  async function restoreCurrentSessionForSwitch(
    protocol: RuntimeResources,
    revision: number,
    adapter: AgentAdapter,
    runtimeId: string,
    assertCurrent: () => void,
    report: AgentSwitchProgressListener,
  ) {
    const agentId = adapter.id;
    if (getAgents().selectedId !== agentId) return;
    const owner = selectedAgentKey();
    const current = activeRuntime;
    const currentId =
      current?.session.sessionId ?? current?.store.getState().activeSessionId;
    const checkFocus = () => {
      assertCurrent();
      if (activeRuntime !== current || current?.disposed ||
          (current?.session.sessionId ?? current?.store.getState().activeSessionId) !== currentId)
        throw new Error("当前会话已变化，请重新确认切换");
    };
    checkFocus();
    if (!current || !currentId || current.agentKey !== owner) return;
    let prepared: SessionRuntime | null = null;
    try {
      const path = current.workspacePath;
      const project = workspaceStore.getState().projectFolders?.[pathKey(path)];
      const from = (current.session.runtimeId ?? "acp").toUpperCase();
      const name = project?.name || pathName(path);
      const scopeLabel = project?.relatedPaths.length ? "多目录" : "单目录";
      report({
        type: "stage",
        stage: "history",
        localContext: `${from} → ${runtimeId.toUpperCase()} · 项目 ${name}（${scopeLabel}） · 会话 …${currentId.slice(-8)}`,
      });
      if (!isProjectSession(path, owner, currentId))
        throw new Error("原会话归属待确认");
      if (isRemoteProjectPath(path)) throw new Error("需要先核验远程工具授权");
      const cwd =
        current.cwd ??
        sessionWorkingDirectory(path, owner, currentId) ??
        (await resolveSessionCwd(path));
      prepared = await prepareRuntime(current.workspacePath, owner, () => false, undefined, undefined, {
        cwd, historyId: currentId, handoff: { revision, runtimeId, adapter },
      });
      if (!prepared) throw new Error("候选连接不可用");
      checkFocus();
      initializeRelatedScope(prepared, currentId);
      const scope = prepared.store.getState().relatedProjects;
      if (scope?.error) throw new Error(scope.error);
      // CodeAgent 管理原生历史。只需防止已有消息的会话被空回放替代。
      const hadHistory = current.store.getState().items.some(
        (item) => item.kind === "user" || item.kind === "assistant" || item.kind === "tool",
      );
      const candidate = prepared;
      const verifyIdentity = await restoreForSwitch(sessionFactory, candidate, currentId, hadHistory);
      const verifyBeforeCommit = () => {
        checkFocus();
        verifyIdentity();
        const state = candidate.store.getState();
        if (state.connectionFailure || state.agentCrashed || !protocol.has(candidate.session))
          throw new Error("候选连接已中断");
      };
      verifyBeforeCommit();
      return { runtime: candidate, id: currentId, verifyBeforeCommit };
    } catch (cause) {
      if (prepared) await discardSwitchSession(prepared);
      throw new Error(
        "当前会话无法通过目标运行方式恢复，已保留原连接。" +
          (cause instanceof Error ? cause.message : String(cause)),
        { cause },
      );
    }
  }

  function discardSwitchSession(runtime: SessionRuntime) {
    return disposeRuntime(runtime).catch(() => logger.warn("清理候选会话失败"));
  }

  async function performAgentSwitch(
    agentId: string,
    request: number,
    report: AgentSwitchProgressListener,
    targetRuntime?: AgentRuntimeSwitch,
    signal?: AbortSignal,
  ): Promise<void> {
    const protocol = getProtocol();
    let committing = false;
    const assertCurrent = () => {
      if (closing) throw new Error("应用正在退出");
      if (signal?.aborted && !committing) throw new Error(SWITCH_CANCELLED);
      if (request !== agentSwitchRevision)
        throw new Error("切换已被后续确认替代");
      if (targetRuntime?.isCurrent?.() === false)
        throw new Error("程序路径已变更，请重新确认切换");
    };
    assertCurrent();
    const agents = getAgents();
    const target = agents.resolve(agentId, targetRuntime?.runtimeId);
    if (!target) throw new Error("未找到目标 Agent");
    if (
      !targetRuntime &&
      agentId === agents.selectedId &&
      protocol.selection?.agentKey === selectedAgentKey()
    )
      return;
    // 确认制闸（Agent 设置页）保证切换前已停掉工作流运行；运行时一律
    // 走这里收口，节点会话视图随池切换一同清理（目录条目保留）。
    const old = [...projectFactory.sessions()].filter(
      (runtime) => !runtime.scheduled,
    );
    for (const runtime of old)
      runtime.store.setState({
        operationsBlocked: true,
        isConnecting: true,
        queuePaused: true,
      });
    let revision: number | undefined;
    let handoff: Awaited<ReturnType<typeof restoreCurrentSessionForSwitch>>;
    const revertStorage: Array<()=>Promise<void>>=[];
    try {
      // 明确指定运行方式时只准备目标，原方式尚未启动或已离线也能切换。
      if (!targetRuntime && !protocol.selection) {
        report({ type: "stage", stage: "current" });
        const current = currentAdapter();
        if (!current) throw new Error("未找到当前 Agent");
        await untilCancelled(prepareProtocol(current, selectedAgentKey()), signal);
      }
      report({ type: "stage", stage: "target" });
      const preparing = protocol.prepareSwitch(
        target,
        workspaceStore.getState().toolPaths,
        (event) => report({ type: "connection", event }),
        targetRuntime?.runtimeId,
      );
      // 取消时不等候选连接准备完，准备好后立即关闭它。
      revision = await untilCancelled(preparing, signal, (late) => {
        void late
          .then((stale) => protocol.abortSwitch(stale))
          .catch(() => {});
      });
      assertCurrent();
      report({ type: "stage", stage: "openQueue" });
      await untilCancelled(openQueue.catch(() => {}), signal);
      // 准备连接期间可能发生配置变化，停旧任务之前再核对一次确认过的配置。
      assertCurrent();
      for (const runtime of projectFactory.sessions()) {
        if (
          runtime.scheduled &&
          runtime.adapter.id === agentId &&
          targetRuntime &&
          protocol.historyRuntime &&
          (runtime.session.runtimeId ?? "acp") !== targetRuntime.runtimeId
        )
          throw new Error(
            "该 Agent 还有后台任务在运行，请在任务结束或停止后切换运行方式",
          );
        if (!runtime.scheduled && !old.includes(runtime)) old.push(runtime);
      }
      if (targetRuntime) {
        const hasPendingTurn = (item: SessionRuntime) =>
          !item.disposed &&
          !item.scheduled &&
          (item.store.getState().isAgentRunning ||
            item.approval.getState().pending.some((entry) => !entry.stale) ||
            forms.store
              .getState()
              .pending.some(
                (entry) => entry.owner === item.approval && !entry.stale,
              ));
        // 只等当前轮，不取消生成或重发消息。新请求或退出时唤醒排队的切换。
        if (old.some(hasPendingTurn)) {
          const waitSignal = targetRuntime.waitSignal ?? signal;
          report({ type: "stage", stage: "idle" });
          await new Promise<void>((resolve) => {
            const check = () => {
              if (
                !waitSignal?.aborted &&
                !closing &&
                request === agentSwitchRevision &&
                old.some(hasPendingTurn)
              ) return;
              waitSignal?.removeEventListener("abort", check);
              for (const stop of stops) stop();
              resumeSwitch = undefined;
              resolve();
            };
            const stops = [
              forms.store.subscribe(check),
              ...old.flatMap((item) => [
                item.store.subscribe(check),
                item.approval.subscribe(check),
              ]),
            ];
            resumeSwitch = check;
            waitSignal?.addEventListener("abort", check);
            check();
          });
          if (waitSignal?.aborted) throw new Error(SWITCH_CANCELLED);
        }
        const checkIdle = () => {
          assertCurrent();
          for (const item of projectFactory.sessions()) {
            if (item.disposed) continue;
            if (hasPendingTurn(item) || item.recovering || (item.scheduled && item.adapter.id === agentId))
              throw new Error("仍有任务或会话在运行，请等待结束或停止后再切换");
          }
        };
        checkIdle();
        if (protocol.selectedRuntime?.(agentId) !== targetRuntime.runtimeId) {
          handoff = await restoreCurrentSessionForSwitch(
            protocol, revision, target, targetRuntime.runtimeId, checkIdle, report,
          );
        }
        checkIdle();
      } else {
        for (const runtime of old) {
          runtime.store.getState().requestCancel();
          runtime.store.getState().suspendForRecovery();
          runtime.recovering = true;
        }
      }
      report({ type: "stopRequested", count: old.length });
      projectFactory.invalidatePreparations(() => false);
      assertCurrent();
      // 提交起原子完成，取消只作用于此前的准备和等待。
      committing = true;
      report({ type: "stage", stage: "commit" });
      const afterCommit: Array<() => void> = [];
      if(targetRuntime && target?.runtimeStores?.includes(targetRuntime.runtimeId)){
        for(const runtime of old){
          if(runtime.disposed || runtime.adapter.id!==agentId || runtime.listOnly) continue;
          const id=runtime.session.sessionId??runtime.store.getState().activeSessionId??null;
          if(id && handoff?.id!==id)continue;
          const previous=runtime.session.runtimeId??"acp";
          if(previous===targetRuntime.runtimeId) continue;
          const undo = await activateRuntimeStore(runtime, id, targetRuntime.runtimeId, false, {
            chooseDraft: targetRuntime.chooseDraft,
            checkCurrent: assertCurrent,
            flushImages: flushDraftImages,
            afterCommit,
          });
          revertStorage.push(async () => {
            await activateRuntimeStore(runtime, id, previous, false, undefined, undo);
          });
        }
        assertCurrent();
      }
      handoff?.verifyBeforeCommit();
      await protocol.commitSwitch(revision, targetRuntime?.commit);
      revision = undefined;
      for (const applyDraft of afterCommit) applyDraft();
      if (handoff) projectFactory.addSession(handoff.runtime);
      report({ type: "stage", stage: "dispose" });
      // 目标已提交，即使旧租约释放失败也必须完成新入口和项目目录的绑定。
      const disposed = await Promise.allSettled(old.map(disposeRuntime));
      report({ type: "stage", stage: "select" });
      agents.select(agentId);
      protocol.setSelection(selectedAgentKey(), agentId);
      projectFactory.invalidateWarmups(() => false);
      if (!handoff) unfocusRealRuntime();
      const agentKey = activateCatalog();
      if (targetRuntime) {
        // 保留共用的本地目录。只清空运行时查询结果，防止新列表失败后按旧列表预热。
        for (const project of projectFactory.list())
          project.setHistory(agentKey, []);
        catalogStore.setState({ statusByPath: {}, supportsFork: undefined });
      }
      if (handoff) await publishRestoredSession(handoff.runtime, handoff.id);
      const errors = disposed.flatMap((result) =>
        result.status === "rejected" ? [result.reason as unknown] : [],
      );
      if (targetRuntime)
        await Promise.allSettled(
          [...backgroundPreparations]
            .filter(([, id]) => id === agentId)
            .map(([pending]) => pending),
        );
      await protocol.retireInactiveAgent?.(agentId);
      if (errors.length)
        throw new AggregateError(errors, "Agent 已切换，部分旧会话清理失败");
    } catch (error) {
      report({
        type: "failure",
        error: error instanceof Error ? error.message : String(error),
      });
      if (revision !== undefined) {
        report({ type: "stage", stage: "rollback" });
        for(const revert of revertStorage.reverse())await revert().catch(()=>logger.warn("会话存储归属回滚待核对"));
      }
      if (revision !== undefined && handoff) await discardSwitchSession(handoff.runtime);
      if (revision !== undefined) await protocol.abortSwitch(revision).catch(() =>
        logger.warn("关闭切换候选连接失败"),
      );
      for (const runtime of old)
        if (request === agentSwitchRevision && !closing && !runtime.disposed) {
          if (!targetRuntime && runtime.recovering) {
            runtime.recovering = false;
            runtime.store.setState({
              connectionFailure: String(error),
              recovery: {
                state: "failed",
                attempt: 0,
                reason: "切换未完成，请重试连接",
              },
            });
          }
          runtime.store.setState({
            operationsBlocked: false,
            isConnecting: false,
            queuePaused: true,
          });
        }
      throw error;
    }
  }

  function disposeRuntime(runtime: SessionRuntime): Promise<void> {
    const sessionId =
      runtime.session.sessionId ?? runtime.store.getState().activeSessionId;
    return runtime.close({
      release: releaseSessionResources,
      force: exitForce,
      onClosing: () => projectFactory.removeSession(runtime),
      onClosed: async () => {
        if (!sessionId || runtime.listOnly || !matchesSessionSource(runtime, sessionId)) return;
        const browser = getBrowser();
        if (!browser.isAvailable()) return;
        const hasOtherOwner = [...projectFactory.sessions()].some(
          (other) =>
            (other.session.sessionId ??
              other.store.getState().activeSessionId) === sessionId,
        );
        if (!hasOtherOwner) await disposeBrowserSession(browser, sessionId);
      },
    });
  }

  function runtimeDeleting(runtime: SessionRuntime): boolean {
    const sessionId =
      runtime.session.sessionId ?? runtime.store.getState().activeSessionId;
    return (
      sessionId !== null &&
      indexes.deletions.blocked({
        workspacePath: runtime.workspacePath,
        agentKey: runtime.agentKey,
        sessionId,
      })
    );
  }

  /** Let completed prompt callbacks settle before snapshotting an interrupted turn. */
  function scheduleRecovery(runtime: SessionRuntime): void {
    if (
      runtimeDeleting(runtime) ||
      retired ||
      closing ||
      runtime.recoveryScheduled ||
      runtime.recovering ||
      runtime.disposed
    )
      return;
    runtime.recoveryScheduled = true;
    const timer = setTimeout(() => {
      recoveryTimers.delete(timer);
      runtime.recoveryScheduled = false;
      if (
        !runtimeDeleting(runtime) &&
        !closing &&
        !retired &&
        !runtime.disposed &&
        (getProtocol().has(runtime.session) ||
          runtime === activeRuntime ||
          runtime.store.getState().isAgentRunning)
      )
        void recoverRuntime(runtime, false);
    }, 0);
    recoveryTimers.add(timer);
  }

  /** Rebuild only the process owned by this runtime; local stores keep their identity. */
  function recoverRuntime(
    runtime: SessionRuntime,
    immediate: boolean,
    graceful = false,
  ): Promise<void> {
    if (runtimeDeleting(runtime))
      return Promise.reject(new Error("此会话正在删除或已删除"));
    const releaseForReload = async (session: SessionPort) => {
      try {
        await getProtocol().release(session, { forReload: true });
        pendingScopeClosures.get(runtime)?.delete(session);
      } catch (error) {
        const pending = pendingScopeClosures.get(runtime) ?? new Set();
        pending.add(session);
        pendingScopeClosures.set(runtime, pending);
        throw error;
      }
    };
    return runtime.recover({
      immediate,
      isClosing: () => retired || closing || switchingAgent,
      release: graceful ? releaseForReload : releaseSessionResources,
      recoverConnection: graceful
        ? async (session) => {
            for (const pending of pendingScopeClosures.get(runtime) ?? []) {
              if (pending !== session) await releaseForReload(pending);
            }
            await releaseForReload(session);
          }
        : recoverSessionResources,
      restore: async (session, options) => {
        const resolved = await toolsFor(runtime, options.sessionId, session);
        const setup = restoreSetup(options.sessionId, resolved, options.isCurrent);
        sessionLogger.info("会话重连恢复 MCP 清单", {
          sessionId: options.sessionId,
          agentKey: runtime.agentKey,
          runtimeId: session.runtimeId ?? "acp",
          graceful,
          extraMcpServers: resolved.servers.map((server) => server.name),
        });
        try {
          await resourceDomains(getProtocol()).session.restore(session, {
            ...options,
            ...setup.options,
            ...(graceful ? { scopeReload: true } : {}),
            mcpServers: resolved.servers,
            additionalDirectories: resolved.additionalDirectories,
          });
          if (options.isCurrent()) await setup.establish();
          else await resolved.dispose?.();
        } catch (error) {
          await resolved.dispose?.();
          throw error;
        }
      },
      prepare: (retained, isCurrent) =>
        prepareRuntime(
          retained.workspacePath,
          retained.agentKey,
          isCurrent,
          retained,
        ),
      attach: attachProjectSessionViews,
    });
  }

  function attachProjectSessionViews(runtime: SessionRuntime): () => void {
    const supportsSteer = runtime.adapter.supportsSteer === true;
    const detachContext = attachContextUsage(
      runtime.session,
      runtime.store,
      runtime.status,
      {
        workspace: runtime.workspacePath,
        agent: runtime.adapter.id,
        ...(runtime.adapter.runtimeStores?.length && {runtimeId:runtime.session.runtimeId??"acp"}),
        canWrite: () => !runtime.disposed && !runtime.recovering,
      },
      usageLogger,
    );
    const detachViews = attachSessionViews(
      runtime.session,
      runtime.store,
      runtime.approval,
      runtime.status,
      (event) => {
        const sessionId = runtime.session.sessionId;
        if (sessionId && !matchesSessionSource(runtime, sessionId)) return;
        if (activeRuntime === runtime)
          foreground.activity.publish(runtime.workspacePath, event);
        if (
          event.type === "session_info_update" &&
          event.sessionId === sessionId &&
          !runtime.pluginOpened &&
          !runtime.scheduled &&
          indexes.ownerOf(runtime.workspacePath, runtime.agentKey, sessionId)
        ) {
          void saveAgentListings(
            runtime,
            [event],
            storageSource(runtime.session, event.sessionId),
          );
        }
        const watchers = sessionId
          ? eventWatchers.get(
              sessionActivityKey(
                runtime.workspacePath,
                sessionId,
                runtime.agentKey,
              ),
            )
          : undefined;
        for (const watcher of [...(watchers ?? [])]) {
          try {
            watcher(event);
          } catch (error) {
            logger.warn("会话事件订阅方出错", {
              sessionId,
              reason: error instanceof Error ? error.message : String(error),
            });
          }
        }
      },
      forms.store,
      sessionLogger,
      runtime.adapter.promptUsageBasis,
      runtime.adapter.sessionUsageCachePrefix
        ? {
            scope: runtime.workspacePath,
            prefix: runtime.adapter.sessionUsageCachePrefix,
          }
        : undefined,
      runtime.adapter.turnUsageBasis,
      runtime.usageScope(),
      runtime.adapter.imageOnlyPromptFallback,
      supportsSteer,
      runtime.adapter.id,
      runtime.beforeUserPromptDispatch,
    );
    const detachScope = runtime.store.subscribe((state, previous) => {
      if (previous.isConnecting && !state.isConnecting)
        updateProjectScope(runtime);
    });
    const detach = () => {
      detachScope();
      detachContext();
      detachViews();
    };
    if (!supportsSteer || !interactionPreferences) return detach;
    const syncInteraction = () => {
      const mode =
        interactionPreferences.getState().interactionByAgent[runtime.adapter.id]
          ?.mode;
      runtime.store.getState().setDirectSteering(mode === "steer");
    };
    syncInteraction();
    const unsubscribe = interactionPreferences.subscribe(syncInteraction);
    return () => {
      unsubscribe();
      detach();
    };
  }

  function retainedOwner(workspacePath: string, agentKey: string, sessionId: string | null) {
    if (!sessionId) return;
    return indexes.retainedSessions(agentKey).find(
      (owner) => owner.sessionId === sessionId && pathKey(owner.project) === pathKey(workspacePath),
    );
  }

  function failedFirstLoad(runtime: SessionRuntime): boolean {
    return runtime.session.sessionId === null && runtime.store.getState().recovery.state === "failed";
  }

  function recoverSessionRuntime(target: SessionTarget): Promise<void> {
    const runtime = findSessionRuntime(
      target.workspacePath,
      target.agentKey,
      target.sessionId,
    );
    if (!runtime) return Promise.reject(new Error("指定会话未打开"));
    // 首次恢复未绑定成功时需要完整回放历史、持久化快照，不能走仅重连通道的流程。
    if (
      target.sessionId &&
      target.agentKey === selectedAgentKey() &&
      failedFirstLoad(runtime) &&
      retainedOwner(target.workspacePath, target.agentKey, target.sessionId)
    ) {
      return openRealWorkspace(target.workspacePath, {
        sessionId: target.sessionId,
        shouldFocus: () => activeRuntime === runtime,
      }).then(() => {});
    }
    return recoverRuntime(runtime, true);
  }
  function stopSessionRecoveryRuntime(target: SessionTarget): Promise<void> {
    const runtime = findSessionRuntime(
      target.workspacePath,
      target.agentKey,
      target.sessionId,
    );
    if (!runtime) return Promise.reject(new Error("指定会话未打开"));
    return runtime.stopRecovery(releaseSessionResources);
  }

  function hasRunningSessions(includePending = false): boolean {
    for (const runtime of projectFactory.sessions()) {
      const state = runtime.store.getState();
      if (
        runtime.recovering ||
        state.isAgentRunning ||
        runtime.approval.getState().pending.length
      )
        return true;
      if (
        includePending &&
        (state.isConnecting || state.queuedPrompts.length || state.steerPhase)
      )
        return true;
    }
    return false;
  }
  /** 正在交互（忙）的会话 id 集合：运行中有回合、挂起审批、或还有排队
   * 消息——三者任一即「用户还得回到这个会话」。仅挂着空闲 ACP 连接的
   * 会话不算忙，可归档（归档只藏侧栏入口，连接与进程原样保活）。
   * 已崩溃的 runtime 一律不算忙：agent 进程已死，回合不可能还在交互——
   * 崩溃瞬间的 isAgentRunning 若不排除，会把会话永久挡在归档之外
   * （existing 去重同样排除崩溃 runtime，僵尸 runtime 会长期滞留集合）。
   * 会话归档的豁免与守卫共用。 */
  function busyRuntimeSessionIds(
    agentKey = selectedAgentKey(),
    workspacePath?: string,
  ): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const runtime of projectFactory.sessions()) {
      const state = runtime.store.getState();
      const busy =
        runtime.agentKey === agentKey &&
        (workspacePath === undefined ||
          pathKey(runtime.workspacePath) === pathKey(workspacePath)) &&
        !state.agentCrashed &&
        (runtime.recovering ||
          state.isAgentRunning ||
          runtime.approval.getState().pending.length > 0 ||
          state.queuedPrompts.length > 0);
      if (busy) {
        const sessionId = runtime.session.sessionId ?? state.activeSessionId;
        if (sessionId !== null) {
          ids.add(sessionId);
        }
      }
    }
    return ids;
  }

  /** 诊断快照（诊断页「运行时」页签 + dev 控制台 __aawRuntimeDebug）：每个
   * runtime 的忙判定与依据，用于排查「会话明明空闲却被判定运行中」的卡死
   * 状态。busy/busyReason 与 busyRuntimeSessionIds 同源，页面不复写判定。 */
  function runtimeDebugSnapshot(): readonly ProjectRuntimeDebugEntry[] {
    return [...projectFactory.sessions()].map((runtime) => {
      const state = runtime.store.getState();
      const pendingApprovals = runtime.approval.getState().pending.length;
      const queuedPrompts = state.queuedPrompts.length;
      let busyReason: string | null = null;
      if (state.agentCrashed) {
        busyReason = null;
      } else if (runtime.recovering) {
        busyReason = "连接恢复中";
      } else if (state.isAgentRunning) {
        busyReason = "回合运行中";
      } else if (pendingApprovals > 0) {
        busyReason = `有待处理审批（${pendingApprovals}）`;
      } else if (queuedPrompts > 0) {
        busyReason = `有排队消息（${queuedPrompts}）`;
      }
      const sessionId = runtime.session.sessionId ?? state.activeSessionId;
      return {
        sessionId,
        sessionTitle: state.sessions.find((entry) => entry.id === sessionId)?.title,
        diagnosticScope: runtime.session.diagnosticScope,
        workspacePath: runtime.workspacePath,
        agentKey: state.agentKey,
        queueSaveError: state.queueSaveError,
        cacheSaveError: state.cacheSaveError,
        isActive: runtime === activeRuntime,
        listOnly: runtime.listOnly,
        isAgentRunning: state.isAgentRunning,
        turnState: state.turnState,
        queuedPrompts,
        pendingApprovals,
        agentCrashed: state.agentCrashed?.reason ?? null,
        busy: busyReason !== null,
        busyReason,
      };
    });
  }
  function backgroundPendingCount(): number {
    return [...projectFactory.sessions()].reduce(
      (n, runtime) => n + runtime.approval.getState().pending.length,
      0,
    );
  }
  /** 离开项目只取消聚焦，不停止后台会话。 */
  function unfocusRealRuntime(): void {
    focusRevision += 1;
    activeRuntime = null;
    const history = closing ? {} : catalogStore.getState().sessionsByPath;
    const empty = createSessionStore(
      selectedAgentKey(),
      annotationDrafts,
      messageImages,
      sessionLogger,
      { playbackActive: false },
    );
    empty.setState({ sessionsByPath: history });
    selectForeground(empty);
  }

  /** 新建先切独立视图；旧运行时仍在 runtimes 中接收事件，绝不清空旧 store。 */
  function beginDraftWorkspace(workspacePath: string) {
    const history = catalogStore.getState().sessionsByPath;
    const store = createSessionStore(
      selectedAgentKey(),
      annotationDrafts,
      messageImages,
      sessionLogger,
      { playbackActive: false },
    );
    store.setState({
      sessionsByPath: history,
      isDraftPreparing: true,
      isConnecting: true,
    });
    focusRevision += 1;
    const revision = focusRevision;
    activeRuntime = null;
    selectForeground(store);
    const isCurrent = () => {
      const ui = navigation.getState();
      return (
        !retired &&
        !closing &&
        revision === focusRevision &&
        store.getState().agentKey === selectedAgentKey() &&
        foregroundSession.getState() === store.getState() &&
        store.getState().openingSessionId === null &&
        (isPrivateWorkspace(workspaceStore.getState(), workspacePath) ||
          (ui.viewId === projectConversationPageId &&
            pathKey(ui.contextPath ?? "") === pathKey(workspacePath)))
      );
    };
    return {
      isCurrent,
      fail: (reason: string) => {
        if (isCurrent())
          store.setState({ isConnecting: false, lastError: reason });
      },
    };
  }

  /** 设置切换只迁移尚未首发的草稿；已开始创建/发送的会话保留原归属。 */
  function rebindDraftAgent(agentKey: string): void {
    const state = foregroundSession.getState();
    const ui = navigation.getState();
    const path = workspaceStore.getState().activePath;
    if (
      !path ||
      ui.viewId !== projectConversationPageId ||
      pathKey(ui.contextPath ?? "") !== pathKey(path) ||
      state.agentKey === agentKey ||
      state.activeSessionId !== null ||
      state.openingSessionId !== null ||
      state.isAgentRunning
    )
      return;
    const previous = activeRuntime;
    // 先撤销旧通道：包括界面尚未重绘时持有的 sendPrompt 引用。
    state.bindSession(null);
    const draft = beginDraftWorkspace(path);
    if (previous && previous.session.sessionId === null)
      void disposeRuntime(previous).catch((error: unknown) =>
        logger.warn("清理旧草稿连接失败", { reason: String(error) }),
      );
    void openRealWorkspace(path, {
      forceNew: true,
      createFromDraft: true,
      shouldFocus: draft.isCurrent,
    })
      .then((opened) => {
        if (opened !== null) return;
        const failure = workspaceStore.getState().lastConnectError;
        draft.fail(
          failure && pathKey(failure.path) === pathKey(path)
            ? failure.message
            : "当前 Agent 连接失败，请检查设置后重试",
        );
      })
      .catch((error: unknown) =>
        draft.fail(error instanceof Error ? error.message : String(error)),
      );
  }

  /** 已打开的会话可立即聚焦，无需等待其他会话加载。 */
  function focusExistingSession(
    workspacePath: string,
    sessionId: string,
    agentKey = selectedAgentKey(),
  ): boolean {
    const target = { workspacePath, agentKey, sessionId };
    if (!isProjectSession(workspacePath, agentKey, sessionId) || indexes.deletions.blocked(target))
      return false;
    if (
      loadingSession &&
      loadingSession.runtime?.agentKey === agentKey &&
      pathKey(loadingSession.workspacePath) === pathKey(workspacePath) &&
      loadingSession.sessionId === sessionId
    ) {
      focusRevision += 1;
      activeRuntime = loadingSession.runtime;
      promoteUserRuntime(loadingSession.runtime);
      loadingSession.store.getState().beginOpenSession(sessionId);
      selectForeground(
        loadingSession.store,
        loadingSession.approval,
        loadingSession.status,
      );
      return true;
    }
    const runtime = [...projectFactory.sessions()].find(
      (item) =>
        pathKey(item.workspacePath) === pathKey(workspacePath) &&
        item.agentKey === agentKey &&
        item.session.sessionId === sessionId &&
        matchesSessionSource(item, sessionId) &&
        !item.store.getState().agentCrashed,
    );
    if (!runtime) return false;
    focusRuntime(runtime);
    return true;
  }

  function* retainedCatalogSessions(
    sameProject: (runtime: SessionRuntime) => boolean,
  ): Iterable<SessionSummary> {
    for (const retained of projectFactory.sessions()) {
      if (!sameProject(retained)) continue;
      const id =
        retained.session.sessionId ??
        (loadingSession?.runtime === retained
          ? loadingSession.sessionId
          : null);
      if (!id || !matchesSessionSource(retained, id)) continue;
      const view = retained.store.getState();
      yield view.sessions.find((entry) => entry.id === id) ?? {
        id,
        title: sessionTitleOf(view.items),
        updatedAt: new Date().toISOString(),
      };
    }
  }

  function backfillSessionList(
    viewStore: ReturnType<typeof createSessionStore>,
    listed: readonly SessionInfo[],
    activeSessionId: string | null,
    runtime: SessionRuntime,
    sameProject: (r: SessionRuntime) => boolean,
  ): void {
    const store = viewStore.getState();
    const entries = sessionListEntries(
      store,
      listed,
      activeSessionId,
      runtime,
      retainedCatalogSessions(sameProject),
      catalogStore.getState(),
    ).filter(({ id }) => isProjectSession(runtime.workspacePath, runtime.agentKey, id));
    store.setSessions(entries, runtime.workspacePath);
    publishCatalog(
      runtime,
      viewStore.getState().sessionsByPath[runtime.workspacePath] ?? entries,
    );
  }

  /** 按 updatedAt 取最近的会话（缺失时间的条目视为最旧）。 */
  /** 连接失败的统一文案后缀：把修复动作指到设置页（不点名具体 agent）。 */
  const CONNECT_FAILURE_HINT = "请在设置中检查 agent 可执行路径";

  /**
   * 打开会话：从当前 Agent 的 Pool 分配会话，载入指定历史或新建。
   * 同一路径已打开时幂等跳过（forceNew 下不跳过——「新建」要真的另开一条）；
   * 不同路径保留旧运行时，新目标使用独立状态和连接。
   *
   * options.forceNew：本次是「新建会话」语义——**不恢复历史**，直接
   * session/new 开一条空对话。历史会话仍会列出并回填左栏树（列表数据不能
   * 少），只是不自动载入其中任何一条。调用方是 sessionStart.startNewSession
   * 与「进入会话」之类明确表达「开新的」的入口；而打开某条历史会话走
   * sessionEntry.openSessionFromEntry（先连再 switchRealSession）。
   *
   * options.draft：草稿模式（ZCode draft 同款）——只连接、不 session/new，
   * 会话待首条消息发送时经 ensureSession 创建；隐含「不恢复历史」，且同
   * 项目的活动草稿运行时会被聚焦复用（重复点新建不叠连接）。
   *
   * 返回值：本次绑定的会话 id（调用方据此立即把视图落到该会话，不必等
   * session/list 回填）；失败或环境不支持返回 null。
   *
   * 失败收口：任何早退 / 异常路径都会解除「连接中」态，并把带修复指引的
   * 错误写入 workspaceStore 的 lastConnectError（UI 的错误横幅与连接徽标
   * 据此呈现），绝不静默失败把界面卡在「连接中」。成功连接则清除该错误。
   * 本函数不抛出——装配组件 fire-and-forget 调用。
   */
  async function openWorkspaceNow(
    workspacePath: string,
    options: {
      readonly forceNew?: boolean;
      readonly shouldFocus?: () => boolean;
      /**
       * 指定要恢复的会话（冷连接时点开某条历史会话的场景）：连接后直接
       * 载入它，而不是先恢复「最近一个」再让调用方切换——后者是两次全量
       * 回放，用户会看到别的会话内容先涌进来再被换掉。运行时已在目标
       * 已打开的目标直接聚焦；其他目标从 Pool 分配共享连接。
       */
      readonly sessionId?: string;
      /** 激活模式：只连接 + 回填会话列表，不打开任何会话内容（模型 a）。 */
      readonly background?: boolean;
      readonly listOnly?: boolean;
      /**
       * 草稿模式（ZCode draft 同款）：只连接、不 session/new——会话待
       * 首条消息发送时经 ensureSession 创建，侧栏在此之前不出现条目。
       * 返回 sessionId=null 且不视为失败。
       */
      readonly draft?: boolean;
      readonly createFromDraft?: boolean;
    } = {},
  ): Promise<{ sessionId: string | null } | null> {
    const forceNew = options.forceNew === true;
    const draft = options.draft === true;
    const createFromDraft = options.createFromDraft === true;
    const preferredSessionId = options.sessionId ?? null;
    if (
      preferredSessionId &&
      indexes.isModelProbe({
        workspacePath,
        agentKey: selectedAgentKey(),
        sessionId: preferredSessionId,
      })
    )
      return null;
    if (
      preferredSessionId &&
      indexes.deletions.blocked({
        workspacePath,
        agentKey: selectedAgentKey(),
        sessionId: preferredSessionId,
      })
    )
      throw new Error("此会话正在删除或已删除");
    const agentKey = activateCatalog();
    if (preferredSessionId && !isProjectSession(workspacePath, agentKey, preferredSessionId))
      throw new Error("该会话属于其他项目");
    const sameProject = (runtime: SessionRuntime) =>
      runtime.agentKey === agentKey &&
      pathKey(runtime.workspacePath) === pathKey(workspacePath);
    // 同项目尚未发送消息的连接可在切走后复用；列表预加载连接走后续准备流程。
    const draftRuntime =
      [...projectFactory.sessions()].find(
        (runtime) =>
          sameProject(runtime) &&
          !runtime.listOnly &&
          (draft || createFromDraft) &&
          preferredSessionId === null &&
          !runtime.store.getState().agentCrashed &&
          runtime.session.sessionId === null &&
          runtime.store.getState().activeSessionId === null,
      ) ?? null;
    // ACP 草稿尚未执行 session/new，主动新建时仍需走创建流程以取得模型。
    if (draftRuntime !== null && (!createFromDraft || draftModelDomain(draftRuntime.session).canPrepare)) {
      if (!options.background) promoteUserRuntime(draftRuntime);
      if (options.shouldFocus?.() !== false) focusRuntime(draftRuntime);
      return { sessionId: null };
    }
    const existing = !forceNew
      ? [...projectFactory.sessions()].find(
          (runtime) =>
            sameProject(runtime) &&
            !runtime.store.getState().agentCrashed &&
            (preferredSessionId
              ? runtime.session.sessionId === preferredSessionId && matchesSessionSource(runtime, preferredSessionId)
              : runtime === activeRuntime),
        )
      : undefined;
    if (existing) {
      if (!options.background) promoteUserRuntime(existing);
      if (options.shouldFocus?.() !== false) focusRuntime(existing);
      return { sessionId: existing.session.sessionId };
    }
    const previousRuntime = activeRuntime;
    const revision = focusRevision;
    const mayFocus = () =>
      options.shouldFocus ? options.shouldFocus() : revision === focusRevision;
    const reportFailure = (message: string) =>
      workspaceStore
        .getState()
        .reportConnectFailure(
          workspacePath,
          /草稿|关联目录|工作区/.test(message)
            ? message
            : `${message}，${CONNECT_FAILURE_HINT}`,
        );
    const knownSource = preferredSessionId && !forceNew
      ? indexes.runtimeOf(workspacePath, agentKey, preferredSessionId)
      : undefined;
    const catalogRuntime = needsSeparateHistoryProvider(knownSource, getAgents().selectedId)
      ? projectFactory.open(workspacePath).history(agentKey)
      : await ensureProjectCatalog(workspacePath, true);
    if (!catalogRuntime) {
      const status =
        catalogStore.getState().statusByPath[pathKey(workspacePath)];
      reportFailure(
        status?.state === "error" ? status.message : "无法建立 Agent 连接",
      );
      return null;
    }
    const candidate = draftRuntime ?? await prepareRuntime(
      workspacePath,
      agentKey,
      () => !closing && !switchingAgent && agentKey === selectedAgentKey(),
      undefined,
      undefined,
      preferredSessionId && !forceNew
        ? {
            cwd: sessionWorkingDirectory(workspacePath, agentKey, preferredSessionId, catalogRuntime),
            historyId: preferredSessionId,
          }
        : undefined,
    );
    if (
      !candidate ||
      closing ||
      switchingAgent ||
      agentKey !== selectedAgentKey()
    ) {
      if (candidate) await disposeRuntime(candidate);
      if (!closing && agentKey === selectedAgentKey()) {
        const status =
          catalogStore.getState().statusByPath[pathKey(workspacePath)];
        reportFailure(
          status?.state === "error" ? status.message : "无法建立 Agent 连接",
        );
      }
      return null;
    }
    if (candidate.store.getState().agentCrashed) {
      await disposeRuntime(candidate);
      reportFailure("Agent 连接已断开，请重试");
      return null;
    }
    if (!options.background) promoteUserRuntime(candidate);
    const openingKey = preferredSessionId
      ? JSON.stringify([agentKey, pathKey(workspacePath), preferredSessionId])
      : undefined;
    if (openingKey) openingRuntimes.set(openingKey, candidate);
    candidate.listOnly = false;
    if (!draftRuntime) initializeRelatedScope(candidate, preferredSessionId);
    candidate.store.setState({ activeSessionId: null });
    const recoveryOwner = forceNew ? undefined : retainedOwner(workspacePath, agentKey, preferredSessionId);
    const previousLoad = recoveryOwner && findSessionRuntime(workspacePath, agentKey, recoveryOwner.sessionId);
    projectFactory.addSession(candidate);
    const {
      store: viewStore,
      approval: approvalStore,
      status: statusStore,
      listed,
    } = candidate;
    const loading =
      preferredSessionId && !options.background
        ? {
            workspacePath,
            sessionId: preferredSessionId,
            store: viewStore,
            approval: approvalStore,
            status: statusStore,
            runtime: candidate,
          }
        : null;
    if (loading) {
      loadingSession = loading;
      viewStore.getState().beginOpenSession(loading.sessionId);
    }
    viewStore.getState().setConnecting(true);
    // 草稿交接时只发布就绪状态，避免前台短暂隐藏输入框并启动连接动画。
    const focusPreparedDraft = () => {
      viewStore.getState().setConnecting(false);
      focusRuntime(candidate);
    };
    if (!createFromDraft && mayFocus()) focusRuntime(candidate);
    let confirmedAbsent = false;
    try {
      // 新连接就绪后移除上次未绑定的视图，避免同一 ID 仍然命中失败的连接。
      if (previousLoad && failedFirstLoad(previousLoad)) await disposeRuntime(previousLoad);
      let restoredId: string | null = null;
      let restoredHistoric = false;

      const targetId = preferredSessionId;
      // 已打开的会话已在分配前处理，这里只处理尚未加载的会话。
      if (targetId !== null && !forceNew) {
        // 快照先行：目标会话的本地快照立刻上屏（进程冷启动、归档读取与
        // 回放期间内容可见，连接横幅不再空转）；回放随后以权威历史无缝替换。
        // 写目标先指向目标会话，回落新建时由后面的编排重置为新会话。
        const target = viewStore
          .getState()
          .setSessionLogTarget(`${pathKey(workspacePath)}#${targetId}`);
        try {
          if (target) await target;
          const restore = candidate.adapter.readHistoryEvidence
            ? sessionFactory.restorePreview(candidate, targetId)
            : viewStore
                .getState()
                .restoreSessionLog(`${pathKey(workspacePath)}#${targetId}`);
          if (restore) await restore;
          if (
            indexes.deletions.blocked({
              workspacePath,
              agentKey,
              sessionId: targetId,
            })
          )
            throw new Error("此会话正在删除或已删除");
          if (recoveryOwner && !sessionDomains(candidate.session).session.canLoad)
            throw new Error("当前 Agent 未声明支持恢复会话，请换用支持恢复的版本后重试");
          await sessionFactory.load(candidate, targetId);
          restoredId = targetId;
          restoredHistoric = true;
          logger.info("已恢复历史会话", {
            workspacePath,
            sessionId: restoredId,
            preferred: preferredSessionId !== null,
          });
        } catch (error) {
          if (
            recoveryOwner &&
            !restoredSources.has(candidate.session) &&
            error instanceof SessionError &&
            error.sessionUnavailable
          )
            confirmedAbsent = true;
          throw new Error(
            "原会话恢复失败，历史及草稿保留；请重试或主动新建会话。原因：" +
              String(error),
            { cause: error },
          );
        }
      }
      const scope = viewStore.getState().relatedProjects;
      if (
        draft ||
        // 能在草稿内读取模型的运行方式，点击新建时不必提前创建空会话。
        (targetId === null && createFromDraft && draftModelDomain(candidate.session).canPrepare) ||
        (targetId === null &&
          (createFromDraft || !options.background) &&
          scope &&
          isRelatedScopeBlocked(scope))
      ) {
        // 草稿连接就绪：会话不创建，日志/快照/侧栏回填全部延后到
        // ensureSession 转正时。转正能力只挂草稿运行时的绑定——非草稿
        // 运行时保持 prompt 同步派发（取消竞态与测试都依赖同步性）。
        await activateRuntimeStore(candidate,null);
        workspaceStore.getState().dismissConnectError(workspacePath);
        viewStore.getState().setAgentCrashed(null);
        if (viewStore.getState().supportsSteer)
          await viewStore
            .getState()
            .setSessionLogTarget(null, pathKey(workspacePath));
        prepareDraftPromotion(
          candidate,
          annotationDrafts,
          () => sessionFactory.ensureCreated(candidate),
          () =>
            candidate.agentKey === selectedAgentKey() &&
            !closing &&
            !switchingAgent,
          (sessionId) => {
            navigation.promoteDraft?.(
              workspacePath,
              candidate.adapter.id,
              sessionId,
            );
            backfillSessionList(
              viewStore,
              listed,
              sessionId,
              candidate,
              (r) => r === candidate,
            );
          },
        );
        if (createFromDraft) {
          if (!mayFocus()) {
            await disposeRuntime(candidate);
            return null;
          }
          focusPreparedDraft();
        }
        logger.info("草稿连接就绪（会话待首条消息创建）", { workspacePath });
        return { sessionId: null };
      }
      if (restoredId === null) {
        const created = await sessionFactory.ensureCreated(candidate);
        restoredId = created.sessionId;
      }

      if (createFromDraft && !mayFocus()) {
        await disposeRuntime(candidate);
        return null;
      }
      const binding = completeSessionIdentity(candidate, restoredId, {
        annotationDrafts: createFromDraft ? annotationDrafts : undefined,
        restored: restoredHistoric,
        publish: () =>
          backfillSessionList(
            viewStore,
            listed,
            restoredId,
            candidate,
            sameProject,
          ),
      });
      if (binding) await binding;
      if (createFromDraft && !restoredHistoric)
        navigation.promoteDraft?.(
          workspacePath,
          candidate.adapter.id,
          restoredId,
        );
      if (restoredHistoric && indexes.forks.parent({ workspacePath, agentKey, sessionId: restoredId })) {
        await indexes.forks.opened({ workspacePath, agentKey, sessionId: restoredId });
        directory.refreshVisibility();
        syncForegroundCatalog(agentKey);
      }
      if(recoveryOwner && restoredHistoric){
        await flushSavedSessionLog(viewStore);
        await indexes.finishSessionRecovery?.(recoveryOwner,"restored");
      }
      if (createFromDraft) focusPreparedDraft();

      // 恢复了历史会话：内容区自动切到该项目的会话视图（重启后直接回到
      // 上次对话）；全新 newSession 不切，保持项目总览——是否进会话由
      // 用户的动作决定（连接按钮 = 只看状态，新建会话 = 直接进对话）
      if (restoredHistoric && activeRuntime === candidate && options.shouldFocus?.() !== false) {
        const current = navigation.getState();
        if (!isPrivateWorkspace(workspaceStore.getState(), workspacePath) &&
            (current.viewId !== projectConversationPageId ||
              pathKey(current.contextPath ?? "") !== pathKey(workspacePath)))
          current.openView(projectConversationPageId, workspacePath);
        activity.getState().read(workspacePath, restoredId, agentKey);
      }

      // 成功连接：清除该项目此前的连接失败态（错误横幅 / 失败徽标退场）
      workspaceStore.getState().dismissConnectError(workspacePath);
      viewStore.getState().setAgentCrashed(null);
      logger.info("真实会话已建立（cwd 绑定项目目录）", {
        workspacePath,
        sessionId: restoredId,
        restored: restoredHistoric,
      });
      return { sessionId: restoredId };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      reportFailure(`连接 agent 失败：${reason}`);
      const related = candidate?.store.getState().relatedProjects;
      if (
        candidate &&
        preferredSessionId &&
        related?.paths.length &&
        !related.error
      )
        setRelatedScope(candidate, related, reason);
      if (confirmedAbsent && recoveryOwner) {
        await disposeRuntime(candidate);
        await indexes.finishSessionRecovery?.(recoveryOwner,"absent");
        directory.excludeSessions([{workspacePath,agentKey,sessionId:recoveryOwner.sessionId}]);
        if(previousRuntime && projectFactory.hasSession(previousRuntime))focusRuntime(previousRuntime);
        else unfocusRealRuntime();
        return null;
      }
      if (candidate && preferredSessionId && (!previousRuntime || previousRuntime.disposed)) {
        candidate.recovering = true;
        candidate.detachViews();
        await releaseSessionResources(candidate.session);
        candidate.recovering = false;
        viewStore.setState({
          activeSessionId: preferredSessionId,
          isBound: false,
          recovery: { state: "failed", attempt: 0, reason },
          queuePaused: true,
        });
        return null;
      }
      if (candidate) await disposeRuntime(candidate);
      if (
        !options.shouldFocus &&
        (activeRuntime === candidate ||
          (activeRuntime === null && revision === focusRevision))
      ) {
        if (previousRuntime && projectFactory.hasSession(previousRuntime))
          focusRuntime(previousRuntime);
        else unfocusRealRuntime();
      }
      return null;
    } finally {
      if (openingKey && openingRuntimes.get(openingKey) === candidate)
        openingRuntimes.delete(openingKey);
      if (loading && loadingSession === loading) loadingSession = null;
      if (loading) viewStore.getState().endOpenSession(loading.sessionId);
      viewStore.getState().setConnecting(false);
      updateProjectScope(candidate);
    }
  }

  function currentAdapter() {
    return getAgents().resolve();
  }

  /**
   * 插件打开（新建或恢复）一个普通会话（ADR 037，project.sessions.openPluginSession）。
   * 与用户打开会话走同一套准备连接、建立会话、登记侧栏的流程；不抢前台，
   * 不写项目的连接失败横幅，失败原样交还调用方。
   */
  /** 在同一个连接上重新载入会话，换上它现在的 openTools。 */
  function reloadTools(runtime: SessionRuntime): Promise<void> {
    if (
      !isRemoteProjectPath(runtime.workspacePath) &&
      runtime.store.getState().relatedProjects?.paths.length
    ) {
      return recoverRuntime(runtime, true, true).then(() => {
        if (runtime.store.getState().recovery.state !== "idle")
          throw new Error(
            runtime.store.getState().recovery.reason || "原会话重连失败",
          );
      });
    }
    return runtime.reload({
      restore: async (session, restoreOptions) => {
        const resolved = await toolsFor(runtime, restoreOptions.sessionId, session);
        const setup = restoreSetup(restoreOptions.sessionId, resolved, restoreOptions.isCurrent);
        try {
          await resourceDomains(getProtocol()).session.restore(session, {
            ...restoreOptions,
            ...setup.options,
            mcpServers: resolved.servers,
            additionalDirectories: resolved.additionalDirectories,
          });
          await setup.establish();
        } catch (error) {
          await resolved.dispose?.();
          throw error;
        }
      },
      attach: attachProjectSessionViews,
    });
  }

  /** 排队换工具的会话：插件在会话里发消息前等它换好（pluginSessionReady）。 */
  const toolSwaps = new Map<SessionRuntime, Promise<void>>();

  /** 会话不在回复时立即兑现；否则等这一轮结束。 */
  function whenIdle(runtime: SessionRuntime): Promise<void> {
    return new Promise((resolve) => {
      if (runtime.disposed || !runtime.store.getState().isAgentRunning) return resolve();
      const stop = runtime.store.subscribe((state) => {
        if (!runtime.disposed && state.isAgentRunning) return;
        stop();
        resolve();
      });
    });
  }

  /**
   * 会话正在回复时要换工具：像补一句话一样排在这一轮后面——等它结束再重新载入。
   * 这一轮之后排着的消息先发出去了，就再等那一轮。
   */
  function queueToolSwap(runtime: SessionRuntime): void {
    const swap = (async () => {
      for (;;) {
        await whenIdle(runtime);
        if (runtime.disposed) return;
        try {
          await reloadTools(runtime);
          return;
        } catch (error) {
          if (runtime.store.getState().isAgentRunning) continue;
          logger.warn("会话空下来后换工具失败", {
            sessionId: runtime.session.sessionId,
            reason: error instanceof Error ? error.message : String(error),
          });
          return;
        }
      }
    })();
    toolSwaps.set(runtime, swap);
    void swap.finally(() => {
      if (toolSwaps.get(runtime) === swap) toolSwaps.delete(runtime);
    });
  }

  /** 插件在这个会话里发消息前等它就绪：排着队的换工具做完（ADR 040）。 */
  function pluginSessionReady(target: SessionTarget): Promise<void> {
    const runtime = findSessionRuntime(target.workspacePath, target.agentKey, target.sessionId);
    return (runtime && toolSwaps.get(runtime)) ?? Promise.resolve();
  }

  function sessionWorkingDirectory(
    workspacePath: string,
    agentKey: string,
    id: string,
    listed = projectFactory.open(workspacePath).history(agentKey),
  ) {
    const cwd = indexes.workingDirectory(workspacePath, agentKey, id) ??
      listed.find((info) => info.sessionId === id)?.cwd;
    return cwd && isAbsolutePath(cwd) ? cwd : undefined;
  }

  /** 插件打开会话；恢复已有会话时与用户那边的打开排在同一个会话的队里（见 SessionFactory.exclusive）。 */
  function openPluginSessionRuntime(
    options: PluginSessionOptions,
  ): Promise<SessionTarget> {
    const resumeId = options.resumeSessionId;
    if (!resumeId) return openPluginSessionNow(options);
    const agentKey = options.agentId
      ? getAgents().selectionKey(workspaceStore.getState().toolPaths, options.agentId)
      : selectedAgentKey();
    const key = JSON.stringify([agentKey, pathKey(options.workspacePath), resumeId]);
    return sessionFactory.exclusive(key, () => openPluginSessionNow(options));
  }

  async function openPluginSessionNow(
    options: PluginSessionOptions,
  ): Promise<SessionTarget> {
    const { workspacePath } = options;
    const bound = options.agentId
      ? boundBackgroundAgent(workspacePath, options.agentId, options.ephemeral === true)
      : undefined;
    const agentKey = bound?.agentKey ?? selectedAgentKey();
    // 插件会话的准备不在前台打开队列内，同一身份切换方式后也要拒绝迟到的连接。
    const switchRevision = agentSwitchRevision;
    const current = () =>
      !retired &&
      !closing &&
      !switchingAgent &&
      switchRevision === agentSwitchRevision &&
      !projectClosures.has(pathKey(workspacePath)) &&
      (bound !== undefined || agentKey === selectedAgentKey());
    if (!current()) throw new Error("会话管理当前不可用");
    const resumeId = options.resumeSessionId ?? null;
    if (resumeId) {
      if (
        indexes.deletions.blocked({
          workspacePath,
          agentKey,
          sessionId: resumeId,
        })
      )
        throw new Error("此会话正在删除或已删除");
      if (!isProjectSession(workspacePath, agentKey, resumeId, options.cwd)) throw new Error("该会话属于其他项目");
      const existing = findSessionRuntime(workspacePath, agentKey, resumeId);
      if (existing) {
        // 用户那边正在恢复这个会话的历史（如刷新后自动打开）：等恢复完再交给插件，
        // 免得插件发的消息插进回放中途，让恢复放弃补回消息的显示方式等本地信息。
        await sessionFactory.settled(existing);
        // 插件要在这个正开着的会话上装自己的工具（如工作流第一步接着用发起它的
        // 会话，ADR 039）：工具只在载入时挂上，所以在同一个连接上悄悄重新载入一次——
        // 不结束进程、不影响共用进程的其他会话，界面上不出现「重连」。工具实际没变
        // 就不重新载入；会话正在回复时排在这一轮之后换（ADR 040），不打断、不失败。
        if (options.tools) {
          const agent = existing.session.agentInfo;
          const previous = existing.openTools;
          const same = previous !== undefined && JSON.stringify(previous(agent)) === JSON.stringify(options.tools(agent));
          existing.openTools = options.tools;
          if (!same) {
            if (existing.store.getState().isAgentRunning) {
              queueToolSwap(existing);
            } else {
              try {
                await reloadTools(existing);
              } catch (error) {
                existing.openTools = previous;
                throw error;
              }
            }
          }
        }
        const title = options.title?.trim();
        if (title && !options.ephemeral) {
          const save = setManualTitle(resumeId, title, agentKey, workspacePath);
          if (save) await save;
          existing.store.getState().refreshSessionTitle(resumeId);
        }
        return { workspacePath, agentKey, sessionId: resumeId };
      }
    }
    const runtime = await prepareRuntime(
      workspacePath,
      agentKey,
      current,
      undefined,
      bound && agentKey !== selectedAgentKey() ? bound.adapter : undefined,
      {
        cwd: options.cwd ?? (resumeId ? sessionWorkingDirectory(workspacePath, agentKey, resumeId) : undefined),
        historyId: resumeId ?? undefined,
        openTools: options.tools,
        ephemeral: options.ephemeral,
      },
    );
    if (!runtime) {
      if (!current()) throw new Error("会话管理当前不可用");
      const status =
        catalogStore.getState().statusByPath[pathKey(workspacePath)];
      throw new Error(
        status?.state === "error" ? status.message : "无法建立 Agent 连接",
      );
    }
    try {
      if (!current()) throw new Error("会话管理当前不可用");
      runtime.listOnly = false;
      runtime.pluginOpened = true;
      runtime.ephemeral = options.ephemeral === true;
      projectFactory.addSession(runtime);
      let sessionId: string;
      if (resumeId) {
        if (!sessionDomains(runtime.session).session.canLoad)
          throw new Error("Agent 不支持恢复原会话");
        const scope = `${pathKey(workspacePath)}#${resumeId}`;
        const target = runtime.store.getState().setSessionLogTarget(scope);
        if (target) await target;
        const restore = runtime.adapter.readHistoryEvidence
          ? sessionFactory.restorePreview(runtime, resumeId)
          : runtime.store.getState().restoreSessionLog(scope);
        if (restore) await restore;
        await sessionFactory.load(runtime, resumeId);
        sessionId = resumeId;
      } else {
        sessionId = (await sessionFactory.ensureCreated(runtime)).sessionId;
        if (options.model) await chooseModel(runtime.session, options.model);
      }
      const binding = completeSessionIdentity(runtime, sessionId, {
        restored: resumeId !== null,
        publish: options.ephemeral
          ? () => {}
          : () =>
              backfillSessionList(
                runtime.store,
                runtime.listed,
                sessionId,
                runtime,
                (other) =>
                  other.agentKey === agentKey &&
                  pathKey(other.workspacePath) === pathKey(workspacePath),
              ),
      });
      if (binding) await binding;
      const title = options.title?.trim();
      if (title && !options.ephemeral) {
        const save = setManualTitle(sessionId, title, agentKey, workspacePath);
        if (save) await save;
        runtime.store.getState().refreshSessionTitle(sessionId);
      }
      logger.info("插件打开了会话", {
        workspacePath,
        sessionId,
        restored: resumeId !== null,
        ephemeral: options.ephemeral === true,
      });
      return { workspacePath, agentKey, sessionId };
    } catch (error) {
      await disposeRuntime(runtime).catch(() => undefined);
      throw error;
    }
  }

  async function closePluginSessionRuntime(
    target: SessionTarget,
  ): Promise<void> {
    const runtime = findSessionRuntime(
      target.workspacePath,
      target.agentKey,
      target.sessionId,
    );
    if (!runtime || runtime.disposed) return;
    if (runtime.store.getState().isAgentRunning) {
      runtime.store.getState().requestCancel();
    }
    await disposeRuntime(runtime);
  }

  /** 会话还没打开也可以订阅，断线重连后照常收到。 */
  function watchSessionTurns(
    target: SessionTarget,
    listener: (event: SessionTurnEvent) => void,
  ): () => void {
    if (!target.sessionId) return () => {};
    const key = sessionActivityKey(target.workspacePath, target.sessionId, target.agentKey);
    const set = turnWatchers.get(key) ?? new Set();
    set.add(listener);
    turnWatchers.set(key, set);
    return () => {
      set.delete(listener);
      if (set.size === 0 && turnWatchers.get(key) === set)
        turnWatchers.delete(key);
    };
  }

  /** 订阅一个会话的原始事件（Agent 的消息、工具调用、计划等）。 */
  function watchSessionEvents(
    target: SessionTarget,
    listener: (event: SessionEvent) => void,
  ): () => void {
    if (!target.sessionId) return () => {};
    const key = sessionActivityKey(
      target.workspacePath,
      target.sessionId,
      target.agentKey,
    );
    const set = eventWatchers.get(key) ?? new Set();
    set.add(listener);
    eventWatchers.set(key, set);
    return () => {
      set.delete(listener);
      if (set.size === 0 && eventWatchers.get(key) === set)
        eventWatchers.delete(key);
    };
  }

  /** 新会话选用指定模型；Agent 没有这个模型时如实失败。 */
  async function chooseModel(
    port: SessionPort,
    model: string,
  ): Promise<void> {
    const config = modelConfig(port);
    if (config?.options.some((item) => item.value === model)) {
      if (config.currentValue !== model)
        await sessionDomains(port).model.setOption(config.id, model);
      return;
    }
    if (port.models?.availableModels.some((item) => item.modelId === model)) {
      if (port.models.currentModelId !== model)
        await sessionDomains(port).model.setModel(model);
      return;
    }
    throw new Error(`Agent 没有这个模型：${model}`);
  }

  function selectedAgentKey(): string {
    return getAgents().selectionKey(workspaceStore.getState().toolPaths);
  }

  const connectionKey = (agentKey: string, path: string) =>
    JSON.stringify([agentKey, pathKey(path)]);

  function activateCatalog(): string {
    return directory.selectCatalog(selectedAgentKey(), () =>
      projectFactory.invalidatePreparations(() => false),
    );
  }

  function setListStatus(
    path: string,
    agentKey: string,
    status: SessionListStatus,
  ): void {
    directory.writeCatalogStatus(selectedAgentKey(), path, agentKey, status);
  }

  function recordForkSupport(agentKey: string, session: SessionPort): void {
    const catalog = catalogStore.getState();
    const supportsFork = sessionDomains(session).session.canFork;
    if (catalog.forkSupport?.[agentKey] !== supportsFork)
      catalogStore.setState({
        forkSupport: { ...catalog.forkSupport, [agentKey]: supportsFork },
      });
    if (
      agentKey === catalog.agentKey &&
      agentKey === selectedAgentKey() &&
      catalog.supportsFork !== supportsFork
    )
      catalogStore.setState({ supportsFork });
  }

  /** The catalog owns titles; update any view that currently presents that owner. */
  function renameCatalogSession(
    agentKey: string,
    sessionId: string,
    title: string,
    workspacePath?: string,
  ): void | Promise<void> {
    const publish = () => directory.renameCatalogEntry(agentKey, sessionId, title, () => {
      for (const runtime of projectFactory.sessions()) {
        if (runtime.agentKey === agentKey && (!workspacePath || pathKey(runtime.workspacePath) === pathKey(workspacePath)))
          runtime.store.getState().refreshSessionTitle(sessionId);
      }
    }, workspacePath);
    if (!workspacePath) return publish();
    if (!isProjectSession(workspacePath, agentKey, sessionId))
      return Promise.reject(new Error("该会话属于其他项目"));
    return indexes.claimSessionProject(workspacePath, agentKey, sessionId).then(publish);
  }

  function publishCatalog(
    owner: CatalogOwner,
    entries: readonly SessionSummary[],
  ): void {
    if (closing || retired) return;
    directory.updateCatalog(selectedAgentKey(), owner, entries);
    syncForegroundCatalog(owner.agentKey);
  }

  function syncForegroundCatalog(agentKey: string): void {
    const catalog = catalogStore.getState();
    if (
      catalog.agentKey === agentKey &&
      foregroundSession.getState().agentKey === agentKey
    )
      foregroundSession.setState({ sessionsByPath: catalog.sessionsByPath });
  }

  function saveAgentListings(
    { workspacePath, agentKey }: { workspacePath: string; agentKey: string },
    listed: readonly (Pick<SessionInfo, "sessionId" | "updatedAt"> & { title?: string | null })[],
    runtimeId = "acp",
  ): Promise<void> {
    const root = pathKey(projectFolderPath(workspacePath));
    const requiresRegistration = runtimeId !== "acp" || indexes.requiresListingRegistration(workspacePath, agentKey);
    const isSharedRoot = knownWorkspacePaths(workspaceStore.getState()).some(
      (path) => pathKey(path) !== pathKey(workspacePath) && pathKey(projectFolderPath(path)) === root,
    );
    const summaries = listed.flatMap(({ sessionId, title, updatedAt }) => {
      const target = { workspacePath, agentKey, sessionId };
      if (directory.isExternal(target) || indexes.deletions.blocked(target) ||
          (isSharedRoot && !indexes.ownerOf(workspacePath, agentKey, sessionId))) return [];
      const nativeTitle = agentSessionTitle(title);
      const timestamp = updatedAt ? Date.parse(updatedAt) : NaN;
      const activityTime = Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
      return requiresRegistration || nativeTitle || activityTime
        ? [{ sessionId, title: nativeTitle, updatedAt: activityTime }] : [];
    });
    return indexes.saveListings(workspacePath, agentKey, summaries, runtimeId).catch((error: unknown) => {
      logger.warn("保存会话列表元数据失败", { reason: String(error) });
    });
  }

  async function queryProjectCatalog(
    workspacePath: string,
    agentKey: string,
    isCurrent: () => boolean,
    prepared?: RuntimeResources,
  ): Promise<readonly SessionInfo[] | null> {
    const adapter = currentAdapter();
    const valid = () => isCurrent() && agentKey === selectedAgentKey();
    if (!adapter || !valid()) return null;
    let protocol: RuntimeResources;
    let session: SessionPort;
    const owner = projectFactory.open(workspacePath);
    try {
      protocol = prepared ?? await prepareProtocol(adapter, agentKey);
      if (!valid()) return null;
      session = await resourceDomains(protocol).execution.acquire(agentKey, {
        background: true,
        reviewChildren: indexes.forks.reviewParents({ workspacePath, agentKey }),
        project: { id: pathKey(workspacePath), path: workspacePath },
        onQuestion: () => Promise.resolve(null),
        onPermissionRequest: () => Promise.resolve({ outcome: "cancelled" }),
        onElicitation: (form, signal, method) =>
          valid()
            ? forms.offer(owner, adapter.displayName, form, signal, method)
            : Promise.resolve({ action: "cancel" }),
      });
    } catch (error) {
      if (valid())
        setListStatus(workspacePath, agentKey, {
          state: "error",
          message: String(error),
        });
      return null;
    }
    try {
      await sessionDomains(session).connection.initialize({ timeoutMs: 30_000 });
      if (!valid()) return null;
      recordForkSupport(agentKey, session);
      setListStatus(workspacePath, agentKey, { state: "loading" });
      const project = projectFactory.open(workspacePath);
      const historyCwd = await resolveSessionCwd(workspacePath);
      try {
        const runtimeId = session.runtimeId ?? "acp";
        const matches = (id: string) => isProjectSession(workspacePath, agentKey, id);
        const requiresRegistration = runtimeId !== "acp" || indexes.requiresListingRegistration(workspacePath, agentKey);
        // 先过滤并确认登记，再写项目缓存。保留侧栏中其他来源的原条目和手动标题。
        const scopedHistory = await project.refreshHistory(
          agentKey,
          async (isCurrent) => {
            const listed = await resourceDomains(protocol).session.list(
              session,
              historyCwd,
              isCurrent,
            );
            if (!listed || !isCurrent()) return null;
            const sourceOf = (id: string) =>
              indexes.runtimeOf(workspacePath, agentKey, id);
            const candidates = listed.filter(
              ({ sessionId }) =>
                matches(sessionId) &&
                historyRuntime(adapter.id, sourceOf(sessionId) ?? runtimeId) ===
                  runtimeId,
            );
            // 切回原接入方式后，列表也可能包含另一种方式创建的会话。
            const groups = new Map<string, typeof candidates>();
            for (const item of candidates) {
              const source = sourceOf(item.sessionId) ?? runtimeId;
              const group = groups.get(source);
              if (group) group.push(item);
              else groups.set(source, [item]);
            }
            for (const [source, group] of groups) {
              const saving = saveAgentListings({ workspacePath, agentKey },group,source);
              if (requiresRegistration) await saving;
            }
            return candidates.filter(({ sessionId }) => {
              const source = sourceOf(sessionId);
              return (
                matches(sessionId) &&
                (!requiresRegistration ||
                  (source !== undefined &&
                    historyRuntime(adapter.id, source) === runtimeId))
              );
            });
          },
          valid,
        );
        if (!scopedHistory || !valid()) return null;
        indexes.forks.observe({ workspacePath, agentKey }, scopedHistory, (sessionId) =>
          matches(sessionId) && !directory.isExternal({ workspacePath, agentKey, sessionId }) &&
          !indexes.deletions.blocked({ workspacePath, agentKey, sessionId }),
        );
        const entries = sessionListEntries(
          {
            sessionsByPath: catalogStore.getState().sessionsByPath,
            items: [],
          },
          scopedHistory,
          null,
          { workspacePath, agentKey },
          retainedCatalogSessions(
            (runtime) =>
              runtime.agentKey === agentKey &&
              pathKey(runtime.workspacePath) === pathKey(workspacePath),
          ),
          catalogStore.getState(),
        ).filter(({ id }) => matches(id)).map((entry) => {
          const nativeTitle = entry.nativeTitle ?? entry.title;
          return {
            ...entry,
            nativeTitle,
            title: displayTitleOf(entry.id, nativeTitle, agentKey, workspacePath),
          };
        });
        publishCatalog({ workspacePath, agentKey }, entries);
        setListStatus(
          workspacePath,
          agentKey,
          session.historyIncomplete
            ? { state: "ready", incomplete: true }
            : { state: "ready" },
        );
        return scopedHistory;
      } catch (error) {
        if (!valid()) return null;
        setListStatus(
          workspacePath,
          agentKey,
          error instanceof SessionError && error.kind === "unsupported"
            ? { state: "unsupported" }
            : {
                state: "error",
                message: error instanceof Error ? error.message : String(error),
              },
        );
        // Listing is optional; a connected Agent can still create a session.
        return project.history(agentKey);
      }
    } catch (error) {
      if (valid())
        setListStatus(workspacePath, agentKey, {
          state: "error",
          message: String(error),
        });
      return null;
    } finally {
      await protocol.release(session);
    }
  }

  function attachRuntime(runtime: SessionRuntime) {
    const { store: viewStore } = runtime;
    runtime.detachViews = attachProjectSessionViews(runtime);
    const stopActivity = observeRuntime(runtime);
    const stopFailure = viewStore.subscribe((state, previous) => {
      if (
        state.connectionFailure &&
        state.connectionFailure !== previous.connectionFailure &&
        !runtime.disposed &&
        !runtime.recovering &&
        !runtime.scheduled &&
        !runtime.listOnly &&
        (getProtocol().has(runtime.session) ||
          activeRuntime === runtime ||
          state.isAgentRunning)
      )
        scheduleRecovery(runtime);
    });
    const stopCatalog = viewStore.subscribe((state, previous) => {
      const sessionId = runtime.session.sessionId;
      if (
        closing ||
        retired ||
        runtime.listOnly ||
        runtime.disposed ||
        !sessionId ||
        !matchesSessionSource(runtime, sessionId) ||
        state.sessions === previous.sessions
      )
        return;
      const before = previous.sessions.find((entry) => entry.id === sessionId);
      const after = state.sessions.find((entry) => entry.id === sessionId);
      if (
        before &&
        after &&
        before !== after &&
        directory.updateCatalogEntry(selectedAgentKey(), runtime, before, after)
      )
        syncForegroundCatalog(runtime.agentKey);
    });
    runtime.disposeActivity = () => {
      stopActivity();
      stopFailure();
      stopCatalog();
    };
  }

  async function publishRestoredSession(runtime: SessionRuntime, id: string) {
    const { store, workspacePath, agentKey, session } = runtime;
    switchCandidates.delete(runtime);
    runtime.detachViews();
    runtime.listOnly = false;
    attachRuntime(runtime);
    recordForkSupport(agentKey, session);
    await completeSessionIdentity(runtime, id, {
      restored: true,
      publish: () => backfillSessionList(store, [], id, runtime, (other) =>
        other.agentKey === agentKey && pathKey(other.workspacePath) === pathKey(workspacePath)),
    });
    store.getState().endOpenSession(id);
    store.getState().setConnecting(false);
    focusRuntime(runtime);
    workspaceStore.getState().dismissConnectError(workspacePath);
    const recoveryOwner = retainedOwner(workspacePath, agentKey, id);
    if (recoveryOwner) {
      await flushSavedSessionLog(store);
      await indexes.finishSessionRecovery?.(recoveryOwner, "restored");
    }
  }

  async function prepareRuntime(
    workspacePath: string,
    agentKey: string,
    isCurrent: () => boolean,
    retained?: SessionRuntime,
    backgroundAdapter?: AgentAdapter,
    plugin?: Pick<SessionRuntimeResources, "cwd" | "openTools" | "approvalMode"> & {
      readonly ephemeral?: boolean;
      /** 只读副本：不给浏览器工具，授权和提问一律拒绝。 */
      readonly onRefused?: () => void;
      readonly historyId?: string;
      readonly handoff?: { revision: number; runtimeId: string; adapter: AgentAdapter };
    },
  ): Promise<SessionRuntime | null> {
    const handoff = plugin?.handoff;
    const adapter = handoff?.adapter ?? retained?.adapter ?? backgroundAdapter ?? currentAdapter();
    if (!adapter) {
      setListStatus(workspacePath, agentKey, {
        state: "error",
        message: "未找到可用的 Agent 配置",
      });
      return null;
    }
    const resolvedCwd =
      retained?.cwd ??
      plugin?.cwd ??
      (await resolveSessionCwd(workspacePath));
    const launch =
      retained?.launch ??
      getAgents().buildLaunch(
        adapter,
        workspaceStore.getState().toolPaths,
        resolvedCwd,
      );
    const viewStore =
        retained?.store ??
        createSessionStore(
          agentKey,
          annotationDrafts,
          messageImages,
          sessionLogger,
          {
            playbackActive: false,
            workspacePath,
            verifyEditorContext: (context) =>
              editorVerifier.verify(workspacePath, agentKey, context),
            prepareSkillPrompt: (text, isCurrent) => {
              for (const skill of promptSkills.getState()) {
                const prepared = skill.prepare(text, { workspacePath, cwd: resolvedCwd, isCurrent });
                if (prepared) return prepared;
              }
            },
          },
        ),
      approvalStore = retained?.approval ?? createApprovalStore(approvalLogger),
      statusStore = retained?.status ?? createRuntimeStatusStore(usageLogger);
    if (!retained)
      viewStore.setState({
        sessionsByPath: catalogStore.getState().sessionsByPath,
        workingDirectory: plugin?.cwd ?? projectFolderPath(workspacePath),
      });
    let candidate: SessionRuntime | null = null;
    let releaseBrowserApprovals = () => {};
    let isBrowserEndpointDisposed = false;
    const browserFailures = new Map<string, string>();
    async function browserOperation<T>(
      operation: string,
      perform: () => Promise<T>,
      sessionId?: string,
      ignoredErrors: readonly string[] = [],
    ): Promise<T | undefined> {
      try {
        const result = await perform();
        browserFailures.delete(operation);
        return result;
      } catch (error) {
        const reason = String(error).replace(/^Error: /, "");
        if (ignoredErrors.includes(reason)) {
          browserFailures.delete(operation);
          return undefined;
        }
        browserFailures.set(
          operation,
          `${operation}失败，请在浏览器面板查看连接状态。`,
        );
        sessionLogger.warn(`${operation}失败`, {
          workspacePath,
          agentKey,
          sessionId,
          reason,
        });
        return undefined;
      } finally {
        if (!isBrowserEndpointDisposed) {
          statusStore
            .getState()
            .setBrowserError([...browserFailures.values()].at(-1) ?? null);
        }
      }
    }
    try {
      const historyId = plugin?.historyId ?? retained?.session.sessionId ?? retained?.store.getState().activeSessionId;
      const expectedParentId = historyId ? indexes.forks.parent({ workspacePath, agentKey, sessionId: historyId }) : undefined;
      const storedSource = historyId
        ? indexes.runtimeOf(workspacePath, agentKey, historyId) ??
          retained?.session.runtimeId ??
          (expectedParentId ? getProtocol().selectedRuntime?.(adapter.id) : undefined) ?? "acp"
        : undefined;
      const runtimeId = handoff?.runtimeId ??
        (storedSource && historyRuntime(adapter.id, storedSource));
      const protocol =
        handoff || backgroundAdapter || needsSeparateHistoryProvider(runtimeId, adapter.id, retained?.scheduled)
          ? getProtocol()
          : await prepareProtocol(adapter, agentKey);
      if (retained && !isCurrent()) return null;
      const browser = getBrowser();
      const acceptsTools =
        protocol.acceptsSessionTools?.(adapter.id, runtimeId, handoff?.revision) !== false;
      const browserEndpoint =
        browser.isAvailable() &&
        !plugin?.onRefused &&
        acceptsTools
          ? await browserOperation(
              "注册浏览器工具",
              () => browser.createMcpEndpoint(),
              undefined,
              ["AGENT_CONTROL_DISABLED"],
            )
          : null;
      if (retained || browserEndpoint) {
        sessionLogger.info("会话浏览器 MCP 准备完成", {
          workspacePath,
          agentKey,
          agentId: adapter.id,
          runtimeId: runtimeId ?? "acp",
          retained: Boolean(retained),
          historyId: historyId ?? null,
          browserAvailable: browser.isAvailable(),
          acceptsSessionTools: acceptsTools,
          endpointName: browserEndpoint?.name ?? null,
          endpointId: browserEndpoint?.endpointId ?? null,
        });
      }
      const approval = approvalStore.getState();
      const acceptsRequests = () => {
        const target = retained ?? candidate;
        return (
          !!candidate &&
          !switchCandidates.has(candidate) &&
          !!target &&
          !candidate.disposed &&
          !target.disposed &&
          (target.recovering
            ? !target.recoveryControl?.stopped &&
              target.recoveryControl?.replacement === session
            : target.session === session)
        );
      };
      const sessionOptions: RuntimeSessionOptions = {
        ...(expectedParentId && { expectedParentId }),
        diagnosticScope: encodeURIComponent(
          JSON.stringify([agentKey, pathKey(workspacePath)]),
        ),
        mcpServers: browserEndpoint
          ? [
              {
                type: "http",
                name: browserEndpoint.name,
                url: browserEndpoint.url,
                headers: [
                  {
                    name: "Authorization",
                    value: `Bearer ${browserEndpoint.token}`,
                  },
                ],
              },
            ]
          : [],
        ...(browserEndpoint
          ? {
              onSessionReady: async (sessionId: string) => {
                const relatedPaths = retained
                  ? (scopeOverrides.get(retained) ?? requestedScope(retained))
                  : projectScope(workspacePath);
                const localRoots =
                  plugin?.ephemeral || isRemoteProjectPath(workspacePath)
                    ? []
                    : [projectFolderPath(workspacePath), ...relatedPaths];
                const endpoint = await browserOperation(
                  "绑定浏览器工具",
                  () =>
                    browser.bindMcpEndpoint(
                      browserEndpoint.endpointId,
                      sessionId,
                      workspacePath,
                      localRoots,
                    ),
                  sessionId,
                );
                if (!endpoint || isBrowserEndpointDisposed) return;
                sessionLogger.info("会话浏览器 MCP 已绑定", {
                  sessionId,
                  endpointName: browserEndpoint.name,
                  endpointId: browserEndpoint.endpointId,
                  retained: Boolean(retained),
                });
                releaseBrowserApprovals();
                releaseBrowserApprovals = attachBrowserApprovals({
                  browser,
                  sessionId: endpoint.sessionId ?? sessionId,
                  approvalStore: approvalStore.getState(),
                  getApprovalMode: () => plugin?.approvalMode ?? getApprovalMode(),
                  logger: approvalLogger,
                });
              },
              onCapabilitiesReady: async (capabilities) => {
                await browserOperation("配置浏览器工具", () =>
                  browser.setMcpCapabilities(
                    browserEndpoint.endpointId,
                    asRecord(capabilities["promptCapabilities"])?.["image"] ===
                      true,
                  ),
                );
              },

              onCancel: (sessionId: string) =>
                browser.cancelWork(sessionId).then(() => {}),
              onPromptStart: async (sessionId: string) => {
                await browserOperation(
                  "准备浏览器轮次",
                  () => browser.beginWork(sessionId),
                  sessionId,
                );
              },
              onPromptSettled: (sessionId: string) =>
                browser.cancelWork(sessionId).then(() => {}),
            }
          : {}),
        onSessionDisposed: async () => {
          isBrowserEndpointDisposed = true;
          releaseBrowserApprovals();
          if (session) {
            disposedToolSessions.add(session);
            const listeners = toolDisposals.get(session);
            toolDisposals.delete(session);
            await Promise.allSettled(
              Array.from(listeners ?? [], (release) => release()),
            );
          }
          if (browserEndpoint) {
            sessionLogger.info("会话浏览器 MCP 正在吊销", {
              sessionId: session?.sessionId ?? null,
              endpointName: browserEndpoint.name,
              endpointId: browserEndpoint.endpointId,
              retained: Boolean(retained),
            });
            await browser.revokeMcpEndpoint(browserEndpoint.endpointId);
          }
        },
        // 本地会话无需每轮注入浏览器上下文（#752），仅远程项目按需补充远程 MCP 路径映射。
        onPromptContext: !isRemoteProjectPath(workspacePath)
          ? undefined
          : () => {
              const paths = viewStore.getState().relatedProjects?.paths ?? [];
              return Promise.resolve(
                paths.length
                  ? [
                      {
                        type: "text" as const,
                        text:
                          "本会话的远程项目与 MCP 工具对应关系：\n" +
                          [workspacePath, ...paths]
                            .map(
                              (path, index) =>
                                `${index === 0 ? "aaw-remote-project" : `aaw-remote-project-${index + 1}`} → ${parseRemoteProjectPath(path)?.remotePath ?? path}`,
                            )
                            .join("\n") +
                          "\n远端路径的文件和命令操作请使用对应项目的 MCP 工具。",
                      },
                    ]
                  : [],
              );
            },
        project: { id: pathKey(workspacePath), path: workspacePath },
        onElicitation: (form, signal, scopeMethod) => {
          if (plugin?.onRefused) {
            plugin.onRefused();
            return Promise.resolve({ action: "cancel" });
          }
          if (!acceptsRequests()) return Promise.resolve({ action: "cancel" });
          viewStore.getState().sealStreamingItems();
          return forms.offer(
            approvalStore,
            adapter.displayName,
            form,
            signal,
            scopeMethod,
            {
              workspacePath,
              sessionId: form.sessionId ?? candidate?.session.sessionId ?? null,
              activate: () => {
                const target = retained ?? candidate;
                if (target && !target.disposed) {
                  focusRuntime(target);
                  navigation
                    .getState()
                    .openView(projectConversationPageId, workspacePath);
                }
              },
            },
          );
        },
        onConnectionFailure: (reason) => {
          const target = retained ?? candidate;
          if (
            !target ||
            target.disposed ||
            target.recovering ||
            target.session !== session
          )
            return;
          viewStore.setState({ connectionFailure: reason });
        },
        onQuestion: (sessionId, requestId, questions, callerName, signal) => {
          if (plugin?.onRefused) {
            plugin.onRefused();
            return Promise.resolve(null);
          }
          if (!acceptsRequests()) return Promise.resolve(null);
          // agent 已停下等你回答：流式消息落定，「生成中…」不再空挂
          viewStore.getState().sealStreamingItems();
          return approval.offerQuestions({
            sessionId,
            signal,
            requestId,
            questions,
            callerName,
          });
        },
        // 审批请求的默认应答按设置的「审批默认模式」分派：ask 走人工弹窗，
        // auto-allow 按 kind 白名单自动应答（见 permissionPolicy），
        // 白名单落空一律回退弹窗（安全默认，绝不静默取消）
        onPermissionRequest: (sessionId, toolCall, options, request) => {
          if (plugin?.onRefused) {
            plugin.onRefused();
            return Promise.resolve(rejectPermission(options));
          }
          if (!acceptsRequests())
            return Promise.resolve({ outcome: "cancelled" as const });
          const mode = plugin?.approvalMode ?? getApprovalMode();
          const asked = adapter.normalizePermission?.(toolCall) ?? toolCall;
          const call = viewStore
            .getState()
            .items.filter((item) => item.kind === "tool")
            .find(({ toolCallId }) => toolCallId === asked["toolCallId"]);
          if (
            sessionTools.mustRefuseCall(workspacePath, asked, {
              sessionId,
              call,
            })
          )
            return Promise.resolve(rejectPermission(options));
          const isTrusted = sessionTools.isTrustedCall(workspacePath, asked, {
            sessionId,
            call,
          });
          const auto = sessionTools.mustAskCall(workspacePath, asked, {
            sessionId,
            call,
          })
            ? null
            : (resolveAutoPermission(mode, options, toolCall) ??
              (isTrusted ? allowPermissionOnce(options) : null));
          if (auto !== null) {
            logger.info("已自动应答权限请求", {
              mode,
              isTrusted,
              optionId: auto.outcome === "selected" ? auto.optionId : null,
              sessionId,
            });
            return Promise.resolve(auto);
          }
          // 人工审批同因：agent 暂停等决定，流式指示器落定
          viewStore.getState().sealStreamingItems();
          return approval.offerPermission({
            sessionId,
            request,
            toolCall: asked,
            options,
          });
        },
      };
      const session = handoff
        ? await protocol.openCandidate?.(handoff.revision, sessionOptions)
        : runtimeId && protocol.openHistory
        ? await protocol.openHistory(runtimeId, adapter, agentKey, workspaceStore.getState().toolPaths, {
            ...sessionOptions, background: !retained,
          })
        : backgroundAdapter
        ? await protocol.openBackground?.(
            adapter,
            workspaceStore.getState().toolPaths,
            sessionOptions,
          )
        : await resourceDomains(protocol).execution.acquire(agentKey, { ...sessionOptions, background: !retained });
      if (!session) throw new Error("后台 Agent 通道不可用");
      candidate = sessionFactory.create({
        workspacePath,
        ...(resolvedCwd !== workspacePath ? { cwd: resolvedCwd } : {}),
        ...(plugin?.approvalMode ? { approvalMode: plugin.approvalMode } : {}),
        ...((retained?.openTools ?? plugin?.openTools)
          ? { openTools: retained?.openTools ?? plugin?.openTools }
          : {}),
        adapter,
        launch,
        ...(getDeskPilot
          ? {
              beforeUserPromptDispatch: (sessionId: string) =>
                getDeskPilot()?.beginTurn(sessionId) ?? Promise.resolve(),
            }
          : {}),
        agentKey,
        listed: [],
        disposed: false,
        session,
        store: viewStore,
        approval: approvalStore,
        status: statusStore,
        detachViews: () => {},
        disposeActivity: () => {},
        listOnly: true,
        scheduled: backgroundAdapter !== undefined,
      });
      if (handoff) switchCandidates.add(candidate);
      if (retained?.recoveryControl)
        retained.recoveryControl.replacement = session;
      if (runtimeId !== undefined && (session.runtimeId ?? "acp") !== runtimeId)
        throw new Error("会话来源与当前运行方式不一致，请切换回原运行方式后重试");
      if (historyId && storedSource && runtimeId !== storedSource)
        restoredSources.set(session, { id: historyId, source: storedSource });
      const changesHost = getTurnChanges?.();
      if (
        changesHost &&
        !plugin?.ephemeral &&
        !viewStore.getState().turnChanges &&
        !isRemoteProjectPath(workspacePath)
      ) {
        viewStore.setState({
          turnChanges: createProjectTurnChangesSession(
            changesHost,
            viewStore,
            workspacePath,
            agentKey,
            sessionDomains(session).changes.canReadJournal(adapter.journalDiff),
          ),
        });
      }
      await sessionDomains(session).connection.initialize({ timeoutMs: 30_000 });
      // 后台 Agent 也记下能不能分支，供 Supervisor 判断；当前 Agent 的开关只看当前的。
      if (isCurrent()) recordForkSupport(agentKey, session);
      if (retained || handoff) return candidate;

      // 事件桥先挂再 load：loadSession 的历史回放（session/update 通知）
      // 必须被会话视图接住，晚挂会丢整段恢复历史
      const runtime = candidate;
      attachRuntime(runtime);

      if (!backgroundAdapter && isCurrent()) {
        runtime.listed = projectFactory.open(workspacePath).history(agentKey).filter(
          ({ sessionId }) => isProjectSession(workspacePath, agentKey, sessionId),
        );
        backfillSessionList(
          viewStore,
          runtime.listed,
          null,
          runtime,
          (other) =>
            other.agentKey === agentKey &&
            pathKey(other.workspacePath) === pathKey(workspacePath),
        );
      }
      return runtime;
    } catch (error) {
      releaseBrowserApprovals();
      if (candidate) {
        if (retained) {
          candidate.disposed = true;
          approvalStore.getState().suspend();
          try {
            await withDeadline(
              releaseSessionResources(candidate.session),
              5_000,
              "候选进程无法退出",
            );
          } catch (cleanupError) {
            throw new RecoveryCleanupError("候选连接无法清理，停止恢复", {
              cause: cleanupError,
            });
          }
        } else await disposeRuntime(candidate);
      }
      if (backgroundAdapter || handoff) throw error;
      if (isCurrent())
        setListStatus(workspacePath, agentKey, {
          state: "error",
          message: String(error),
        });
      return null;
    }
  }

  function ensureProjectCatalog(
    path: string,
    priority = false,
    prepared?: RuntimeResources,
  ): Promise<readonly SessionInfo[] | null> {
    if (closing || switchingAgent || projectClosures.has(pathKey(path)))
      return Promise.resolve(null);
    const agentKey = activateCatalog();
    if (catalogStore.getState().statusByPath[pathKey(path)] === undefined)
      setListStatus(path, agentKey, { state: "loading" });
    return projectFactory.prepare(
      path,
      agentKey,
      (isCurrent) => queryProjectCatalog(path, agentKey, isCurrent, prepared),
      priority,
    );
  }

  /** Project list discovery is shared; its temporary session is released afterward. */
  async function preloadSessionList(
    path: string,
    retry = false,
  ): Promise<void> {
    if (retry)
      projectFactory.invalidatePreparations(
        (owner, projectPath) =>
          owner !== selectedAgentKey() ||
          pathKey(projectPath) !== pathKey(path),
      );
    await ensureProjectCatalog(path);
  }

  function preloadSessionLists(paths: readonly string[]): void {
    for (const path of paths) void preloadSessionList(path);
  }

  function preloadProject(path: string): Promise<void> {
    const agentKey = selectedAgentKey();
    if (getProtocol().preloadsSessions?.(getAgents().selectedId) === false)
      return preloadSessionList(path);
    return projectFactory.open(path).warmSessions(
      agentKey,
      () => ensureProjectCatalog(path),
      (sessionId) =>
        openRealWorkspace(path, {
          sessionId,
          background: true,
          shouldFocus: () => false,
        }),
      () => !closing && !switchingAgent && agentKey === selectedAgentKey(),
    );
  }

  /** App lifecycle binding: selected Agent + actual project set, not project count. */
  function attachSessionPreloading(): () => void {
    let previousKey = "";
    let previousPaths = new Set<string>();
    const sync = () => {
      if (retired || closing || switchingAgent) return;
      const agentKey = activateCatalog();
      // Initial executable discovery may finish after connection warmup. Replace
      // only an unused pool of the same Agent; active sessions still require the
      // explicit, confirmed switch flow.
      const agentId = getAgents().selectedId;
      const prepared = getProtocol().selection;
      if (
        prepared &&
        prepared.agentKey !== agentKey &&
        prepared.agentId === agentId &&
        [...projectFactory.sessions()].length === 0
      ) {
        void switchRuntimeAgent(agentId).catch((error: unknown) =>
          logger.warn("启动配置更新后的连接准备失败", {
            reason: String(error),
          }),
        );
        return;
      }
      {
        const adapter = currentAdapter();
        if (adapter)
          void prepareProtocol(adapter, agentKey).catch((error: unknown) =>
            logger.warn("ACP 连接预热失败", { reason: String(error) }),
          );
      }
      const changedAgent = previousKey !== "" && previousKey !== agentKey;
      const oldPaths = previousPaths;
      previousKey = agentKey;
      const workspace = workspaceStore.getState();
      const paths = projectFactory.preloadPaths(knownWorkspacePaths(workspace));
      previousPaths = new Set(paths.map(pathKey));
      if (changedAgent) rebindDraftAgent(agentKey);
      const keys = new Set(paths.map((path) => connectionKey(agentKey, path)));
      projectFactory.invalidatePreparations((owner, path) =>
        keys.has(connectionKey(owner, path)),
      );
      for (const path of paths)
        if (changedAgent || !oldPaths.has(pathKey(path))) {
          void preloadProject(path).catch((error: unknown) =>
            logger.warn("项目预热失败", { path, reason: String(error) }),
          );
        }
    };
    sync();
    const stopSelection = getAgents().subscribeLaunchConfiguration(sync);
    const stopWorkspace = workspaceStore.subscribe((state, previous) => {
      if (state.projectFolders !== previous.projectFolders) {
        for (const path of knownWorkspacePaths(state)) {
          const key = pathKey(path);
          const newCount = state.projectFolders?.[key]?.relatedPaths.length ?? 0;
          const oldCount = previous.projectFolders?.[key]?.relatedPaths.length ?? 0;
          if ((newCount === 0) === (oldCount === 0) ||
              catalogStore.getState().statusByPath[key]?.state !== "ready") continue;
          const agentKey = selectedAgentKey();
          const catalog = catalogStore.getState();
          const entries = catalog.sessionsByPath[path] ?? [];
          publishCatalog(
            { workspacePath: path, agentKey },
            entries.filter(({ id }) => isProjectSession(path, agentKey, id)),
          );
          void preloadSessionList(path, true);
        }
        for (const runtime of projectFactory.sessions()) {
          const path = pathKey(runtime.workspacePath);
          if (
            !sameRelatedPaths(
              state.projectFolders?.[path]?.relatedPaths ?? [],
              previous.projectFolders?.[path]?.relatedPaths ?? [],
            )
          ) {
            primaryOnlyScopes.delete(runtime);
            updateProjectScope(runtime);
          }
        }
      }
      if (previous.activePath && state.activePath === null) {
        const key = connectionKey(selectedAgentKey(), previous.activePath);
        projectFactory.invalidatePreparations(
          (owner, path) => connectionKey(owner, path) !== key,
        );
        unfocusRealRuntime();
      }
      sync();
    });
    return () => {
      stopSelection();
      stopWorkspace();
    };
  }

  async function switchRealSession(
    sessionId: string,
    workspacePath?: string,
  ): Promise<boolean> {
    const runtime = activeRuntime;
    const path = workspacePath ?? runtime?.workspacePath;
    if (!path) return true;
    if (
      runtime?.session.sessionId === sessionId &&
      matchesSessionSource(runtime, sessionId) &&
      runtime.agentKey === selectedAgentKey() &&
      pathKey(runtime.workspacePath) === pathKey(path)
    )
      return true;
    const id = await openRealWorkspace(path, { sessionId });
    return id !== null;
  }

  /** 显式退出时才关闭所有会话，切换入口不得调用。
   *
   * force（忙路径确认丢弃）时全部连接直杀；三段（待命池 / 在途打开 /
   * 已开会话）本互不依赖，并行收口——串行会把各段延迟相加，而每棵 agent
   * 进程树的自然退出就要秒级（实测 chrys 0.6-4s）。 */
  function closeRealRuntime(options: { force?: boolean } = {}): Promise<void> {
    if (closeTask) return closeTask;
    closing = true;
    resumeSwitch?.();
    for (const timer of recoveryTimers) clearTimeout(timer);
    recoveryTimers.clear();
    exitForce = options.force === true;
    const startedAt = performance.now();
    const protocol = getProtocol();
    closeTask = (async () => {
      try {
        const errors: unknown[] = [];
        // Force exit starts connection termination immediately, even during target warmup.
        const stoppingPool = exitForce
          ? protocol?.close({ force: true }).catch((error: unknown) => {
              errors.push(error);
            })
          : undefined;
        await agentSwitchQueue;
        await stoppingPool;
        const all = [...projectFactory.sessions()];
        activeRuntime = null;
        const results = await Promise.allSettled([
          projectFactory.closePreparations(),
          openQueue.catch(() => {}),
          ...projectFactory
            .list()
            .map((project) =>
              projectFactory.close(project.workspacePath, disposeRuntime),
            ),
        ]);
        for (const result of results)
          if (result.status === "rejected") errors.push(result.reason);
        await protocol?.close().catch((error: unknown) => {
          errors.push(error);
        });
        projectFactory.invalidateWarmups(() => false);
        unfocusRealRuntime();
        activity.getState().reset();
        directory.resetCatalog();
        logger.info("运行时收口完成", {
          ms: Math.round(performance.now() - startedAt),
          mode: exitForce ? "force" : "graceful",
          sessions: all.length,
        });
        if (errors.length)
          throw new AggregateError(errors, "Runtime cleanup failed");
      } finally {
        closing = false;
        closeTask = null;
        exitForce = false;
      }
    })();
    return closeTask;
  }

  /** openRealWorkspace 的结果：sessionId 为 null 且 draft 为 true 表示
   *  草稿态（连接就绪、会话待首条消息创建）；整体为 null 表示连接失败。 */
  function openRealWorkspace(
    workspacePath: string,
    options: OpenSessionOptions = {},
  ): Promise<RealWorkspaceOpenResult | null> {
    if (
      retired ||
      closing ||
      switchingAgent ||
      projectClosures.has(pathKey(workspacePath))
    )
      return Promise.resolve(null);
    if (
      options.sessionId &&
      indexes.deletions.blocked({
        workspacePath,
        agentKey: selectedAgentKey(),
        sessionId: options.sessionId,
      })
    )
      return Promise.reject(new Error("此会话正在删除或已删除"));
    if (options.listOnly)
      return preloadSessionList(workspacePath).then(() => null);
    const historyKey =
      options.sessionId && !options.forceNew
        ? JSON.stringify([
            selectedAgentKey(),
            pathKey(workspacePath),
            options.sessionId,
          ])
        : undefined;
    if (historyKey && !options.background) {
      const pending = openingRuntimes.get(historyKey);
      if (pending) promoteUserRuntime(pending);
    }
    const takeover =
      !!historyKey && !options.background && backgroundOpening.has(historyKey);
    const takeoverRevision = focusRevision;
    return sessionFactory
      .open(historyKey, () => {
        if (historyKey && options.background) backgroundOpening.add(historyKey);
        return openWorkspaceRequest(workspacePath, options).finally(() => {
          if (historyKey) backgroundOpening.delete(historyKey);
        });
      })
      .then((result) => {
        if (
          result &&
          takeover &&
          options.sessionId &&
          (options.shouldFocus
            ? options.shouldFocus()
            : takeoverRevision === focusRevision)
        ) {
          const runtime = findSessionRuntime(
            workspacePath,
            selectedAgentKey(),
            options.sessionId,
          );
          if (runtime) {
            focusRuntime(runtime);
          }
        }
        return result;
      });
  }

  function openWorkspaceRequest(
    workspacePath: string,
    options: Parameters<typeof openRealWorkspace>[1] = {},
  ): Promise<RealWorkspaceOpenResult | null> {
    const operationId = crypto.randomUUID();
    const started = performance.now();
    const operationLog = sessionLogger.child({
      operationId,
      workspacePath,
      sessionId: options.sessionId,
    });
    operationLog.info("打开会话开始", {
      stage: "start",
      forceNew: options.forceNew === true,
    });
    const previous = openQueue;
    const task = Promise.resolve()
      .then(() =>
        closing || switchingAgent
          ? null
          : openWorkspaceNow(workspacePath, options),
      )
      .then((opened) =>
        opened === null
          ? null
          : { sessionId: opened.sessionId, draft: opened.sessionId === null },
      );
    openQueue = Promise.all([previous, task]).catch(() => {});
    return task.then(
      (result) => {
        operationLog[result === null ? "warn" : "info"]("打开会话结束", {
          stage: result === null ? "cancelled-or-failed" : "success",
          durationMs: Math.round(performance.now() - started),
        });
        return result;
      },
      (error: unknown) => {
        operationLog.error("打开会话失败", {
          stage: "error",
          durationMs: Math.round(performance.now() - started),
          error: String(error),
        });
        throw error;
      },
    );
  }

  function closeProjectRuntime(workspacePath: string): Promise<void> {
    const key = pathKey(workspacePath);
    const existing = projectClosures.get(key);
    if (existing) return existing;
    const task = Promise.resolve()
      .then(async () => {
        await openQueue.catch(() => {});
        projectFactory.invalidatePreparations(
          (owner, path) =>
            connectionKey(owner, path) !==
            connectionKey(selectedAgentKey(), workspacePath),
        );
        if (activeRuntime && pathKey(activeRuntime.workspacePath) === key)
          unfocusRealRuntime();
        await projectFactory.close(workspacePath, disposeRuntime);
      })
      .finally(() => {
        if (projectClosures.get(key) === task) projectClosures.delete(key);
      });
    projectClosures.set(key, task);
    return task;
  }

  function findSessionRuntime(
    workspacePath: string,
    agentKey: string,
    sessionId: string | null,
  ): SessionRuntime | undefined {
    return [...projectFactory.sessions()].find(
      (runtime) =>
        !runtime.disposed &&
        pathKey(runtime.workspacePath) === pathKey(workspacePath) &&
        runtime.agentKey === agentKey &&
        (sessionId === null || matchesSessionSource(runtime, sessionId)) &&
        (runtime.session.sessionId ??
          runtime.store.getState().activeSessionId) === sessionId,
    );
  }

  function deleteArchivedSession(
    target: DeleteSessionTarget,
    cleanup: () => Promise<void>,
    hasNativeDirectory = false,
  ): Promise<void> {
    if (!isProjectSession(target.workspacePath, target.agentKey, target.sessionId))
      return Promise.reject(new Error("该会话属于其他项目"));
    const source =
      indexes.runtimeOf(
        target.workspacePath,
        target.agentKey,
        target.sessionId,
      ) ?? "acp";
    const ownerId = sessionAgentId(target.agentKey) ?? "";
    if (!(
      getProtocol().canDeleteHistory?.(ownerId, source) ??
      (source === "acp" && historyRuntime(ownerId, source) === source)
    ))
      return Promise.reject(
        new Error("当前会话来源不支持彻底删除，已保留归档"),
      );
    return indexes.deletions.run(target, async () => {
      const started = performance.now();
      let sourceMs = 0;
      const previous =
        indexes.deletions.store.getState().entries[deletionKey(target)];
      if (previous?.phase === "done") return;
      if (retired || closing) throw new Error("会话服务正在关闭");
      const archivedKey = sessionArchiveKey(
        target.workspacePath,
        target.sessionId,
        target.agentKey,
      );
      if (
        !indexes.archive.getState().archivedSessions.has(archivedKey) &&
        !previous
      )
        throw new Error("只支持删除已归档会话");
      if (
        !getAgents().canDeleteSession?.(target.agentKey) ||
        !getAgents().deleteSession
      )
        throw new Error("此 Agent 或宿主不支持彻底删除会话");
      if (
        directory.isExternal(target) ||
        indexes.groups.snapshot
          .getState()
          .byPath[pathKey(target.workspacePath)]?.some((group) =>
            group.members.some(
              (member) => member.sessionId === target.sessionId,
            ),
          )
      )
        throw new Error("此会话仍由自动任务或工作流拥有，请先在对应任务中处理");
      const matching = [...projectFactory.sessions()].filter(
        (runtime) =>
          pathKey(runtime.workspacePath) === pathKey(target.workspacePath) &&
          (runtime.session.sessionId ??
            runtime.store.getState().activeSessionId) === target.sessionId &&
          runtime.adapter.id === sessionAgentId(target.agentKey),
      );
      if (
        matching.some((runtime) => {
          const state = runtime.store.getState();
          return (
            runtime.recovering ||
            (!state.agentCrashed &&
              (state.isConnecting || state.isAgentRunning)) ||
            state.queuedPrompts.length ||
            runtime.approval.getState().pending.some((item) => !item.stale) ||
            forms.store
              .getState()
              .pending.some(
                (form) => form.owner === runtime.approval && !form.stale,
              )
          );
        })
      )
        throw new Error("会话仍有运行任务、恢复过程或待处理消息，请处理后重试");
      if (
        loadingSession?.sessionId === target.sessionId &&
        pathKey(loadingSession.workspacePath) === pathKey(target.workspacePath)
      )
        throw new Error("会话正在打开，请稍后重试");
      let phase: "local" | "source" = previous?.phase === "local" ? "local" : "source";
      const previousFlags = matching.map((runtime) => ({
        runtime,
        operationsBlocked: runtime.store.getState().operationsBlocked,
        queuePaused: runtime.store.getState().queuePaused,
      }));
      for (const runtime of matching)
        runtime.store.setState({ operationsBlocked: true, queuePaused: true });
      try {
        await indexes.deletions.save({ ...target, phase });
      } catch (error) {
        for (const { runtime, ...flags } of previousFlags)
          runtime.store.setState(flags);
        throw error;
      }
      try {
        for (const runtime of [...projectFactory.sessions()].filter(
          (runtime) =>
            runtime.adapter.id === sessionAgentId(target.agentKey) &&
            pathKey(runtime.workspacePath) === pathKey(target.workspacePath) &&
            (runtime.session.sessionId ??
              runtime.store.getState().activeSessionId) === target.sessionId,
        ))
          await closeSessionRuntime(
            runtime.workspacePath,
            runtime.agentKey,
            target.sessionId,
          );
        if (phase !== "local") {
          const sourceStarted = performance.now();
          const protocol=getProtocol();
          if(protocol.selectedRuntime?.(ownerId)==="sdk"){
            const adapter=getAgents().resolve(ownerId);
            if(!adapter||!protocol.deleteHistory||isRemoteProjectPath(target.workspacePath))throw new Error("当前运行方式无法核实原生会话删除");
            await protocol.deleteHistory(adapter,{
              project:target.workspacePath,
              directory:indexes.workingDirectory(target.workspacePath,target.agentKey,target.sessionId)??projectFolderPath(target.workspacePath),
              roots:projectScope(target.workspacePath),
              sessionId:target.sessionId,
            });
          }else{
            await getAgents().deleteSession!(
              target.agentKey,
              projectFolderPath(target.workspacePath),
              target.sessionId,
            );
          }
          sourceMs = Math.round(performance.now() - sourceStarted);
          phase = "local";
          await indexes.deletions.save({ ...target, phase });
        }
        const localStarted = performance.now();
        if (!hasNativeDirectory) {
          await getTurnChanges?.()?.request({
            action: "clear",
            workspacePath: target.workspacePath,
            cwd:
              indexes.workingDirectory(
                target.workspacePath,
                target.agentKey,
                target.sessionId,
              ) ?? projectFolderPath(target.workspacePath),
            agentKey: target.agentKey,
            sessionId: target.sessionId,
          });
        }
        const browser = getBrowser();
        if (browser.isAvailable()) {
          const owners = (await browser.dataCatalog()).filter(
            (entry) => entry.sessionId === target.sessionId,
          );
          if (
            owners.length > 0 &&
            owners.every((entry) => pathKey(entry.workspaceId) === pathKey(target.workspacePath))
          ) {
            await browser.clearSessionData(target.sessionId);
          }
          if (!hasNativeDirectory) {
            await browser.forgetRestore({
              workspaceId: target.workspacePath,
              sessionId: target.sessionId,
            });
          }
        }
        await cleanup();
        const localMs = Math.round(performance.now() - localStarted);
        const agent = sessionAgentId(target.agentKey);
        if (agent !== null)
          await deleteContextUsage({
            workspace: target.workspacePath,
            agent,
            session: target.sessionId,
          });
        // 清理全部缓存副本；后续发布的列表由持久化删除记录过滤。
        directory.excludeSessions([target]);
        for (const runtime of projectFactory.sessions()) {
          if (
            runtime.adapter.id === sessionAgentId(target.agentKey) &&
            pathKey(runtime.workspacePath) === pathKey(target.workspacePath)
          )
            runtime.listed = runtime.listed.filter(
              (item) => item.sessionId !== target.sessionId,
            );
          const byPath = runtime.store.getState().sessionsByPath;
          runtime.store.setState({
            sessionsByPath: Object.fromEntries(
              Object.entries(byPath).map(([path, entries]) => [
                path,
                sameSessionAgent(runtime.agentKey, target.agentKey) &&
                pathKey(path) === pathKey(target.workspacePath)
                  ? entries.filter((item) => item.id !== target.sessionId)
                  : entries,
              ]),
            ),
          });
        }
        await indexes.forgetArchived(target);
        await indexes.forks.forget(target);
        indexes.forgetSessionMetadata(target);
        await indexes.deletions.save({ ...target, phase: "done" });
        sessionLogger.info("归档会话删除完成", {
          sourceMs,
          localMs,
          durationMs: Math.round(performance.now() - started),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await indexes.deletions.save({ ...target, phase, error: message });
        throw error;
      }
    });
  }

  function closeSessionRuntime(
    workspacePath: string,
    agentKey: string,
    sessionId: string | null,
  ): Promise<void> {
    const runtime = findSessionRuntime(workspacePath, agentKey, sessionId);
    if (!runtime) return Promise.resolve();
    if (runtime === activeRuntime) unfocusRealRuntime();
    return disposeRuntime(runtime);
  }

  function boundBackgroundAgent(workspacePath: string, agentId: string, isEphemeral = false) {
    const workspace = workspaceStore.getState();
    const agents = getAgents();
    const adapter = agents.resolve(agentId);
    if (
      retired ||
      closing ||
      !adapter ||
      !(isEphemeral && isAbsolutePath(workspacePath) && !isRemoteProjectPath(workspacePath)) &&
        // 插件登记的私有工作区不在项目列表里，一样可以指定 Agent。
        !isPrivateWorkspace(workspace, workspacePath) &&
        !knownWorkspacePaths(workspace).some(
          (path) => pathKey(path) === pathKey(workspacePath),
        )
    )
      throw new Error("任务绑定的项目或 Agent 不可用");
    return {
      adapter,
      workspace,
      agentKey: agents.selectionKey(workspace.toolPaths, agentId),
    };
  }

  const pendingModelProbes = new WeakMap<SessionPort, Promise<void>>();

  const pendingForks = new Set<string>();
  const uncertainForks = new Set<string>();
  async function reviewFork(target: SessionTarget, childId?: string) {
    const { workspacePath, agentKey, sessionId } = target;
    if (!sessionId || retired || closing || switchingAgent || agentKey !== selectedAgentKey() ||
      !isProjectSession(workspacePath, agentKey, sessionId) ||
      pendingForks.has(JSON.stringify([agentKey, pathKey(workspacePath), sessionId])))
      throw new Error("原聊天已切换或仍在等待分支回执，请稍后重试。");
    const source = { ...target, sessionId };
    const pending = indexes.forks.pending(source);
    if (pending?.id) throw new SessionForkCreatedError("分支已创建，请直接打开已登记的分支。");
    if (childId) {
      const child = { ...target, sessionId: childId };
      if (!indexes.forks.isOpenedChild(child) || indexes.forks.parent(child) !== sessionId ||
        !isProjectSession(workspacePath, agentKey, childId) ||
        indexes.deletions.blocked(child) || directory.isExternal(child) ||
        !indexes.runtimeOf(workspacePath, agentKey, childId))
        throw new Error("请先打开候选会话，核对历史后再确认。");
      await indexes.forks.confirm(source, childId);
    } else if (pending) await indexes.forks.clear(source);
    directory.refreshVisibility();
    syncForegroundCatalog(agentKey);
  }

  async function forkSession(
    target: SessionTarget,
    title: string,
    replyId?: string,
    onStage?: (stage: SessionForkStage) => void,
    /** 插件发起：按原会话的 Agent 在后台分，标题照用。 */
    background?: { readonly adapter: AgentAdapter; readonly cwd?: string },
  ): Promise<string> {
    onStage?.("check");
    const { workspacePath, agentKey, sessionId } = target;
    const switchRevision = agentSwitchRevision;
    const current = () =>
      !retired &&
      !closing &&
      !switchingAgent &&
      switchRevision === agentSwitchRevision &&
      !projectClosures.has(pathKey(workspacePath)) &&
      (background !== undefined || agentKey === selectedAgentKey());
    if (
      !sessionId ||
      !current() ||
      !isProjectSession(workspacePath, agentKey, sessionId, background?.cwd) ||
      indexes.deletions.blocked({ ...target, sessionId })
    )
      throw new Error("原聊天已不可用");
    const sourceId = sessionId;
    const sourceTarget = { workspacePath, agentKey, sessionId: sourceId };
    let inheritedItems: readonly SessionItem[] | undefined;
    const checkSource = (captureHistory = false) => {
      if (!current()) throw new Error("原聊天已不可用");
      const source = findSessionRuntime(workspacePath, agentKey, sourceId);
      const state = source?.store.getState();
      if (
        source?.recovering ||
        state?.isAgentRunning ||
        state?.isAwaitingUser ||
        source?.approval.getState().pending.some((item) => !item.stale) ||
        (source &&
          forms.store
            .getState()
            .pending.some(
              (item) => item.owner === source.approval && !item.stale,
            ))
      )
        throw new Error("请等原聊天的当前回合和审批结束后再分支");
      if (replyId === undefined) {
        if (captureHistory) inheritedItems = state?.items;
        return undefined;
      }
      const reply = state?.items.find((item) => item.id === replyId);
      const point =
        state && reply?.kind === "assistant"
          ? replyForkPoint(state, reply)
          : undefined;
      if (point === undefined || !state || !reply)
        throw new Error("当前回复已无法作为分支位置，请重新选择");
      if (captureHistory)
        inheritedItems = state.items.slice(0, state.items.indexOf(reply) + 1);
      return point ?? undefined;
    };
    const key = JSON.stringify([agentKey, pathKey(workspacePath), sourceId]);
    const pending = new SessionForkPendingError(
      "分支仍在等待 Agent 确认。创建成功后会出现在原项目的会话列表中。",
    );
    if (pendingForks.has(key)) throw pending;
    const outstanding = indexes.forks.pending(sourceTarget);
    if (outstanding?.id)
      throw new SessionForkCreatedError("分支已创建，请从原聊天下的分支入口重新打开。");
    if (outstanding)
      throw new SessionForkPendingError("上一次分支结果未知，请先在原聊天下核对候选会话。");
    if (uncertainForks.has(key))
      throw new SessionForkPendingError(
        "上一次分支结果未知。请先刷新项目会话列表检查结果。",
      );
    const initialCursor = checkSource();
    pendingForks.add(key);
    return withDeadline(runFork(), SESSION_FORK_WAIT_MS, pending);

    async function runFork(): Promise<string> {
      let runtime: SessionRuntime | null = null;
      let tools: SessionToolsResolution | undefined;
      let hasDispatched = false;
      let hasRecord = false;
      let createdId: string | undefined;
      let registeredFork: SessionSummary | undefined;
      const forkTitle = background
        ? title.trim()
        : `${title.trim() || "新聊天"}（分支）`;
      try {
        onStage?.("prepare");
        runtime = await prepareRuntime(
          workspacePath,
          agentKey,
          current,
          undefined,
          background && agentKey !== selectedAgentKey()
            ? background.adapter
            : undefined,
          {
            cwd:
              background?.cwd ??
              sessionWorkingDirectory(workspacePath, agentKey, sourceId),
            historyId: sourceId,
          },
        );
        if (!runtime && background) {
          const status =
            catalogStore.getState().statusByPath[pathKey(workspacePath)];
          throw new Error(
            status?.state === "error" ? status.message : "无法建立 Agent 连接",
          );
        }
        if (!runtime || !sessionDomains(runtime.session).session.canFork)
          throw new Error("当前 Agent 不支持会话分支");
        const child = runtime;
        const canLoad =
          sessionDomains(child.session).session.canLoad;
        tools = await toolsFor(child, null);
        const cursorId = checkSource();
        if (initialCursor !== cursorId) throw new Error("分支位置已变化，请重新选择回复");
        onStage?.("fork");
        if (sessionDomains(child.session).session.canReviewForks) {
          // 在可能产生写入之前确认待核对记录已持久化，重启不能再次派发同一请求。
          await indexes.forks.begin(sourceTarget);
          hasRecord = true;
        }
        const knownChildren = indexes.forks.discoveredIds(sourceTarget);
        const recordCreated = async (id: string) => {
          if (!id || id === sourceId || knownChildren.has(id) ||
            findSessionRuntime(workspacePath, agentKey, id) ||
            indexes.runtimeOf(workspacePath, agentKey, id) !== undefined ||
            !isProjectSession(
              workspacePath,
              agentKey,
              id,
              // 只有外部会话要核对目录；AAW 自己的会话可以在项目目录以外（如工作树）工作。
              background?.cwd && (child.cwd ?? background.cwd),
            ) ||
            indexes.deletions.blocked({ ...sourceTarget, sessionId: id }) ||
            directory.isExternal({ ...sourceTarget, sessionId: id }) ||
            projectFactory.open(workspacePath).history(agentKey).some((entry) => entry.sessionId === id))
            throw new Error("Agent 返回了已有或不属于当前项目的会话 ID");
          createdId = id;
          if (hasRecord) await indexes.forks.created(sourceTarget, id);
        };
        const { sessionId: forkId } = await sessionDomains(runtime.session).session.fork(
          sourceId,
          child.cwd ?? workspacePath,
          {
            cursorId,
            ...(hasRecord && { onForkCreated: recordCreated }),
            mcpServers: tools.servers,
            additionalDirectories: tools.additionalDirectories,
            beforeDispatch: () => {
              if (checkSource(!canLoad) !== cursorId)
                throw new Error("分支位置已变化，请重新选择回复");
              hasDispatched = true;
            },
          },
        );
        if (!createdId) await recordCreated(forkId);
        if (createdId !== forkId) throw new Error("分支回执不一致");
        onStage?.("load");
        child.listOnly = false;
        if (background) child.pluginOpened = true;
        await indexes.claimSessionProject(
          workspacePath,
          agentKey,
          forkId,
          child.cwd,
          child.session.runtimeId ?? "acp",
        );
        await activateRuntimeStore(child,forkId);
        registeredFork = {
          id: forkId,
          title: forkTitle,
          updatedAt: new Date().toISOString(),
        };
        await setManualTitle(forkId, forkTitle, agentKey, workspacePath);
        if (!current()) throw new Error("原聊天已不可用，分支已保存");
        projectFactory.addSession(child);
        const imageScope = JSON.stringify([
          agentKey,
          `${pathKey(workspacePath)}#${sourceId}`,
        ]);
        if (canLoad) {
          await sessionFactory.load(child, forkId, { imageScope, tools });
        } else {
          await tools.establish(forkId);
          if (inheritedItems === undefined) {
            await sessionFactory.restorePreview(child, sourceId);
            inheritedItems = child.store.getState().items;
          }
          const images = await messageImages.read(imageScope).catch(() => []);
          const restored = restoreMessageImages(inheritedItems, images, {
            isFork: true,
            matchesImageReplaySuffix: child.adapter.matchesImageReplaySuffix,
          });
          await messageImages.save(
            JSON.stringify([agentKey, `${pathKey(workspacePath)}#${forkId}`]),
            restored,
          );
          child.store.getState().restoreItems(restored, true);
          child.store.setState({ performanceTotals: undefined });
        }
        await completeSessionIdentity(child, forkId, {
          restored: true,
          publish: () =>
            backfillSessionList(
              child.store,
              projectFactory.open(workspacePath).history(agentKey),
              forkId,
              child,
              (other) =>
                other.agentKey === agentKey &&
                pathKey(other.workspacePath) === pathKey(workspacePath),
            ),
        });
        if (hasRecord) await indexes.forks.confirm(sourceTarget, forkId);
        return forkId;
      } catch (error) {
        await tools?.dispose?.().catch(() => undefined);
        if (runtime) await disposeRuntime(runtime).catch(() => undefined);
        if (createdId) {
          if (registeredFork && current()) {
            const existing =
              catalogStore.getState().sessionsByPath[workspacePath] ?? [];
            publishCatalog({ workspacePath, agentKey }, [
              registeredFork,
              ...existing.filter((entry) => entry.id !== createdId),
            ]);
          }
          if (background) {
            sessionLogger.warn("分支已创建，但没能载入", {
              workspacePath,
              sessionId: createdId,
              reason: describeUnknownError(error),
            });
            return createdId;
          }
          throw new SessionForkCreatedError(
            `分支已创建，请从原项目的会话列表重新打开。 ${describeUnknownError(error)}`,
          );
        }
        const isRejected =
          error instanceof SessionError &&
          (error.kind === "unsupported" || error.kind === "rejected" || error.kind === "not_sent");
        if (hasDispatched && !isRejected) {
          if (hasRecord) {
            if (current()) void preloadSessionList(workspacePath, true);
            throw new SessionForkPendingError(
              "分支结果未知，请在原聊天下核对候选会话。未自动重发。",
              { cause: error },
            );
          }
          uncertainForks.add(key);
          throw new SessionForkPendingError(
            "分支结果未知，请先刷新项目会话列表检查结果。",
            { cause: error },
          );
        }
        if (hasRecord) await indexes.forks.clear(sourceTarget);
        throw error;
      } finally {
        pendingForks.delete(key);
        if (hasRecord && current()) {
          directory.refreshVisibility();
          syncForegroundCatalog(agentKey);
        }
      }
    }
  }

  /** 插件分出会话：等原会话这一轮结束，在后台用它自己的 Agent 分，不切换前台。 */
  async function forkPluginSession({
    workspacePath,
    agentId,
    sessionId,
    cwd,
    title,
    isWanted = () => true,
  }: PluginForkOptions): Promise<SessionTarget> {
    const { adapter, agentKey } = boundBackgroundAgent(workspacePath, agentId);
    const source = findSessionRuntime(workspacePath, agentKey, sessionId);
    if (source) await whenIdle(source);
    if (!isWanted()) throw new Error("已取消");
    const target = { workspacePath, agentKey, sessionId };
    return {
      ...target,
      sessionId: await forkSession(target, title, undefined, undefined, {
        adapter,
        ...(cwd ? { cwd } : {}),
      }),
    };
  }

  /** Agent 自己守得住的只读模式；没有就不分副本去问，免得改到项目里的文件。 */
  const readOnlyModes: readonly string[] = ["plan", "read-only"];

  /** 开了只读的会话，和开之前用的模式。有的 Agent 换了模式不回报，自己记着。 */
  const modesBefore = new WeakMap<SessionPort, string | undefined>();
  /** 开上或关掉 Agent 自己的只读模式；它没有这种模式、会话没开着时返回 false。 */
  async function setSessionReadOnly(
    { workspacePath, agentKey, sessionId }: SessionTarget,
    isReadOnly: boolean,
  ): Promise<boolean> {
    const session = findSessionRuntime(
      workspacePath,
      agentKey,
      sessionId,
    )?.session;
    const { availableModes = [], currentModeId } = session?.modes ?? {};
    const readOnly = readOnlyModes.find((mode) =>
      availableModes.some(({ id }) => id === mode),
    );
    if (!session || !readOnly) return false;
    const isOn = modesBefore.has(session) || currentModeId === readOnly;
    if (isReadOnly === isOn) return true;
    const next = isReadOnly
      ? readOnly
      : (modesBefore.get(session) ??
        availableModes.find(({ id }) => !readOnlyModes.includes(id))?.id);
    if (!next) return false;
    await sessionDomains(session).model.setMode(next, { timeoutMs: 10_000 });
    if (isReadOnly) modesBefore.set(session, currentModeId);
    else modesBefore.delete(session);
    return true;
  }

  /** 副本里只放行读取类的工具；种类不明的也不放行。 */
  const copyToolKinds: ReadonlySet<string> = new Set([
    "read",
    "search",
    "fetch",
    "think",
  ]);

  /** 向会话的临时只读副本提问（见 SessionCopyQuestion）。 */
  async function askSessionCopy({
    workspacePath,
    agentId,
    sessionId,
    cwd,
    text,
    signal,
    onCopied,
    onDeleted,
  }: SessionCopyQuestion): Promise<string> {
    const { adapter, agentKey } = boundBackgroundAgent(workspacePath, agentId);
    const current = () =>
      !retired &&
      !closing &&
      !signal.aborted &&
      !projectClosures.has(pathKey(workspacePath));
    const check = () => {
      if (!current()) throw new Error("已停止提问");
      if (
        findSessionRuntime(workspacePath, agentKey, sessionId)?.store.getState()
          .isAgentRunning
      )
        throw new Error("原会话正在运行");
    };
    check();
    if (
      !isProjectSession(workspacePath, agentKey, sessionId, cwd) ||
      indexes.deletions.blocked({ workspacePath, agentKey, sessionId })
    )
      throw new Error("原会话已不可用");
    const answering = answer();
    // 提前停下后，副本仍在后台关完。
    void answering.catch(() => undefined);
    return new Promise((resolve, reject) => {
      const stop = () => reject(new Error("已停止提问"));
      signal.addEventListener("abort", stop, { once: true });
      answering
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", stop));
    });

    async function answer(): Promise<string> {
      let refused = false;
      let port: SessionPort | undefined;
        const refuse = () => {
        refused = true;
        if (port) sessionDomains(port).conversation.cancel();
      };
      const runtime = await prepareRuntime(
        workspacePath,
        agentKey,
        current,
        undefined,
        agentKey === selectedAgentKey() ? undefined : adapter,
        {
          cwd: cwd ?? sessionWorkingDirectory(workspacePath, agentKey, sessionId),
          ephemeral: true,
          onRefused: refuse,
        },
      );
      if (!runtime) throw new Error("无法建立 Agent 连接");
      // 不标未读，也不让项目看起来有会话在跑。
      runtime.ephemeral = true;
      let copy: (SessionTarget & { sessionId: string }) | undefined;
      const cancel = () => {
        if (port) sessionDomains(port).conversation.cancel();
      };
      try {
        const { session } = runtime;
        const domains = sessionDomains(session);
        if (!domains.session.canFork)
          throw new Error("当前 Agent 不支持会话分支");
        const forked = await domains.session.fork(
          sessionId,
          runtime.cwd ?? workspacePath,
          { beforeDispatch: check, ephemeral: true },
        );
        copy = { workspacePath, agentKey, sessionId: forked.sessionId };
        directory.excludeSessions([copy], true);
        onCopied?.(copy);
        if (!current()) throw new Error("已停止提问");
        // 先切到 Agent 自己的只读模式：自动放行的改动在事件到达前就可能落盘，事后拦不住。
        const readOnly = readOnlyModes.find((mode) =>
          session.modes?.availableModes.some(({ id }) => id === mode),
        );
        if (!readOnly) throw new Error("当前 Agent 没有只读模式，不能向副本提问");
        await domains.model
          .setMode(readOnly, { timeoutMs: 10_000 })
          .catch((error: unknown) => {
            throw new Error("没能切到只读模式，不能向副本提问", {
              cause: error,
            });
          });
        let reply = "";
        const stopEvents = domains.conversation.subscribe((event) => {
          if (event.type === "agent_message_chunk") reply += event.text;
          else if (event.type === "tool_call") {
            // 查完再说的才是回答。
            reply = "";
            if (!copyToolKinds.has(event.kind ?? "other")) refuse();
          } else if (
            event.type === "tool_call_update" &&
            event.kind &&
            !copyToolKinds.has(event.kind)
          )
            refuse();
        });
        port = session;
        signal.addEventListener("abort", cancel, { once: true });
        try {
          if (!current()) throw new Error("已停止提问");
          const { stopReason } = await domains.conversation.send(text);
          if (refused) throw new Error("副本想要改动或运行命令，已停止");
          if (stopReason !== "end_turn") throw new Error("副本没有答完");
        } catch (error) {
          if (refused)
            throw new Error("副本想要改动或运行命令，已停止", { cause: error });
          throw error;
        } finally {
          stopEvents();
        }
        if (!reply.trim()) throw new Error("副本没有回答");
        return reply.trim();
      } finally {
        signal.removeEventListener("abort", cancel);
        await disposeRuntime(runtime).catch(() => undefined);
        if (copy)
          activity.getState().forget(workspacePath, copy.sessionId, agentKey);
        if (copy && getAgents().canDeleteSession?.(agentKey))
          await getAgents()
            .deleteSession?.(
              agentKey,
              projectFolderPath(workspacePath),
              copy.sessionId,
            )
            .then(
              () => onDeleted?.(copy!),
              (error: unknown) =>
                sessionLogger.warn("提问用的副本没能删除", {
                  workspacePath,
                  reason: describeUnknownError(error),
                }),
            );
      }
    }
  }

  async function refreshModels(target: SessionTarget): Promise<void> {
    const { workspacePath, agentKey, sessionId } = target;
    const runtime = findSessionRuntime(workspacePath, agentKey, sessionId);
    if (
      !runtime ||
      retired ||
      closing ||
      runtime.recovering ||
      runtime !== activeRuntime
    )
      throw new Error("当前会话尚未连接");
    const session = runtime.session;
    const handshake = session.agentInfo;
    const cwd = runtime.cwd ?? runtime.workspacePath;
    const existing = pendingModelProbes.get(session);
    if (existing) return existing;
    const refreshModels = sessionDomains(session).model.refresh;
    if (refreshModels) {
      const refresh = refreshModels(cwd).then(models => {
        if (!models) throw new Error("Agent 未返回模型列表");
        if (!closing && !runtime.disposed && !runtime.recovering && runtime === activeRuntime && runtime.session === session && runtime.store.getState().isBound)
          runtime.store.setState({refreshedModels: models.availableModels});
      }).finally(()=>pendingModelProbes.delete(session));
      pendingModelProbes.set(session,refresh);
      return refresh;
    }
    const known = projectFactory.open(workspacePath).history(agentKey);
    const probe = getProtocol().openModelProbe(session, runtime.adapter);
    const pending = sessionDomains(probe).session.create(cwd).then(({ sessionId: id, models }) => {
      if (
        findSessionRuntime(workspacePath, agentKey, id) ||
        known.some((entry) => entry.sessionId === id)
      )
        throw new Error("Agent 返回了已有会话标识，模型刷新未完成");
      indexes.rememberModelProbe({ workspacePath, agentKey, sessionId: id });
      if (pathKey(cwd) !== pathKey(projectFolderPath(workspacePath)))
        indexes.rememberModelProbe({
          workspacePath: cwd,
          agentKey,
          sessionId: id,
        });
      if (!models) throw new Error("Agent 未返回模型列表");
      if (
        !retired &&
        !closing &&
        !runtime.disposed &&
        !runtime.recovering &&
        runtime === activeRuntime &&
        runtime.session === session &&
        session.agentInfo === handshake &&
        runtime.store.getState().isBound
      )
        runtime.store.setState({ refreshedModels: models.availableModels });
    });
    pendingModelProbes.set(session, pending);
    const cleanup = async () => {
      try {
        await sessionDomains(probe).session.release();
      } catch (error) {
        logger.warn("模型探测会话关闭失败", { reason: String(error) });
      } finally {
        pendingModelProbes.delete(session);
      }
    };
    void pending.then(cleanup, cleanup);
    return pending;
  }

  const modelConfig = (port: SessionPort) =>
    port.configOptions.find((option) => option.category === "model");
  const effortConfig = (port: SessionPort) =>
    port.configOptions.find(
      (option) =>
        option.category === "thought_level" ||
        option.category === "reasoning_effort" ||
        option.id === "reasoning_effort",
    );

  // 切换已提交后，先等未登记的后台通道完成释放，再回收旧连接池。
  const backgroundPreparations = new Map<Promise<unknown>, string>();
  async function trackBackground<T>(
    agentId: string,
    action: () => Promise<T>,
  ): Promise<T> {
    const pending = action();
    backgroundPreparations.set(pending, agentId);
    try {
      return await pending;
    } finally {
      backgroundPreparations.delete(pending);
    }
  }

  const pendingBackgroundOptions = new Map<
    string,
    Promise<{
      models: { value: string; label: string }[];
      efforts: { value: string; label: string }[];
    }>
  >();

  async function backgroundPromptOptions(
    workspacePath: string,
    agentId: string,
  ) {
    while (switchingAgent) await agentSwitchQueue;
    const { agentKey } = boundBackgroundAgent(workspacePath, agentId);
    const key = JSON.stringify([
      pathKey(workspacePath),
      agentKey,
      agentSwitchRevision,
    ]);
    const existing = pendingBackgroundOptions.get(key);
    if (existing) return existing;
    const pending = trackBackground(agentId, () =>
      readBackgroundPromptOptions(workspacePath, agentId),
    ).finally(() => pendingBackgroundOptions.delete(key));
    pendingBackgroundOptions.set(key, pending);
    return pending;
  }

  async function readBackgroundPromptOptions(
    workspacePath: string,
    agentId: string,
  ) {
    const { adapter, workspace } = boundBackgroundAgent(workspacePath, agentId);
    const protocol = getProtocol();
    const session = await protocol.openBackground?.(
      adapter,
      workspace.toolPaths,
      { background: true },
    );
    if (!session) throw new Error("后台 Agent 通道不可用");
    try {
      await sessionDomains(session).connection.initialize({ timeoutMs: 30_000 });
      const cwd = await resolveSessionCwd(workspacePath);
      const refreshModels = sessionDomains(session).model.refresh;
      if (refreshModels) await refreshModels(cwd);
      else
        await sessionDomains(session).session.create(cwd, {
          timeoutMs: 30_000,
        });
      const models =
        modelConfig(session)?.options.map(({ value, name }) => ({
          value,
          label: name,
        })) ??
        session.models?.availableModels.map(({ modelId, name }) => ({
          value: modelId,
          label: name,
        })) ??
        [];
      const efforts =
        effortConfig(session)?.options.map(({ value, name }) => ({
          value,
          label: name,
        })) ?? [];
      return { models, efforts };
    } finally {
      await releaseSessionResources(session);
    }
  }

  async function runBackgroundPrompt(
    request: Parameters<ProjectSessionsPort["runBackgroundPrompt"]>[0],
    observe: Parameters<ProjectSessionsPort["runBackgroundPrompt"]>[1],
  ): Promise<string> {
    const { workspacePath } = request;
    const current = () =>
      !retired && !closing && !projectClosures.has(pathKey(workspacePath));
    const { agentId, signal } = request;
    let runtime: SessionRuntime | null = null;
    while (!runtime) {
      while (switchingAgent) await agentSwitchQueue;
      signal?.throwIfAborted();
      if (!current()) throw new Error("任务项目已关闭");
      const revision = agentSwitchRevision;
      const { adapter, agentKey } = boundBackgroundAgent(
        workspacePath,
        agentId,
      );
      runtime = await trackBackground(agentId, async () => {
        const candidate = await prepareRuntime(
          workspacePath,
          agentKey,
          current,
          undefined,
          adapter,
          { approvalMode: request.approval },
        );
        if (!candidate) throw new Error("后台 Agent 连接失败");
        if (!current() || revision !== agentSwitchRevision) {
          await disposeRuntime(candidate);
          return null;
        }
        // 登记和版本校验之间不能让出执行权。登记后由切换前检查保护运行中的任务。
        candidate.listOnly = false;
        projectFactory.addSession(candidate);
        return candidate;
      });
    }
    const { agentKey } = runtime;
    const state = () => runtime.store.getState();
    let unsubscribe = () => {};
    const { session: boundSession } = runtime;
    const stop = () => sessionDomains(boundSession).conversation.cancel();
    try {
      signal?.throwIfAborted();
      const { sessionId } = await sessionFactory.ensureCreated(runtime);
      runtime.bindDraft(() => Promise.resolve());
      const session = { workspacePath, sessionId, agentKey };
      directory.excludeSessions([session]);
      await observe(session, false);
      await completeSessionIdentity(runtime, sessionId, {
        publish: () =>
          backfillSessionList(
            runtime.store,
            projectFactory.open(workspacePath).history(agentKey),
            sessionId,
            runtime,
            (other) =>
              other.agentKey === agentKey &&
              pathKey(other.workspacePath) === pathKey(workspacePath),
          ),
      });
      await setManualTitle(sessionId, request.title, agentKey, workspacePath);
      state().refreshSessionTitle(sessionId);
      const port = runtime.session;
      for (const [isModel, config, value] of [
        [true, modelConfig(port), request.model],
        [false, effortConfig(port), request.effort],
      ] as const) {
        if (!value) continue;
        if (config?.options.some((item) => item.value === value)) {
          if (config.currentValue !== value)
            await sessionDomains(port).model.setOption(config.id, value);
        } else if (
          isModel &&
          port.models?.availableModels.some((item) => item.modelId === value)
        ) {
          if (port.models.currentModelId !== value)
            await sessionDomains(port).model.setModel(value);
        } else throw new Error("绑定的模型或强度已不可用");
      }
      if (request.isQuick && !request.effort) {
        // 换过模型之后再看有哪几档；调不了只是慢一点，不算失败。
        const config = effortConfig(port);
        const light = ["low", "minimal"].find((value) =>
          config?.options.some((option) => option.value === value),
        );
        if (config && light && config.currentValue !== light)
          await sessionDomains(port)
            .model.setOption(config.id, light)
            .catch(() => {});
      }
      signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        let waiting = false;
        signal?.addEventListener("abort", () => {
          stop();
          reject(signal.reason as Error);
        }, { once: true });
        unsubscribe = runtime.store.subscribe((next) => {
          if (next.connectionFailure || next.agentCrashed || runtime.disposed) {
            reject(
              new Error(
                next.connectionFailure ??
                  next.agentCrashed?.reason ??
                  "会话已中断",
              ),
            );
            return;
          }
          if (next.isAwaitingUser !== waiting) {
            waiting = next.isAwaitingUser;
            void observe(session, waiting).catch(reject);
          }
          if (next.isAgentRunning) return;
          if (next.turnState === "completed") {
            if (next.lastStopReason === "end_turn") resolve();
            else
              reject(
                new Error(
                  `Agent 提前结束本次任务（${next.lastStopReason ?? "未知原因"}）`,
                ),
              );
          } else if (
            next.turnState === "cancelled" ||
            next.turnState === "failed" ||
            next.turnState === "unknown"
          )
            reject(new Error(next.lastError ?? "Agent 未完成本次任务"));
        });
        if (!current() || !state().sendPrompt(request.text))
          reject(new Error("无法发送任务指令"));
      });
      await state().flushSessionLog();
      const { items } = state();
      for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index];
        if (item?.kind === "assistant" && item.text.trim()) return item.text.trim();
      }
      return "";
    } finally {
      unsubscribe();
      if (runtime !== activeRuntime) await disposeRuntime(runtime);
    }
  }

  function dispose(options?: { force?: boolean }): Promise<void> {
    retired = true;
    return closeRealRuntime(options);
  }
  return {
    switchRuntimeAgent,
    recoverSessionRuntime,
    stopSessionRecoveryRuntime,
    async flushSessionLogs(this: void) {
      await Promise.all([...projectFactory.sessions()].map((runtime) => flushSavedSessionLog(runtime.store)));
    },
    hasRunningSessions,
    busyRuntimeSessionIds,
    foregroundSessionSource(this: void, project: string) {
      const runtime = activeRuntime;
      if (!runtime || runtime.disposed || runtime.listOnly ||
          pathKey(project) !== pathKey(runtime.workspacePath)) return undefined;
      const state = runtime.store.getState();
      const id = runtime.session.sessionId ?? (state.recovery.state === "failed" ? state.activeSessionId : null);
      if (!id || (state.openingSessionId && state.openingSessionId !== id)) return undefined;
      return {
        workspacePath: runtime.workspacePath,
        agentKey: runtime.agentKey,
        agentId: runtime.adapter.id,
        sessionId: id,
        title: state.sessions.find((s) => s.id === id)?.title,
        cwd: runtime.launch.cwd ?? runtime.cwd ?? runtime.workspacePath,
      };
    },
    runtimeDebugSnapshot,
    getSessionMcp(this: void, workspace: string) {
      const owner = activeRuntime;
      if (!owner || owner.listOnly || owner.disposed || owner.recovering ||
          owner.ephemeral || switchingAgent || switchCandidates.has(owner) ||
          pathKey(owner.workspacePath) !== pathKey(workspace)) return;
      const state = owner.store.getState();
      if (!state.isBound || state.connectionFailure || state.agentCrashed ||
          state.activeSessionId !== owner.session.sessionId) return;
      return sessionDomains(owner.session).tools.mcp;
    },
    async readSessionCatalog(this: void, sessionId: string, kind: "tools" | "skills") {
      const owner = activeRuntime;
      if(!owner || owner.disposed || owner.session.sessionId!==sessionId || switchingAgent)
        throw new Error("当前会话不可用");
      const port=owner.session;
      const domains=sessionDomains(port);
      const result=await (kind==="tools"?domains.tools.catalog():domains.skills.list());
      if(owner!==activeRuntime || owner.disposed || owner.session!==port || switchingAgent)
        throw new Error("当前会话已切换");
      return result;
    },
    backgroundPendingCount,
    unfocusRealRuntime,
    beginDraftWorkspace,
    focusExistingSession,
    selectedAgentKey,
    renameCatalogSession,
    preloadSessionList,
    preloadSessionLists,
    attachSessionPreloading,
    switchRealSession,
    closeRealRuntime,
    openRealWorkspace,
    runBackgroundPrompt,
    backgroundPromptOptions,
    refreshModels,
    forkSession,
    forkPluginSession,
    askSessionCopy,
    setSessionReadOnly,
    reviewFork,
    closeProjectRuntime,
    findSessionRuntime,
    promptSkills,
    registerEditorContext: editorVerifier.register,
    closeSessionRuntime,
    deleteArchivedSession,
    canDeleteArchivedSession: (agentKey: string) =>
      (getProtocol().canDeleteHistory?.(sessionAgentId(agentKey) ?? "") ?? historyRuntime(sessionAgentId(agentKey) ?? "", "acp") === "acp") &&
      (getAgents().canDeleteSession?.(agentKey) ?? false),
    registerSessionTools: (provider: SessionToolProvider) =>
      sessionTools.register(provider),
    openPluginSessionRuntime,
    closePluginSessionRuntime,
    watchSessionTurns,
    pluginSessionReady,
    watchSessionEvents,
    projectFactory,
    dispose,
  };
}
