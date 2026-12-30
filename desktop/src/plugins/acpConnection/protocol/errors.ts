import { AcpError } from "../../../contracts/acp/error.ts";
export {
  AcpClosedError,
  AcpResponseError,
  AcpTimeoutError,
} from "../../../contracts/acp/sessionErrors.ts";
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
