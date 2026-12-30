import { describe, it, expect } from "vitest";
import { createSessionStore } from "../../../../src/plugins/project/conversation/sessionStore.ts";
import { createRuntimeStatusStore } from "../../../../src/plugins/project/conversation/runtimeStatusStore.ts";
import { RuntimeDispatchError } from "../../../../src/plugins/agentRuntime/service.ts";

const chunk = (partId: string, text: string, messageId = "m") => ({
  type: "agent_message_chunk" as const,
  sessionId: "s",
  messageId,
  partId,
  text,
});

describe("会话片段投影", () => {
  it("文本尚在缓冲时覆盖其中一个片段，后续补充仍写入同一位置", () => {
    const store = createSessionStore();
    const { handleEvent, flushStreamingChunks } = store.getState();
    handleEvent(chunk("a", "旧"));
    handleEvent(chunk("a", "版"));
    handleEvent(chunk("b", "第二段"));
    handleEvent({ ...chunk("a", "新版正文"), replace: true });
    handleEvent(chunk("a", "。"));
    handleEvent(chunk("b", "！"));
    flushStreamingChunks();
    expect(store.getState().items).toMatchObject([
      { kind: "assistant", text: "新版正文。第二段！", isStreaming: true },
    ]);
    handleEvent({ ...chunk("a", ""), removed: true });
    handleEvent({ ...chunk("a", ""), removed: true });
    expect(store.getState().items).toMatchObject([{ text: "第二段！" }]);
    handleEvent({ ...chunk("b", ""), removed: true });
    expect(store.getState().items).toHaveLength(0);
    handleEvent(chunk("c", "新文本"));
    expect(store.getState().items).toMatchObject([{ text: "新文本" }]);
  });
  it("同名片段按消息与推理通道隔离，封口后的覆盖不会中断新消息", () => {
    const store = createSessionStore();
    const { handleEvent, flushStreamingChunks } = store.getState();
    handleEvent(chunk("a", "结论"));
    handleEvent({ ...chunk("a", "考虑"), type: "agent_thought_chunk" });
    handleEvent(chunk("a", "新的", "n"));
    handleEvent(chunk("a", "回答", "n"));
    handleEvent({ ...chunk("a", "修订结论"), replace: true });
    handleEvent({
      ...chunk("a", "修订思路"),
      type: "agent_thought_chunk",
      replace: true,
    });
    flushStreamingChunks();
    expect(store.getState().items).toMatchObject([
      { kind: "assistant", text: "修订结论", isStreaming: false },
      { kind: "thought", text: "修订思路", isStreaming: false },
      { kind: "assistant", text: "新的回答", isStreaming: true },
    ]);
    store.getState().clear();
    handleEvent(chunk("a", "重建"));
    expect(store.getState().items).toMatchObject([{ text: "重建" }]);
  });
  it("回放用户消息时保留附件位置，删除目标附件不影响正文或其他附件", () => {
    const store = createSessionStore();
    const { handleEvent, setHistoryReplaySession } = store.getState();
    const user = (id: string, text: string) => ({
      ...chunk(id, text),
      type: "user_message_chunk" as const,
    });
    const image = { type: "image", mimeType: "image/png", data: "QQ==" };
    const other = { ...image, data: "Qg==" };
    setHistoryReplaySession("s");
    handleEvent(user("a", "查看"));
    handleEvent({ ...user("f", ""), content: image });
    handleEvent({ ...user("g", ""), content: other });
    handleEvent(user("b", "文件"));
    setHistoryReplaySession(null);
    handleEvent({ ...user("a", "检查"), replace: true });
    handleEvent({ ...user("f", ""), removed: true });
    expect(store.getState().items).toMatchObject([
      { kind: "user", text: "检查文件", attachments: [other] },
    ]);
  });
  it("移除工具卡及运行数字不重复落卡，不截断当前回答", () => {
    const store = createSessionStore();
    const status = createRuntimeStatusStore();
    const tool = { sessionId: "s", toolCallId: "call" };
    const start = {
      ...tool,
      type: "tool_call" as const,
      status: "in_progress" as const,
    };
    const remove = {
      ...tool,
      type: "tool_call_update" as const,
      removed: true,
    };
    store.getState().handleEvent(start);
    status.getState().handleSessionEvent(start);
    expect(status.getState().runningToolCount).toBe(1);
    store.getState().handleEvent(chunk("a", "回答"));
    store.getState().handleEvent(remove);
    store.getState().handleEvent(remove);
    status.getState().handleSessionEvent(remove);
    expect(status.getState().runningToolCount).toBe(0);
    expect(store.getState().items).toMatchObject([
      { text: "回答", isStreaming: true },
    ]);
  });
  it("派发结果未知时保留会话和暂停队列", async () => {
    const store = createSessionStore();
    store.getState().bindSession({
      prompt: () =>
        Promise.reject(new RuntimeDispatchError("unknown", "请核对历史")),
      cancel: () => {},
    });
    store.getState().sendPrompt("保留内容");
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getState()).toMatchObject({
      turnState: "unknown",
      queuePaused: true,
      connectionFailure: "请核对历史",
      items: [{ kind: "user", text: "保留内容" }],
    });
  });
});
