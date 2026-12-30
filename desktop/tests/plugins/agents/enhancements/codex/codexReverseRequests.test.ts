import { describe, expect, it } from "vitest";
import { createTransportPair } from "../../../../../src/plugins/acpConnection/protocol/transport/inMemoryTransport.ts";
import { CodexBridgeTransport } from "../../../../../src/plugins/agents/enhancements/codex/bridge.ts";

type Message = Record<string, unknown>;

/** 按真实 codex `model/list` 的格式：档位与默认档位按模型给出。 */
const effort = (reasoningEffort: string) => ({
  reasoningEffort,
  description: reasoningEffort,
});
const MODELS = [
  {
    id: "gpt-new",
    displayName: "GPT-New",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map(
      effort,
    ),
    defaultReasoningEffort: "low",
    isDefault: true,
  },
  {
    id: "gpt-mini",
    displayName: "GPT-Mini",
    supportedReasoningEfforts: ["low", "medium"].map(effort),
    defaultReasoningEffort: "medium",
  },
];

/** 桥接两端：client 收到的 ACP 行、上游 codex 收到的行；上游对 thread/start、turn/start 给最小应答。 */
function harness() {
  const pair = createTransportPair();
  const bridge = new CodexBridgeTransport(pair.client);
  const toClient: Message[] = [];
  const toCodex: Message[] = [];
  bridge.onLine((line) => toClient.push(JSON.parse(line) as Message));
  pair.peer.onLine((line) => {
    const msg = JSON.parse(line) as Message;
    toCodex.push(msg);
    if (msg.method === "initialize")
      pair.peer.writeLine(
        JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }),
      );
    if (msg.method === "model/list")
      pair.peer.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { data: MODELS },
        }),
      );
    if (msg.method === "thread/start")
      pair.peer.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { thread: { id: "thr_1" } },
        }),
      );
    if (msg.method === "turn/start")
      pair.peer.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { turn: { id: "turn_1" } },
        }),
      );
  });
  const fromCodex = (id: number, method: string, params: Message) =>
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: { threadId: "thr_1", ...params },
      }),
    );
  const fromCodexNotify = (method: string, params: Message) =>
    pair.peer.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method,
        params: { threadId: "thr_1", ...params },
      }),
    );
  const lastToClient = () => toClient[toClient.length - 1]!;
  const reply = (id: unknown, result: unknown) =>
    bridge.writeLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
  const answerTo = (id: number) =>
    toCodex.find((m) => m.id === id && m.method === undefined);
  return {
    bridge,
    toClient,
    toCodex,
    fromCodex,
    fromCodexNotify,
    lastToClient,
    reply,
    answerTo,
  };
}

const allow = (optionId: string) => ({
  outcome: { outcome: "selected", optionId },
});

/** codex 0.172 对未标只读的 MCP 工具发出的审批（实测抓包）。 */
function mcpToolApproval(persist: string[] = ["session", "always"]) {
  return {
    turnId: "turn_1",
    serverName: "aaw-task-board",
    environmentId: null,
    mode: "form",
    _meta: {
      codex_approval_kind: "mcp_tool_call",
      persist,
      tool_name: "board_create_task",
      tool_params: { title: "实测任务" },
    },
    message:
      'Allow the aaw-task-board MCP server to run tool "board_create_task"?',
    requestedSchema: { type: "object", properties: {} },
  };
}

describe("Codex 反向请求转给客户端", () => {
  it("MCP 工具调用审批走权限弹窗，允许、本会话允许、拒绝分别回给 codex", () => {
    const h = harness();
    h.fromCodex(7, "mcpServer/elicitation/request", mcpToolApproval());
    const ask = h.lastToClient();
    expect(ask.method).toBe("session/request_permission");
    expect(ask.params).toMatchObject({
      sessionId: "thr_1",
      toolCall: {
        title: "aaw-task-board · board_create_task",
        kind: "other",
        rawInput: { title: "实测任务" },
      },
    });
    expect(
      (ask.params as { options: { kind: string }[] }).options.map(
        (o) => o.kind,
      ),
    ).toEqual(["allow_once", "allow_always", "reject_once"]);
    h.reply(ask.id, allow("allow_once"));
    expect(h.answerTo(7)?.result).toEqual({
      action: "accept",
      content: null,
      _meta: null,
    });

    h.fromCodex(8, "mcpServer/elicitation/request", mcpToolApproval());
    h.reply(h.lastToClient().id, allow("allow_always"));
    expect(h.answerTo(8)?.result).toEqual({
      action: "accept",
      content: null,
      _meta: { persist: "session" },
    });

    h.fromCodex(9, "mcpServer/elicitation/request", mcpToolApproval());
    h.reply(h.lastToClient().id, allow("reject_once"));
    expect(h.answerTo(9)?.result).toEqual({
      action: "decline",
      content: null,
      _meta: null,
    });
  });

  it("codex 不允许记住时不给「本会话允许」", () => {
    const h = harness();
    h.fromCodex(7, "mcpServer/elicitation/request", mcpToolApproval([]));
    const kinds = (
      h.lastToClient().params as { options: { kind: string }[] }
    ).options.map((o) => o.kind);
    expect(kinds).not.toContain("allow_always");
  });

  it("客户端应答出错时按拒绝回给 codex", () => {
    const h = harness();
    h.fromCodex(7, "mcpServer/elicitation/request", mcpToolApproval());
    h.bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: h.lastToClient().id,
        error: { code: -1, message: "x" },
      }),
    );
    expect(h.answerTo(7)?.result).toEqual({
      action: "decline",
      content: null,
      _meta: null,
    });
  });

  it("沙箱外权限申请：允许时原样授予，可选本会话；拒绝时不授予", () => {
    const h = harness();
    const permissions = { network: { enabled: true }, fileSystem: null };
    h.fromCodex(5, "item/permissions/requestApproval", {
      turnId: "turn_1",
      itemId: "item_5",
      reason: "需要联网安装依赖",
      permissions,
    });
    const ask = h.lastToClient();
    expect(ask.params).toMatchObject({
      toolCall: { title: "需要联网安装依赖", toolCallId: "item_5" },
    });
    h.reply(ask.id, allow("allow_always"));
    expect(h.answerTo(5)?.result).toEqual({
      permissions: { network: { enabled: true } },
      scope: "session",
    });

    h.fromCodex(6, "item/permissions/requestApproval", {
      turnId: "turn_1",
      itemId: "item_6",
      permissions,
    });
    h.reply(h.lastToClient().id, allow("reject_once"));
    expect(h.answerTo(6)?.result).toEqual({ permissions: {}, scope: "turn" });
  });

  it("命令审批只给人看命令、目录和原因，不带内部编号", () => {
    const h = harness();
    h.fromCodex(8, "item/commandExecution/requestApproval", {
      turnId: "turn_1",
      itemId: "item_8",
      command: "npm install",
      cwd: "D:/dev/demo",
      reason: null,
    });
    expect(h.lastToClient().params).toMatchObject({
      toolCall: {
        toolCallId: "item_8",
        title: "npm install",
        kind: "execute",
        rawInput: { command: "npm install", cwd: "D:/dev/demo" },
      },
    });
    const rawInput = (
      h.lastToClient().params as { toolCall: { rawInput: Message } }
    ).toolCall.rawInput;
    expect(Object.keys(rawInput)).toEqual(["command", "cwd"]);
  });

  it("改文件审批带上该条目要改的文件和差异；条目结束后不再沿用", () => {
    const h = harness();
    const changes = [
      { path: "src/a.ts", kind: { type: "update" }, diff: "-a\n+b" },
    ];
    h.fromCodexNotify("item/started", {
      item: { type: "fileChange", id: "item_9", status: "inProgress", changes },
    });
    h.fromCodex(9, "item/fileChange/requestApproval", {
      turnId: "turn_1",
      itemId: "item_9",
      reason: "修正拼写",
    });
    expect(h.lastToClient().params).toMatchObject({
      toolCall: {
        title: "修正拼写",
        kind: "edit",
        rawInput: {
          reason: "修正拼写",
          changes: [{ path: "src/a.ts", diff: "-a\n+b" }],
        },
      },
    });

    h.fromCodexNotify("item/completed", {
      item: { type: "fileChange", id: "item_9", status: "completed", changes },
    });
    h.fromCodex(10, "item/fileChange/requestApproval", {
      turnId: "turn_1",
      itemId: "item_9",
    });
    const toolCall = (
      h.lastToClient().params as { toolCall: { rawInput: Message } }
    ).toolCall;
    expect(toolCall.rawInput).toEqual({});
  });

  it("MCP 服务的普通表单转成 ACP 表单，填写结果原样回给 codex", () => {
    const h = harness();
    const requestedSchema = {
      type: "object",
      properties: { name: { type: "string", title: "名字" } },
    };
    h.fromCodex(3, "mcpServer/elicitation/request", {
      serverName: "x",
      mode: "form",
      _meta: null,
      message: "填写名字",
      requestedSchema,
    });
    const ask = h.lastToClient();
    expect(ask.method).toBe("elicitation/create");
    expect(ask.params).toEqual({
      sessionId: "thr_1",
      mode: "form",
      message: "填写名字",
      requestedSchema,
    });
    h.reply(ask.id, { action: "accept", content: { name: "AAW" } });
    expect(h.answerTo(3)?.result).toEqual({
      action: "accept",
      content: { name: "AAW" },
      _meta: null,
    });
  });

  it("链接、身份验证类询问直接拒绝", () => {
    const h = harness();
    h.fromCodex(4, "mcpServer/elicitation/request", {
      serverName: "x",
      mode: "url",
      _meta: null,
      message: "打开链接",
      url: "https://example.com",
      elicitationId: "e1",
    });
    expect(h.toClient).toHaveLength(0);
    expect(h.answerTo(4)?.result).toEqual({
      action: "decline",
      content: null,
      _meta: null,
    });
  });

  it("向用户提问转成表单：有选项给单选，回答按问题 id 回给 codex", () => {
    const h = harness();
    h.fromCodex(11, "item/tool/requestUserInput", {
      turnId: "turn_1",
      itemId: "item_11",
      isBlocking: true,
      autoResolutionMs: null,
      questions: [
        {
          id: "db",
          header: "数据库",
          question: "用哪个数据库？",
          isOther: false,
          isSecret: false,
          options: [
            { label: "SQLite", description: "单文件" },
            { label: "Postgres", description: "" },
          ],
        },
      ],
    });
    const ask = h.lastToClient();
    expect(ask.method).toBe("elicitation/create");
    expect(
      (ask.params as { requestedSchema: unknown }).requestedSchema,
    ).toEqual({
      type: "object",
      required: ["db"],
      properties: {
        db: {
          type: "string",
          title: "数据库",
          description: "用哪个数据库？",
          oneOf: [
            { const: "SQLite", title: "SQLite", description: "单文件" },
            { const: "Postgres", title: "Postgres" },
          ],
        },
      },
    });
    h.reply(ask.id, { action: "accept", content: { db: "SQLite" } });
    expect(h.answerTo(11)?.result).toEqual({
      answers: { db: { answers: ["SQLite"] } },
    });
  });

  it("仍不认识的反向请求明确报错，不静默放行", () => {
    const h = harness();
    h.fromCodex(12, "item/tool/call", { tool: "x" });
    expect(h.answerTo(12)?.error).toMatchObject({ code: -32601 });
  });
});

describe("Codex MCP 工具卡片", () => {
  it("输入只给调用参数、结果只给返回的文本，不把整条记录当摘要", () => {
    const pair = createTransportPair();
    const bridge = new CodexBridgeTransport(pair.client);
    const updates: Message[] = [];
    bridge.onLine((line) => {
      const msg = JSON.parse(line) as {
        method?: string;
        params?: { update?: Message };
      };
      if (msg.method === "session/update" && msg.params?.update)
        updates.push(msg.params.update);
    });
    const item = {
      type: "mcpToolCall",
      id: "exec-1",
      server: "aaw-task-board",
      tool: "board_list_tasks",
      arguments: { project: "aaw-mp-test" },
      result: { content: [{ type: "text", text: "共 1 项" }] },
      error: null,
    };
    for (const method of ["item/started", "item/completed"])
      pair.peer.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          params: {
            threadId: "thr_1",
            item: {
              ...item,
              status: method === "item/started" ? "inProgress" : "completed",
            },
          },
        }),
      );
    expect(updates[0]).toMatchObject({
      sessionUpdate: "tool_call",
      title: "board_list_tasks",
      rawInput: { project: "aaw-mp-test" },
    });
    expect(updates[1]).toMatchObject({
      sessionUpdate: "tool_call_update",
      rawOutput: "共 1 项",
    });
  });
});

describe("Codex 会话分支", () => {
  it("只读咨询的副本不落盘，普通分支照常保存", () => {
    const h = harness();
    const fork = (id: number, params: Record<string, unknown>) =>
      h.bridge.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "session/fork",
          params: { sessionId: "thr_src", cwd: "D:/repo", ...params },
        }),
      );
    fork(1, { _meta: { "aaw/ephemeral": true } });
    fork(2, {});
    const forks = h.toCodex
      .filter((m) => m.method === "thread/fork")
      .map((m) => m.params as Record<string, unknown>);
    expect(forks[0]).toMatchObject({
      threadId: "thr_src",
      ephemeral: true,
      excludeTurns: true,
    });
    expect(forks[1]).not.toHaveProperty("ephemeral");
  });
});

describe("Codex 模式与沙箱", () => {
  function startTurn(modeId?: string) {
    const h = harness();
    h.bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/new",
        params: { cwd: "D:/repo" },
      }),
    );
    if (modeId)
      h.bridge.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/set_mode",
          params: { sessionId: "thr_1", modeId },
        }),
      );
    h.bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "session/prompt",
        params: { sessionId: "thr_1", prompt: [{ type: "text", text: "hi" }] },
      }),
    );
    return {
      thread: h.toCodex.find((m) => m.method === "thread/start")?.params,
      turn: h.toCodex.find((m) => m.method === "turn/start")?.params,
    };
  }

  it("默认模式改动前要审批：只读沙箱 + 按需申请，「每次询问」才拦得住改文件", () => {
    const { thread, turn } = startTurn();
    expect(thread).toMatchObject({
      approvalPolicy: "on-request",
      sandbox: "read-only",
    });
    expect(turn).toMatchObject({
      approvalPolicy: "on-request",
      sandboxPolicy: { type: "readOnly" },
    });
  });

  it("只读模式不给申请放开的机会", () => {
    const { turn } = startTurn("read-only");
    expect(turn).toMatchObject({
      approvalPolicy: "never",
      sandboxPolicy: { type: "readOnly" },
    });
  });

  it("自动编辑与全自动同 codex 原生：工作区可写沙箱，区别只在越界时问不问", () => {
    expect(startTurn("auto-edit").turn).toMatchObject({
      approvalPolicy: "on-request",
      sandboxPolicy: { type: "workspaceWrite" },
    });
    expect(startTurn("full-auto").turn).toMatchObject({
      approvalPolicy: "never",
      sandboxPolicy: { type: "workspaceWrite" },
    });
  });

  it("推理强度只收当前模型支持的档位，不认得的当场报错、不留到下一轮", () => {
    const h = harness();
    h.bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {},
      }),
    );
    const send = (id: number, configId: string, value: string) =>
      h.bridge.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "session/set_config_option",
          params: { sessionId: "thr_1", configId, value },
        }),
      );
    send(11, "reasoning_effort", "turbo");
    send(12, "verbosity", "high");
    send(13, "reasoning_effort", "high");
    const reply = (id: number) => h.toClient.find((m) => m.id === id);
    expect(reply(11)).toHaveProperty("error");
    expect(reply(12)).toHaveProperty("error");
    expect(reply(13)).toHaveProperty("result");
  });

  it("任何模式都只发 codex 认得的审批策略，且不关沙箱", () => {
    for (const mode of [
      "default",
      "auto-edit",
      "full-auto",
      "read-only",
      "plan",
    ]) {
      const turn = startTurn(mode).turn as Record<string, unknown> | undefined;
      expect(["untrusted", "on-request", "never"]).toContain(
        turn?.approvalPolicy,
      );
      expect(turn?.sandboxPolicy).not.toEqual({ type: "dangerFullAccess" });
    }
  });
});

describe("Codex 模型与推理强度", () => {
  const send = (
    h: ReturnType<typeof harness>,
    id: number,
    method: string,
    params: Message = {},
  ) =>
    h.bridge.writeLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  type Option = { currentValue: string; options: { value: string }[] };
  const effortOf = (result: unknown) =>
    (result as { configOptions: Option[] }).configOptions[0] ?? null;

  function opened(initialize = true) {
    const h = harness();
    if (initialize) send(h, 1, "initialize");
    send(h, 2, "session/new", { cwd: "D:/repo" });
    return {
      h,
      session: h.toClient.find((m) => m.id === 2)?.result as Message,
    };
  }

  it("档位和默认档位取自 codex 给的模型清单，新会话用默认模型的默认档位", () => {
    const { h, session } = opened();
    expect(
      h.toCodex.find((m) => m.method === "thread/start")?.params,
    ).toMatchObject({ model: "gpt-new" });
    const level = effortOf(session);
    expect(level?.currentValue).toBe("low");
    expect(level?.options.map((o) => o.value)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("换到不支持当前档位的模型时改用它的默认档位，并通知客户端新档位", () => {
    const { h } = opened();
    send(h, 3, "session/set_config_option", {
      sessionId: "thr_1",
      configId: "reasoning_effort",
      value: "max",
    });
    send(h, 4, "session/set_model", {
      sessionId: "thr_1",
      modelId: "gpt-mini",
    });
    const update = h.toClient
      .filter((m) => m.method === "session/update")
      .map((m) => (m.params as { update: Message }).update)
      .filter((u) => u.sessionUpdate === "config_option_update")
      .at(-1);
    const level = effortOf(update);
    expect(level?.currentValue).toBe("medium");
    expect(level?.options.map((o) => o.value)).toEqual(["low", "medium"]);
    send(h, 5, "session/prompt", {
      sessionId: "thr_1",
      prompt: [{ type: "text", text: "hi" }],
    });
    expect(
      h.toCodex.find((m) => m.method === "turn/start")?.params,
    ).toMatchObject({
      model: "gpt-mini",
      effort: "medium",
    });
  });

  it("拿不到模型清单时不指定模型和档位，交给 codex 自己的默认", () => {
    const { h, session } = opened(false);
    expect(
      h.toCodex.find((m) => m.method === "thread/start")?.params,
    ).not.toHaveProperty("model");
    expect(session.configOptions).toEqual([]);
    send(h, 3, "session/prompt", {
      sessionId: "thr_1",
      prompt: [{ type: "text", text: "hi" }],
    });
    const turn = h.toCodex.find((m) => m.method === "turn/start")?.params;
    expect(turn).not.toHaveProperty("model");
    expect(turn).not.toHaveProperty("effort");
  });

  it("翻译器没处理的通知和请求记进诊断日志，同一种只记一次", () => {
    const h = harness();
    const stderr: string[] = [];
    h.bridge.onStderr((chunk) => stderr.push(chunk));
    h.fromCodexNotify("thread/somethingNew", {});
    h.fromCodexNotify("thread/somethingNew", {});
    h.fromCodex(90, "item/somethingNew/requestApproval", {});
    expect(
      stderr.filter((line) => line.includes("thread/somethingNew")),
    ).toHaveLength(1);
    expect(
      stderr.some((line) => line.includes("item/somethingNew/requestApproval")),
    ).toBe(true);
  });

  it("MCP 服务启动失败记进诊断日志，启动中和已就绪不记", () => {
    const h = harness();
    const stderr: string[] = [];
    h.bridge.onStderr((chunk) => stderr.push(chunk));
    const status = (name: string, value: string, error: string | null = null) =>
      h.fromCodexNotify("mcpServer/startupStatus/updated", {
        name,
        status: value,
        error,
        failureReason: null,
      });
    status("pencil", "starting");
    status("node_repl", "ready");
    status("pencil", "failed", "MCP startup failed: 系统找不到指定的路径。");
    expect(stderr).toEqual([
      "[codex] MCP 服务 pencil 启动失败：MCP startup failed: 系统找不到指定的路径。\n",
    ]);
  });
});

describe("Codex 本轮用量", () => {
  it("一轮里多次调用模型的用量相加，随本轮结果交回（缓存命中单列）", () => {
    const h = harness();
    h.bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/new",
        params: { cwd: "D:/repo" },
      }),
    );
    h.bridge.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: { sessionId: "thr_1", prompt: [{ type: "text", text: "hi" }] },
      }),
    );
    const usage = (input: number, cached: number, output: number) => ({
      tokenUsage: {
        last: {
          inputTokens: input,
          cachedInputTokens: cached,
          outputTokens: output,
          totalTokens: input + output,
        },
        total: {},
        modelContextWindow: 1000,
      },
    });
    const send = (method: string, params: Message) =>
      h.fromCodexNotify(method, params);
    send("thread/tokenUsage/updated", usage(100, 40, 10));
    send("thread/tokenUsage/updated", usage(120, 100, 5));
    send("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    expect(h.toClient.find((m) => m.id === 2)).toMatchObject({
      result: {
        stopReason: "end_turn",
        usage: {
          inputTokens: 80,
          cachedReadTokens: 140,
          outputTokens: 15,
          totalTokens: 235,
        },
      },
    });
  });
});
