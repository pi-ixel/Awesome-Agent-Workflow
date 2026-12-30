import { describe, expect, it, vi } from "vitest";
import type {
  ToolAgentHost,
  ToolAgentRequest,
} from "../../../src/plugins/host/service.ts";
import { createToolAgentSessions } from "../../../src/plugins/tools/runtime/agentSessions.ts";
import { scanUsedCapabilities } from "../../../src/plugins/tools/runtime/projectArchive.ts";

type Services = Parameters<typeof createToolAgentSessions>[0];
type Turns = Parameters<Services["sessions"]["watchTurns"]>[1];
type Events = Parameters<Services["sessions"]["watchEvents"]>[1];

function fixture() {
  const target = {
    sessionId: "internal-id",
    workspacePath: "C:/tool-agent",
    agentKey: '["mock",{}]',
  };
  const stored: Record<string, unknown> = {};
  let owner = "alice";
  let turns: Turns | undefined;
  let events: Events | undefined;
  const close = vi.fn(() => Promise.resolve());
  const open = vi.fn<Services["sessions"]["openPluginSession"]>(() =>
    Promise.resolve(target),
  );
  const ready = vi.fn<Services["sessions"]["pluginSessionReady"]>(() =>
    Promise.resolve(),
  );
  const send = vi.fn<Services["conversation"]["send"]>(() => true);
  const cancel = vi.fn();
  const getState = () => ({ entries: {}, unreadReplies: {} });
  const services: Services = {
    sessions: {
      openPluginSession: open,
      closePluginSession: close,
      pluginSessionReady: ready,
      activity: {
        getState,
        getInitialState: getState,
        subscribe: () => () => {},
      },
      watchTurns: (_target, callback) => {
        turns = callback;
        return () => {
          turns = undefined;
        };
      },
      watchEvents: (_target, callback) => {
        events = callback;
        return () => {
          events = undefined;
        };
      },
      openSessionFromEntry: () => Promise.resolve(),
    },
    conversation: { send, cancel },
  };
  const storage = {
    read: () => stored,
    update: (patch: Record<string, unknown>) => {
      Object.assign(stored, patch);
    },
  };
  const controller = createToolAgentSessions(services, storage, () => owner);
  const reply = vi.fn<ToolAgentHost["reply"]>(() => Promise.resolve(true));
  const host: ToolAgentHost = {
    reply,
    listenRequest: () => Promise.resolve(() => {}),
    listenDetach: () => Promise.resolve(() => {}),
  };
  async function call(
    operation: string,
    args: unknown = {},
    options: Partial<ToolAgentRequest> = {},
  ) {
    const request = {
      requestId: crypto.randomUUID(),
      instance: "window-1",
      owner: "alice",
      toolId: "a",
      operation,
      args,
      workspace: "C:/tool-agent",
      ...options,
    };
    await controller.receive(host, request);
    return reply.mock.calls.find(([id]) => id === request.requestId)?.slice(1);
  }
  async function create() {
    const answer = await call("create");
    const [value, error] = answer ?? [];
    expect(error).toBeNull();
    expect(value).toHaveProperty("cursor", 0);
    const publicId = (value as { sessionId: string }).sessionId;
    expect(publicId).not.toBe(target.sessionId);
    return publicId;
  }
  return {
    target,
    stored,
    services,
    controller,
    open,
    close,
    send,
    ready,
    cancel,
    call,
    create,
    reply,
    setOwner(value: string) {
      owner = value;
      controller.accountChanged();
    },
    endTurn(outcome: "completed" | "cancelled" = "completed") {
      turns?.({ type: "ended", outcome, stopReason: null, error: null });
    },
    text(text: string) {
      events?.({
        type: "agent_message_chunk",
        sessionId: target.sessionId,
        text,
      });
    },
  };
}

describe("个人工具 Agent 会话", () => {
  it("在同一宿主会话完成连续两轮，游标仅返回新事件", async () => {
    const f = fixture();
    const sessionId = await f.create();
    const [first] = (await f.call("send", { sessionId, text: "第一轮" })) ?? [];
    expect(await f.call("send", { sessionId, text: "并行发送" })).toEqual([
      null,
      "当前轮次仍在进行。",
    ]);
    f.text("回答一");
    f.endTurn();
    expect(await f.call("events", { sessionId, cursor: 0 })).toEqual([
      {
        events: [
          {
            cursor: 1,
            type: "text",
            turnId: (first as { turnId: string }).turnId,
            text: "回答一",
          },
          expect.objectContaining({
            type: "turn-ended",
            cursor: 2,
            outcome: "completed",
          }),
        ],
        cursor: 2,
        dropped: false,
        waitingForUser: false,
        activeTurnId: null,
      },
      null,
    ]);
    await f.call("send", { sessionId, text: "第二轮" });
    expect(f.send.mock.calls).toEqual([
      [f.target, "第一轮"],
      [f.target, "第二轮"],
    ]);
    expect(await f.call("cancel", { sessionId })).toEqual([true, null]);
    expect(f.cancel).toHaveBeenCalledWith(f.target);
    f.endTurn("cancelled");
    expect(await f.call("events", { sessionId, cursor: 2 })).toEqual([
      expect.objectContaining({
        events: [expect.objectContaining({ cursor: 3, outcome: "cancelled" })],
      }),
      null,
    ]);
  });

  it("隔离工具与窗口，关闭后用保存的编号恢复原会话", async () => {
    const f = fixture();
    const sessionId = await f.create();
    expect(
      await f.call("events", { sessionId }, { instance: "other" }),
    ).toEqual([null, expect.any(String)]);
    expect(await f.call("resume", { sessionId }, { toolId: "b" })).toEqual([
      null,
      expect.any(String),
    ]);
    expect(await f.call("close", { sessionId })).toEqual([true, null]);
    expect(f.close).toHaveBeenCalledWith(f.target);
    expect(
      await f.call("resume", { sessionId }, { instance: "window-2" }),
    ).toEqual([{ sessionId, cursor: 0 }, null]);
    expect(f.open).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentId: "mock",
        resumeSessionId: "internal-id",
        ephemeral: true,
      }),
    );
    f.setOwner("bob");
    expect(f.close).toHaveBeenCalledTimes(2);
    expect(await f.call("resume", { sessionId }, { owner: "bob" })).toEqual([
      null,
      expect.any(String),
    ]);
  });

  it("取消尚在等待会话就绪的发送，且回执失效时释放新会话", async () => {
    const f = fixture();
    const sessionId = await f.create();
    let finishReady = () => {};
    const ready = new Promise<void>((resolve) => {
      finishReady = resolve;
    });
    f.ready.mockReturnValueOnce(ready);
    const pending = f.call("send", { sessionId, text: "不应发送" });
    expect(await f.call("cancel", { sessionId })).toEqual([true, null]);
    finishReady();
    expect(await pending).toEqual([null, "消息发送已取消。"]);
    expect(f.send).not.toHaveBeenCalled();
    f.reply.mockResolvedValueOnce(false);
    await f.call("create");
    expect(f.close).toHaveBeenCalledTimes(1);
    f.controller.detach("window-1");
    expect(f.close).toHaveBeenCalledTimes(2);
  });

  it("导出使用同名变量的旧工具时不会自动申请 Agent", () => {
    expect(
      scanUsedCapabilities(["const aawAgent = {}; window.aawStore.get('x');"]),
    ).toEqual(["store"]);
  });
});
