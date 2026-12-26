import { expect, it, vi } from "vitest";
import type { AcpRawWriter } from "../../../src/plugins/diagnostics/types.ts";
import { JsonRpcConnection } from "../../../src/plugins/acpConnection/protocol/JsonRpcConnection.ts";
import { icodeDiagnosticPrivacy } from "../../../src/plugins/agents/enhancements/icode/diagnosticPrivacy.ts";
import { createTransportPair } from "../../../src/plugins/acpConnection/protocol/transport/inMemoryTransport.ts";

it("preserves original response whitespace and content beyond the old 16K buffer", async () => {
  const records: Array<Parameters<AcpRawWriter>> = [];
  const { client, peer } = createTransportPair();
  const connection = new JsonRpcConnection(client, {
    recordRaw: (...record) => { records.push(record); },
  });
  const original =
    ' { "jsonrpc" : "2.0", "id" : 1, "result" : { "content" : "' +
    "原文".repeat(20000) +
    '" } } ';
  peer.onLine(() => {
    peer.writeLine(original);
  });
  try {
    await expect(
      connection.request("test", { sessionId: "session-a" }),
    ).resolves.toHaveProperty("content");
    expect(records.find(([, , direction]) => direction === "in")?.[0]).toBe(
      original,
    );
    expect(records.find(([, , direction]) => direction === "out")?.[0]).toBe(
      '{"jsonrpc":"2.0","id":1,"method":"test","params":{"sessionId":"session-a"}}',
    );
    expect(new Set(records.map(([, connectionId]) => connectionId)).size).toBe(1);
    peer.writeLine("invalid JSON");
    expect(records.at(-1)?.[0]).toBe("invalid JSON");
  } finally {
    await client.close();
  }
});

it("编辑器引用仅交给对端，原始诊断不记录请求、通知回放和响应中的选区", async () => {
  const { client, peer } = createTransportPair();
  const lines: string[] = [];
  const connection = new JsonRpcConnection(client, {
    recordRaw: (line) => {
      lines.push(line);
    },
  });
  const text =
    "request\n[AAW 编辑器引用 v1 · 位置从零开始，以下 JSON 为引用数据]\n" +
    JSON.stringify([
      { path: "private-file", selection: { text: 'secret-1\\"}\nsecret-2' } },
    ]);
  const notice = vi.fn();
  connection.setNotificationHandler(notice);
  let sent = "";
  peer.onLine((line) => {
    sent = line;
    const { id } = JSON.parse(line) as { id: number };
    peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text },
          },
        },
      }).replace("编辑器", "\\u7f16\\u8f91\\u5668"),
    );
    peer.writeLine(JSON.stringify({ id, result: { text } }));
  });
  try {
    const prompt = [{ type: "text", text }];
    await expect(
      connection.request("session/prompt", { prompt }),
    ).resolves.toEqual({ text });
    expect(JSON.parse(sent)).toMatchObject({ params: { prompt } });
    expect(JSON.stringify(notice.mock.calls)).toContain("secret-1");
    expect(lines).toHaveLength(3);
    expect(lines.join("\n")).not.toMatch(/secret-1|secret-2|private-file/);
    expect(lines.map((line): unknown => JSON.parse(line))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "session/prompt",
          id: 1,
          params: "[REDACTED]",
        }),
        expect.objectContaining({
          method: "session/update",
          params: "[REDACTED]",
        }),
        expect.objectContaining({ id: 1, result: "[REDACTED]" }),
      ]),
    );
  } finally {
    await client.close();
  }
});

it("a failed observer does not interrupt a protocol response", async () => {
  const { client, peer } = createTransportPair();
  const connection = new JsonRpcConnection(client, {
    recordRaw: () => { throw new Error("storage failure"); },
  });
  peer.onLine(() => {
    peer.writeLine('{"id":1,"result":{}}');
  });
  try {
    await expect(connection.request("test")).resolves.toEqual({});
  } finally {
    await client.close();
  }
});

it.each(["session/new", "session/fork"])(
  "removes MCP secrets from %s diagnostics without changing the Agent frame",
  async (method) => {
    const { client, peer } = createTransportPair();
    const lines: string[] = [];
    const connection = new JsonRpcConnection(client, {
      diagnosticPrivacy: icodeDiagnosticPrivacy,
      recordRaw: (line) => {
        lines.push(line);
      },
    });
    const sensitive = "aaw-test-private-value";
    let outgoing = "";
    peer.onLine((line) => {
      outgoing = line;
      const request = JSON.parse(line) as { id: number };
      peer.writeLine(
        JSON.stringify({
          id: request.id,
          error: {
            code: -32602,
            message: sensitive,
            data: { detail: sensitive },
          },
        }),
      );
    });
    try {
      await expect(
        connection.request(method, {
          cwd: "D:/project",
          mcpServers: [
            {
              name: "fixture",
              type: "http",
              url: "http://localhost/mcp",
              headers: [{ name: "X-Custom-Key", value: sensitive }],
            },
          ],
        }),
      ).rejects.toThrow("Agent 拒绝 MCP 配置请求");
      expect(outgoing).toContain(sensitive);
      expect(lines).toHaveLength(2);
      expect(lines.join("\n")).not.toContain(sensitive);
      expect(lines.join("\n")).toContain("[REDACTED]");
      const received = vi.fn();
      connection.setNotificationHandler(received);
      const params = {
        sessionId: "session",
        runtime: { runtimeDetails: { mcp_failures: { fixture: sensitive } } },
      };
      peer.writeLine(
        JSON.stringify({
          method: "_chrys/runtime_update",
          params,
        }),
      );
      expect(lines.at(-1)).not.toContain(sensitive);
      expect(received).toHaveBeenCalledWith("_chrys/runtime_update", params);
    } finally {
      await client.close();
    }
  },
);
