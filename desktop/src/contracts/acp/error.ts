import { SessionError, type SessionErrorDetails } from "../agent/errors.ts";

/** ACP 层错误基类：machineCode 供程序分支，message 供日志与人读。 */
export class AcpError extends SessionError {
  constructor(
    readonly machineCode: string,
    message: string,
    cause?: unknown,
    details: SessionErrorDetails = { kind: "other" },
  ) {
    super(message, details, cause);
    this.name = "AcpError";
  }
}
