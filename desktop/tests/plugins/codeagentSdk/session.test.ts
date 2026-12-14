import { describe, expect, it, vi } from "vitest";
import { SessionError } from "../../../src/plugins/agentRuntime/service.ts";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import type { RuntimeSessionOptions } from "../../../src/plugins/agentRuntime/types.ts";
import { SdkSession } from "../../../src/plugins/codeagentSdk/sessions/session.ts";

type Data = Record<string, unknown>;
type Reply = (params: Data) => unknown;

/** 保留旧回调，模拟已排进事件队列、在取消订阅后才送达的消息。 */
async function setup(
  options: RuntimeSessionOptions = {},
  overrides: Record<string, Reply> = {},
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
    "session.messages": () => [],
    "session.promptAsync": () => undefined,
    "session.abort": () => true,
    "provider.list": () => ({ all: [], connected: [], default: {} }),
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
  const session = new SdkSession({ request, subscribe }, options);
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
    request,
    subscribe,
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
    expect(onQuestion).toHaveBeenCalledWith("s", "r", question.questions, null);
    f.idle();
    await result;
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

  it("加载历史依照 before 翻页，顺序重放并跳过其他会话，不产生实时轮次", async () => {
    function entry(i: number, sessionID = "s") {
      return {
        info: {
          id: "m" + i,
          sessionID,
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
            ? [entry(0), entry(1, "other")]
            : Array.from({ length: 100 }, (_, i) => entry(i + 1)),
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
        "provider.list": () => ({
          all: [{ id: "provider", models: { model: { name: "模型" } } }],
        }),
      },
    );
    expect(await f.session.listSessions("/p")).toMatchObject({
      sessions: [{ sessionId: "s", cwd: "/p", title: "当前" }],
    });
    expect(await f.session.refreshModels("/p")).toMatchObject({
      availableModels: [{ modelId: "provider/model", name: "模型" }],
    });
    expect(f.calls("provider.list")).toEqual([{ directory: "/p" }]);
    expect(f.calls("session.create")).toHaveLength(0);
    await f.session.closeSession();
  });

  it("通过命令清单分派斜杠命令，普通输入只使用选中的模型", async () => {
    const f = await ready(
      {},
      {
        "provider.list": () => ({
          all: [{ id: "provider", models: { model: { name: "模型" } } }],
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
    const f = await ready(
      {},
      {
        "command.list": () => [{ name: "summary" }],
        "session.command": () => ({
          info: { sessionID: "s", id: "answer", role: "assistant" },
          parts: [{ type: "text", id: "t", text: "完成" }],
        }),
        "session.summarize": () => true,
        "session.revert": () => ({
          id: "s",
          revert: { messageID: "m", partID: "p" },
        }),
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
