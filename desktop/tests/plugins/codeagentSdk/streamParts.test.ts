import { expect, it } from "vitest";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import {
  SessionMessages,
  coversStream,
} from "../../../src/plugins/codeagentSdk/sessions/sessionMessages.ts";
import sample from "../../fixtures/codeagent-1.2616.01.json";

function stream() {
  const events: SessionEvent[] = [];
  const messages = new SessionMessages("s", (e) => events.push(e));
  const update = (id: string, text: string, type = "text", messageID = "m") =>
    messages.handle("message.part.updated", {
      part: { id, messageID, type, text },
    });
  const append = (
    partID: string,
    delta: string,
    field = "text",
    messageID = "m",
  ) =>
    messages.handle("message.part.delta", { partID, messageID, field, delta });
  return { events, update, append, messages };
}
it("V25 #740 已打开的片段接收连续相同字、最终全文和修订，保留不同序号的同文", () => {
  const { events, update, append, messages } = stream();
  update("prt_1", "");
  append("block_1", "哈");
  append("block_1", "哈");
  update("prt_1", "哈哈");
  update("prt_1", "好");
  update("prt_2", "好");
  update("prt_1", "好", "text", "m2");
  messages.handle("message.part.removed", { messageID: "m", partID: "prt_1" });
  expect(events).toMatchObject([
    { messageId: "m", partId: "prt_1", text: "哈" },
    { partId: "prt_1", text: "哈" },
    { partId: "prt_1", text: "好", replace: true },
    { partId: "prt_2", text: "好" },
    { messageId: "m2", partId: "prt_1", text: "好" },
    { messageId: "m", partId: "prt_1", removed: true },
  ]);
});
it("V25 快照缺席时先显示增量，随后合并回读不得追加第二份或移除已展示的正文", () => {
  const { events, append, messages } = stream();
  append("block_1", "中文");
  const row = {
    info: { id: "combined", sessionID: "s", role: "assistant" },
    parts: [
      {
        id: "prt_1",
        messageID: "m",
        sessionID: "s",
        type: "text",
        text: "中文回复",
      },
    ],
  };
  messages.history([row], "replay");
  messages.history([row], "replay");
  append("block_1", "。");
  expect(events).toMatchObject([
    { text: "中文" },
    { text: "回复" },
    { text: "。" },
  ]);
  expect(
    new Set(events.map((e) => ("partId" in e ? e.partId : null))).size,
  ).toBe(1);
});
it("V25 同序号异类、独立快照、非标准 ID 不能因文字相同而合并", () => {
  const { events, update, append } = stream();
  update("prt_0", "同", "reasoning");
  append("block_0", "同");
  update("block_3", "同");
  update("prt_3", "同");
  append("block_3", "文");
  append("block_aux", "同");
  update("prt_aux", "同");
  expect(events).toMatchObject([
    { type: "agent_thought_chunk", partId: "prt_0" },
    { type: "agent_message_chunk", partId: "block_0" },
    { partId: "block_3" },
    { partId: "prt_3" },
    { partId: "block_3", text: "文" },
    { partId: "block_aux" },
    { partId: "prt_aux" },
  ]);
});
it.each(sample.streamBlocks)(
  "V25 断线回读核对 $field 的源消息与序号，不吞丢失的增量",
  ({ id, type, partID, field, chunks }) => {
    const snapshot = (text: string, messageID = "m") => [
      { info: { id: "combined" }, parts: [{ id, type, messageID, text }] },
    ];
    const changes = [
      {
        type: "message.part.delta",
        props: { messageID: "m", partID, field, delta: chunks[1] },
      },
    ];
    expect(
      coversStream(snapshot(chunks[0]!), snapshot(chunks.join("")), changes),
    ).toBe(true);
    expect(coversStream([], snapshot(chunks[0]!), changes)).toBe(false);
    expect(coversStream([], snapshot(chunks.join(""), "other"), changes)).toBe(
      false,
    );
  },
);
