import { afterEach, expect, it, vi } from "vitest";
import { RuntimeDispatchError } from "../../../../src/plugins/agentRuntime/service.ts";
import {
  createEditorVerifier,
  editorFields,
  editorWire,
  freezeEditorFocus,
  readEditorContext,
} from "../../../../src/plugins/project/conversation/editorContext.ts";
import {
  prepareEditorSubmission,
  readCandidate,
} from "../../../../src/plugins/project/conversation/editorSubmission.ts";
import {
  createSessionStore,
  readSessionLog,
  SESSION_LOG_ITEM_LIMIT,
} from "../../../../src/plugins/project/conversation/sessionStore.ts";
import { retainEditorRecords, type EditorRecord } from "../../../../src/plugins/project/conversation/editorHistory.ts";
import { createLogger } from "../../../../src/shared/logging/logger.ts";
import { restoreStoppedTurns } from "../../../../src/plugins/project/conversation/SessionFactory.ts";
import {
  readPromptQueue,
  writePromptQueue,
} from "../../../../src/plugins/project/conversation/queuePersistence.ts";
import { queuedSkillOptions } from "../../../../src/plugins/project/conversation/queuedPrompt.ts";

const focus = {
  docId: "private-doc",
  path: "src/App.java",
  version: 8,
  cursor: { line: 8, column: 1 },
  selection: {
    from: { line: 7, column: 1 },
    to: { line: 8, column: 1 },
    text: " x🙂\r\n ",
  },
};
const editorContext = { version: 1 as const, references: [focus] };
const project = "D:/project";
const agentKey = "agent";
const document = {
  path: "D:/project/src/App.java",
  docId: focus.docId,
  bufferVersion: focus.version,
  savedVersion: 7,
  base: "",
  text: "相邻正文",
  error: null,
  saving: false,
  conflict: false,
};
function submission() {
  let dirty = true;
  const save = vi.fn(() => { dirty = false; return Promise.resolve(true); });
  return {
    project, agentKey, focus,
    editor: {
      save,
      unsaved: vi.fn(() => dirty ? [document] : []),
      snapshot: vi.fn(() => document),
    },
    source: {
      read: vi.fn(() => focus),
      verify: vi.fn(() => Promise.resolve(true)),
      subscribe: () => () => {},
    },
    current: vi.fn(() => true),
    autoSave: true,
    confirm: vi.fn(() => Promise.resolve(true)),
  };
}

afterEach(() => localStorage.clear());

it("只冻结实际选区及相对位置，任一字段非法不得部分解析", () => {
  const clean = freezeEditorFocus({
    ...focus,
    text: document.text,
    selection: { ...focus.selection, prefix: "不发送" },
  });
  expect(clean).toEqual(focus);
  expect(Object.isFrozen(clean?.selection)).toBe(true);
  for (const invalid of [
    { path: "../App.java" },
    { path: "D:/project/App.java" },
    { path: "/App.java" },
    { version: -1 },
    { cursor: { line: 1.5, column: 2 } },
    { selection: { ...focus.selection, text: "不在选区内" } },
  ]) {
    expect(readEditorContext({
      version: 1, references: [focus, { ...focus, ...invalid }],
    })).toBeUndefined();
  }
  expect(readCandidate({ read: () => focus, subscribe: () => () => {} },
    project, agentKey)).toBeUndefined();
});

it("保存当前项目后才异步复查授权，手动取消不写盘", async () => {
  const input = submission();
  await expect(prepareEditorSubmission(input)).resolves.toBe(true);
  expect(input.editor.unsaved).toHaveBeenCalledWith(project);
  expect(input.editor.save).toHaveBeenCalledWith(document.path);
  expect(input.confirm).not.toHaveBeenCalled();
  expect(input.source.verify).toHaveBeenCalledWith(project, agentKey, focus);
  expect(input.editor.save.mock.invocationCallOrder[0]!).toBeLessThan(
    input.source.verify.mock.invocationCallOrder[0]!,
  );
  const manual = submission();
  manual.confirm.mockResolvedValue(false);
  await expect(prepareEditorSubmission({ ...manual, autoSave: false })).resolves.toBe(false);
  expect(manual.editor.save).not.toHaveBeenCalled();
});

it.each(["conflict", "save", "permission", "scope", "selection", "missing"] as const)(
  "保存或授权发生变化即停止发送 %s", async (caseName) => {
    const input = submission();
    if (caseName === "conflict")
      input.editor.snapshot.mockReturnValue({ ...document, conflict: true });
    if (caseName === "save") input.editor.save.mockResolvedValue(false);
    if (caseName === "permission") input.source.verify.mockResolvedValue(false);
    if (caseName === "scope") input.current.mockReturnValueOnce(true).mockReturnValue(false);
    if (caseName === "selection")
      input.source.read.mockReturnValueOnce(focus).mockReturnValue({ ...focus, version: 9 });
    await expect(prepareEditorSubmission({
      ...input, source: caseName === "missing" ? undefined : input.source,
    })).rejects.toThrow();
  },
);

it("队列、补充与直接重试保留原选区，原始位置不写入提问正文", async () => {
  const context = editorFields(editorContext, editorContext);
  expect(context.editorContext?.references).toHaveLength(1);
  await writePromptQueue("draft", [{ ...context, text: "问题", attachments: [] }]);
  const queued = readPromptQueue("draft")[0]!;
  const options = queuedSkillOptions(queued);
  expect(options?.editorContext).toEqual(editorContext);
  const verifier = createEditorVerifier();
  const { source } = submission();
  const remove = verifier.register(source);
  const store = createSessionStore(agentKey, undefined, undefined, undefined, {
    workspacePath: project,
    verifyEditorContext: (value) => verifier.verify(project, agentKey, value),
  });
  const prompt = vi.fn<(text: string) => Promise<{ stopReason: "end_turn" }>>()
    .mockResolvedValue({ stopReason: "end_turn" });
  store.getState().bindSession({ prompt, cancel() {} });
  expect(store.getState().sendPrompt("问题", [], options)).toBe(true);
  await vi.waitFor(() => expect(store.getState().isAgentRunning).toBe(false));
  const wire = editorWire("问题", editorContext);
  expect(wire).not.toContain(focus.docId);
  expect(prompt.mock.calls[0]?.[0]).toBe(wire);
  const user = store.getState().items.find((item) => item.kind === "user")!;
  expect(user).toMatchObject({ text: "问题", editorContext });
  const restored = restoreStoppedTurns([{ ...user, text: wire, editorContext: undefined }], [user]);
  expect(restored[0]).toMatchObject({ text: "问题", editorContext });
  store.getState().retryLastPrompt();
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  expect(prompt.mock.calls[1]?.[0]).toBe(wire);
  remove();
  store.getState().retryLastPrompt();
  await vi.waitFor(() => expect(store.getState().isAgentRunning).toBe(false));
  expect(prompt).toHaveBeenCalledTimes(2);
  store.getState().bindSession(null);
});

it("等待复查时注销文档域，旧授权不能复活", async () => {
  const verifier = createEditorVerifier();
  const { source } = submission();
  const release = verifier.register(source);
  const result = verifier.verify(project, agentKey, editorContext);
  release();
  const releaseAgain = verifier.register(source);
  await expect(result).resolves.toBe(false);
  releaseAgain();
});

it("运行中插话保留多次提交时的原选区，合并去重后再次复核", async () => {
  vi.useFakeTimers();
  const other = { ...focus, path: "src/Other.java", docId: "other" };
  const second = { version: 1 as const, references: [other] };
  const verify = vi.fn(() => Promise.resolve(true));
  const store = createSessionStore(undefined, undefined, undefined, undefined, {
    verifyEditorContext: verify,
  });
  const payloads: string[] = [];
  let finish!: () => void;
  try {
    await store.getState().setSessionLogTarget("scope");
    store.setState({ activeSessionId: "session" });
    store.getState().bindSession({
      supportsSteer: true,
      prompt(text, beforeDispatch) {
        payloads.push(text);
        beforeDispatch?.();
        store.getState().handleEvent({
          type: "agent_message_chunk", sessionId: "session", text: "进行中",
        });
        return payloads.length > 1
          ? Promise.resolve({ stopReason: "end_turn" })
          : new Promise((resolve) => {
              finish = () => resolve({ stopReason: "cancelled" });
            });
      },
      cancel() {},
    });
    const state = store.getState;
    expect(state().sendPrompt("原提问")).toBe(true);
    expect(state().steerPrompt("补充", [], { editorContext })).toBe(true);
    expect(state().steerPrompt("再看另一个", [], { editorContext: second })).toBe(true);
    expect(state().steerPrompt("继续", [], { editorContext: second })).toBe(true);
    const merged = { version: 1 as const, references: [focus, other] };
    expect(state().queuedPrompts[0]).toMatchObject({ editorContext: merged });
    await vi.advanceTimersByTimeAsync(0);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(payloads[1]).toBe(editorWire("补充\n\n再看另一个\n\n继续", merged));
    expect(verify).toHaveBeenCalledWith(merged);
  } finally {
    store.getState().stopSteering();
    await store.getState().setSessionLogTarget(null);
    vi.useRealTimers();
  }
});

it("长会话按消息保留裁剪的旧选区，复开和换项目不混用记录", async () => {
  const scope = "editor-history";
  const logger = createLogger("test");
  const store = createSessionStore();
  const original = {
    kind: "user" as const, id: "question-id", text: "初始提问",
    createdAt: "", messageId: "remote-id", editorContext,
  };
  await store.getState().setSessionLogTarget(scope);
  store.setState({
    items: [
      original,
      ...Array.from({ length: 2010 }, (_, i) => ({
        kind: "user" as const, id: String(i), text: "其他消息", createdAt: "",
      })),
    ],
  });
  await store.getState().setSessionLogTarget(null);
  let records: readonly EditorRecord[] = [];
  const recent = readSessionLog(scope, logger, (...[, , refs]) => {
    records = refs ?? [];
  });
  expect(recent).toHaveLength(SESSION_LOG_ITEM_LIMIT);
  expect(records).toEqual([{
    id: "question-id", messageId: "remote-id", editorContext,
  }]);
  const replay = {
    kind: "user" as const, id: "replayed", createdAt: "",
    text: editorWire(original.text, editorContext), messageId: "remote-id",
  };
  expect(restoreStoppedTurns([replay], [], records)).toEqual([original]);
  expect(restoreStoppedTurns([replay], [])).toEqual([replay]);
  await store.getState().setSessionLogTarget(scope);
  await store.getState().restoreSessionLog(scope);
  store.getState().beginTurn("后续消息");
  await store.getState().setSessionLogTarget(null);
  readSessionLog(scope, logger, (...[, , refs]) => expect(refs).toEqual(records));
  await store.getState().setSessionLogTarget("other");
  store.getState().beginTurn("其他会话");
  await store.getState().setSessionLogTarget(null);
  readSessionLog("other", logger, (...[, , refs]) => expect(refs).toEqual([]));
});

it("等待授权、撤权或创建会话失败时，用户消息与本地历史都不保存未投递的选区", async () => {
  const scope = "editor-unverified";
  let resolve!: (value: boolean) => void;
  const store = createSessionStore(undefined, undefined, undefined, undefined, {
    verifyEditorContext: () => new Promise<boolean>((done) => { resolve = done; }),
  });
  const state = store.getState;
  const prompt = vi.fn().mockResolvedValue({ stopReason: "end_turn" });
  await state().setSessionLogTarget(scope);
  state().bindSession({ prompt, cancel() {} });
  expect(state().sendPrompt("问题", [], { editorContext })).toBe(true);
  expect(state().items.find((item) => item.kind === "user")?.editorContext).toBeUndefined();
  resolve(false);
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  state().bindSession({ prompt, cancel() {}, ensureSession: async () => { throw new Error("失败"); } });
  expect(state().sendPrompt("其他问题", [], { editorContext })).toBe(true);
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  expect(prompt).not.toHaveBeenCalled();
  await state().setSessionLogTarget(null);
  const saved = readSessionLog(scope, createLogger("test"), (...[, , records]) => {
    expect(records).toEqual([]);
  });
  expect(saved.filter((item) => item.kind === "user").map((item) => item.text))
    .toEqual(["问题", "其他问题"]);
  expect(JSON.stringify(saved)).not.toContain(focus.path);
  state().bindSession(null);
});

it("只有发送通道实际派发后才能在仍运行的轮次里看到选区", async () => {
  let dispatch: (() => void) | undefined;
  let receipt: (() => void) | undefined;
  let finish!: () => void;
  const store = createSessionStore(undefined, undefined, undefined, undefined, {
    verifyEditorContext: () => Promise.resolve(true),
  });
  const state = store.getState;
  state().bindSession({
    prompt: (_, beforeDispatch, afterDispatch) => new Promise((done) => {
      dispatch = beforeDispatch;
      receipt = afterDispatch;
      finish = () => done({ stopReason: "end_turn" });
    }),
    cancel() {},
  });
  const current = () => state().items.find((item) => item.kind === "user")?.editorContext;
  expect(state().sendPrompt("问题", [], { editorContext })).toBe(true);
  await vi.waitFor(() => expect(dispatch).toBeDefined());
  expect(current()).toBeUndefined();
  dispatch!();
  expect(current()).toBeUndefined();
  receipt!();
  expect(current()).toEqual(editorContext);
  finish();
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  expect(current()).toEqual(editorContext);
  state().bindSession(null);
});

it("重放两次相同引用各消费一条裁剪记录，重复开关不增加副本", () => {
  const original = ["早", "晚"].map((id) => ({ id, editorContext }));
  let records: readonly EditorRecord[] = original;
  for (let attempt = 0; attempt < 3; attempt++) {
    const replay = [1, 2, 3].map((n) => ({
      kind: "user" as const, id: String(attempt) + "-" + n, createdAt: "",
      text: editorWire("问题" + n, editorContext),
    }));
    const restored = restoreStoppedTurns(replay, [], records);
    expect(restored.map((item) => item.id)).toEqual(["早", "晚", replay[2]!.id]);
    expect(restored[2]).toEqual(replay[2]);
    records = retainEditorRecords(records, restored, []);
    expect(records).toEqual(original);
  }
});

it("裁剪消息以唯一 ID 认领无引用正文，拒绝冲突、异会话和歧义", () => {
  const original = { kind: "user" as const, id: "local", createdAt: "", messageId: "m", text: "问题", editorContext };
  const replay = { kind: "user" as const, id: "new", createdAt: "", messageId: "m", text: "问题" };
  const record = { id: original.id, messageId: "m", editorContext };
  expect(restoreStoppedTurns([replay], [], [record])).toEqual([original]);
  expect(restoreStoppedTurns([replay], [], [])).toEqual([replay]);
  const conflicting = { ...replay, text: editorWire("问题", {
    version: 1, references: [{ ...focus, path: "src/Other.java" }],
  }) };
  expect(restoreStoppedTurns([conflicting], [], [record])).toEqual([conflicting]);
  expect(restoreStoppedTurns([conflicting], [original])).toEqual([conflicting]);
  const duplicated = [replay, { ...replay, id: "new-2" }];
  expect(restoreStoppedTurns(duplicated, [original])).toEqual(duplicated);
  expect(restoreStoppedTurns([replay], [original], [{ ...record, id: "other" }])).toEqual([replay]);
});

it("无 ID 的相同选区不能抢占后面带 ID 的消息", () => {
  const message = { kind: "user" as const, createdAt: "", text: editorWire("相同", editorContext) };
  const replay = [{ ...message, id: "1" }, { ...message, id: "2", messageId: "m" }];
  const restored = restoreStoppedTurns(replay, [], [
    { id: "reserved", messageId: "m", editorContext },
    { id: "free", editorContext },
  ]);
  expect(restored.map((item) => item.id)).toEqual(["free", "reserved"]);
});

it.each(["not_sent", "unknown"] as const)(
  "派发前钩子已执行但投递状态为 %s 时不在消息和快照中保存选区",
  async (outcome) => {
    const scope = "editor-unconfirmed-" + outcome;
    const store = createSessionStore(undefined, undefined, undefined, undefined, {
      verifyEditorContext: () => Promise.resolve(true),
    });
    const state = store.getState;
    await state().setSessionLogTarget(scope);
    let reject!: (error: Error) => void;
    let receipt: (() => void) | undefined;
    state().bindSession({
      prompt: (_, before, after) => new Promise((_, fail) => {
        before?.();
        reject = fail;
        receipt = after;
      }),
      cancel() {},
    });
    const check = async () => {
      await state().flushSessionLog();
      const saved = readSessionLog(scope, createLogger("test"), (...[, , records]) =>
        expect(records).toEqual([]));
      expect(saved.some((item) => item.kind === "user")).toBe(true);
      expect(JSON.stringify([saved, state().items])).not.toContain(focus.path);
    };
    expect(state().sendPrompt("问题", [], { editorContext })).toBe(true);
    await vi.waitFor(() => expect(receipt).toBeDefined());
    await check();
    reject(new RuntimeDispatchError(outcome, "发送失败"));
    await vi.waitFor(() => expect(
      !state().isAgentRunning || state().turnState === "unknown",
    ).toBe(true));
    receipt!();
    await check();
    state().bindSession(null);
    await state().setSessionLogTarget(null);
  },
);

it("载图消息已交付，直接重试未送达时仍保留原消息的选区", async () => {
  const store = createSessionStore(undefined, undefined, undefined, undefined, {
    verifyEditorContext: () => Promise.resolve(true),
  });
  const state = store.getState;
  let calls = 0;
  state().bindSession({
    supportsImages: true,
    prompt: () => Promise.reject(new Error("不应走纯文本通道")),
    promptBlocks(_, before, after) {
      before?.();
      if (++calls > 1) return Promise.reject(new RuntimeDispatchError("not_sent", "重试失败"));
      after?.();
      return Promise.resolve({ stopReason: "cancelled" });
    },
    cancel() {},
  });
  expect(state().sendPrompt("看图", [
    { type: "image", mimeType: "image/png", data: "YQ==" },
  ], { editorContext })).toBe(true);
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  state().retryLastPrompt();
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  expect(calls).toBe(2);
  expect(state().items.filter((item) => item.kind === "user").map((item) => item.editorContext))
    .toEqual([editorContext, undefined]);
  state().bindSession(null);
});

it("队列按原顺序核验每条引用，撤权后暂停；普通消息不走引用核验", async () => {
  let release!: (ok: boolean) => void;
  const verify = vi.fn(() => Promise.resolve(true))
    .mockResolvedValueOnce(true)
    .mockImplementationOnce(() => new Promise<boolean>((done) => { release = done; }))
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  const store = createSessionStore(undefined, undefined, undefined, undefined, {
    verifyEditorContext: verify,
  });
  const state = store.getState;
  const sent: string[] = [];
  state().bindSession({
    async prompt(text, before, after, verifyDispatch) {
      if (verifyDispatch) await verifyDispatch();
      before?.();
      sent.push(text);
      after?.();
      return { stopReason: "end_turn" };
    },
    cancel() {},
  });
  expect(state().sendPrompt("第一条", [], { editorContext })).toBe(true);
  expect(state().enqueuePrompt("已撤权", [], { editorContext })).toBe(true);
  expect(state().enqueuePrompt("普通消息")).toBe(true);
  await vi.waitFor(() => expect(release).toBeDefined());
  expect(sent).toEqual([]);
  expect(state().queuedPrompts).toHaveLength(2);
  release(true);
  await vi.waitFor(() => expect(state().queuePaused).toBe(true));
  expect(sent).toEqual([editorWire("第一条", editorContext)]);
  expect(state().queuedPrompts).toHaveLength(1);
  state().resumeQueue();
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  expect(verify).toHaveBeenCalledTimes(4);
  expect(sent).toEqual([editorWire("第一条", editorContext), "普通消息"]);
  state().bindSession(null);
});

it("带图消息在二次核验中换会话，已冻结的选区和附件均不派发", async () => {
  let release!: (ok: boolean) => void;
  const verify = vi.fn(() => Promise.resolve(true))
    .mockResolvedValueOnce(true)
    .mockImplementationOnce(() => new Promise<boolean>((done) => { release = done; }));
  const store = createSessionStore(undefined, undefined, undefined, undefined, {
    verifyEditorContext: verify,
  });
  const state = store.getState;
  const sent = vi.fn();
  store.setState({ activeSessionId: "first" });
  state().bindSession({
    supportsImages: true,
    prompt: () => Promise.reject(new Error("不应走纯文本通道")),
    async promptBlocks(blocks, before, after, verifyDispatch) {
      await verifyDispatch!();
      before?.();
      sent(blocks);
      after?.();
      return { stopReason: "end_turn" };
    },
    cancel() {},
  });
  expect(state().sendPrompt("看图", [
    { type: "image", mimeType: "image/png", data: "YQ==" },
  ], { editorContext })).toBe(true);
  await vi.waitFor(() => expect(release).toBeDefined());
  store.setState({ activeSessionId: "second" });
  release(true);
  await vi.waitFor(() => expect(state().isAgentRunning).toBe(false));
  expect(sent).not.toHaveBeenCalled();
  expect(JSON.stringify(state().items)).not.toContain(focus.path);
  state().bindSession(null);
});
