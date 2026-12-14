import { AcpError } from "./error.ts";

/** 请求发出后超过配置时限仍未收到响应。 */
export class AcpTimeoutError extends AcpError {
  constructor(
    readonly method: string,
    readonly timeoutMs: number,
  ) {
    super(
      "ACP_REQUEST_TIMEOUT",
      `ACP agent 未在 ${timeoutMs}ms 内应答 ${method}`,
      undefined,
      { kind: "timeout" },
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
    data?: unknown,
    sessionUnavailable = false,
  ) {
    super(
      "ACP_RESPONSE_ERROR",
      `ACP agent 对 ${method} 返回错误 ${jsonRpcCode}：${jsonRpcMessage}`,
      undefined,
      {
        // 其余服务端错误不代表写请求一定没有执行。
        kind:
          jsonRpcCode === -32601
            ? "unsupported"
            : jsonRpcCode === -32602 || jsonRpcCode === -32002
              ? "rejected"
              : "response",
        data,
        sessionUnavailable,
      },
    );
    this.name = "AcpResponseError";
  }
}

/** 进程/通道已关闭仍尝试写入，或等待期间连接断开。 */
export class AcpClosedError extends AcpError {
  constructor(message: string, cause?: unknown) {
    super("ACP_CLOSED", message, cause, { kind: "closed" });
    this.name = "AcpClosedError";
  }
}

/** 底层写入失败（stdin 管道断裂等）。 */
export class AcpWriteError extends AcpError {
  constructor(message: string, cause?: unknown) {
    super("ACP_WRITE_FAILED", message, cause, { kind: "write" });
    this.name = "AcpWriteError";
  }
}
