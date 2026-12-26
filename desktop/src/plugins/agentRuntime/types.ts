import type { RuntimeCatalog } from "./core/capabilities.ts";
import type { RuntimeMcp } from "../../contracts/mcp/runtime.ts";
import type { SessionExtensions } from "./core/extensions.ts";
import type {
  ContentBlock,
  InitializeResult,
  ListSessionsResult,
  LoadSessionResult,
  McpServer,
  NewSessionResult,
  PromptReceipt,
  PromptResult,
  RequestPermissionOutcome,
  SessionInfo,
} from "../../contracts/agent/session.ts";
import type {
  ElicitationForm,
  FormResponse,
} from "../../contracts/agent/elicitation.ts";
import type { AgentAdapter } from "../agents/types.ts";
import type { SessionEvent } from "./events.ts";
import type { SessionConfigOption } from "./core/configurationTypes.ts";

/** 未识别的审批语义使用中性展示，禁止自动放行。 */
export type PermissionOptionKind =
  "allow_once" | "allow_always" | "reject_once" | "reject_always" | "unknown";

export interface PermissionOption {
  readonly optionId: string;
  readonly name: string;
  readonly kind: PermissionOptionKind;
}

// ---------------------------------------------------------------------------
// 回调接口（反向请求）
// ---------------------------------------------------------------------------

/** 支持按请求撤回的审批；撤回不会替用户作出决定。 */
export interface PermissionRequest {
  readonly requestId: string;
  readonly signal: AbortSignal;
  readonly dismissOptionId?: string;
}

/** 权限审批回调：返回决策。 */
export type PermissionResponder = (
  sessionId: string,
  toolCall: Readonly<Record<string, unknown>>,
  options: readonly PermissionOption[],
  request?: PermissionRequest,
) => Promise<RequestPermissionOutcome>;

export type QuestionResponder = (
  sessionId: string,
  requestId: string,
  questions: readonly AgentQuestion[],
  callerName: string | null,
  signal?: AbortSignal,
) => Promise<AgentQuestionResult | null>;

/** 运行时向方言提供的交互回调。 */
export interface AgentDialectHooks {
  readonly onQuestion?: QuestionResponder;
}

/** 子任务与发起它的工具调用之间的绑定。 */
export type AgentParticipantLifecycle =
  | {
      type: "start";
      sessionId: string;
      participantId: string;
      parentCallId: string;
    }
  | {
      type: "finish";
      sessionId: string;
      participantId?: string;
      parentCallId?: string;
    };

interface SessionCallbacks {
  readonly agentId?: string;
  readonly supportsCustomAnswers?: () => boolean;
  /** Cancellation escalates to the connection owner; this channel never terminates a process. */
  readonly onCancellationTimeout?: () => Promise<unknown>;
  readonly cancellationGraceMs?: number;
  readonly onElicitation?: (
    form: ElicitationForm,
    signal: AbortSignal,
    scopeMethod?: string,
  ) => Promise<FormResponse>;
  readonly requestTimeoutMs?: number;
  readonly onConnectionFailure?: (reason: string) => void;
  /** 权限审批回调（标准 ACP `session/request_permission`）；缺省自动取消（安全默认）。 */
  readonly onPermissionRequest?: PermissionResponder;
  /**
   * 会话创建/恢复时下发给 agent 的 MCP server 清单（ADR 024 §7 改动 1）。
   * 缺省 []，与远端现状逐字节一致；结果通道 MCP 挂载的使能项。
   */
  readonly mcpServers?: readonly McpServer[];
  readonly onSessionReady?: (sessionId: string) => void | Promise<void>;
  readonly onCapabilitiesReady?: (
    capabilities: InitializeResult["agentCapabilities"],
  ) => void | Promise<void>;
  readonly onSessionDisposed?: () => void | Promise<void>;
  readonly onParticipantEvent?: (
    event: AgentParticipantLifecycle,
  ) => void | Promise<void>;
  readonly onCancel?: (sessionId: string) => void | Promise<void>;
  readonly onPromptStart?: (sessionId: string) => void | Promise<void>;
  readonly onPromptSettled?: (sessionId: string) => void | Promise<void>;
  readonly onPromptContext?: (
    sessionId: string,
  ) => Promise<readonly ContentBlock[]>;
}

type ChannelSessionOptions = SessionCallbacks & {
  /** 仅为有待核对创建记录的父会话补查子项。 */
  readonly reviewChildren?: readonly string[];
  readonly expectedParentId?: string;
  readonly diagnosticScope?: string;
  readonly processConfigRevision?: () => number;
  readonly background?: boolean;
  readonly project?: { readonly id: string; readonly path: string };
};

type SessionRequestOptions = { readonly timeoutMs?: number };

/**
 * session/new 与 session/load 的选项：可按调用覆盖 MCP 清单（缺省用构造时的
 * SessionCallbacks.mcpServers）。供握手后才能决定 MCP 清单的调用方使用——
 * 如按 Agent 声明的 mcpCapabilities 选择传输（ADR 024 §9-3）。
 */
export type SessionSetupOptions = SessionRequestOptions & {
  readonly scopeReload?: boolean;
  readonly mcpServers?: readonly McpServer[];
  readonly additionalDirectories?: readonly string[];
};

export type SessionLoadOptions = SessionSetupOptions & {
  readonly replayForkHistory?: boolean;
  /** 需要两阶段恢复的实现，在提交原生关联前先建立本地会话。 */
  readonly beforeRestoreCommit?: () => Promise<void>;
};

/** One normalized session. The runtime owns the underlying channel. */
export interface SessionPort {
  readonly mcp?: RuntimeMcp;
  readonly catalogState?: Readonly<RuntimeCatalog>;
  /** 选择只在本地校验并记录，随下一条消息一起提交。可以使用上次有效的完整选项。 */
  readonly selectsModelOnSend?: boolean;
  readonly canSummarize?: boolean;
  onCatalogChanged?(notify: () => void): () => void;
  readonly runtimeCatalog?: {
    readonly scope: "workspace" | "directory";
    subscribe?(listener: (kind: "tools" | "skills") => void): () => void;
    tools(): Promise<readonly string[]>;
    skills(): Promise<readonly string[]>;
  };
  readonly runtimeId?: string;
  readonly historyIncomplete?: boolean;
  readonly extensions?: SessionExtensions;
  readonly acceptsSessionTools?: boolean;
  /** 草稿的只读目录查询可以提前开始，不得创建会话或阻塞首条普通消息。 */
  prepareDraft?(
    cwd: string,
    onModels: (models: NonNullable<NewSessionResult["models"]>) => void,
  ): void;
  refreshModels?(cwd: string): Promise<NewSessionResult["models"]>;
  readonly diagnosticScope?: string;
  requestAgentExtension?(
    method: string,
    params?: Readonly<Record<string, unknown>>,
    timeoutMs?: number,
  ): Promise<unknown>;
  readonly sessionId: string | null;
  readonly configOptions: readonly SessionConfigOption[];
  readonly models: NewSessionResult["models"];
  readonly modes: NewSessionResult["modes"];
  readonly isInitialized: boolean;
  refreshForNewSession?(): Promise<boolean>;
  readonly agentInfo: InitializeResult | null;
  readonly supportsFork?: boolean;
  readonly supportsForkCursor?: boolean;
  readonly requiresReplyCursor?: boolean;
  closeSession(): Promise<void>;
  closeRemoteForReload?(): Promise<void>;
  onEvent(listener: (event: SessionEvent) => void): () => void;
  forkSession?(
    sourceId: string,
    cwd: string,
    options?: SessionSetupOptions & {
      readonly cursorId?: string;
      /** 在核验返回身份后、订阅或加载历史前保存回执。 */
      readonly onForkCreated?: (sessionId: string) => Promise<void>;
      readonly beforeDispatch?: () => void;
      /** 用完即弃的副本（只读咨询）：Agent 支持时不落盘。 */
      readonly ephemeral?: boolean;
    },
  ): Promise<NewSessionResult>;
  initialize(options?: SessionRequestOptions): Promise<InitializeResult>;
  newSession(
    cwd: string,
    options?: SessionSetupOptions,
  ): Promise<NewSessionResult>;
  loadSession(
    sessionId: string,
    cwd: string,
    options?: SessionLoadOptions,
  ): Promise<LoadSessionResult>;
  listSessions(
    cwd?: string,
    options?: SessionRequestOptions & { readonly cursor?: string },
  ): Promise<ListSessionsResult>;
  prompt(
    text: string | readonly ContentBlock[],
    options?: SessionRequestOptions & {
      readonly beforeDispatch?: () => void;
      /** 仅在通道完成写入或收到可归属本条消息的受理证据后通知。 */
      readonly afterDispatch?: (receipt?: PromptReceipt) => void;
      /** 准备和排队结束后、写入前复核。失败时不触发派发钩子。 */
      readonly verifyDispatch?: () => Promise<void>;
    },
  ): Promise<PromptResult>;
  cancel(): void;
  setMode(modeId: string, options?: SessionRequestOptions): Promise<void>;
  setModel(
    modelId: string,
    options?: SessionRequestOptions & { readonly fromRefresh?: boolean },
  ): Promise<void>;
  setConfigOption(
    configId: string,
    value: string,
    options?: SessionRequestOptions,
  ): Promise<void>;
}

export interface RuntimeRestoreOptions {
  readonly beforeRestoreCommit?: () => Promise<void>;
  readonly scopeReload?: boolean;
  readonly sessionId: string;
  readonly workspacePath: string;
  readonly modelId: string | null;
  readonly modeId?: string;
  readonly configuration: readonly SessionConfigOption[];
  readonly isCurrent: () => boolean;
  readonly onReplay: (event: SessionEvent) => void;
  /** 恢复时下发的附加 MCP 工具（缺省用会话构造时的清单）。 */
  readonly mcpServers?: readonly McpServer[];
  readonly additionalDirectories?: readonly string[];
}

export interface RuntimeSessionOptions
  extends
    Omit<
      ChannelSessionOptions,
      "clientInfo" | "cancellationGraceMs" | "dialect"
    >,
    AgentDialectHooks {}

export type RuntimePreparationEvent =
  | { readonly kind: "starting"; readonly shared?: boolean }
  | { readonly kind: "handshake" | "ready" }
  | { readonly kind: "failed"; readonly error: string };

export interface RuntimeResources {
  /** 只为当前会话申请候选通道。提交前保持原选择，恢复失败由调用方释放。 */
  openCandidate?(
    revision: number,
    options: RuntimeSessionOptions,
  ): Promise<SessionPort>;
  acceptsSessionTools?(
    agentId: string,
    runtimeId?: string,
    revision?: number,
  ): boolean;
  historyRuntime?(agentId: string, source: string): string;
  retireInactiveAgent?(agentId: string): Promise<void>;
  canDeleteHistory?(agentId: string, source?: string): boolean;
  deleteHistory?(
    adapter: AgentAdapter,
    target: {
      project: string;
      directory: string;
      roots: readonly string[];
      sessionId: string;
    },
  ): Promise<void>;
  selectedRuntime?(agentId: string): string | undefined;
  preloadsSessions?(agentId: string): boolean;
  openHistory?(
    runtimeId: string,
    adapter: AgentAdapter,
    agentKey: string,
    toolPaths: object,
    options: RuntimeSessionOptions,
  ): Promise<SessionPort>;
  readonly selection:
    { readonly agentKey: string; readonly agentId: string } | undefined;
  prepare(
    adapter: AgentAdapter,
    agentKey: string,
    toolPaths: object,
  ): Promise<void>;
  prepareSwitch(
    adapter: AgentAdapter,
    toolPaths: object,
    onConnection?: (event: RuntimePreparationEvent) => void,
    runtimeId?: string,
  ): Promise<number>;
  commitSwitch(revision: number, commitPreference?: () => void): Promise<void>;
  abortSwitch(revision: number): Promise<void>;
  setSelection(agentKey: string, agentId: string): void;
  open(agentKey: string, options?: RuntimeSessionOptions): Promise<SessionPort>;
  openModelProbe(source: SessionPort, adapter: AgentAdapter): SessionPort;
  openBackground?(
    adapter: AgentAdapter,
    toolPaths: object,
    options: RuntimeSessionOptions,
  ): Promise<SessionPort>;
  readProjectHistory(
    session: SessionPort,
    workspacePath: string,
    isCurrent: () => boolean,
  ): Promise<readonly SessionInfo[] | null>;
  has(session: SessionPort): boolean;
  promote(session: SessionPort): void;
  release(
    session: SessionPort,
    options?: { forReload?: boolean },
  ): Promise<void>;
  recover(session: SessionPort): Promise<void>;
  restore(session: SessionPort, options: RuntimeRestoreOptions): Promise<void>;
  close(options?: { force?: boolean }): Promise<void>;
}

/** 通用选择题展示模型。 */
export interface AgentQuestion {
  readonly question: string;
  readonly header: string;
  readonly options: readonly { label: string; description: string }[];
  readonly multiSelect: boolean;
}

/** 一问的答案：选中的 label 列表 + 可选备注。 */
export interface AgentAnswer {
  readonly values: readonly string[];
  readonly note?: string;
}

/** Structured question response supplied by the shared question UI. */
export interface AgentQuestionResult {
  readonly answers?: readonly AgentAnswer[];
  readonly cancelled?: boolean;
}

export type { SessionConfigOption } from "./core/configurationTypes.ts";

export type {
  AgentCommandEntry,
  AgentUsageReport,
  EditPayload,
  McpServerEntry,
  RuntimeSnapshot,
  SubagentProgress,
  SubagentCompaction,
  SubagentToolEvidence,
  SubagentToolRecord,
  SubagentMessage,
  SubagentToolPresentation,
} from "./core/normalizedEvents.ts";
