import { expect, it } from "vitest";
import { AcpError } from "../../../src/contracts/acp/error.ts";
import {
  AcpClosedError,
  AcpResponseError,
  AcpTimeoutError,
  AcpWriteError,
} from "../../../src/plugins/acpRuntime/service.ts";
import * as connection from "../../../src/plugins/acpConnection/service.ts";
import { AcpWriteError as HostWriteError } from "../../../src/plugins/host/service.ts";
import {
  RuntimeDispatchError,
  SessionClosedError,
  SessionError,
} from "../../../src/plugins/agentRuntime/service.ts";

it("ACP 原始错误类和诊断字段在连接、宿主与运行时出口保持一致", () => {
  expect(AcpWriteError).toBe(HostWriteError);
  expect(AcpWriteError).toBe(connection.AcpWriteError);
  expect(AcpClosedError).toBe(connection.AcpClosedError);
  expect(AcpTimeoutError).toBe(connection.AcpTimeoutError);
  expect(AcpResponseError).toBe(connection.AcpResponseError);

  const cause = new Error("进程退出");
  const closed = new AcpClosedError("断开", cause);
  const write = new AcpWriteError("写入失败", cause);
  const timeout = new AcpTimeoutError("session/prompt", 30_000);
  for (const error of [closed, write, timeout]) {
    expect(error).toBeInstanceOf(AcpError);
    expect(error).toBeInstanceOf(SessionError);
  }
  expect(closed).toMatchObject({
    kind: "closed",
    machineCode: "ACP_CLOSED",
    cause,
  });
  expect(write).toMatchObject({
    kind: "write",
    machineCode: "ACP_WRITE_FAILED",
    cause,
  });
  expect(timeout).toMatchObject({
    kind: "timeout",
    machineCode: "ACP_REQUEST_TIMEOUT",
    method: "session/prompt",
    timeoutMs: 30_000,
  });
  expect(new SessionClosedError("旧连接已失效")).toMatchObject({
    kind: "closed",
  });
});

it.each([
  [-32601, "unsupported"],
  [-32602, "rejected"],
  [-32002, "rejected"],
  [-32603, "response"],
  [-32099, "response"],
] as const)("ACP 响应码 %i 映射为 %s，不丢失附加数据", (code, kind) => {
  const data = { usage: { totalTokens: 17 }, modelId: "test" };
  const error = new AcpResponseError("session/fork", code, "失败", data);
  expect(error).toBeInstanceOf(AcpError);
  expect(error).toBeInstanceOf(SessionError);
  expect(error).toMatchObject({
    kind,
    machineCode: "ACP_RESPONSE_ERROR",
    method: "session/fork",
    jsonRpcCode: code,
    jsonRpcMessage: "失败",
    sessionUnavailable: false,
  });
  expect(error.data).toBe(data);
  expect(error.message).toBe(
    "ACP agent 对 session/fork 返回错误 " + code + "：失败",
  );
});

it("不支持恢复不能成为清理旧会话的依据，即使同时收到缺失标记", () => {
  const unsupported = new AcpResponseError(
    "session/load",
    -32601,
    "Method not found",
    undefined,
    true,
  );
  expect(unsupported).toMatchObject({
    kind: "unsupported",
    sessionUnavailable: false,
  });
  for (const outcome of [
    "unsupported",
    "not_sent",
    "rejected",
    "unknown",
  ] as const) {
    const error = new RuntimeDispatchError(outcome, "请求失败");
    expect(error).toBeInstanceOf(SessionError);
    expect(error).toMatchObject({
      outcome,
      kind: outcome,
      sessionUnavailable: false,
    });
  }
});
