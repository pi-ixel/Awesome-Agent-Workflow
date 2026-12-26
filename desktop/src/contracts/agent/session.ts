/** 运行插件与业务共享的会话数据。各协议的请求方法和报文校验保留在适配层。 */
/** 分支界面等候确认的期限，超过后仍接收原请求的结果。 */
export const SESSION_FORK_WAIT_MS = 30_000;

// ---------------------------------------------------------------------------
// 共用消息内容
// ---------------------------------------------------------------------------

/** 文本内容块。 */
export interface TextContentBlock {
  readonly type: "text";
  readonly text: string;
}

/** 允许原样转发其他内容块。 */
export type ContentBlock =
  TextContentBlock | { readonly type: string; readonly [key: string]: unknown };

export interface Implementation {
  readonly name: string;
  readonly version?: string;
}

export interface InitializeResult {
  readonly protocolVersion: number;
  readonly agentInfo: Implementation;
  /** 能力声明保留原始字段，由调用方检查需要的能力。 */
  readonly agentCapabilities: Readonly<Record<string, unknown>>;
}

/** 名值对（环境变量和 HTTP 头共用）。 */
export interface McpNameValue {
  readonly name: string;
  readonly value: string;
}

/** 本地 MCP 命令，参数和环境变量分别保存。 */
export interface McpServerStdio {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: readonly McpNameValue[];
}

/** HTTP MCP 服务及其请求头。 */
export interface McpServerHttp {
  readonly type: "http";
  readonly name: string;
  readonly url: string;
  readonly headers: readonly McpNameValue[];
}

export type McpServer = McpServerStdio | McpServerHttp;

export interface SessionMode {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

/** 会话模式及其当前选项。 */
export interface SessionModeState {
  readonly currentModeId: string;
  readonly availableModes: readonly SessionMode[];
}

export interface ModelInfo {
  readonly maxContextTokens?: number;
  readonly modelId: string;
  readonly name: string;
  readonly description?: string | null;
}

export interface SessionModelState {
  readonly currentModelId: string | null;
  readonly availableModels: readonly ModelInfo[];
}

export interface NewSessionResult {
  readonly sessionId: string;
  readonly modes?: SessionModeState | null;
  readonly models?: SessionModelState | null;
}

export interface LoadSessionResult {
  readonly modes?: SessionModeState | null;
  readonly models?: SessionModelState | null;
}

/** session/list 返回的会话摘要。 */
export interface SessionInfo {
  readonly sessionId: string;
  readonly cwd: string;
  /** 已核验父子关系的原生子会话，可能是后台任务或用户分支。 */
  readonly children?: readonly SessionInfo[];
  readonly additionalDirectories?: readonly string[];
  readonly title?: string | null;
  /** ISO 8601 时间戳。 */
  readonly updatedAt?: string | null;
}

export interface ListSessionsResult {
  readonly sessions: readonly SessionInfo[];
  readonly nextCursor?: string | null;
}

/** Prompt 结束原因。 */
export type StopReason =
  "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

/** Prompt 响应附带的用量字段。 */
export interface PromptUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cachedReadTokens?: number;
}

/** 一条有明确归属的计量记录。仅经运行方核实的整轮才可参与统计。 */
export interface MessageUsage {
  readonly scope: "message" | "step" | "session" | "turn";
  readonly messageId: string;
  readonly stepId?: string;
  readonly modelId?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedReadTokens?: number;
  readonly cachedWriteTokens?: number;
  readonly totalTokens?: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

/** 身份明确的投递回执。服务端可能为本次请求另分配消息 ID。 */
export interface PromptReceipt {
  readonly sessionId: string;
  readonly requestMessageId: string;
  readonly messageId: string;
}

export interface PromptResult {
  readonly modelId?: string;
  readonly stopReason: StopReason;
  readonly usage?: PromptUsage | null;
  readonly userMessageId?: string | null;
}

export type ToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

export type ToolCallStatus = "pending" | "in_progress" | "completed" | "failed";

export type PlanEntryStatus = "pending" | "in_progress" | "completed";
export type PlanEntryPriority = "high" | "medium" | "low";

export interface PlanEntry {
  readonly content: string;
  readonly priority: PlanEntryPriority;
  readonly status: PlanEntryStatus;
}

/** 权限决策：选中某 option，或取消。 */
export type RequestPermissionOutcome =
  | { readonly outcome: "selected"; readonly optionId: string }
  | { readonly outcome: "cancelled" };
