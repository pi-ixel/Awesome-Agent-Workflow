import { sdkMessagePage } from "../../helpers/sdkMessagePage.ts";
import { describe, expect, it, vi } from "vitest";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import { SdkSession } from "../../../src/plugins/codeagentSdk/sessions/session.ts";

type Data = Record<string, unknown>;
type Listener = (event: Data) => void;

async function fixture(status = "busy", losesReceipt = false) {
  const streams: Listener[] = [];
  const onConnectionFailure = vi.fn();
  const onPermissionRequest = vi.fn(() =>
    Promise.resolve({
      outcome: "selected" as const,
      optionId: "once",
    }),
  );
  const onQuestion = vi.fn(() =>
    Promise.resolve({ answers: [{ values: ["甲"] }] }),
  );
  const events: SessionEvent[] = [];
  let messageID: unknown;
  function emit(
    type: string,
    properties: Data = {},
    stream = streams.length - 1,
  ) {
    streams[stream]!({ type, properties: { sessionID: "s", ...properties } });
  }
  let reads = 0;
  const request = vi.fn(
    async (method: string, params: Data): Promise<unknown> => {
      switch (method) {
        case "session.create":
          return { id: "s", directory: "/p" };
        case "session.promptAsync":
          messageID = params.messageID;
          if (losesReceipt) throw new Error("SDK_UNKNOWN 受理回执丢失");
          return;
        case "session.status":
          return { s: { type: status === "unknown" ? "idle" : status } };
        case "session.messages": {
          await Promise.resolve();
          if (++reads === 1) {
            emit("message.part.delta", {
              messageID: "m",
              partID: "p",
              delta: "好",
              field: "text",
            });
          }
          return sdkMessagePage([
            {
              info: {
                id: "m",
                sessionID: "s",
                role: "assistant",
                parentID: status === "unknown" ? "old" : messageID,
                time: { completed: 1 },
              },
              parts: [{ type: "text", id: "p", text: "你好" }],
            },
          ]);
        }
        case "permission.list":
          return [
            { sessionID: "s", id: "r", permission: "read" },
            { sessionID: "other", id: "x" },
          ];
        case "question.list":
          return [
            {
              sessionID: "s",
              id: "q",
              questions: [{ question: "选项", options: [] }],
            },
          ];
        case "permission.reply":
        case "question.reply":
          return true;
        default:
          return [];
      }
    },
  );
  const release = vi.fn();
  const session = new SdkSession(
    {
      request,
      subscribe: (_directory, listener) => {
        streams.push(listener);
        return Promise.resolve(release);
      },
    },
    { onPermissionRequest, onQuestion, onConnectionFailure },
  );
  session.onEvent((event) => events.push(event));
  await session.initialize();
  await session.newSession("/p");
  const count = (operation: string) =>
    request.mock.calls.filter(([method]) => method === operation).length;
  return {
    session,
    events,
    onConnectionFailure,
    onPermissionRequest,
    onQuestion,
    emit,
    count,
    release,
  };
}

describe("CodeAgent SDK 事件断流", () => {
  it("受理回执丢失时用消息标识核对历史，禁止自动重发", async () => {
    const f = await fixture("idle", true);
    await expect(f.session.prompt("确认派发")).resolves.toMatchObject({
      stopReason: "end_turn",
    });
    expect(f.count("session.promptAsync")).toBe(1);
    expect(f.count("session.status")).toBe(1);
    expect(f.onConnectionFailure).not.toHaveBeenCalled();
    await f.session.closeSession();
  });
  it("先重订阅后对账，快照与重叠增量只展示一次，重建待审批与待答问题", async () => {
    const f = await fixture();
    const result = f.session.prompt("继续");
    f.emit("message.part.delta", {
      messageID: "m",
      partID: "p",
      field: "text",
      delta: "你",
    });
    f.emit("transport.disconnected");
    await f.session.recover();
    f.emit(
      "message.part.delta",
      { messageID: "m", partID: "p", field: "text", delta: "旧回调" },
      0,
    );
    f.emit("permission.asked", { id: "r", permission: "read" });
    f.emit("question.asked", { id: "q", questions: [] });
    f.emit("session.idle");
    f.emit("session.status", { status: { type: "idle" } });
    await expect(result).resolves.toMatchObject({ stopReason: "end_turn" });
    expect(
      f.events.filter((e) => e.type === "agent_message_chunk"),
    ).toMatchObject([{ text: "你" }, { text: "好" }]);
    expect(f.events.filter((e) => e.type === "turn_ended")).toHaveLength(1);
    expect(f.onPermissionRequest).toHaveBeenCalledTimes(1);
    expect(f.onQuestion).toHaveBeenCalledTimes(1);
    for (const method of [
      "session.promptAsync",
      "permission.reply",
      "question.reply",
      "session.status",
      "permission.list",
      "question.list",
    ])
      expect(f.count(method)).toBe(1);
    expect(f.count("session.messages")).toBe(2);
    await f.session.closeSession();
    expect(f.release).toHaveBeenCalledTimes(2);
  });

  it("空闲状态结合本轮最后一条完整消息，识别断流期间已经结束的轮次", async () => {
    const f = await fixture("idle");
    const result = f.session.prompt("恢复");
    f.emit("transport.disconnected");
    await expect(result).resolves.toMatchObject({ stopReason: "end_turn" });
    expect(f.count("session.promptAsync")).toBe(1);
    expect(f.onConnectionFailure).not.toHaveBeenCalled();
    await f.session.closeSession();
  });

  it("只有空闲状态且消息归属未证实时，明确提示未知并阻止再次写入", async () => {
    const f = await fixture("unknown");
    const result = f.session.prompt("恢复");
    f.emit("transport.disconnected");
    await expect(result).rejects.toThrow("结果未知");
    expect(f.onConnectionFailure).toHaveBeenCalledTimes(1);
    await expect(f.session.prompt("重新发送")).rejects.toThrow();
    expect(f.count("session.promptAsync")).toBe(1);
    await f.session.closeSession();
  });
});
