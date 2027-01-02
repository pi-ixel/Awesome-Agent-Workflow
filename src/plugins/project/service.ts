import type { Inventory } from "../agentRuntime/service.ts";
import type { PromptSkills } from "./composer/promptSkills.ts";
import type { EditorContextSource } from "../../contracts/composer/editorContext.ts";
import type { RuntimeMcp } from "../../contracts/mcp/runtime.ts";
import type { ProjectFolders, ProjectFolderSave } from "./workspace/types.ts";
import type { ProjectInlineEligibility } from "./workspace/inlineEligibility.ts";
import type { ComponentType, ReactNode } from "react";
import type { ProjectExtension } from "./ui/extension.ts";
import type { SessionHandoff, SessionItem } from "./conversation/types.ts";
import type { SessionEvent } from "../agentRuntime/events.ts";
import type {
  PluginForkOptions,
  PluginSessionOptions,
  SessionCopyQuestion,
  SessionForkProgress,
  SessionTurnEvent,
} from "./sessions/types.ts";
import type { SessionToolProvider } from "./sessions/sessionTools.ts";
import type { SendOptions } from "./conversation/sessionStore.ts";
import type {
  DeleteSessionTarget,
  SessionDeletionSnapshot,
} from "./sessions/sessionDeletion.ts";
export { sessionArchiveKey } from "./sessions/sessionArchiveStore.ts";
export { projectConversationPageId, projectOverviewPageId } from "./workspace/pageIds.ts";
export { isPrivateWorkspace, knownWorkspacePaths } from "./workspace/knownPaths.ts";
export { prepareProjectLauncher } from "./workspace/launcherContext.ts";
import type { ForegroundSessionListener } from "./events.ts";
import type { WorkspaceToolPaths, WorkspaceView } from "./workspace/types.ts";
import type { AnnotationDraftSnapshot } from "./composer/annotationTypes.ts";
import type { ReplyQuote } from "./composer/replyQuotes.ts";
import type { BrowserElement } from "../../contracts/browser/types.ts";
import type {
  ConversationExpansion,
  ForegroundSessionTarget,
  ProjectForeground,
} from "./conversation/viewState.ts";
import type { ProjectComposer } from "./composer/types.ts";
import type {
  FormResponse,
  FormValues,
} from "../../contracts/agent/elicitation.ts";
import type { FormViewState } from "./interactions/form.ts";
import type { QuestionDraft } from "./interactions/types.ts";
import type {
  ProjectSessionIndexes,
  SessionArchiveSnapshot,
  SessionArchiveState,
} from "./sessions/indexTypes.ts";
import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { SessionAction } from "./sessions/sessionActions.ts";
import type {
  SessionGroupPublisher,
  SessionGroupsState,
} from "./sessions/sessionGroups.ts";
export type { SessionAction } from "./sessions/sessionActions.ts";
export type {
  SessionGroup,
  SessionGroupMember,
  SessionGroupPublisher,
  SessionGroupsState,
  SessionGroupStatus,
} from "./sessions/sessionGroups.ts";
export type {
  PluginForkOptions,
  PluginSessionOptions,
  SessionCopyQuestion,
  SessionTarget,
  SessionTurnEvent,
} from "./sessions/types.ts";
export type {
  ProjectActivities,
  ProjectActivity,
  ProjectExtension,
  ProjectQuickAction,
  ProjectSlashEntry,
  ProjectSlashSubmission,
  ProjectTreeAction,
} from "./ui/extension.ts";
export type {
  SessionToolContext,
  SessionToolProvider,
} from "./sessions/sessionTools.ts";
import type { ExitReason } from "../workbench/types.ts";
import type { ContentBlock } from "../../contracts/agent/session.ts";
import type { DocumentAnnotation } from "../documents/types.ts";
import type {
  BackgroundPrompt,
  BackgroundPromptOptions,
  OpenSessionOptions,
  OpenSessionResult,
  SessionTarget,
} from "./sessions/types.ts";
import type {
  AnnotationDraftTarget,
  AgentRuntimeSwitch,
  ComposerCostume,
  AgentSwitchProgressListener,
  ProjectCloseParticipant,
  ProjectPreferences,
  ProjectRuntimeDebugEntry,
  SessionDeliveryResult,
  SessionSelection,
  SessionStatusViewState,
  StartSessionResult,
  StatusCardMode,
} from "./types.ts";

import type {} from "cordis";
export { userWordsOf } from "./composer/userWords.ts";
export { openSessionPage } from "./sessions/openSessionPage.ts";
export { petFoxImages } from "./conversation/ui/pet/images.ts";

declare module "cordis" {
  interface Context {
    project: ProjectService;
    projectViews: ProjectViews;
  }
}

/** 会话开在私有工作区时，它和用户的项目怎么对上。 */
export interface ConversationFiles {
  /** 输入框里 @ 时列这些项目的文件；第一个是右侧边栏正在看的。 */
  readonly projects: readonly string[];
  /** 打开这个文件或网址时用哪个项目；和右侧边栏看的不是一个时先切过去。 */
  readonly projectFor: (path: string) => string;
  /** 右侧边栏换到这个项目。 */
  readonly show: (project: string) => void;
}

/** 插在对话中间的一样内容：排在 at 那时最后一轮的后面，之后的消息接在它下面。 */
export interface ConversationInsert {
  readonly id: string;
  readonly at: number;
  readonly node: ReactNode;
}

/** 主会话视图的参数。 */
export interface ProjectConversationViewProps {
  /** 当前会话所在的工作区（私有工作区的插件页面用）。 */
  readonly workspacePath: string;
  /** 给了就用它代替项目界面共用的扩展位；null 表示不显示。 */
  readonly extension?: ProjectExtension | null;
  /** 空会话下方的建议，点了填进输入框；不给时用项目会话的默认建议。 */
  readonly draftPrompts?: readonly {
    readonly label: string;
    readonly text: string;
  }[];
  /** 接在第一条消息前面的内容，如同一个对话的上一段；有它时空会话不显示问候。 */
  readonly lead?: ReactNode;
  /** 接在最后一条消息后面的内容，和消息一起滚动；有它时空会话不显示问候。 */
  readonly tail?: ReactNode;
  /** 按时间插在对话中间的内容，先后已经排好。 */
  readonly inserts?: readonly ConversationInsert[];
  /** 附给 Agent 的说明不显示，说了话就回到最下面；其余和项目会话一样。 */
  readonly isPlain?: boolean;
  /** 会话不在用户的项目里时，文件从哪些项目找、用哪个项目打开。 */
  readonly files?: ConversationFiles;
  /** 页面上的一个对话背后会换会话时给它的编号：草稿跟着它，不跟着会话。 */
  readonly draftOwner?: string;
  /** 输入框平时的提示文字；不给时用项目会话的。 */
  readonly placeholder?: string;
  /**
   * 输入框上沿的装饰：不给时是项目会话的小狐狸，给了就换成它，null 不显示。
   * 大小和落点用 `--composer-decoration-width`、`-end`、`-bottom` 这几个变量。
   */
  readonly composerDecoration?: ReactNode;
  /** 每次询问时，这里和平常的会话有什么不同；放在审批模式旁的问号里。 */
  readonly approvalNote?: string;
}

/** 会话还没接上时的会话页：内容由调用方给，输入框和主会话视图同一份草稿。 */
export interface PendingConversationProps {
  readonly workspacePath: string;
  readonly draftOwner: string;
  readonly placeholder?: string;
  readonly composerDecoration?: ReactNode;
  /** 已经聊过几句：左边留出提问导航的位置，接上后内容不横移。 */
  readonly hasHistory?: boolean;
  /** 输入框左下角的一小行，如正在连接。 */
  readonly status?: ReactNode;
  /** 光标停在哪；不在输入框里时为空。换成主会话视图后由调用方放回去。 */
  readonly onCaret?: (
    at: { readonly start: number; readonly end: number } | null,
  ) => void;
  readonly children?: ReactNode;
  /** 发一句话，接上之后送到；没送到返回 false，字放回输入框。 */
  readonly onSend: (text: string) => Promise<boolean>;
  /** 正在用输入法拼字：这时换掉输入框，拼到一半的会丢。 */
  readonly onComposing?: (isComposing: boolean) => void;
}

/** 项目界面提供给其他插件的视图（由 project-workbench 提供）。 */
export interface ProjectViews {
  /**
   * 主会话视图：和项目会话页是同一个，显示当前会话，带提问、授权和工具卡片。
   * 用在私有工作区的插件页面上；显示哪个会话由调用方先切好。
   */
  readonly ConversationView: ComponentType<ProjectConversationViewProps>;
  /** 会话还没接上时先用它，接上了再换成 ConversationView。 */
  readonly PendingConversation: ComponentType<PendingConversationProps>;
  /** 断开并重连当前会话；没有连着的会话时不显示。 */
  readonly Reconnect: ComponentType;
}

/** 当前会话显示在插件页面上时，右侧边栏看哪个项目、草稿归在谁名下。 */
export interface ForegroundPlace {
  readonly project: string;
  readonly draftOwner: string;
}

/** 会话前言：附在用户消息后面、默认收起的说明。 */
export interface SessionPreamble {
  readonly source: string;
  readonly foldLabel: string;
  readonly folded: string;
}

/** 每次用户发消息时问一次；isFirst 是这个会话的第一条。 */
export type SessionPreambleProvider = (
  target: SessionTarget,
  isFirst: boolean,
) => SessionPreamble | undefined;

export type { ProjectInlineEligibility };

export interface ProjectWorkspace {
  readonly workspace: WorkspaceView;
  /** 未指定 Agent 时跟随项目，指定后只查询该通道，不切换聊天。 */
  readonly inspectInlineEdit?: (
    project: string,
    agentId?: string,
  ) => ProjectInlineEligibility;
  readonly subscribeWorkspaceActivity: (
    path: string,
    listener: () => void,
  ) => () => void;
  readonly selectWorkspace: (path: string) => void;
  /** 登记私有工作区（不是用户的项目）：能打开、能有会话，不进项目列表。 */
  readonly registerPrivateWorkspace: (path: string) => () => void;
  readonly openWorkspace: (path?: string) => void;
  readonly closeWorkspace: () => void;
  readonly togglePinned: (path: string) => void;
  readonly toggleSessionPinned: (
    path: string,
    sessionId: string,
    agentKey?: string,
  ) => void;
  readonly toggleSessionStarred: (
    path: string,
    sessionId: string,
    agentKey?: string,
  ) => void;
  readonly dismissConnectError: (path: string) => void;
  readonly patchToolPaths: (paths: Partial<WorkspaceToolPaths>) => void;
  readonly reloadWorkspacePreferences: () => void;
  /** 静默补录旧版存量项目到普通「项目」列表（不抢焦点、尊重已移除记录）。 */
  readonly backfillWorkspaces?: (
    entries: readonly { readonly path: string; readonly lastOpenedAt?: string | null }[],
  ) => readonly string[];
  readonly relocateSessionPins?: (from: string, to: string) => void;
  pickDirectory(): Promise<string | null>;
  registerProject(path: string, folders?: ProjectFolders): string;
  updateProjectFolders(path: string, folders: ProjectFolders): void;
  saveProjectFolders(path: string, folders: ProjectFolders, options: ProjectFolderSave): Promise<string>;
  renameProject(path: string, name: string): Promise<void>;
  findProjectByFolders(primary: string, related: readonly string[], except?: string): string | undefined;
  /** Check and release the addressed project's resources before removing its list entry. */
  removeProject(path: string, isCurrent?: () => boolean): Promise<boolean>;
  restoreRemovedProject(path: string, binding?: ProjectFolderSave): Promise<void>;
  forgetRemovedProjects(path?: string): Promise<void>;
  registerProjectClose(participant: ProjectCloseParticipant): () => void;
}

export interface SessionOrigin {
  readonly title: string;
  /** 来处的名称，用在“返回…”里。 */
  readonly source: string;
  readonly back: () => void;
}

/** 会话是为哪件事开的：显示在标题旁，点一下过去。 */
export interface SessionOwner {
  readonly title: string;
  readonly hint: string;
  readonly Icon: ComponentType<{ readonly className?: string }>;
  readonly open: () => void;
}

/** 谁知道会话属于哪件事；情况变了时通知。 */
export interface SessionOwnerSource {
  readonly find: (session: SessionTarget) => SessionOwner | undefined;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface ProjectSessions extends Pick<
  ProjectSessionIndexes,
  "catalog" | "activity"
> {
  foregroundSessionSource?(
    project: string,
  ):
    | (SessionTarget & {
        sessionId: string;
        cwd: string;
        agentId: string;
        title?: string;
      })
    | undefined;
  workflowOwner(cwd: string, sessionIds: readonly string[]): { project: string; agentId: string } | null | undefined;
  readonly archive: ReadonlySnapshot<SessionArchiveSnapshot>;
  readonly deletions?: ReadonlySnapshot<SessionDeletionSnapshot>;
  canDeleteArchivedSession?(agentKey: string): boolean;
  resumePendingDeletions?(): void;
  deleteArchivedSession?(target: DeleteSessionTarget): Promise<void>;
  deleteArchivedSessions?(
    targets: readonly DeleteSessionTarget[],
  ): Promise<void>;
  /** 侧栏会话分组（各发布方推送，侧栏渲染）。 */
  readonly groups: ReadonlySnapshot<SessionGroupsState>;
  /**
   * 注册一个会话分组发布方（扩展点）：把一组会话归到侧栏的一行分组下。
   * 发布方按项目路径整体替换自己的分组，dispose 时撤下全部分组。
   */
  registerSessionGroups(): SessionGroupPublisher;
  /** 会话右键菜单上由其他插件登记的动作；打开菜单时现取。 */
  sessionActions(): readonly SessionAction[];
  registerSessionAction(action: SessionAction): () => void;
  readonly dismissArchiveNotice: SessionArchiveState["dismissNotice"];
  readonly archiveWithNotice: SessionArchiveState["archiveWithNotice"];
  readonly unarchiveSession: SessionArchiveState["unarchiveSession"];
  startNewSession(path: string): Promise<StartSessionResult>;
  /**
   * 插件页面借用当前会话（之后在私有工作区里开会话、原地显示），返回归还函数：
   * 归还时如果当前会话还在私有工作区，就回到借用前的项目会话，不切页面。
   */
  lendForeground(): () => void;
  /** 借用期间告诉项目插件会话显示在哪：右侧边栏里写的批注归到这个对话的草稿。归还时自动清掉。 */
  placeForeground(place: ForegroundPlace | null): void;
  /** 返回 Agent 最后的回复。 */
  runBackgroundPrompt(
    request: BackgroundPrompt,
    observe: (
      session: SessionTarget & { sessionId: string },
      waiting: boolean,
    ) => Promise<void>,
  ): Promise<string>;
  backgroundPromptOptions(
    workspacePath: string,
    agentId: string,
  ): Promise<BackgroundPromptOptions>;
  /** Sessions managed by another plugin stay outside project and recent catalogs. */
  excludeSessionsFromCatalog(sessions: readonly SessionTarget[]): void;
  /** 登记不在列表里的会话是从哪来的：打开后用它的标题，并能回到来处。返回的函数撤销登记。 */
  registerSessionOrigin?(find: (session: SessionTarget) => SessionOrigin | undefined): () => void;
  sessionOrigin?(session: SessionTarget): SessionOrigin | undefined;
  /** 登记会话属于哪件事；返回的函数撤销登记。 */
  registerSessionOwner?(source: SessionOwnerSource): () => void;
  sessionOwner?(session: SessionTarget): SessionOwner | undefined;
  subscribeSessionOwners?(this: void, listener: () => void): () => void;
  /** 工具目录搬迁或改名时，将该目录下的历史会话归属整体重定向到新路径。 */
  relocateProjectSessions?(from: string, to: string): Promise<void>;
  showConversation(this: void, path: string): void;
  isConversationVisible(this: void, path: string): boolean;
  onSessionEntryOpened?(this: void, listener: (path: string) => void): () => void;
  openSessionFromEntry(
    path: string,
    sessionId: string,
    agentKey?: string,
  ): Promise<void>;
  forkSession?(
    target: SessionTarget,
    title: string,
    replyId?: string,
    progress?: SessionForkProgress,
  ): Promise<void>;
  /** 核对候选分支。未选中候选时仅结束待核对记录，绝不重新创建。 */
  reviewFork?(target: SessionTarget, childId?: string): Promise<void>;
  /**
   * 登记会话附加工具（ADR 037）：会话新建、打开或重连时，应用问各登记方这个
   * 会话要额外装哪些 MCP 工具（如工作流的交结果工具）。返回的函数撤销登记。
   */
  registerSessionTools(provider: SessionToolProvider): () => void;
  /**
   * 登记会话前言：用户发消息时，把返回的说明收起来附在这条消息后面，人能展开看到；
   * 不返回就不附。用于私有工作区里的会话（例如 Supervisor 的工作说明和这期间的变化）。
   */
  registerPreamble(provider: SessionPreambleProvider): () => void;
  /**
   * 插件打开（新建或恢复）一个普通会话（ADR 037）：会话由应用持有，出现在
   * 侧栏，用户可以直接对话；打开时不抢前台。返回会话地址；失败时抛出原因。
   * 发消息用 conversation.send（带 display 选项），轮次进展用 watchTurns。
   */
  openPluginSession(options: PluginSessionOptions): Promise<SessionTarget>;
  /**
   * 从一个会话分出新会话，带着它到此刻为止的内容；原会话不变，也不切换前台。
   * 已经分出来、只是没能载入时同样返回地址，再用 openPluginSession 打开。
   */
  forkPluginSession?(options: PluginForkOptions): Promise<SessionTarget>;
  /** 向会话的临时只读副本提问，返回它的回答；原会话不变。 */
  askSessionCopy?(question: SessionCopyQuestion): Promise<string>;
  /** 开上或关掉 Agent 自己的只读模式，关掉时换回原来的；它没有这种模式时返回 false。 */
  setSessionReadOnly?(
    target: SessionTarget,
    isReadOnly: boolean,
  ): Promise<boolean>;
  /** 释放由插件打开的临时会话（取消进行中的轮次并归还连接池租约）。 */
  closePluginSession?(target: SessionTarget): Promise<void>;
  /**
   * 按项目、Agent 和会话 ID 订阅轮次事件。会话还没打开也可以先订阅：
   * 之后不管被谁打开、断线重连、重新打开，开始与结束都会送到。返回的函数取消订阅。
   */
  watchTurns(
    target: SessionTarget,
    listener: (event: SessionTurnEvent) => void,
  ): () => void;
  /** 会话的结果已经在别处看过，去掉它的未读标记。 */
  markSessionRead?(target: SessionTarget): void;
  /** 订阅一个会话的原始事件（Agent 的消息、工具调用、计划等）。返回的函数取消订阅。 */
  watchEvents(
    this: void,
    target: SessionTarget,
    listener: (event: SessionEvent) => void,
  ): () => void;
  deliverToSession(
    path: string,
    selection: SessionSelection,
    isActive: () => boolean,
    deliver: (owner: SessionTarget, queued: boolean) => boolean,
  ): Promise<SessionDeliveryResult>;
  renameSession(
    agentKey: string,
    sessionId: string,
    title: string,
    workspacePath?: string,
  ): void | Promise<void>;
  renameDisplayedSession(
    path: string,
    agentKey: string | undefined,
    sessionId: string,
    title: string,
  ): void | Promise<void>;
  preloadSessionList(path: string, retry?: boolean): Promise<void>;
  openSession(
    path: string,
    options?: OpenSessionOptions,
  ): Promise<OpenSessionResult>;
  recoverSession(target: SessionTarget): Promise<void>;
  stopRecovery(target: SessionTarget): Promise<void>;
  /** signal 可在提交前取消切换；提交后切换原子完成。 */
  switchAgent(
    agentId: string,
    onProgress?: AgentSwitchProgressListener,
    runtime?: AgentRuntimeSwitch,
    signal?: AbortSignal,
  ): Promise<void>;
  subscribeSessionActivity(listener: ForegroundSessionListener): () => void;
  hasRunningSessions(includePending?: boolean): boolean;
  busySessionIds(agentKey?: string, path?: string): ReadonlySet<string>;
  /** 只读读取当前窗口已打开会话的内存消息与卡点状态；未打开时返回 undefined。 */
  readLiveSession?(target: SessionTarget): LiveSessionSnapshot | undefined;
  getSessionMcp?(this: void, workspace: string): RuntimeMcp | undefined;
  readSessionCatalog?(this: void, sessionId: string, kind: "tools" | "skills"): Promise<Inventory>;
  runtimeDebugSnapshot(): readonly ProjectRuntimeDebugEntry[];
}

export interface LiveSessionSnapshot {
  readonly items: readonly SessionItem[];
  readonly isAgentRunning: boolean;
  readonly isAwaitingUser: boolean;
  readonly connectionFailure: string | null;
  readonly turnError: string | null;
  readonly agentCrashed: string | null;
  /** 会话现在用的模型；Agent 没有报告时为 null。 */
  readonly model: { readonly id: string; readonly name: string } | null;
  /** 输入框里选着的模型，从下一句起用；没有另选时就是现在用的。 */
  readonly chosenModelId: string | null;
  /** 推理强度；Agent 不能选时为 null。 */
  readonly thoughtLevel: string | null;
}

/** 会话停下来等用户的一件事。 */
export interface SessionRequest {
  readonly id: string;
  readonly kind: "permission" | "questions";
  /** 要做什么或要问什么，一句话。 */
  readonly text: string;
}

/** 会话这一轮做到哪了。 */
export interface SessionDoing {
  /** 最近说的一句；这一轮还没说话时为空。 */
  readonly said: string;
  /** 说完之后在做的那一步，几个字，如「跑测试」；没有时为空。 */
  readonly step: string;
  /** 这一轮从什么时候开始。 */
  readonly since: number | null;
}

export interface SessionRequestDialogProps {
  readonly target: SessionTarget;
  readonly requestId: string;
  readonly onClose: () => void;
}

export interface EmbeddedSessionProps {
  readonly target: SessionTarget;
  readonly placeholder?: string;
  readonly emptyText?: string;
  readonly header?: ReactNode;
  readonly headerActions?: ReactNode;
  readonly hideHeader?: boolean;
  readonly runningText?: string;
  readonly ariaLabel?: string;
  /** 可选自定义发送逻辑（如 Supervisor 按勾选任务注入范围）；未传时直接走 conversation.send。 */
  readonly onSend?: (text: string) => boolean | void | Promise<unknown>;
}

export interface ProjectConversation {
  readonly registerEditorContext?: (source: EditorContextSource) => () => void;
  readonly promptSkills?: PromptSkills;
  readonly foreground: ProjectForeground;
  readonly expansion: ConversationExpansion;
  readonly statusView: ReadonlySnapshot<SessionStatusViewState>;
  readonly setStatusMode: (mode: StatusCardMode) => void;
  /** 项目会话的输入框现在穿的装扮。 */
  readonly costume: ReadonlySnapshot<{ readonly worn: ComposerCostume | null }>;
  /** 换上一身装扮，返回的函数脱下来。 */
  readonly wearCostume: (costume: ComposerCostume) => () => void;
  readonly EmbeddedView?: ComponentType<EmbeddedSessionProps>;
  /** 会话现在停下来等用户的事，先来的在前；没打开或没有时为空。变化随 `sessions.activity` 通知。 */
  readRequest?(target: SessionTarget): SessionRequest | undefined;
  /** 会话这一轮做到哪了；没打开时为空。变化随 `sessions.watchEvents` 通知。 */
  readDoing?(target: SessionTarget): SessionDoing | undefined;
  /** 给自己的工具起中文名，会话里每一步就写这个名字；认不出的返回空。返回的函数撤销。 */
  registerToolLabel?(label: (name: string) => string | undefined): () => void;
  /** 不打开会话，直接处理它的授权。 */
  readonly RequestDialog?: ComponentType<SessionRequestDialogProps>;
  clear(target: ForegroundSessionTarget): void;
  dismissTurnError(target: ForegroundSessionTarget): void;
  reportCommandFailure(target: ForegroundSessionTarget, reason: string): void;
  /** 交接开始 / 结束（ADR 039）：带着发送对象发出的话，扩展接手前显示在信息流里。 */
  setHandoff(target: SessionTarget, handoff: SessionHandoff | null): void;
  send(
    target: SessionTarget,
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ): boolean;
  steer(
    target: SessionTarget,
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ): boolean;
  stopSteering(target: SessionTarget): void;
  enqueue(
    target: SessionTarget,
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ): boolean;
  clearQueue(target: SessionTarget): void;
  removeQueuedPrompt(target: SessionTarget, index: number): void;
  removeQueuedPromptById(target: SessionTarget, id: string): boolean;
  moveQueuedPrompt(
    target: SessionTarget,
    id: string,
    targetId: string,
    position: "before" | "after",
  ): boolean;
  /** 立即发送一条排队消息：停止当前轮后优先发出，其余队列保持原顺序。 */
  promoteQueuedPrompt(target: SessionTarget, id: string): boolean;
  switchModel(target: SessionTarget, modelId: string): void;
  switchThoughtLevel(target: SessionTarget, value: string): void;
  refreshModels(target: SessionTarget): Promise<void>;
  switchMode(target: SessionTarget, modeId: string): void;
  cancel(target: SessionTarget): void;
  retry(target: SessionTarget): void;
  continueQueue(target: SessionTarget): void;
  retryQueueSave?(target: SessionTarget): void;
}

export interface ProjectAnnotationEditor {
  readonly activeScope?: (project:string) => string | undefined;
  readonly current: (project: string) => AnnotationDraftTarget | undefined;
  readonly subscribeTarget: (listener: () => void) => () => void;
  readonly read: (
    target: AnnotationDraftTarget,
  ) => readonly DocumentAnnotation[];
  readonly subscribeDrafts: (listener: () => void) => () => void;
  readonly ensure: (target: AnnotationDraftTarget) => void;
  readonly upsert: (
    target: AnnotationDraftTarget,
    annotation: DocumentAnnotation,
  ) => string | null;
  readonly remove: (target: AnnotationDraftTarget, id: string) => boolean;
  readonly followPromotion: (
    target: AnnotationDraftTarget,
    listener: (replacement: AnnotationDraftTarget) => void,
  ) => () => void;
  readonly showAfterSave: (
    project: string,
    target: AnnotationDraftTarget,
  ) => Promise<StartSessionResult | undefined>;
}

export interface ProjectAnnotationDrafts extends ReadonlySnapshot<
  Pick<AnnotationDraftSnapshot, "drafts" | "error">
> {
  ensure(scope: string): void;
  put(scope: string, annotations: readonly DocumentAnnotation[]): boolean;
  putBrowserElements(
    scope: string,
    elements: readonly BrowserElement[],
  ): boolean;
  putQuotes(scope: string, quotes: readonly ReplyQuote[]): boolean;
  submit(scope: string, prompt: string): boolean;
  rejectSubmission(scope: string | null, prompt: string): void;
  recover(scope: string, id: string): string | null;
  consumeMigration(from: string, to: string): boolean;
  prepareLegacyDraft(scope: string, legacyScope: string): void;
  finishLegacyDraft(scope: string, from: string): void;
}

export interface ProjectDrafts {
  readonly annotationDrafts: ProjectAnnotationDrafts;
  readonly annotationEditor: ProjectAnnotationEditor;
  readonly composer: ProjectComposer;
}

export interface ProjectInteractions {
  readonly forms: ReadonlySnapshot<FormViewState>;
  readonly selectForm: (id: string) => void;
  readonly progressForm: (
    id: string,
    patch: { page?: number; interacted?: boolean },
  ) => void;
  readonly editForm: (id: string, values: FormValues) => void;
  readonly activateForm: (id: string) => void;
  selectQuestion(target: ForegroundSessionTarget, id: string): void;
  setQuestionDraft(
    target: ForegroundSessionTarget,
    id: string,
    draft: QuestionDraft,
  ): void;
  answerForm(id: string, action: FormResponse["action"]): void;
  decidePermission(target: SessionTarget, id: string, optionId: string): void;
  cancelPermission(target: SessionTarget, id: string): void;
  submitAnswers(
    target: SessionTarget,
    id: string,
    selections: readonly (readonly string[])[],
    notes?: readonly (string | undefined)[],
  ): void;
  cancelQuestions(target: SessionTarget, id: string): void;
}

/** 项目产品能力。所有分组由同一个 Cordis Fiber 持有。 */
export interface ProjectService {
  readonly projects: ProjectWorkspace;
  readonly sessions: ProjectSessions;
  readonly conversation: ProjectConversation;
  readonly drafts: ProjectDrafts;
  readonly interactions: ProjectInteractions;
  readonly preferences: ProjectPreferences;
  isActive(): boolean;
  prepareExit(reason: ExitReason, force: boolean): void | Promise<void>;
  shutdown(options?: { force?: boolean }): Promise<void>;
}
