import { describe, expect, it, vi } from "vitest";
import { createTransportPair } from "../../../../../src/plugins/acpConnection/protocol/transport/inMemoryTransport.ts";
import { codexAgentAdapter } from "../../../../../src/plugins/agents/enhancements/codex/adapter.ts";
import { CodexBridgeTransport } from "../../../../../src/plugins/agents/enhancements/codex/bridge.ts";
import {
  prepareCodexLaunch,
  resolveCodexExecutable,
} from "../../../../../src/plugins/agents/enhancements/codex/settings.ts";
import {
  executableConfiguration,
  probe,
} from "../../../../../src/plugins/agents/enhancements/codex/settings.ts";
import { builtinAgentAdapters } from "../../../../../src/plugins/agents/registry/builtins.ts";
import { resolveAgentAdapter } from "../../../../../src/plugins/agents/registry/registry.ts";
import type { AgentSettingsAccess } from "../../../../../src/plugins/agents/configuration/types.ts";
import type { HostCommands } from "../../../../../src/plugins/host/types.ts";

/** 把同步实现包成返回 Promise 的模拟函数。 */
function resolving<A extends unknown[], R>(impl: (...args: A) => R) {
  return vi.fn((...args: A) => Promise.resolve(impl(...args)));
}

function createMockHost(overrides: Partial<HostCommands> = {}): HostCommands {
  return {
    pathExists: resolving(() => false),
    runCommand: resolving(() => ({ code: 1, stdout: "", stderr: "" })),
    ...overrides,
  };
}

describe("codex enhancement & CodexBridgeTransport", () => {
  it("registers codex in builtinAgentAdapters and builds codex app-server launch", () => {
    expect(builtinAgentAdapters.map((a) => a.id)).toContain("codex");
    const resolved = resolveAgentAdapter("codex", []);
    expect(resolved?.source).toBe("builtin");
    expect(codexAgentAdapter.buildLaunch({ workspacePath: "D:/repo" })).toEqual(
      {
        command: ["codex", "app-server"],
        cwd: "D:/repo",
        extraEnv: {},
      },
    );
  });

  it("启动时给 Codex 运行的命令带上标记，aaw 据此拒绝循环触发", async () => {
    const createRawTransport = vi.fn(() => Promise.resolve(null));
    const launch = { command: ["codex", "app-server"], cwd: "D:/repo", extraEnv: {} };
    await codexAgentAdapter.createTransport!(launch, { createRawTransport } as unknown as Parameters<NonNullable<typeof codexAgentAdapter.createTransport>>[1]);
    expect(createRawTransport).toHaveBeenCalledWith({
      ...launch,
      command: ["codex", "app-server", "-c", "shell_environment_policy.set.AAW_AGENT=yes"],
    });
  });

  it("resolves Windows extensionless codex path and probes login status badges", async () => {
    const host = createMockHost({
      pathExists: resolving((p: string) => p === "C:/Tools/codex.exe"),
      runCommand: resolving((cmd: string, args: readonly string[]) => {
        if (cmd === "where") {
          return { code: 0, stdout: "C:/Tools/codex.exe\r\n", stderr: "" };
        }
        if (cmd === "C:/Tools/codex.exe" && args[0] === "login") {
          return {
            code: 0,
            stdout: "Logged in as dev@example.com",
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "" };
      }),
    });
    expect(await resolveCodexExecutable("C:/Tools/codex", host)).toBe(
      "C:/Tools/codex.exe",
    );
    const prepared = await prepareCodexLaunch(
      {
        command: ["C:/Tools/codex", "app-server"],
        cwd: "D:/repo",
        extraEnv: {},
      },
      host,
    );
    expect(prepared.command).toEqual(["C:/Tools/codex.exe", "app-server"]);

    const data: Record<string, Record<string, unknown>> = {};
    const state: Record<string, Record<string, unknown>> = {};
    const access: AgentSettingsAccess = {
      getAgentSettings: (id) => data[id] ?? {},
      setAgentSettings: (id, patch) => {
        data[id] = { ...(data[id] ?? {}), ...patch };
      },
      getAgentSettingsState: (id) => state[id] ?? {},
      setAgentSettingsState: (id, patch) => {
        state[id] = { ...(state[id] ?? {}), ...patch };
      },
    };
    const controller = new AbortController();
    await probe(access, host, controller.signal);
    const cfg = executableConfiguration(access, {
      commands: host as never,
      signal: controller.signal,
    });
    expect(cfg.statusBadge).toEqual({
      label: "已登录",
      tone: "ok",
      detail: "C:/Tools/codex.exe",
    });
  });

  it("translates initialize, session/new, prompt delta batching, approval, and turn completion", () => {
    const pair = createTransportPair();
    const bridge = new CodexBridgeTransport(pair.client);
    const receivedByClient: Record<string, unknown>[] = [];
    const sentToUpstream: Record<string, unknown>[] = [];

    bridge.onLine((line) =>
      receivedByClient.push(JSON.parse(line) as Record<string, unknown>),
    );
    pair.peer.onLine((line) => {
      const msg = JSON.parse(line) as Record<string, unknown>;
      sentToUpstream.push(msg);
      if (msg.method === "initialize") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { serverInfo: { version: "0.99.0" } },
          }),
        );
      } else if (msg.method === "model/list") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              data: [
                {
                  id: "gpt-5.4",
                  displayName: "GPT-5.4",
                  supportedReasoningEfforts: [
                    { reasoningEffort: "medium", description: "Balanced" },
                    { reasoningEffort: "high", description: "Deeper" },
                  ],
                  defaultReasoningEffort: "medium",
                  isDefault: true,
                },
              ],
            },
          }),
        );
      } else if (msg.method === "thread/start") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr_1" }, model: "gpt-5.4" },
          }),
        );
      } else if (msg.method === "turn/start") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn_1" } },
          }),
        );
        // Rapid streaming deltas (coalesced before tool approval)
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "item/agentMessage/delta",
            params: { threadId: "thr_1", delta: "Hello " },
          }),
        );
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "item/agentMessage/delta",
            params: { threadId: "thr_1", delta: "Codex!" },
          }),
        );
        // Request approval from client
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 99,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "thr_1", itemId: "cmd_1", command: "npm test" },
          }),
        );
      }
    });

    // 1. initialize
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "aaw-desktop" } },
      }),
    );
    const initResp = receivedByClient.find((m) => m.id === 1);
    expect(initResp).toBeDefined();
    expect((initResp?.result as Record<string, unknown>).protocolVersion).toBe(
      1,
    );

    // 2. session/new
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/new",
        params: { cwd: "D:/repo", mcpServers: [] },
      }),
    );
    const newResp = receivedByClient.find((m) => m.id === 2)?.result as Record<
      string,
      unknown
    >;
    expect(newResp.sessionId).toBe("thr_1");
    const modes = (newResp.modes as { availableModes: { id: string }[] })
      .availableModes;
    expect(modes.map((m) => m.id)).toContain("read-only");

    // 3. set_mode read-only + set_config_option reasoning_effort
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "session/set_mode",
        params: { sessionId: "thr_1", modeId: "read-only" },
      }),
    );
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "session/set_config_option",
        params: {
          sessionId: "thr_1",
          configId: "reasoning_effort",
          value: "high",
        },
      }),
    );

    // 4. prompt
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "session/prompt",
        params: {
          sessionId: "thr_1",
          prompt: [{ type: "text", text: "检查测试" }],
        },
      }),
    );

    // Verify turn/start received camelCase readOnly sandboxPolicy + high effort
    const turnStart = sentToUpstream.find((m) => m.method === "turn/start");
    expect(turnStart?.params).toMatchObject({
      threadId: "thr_1",
      effort: "high",
      sandboxPolicy: { type: "readOnly" },
    });

    // Coalesced text chunk flushed before permission request
    const textChunk = receivedByClient.find(
      (m) =>
        m.method === "session/update" &&
        (m.params as { update: { sessionUpdate: string } }).update
          .sessionUpdate === "agent_message_chunk",
    );
    expect(
      (textChunk?.params as { update: { content: { text: string } } }).update
        .content.text,
    ).toBe("Hello Codex!");

    // Permission request forwarded to client; client replies allow_once -> accept
    const permReq = receivedByClient.find(
      (m) => m.method === "session/request_permission",
    );
    expect(permReq).toBeDefined();
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: permReq!.id,
        result: { outcome: { outcome: "selected", optionId: "allow_once" } },
      }),
    );
    const upstreamApprovalReply = sentToUpstream.find((m) => m.id === 99);
    expect(upstreamApprovalReply?.result).toEqual({ decision: "accept" });

    // Complete turn
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          threadId: "thr_1",
          turn: { id: "turn_1", status: "completed" },
        },
      }),
    );
    const promptResp = receivedByClient.find((m) => m.id === 5);
    expect(promptResp?.result).toEqual({ stopReason: "end_turn" });
  });

  it("handles cancel race before turn/start returns turnId and rejects in-flight prompt on exit", () => {
    const pair = createTransportPair();
    const bridge = new CodexBridgeTransport(pair.client);
    const receivedByClient: Record<string, unknown>[] = [];
    const sentToUpstream: Record<string, unknown>[] = [];
    let turnStartId: unknown;

    bridge.onLine((line) =>
      receivedByClient.push(JSON.parse(line) as Record<string, unknown>),
    );
    pair.peer.onLine((line) => {
      const msg = JSON.parse(line) as Record<string, unknown>;
      sentToUpstream.push(msg);
      if (msg.method === "thread/start") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr_race" } },
          }),
        );
      } else if (msg.method === "turn/start") {
        turnStartId = msg.id;
      }
    });

    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "session/new",
        params: { cwd: "D:/repo", mcpServers: [] },
      }),
    );
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "session/prompt",
        params: {
          sessionId: "thr_race",
          prompt: [{ type: "text", text: "long task" }],
        },
      }),
    );
    // Cancel BEFORE turn/start resolves
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId: "thr_race" },
      }),
    );
    expect(sentToUpstream.some((m) => m.method === "turn/interrupt")).toBe(
      false,
    );

    // Now turn/start responds AND turn/started arrives -> interrupt MUST fire ONCE
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: turnStartId,
        result: { turn: { id: "turn_race_1" } },
      }),
    );
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "turn/started",
        params: { threadId: "thr_race", turn: { id: "turn_race_1" } },
      }),
    );
    const interrupts = sentToUpstream.filter(
      (m) => m.method === "turn/interrupt",
    );
    expect(interrupts).toHaveLength(1);
    expect(interrupts[0]?.params).toEqual({
      threadId: "thr_race",
      turnId: "turn_race_1",
    });

    // Register external onExit handler -> must NOT clobber bridge's own cleanup
    const exitEvents: unknown[] = [];
    bridge.onExit((exit) => exitEvents.push(exit));

    // Process exits unexpectedly -> prompt RPC 11 receives explicit error AND exit handler fires
    pair.peer.exit(1, null);
    const errResp = receivedByClient.find((m) => m.id === 11);
    expect(errResp?.error).toBeDefined();
    expect(exitEvents).toEqual([{ code: 1, signal: null }]);
  });

  it("ends only the commands the interrupted turn left running", () => {
    const pair = createTransportPair();
    const bridge = new CodexBridgeTransport(pair.client);
    const terminated: unknown[] = [];
    const push = (message: object) => pair.peer.writeLine(JSON.stringify({ jsonrpc: "2.0", ...message }));
    const send = (message: object) => bridge.writeLine(JSON.stringify({ jsonrpc: "2.0", ...message }));
    const replies: Record<string, (params: Record<string, unknown>) => unknown> = {
      "thread/start": () => ({ thread: { id: "thr" } }),
      "turn/start": () => ({ turn: { id: "turn" } }),
      "turn/interrupt": () => {
        push({ method: "turn/completed", params: { threadId: "thr", turn: { id: "turn", status: "interrupted" } } });
        return {};
      },
      "thread/backgroundTerminals/list": ({ cursor }) => cursor
        ? { data: [{ itemId: "sleep", processId: "p-sleep" }], nextCursor: null }
        : { data: [{ itemId: "dev-server", processId: "p-server" }, { itemId: "done", processId: "p-done" }], nextCursor: "2" },
      "thread/backgroundTerminals/terminate": (params) => { terminated.push(params); return { terminated: true }; },
    };
    pair.peer.onLine((line) => {
      const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params: Record<string, unknown> };
      const reply = replies[method];
      if (reply) push({ id, result: reply(params) });
    });
    const item = (method: string, id: string) =>
      push({ method, params: { threadId: "thr", item: { id, type: "commandExecution", command: id } } });

    send({ id: 1, method: "session/new", params: { cwd: "D:/repo", mcpServers: [] } });
    send({ id: 2, method: "session/prompt", params: { sessionId: "thr", prompt: [{ type: "text", text: "go" }] } });
    push({ method: "turn/started", params: { threadId: "thr", turn: { id: "turn" } } });
    item("item/started", "done");
    item("item/completed", "done");
    item("item/started", "sleep");
    send({ method: "session/cancel", params: { sessionId: "thr" } });

    expect(terminated).toEqual([{ threadId: "thr", processId: "p-sleep" }]);
  });

  it("multiplexes 3 concurrent sessions with isolated per-thread MCP overrides on one transport", () => {
    // 连接只放行一轮时，下面的会话实际要一个等一个。
    expect(codexAgentAdapter.maxConcurrentRequests).toBeGreaterThanOrEqual(3);
    const pair = createTransportPair();
    const bridge = new CodexBridgeTransport(pair.client);
    const sentToUpstream: Record<string, unknown>[] = [];
    const receivedByClient: Record<string, unknown>[] = [];
    let counter = 1;

    bridge.onLine((line) =>
      receivedByClient.push(JSON.parse(line) as Record<string, unknown>),
    );
    pair.peer.onLine((line) => {
      const msg = JSON.parse(line) as Record<string, unknown>;
      sentToUpstream.push(msg);
      if (msg.method === "thread/start" || msg.method === "thread/fork") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: `thr_${counter++}` } },
          }),
        );
      } else if (msg.method === "thread/resume") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { model: "gpt-5.4" },
          }),
        );
      }
    });

    // 1. Normal session (no MCP)
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 20,
        method: "session/new",
        params: { cwd: "D:/repo", mcpServers: [] },
      }),
    );
    // 2. Workflow session (HTTP MCP with bearer token)
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 21,
        method: "session/new",
        params: {
          cwd: "D:/repo",
          mcpServers: [
            {
              type: "http",
              name: "aaw-workflow",
              url: "http://127.0.0.1:43210/mcp",
              headers: [{ name: "Authorization", value: "Bearer wf-token" }],
            },
          ],
        },
      }),
    );
    // 3. Supervisor session (Stdio MCP with env)
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 22,
        method: "session/load",
        params: {
          sessionId: "ext_sup_1",
          cwd: "D:/repo",
          mcpServers: [
            {
              name: "aaw-supervisor",
              command: "aaw-mcp.exe",
              args: ["--mode", "supervisor"],
              env: [{ name: "AAW_SCOPE", value: "sup" }],
            },
          ],
        },
      }),
    );

    const starts = sentToUpstream.filter((m) => m.method === "thread/start");
    expect(starts).toHaveLength(2);
    expect(
      (starts[0]!.params as Record<string, unknown>).config,
    ).toBeUndefined();
    expect((starts[1]!.params as Record<string, unknown>).config).toEqual({
      "mcp_servers.aaw-workflow": {
        url: "http://127.0.0.1:43210/mcp",
        http_headers: { Authorization: "Bearer wf-token" },
      },
    });

    const resume = sentToUpstream.find((m) => m.method === "thread/resume");
    expect(resume?.params).toMatchObject({
      threadId: "ext_sup_1",
      cwd: "D:/repo",
      config: {
        "mcp_servers.aaw-supervisor": {
          command: "aaw-mcp.exe",
          args: ["--mode", "supervisor"],
          env: { AAW_SCOPE: "sup" },
        },
      },
    });
  });

  it("replays history on session/load, uses thread/unsubscribe on close, and maps declined tools to failed", () => {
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
      if (msg.method === "thread/resume") {
        pair.peer.writeLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              model: "gpt-5.4",
              thread: {
                id: "thr_ext",
                turns: [
                  {
                    items: [
                      {
                        type: "userMessage",
                        content: [{ type: "text", text: "hi" }],
                      },
                      { type: "agentMessage", text: "hello back" },
                    ],
                  },
                ],
              },
            },
          }),
        );
      } else if (msg.method === "thread/unsubscribe") {
        pair.peer.writeLine(
          JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }),
        );
      }
    });

    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 30,
        method: "session/load",
        params: { sessionId: "thr_ext", cwd: "D:/repo" },
      }),
    );

    const updates = receivedByClient.filter(
      (m) => m.method === "session/update",
    );
    expect(updates).toHaveLength(2);
    expect(
      (updates[0]!.params as { update: { sessionUpdate: string } }).update
        .sessionUpdate,
    ).toBe("user_message_chunk");
    expect(
      (updates[1]!.params as { update: { sessionUpdate: string } }).update
        .sessionUpdate,
    ).toBe("agent_message_chunk");

    // Declined tool -> failed with rawOutput
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "item/completed",
        params: {
          threadId: "thr_ext",
          item: {
            id: "cmd_1",
            type: "commandExecution",
            command: "rm -rf /",
            status: "declined",
          },
        },
      }),
    );
    const toolUpdate = receivedByClient.find(
      (m) =>
        m.method === "session/update" &&
        (m.params as { update: { sessionUpdate: string } }).update
          .sessionUpdate === "tool_call_update",
    );
    expect(
      (toolUpdate?.params as { update: { status: string; rawOutput: unknown } })
        .update.status,
    ).toBe("failed");
    expect(
      (toolUpdate?.params as { update: { rawOutput: unknown } }).update
        .rawOutput,
    ).toBeDefined();

    // session/close -> thread/unsubscribe (NOT thread/archive)
    bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 31,
        method: "session/close",
        params: { sessionId: "thr_ext" },
      }),
    );
    expect(sentToUpstream.some((m) => m.method === "thread/unsubscribe")).toBe(
      true,
    );
    expect(sentToUpstream.some((m) => m.method === "thread/archive")).toBe(
      false,
    );
  });
});
