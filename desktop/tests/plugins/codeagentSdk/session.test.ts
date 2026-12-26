import { mergedReply, sdkMessagePage } from "../../helpers/sdkMessagePage.ts";
import { describe, expect, it, vi } from "vitest";
import { SessionError } from "../../../src/plugins/agentRuntime/service.ts";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import type { RuntimeSessionOptions } from "../../../src/plugins/agentRuntime/types.ts";
import { SdkSession } from "../../../src/plugins/codeagentSdk/sessions/session.ts";
import { SessionInteractions } from "../../../src/plugins/codeagentSdk/sessions/sessionInteractions.ts";
import { createApprovalStore } from "../../../src/plugins/project/interactions/approvalStore.ts";

type Data = Record<string, unknown>;
type Reply = (params: Data) => unknown;

/** 保留旧回调，模拟已排进事件队列、在取消订阅后才送达的消息。 */
async function setup(
  options: RuntimeSessionOptions = {},
  overrides: Record<string, Reply> = {},
  release?: () => Promise<void>,
) {
  const info = {
    id: "s",
    directory: "/p",
    title: "对话",
    time: { created: 10 },
  };
  const replies: Record<string, Reply> = {
    "global.health": () => ({ healthy: true, version: "1.0.0" }),
    "session.create": () => info,
    "session.get": () => info,
    "session.status": () => ({ s: { type: "idle" } }),
    "session.context": () => ({
      session_id: "s",
      token_budget: { used: 0, available: 1000 },
    }),
    "session.messages": () => sdkMessagePage(),
    "session.promptAsync": () => undefined,
    "session.abort": () => true,
    "config.get": () => ({}),
    "config.providers": () => ({ providers: [] }),
    "command.list": () => [],
    "permission.list": () => [],
    "question.list": () => [],
    "question.reply": () => true,
    "question.reject": () => true,
    "permission.reply": () => true,
    ...overrides,
  };
  const request = vi.fn(
    async (method: string, params: Data): Promise<unknown> => {
      const reply = replies[method];
      if (!reply) throw new Error("未预期的操作 " + method);
      return await Promise.resolve(reply(params));
    },
  );
  const unsubscribe = vi.fn();
  let listener: ((value: Data) => void) | undefined;
  const subscribe = vi.fn(
    (_directory: string, receive: (value: Data) => void) => {
      listener = receive;
      return Promise.resolve(unsubscribe);
    },
  );
  const session = new SdkSession({ request, subscribe, release }, options);
  const events: SessionEvent[] = [];
  session.onEvent((event) => events.push(event));
  let serial = 0;
  function emit(type: string, properties: Data = {}, id = "event-" + ++serial) {
    if (!listener) throw new Error("发送前未订阅事件");
    listener({ type, properties: { sessionID: "s", ...properties }, id });
  }
  const calls = (name: string) =>
    request.mock.calls
      .filter(([method]) => method === name)
      .map(([, params]) => params);
  const ended = () => events.filter((event) => event.type === "turn_ended");
  const sent = (count = 1) =>
    vi.waitFor(() => expect(calls("session.promptAsync")).toHaveLength(count), {
      interval: 1,
    });
  const busy = () => emit("session.status", { status: { type: "busy" } });
  const idle = () => emit("session.status", { status: { type: "idle" } });
  await session.initialize();
  return {
    session,
    events,
    emit,
    raw: (event: Data) => listener?.(event),
    request,
    subscribe,
    release,
    unsubscribe,
    calls,
    ended,
    sent,
    busy,
    idle,
  };
}

async function ready(...args: Parameters<typeof setup>) {
  const fixture = await setup(...args);
  await fixture.session.newSession("/p");
  return fixture;
}

function approvals() {
  const store = createApprovalStore();
  const hooks: RuntimeSessionOptions = {
    onPermissionRequest: (sessionId, toolCall, options, request) =>
      store
        .getState()
        .offerPermission({ sessionId, toolCall, options, request }),
    onQuestion: (sessionId, requestId, questions, callerName, signal) =>
      store.getState().offerQuestions({
        sessionId,
        requestId,
        questions,
        callerName,
        signal,
      }),
  };
  return { store, hooks };
}

describe("CodeAgent SDK 会话", () => {
  it.each([
    ["session.list", "SDK_UNSUPPORTED 不支持列表", "unsupported"],
    ["session.get", "SDK_REJECTED 权限不足", "rejected"],
    ["session.create", "SDK_NOT_SENT 未建立连接", "not_sent"],
    ["session.create", "SDK_UNKNOWN 回执丢失", "unknown"],
    ["session.fork", "SDK_REJECTED 参数无效", "rejected"],
    ["session.fork", "SDK_UNKNOWN 回执丢失", "unknown"],
  ] as const)("%s 返回 %s 时只派发一次", async (method, reason, kind) => {
    const f = await setup(
      {},
      {
        [method]: () => Promise.reject(new Error(reason)),
      },
    );
    const request = {
      "session.list": () => f.session.listSessions("/p"),
      "session.get": () => f.session.loadSession("s", "/p"),
      "session.create": () => f.session.newSession("/p"),
      "session.fork": () => f.session.forkSession("s", "/p"),
    }[method]();
    await expect(request).rejects.toBeInstanceOf(SessionError);
    await expect(request).rejects.toMatchObject({
      kind,
      outcome: kind,
      sessionUnavailable: false,
    });
    expect(f.request).toHaveBeenCalledOnce();
    expect(f.calls(method)).toHaveLength(1);
    expect(f.session.sessionId).toBeNull();
    await f.session.closeSession();
  });

  it.each(["cancel", "close", "disconnect"] as const)(
    "SDK 最终核验期间 %s 后迟到的授权不能触发投递",
    async (action) => {
      const f = await ready();
      let release!: () => void;
      const beforeDispatch = vi.fn();
      const afterDispatch = vi.fn();
      const pending = f.session.prompt("不得写出", {
        verifyDispatch: () => new Promise<void>((resolve) => { release = resolve; }),
        beforeDispatch, afterDispatch,
      });
      await vi.waitFor(() => expect(release).toBeDefined());
      if (action === "cancel") {
        f.session.cancel();
        await expect(pending).resolves.toMatchObject({ stopReason: "cancelled" });
      } else {
        const closed = expect(pending).rejects.toThrow();
        if (action === "disconnect") f.emit("transport.disconnected");
        else await f.session.closeSession();
        await closed;
      }
      release();
      await Promise.resolve();
      expect(f.calls("session.promptAsync")).toHaveLength(0);
      expect(beforeDispatch).not.toHaveBeenCalled();
      expect(afterDispatch).not.toHaveBeenCalled();
      await f.session.closeSession();
    },
  );

  it("SDK 在浏览器轮次准备后复查，期间撤权时不发请求", async () => {
    let release!: () => void;
    const f = await ready({
      onPromptStart: () => new Promise<void>((resolve) => { release = resolve; }),
    });
    let enabled = true;
    const verifyDispatch = vi.fn(() =>
      enabled ? Promise.resolve() : Promise.reject(new Error("撤权")));
    const pending = f.session.prompt("请求", { verifyDispatch });
    expect(verifyDispatch).not.toHaveBeenCalled();
    enabled = false;
    release();
    await expect(pending).rejects.toThrow("撤权");
    expect(verifyDispatch).toHaveBeenCalledTimes(1);
    expect(f.calls("session.promptAsync")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("派发前钩子早于原生归属检查，SDK_NOT_SENT 不产生投递回执", async () => {
    const f = await ready({}, {
      "session.promptAsync": () => { throw new Error("SDK_NOT_SENT 归属已变化"); },
    });
    const beforeDispatch = vi.fn();
    const afterDispatch = vi.fn();
    await expect(f.session.prompt("问题", { beforeDispatch, afterDispatch }))
      .rejects.toMatchObject({ outcome: "not_sent" });
    expect(beforeDispatch).toHaveBeenCalledTimes(1);
    expect(afterDispatch).not.toHaveBeenCalled();
    await f.session.closeSession();
  });

  it("SDK 收到受理回执后立即通知投递，事件不重复通知", async () => {
    const f = await ready({}, { "session.promptAsync": () => null });
    const afterDispatch = vi.fn();
    const result = f.session.prompt("问题", { afterDispatch });
    await vi.waitFor(() => expect(afterDispatch).toHaveBeenCalledTimes(1));
    expect(f.ended()).toHaveLength(0);
    f.busy();
    f.idle();
    await result;
    expect(afterDispatch).toHaveBeenCalledTimes(1);
    await f.session.closeSession();
  });

  it.each(["204", "202", "wrong", "missing", "invalid", "rejected"] as const)(
    "忙闲事件结束轮次后的 HTTP 回执仍须确认同一请求实际受理 %s",
    async (kind) => {
      let accept!: (value: unknown) => void;
      const f = await ready({}, {
        "session.promptAsync": () => new Promise<unknown>((resolve) => { accept = resolve; }),
      });
      const afterDispatch = vi.fn();
      const result = f.session.prompt("问题", { afterDispatch });
      await f.sent();
      const requestMessageId = f.calls("session.promptAsync")[0]!.messageID;
      f.busy();
      f.idle();
      await expect(result).resolves.toMatchObject({ stopReason: "end_turn", userMessageId: requestMessageId });
      expect(afterDispatch).not.toHaveBeenCalled();
      const receipt = {
        status: kind === "rejected" ? "rejected" : "started",
        session_id: kind === "wrong" ? "other" : "s",
        message_id: "server",
        prompt_id: kind === "invalid" ? "" : "prompt",
      };
      accept(kind === "204" ? null : kind === "missing" ? undefined : receipt);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (kind === "204" || kind === "202") {
        expect(afterDispatch).toHaveBeenCalledExactlyOnceWith({
          sessionId: "s", requestMessageId,
          messageId: kind === "204" ? requestMessageId : "server",
        });
      } else {
        expect(afterDispatch).not.toHaveBeenCalled();
      }
      expect(f.ended()).toHaveLength(1);
      await f.session.closeSession();
    },
  );

  it("SDK 只认领同一会话本条消息的证据，忙闲状态不证明投递", async () => {
    let accept!: () => void;
    const f = await ready({}, {
      "session.promptAsync": () => new Promise<void>((resolve) => { accept = resolve; }),
    });
    const afterDispatch = vi.fn();
    const result = f.session.prompt("问题", { afterDispatch });
    await f.sent();
    const id = f.calls("session.promptAsync")[0]!.messageID;
    f.busy();
    f.emit("message.updated", { info: { id: "old", role: "user", sessionID: "s" } });
    f.emit("message.updated", { info: { id, role: "user", sessionID: "other" } });
    expect(afterDispatch).not.toHaveBeenCalled();
    f.emit("message.updated", { info: { id, role: "user", sessionID: "s" } });
    expect(afterDispatch).toHaveBeenCalledTimes(1);
    accept();
    f.idle();
    await result;
    expect(afterDispatch).toHaveBeenCalledTimes(1);
    await f.session.closeSession();
  });

  it("先订阅再派发，HTTP 返回前发生的事件也能结束对应轮次", async () => {
    let accept!: () => void;
    const accepted = new Promise<void>((resolve) => {
      accept = resolve;
    });
    const f = await ready({}, { "session.promptAsync": () => accepted });
    const beforeDispatch = vi.fn();
    const result = f.session.prompt("你好", { beforeDispatch });
    await f.sent();
    expect(beforeDispatch).toHaveBeenCalledTimes(1);
    expect(f.subscribe).toHaveBeenCalledWith("/p", expect.any(Function));
    const dispatchIndex = f.request.mock.calls.findIndex(
      ([method]) => method === "session.promptAsync",
    );
    expect(f.subscribe.mock.invocationCallOrder[0]).toBeLessThan(
      f.request.mock.invocationCallOrder[dispatchIndex]!,
    );
    expect(beforeDispatch.mock.invocationCallOrder[0]).toBeLessThan(
      f.request.mock.invocationCallOrder[dispatchIndex]!,
    );
    expect(f.calls("session.promptAsync")).toEqual([
      expect.objectContaining({
        sessionID: "s",
        directory: "/p",
        parts: [{ type: "text", text: "你好" }],
      }),
    ]);
    expect(f.calls("session.promptAsync")[0]?.messageID).toBeTypeOf("string");
    f.busy();
    f.idle();
    f.emit("session.idle");
    accept();
    await expect(result).resolves.toMatchObject({ stopReason: "end_turn" });
    expect(f.ended()).toHaveLength(1);
    await f.session.closeSession();
  });

  it("204 和上一轮迟到的空闲事件均不能结束下一轮", async () => {
    const f = await ready();
    const first = f.session.prompt("一");
    await f.sent();
    expect(f.ended()).toHaveLength(0);
    f.busy();
    f.idle();
    await first;
    const second = f.session.prompt("二");
    await f.sent(2);
    f.emit("session.idle");
    f.idle();
    f.emit("session.status", { sessionID: "other", status: { type: "busy" } });
    f.idle();
    expect(f.ended()).toHaveLength(1);
    f.busy();
    f.idle();
    await expect(second).resolves.toMatchObject({ stopReason: "end_turn" });
    expect(f.ended()).toHaveLength(2);
    expect(f.calls("session.promptAsync")[0]?.messageID).not.toBe(
      f.calls("session.promptAsync")[1]?.messageID,
    );
    await f.session.closeSession();
  });

  it("按事件 ID 去重，保留重复文字，按片段覆盖、删除并分离思考", async () => {
    const f = await ready();
    const result = f.session.prompt("开始");
    await f.sent();
    f.busy();
    const delta = { messageID: "m", partID: "p", field: "text", delta: "哈" };
    f.emit("message.part.delta", { ...delta, sessionID: "other" }, "1");
    f.emit("message.part.delta", delta, "1");
    f.emit("message.part.delta", delta, "1");
    f.emit("message.part.delta", delta, "2");
    const part = { id: "p", messageID: "m", type: "text", text: "哈哈" };
    f.emit("message.part.updated", { part });
    f.emit("message.part.updated", { part: { ...part, text: "您好" } });
    f.emit("message.part.updated", {
      part: { ...part, type: "reasoning", id: "r", text: "想想" },
    });
    f.emit("message.part.removed", { messageID: "m", partID: "p" });
    f.emit("message.part.removed", { messageID: "m", partID: "p" });
    f.idle();
    await result;
    expect(
      f.events.filter((e) => e.type === "agent_message_chunk"),
    ).toMatchObject([
      { text: "哈", partId: "p" },
      { text: "哈", partId: "p" },
      { text: "您好", partId: "p", replace: true },
      { partId: "p", removed: true },
    ]);
    expect(
      f.events.filter((e) => e.type === "agent_thought_chunk"),
    ).toMatchObject([{ text: "想想", partId: "r" }]);
    await f.session.closeSession();
  });

  it("SDK 为 PowerShell 和网页搜索提供结构化类别", async () => {
    const f = await ready();
    const result = f.session.prompt("工具");
    await f.sent();
    f.busy();
    for (const tool of ["powershell", "websearch"])
      f.emit("message.part.updated", {
        part: {
          id: tool,
          messageID: "m",
          type: "tool",
          callID: tool,
          tool,
          state: { status: "completed", input: {}, output: "ok" },
        },
      });
    f.idle();
    await result;
    expect(f.events.filter((e) => e.type === "tool_call")).toMatchObject([
      { kind: "execute" },
      { kind: "fetch" },
    ]);
    await f.session.closeSession();
  });
  it("同一工具的运行与结果更新复用调用标识，重放完整结果不重复展示", async () => {
    const f = await ready();
    const result = f.session.prompt("读取");
    await f.sent();
    f.busy();
    const tool = {
      id: "t",
      messageID: "m",
      type: "tool",
      callID: "c",
      tool: "read",
    };
    const state = { status: "running", input: { path: "a.txt" } };
    f.emit("message.part.updated", { part: { ...tool, state } });
    const completed = {
      part: {
        ...tool,
        state: { ...state, status: "completed", output: "内容" },
      },
    };
    f.emit("message.part.updated", completed);
    f.emit("message.part.updated", completed);
    f.idle();
    await result;
    expect(
      f.events.filter(
        (e) => e.type === "tool_call" || e.type === "tool_call_update",
      ),
    ).toMatchObject([
      {
        type: "tool_call",
        toolCallId: "c",
        kind: "read",
        status: "in_progress",
        rawInput: state.input,
      },
      {
        type: "tool_call_update",
        toolCallId: "c",
        status: "completed",
        rawOutput: "内容",
      },
    ]);
    await f.session.closeSession();
  });

  it("取消只中止当前会话，等实际终态再收尾", async () => {
    const f = await ready();
    const result = f.session.prompt("取消");
    await f.sent();
    f.busy();
    f.session.cancel();
    await vi.waitFor(() =>
      expect(f.calls("session.abort")).toEqual([
        { directory: "/p", sessionID: "s" },
      ]),
    );
    expect(f.ended()).toHaveLength(0);
    f.idle();
    await expect(result).resolves.toMatchObject({ stopReason: "cancelled" });
    expect(f.ended()).toMatchObject([{ stopReason: "cancelled" }]);
    await f.session.closeSession();
  });

  it("保留服务错误，后续空闲通知不能把失败改为成功", async () => {
    const f = await ready();
    const result = f.session.prompt("失败");
    await f.sent();
    f.busy();
    f.emit("session.error", {
      error: { name: "APIError", data: { message: "额度不足" } },
    });
    f.idle();
    await expect(result).rejects.toThrow("额度不足");
    expect(f.ended()).toMatchObject([{ stopReason: null }]);
    expect(f.calls("session.promptAsync")).toHaveLength(1);
    await f.session.closeSession();
  });

  it("明确拒绝后允许用户重新发送，响应丢失后保留未知状态且不重发", async () => {
    const onConnectionFailure = vi.fn();
    let attempt = 0;
    const f = await ready(
      { onConnectionFailure },
      {
        "session.promptAsync": () => {
          throw new Error(
            ++attempt === 1
              ? "SDK_REJECTED CodeAgent HTTP 403"
              : "SDK_UNKNOWN 无法确认",
          );
        },
      },
    );
    await expect(f.session.prompt("第一次")).rejects.toThrow("HTTP 403");
    expect(onConnectionFailure).not.toHaveBeenCalled();
    await expect(f.session.prompt("第二次")).rejects.toThrow("结果未知");
    expect(onConnectionFailure).toHaveBeenCalledTimes(1);
    await expect(f.session.prompt("第三次")).rejects.toThrow("上一轮");
    expect(f.calls("session.promptAsync")).toHaveLength(2);
    expect(f.ended()).toMatchObject([
      { stopReason: null },
      { stopReason: null },
    ]);
    await f.session.closeSession();
  });

  it("已确定使用状态事件后，兼容的旧终态不会误结束正在运行的下一轮", async () => {
    const f = await ready();
    const first = f.session.prompt("第一轮");
    await f.sent();
    f.busy();
    f.idle();
    await first;
    const next = f.session.prompt("第二轮");
    await f.sent(2);
    f.busy();
    f.emit("session.idle");
    f.emit("session.state_changed", { state: "idle" });
    expect(f.ended()).toHaveLength(1);
    f.idle();
    await next;
    expect(f.ended()).toHaveLength(2);
    await f.session.closeSession();
  });

  it("按会话和请求种类隔离同名审批及问答，重复事件只答复一次", async () => {
    const onPermissionRequest = vi.fn(() =>
      Promise.resolve({
        outcome: "selected" as const,
        optionId: "once",
      }),
    );
    const onQuestion = vi.fn(() =>
      Promise.resolve({
        answers: [{ values: ["甲", "乙"] }],
      }),
    );
    const f = await ready({ onPermissionRequest, onQuestion });
    const result = f.session.prompt("确认");
    await f.sent();
    f.busy();
    const permission = {
      id: "r",
      permission: "read",
      patterns: ["a.txt"],
      tool: { callID: "call" },
    };
    const question = {
      id: "r",
      questions: [
        {
          question: "选择",
          header: "问题",
          multiSelect: true,
          options: [
            { label: "甲", description: "一" },
            { label: "乙", description: "二" },
          ],
        },
      ],
    };
    f.emit("permission.asked", { ...permission, sessionID: "other" });
    f.emit("question.asked", { ...question, sessionID: "other" });
    expect(onPermissionRequest).not.toHaveBeenCalled();
    expect(onQuestion).not.toHaveBeenCalled();
    f.emit("permission.asked", permission);
    f.emit("permission.updated", permission);
    f.emit("question.asked", question);
    f.emit("question.asked", question);
    await vi.waitFor(() => {
      expect(f.calls("permission.reply")).toEqual([
        { directory: "/p", requestID: "r", reply: "once" },
      ]);
      expect(f.calls("question.reply")).toEqual([
        { directory: "/p", requestID: "r", answers: [["甲", "乙"]] },
      ]);
    });
    expect(onPermissionRequest).toHaveBeenCalledTimes(1);
    expect(onQuestion).toHaveBeenCalledTimes(1);
    expect(onQuestion).toHaveBeenCalledWith(
      "s",
      "r",
      question.questions,
      null,
      expect.any(AbortSignal),
    );
    f.idle();
    await result;
    await f.session.closeSession();
  });

  it.each([undefined, "call"])(
    "人工审批静置一分钟，事件与列表中的调用标识 %s 及规则形状不同仍只需决定一次",
    async (callID) => {
      vi.useFakeTimers();
      const { store: approval, hooks } = approvals();
      const item = {
        sessionID: "s",
        id: "p",
        permission: "Bash",
        metadata: { command: "pwd" },
      };
      const f = await ready(hooks, {
        "session.status": () => ({ s: { type: "requires_action" } }),
        "permission.list": () => [
          {
            ...item,
            callID: "call",
            patterns: [{ type: "addRules", rules: [] }],
          },
        ],
      });
      const result = f.session.prompt("查看目录");
      try {
        await vi.advanceTimersByTimeAsync(1);
        f.busy();
        f.emit("permission.asked", {
          ...item,
          ...(callID && { tool: { callID } }),
          patterns: [],
        });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(f.calls("permission.list").length).toBeGreaterThan(1);
        expect(f.calls("permission.reply")).toEqual([]);
        expect(approval.getState().pending).toHaveLength(1);
        approval
          .getState()
          .decidePermission(approval.getState().activeId!, "once");
        await vi.advanceTimersByTimeAsync(15_000);
        expect(f.calls("permission.reply")).toEqual([
          { directory: "/p", requestID: "p", reply: "once" },
        ]);
        expect(approval.getState().pending).toHaveLength(0);
      } finally {
        f.idle();
        await result;
        await f.session.closeSession();
        vi.useRealTimers();
      }
    },
  );

  it.each(["事件", "列表"])(
    "%s 先到后只补充 MCP 调用标识，不把人工审批切成自动放行",
    async (first) => {
      const { store, hooks } = approvals();
      const report = vi.fn();
      const request = vi.fn(() => Promise.resolve(true));
      let auto = false;
      const interactions = new SessionInteractions(
        "s",
        "/p",
        { request, subscribe: () => Promise.resolve(() => {}) },
        {
          onPermissionRequest: (...args) =>
            auto
              ? Promise.resolve({ outcome: "selected", optionId: "once" })
              : hooks.onPermissionRequest!(...args),
        },
        vi.fn(),
        null,
        report,
      );
      const item = { sessionID: "s", id: "p", permission: "read" };
      const event = () =>
        interactions.handle("permission.asked", {
          ...item,
          patterns: ["path"],
        });
      const list = () =>
        interactions.reconcile("permission", [{ ...item, callID: "call" }]);
      const [start, repeat] =
        first === "事件" ? ([event, list] as const) : ([list, event] as const);
      start();
      auto = true;
      repeat();
      interactions.handle("permission.updated", {
        ...item,
        patterns: ["path"],
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(request).not.toHaveBeenCalled();
      expect(report).not.toHaveBeenCalled();
      store.getState().decidePermission(store.getState().activeId!, "always");
      await vi.waitFor(() =>
        expect(request).toHaveBeenCalledWith("permission.reply", {
          directory: "/p",
          requestID: "p",
          reply: "always",
        }),
      );
      expect(report).toHaveBeenCalledWith("call", true);
    },
  );

  it.each(["轮询", "恢复"])(
    "%s 读到旧空列表也不能撤回刚收到的审批",
    async (mode) => {
      vi.useFakeTimers();
      const { store, hooks } = approvals();
      const item = { id: "r", permission: "read" };
      const f = await ready(hooks, {
        "session.status": () => ({ s: { type: "requires_action" } }),
        "permission.list": () => {
          f.emit("permission.asked", item);
          return [];
        },
      });
      const result = f.session.prompt("等待确认");
      try {
        await vi.advanceTimersByTimeAsync(1);
        f.busy();
        if (mode === "恢复") {
          f.emit("permission.asked", item);
          await f.session.recover();
        } else await vi.advanceTimersByTimeAsync(3000);
        expect(f.calls("permission.list")).toHaveLength(1);
        expect(store.getState().pending).toHaveLength(1);
        store.getState().decidePermission(store.getState().activeId!, "once");
        await vi.advanceTimersByTimeAsync(1);
        expect(f.calls("permission.reply")).toEqual([
          { directory: "/p", requestID: "r", reply: "once" },
        ]);
      } finally {
        f.idle();
        await result;
        await f.session.closeSession();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    "已答复",
    "停止",
    "服务终止",
    "会话关闭",
    "挂起",
    "清空",
    "列表移除",
  ])("%s 后收回本会话的审批和提问，旧操作不再发往服务", async (action) => {
    const { store, hooks } = approvals();
    const f = await ready(hooks, {
      "session.status": () => ({ s: { type: "requires_action" } }),
    });
    const result = f.session.prompt("确认").catch(() => undefined);
    await f.sent();
    f.busy();
    f.emit("permission.asked", { id: "r", permission: "read" });
    f.emit("question.asked", { id: "r", questions: [] });
    const [first, second] = store.getState().pending;
    expect(first).toMatchObject({
      kind: "permission",
      dismissOptionId: "reject",
    });
    expect(second).toMatchObject({ kind: "questions" });
    if (action === "已答复") {
      f.emit("permission.replied", { requestID: "r" });
      expect(store.getState().pending).toEqual([second]);
      f.emit("question.replied", { requestID: "r" });
    } else if (action === "停止") {
      f.session.cancel();
      f.emit("permission.updated", { id: "late", permission: "read" });
      expect(f.calls("session.abort")).toHaveLength(1);
    } else if (action === "服务终止") {
      f.emit("session.error", { error: { name: "MessageAbortedError" } });
    } else if (action === "会话关闭") await f.session.closeSession();
    else if (action === "列表移除") await f.session.recover();
    else if (action === "挂起") store.getState().suspend();
    else store.getState().clear();
    expect(store.getState().pending).toHaveLength(0);
    store.getState().decidePermission(first!.id, "once");
    store.getState().cancelQuestions(second!.id);
    f.idle();
    await result;
    expect(f.calls("permission.reply")).toEqual([]);
    expect(f.calls("question.reply")).toEqual([]);
    expect(f.calls("question.reject")).toEqual([]);
    await f.session.closeSession();
  });

  it("内部取消不会替用户拒绝，恢复后可再次确认同一审批", async () => {
    const item = { sessionID: "s", id: "p", permission: "read" };
    let isSuspended = true;
    const f = await ready(
      {
        onPermissionRequest: () =>
          Promise.resolve(
            isSuspended
              ? { outcome: "cancelled" }
              : { outcome: "selected", optionId: "reject" },
          ),
      },
      { "permission.list": () => [item] },
    );
    f.emit("permission.asked", item);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.calls("permission.reply")).toEqual([]);
    isSuspended = false;
    await f.session.recover();
    expect(f.calls("permission.reply")).toEqual([
      { directory: "/p", requestID: "p", reply: "reject" },
    ]);
    await f.session.closeSession();
  });

  it("审批恢复后重新生成按钮，旧卡的迟到决策不能答复同名请求", async () => {
    const { store, hooks } = approvals();
    const item = { sessionID: "s", id: "p", permission: "read" };
    const f = await ready(hooks, { "permission.list": () => [item] });
    f.emit("permission.asked", item);
    const old = store.getState().activeId!;
    store.getState().suspend();
    await f.session.recover();
    store.getState().decidePermission(old, "once");
    expect(store.getState().pending).toHaveLength(1);
    store.getState().decidePermission(store.getState().activeId!, "reject");
    await vi.waitFor(() =>
      expect(f.calls("permission.reply")).toEqual([
        { directory: "/p", requestID: "p", reply: "reject" },
      ]),
    );
    await f.session.closeSession();
  });

  it("审批未确认时不重复提交，被取消的问题明确拒绝", async () => {
    const f = await ready(
      { onQuestion: () => Promise.resolve({ cancelled: true }) },
      { "permission.reply": () => false },
    );
    const result = f.session.prompt("确认");
    await f.sent();
    f.busy();
    const request = { id: "r", permission: "read", patterns: ["a.txt"] };
    f.emit("permission.asked", request);
    f.emit("question.asked", {
      id: "q",
      questions: [{ question: "选择", header: "问题", options: [] }],
    });
    await vi.waitFor(() =>
      expect(f.events.some((e) => e.type === "agent_warning")).toBe(true),
    );
    f.emit("permission.updated", request);
    f.idle();
    await result;
    expect(f.calls("permission.reply")).toEqual([
      { directory: "/p", requestID: "r", reply: "reject" },
    ]);
    expect(f.calls("question.reject")).toEqual([
      { directory: "/p", requestID: "q" },
    ]);
    expect(f.calls("question.reply")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("服务端已处理的审批不会被迟到的本地选择覆盖", async () => {
    let select!: () => void;
    const choice = new Promise<void>((resolve) => {
      select = resolve;
    });
    const onPermissionRequest = vi.fn(async () => {
      await choice;
      return { outcome: "selected" as const, optionId: "once" };
    });
    const f = await ready({ onPermissionRequest });
    const result = f.session.prompt("确认");
    await f.sent();
    f.busy();
    f.emit("permission.asked", { id: "r", permission: "read" });
    expect(onPermissionRequest).toHaveBeenCalledTimes(1);
    f.emit("permission.replied", { requestID: "r", reply: "reject" });
    select();
    f.idle();
    await result;
    expect(f.calls("permission.reply")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("发送时映射图片及文件引用并保留顺序", async () => {
    const f = await ready();
    const result = f.session.prompt([
      { type: "text", text: "查看附件" },
      { type: "image", mimeType: "image/png", data: "YWJj" },
      {
        type: "resource_link",
        name: "a.txt",
        uri: "file:///p/a.txt",
        mimeType: "text/plain",
      },
    ]);
    await f.sent();
    expect(f.calls("session.promptAsync")[0]?.parts).toEqual([
      { type: "text", text: "查看附件" },
      { type: "file", url: "data:image/png;base64,YWJj", mime: "image/png" },
      {
        type: "file",
        filename: "a.txt",
        url: "file:///p/a.txt",
        mime: "text/plain",
      },
    ]);
    f.busy();
    f.idle();
    await result;
    await f.session.closeSession();
  });

  it("加载历史依照 before 翻页，只重放当前会话，不产生实时轮次", async () => {
    function entry(i: number) {
      return {
        info: {
          id: "m" + i,
          sessionID: "s",
          role: i % 2 === 0 ? "user" : "assistant",
        },
        parts: [{ id: "p", type: "text", text: String(i) }],
      };
    }
    const f = await setup(
      {},
      {
        "session.messages": ({ before }) =>
          before
            ? sdkMessagePage([entry(0)], null, "m0")
            : sdkMessagePage(
                Array.from({ length: 100 }, (_, i) => entry(i + 1)),
                "m1",
              ),
      },
    );
    await f.session.loadSession("s", "/p");
    expect(f.calls("session.messages")).toMatchObject([
      { directory: "/p", sessionID: "s", limit: 100 },
      { directory: "/p", sessionID: "s", limit: 100, before: "m1" },
    ]);
    const chunks = f.events.filter(
      (e) =>
        e.type === "user_message_chunk" || e.type === "agent_message_chunk",
    );
    expect(chunks).toHaveLength(101);
    expect(chunks.slice(0, 2)).toMatchObject([
      { type: "user_message_chunk", text: "0" },
      { type: "agent_message_chunk", text: "1" },
    ]);
    expect(chunks.at(-1)).toMatchObject({ text: "100" });
    expect(f.ended()).toHaveLength(0);
    expect(f.calls("session.create")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("项目历史只保留本目录的根会话，列表和模型探测不创建会话", async () => {
    const f = await setup(
      {},
      {
        "session.list": () => [
          { id: "s", directory: "/p", title: "当前" },
          { id: "s", directory: "/other", title: "其他项目" },
          { id: "sub", directory: "/p", parentID: "s" },
        ],
        "config.providers": () => ({
          providers: [{ id: "provider", models: { model: { name: "模型" } } }],
        }),
      },
    );
    expect(await f.session.listSessions("/p")).toMatchObject({
      sessions: [{ sessionId: "s", cwd: "/p", title: "当前" }],
    });
    expect(await f.session.refreshModels("/p")).toMatchObject({
      availableModels: [{ modelId: "provider/model", name: "模型" }],
    });
    expect(f.calls("config.providers")).toEqual([{ directory: "/p" }]);
    expect(f.calls("session.create")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("通过命令清单分派斜杠命令，普通输入只使用选中的模型", async () => {
    const f = await ready(
      {},
      {
        "config.providers": () => ({
          providers: [{ id: "provider", models: { model: { name: "模型" } } }],
        }),
        "command.list": () => [{ name: "summary", hints: [] }],
        "session.command": () => ({
          info: { id: "m", sessionID: "s", role: "assistant" },
          parts: [{ id: "p", type: "text", text: "摘要" }],
        }),
      },
    );
    await f.session.setModel("provider/model");
    await expect(f.session.prompt("/summary a.txt")).resolves.toMatchObject({
      stopReason: "end_turn",
    });
    expect(f.calls("session.command")).toMatchObject([
      {
        directory: "/p",
        sessionID: "s",
        command: "summary",
        arguments: "a.txt",
        model: "provider/model",
      },
    ]);
    expect(f.calls("session.promptAsync")).toHaveLength(0);
    const result = f.session.prompt("/unknown");
    await f.sent();
    expect(f.calls("session.promptAsync")).toMatchObject([
      {
        model: { providerID: "provider", modelID: "model" },
        parts: [{ type: "text", text: "/unknown" }],
      },
    ]);
    f.busy();
    f.idle();
    await result;
    await f.session.closeSession();
  });

  it("分叉时发送源会话和消息标识，绑定独立的新会话", async () => {
    const f = await setup(
      {},
      {
        "session.fork": () => ({ id: "fork", parentID: "s", directory: "/p" }),
        "session.messages": () =>
          sdkMessagePage([mergedReply("s", "m", "答复")]),
      },
    );
    const beforeDispatch = vi.fn();
    await f.session.forkSession("s", "/p", { cursorId: "m", beforeDispatch });
    expect(f.calls("session.fork")).toEqual([
      { sessionID: "s", directory: "/p", messageID: "m" },
    ]);
    expect(beforeDispatch).toHaveBeenCalledTimes(1);
    expect(f.session.sessionId).toBe("fork");
    expect(f.calls("session.create")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("扩展只查询已绑定会话，区分未上报的上下文额度与零值", async () => {
    const f = await ready(
      {},
      {
        "session.context": () => ({
          session_id: "s",
          token_budget: { used: 0 },
          compact: { available: false },
        }),
        "session.diff": () => [
          { file: "a", status: "added", additions: 1, patch: "+a" },
        ],
        "session.children": () => [
          { id: "c", parentID: "s", directory: "/p", title: "子任务" },
          { id: "b", parentID: "other", directory: "/p" },
          { id: "d", parentID: "s", directory: "/other" },
        ],
      },
    );
    const extensions = f.session.extensions!;
    expect(extensions.capabilities).toMatchObject({
      command: false,
      context: true,
      diff: true,
      children: true,
    });
    await expect(extensions.context()).resolves.toMatchObject({
      capacity: null,
      used: 0,
      canSummarize: false,
    });
    await expect(extensions.diff("m")).resolves.toMatchObject([
      { file: "a", patch: "+a" },
    ]);
    expect(f.calls("session.diff")).toEqual([
      { sessionID: "s", messageID: "m" },
    ]);
    await expect(extensions.children()).resolves.toMatchObject([
      { sessionId: "c", title: "子任务" },
    ]);
    await expect(extensions.command({ name: "unknown" })).rejects.toMatchObject(
      { outcome: "unsupported" },
    );
    expect(f.calls("session.promptAsync")).toHaveLength(0);
    await f.session.closeSession();
    await expect(extensions.context()).rejects.toMatchObject({
      outcome: "not_sent",
    });
    expect(f.calls("session.context")).toHaveLength(1);
  });

  it("命令只发送一次，压缩与回退在确认后刷新历史及用量，禁止并发写入", async () => {
    const answer = {
      info: { sessionID: "s", id: "m", role: "assistant" },
      parts: [{ type: "text", id: "p", text: "完成" }],
    };
    let hasReverted = false;
    const f = await ready(
      {},
      {
        "command.list": () => [{ name: "summary" }],
        "session.command": () => answer,
        "session.messages": () => sdkMessagePage(hasReverted ? [] : [answer]),
        "session.summarize": () => true,
        "session.revert": () => {
          hasReverted = true;
          return { id: "s", revert: { messageID: "m", partID: "p" } };
        },
      },
    );
    const ext = f.session.extensions!;
    const command = ext.command({ name: "summary", arguments: "file.txt" });
    await expect(
      ext.summarize({ providerId: "a", modelId: "b" }),
    ).rejects.toMatchObject({ outcome: "not_sent" });
    await expect(command).resolves.toMatchObject({ stopReason: "end_turn" });
    expect(f.calls("session.command")).toMatchObject([
      {
        directory: "/p",
        sessionID: "s",
        command: "summary",
        arguments: "file.txt",
      },
    ]);
    await ext.summarize({ providerId: "a", modelId: "b" });
    expect(f.calls("session.summarize")).toEqual([
      {
        directory: "/p",
        sessionID: "s",
        providerID: "a",
        modelID: "b",
        auto: false,
      },
    ]);
    await ext.revert({
      messageId: "m",
      partId: "p",
      confirmedFileChanges: true,
    });
    expect(f.calls("session.revert")).toEqual([
      { directory: "/p", sessionID: "s", messageID: "m", partID: "p" },
    ]);
    expect(f.calls("session.messages")).toHaveLength(2);
    expect(f.calls("session.context")).toHaveLength(3);
    expect(f.calls("config.update")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("扩展写入超时后不自动重试，也不允许继续写入", async () => {
    const f = await ready(
      {},
      {
        "session.summarize": () => {
          throw new Error("SDK_UNKNOWN 响应丢失");
        },
      },
    );
    const ext = f.session.extensions!;
    await expect(
      ext.summarize({ providerId: "a", modelId: "b" }),
    ).rejects.toMatchObject({ outcome: "unknown" });
    await expect(
      ext.revert({ messageId: "m", confirmedFileChanges: true }),
    ).rejects.toMatchObject({ outcome: "not_sent" });
    expect(f.calls("session.summarize")).toHaveLength(1);
    expect(f.calls("session.revert")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("恢复时核对工作目录，不匹配时不读取历史或替换为新会话", async () => {
    const f = await setup(
      {},
      { "session.get": () => ({ id: "s", directory: "/other" }) },
    );
    await expect(f.session.loadSession("s", "/p")).rejects.toThrow();
    expect(f.calls("session.messages")).toHaveLength(0);
    expect(f.calls("session.create")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("重复关闭只释放一次订阅，丢弃旧回调且不删除服务端历史", async () => {
    const onSessionDisposed = vi.fn();
    const f = await ready({ onSessionDisposed });
    await Promise.all([f.session.closeSession(), f.session.closeSession()]);
    const previous = f.events.length;
    f.emit("message.part.delta", {
      messageID: "m",
      partID: "p",
      field: "text",
      delta: "过期",
    });
    expect(f.events).toHaveLength(previous);
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
    expect(onSessionDisposed).toHaveBeenCalledTimes(1);
    expect(f.calls("session.delete")).toHaveLength(0);
  });

  it("未验证隔离能力时阻止动态 MCP 配置进入共享服务", async () => {
    const f = await setup();
    expect(f.session.acceptsSessionTools).toBe(false);
    await expect(
      f.session.newSession("/p", {
        mcpServers: [
          {
            type: "http",
            name: "aaw-remote-project",
            url: "http://127.0.0.1",
            headers: [
              { name: "Authorization", value: "Bearer temporary-secret" },
            ],
          },
        ],
      }),
    ).rejects.toThrow();
    expect(f.calls("session.create")).toHaveLength(0);
    expect(f.calls("mcp.add")).toHaveLength(0);
    expect(JSON.stringify(f.request.mock.calls)).not.toContain(
      "temporary-secret",
    );
    await f.session.closeSession();
  });

  it("即使远程项目只有本机状态目录也拒绝派发", async () => {
    const f = await setup({
      project: { id: "ssh", path: "//aaw-remote/ssh/root" },
    });
    await expect(
      f.session.newSession("/local/remote-projects/ssh"),
    ).rejects.toThrow();
    expect(f.calls("session.create")).toHaveLength(0);
    await f.session.closeSession();
  });
});

it("迟到的旧片段与推理不能激活下一轮，只有本轮消息能与 idle 配对", async () => {
  const f = await ready();
  const result = f.session.prompt("新轮次");
  await f.sent();
  f.emit("message.part.updated", {
    part: { type: "text", id: "p", messageID: "old", text: "旧" },
  });
  f.emit("message.part.delta", {
    messageID: "old",
    partID: "p",
    field: "text",
    delta: "消息",
  });
  f.emit("session.next.reasoning.delta", {
    assistantMessageID: "old",
    reasoningID: "r",
    delta: "旧",
  });
  f.idle();
  expect(f.ended()).toHaveLength(0);
  f.emit("message.updated", {
    info: {
      role: "assistant",
      id: "new",
      parentID: f.calls("session.promptAsync")[0]!.messageID,
    },
  });
  f.idle();
  await expect(result).resolves.toMatchObject({ stopReason: "end_turn" });
  await f.session.closeSession();
});

it.each(["permission", "question"])(
  "%s 答复明确未发出后重新核对允许再次确认，未知结果不自动重发",
  async (kind) => {
    const ask = vi.fn(() =>
      Promise.resolve({
        outcome: "selected" as const,
        optionId: "once",
      }),
    );
    const answer = vi.fn(() =>
      Promise.resolve({ answers: [{ values: ["甲"] }] }),
    );
    const reply = vi
      .fn()
      .mockRejectedValueOnce(new Error("SDK_NOT_SENT 服务离线"))
      .mockRejectedValueOnce(new Error("SDK_UNKNOWN 丢失回执"));
    const item = {
      sessionID: "s",
      id: "r",
      permission: "read",
      questions: [{ question: "选择", options: [] }],
    };
    const f = await ready(
      { onPermissionRequest: ask, onQuestion: answer },
      { [kind + ".reply"]: reply, [kind + ".list"]: () => [item] },
    );
    f.emit(kind + ".asked", item);
    const warnings = () => f.events.filter((e) => e.type === "agent_warning");
    await vi.waitFor(() => expect(warnings()).toHaveLength(1));
    await f.session.recover();
    await vi.waitFor(() => expect(warnings()).toHaveLength(2));
    await f.session.recover();
    expect(reply).toHaveBeenCalledTimes(2);
    expect(kind === "permission" ? ask : answer).toHaveBeenCalledTimes(2);
    await f.session.closeSession();
  },
);

it.each([
  "message.created",
  "message.removed",
  "session.reverted",
  "session.compacted",
])(
  "向前翻页时收到 %s，按变更后快照正序回放，不保留已撤回的内容",
  async (event) => {
    let hasChanged = false;
    const entry = (id: string) => ({
      info: { id, sessionID: "s", role: "assistant" },
      parts: [{ id: "p", type: "text", text: id }],
    });
    const f = await setup(
      {},
      {
        "session.messages": ({ before }) => {
          if (!before)
            return sdkMessagePage(
              hasChanged && event === "message.created"
                ? [entry("m2"), entry("m3")]
                : [entry("m2")],
              "m2",
            );
          if (!hasChanged) {
            hasChanged = true;
            f.emit(
              event,
              event === "message.created"
                ? { info: entry("m3").info }
                : { messageID: event === "session.reverted" ? "m2" : "m1" },
            );
            return sdkMessagePage([entry("m0"), entry("m1")], null, "m1");
          }
          return event === "message.created"
            ? sdkMessagePage([entry("m0"), entry("m1")], null, "m1")
            : sdkMessagePage([entry("m0")], null, "m0");
        },
      },
    );
    await f.session.loadSession("s", "/p");
    expect(
      f.events.flatMap((e) =>
        e.type === "agent_message_chunk" ? [e.text] : [],
      ),
    ).toEqual(
      event === "message.created" ? ["m0", "m1", "m2", "m3"] : ["m0", "m2"],
    );
    expect(f.calls("session.messages")).toHaveLength(4);
    await f.session.closeSession();
  },
);

it("断线后游标失效保留已显示的消息并支持重试，不能重发请求", async () => {
  let isInvalid = true;
  const onConnectionFailure = vi.fn();
  const old = {
    info: { id: "old", sessionID: "s", role: "assistant" },
    parts: [{ id: "p", type: "text", text: "已显示" }],
  };
  const recent = {
    info: { id: "new", sessionID: "s", role: "assistant" },
    parts: [{ id: "p", type: "text", text: "新消息" }],
  };
  const f = await ready(
    { onConnectionFailure },
    {
      "session.messages": ({ before }) => {
        if (!before) return sdkMessagePage([recent], "new");
        return isInvalid
          ? sdkMessagePage()
          : sdkMessagePage([old], null, "old");
      },
    },
  );
  f.emit("message.part.updated", {
    part: { ...old.parts[0], messageID: "old" },
  });
  f.emit("transport.disconnected");
  await vi.waitFor(() =>
    expect(onConnectionFailure).toHaveBeenCalledWith(
      expect.stringMatching(/历史未完整加载.*重试/),
    ),
  );
  const chunks = () =>
    f.events.flatMap((e) => (e.type === "agent_message_chunk" ? [e.text] : []));
  expect(chunks()).toEqual(["已显示"]);
  isInvalid = false;
  await f.session.recover();
  expect(chunks()).toEqual(["已显示", "新消息"]);
  expect(f.calls("session.promptAsync")).toHaveLength(0);
  expect(f.calls("session.create")).toHaveLength(1);
  await f.session.closeSession();
});

it("重连读取旧页时网络短暂中断，只重试读取，不重复投递消息", async () => {
  let hasFailed = false;
  const entry = (id: string) => ({
    info: { id, sessionID: "s", role: "assistant" },
    parts: [{ id: "p", type: "text", text: id }],
  });
  const f = await ready(
    {},
    {
      "session.messages": ({ before }) => {
        if (!before) return sdkMessagePage([entry("m2")], "m2");
        if (!hasFailed) {
          hasFailed = true;
          throw new Error("临时中断");
        }
        return sdkMessagePage([entry("m1")], null, "m1");
      },
    },
  );
  await f.session.recover();
  expect(f.calls("session.messages")).toHaveLength(4);
  expect(
    f.events.flatMap((e) => (e.type === "agent_message_chunk" ? [e.text] : [])),
  ).toEqual(["m1", "m2"]);
  expect(f.calls("session.promptAsync")).toHaveLength(0);
  await f.session.closeSession();
});

it.each(["重连", "压缩", "主动回退"])(
  "%s 收到空历史时，只有已确认回退允许清空消息",
  async (action) => {
    const onConnectionFailure = vi.fn();
    const f = await ready(
      { onConnectionFailure },
      {
        "session.revert": () => ({ id: "s", revert: { messageID: "m" } }),
        "session.summarize": () => true,
      },
    );
    f.emit("message.part.updated", {
      part: { type: "text", id: "p", messageID: "m", text: "已有消息" },
    });
    if (action === "重连") {
      await expect(f.session.recover()).rejects.toThrow("已有历史");
    } else if (action === "压缩") {
      await f.session.extensions!.summarize({ providerId: "a", modelId: "b" });
      expect(onConnectionFailure).toHaveBeenCalledWith(
        expect.stringContaining("已有历史"),
      );
    } else {
      await f.session.extensions!.revert({
        messageId: "m",
        confirmedFileChanges: true,
      });
      expect(onConnectionFailure).not.toHaveBeenCalled();
    }
    expect(
      f.events.filter((e) => e.type === "agent_message_chunk" && e.removed),
    ).toHaveLength(action === "主动回退" ? 1 : 0);
    await f.session.closeSession();
  },
);

it("#737 合并条目的思考、工具和正文按原 ID 接续，重连不重复、不误删", async () => {
  const row = mergedReply("s", "ans", "正文");
  const tool = {
    type: "tool",
    id: "r-ans",
    sessionID: "s",
    messageID: "tool-src",
    callID: "call",
    tool: "read",
    state: { status: "completed" },
  };
  const f = await setup(
    {},
    {
      "session.messages": () =>
        sdkMessagePage([{ ...row, parts: [row.parts[0], tool, row.parts[1]] }]),
    },
  );
  await f.session.loadSession("s", "/p");
  f.emit("message.part.delta", {
    messageID: "raw-ans",
    partID: "r-ans",
    field: "reasoning",
    delta: "续",
  });
  row.parts[0]!.text += "续";
  await f.session.recover();
  expect(
    f.events.filter((e) => e.type === "agent_thought_chunk"),
  ).toMatchObject([
    { text: "思考", messageId: "raw-ans" },
    { text: "续", messageId: "raw-ans" },
  ]);
  expect(
    f.events.filter((e) => e.type === "agent_message_chunk"),
  ).toMatchObject([{ text: "正文" }]);
  expect(
    f.events.filter(
      (e) => e.type === "tool_call" || e.type === "tool_call_update",
    ),
  ).toMatchObject([{ type: "tool_call", toolCallId: "call" }]);
  await f.session.closeSession();
});

it("回放时只接受最新快照，完整历史中消失的消息同步删除", async () => {
  let reads = 0;
  const f = await ready(
    {},
    {
      "session.messages": () => {
        if (++reads === 1)
          f.emit("message.part.updated", {
            part: { type: "text", id: "p", messageID: "m", text: "AB" },
          });
        return sdkMessagePage([
          {
            info: { sessionID: "s", id: "m", role: "assistant" },
            parts: [{ id: "p", type: "text", text: "ABC" }],
          },
        ]);
      },
    },
  );
  f.emit("message.part.updated", {
    part: { type: "text", id: "gone", messageID: "old", text: "旧消息" },
  });
  await f.session.recover();
  expect(reads).toBe(2);
  expect(
    f.events.filter((e) => e.type === "agent_message_chunk"),
  ).toMatchObject([
    { text: "旧消息" },
    { messageId: "old", removed: true },
    { text: "ABC" },
  ]);
  await f.session.closeSession();
});

it("最后一次快照仍有增量时重新绑定，不能静默漏掉结尾", async () => {
  let reads = 0;
  const f = await ready(
    {},
    {
      "session.messages": () => {
        reads++;
        if (reads <= 4)
          f.emit("message.part.delta", {
            messageID: "m",
            partID: "p",
            field: "text",
            delta: "尾",
          });
        return sdkMessagePage([
          {
            info: { sessionID: "s", id: "m", role: "assistant" },
            parts: [
              { id: "p", type: "text", text: reads <= 4 ? "开头" : "开头尾" },
            ],
          },
        ]);
      },
    },
  );
  await f.session.recover();
  expect(
    f.events.filter((e) => e.type === "agent_message_chunk"),
  ).toMatchObject([{ text: "开头尾" }]);
  expect(f.unsubscribe).toHaveBeenCalledTimes(2);
  await f.session.closeSession();
});

it("模型网关连接被拒绝时不暴露内部地址，也不重启本机服务", async () => {
  const f = await ready();
  const result = f.session.prompt("你好");
  await f.sent();
  f.emit("session.error", {
    error: {
      name: "APIError",
      data: { message: "connect ECONNREFUSED internal.example" },
    },
  });
  await expect(result).rejects.toThrow("模型网关");
  expect(JSON.stringify(f.events)).not.toContain("internal.example");
  expect(f.subscribe).toHaveBeenCalledOnce();
  await f.session.closeSession();
});

it.each(["load", "recover"])(
  "持续输出期间 %s 只合并一次文字并保持实时订阅",
  async (mode) => {
    let reads = 0;
    const f = await setup(
      {},
      {
        "session.status": () => ({ s: { type: "busy" } }),
        "session.messages": () => {
          const text = "A".repeat(++reads);
          f.emit("message.part.delta", {
            messageID: "m",
            partID: "p",
            field: "text",
            delta: "A",
          });
          return sdkMessagePage([
            {
              info: { id: "m", sessionID: "s", role: "assistant" },
              parts: [{ id: "p", type: "text", text }],
            },
          ]);
        },
      },
    );
    if (mode === "load") await f.session.loadSession("s", "/p");
    else {
      await f.session.newSession("/p");
      await f.session.recover();
    }
    f.emit("message.part.delta", {
      messageID: "m",
      partID: "p",
      field: "text",
      delta: "B",
    });
    expect(
      f.events
        .flatMap((e) => (e.type === "agent_message_chunk" ? [e.text] : []))
        .join(""),
    ).toBe("A".repeat(reads) + "B");
    expect(reads).toBeLessThanOrEqual(3);
    await f.session.closeSession();
  },
);

it("恢复时本轮失败优先于缓冲的 idle", async () => {
  let sent = false;
  const f = await ready(
    {},
    {
      "session.messages": () => {
        const info = {
          sessionID: "s",
          role: "assistant",
          id: "a",
          parentID: f.calls("session.promptAsync")[0]!.messageID,
          error: { name: "APIError", message: "model rejected" },
        };
        if (!sent) {
          sent = true;
          f.emit("message.updated", { info });
          f.idle();
        }
        return sdkMessagePage([{ info, parts: [] }]);
      },
    },
  );
  const result = f.session.prompt("你好").catch((e: unknown) => e);
  await f.sent();
  f.busy();
  await f.session.recover();
  expect(await result).toMatchObject({ message: "model rejected" });
  expect(f.events.filter((e) => e.type === "agent_error")).toHaveLength(1);
  expect(f.ended()).not.toContainEqual(
    expect.objectContaining({ stopReason: "end_turn" }),
  );
  await f.session.closeSession();
});

it("长会话持续推送消息信息和片段时，只需补读末页", async () => {
  let reads = 0;
  const entry = (i: number) => ({
    info: { id: "m" + i, sessionID: "s", role: "assistant" },
    parts: [
      {
        id: "p" + i,
        type: "text",
        text: i === 100 ? "A".repeat(reads) : "旧内容",
      },
    ],
  });
  const f = await ready(
    {},
    {
      "session.status": () => ({ s: { type: "busy" } }),
      "session.messages": ({ before }) => {
        if (before) return sdkMessagePage([entry(0)], null, "m0");
        reads++;
        const current = entry(100);
        f.emit("message.updated", { info: current.info });
        f.emit("message.part.updated", {
          part: { ...current.parts[0], messageID: "m100" },
        });
        return sdkMessagePage(
          Array.from({ length: 100 }, (_, i) => entry(i + 1)),
          "m1",
        );
      },
    },
  );
  await f.session.recover();
  expect(f.calls("session.messages").map((p) => p.before)).toEqual([
    undefined,
    "m1",
    undefined,
  ]);
  await f.session.closeSession();
});

it("草稿首条斜杠命令只等命令目录，模型目录未返回也能正确派发", async () => {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let providers!: (value: unknown) => void;
  const f = await setup(
    {},
    {
      "command.list": async () => {
        await delayed;
        return [{ name: "summary", hints: [] }];
      },
      "config.providers": () =>
        new Promise((resolve) => {
          providers = resolve;
        }),
      "session.command": () => ({
        info: { id: "a", sessionID: "s", role: "assistant" },
        parts: [],
      }),
    },
  );
  const onModels = vi.fn();
  f.session.prepareDraft("/p", onModels);
  await f.session.newSession("/p");
  const result = f.session.prompt("/summary project");
  await Promise.resolve();
  expect(f.calls("session.command")).toHaveLength(0);
  release();
  await expect(result).resolves.toMatchObject({ stopReason: "end_turn" });
  expect(f.calls("session.command")).toMatchObject([
    { command: "summary", arguments: "project" },
  ]);
  expect(f.calls("session.promptAsync")).toHaveLength(0);
  await f.session.closeSession();
  providers({ providers: [{ id: "p", models: { m: { name: "旧模型" } } }] });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onModels).not.toHaveBeenCalled();
});

it("目录失败与空清单分开，禁止把待确认的命令改作普通提示", async () => {
  const f = await setup(
    {},
    {
      "command.list": () => {
        throw new Error("offline");
      },
      "config.providers": () => {
        throw new Error("offline");
      },
    },
  );
  await f.session.newSession("/p");
  expect(f.session.catalogState).toEqual({
    models: "failed",
    commands: "failed",
  });
  await expect(f.session.prompt("/summary abc")).rejects.toMatchObject({
    outcome: "not_sent",
  });
  expect(f.calls("session.promptAsync")).toHaveLength(0);
  const sent = f.session.prompt("普通消息");
  await f.sent();
  f.busy();
  f.idle();
  await sent;
  await f.session.closeSession();
});
it("模型刷新失败保留有效选项，旧响应不能覆盖新目录", async () => {
  let older!: (value: unknown) => void;
  let calls = 0;
  const f = await setup(
    {},
    {
      "config.providers": () => {
        calls++;
        if (calls === 2)
          return new Promise((resolve) => {
            older = resolve;
          });
        if (calls === 4) throw new Error("offline");
        return { providers: [{ id: "p", models: { new: {} } }] };
      },
    },
  );
  await f.session.newSession("/p");
  const pending = f.session.refreshModels("/p");
  await f.session.refreshModels("/p");
  older({ providers: [{ id: "p", models: { old: {} } }] });
  await pending;
  expect(f.session.models?.availableModels[0]?.modelId).toBe("p/new");
  await expect(f.session.refreshModels("/p")).rejects.toThrow();
  expect(f.session.catalogState).toEqual({
    commands: "ready",
    models: "failed",
  });
  expect(f.session.models?.availableModels[0]?.modelId).toBe("p/new");
  await f.session.closeSession();
});
it("技能与工具按已绑定工作区读取，释放后拒收旧结果", async () => {
  const f = await setup(
    {},
    {
      "session.get": () => ({ id: "s", directory: "/p", workspaceID: "w" }),
      "workspaces.skills": () => [{ name: "写作" }],
      "workspaces.tools": () => [{ id: "files" }, { name: "files" }],
    },
  );
  await f.session.loadSession("s", "/p");
  expect(await f.session.runtimeCatalog.skills()).toEqual(["写作"]);
  expect(await f.session.runtimeCatalog.tools()).toEqual(["files"]);
  expect(f.calls("workspaces.tools")).toEqual([{ workspaceId: "w" }]);
  const pending = f.session.runtimeCatalog.tools();
  await f.session.closeSession();
  await expect(pending).rejects.toThrow("失效");
});

it("多目录订阅接收属于本会话的嵌套消息，拒绝混用其他会话或工作区", async () => {
  const f = await ready(
    {},
    {
      "session.create": () => ({
        id: "s",
        directory: "/p",
        workspaceID: "ws_a",
      }),
    },
  );
  const result = f.session.prompt("你好");
  await f.sent();
  f.busy();
  const part = {
    sessionID: "s",
    messageID: "a",
    type: "text",
    text: "正文",
    id: "p",
  };
  const event = {
    directory: "/p",
    workspace: "default",
    type: "message.part.updated",
    properties: { part },
  };
  f.raw({
    ...event,
    workspace: "ws_b",
    properties: { part: { ...part, id: "x", text: "错误工作区" } },
  });
  f.raw({
    ...event,
    properties: {
      sessionID: "other",
      part: { ...part, id: "y", text: "会话冲突" },
    },
  });
  f.raw({
    ...event,
    properties: {
      part: { ...part, sessionID: "other", id: "z", text: "其他会话" },
    },
  });
  f.raw(event);
  f.idle();
  await result;
  const output = JSON.stringify(f.events);
  expect(output).toContain("正文");
  expect(output).not.toMatch(/错误工作区|会话冲突|其他会话/);
  await f.session.closeSession();
});

it.each([true, false])(
  "受理回执后事件静默，由历史恢复已完成的本轮且不重发或取消，202=%s",
  async (accepted) => {
    vi.useFakeTimers();
    let user: unknown;
    const f = await ready(
      {},
      {
        "session.promptAsync": ({ messageID }) => {
          user = accepted ? "server-user" : messageID;
          return accepted
            ? {
                status: "started",
                session_id: "s",
                message_id: user,
                prompt_id: "prompt",
                workspace_id: "",
              }
            : null;
        },
        "session.messages": () =>
          sdkMessagePage([
            {
              info: {
                id: "a",
                sessionID: "s",
                role: "assistant",
                parentID: user,
                finish: "end_turn",
              },
              parts: [
                {
                  id: "p",
                  messageID: "a",
                  sessionID: "s",
                  type: "text",
                  text: "回复已到",
                },
              ],
            },
          ]),
      },
    );
    try {
      const result = f.session.prompt("继续");
      await vi.advanceTimersByTimeAsync(7000);
      expect(f.ended()).toHaveLength(1);
      await expect(result).resolves.toMatchObject({ stopReason: "end_turn" });
      expect(JSON.stringify(f.events).match(/回复已到/g)).toHaveLength(1);
      expect(f.calls("session.promptAsync")).toHaveLength(1);
      expect(f.calls("session.abort")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      if (!f.ended().length) {
        f.busy();
        f.idle();
      }
      await f.session.closeSession();
    }
  },
);

it.each([true, false])(
  "旧多目录只在历史和草稿就绪后提交补绑，恢复成功 %s",
  async (ok) => {
    const order: string[] = [];
    const f = await setup(
      {
        onSessionReady: () => {
          order.push("ready");
          return ok
            ? Promise.resolve()
            : Promise.reject(new Error("草稿未就绪"));
        },
      },
      {
        "session.get": () => ({
          id: "s",
          directory: "/p",
          workspaceID: "ws_42",
          bindingPending: true,
        }),
        "session.messages": () => {
          order.push("history");
          return sdkMessagePage();
        },
        "session.confirmBinding": () => {
          order.push("commit");
          return null;
        },
      },
    );
    const result = f.session.loadSession("s", "/p");
    if (ok) await result;
    else await expect(result).rejects.toThrow("草稿未就绪");
    expect(order).toEqual(
      ok ? ["history", "ready", "commit"] : ["history", "ready"],
    );
    expect(f.calls("session.confirmBinding")).toEqual(
      ok ? [{ directory: "/p", sessionID: "s" }] : [],
    );
  },
);

it("旧多目录建立本地记录失败时，释放未确认的补绑", async () => {
  const f = await setup(
    {},
    {
      "session.get": () => ({
        id: "s",
        directory: "/p",
        workspaceID: "ws_12",
        bindingPending: true,
      }),
      "session.messages": () => sdkMessagePage(),
      "session.confirmBinding": () => null,
    },
    vi.fn(() => Promise.resolve()),
  );
  await expect(
    f.session.loadSession("s", "/p", {
      additionalDirectories: ["/r"],
      beforeRestoreCommit: () => Promise.reject(new Error("无法建立会话记录")),
    }),
  ).rejects.toThrow("无法建立会话记录");
  expect(f.calls("session.confirmBinding")).toEqual([]);
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.session.sessionId).toBeNull();
});

it("旧多目录补绑时服务先发来审批，不代替原连接答复也不提交", async () => {
  const onPermissionRequest = vi.fn();
  const f = await setup(
    { onPermissionRequest },
    {
      "session.get": () => ({
        id: "s",
        directory: "/p",
        workspaceID: "ws_18",
        bindingPending: true,
      }),
      "session.messages": () => {
        f.emit("permission.asked", {
          id: "unresolved",
          permission: "Bash",
          metadata: { command: "pwd" },
          patterns: [],
        });
        return sdkMessagePage();
      },
    },
    vi.fn(() => Promise.resolve()),
  );
  await expect(
    f.session.loadSession("s", "/p", {
      additionalDirectories: ["/other"],
    }),
  ).rejects.toThrow();
  expect(onPermissionRequest).not.toHaveBeenCalled();
  expect(f.calls("permission.reply")).toEqual([]);
  expect(f.calls("session.confirmBinding")).toEqual([]);
  expect(f.release).toHaveBeenCalledOnce();
});

it("静默检查不能拿上一轮结束本轮，取消后停查且不插入迟到的正文", async () => {
  vi.useFakeTimers();
  let parentID: unknown;
  let complete!: (page: unknown) => void;
  let checks = 0;
  const page = (parent: unknown) =>
    sdkMessagePage([
      {
        info: {
          sessionID: "s",
          id: "late",
          role: "assistant",
          parentID: parent,
          finish: "end_turn",
        },
        parts: [{ id: "p", messageID: "late", type: "text", text: "过期回复" }],
      },
    ]);
  const f = await ready(
    {},
    {
      "session.promptAsync": ({ messageID }) => {
        parentID = messageID;
        return null;
      },
      "session.messages": () =>
        ++checks === 1
          ? page("previous")
          : new Promise((resolve) => {
              complete = resolve;
            }),
    },
  );
  try {
    const result = f.session.prompt("继续");
    await vi.advanceTimersByTimeAsync(9500);
    expect(checks).toBe(2);
    expect(f.ended()).toHaveLength(0);
    f.busy();
    f.session.cancel();
    complete(page(parentID));
    f.idle();
    await result;
    await vi.advanceTimersByTimeAsync(30000);
    expect(checks).toBe(2);
    expect(JSON.stringify(f.events)).not.toContain("过期回复");
    expect(f.calls("session.promptAsync")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    await f.session.closeSession();
  }
});
