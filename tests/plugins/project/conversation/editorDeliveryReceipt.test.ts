import { afterEach, expect, it, vi } from "vitest";
import type { PromptReceipt } from "../../../../src/contracts/agent/session.ts";
import { createLogger } from "../../../../src/shared/logging/logger.ts";
import {
  createSessionStore,
  readSessionLog,
  type SessionBinding,
} from "../../../../src/plugins/project/conversation/sessionStore.ts";

const context = {
  version: 1 as const,
  references: [{
    docId: "frozen", path: "src/user.rs", version: 2, cursor: { line: 0, column: 3 },
    selection: { from: { line: 0, column: 0 }, to: { line: 0, column: 3 }, text: "run" },
  }],
};
const receipt: PromptReceipt = {
  sessionId: "session", requestMessageId: "client-1", messageId: "server-1",
};

afterEach(() => localStorage.clear());

async function completed(stopReason: "end_turn" | "cancelled" = "end_turn") {
  const store = createSessionStore(undefined, undefined, undefined, undefined, {
    verifyEditorContext: () => Promise.resolve(true),
  });
  const state = store.getState;
  await state().setSessionLogTarget("receipt");
  store.setState({ activeSessionId: receipt.sessionId });
  let acknowledge!: (value?: PromptReceipt) => void;
  let count = 0;
  const binding: SessionBinding = {
    prompt(_, before, after) {
      before?.();
      const userMessageId = "client-" + ++count;
      if (after) acknowledge = after;
      state().handleEvent({ type: "turn_started", sessionId: receipt.sessionId, userMessageId });
      return Promise.resolve({ stopReason, userMessageId });
    },
    cancel() {},
  };
  state().bindSession(binding);
  expect(state().sendPrompt("相同问题", [], { editorContext: context })).toBe(true);
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  const users = () => state().items.filter((item) => item.kind === "user");
  expect(users()[0]?.editorContext).toBeUndefined();
  const dispose = async () => {
    state().bindSession(null);
    await state().setSessionLogTarget(null);
  };
  return { state, store, binding, users, acknowledge, dispose };
}

it("下一轮已经结束时，晚到回执只认领原消息、更新服务端 ID 并存入同一会话", async () => {
  const { users, state, acknowledge, dispose } = await completed();
  const originalId = users()[0]!.id;
  expect(state().sendPrompt("相同问题")).toBe(true);
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  acknowledge(receipt);
  acknowledge({ ...receipt, messageId: "server-duplicate" });
  expect(users()[0]).toMatchObject({ id: originalId, messageId: "server-1", editorContext: context });
  expect(users()[1]).toMatchObject({ text: "相同问题", messageId: "client-2" });
  expect(users()[1]?.editorContext).toBeUndefined();
  await dispose();
  const saved = readSessionLog("receipt", createLogger("test")).filter((item) => item.kind === "user");
  expect(saved[0]).toMatchObject({ id: originalId, messageId: "server-1", editorContext: context });
  expect(saved[1]?.editorContext).toBeUndefined();
});

it("新轮次正在处理时，旧受理回执不能修改新消息和运行状态", async () => {
  const { users, state, acknowledge, dispose } = await completed();
  state().beginTurn("正在处理");
  const running = users()[1];
  acknowledge(receipt);
  expect(users()[0]?.editorContext).toEqual(context);
  expect(users()[1]).toBe(running);
  expect(state().isAgentRunning).toBe(true);
  state().endTurn({ stopReason: "end_turn" });
  await dispose();
});

it.each(["session", "binding", "history", "cancelled", "collision", "missing", "wrong"] as const)(
  "晚到回执不复活已失效请求，也不认领未确认的选区 %s",
  async (change) => {
    const { store, state, binding, acknowledge, dispose } =
      await completed(change === "cancelled" ? "cancelled" : "end_turn");
    if (change === "session") {
      store.setState({ activeSessionId: "other" });
      store.setState({ activeSessionId: receipt.sessionId });
    }
    if (change === "binding") {
      const { bindSession } = state();
      bindSession(null);
      bindSession(binding);
    }
    if (change === "history") state().restoreItems(state().items);
    if (change === "collision") {
      store.setState({ items: [...state().items, {
        kind: "user", id: "another", messageId: receipt.messageId, text: "相同问题", createdAt: "",
      }] });
    }
    if (change === "missing") acknowledge();
    else if (change === "wrong") {
      acknowledge({ ...receipt, requestMessageId: "not-original" });
      acknowledge({ ...receipt, sessionId: "other" });
    } else acknowledge(receipt);
    expect(JSON.stringify(state().items)).not.toContain(context.references[0]!.path);
    await dispose();
    const saved = readSessionLog("receipt", createLogger("test"));
    expect(JSON.stringify(saved)).not.toContain(context.references[0]!.path);
  },
);
