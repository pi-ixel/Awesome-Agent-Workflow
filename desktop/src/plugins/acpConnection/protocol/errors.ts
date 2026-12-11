import { AcpError } from "../../../contracts/acp/error.ts";

/** 请求发出后超过配置时限仍未收到响应。 */
export class AcpTimeoutError extends AcpError {
  constructor(
    readonly method: string,
    readonly timeoutMs: number,
  ) {
    super(
      "ACP_REQUEST_TIMEOUT",
      `ACP agent 未在 ${timeoutMs}ms 内应答 ${method}`,
    );
    this.name = "AcpTimeoutError";
  }
}

/** agent 对请求返回了 JSON-RPC error。 */
export class AcpResponseError extends AcpError {
  constructor(
    readonly method: string,
    readonly jsonRpcCode: number,
    readonly jsonRpcMessage: string,
    readonly data?: unknown,
    readonly sessionUnavailable = false,
  ) {
    super(
      "ACP_RESPONSE_ERROR",
      `ACP agent 对 ${method} 返回错误 ${jsonRpcCode}：${jsonRpcMessage}`,
    );
    this.name = "AcpResponseError";
  }
}

/** 进程/通道已关闭仍尝试写入，或等待期间连接断开。 */
export class AcpClosedError extends AcpError {
  constructor(message: string, cause?: unknown) {
    super("ACP_CLOSED", message, cause);
    this.name = "AcpClosedError";
  }
}

/** Client does not implement this optional reverse request. */
export class AcpMethodNotFoundError extends AcpError {
  constructor(method: string) {
    super("ACP_METHOD_NOT_FOUND", `method not found: ${method}`);
  }
}

export class AcpCapacityError extends AcpError {
  constructor() {
    super(
      "ACP_CAPACITY",
      "ACP 连接额度已满（最多 4 条），请等待运行中的会话结束后重试",
    );
    this.name = "AcpCapacityError";
  }
}

export function isAcpCapacityError(error: unknown): boolean {
  if (error instanceof AcpCapacityError) return true;
  return (
    error instanceof AggregateError &&
    error.errors.length > 0 &&
    error.errors.every((child: unknown) => isAcpCapacityError(child))
  );
}

/** 启动失败后仍未确认进程退出，物理额度必须保留到清理成功。 */
export class AcpUnconfirmedCleanupError extends Error {
  constructor(
    cause: unknown,
    readonly cleanup: () => Promise<unknown>,
  ) {
    super("ACP 进程清理未确认", { cause });
  }
}

export function unconfirmedCleanup(
  error: unknown,
): (() => Promise<unknown>) | undefined {
  if (error instanceof AcpUnconfirmedCleanupError) return error.cleanup;
  if (error instanceof AggregateError) {
    for (const child of error.errors as unknown[]) {
      const cleanup = unconfirmedCleanup(child);
      if (cleanup) return cleanup;
    }
  }
  return undefined;
}
