import {
  SessionError,
  type DispatchOutcome,
} from "../../../contracts/agent/errors.ts";

/** 写请求的失败结果。结果未知时先核对历史，绝不自动重发。 */
export class RuntimeDispatchError extends SessionError {
  constructor(
    readonly outcome: DispatchOutcome,
    message: string,
    readonly requiresModelSelection = false,
  ) {
    super(message, { kind: outcome });
    this.name = "RuntimeDispatchError";
  }
}
