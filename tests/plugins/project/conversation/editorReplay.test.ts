import { afterEach, expect, it, vi } from "vitest";
import { createLogger } from "../../../../src/shared/logging/logger.ts";
import {
  editorWire,
  editorWireHeader,
} from "../../../../src/plugins/project/conversation/editorContext.ts";
import {
  blockedEditorReplay,
  protectEditorReplay,
} from "../../../../src/plugins/project/conversation/editorReplay.ts";
import { restoreStoppedTurns } from "../../../../src/plugins/project/conversation/SessionFactory.ts";
import {
  createSessionStore,
  readSessionLog,
} from "../../../../src/plugins/project/conversation/sessionStore.ts";
import { sessionLogKey } from "../../../../src/plugins/project/conversation/snapshotStorage.ts";
import {
  readPromptQueue,
  writePromptQueue,
} from "../../../../src/plugins/project/conversation/queuePersistence.ts";

const project = "D:/demo";
const context = {
  version: 1 as const,
  references: [
    {
      docId: "doc",
      path: "App.java",
      version: 4,
      cursor: { line: 0, column: 6 },
      selection: {
        from: { line: 0, column: 0 },
        to: { line: 0, column: 6 },
        text: "secret",
      },
    },
  ],
};
const wire = editorWire("question", context);
const item = {
  kind: "user" as const,
  id: "r",
  messageId: "msg",
  text: wire,
  createdAt: "",
};
const local = { id: "original", messageId: "msg", editorContext: context };
afterEach(() => localStorage.clear());

it("回放先认领本地记录；缺失、重复或内容冲突都不能退为可重发的人工文本", () => {
  const replay = (records: (typeof local)[]) =>
    restoreStoppedTurns([item], [], records).map(protectEditorReplay)[0];
  expect(replay([local])).toMatchObject({ ...local, text: "question" });
  const other = { ...context.references[0]!, path: "Other.java" };
  for (const records of [
    [],
    [local, { ...local, id: "collision" }],
    [{ ...local, editorContext: { ...context, references: [other] } }],
  ]) {
    const restored = replay(records);
    expect(restored).toMatchObject({ editorReplayBlocked: true });
    expect(restored).toHaveProperty("text", expect.stringContaining("question"));
    expect(JSON.stringify(restored)).not.toMatch(/secret|App\.java/);
  }
});

it("旧快照、断开的历史引用和自动队列禁止原样重投或发送警示占位符", async () => {
  const logger = createLogger("test");
  const read = (items: unknown[]) => {
    localStorage.setItem(
      sessionLogKey(project),
      JSON.stringify({ version: 1, items }),
    );
    return readSessionLog(project, logger);
  };
  const snapshot = read(read([item]));
  expect(snapshot[0]).toMatchObject({ editorReplayBlocked: true });
  const prompt = vi.fn(() => Promise.resolve({ stopReason: "end_turn" as const }));
  const store = createSessionStore("agent");
  const state = () => store.getState();
  state().bindSession({ prompt, cancel() {} });
  try {
    for (const items of [snapshot, [item]]) {
      store.setState({ items });
      state().retryLastPrompt();
      expect(prompt).not.toHaveBeenCalled();
    }
    await writePromptQueue(project, [
      wire,
      { text: wire + "\n\nsupplement", attachments: [] },
    ]);
    const restored = readPromptQueue(project);
    expect(restored).toHaveLength(2);
    expect(JSON.stringify(restored)).not.toContain("secret");
    for (const entry of [...restored, wire]) {
      store.setState({ queuedPrompts: [entry], queuePaused: false });
      state().resumeQueue();
      expect(state().queuePaused).toBe(true);
      expect(state().queuedPrompts).toEqual([entry]);
      expect(prompt).not.toHaveBeenCalled();
    }
    store.setState({ queuedPrompts: ["ordinary"] });
    state().resumeQueue();
    expect(prompt).toHaveBeenCalledTimes(1);
  } finally {
    state().bindSession(null);
  }
});

it("普通标题、提及协议的说明和代码片段不被改写", () => {
  for (const text of [
    "[AAW 编辑器引用 v1",
    editorWireHeader + "\n[]",
    editorWireHeader + '\n[{"example":true}]',
    "example: " + editorWire("", context),
    "~~~\n" + wire + "\n~~~",
  ]) {
    const plain = { ...item, text };
    expect(blockedEditorReplay(plain)).toBe(false);
    expect(protectEditorReplay(plain)).toBe(plain);
  }
  expect(blockedEditorReplay(wire.replaceAll("\n", "\r\n"))).toBe(true);
});
