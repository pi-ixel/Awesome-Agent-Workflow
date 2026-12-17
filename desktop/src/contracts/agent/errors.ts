/** 派发结果未知时必须先核实历史，不能自动重发。 */
export type DispatchOutcome =
  "not_sent" | "rejected" | "unsupported" | "unknown";

export interface SessionErrorDetails {
  readonly kind:
    DispatchOutcome | "timeout" | "closed" | "write" | "response" | "other";
  /** 仅表示服务明确确认原会话不存在，缺少恢复能力不能据此清理。 */
  readonly sessionUnavailable?: boolean;
  readonly data?: unknown;
}

/** 各实现保留自己的诊断信息，调用方按统一的错误含义处理。 */
export class SessionError extends Error {
  readonly kind: SessionErrorDetails["kind"];
  readonly sessionUnavailable: boolean;
  readonly data?: unknown;

  constructor(message: string, details: SessionErrorDetails, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "SessionError";
    this.kind = details.kind;
    this.sessionUnavailable =
      details.kind !== "unsupported" && details.sessionUnavailable === true;
    this.data = details.data;
  }
}

/** 本地连接或会话租约失效。 */
export class SessionClosedError extends SessionError {
  constructor(message: string, cause?: unknown) {
    super(message, { kind: "closed" }, cause);
    this.name = "SessionClosedError";
  }
}
