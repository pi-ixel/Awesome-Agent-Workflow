import type {
  ContentBlock,
  Implementation,
  McpServer,
  ToolKind,
  ToolCallStatus,
  PlanEntry,
  RequestPermissionOutcome,
} from "../agent/session.ts";
export type * from "../agent/session.ts";
export { SESSION_FORK_WAIT_MS as ACP_FORK_WAIT_MS } from "../agent/session.ts";

/**
 * ACP wire methods and data shapes used by the Desktop client.
 * Private wire payloads belong to the Agent enhancements.
 * Incoming JSON is narrowed from unknown; unknown notifications remain available.
 */

// ---------------------------------------------------------------------------
// 基础共用类型
// ---------------------------------------------------------------------------

/** JSON-RPC 2.0 消息 id（ACP 实践中为数字或字符串）。 */
export type JsonRpcId = number | string;

/** JSON 值的最小闭环描述（wire 数据以 unknown 进入，此处仅用于构造出站消息）。 */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** JSON-RPC 错误对象（响应中的 error 字段）。 */
export interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/** 线上方法名全集（客户端→agent 与 agent→client）。 */
export const ACP_METHOD = {
  initialize: "initialize",
  sessionNew: "session/new",
  sessionLoad: "session/load",
  sessionFork: "session/fork",
  sessionList: "session/list",
  sessionPrompt: "session/prompt",
  sessionCancel: "session/cancel",
  sessionSetMode: "session/set_mode",
  sessionSetModel: "session/set_model",
  sessionClose: "session/close",
  /** agent→client 请求：权限审批。 */
  sessionRequestPermission: "session/request_permission",
  /** agent→client 通知：会话更新流。 */
  sessionUpdate: "session/update",
} as const;

/** session/fork 的 `_meta` 扩展键：副本用完即弃，Agent 支持时不落盘。 */
export const ACP_EPHEMERAL_META = "aaw/ephemeral";

/** 客户端支持的最新协议版本。 */
export const ACP_PROTOCOL_VERSION = 1;

// ---------------------------------------------------------------------------
// initialize
// ---------------------------------------------------------------------------

export interface FsCapabilities {
  readonly readTextFile: boolean;
  readonly writeTextFile: boolean;
}

export interface ClientCapabilities {
  readonly fs: FsCapabilities;
  readonly session?: { readonly cursors?: Readonly<Record<string, never>> };
}

export interface InitializeRequestParams {
  readonly protocolVersion: number;
  readonly clientCapabilities: ClientCapabilities;
  readonly clientInfo: Implementation;
}

// ---------------------------------------------------------------------------
// session/new | load | list
// ---------------------------------------------------------------------------

export interface NewSessionRequestParams {
  readonly cwd: string;
  readonly mcpServers: readonly McpServer[];
  readonly additionalDirectories?: readonly string[];
}

export interface LoadSessionRequestParams {
  readonly sessionId: string;
  readonly cwd: string;
  readonly mcpServers: readonly McpServer[];
  readonly additionalDirectories?: readonly string[];
}

export interface ListSessionsRequestParams {
  readonly cwd?: string;
  readonly cursor?: string;
  readonly additionalDirectories?: readonly string[];
}

// ---------------------------------------------------------------------------
// session/prompt | cancel | set_mode | set_model | close
// ---------------------------------------------------------------------------

export interface PromptRequestParams {
  readonly sessionId: string;
  readonly prompt: readonly ContentBlock[];
  /** 客户端侧消息 id（回显在响应的 userMessageId）。 */
  readonly messageId?: string;
}

export interface CancelNotificationParams {
  readonly sessionId: string;
}

export interface SetModeRequestParams {
  readonly sessionId: string;
  readonly modeId: string;
}

export interface SetModelRequestParams {
  readonly sessionId: string;
  readonly modelId: string;
}

export interface CloseSessionRequestParams {
  readonly sessionId: string;
}

/** 空响应（set_mode / set_model / close 等成功即无字段）。 */
export type EmptyResult = Record<string, never>;

// ---------------------------------------------------------------------------
// session/update 通知
// ---------------------------------------------------------------------------

/** chunk 类变体共有的 content（宽容形状由 parseChunkText 统一抽取文本）。 */
export interface ContentChunkUpdate {
  readonly sessionUpdate:
    "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk";
  readonly content: unknown;
  readonly messageId?: string;
}

/** 工具调用及更新的已知字段。 */
export interface ToolCallUpdateBase {
  readonly toolCallId: string;
  readonly title?: string;
  readonly kind?: ToolKind;
  readonly status?: ToolCallStatus;
  readonly content?: unknown;
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export type ToolCallSessionUpdate = ToolCallUpdateBase & {
  readonly sessionUpdate: "tool_call";
};

export type ToolCallUpdateSessionUpdate = ToolCallUpdateBase & {
  readonly sessionUpdate: "tool_call_update";
};

export interface PlanSessionUpdate {
  readonly sessionUpdate: "plan";
  readonly entries: readonly PlanEntry[];
}

export interface UsageUpdateSessionUpdate {
  readonly sessionUpdate: "usage_update";
  /** 上下文窗口总 token 数。 */
  readonly size: number;
  /** 当前已占用 token 数。 */
  readonly used: number;
}

export interface SessionInfoUpdate {
  readonly sessionUpdate: "session_info_update";
  /** null 表示清除标题。 */
  readonly title?: string | null;
  readonly updatedAt?: string;
}

export interface CurrentModeUpdate {
  readonly sessionUpdate: "current_mode_update";
  readonly currentModeId: string;
}

/** 原样保留尚未识别的变体。 */
export interface OpaqueSessionUpdate {
  readonly sessionUpdate:
    "available_commands_update" | "config_option_update" | (string & {});
  readonly [key: string]: unknown;
}

export type SessionUpdateVariant =
  | ContentChunkUpdate
  | ToolCallSessionUpdate
  | ToolCallUpdateSessionUpdate
  | PlanSessionUpdate
  | UsageUpdateSessionUpdate
  | SessionInfoUpdate
  | CurrentModeUpdate
  | OpaqueSessionUpdate;

export interface SessionUpdateNotificationParams {
  readonly sessionId: string;
  readonly update: SessionUpdateVariant;
}

// ---------------------------------------------------------------------------
// Private extension wire types live in their adapter modules.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// agent→client 反向请求
// ---------------------------------------------------------------------------

/** `session/request_permission` 请求参数（toolCall 即 ToolCallUpdateBase 形状）。 */
export interface RequestPermissionRequestParams {
  readonly sessionId: string;
  readonly toolCall: ToolCallUpdateBase;
  readonly options: readonly {
    readonly optionId: string;
    readonly name: string;
    readonly kind:
      "allow_once" | "allow_always" | "reject_once" | "reject_always";
  }[];
}

export interface RequestPermissionResult {
  readonly outcome: RequestPermissionOutcome;
}
