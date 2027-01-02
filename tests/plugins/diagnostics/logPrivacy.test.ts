import { expect, it, vi } from "vitest";
import {
  redactAcpRaw,
  redactContext,
  redactText,
} from "../../../src/shared/logging/logPrivacy.ts";
import { LogSink } from "../../../src/plugins/diagnostics/capture/logSink.ts";

it("日志在进入内存和订阅前移除凭据、正文及 URL 查询", () => {
  const sink = new LogSink();
  const listener = vi.fn();
  sink.subscribeEntry(listener);
  sink.log("error", "acp", "Bearer secret-value", {
    password: "secret",
    nested: { prompt: "chat body", url: "https://example.com/a?token=private" },
    operationId: "op-1",
  });
  const encoded = JSON.stringify(sink.snapshot());
  for (const secret of ["secret-value", "chat body", "token=private"])
    expect(encoded).not.toContain(secret);
  expect(sink.snapshot()[0]?.context.operationId).toBe("op-1");
  expect(listener).toHaveBeenCalledWith(sink.snapshot()[0]);
});
it("循环和深层上下文不会阻断业务日志", () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  expect(() => JSON.stringify(redactContext(circular))).not.toThrow();
});
it("错误字符串中的 JSON 密钥和 Authorization Bearer 被脱敏", () => {
  expect(
    redactText('Authorization: Bearer secret-value {"password":"json-secret"}'),
  ).not.toMatch(/secret-value|json-secret/);
});
it("截断或 Unicode 转义的编辑器引用不能泄漏，普通 prompt 维持原样", () => {
  const marker = "[AAW 编辑器引用 v1";
  const escaped = Array.from(
    marker,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  ).join("");
  const error = "private-selection " + "x".repeat(5000) + escaped;
  expect(redactText(error)).toBe("[REDACTED]");
  expect(redactAcpRaw(error)).toBe("[REDACTED]");
  const ordinary =
    '  { "method":"session/prompt","params":{"text":"\\u7f16\\u8f91器"} } ';
  expect(redactAcpRaw(ordinary)).toBe(ordinary);
});
it("ACP 原文脱敏 MCP 令牌且保留完整诊断报文", () => {
  const raw = JSON.stringify({
    jsonrpc: "2.0",
    method: "session/new",
    params: {
      mcpServers: [
        {
          headers: [{ name: "Authorization", value: "Bearer browser-secret" }],
        },
      ],
      prompt: "x".repeat(5000),
    },
  });
  const sanitized = redactAcpRaw(raw);
  expect(sanitized).not.toContain("browser-secret");
  expect(sanitized).toContain("Bearer [REDACTED]");
  expect(sanitized).toContain("x".repeat(5000));
});
