import { describe, expect, it, vi } from "vitest";
import { createTransportPair } from "../../../../src/plugins/acpConnection/protocol/transport/inMemoryTransport.ts";
import { antigravityAgentAdapter } from "../../../../src/plugins/agents/enhancements/antigravity/adapter.ts";
import { parseJsonObject } from "../../../../src/plugins/acpConnection/protocol/framing.ts";
import { codexAgentAdapter } from "../../../../src/plugins/agents/enhancements/codex/adapter.ts";
import { CodexBridgeTransport } from "../../../../src/plugins/agents/enhancements/codex/bridge.ts";
import { builtinAgentAdapters } from "../../../../src/plugins/agents/registry/builtins.ts";

describe("M4 Protocol Contracts (Antigravity & Codex recorded wire fixtures)", () => {
  it("Codex read-only consultation allows read/search commandActions and refuses write/execute", async () => {
    const pair = createTransportPair();
    const bridge = new CodexBridgeTransport(pair.client);
    const sentToUpstream: Record<string, unknown>[] = [];
    const receivedByClient: Record<string, unknown>[] = [];

    bridge.onLine((line) =>
      receivedByClient.push(JSON.parse(line) as Record<string, unknown>),
    );
    pair.peer.onLine((line) => {
      const msg = JSON.parse(line) as Record<string, unknown>;
      sentToUpstream.push(msg);
      if (msg.method === "thread/fork") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { model: "gpt-5.4", thread: { id: "thr_copy_ro" } },
          }),
        );
      } else if (msg.method === "turn/start") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn_ro_1" } },
          }),
        );
      } else if (msg.method === "thread/unsubscribe") {
        pair.peer.writeLine(
          JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }),
        );
      }
    });

    // 1. Fork & switch to read-only
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/fork",
        params: { sessionId: "thr_origin", cwd: "D:/repo" },
      }),
    );
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/set_mode",
        params: { sessionId: "thr_copy_ro", modeId: "read-only" },
      }),
    );
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "session/prompt",
        params: {
          sessionId: "thr_copy_ro",
          prompt: [
            { type: "text", text: "What port does server.ts listen on?" },
          ],
        },
      }),
    );

    // 2. Read-only commandActions -> mapped to kind: "read" and "search"
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          threadId: "thr_copy_ro",
          item: {
            id: "cmd_read",
            type: "commandExecution",
            command: "cat src/server.ts",
            commandActions: [{ type: "read", path: "src/server.ts" }],
          },
        },
      }),
    );
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          threadId: "thr_copy_ro",
          item: {
            id: "cmd_search",
            type: "commandExecution",
            command: "rg listen src/",
            commandActions: [{ type: "search", query: "listen" }],
          },
        },
      }),
    );
    // 3. Mutating / unknown command -> mapped to kind: "execute" (askSessionCopy refuses!)
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          threadId: "thr_copy_ro",
          item: {
            id: "cmd_mut",
            type: "commandExecution",
            command: "echo hack > file.txt",
            commandActions: [
              { type: "unknown", command: "echo hack > file.txt" },
            ],
          },
        },
      }),
    );
    // 4. File change -> mapped to kind: "edit" (askSessionCopy refuses!)
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          threadId: "thr_copy_ro",
          item: { id: "fc_1", type: "fileChange" },
        },
      }),
    );
    // 5. Mixed commandActions (read + unknown) and mutating MCP tool -> fail-closed
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          threadId: "thr_copy_ro",
          item: {
            id: "cmd_mixed",
            type: "commandExecution",
            command: "cat a && rm b",
            commandActions: [{ type: "read" }, { type: "unknown" }],
          },
        },
      }),
    );
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          threadId: "thr_copy_ro",
          item: { id: "mcp_1", type: "mcpToolCall", tool: "find_and_replace" },
        },
      }),
    );

    const toolCalls = receivedByClient
      .filter(
        (m) =>
          m.method === "session/update" &&
          (m.params as { update: { sessionUpdate: string } }).update
            .sessionUpdate === "tool_call",
      )
      .map((m) => {
        const u = (m.params as { update: { toolCallId: string; kind: string } })
          .update;
        return { id: u.toolCallId, kind: u.kind };
      });

    expect(toolCalls).toEqual([
      { id: "cmd_read", kind: "read" },
      { id: "cmd_search", kind: "search" },
      { id: "cmd_mut", kind: "execute" },
      { id: "fc_1", kind: "edit" },
      { id: "cmd_mixed", kind: "execute" },
      { id: "mcp_1", kind: "other" },
    ]);

    // 5. Close copy & verify adapter.deleteSession delegates to host.deleteAgentSession
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "session/close",
        params: { sessionId: "thr_copy_ro" },
      }),
    );
    expect(sentToUpstream.some((m) => m.method === "thread/unsubscribe")).toBe(
      true,
    );

    const deleteAgentSession = vi.fn(async () => {});
    await codexAgentAdapter.deleteSession?.(
      { deleteAgentSession } as never,
      { command: ["codex", "app-server"], cwd: "D:/repo", extraEnv: {} },
      "thr_copy_ro",
    );
    expect(deleteAgentSession).toHaveBeenCalledWith(
      "codex",
      "thr_copy_ro",
      "D:/repo",
    );
  });

  it("Antigravity output needs no custom transport: plain text is ignored, BOM-prefixed and 429 messages parse", () => {
    expect(antigravityAgentAdapter.createTransport).toBeUndefined();
    // 普通文字不是消息，共享层忽略并记警告。
    expect(
      parseJsonObject("[agy] Starting Antigravity ACP 1.5.25..."),
    ).toBeNull();
    const initialize = parseJsonObject(
      `\uFEFF${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: 1, agentInfo: { name: "Antigravity" } },
      })}`,
    ) as { result: { agentInfo: { name: string } } } | null;
    expect(initialize?.result.agentInfo.name).toBe("Antigravity");
    const limited = parseJsonObject(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        error: { code: -32000, message: "429 Too Many Requests" },
      }),
    ) as { error: { message: string } } | null;
    expect(limited?.error.message).toContain("429");
  });

  it("Multi-provider workflow mix (Antigravity + Codex) coexists with isolated launches and 401/429 surfacing", () => {
    const ids = builtinAgentAdapters.map((a) => a.id);
    expect(ids).toContain("antigravity");
    expect(ids).toContain("codex");

    const agLaunch = antigravityAgentAdapter.buildLaunch({
      executablePath: "D:/tools/agy.exe",
      workspacePath: "D:/repo",
    });
    const codexLaunch = codexAgentAdapter.buildLaunch({
      executablePath: "D:/tools/codex.exe",
      workspacePath: "D:/repo",
    });
    expect(agLaunch.command).toEqual(["D:/tools/agy.exe", "acp"]);
    expect(codexLaunch.command).toEqual(["D:/tools/codex.exe", "app-server"]);

    // Codex 401/429 turn failure propagates explicit JSON-RPC error without hanging
    const pair = createTransportPair();
    const bridge = new CodexBridgeTransport(pair.client);
    const clientMsgs: Record<string, unknown>[] = [];
    bridge.onLine((l) =>
      clientMsgs.push(JSON.parse(l) as Record<string, unknown>),
    );
    pair.peer.onLine((line) => {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (msg.method === "thread/start") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr_wf" } },
          }),
        );
      } else if (msg.method === "turn/start") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn_wf" } },
          }),
        );
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "turn/completed",
            params: {
              threadId: "thr_wf",
              turn: {
                id: "turn_wf",
                status: "failed",
                error: { message: "401 Unauthorized" },
              },
            },
          }),
        );
      }
    });

    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/new",
        params: { cwd: "D:/repo", mcpServers: [] },
      }),
    );
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: {
          sessionId: "thr_wf",
          prompt: [{ type: "text", text: "implement step 2" }],
        },
      }),
    );

    const promptErr = clientMsgs.find((m) => m.id === 2);
    expect((promptErr?.error as { message: string })?.message).toContain(
      "401 Unauthorized",
    );
  });
});
