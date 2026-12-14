import type { ServerRequestHandler } from "../acpConnection/types.ts";
import type {
  InitializeResult,
  RequestPermissionOutcome,
} from "../../contracts/acp/protocol.ts";
import type { AcpSessionEvent } from "./events.ts";
import type {
  AgentParticipantLifecycle,
  RuntimeSessionOptions,
} from "../agentRuntime/types.ts";
export type * from "../agentRuntime/types.ts";
export type {
  SessionPort as AcpSessionPort,
  RuntimeResources as AcpProtocolResources,
  RuntimeSessionOptions as AcpProtocolSessionOptions,
  RuntimeRestoreOptions as AcpProtocolRestoreOptions,
  RuntimePreparationEvent as AcpConnectionPreparationEvent,
} from "../agentRuntime/types.ts";

export interface AcpDialect {
  readonly supportsForkCursor?: (
    capabilities: InitializeResult["agentCapabilities"],
  ) => boolean;
  readonly reusesToolsOnForkReplay?: boolean;
  readonly normalizeConfigOptions?: (raw: unknown) => unknown;
  readonly requireConfigurationConfirmation?: boolean;
  readonly enhanceEvent?: (event: AcpSessionEvent) => AcpSessionEvent;
  /** Extra normalized events derived by an enhancement; raw tool evidence is retained. */
  readonly deriveEvents?: (
    event: AcpSessionEvent,
  ) => readonly AcpSessionEvent[];
  /** Agents without pushed session info may request a bounded list snapshot after prompts. */
  readonly refreshSessionInfoAfterPrompt?: boolean;
  readonly normalizePermissionOutcome?: (
    outcome: RequestPermissionOutcome,
    params: Readonly<Record<string, unknown>>,
  ) => RequestPermissionOutcome;
  /**
   * 私有通知翻译：返回非 null 事件表示该通知已被方言认领；返回 null
   * 交回协议层继续（标准翻译 → unknown_notification 兜底）。
   */
  readonly translateNotification?: (
    method: string,
    params: Readonly<Record<string, unknown>>,
  ) => AcpSessionEvent | null;
  readonly participantFromNotification?: (
    method: string,
    params: Readonly<Record<string, unknown>>,
  ) => AgentParticipantLifecycle | null;
  /**
   * 私有反向请求处理器（按 method 精确匹配）。未命中的方法交回协议层
   * （标准 ACP 反向请求或 -32601 method not found）。
   */
  readonly serverRequestHandlers?: ReadonlyMap<string, ServerRequestHandler>;
}

export interface AcpSessionOptions extends Omit<
  RuntimeSessionOptions,
  "onQuestion" | "onPermissionRequest"
> {
  readonly onPermissionRequest?: RuntimeSessionOptions["onPermissionRequest"];
  readonly dialect?: AcpDialect;
  readonly clientInfo?: { readonly name: string; readonly version?: string };
  readonly cancellationGraceMs?: number;
}
export type ChannelSessionOptions = AcpSessionOptions;
