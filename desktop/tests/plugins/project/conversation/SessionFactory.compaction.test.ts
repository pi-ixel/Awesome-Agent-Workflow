import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { session as createRuntime } from "../../../helpers/sessionRuntime.ts";
import { SessionFactory } from "../../../../src/plugins/project/conversation/SessionFactory.ts";
import { textFingerprint } from "../../../../src/plugins/project/conversation/historyCompaction.ts";
import type { HistoryEvidence } from "../../../../src/plugins/host/types.ts";
import type { AcpSessionEvent } from "../../../../src/plugins/acpRuntime/events.ts";
import { createMessageImageHistory } from "../../../../src/plugins/project/conversation/messageImageHistory.ts";
import { createLogger } from "../../../../src/shared/logging/logger.ts";
import type { UserMessageItem } from "../../../../src/plugins/project/conversation/types.ts";
import { sessionLogKey } from "../../../../src/plugins/project/conversation/snapshotStorage.ts";
import { codeAgentAdapter } from "../../../../src/plugins/agents/enhancements/codeagent/adapter.ts";

const sid = "session-1";
const summary = "This session is being continued: 完整摘要。";
const user = (text: string, id: string): UserMessageItem => ({
  kind: "user",
  id,
  text,
  createdAt: "",
});
const chunk = (text: string, messageId: string): AcpSessionEvent => ({
  type: "user_message_chunk",
  sessionId: sid,
  text,
  messageId,
});
async function setup() {
  const runtime = createRuntime("D:/repo", "codeagent");
  runtime.adapter = {
    ...runtime.adapter,
    readHistoryEvidence: () => Promise.resolve(null),
    matchesImageReplaySuffix: codeAgentAdapter.matchesImageReplaySuffix,
  };
  const listeners = new Set<(event: AcpSessionEvent) => void>();
  vi.spyOn(runtime.session, "onEvent").mockImplementation((fn) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  });
  const emit = (event: AcpSessionEvent) => {
    runtime.store.getState().handleEvent(event);
    for (const fn of listeners) fn(event);
  };
  const load = vi
    .spyOn(runtime.session, "loadSession")
    .mockImplementation(() => {
      emit(chunk("hello", "u"));
      emit(chunk(summary.slice(0, 10), "summary"));
      emit(chunk(summary.slice(10), "summary"));
      return Promise.resolve({});
    });
  const evidence: HistoryEvidence = {
    version: "stable",
    users: await Promise.all(
      ["hello", summary].map(async (text, i) => ({
        digest: await textFingerprint(text),
        bytes: new TextEncoder().encode(text).length,
        compact: i === 1,
        sourceId: `source-${i}`,
      })),
    ),
  };
  const read = vi.fn(() => Promise.resolve(evidence as HistoryEvidence | null));
  const images = createMessageImageHistory();
  const factory = new SessionFactory(
    () => Promise.resolve([]),
    images,
    createLogger,
    read,
  );
  return { runtime, emit, load, evidence, read, factory, images, listeners };
}

it("retries ownership registration on the same ACP session after a write fails", async () => {
  const runtime = createRuntime("D:/repo", "codeagent");
  const create = vi.spyOn(runtime.session, "newSession").mockResolvedValue({ sessionId: sid });
  const establish = vi.fn().mockRejectedValueOnce(new Error("无法确认归属")).mockResolvedValue(undefined);
  const factory = new SessionFactory(() => Promise.resolve([]), undefined, createLogger, undefined,
    () => Promise.resolve({ servers: [], establish }));
  await expect(factory.ensureCreated(runtime)).rejects.toThrow("无法确认归属");
  await expect(factory.ensureCreated(runtime)).resolves.toEqual({ sessionId: sid });
  expect(create).toHaveBeenCalledTimes(1);
  expect(establish.mock.calls).toEqual([[sid], [sid]]);
});

describe("CodeAgent compaction loading", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it.each(["empty", "failed", "resumed"] as const)(
    "普通历史回放保留可见快照和待发队列（%s）",
    async (result) => {
      const { runtime, factory, read, load, emit } = await setup();
      read.mockResolvedValue(null);
      const preview = [user("已显示的历史", "preview")];
      const queue = [{ id: "queued", text: "等待发送", attachments: [] }];
      runtime.store.setState({ items: preview, queuedPrompts: queue, queuePaused: true });
      let finish!: () => void;
      let start!: () => void;
      const started = new Promise<void>((resolve) => { start = resolve; });
      load.mockImplementationOnce(() => {
        start();
        return new Promise((resolve, reject) => {
          finish = () => {
            if (result === "failed") {
              emit(chunk("未完成的历史", "partial"));
              reject(new Error("连接中断"));
              return;
            }
            if (result === "resumed") emit(chunk("完整回放", "restored"));
            resolve({});
          };
        });
      });
      const loading = factory.load(runtime, sid);
      await started;
      expect(runtime.store.getState().historyPreview?.items).toBe(preview);
      expect(runtime.store.getState().queuedPrompts).toBe(queue);
      finish();
      if (result === "failed") await expect(loading).rejects.toThrow("连接中断");
      else await loading;
      const state = runtime.store.getState();
      expect(state.historyPreview).toBeUndefined();
      expect(state.items.map((item) => item.kind === "user" && item.text)).toEqual(
        [result === "resumed" ? "完整回放" : "已显示的历史"],
      );
      expect(state.queuedPrompts).toBe(queue);
      expect(state.queuePaused).toBe(true);
    },
  );

  it("冷启动预览先补本地图片，CodeAgent 回放后继续显示原文与纯图", async ({
    onTestFinished,
  }) => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { runtime, factory, load, emit, read, images } = await setup();
    read.mockResolvedValue(null);
    const scope = JSON.stringify(["codeagent", "d:/repo#session-1"]);
    const text = "请查看截图";
    const marker = "请查看图片。\n[AAW 图片请求 123]";
    const suffix = "\n\n[已分析用户附件图片]\n图片描述";
    const first = { type: "image", mimeType: "image/png", data: "YWJj" };
    const second = { ...first, data: "ZGVm" };
    const sentText = user(text, "first");
    const sentImage = user("", "second");
    await images.save(scope, [
      { ...sentText, attachments: [first] },
      { ...sentImage, attachments: [second], imageFallbackText: marker },
    ]);
    localStorage.setItem(
      sessionLogKey(scope),
      JSON.stringify({
        version: 1,
        savedAt: "2024-01-04T00:00:00Z",
        items: [sentText, sentImage],
      }),
    );
    await factory.restorePreview(runtime, sid);
    expect(runtime.store.getState().items).toMatchObject([
      { text, attachments: [first] },
      { text: "", attachments: [second] },
    ]);
    load.mockImplementationOnce(() => {
      emit(chunk(text + suffix, "prompt"));
      emit(chunk(marker + suffix, "image-only"));
      return Promise.resolve({});
    });
    await factory.load(runtime, sid);
    expect(runtime.store.getState().items).toMatchObject([
      { id: "first", text, attachments: [first] },
      { id: "second", text: "", attachments: [second], imageFallbackText: marker },
    ]);
    await images.save(scope, runtime.store.getState().items);
    await images.dispose();
    const reopened = createMessageImageHistory();
    expect(await reopened.read(scope)).toEqual([
      { text, attachments: [first] },
      { text: "", attachments: [second], imageFallbackText: marker },
    ]);
    await reopened.removeSession(scope);
  });

  it("沿用可唯一匹配的本地消息时间，未知或有歧义的回放时间留空", async () => {
    const { runtime, factory, load, emit, read } = await setup();
    read.mockResolvedValue(null);
    const scope = JSON.stringify(["codeagent", "d:/repo#session-1"]);
    const createdAt = "2024-01-02T03:04:05Z";
    localStorage.setItem(
      sessionLogKey(scope),
      JSON.stringify({
        version: 1,
        savedAt: "2024-01-04T00:00:00Z",
        items: [
          { ...user("hello", "saved-user"), createdAt },
          { kind: "assistant", id: "a1", messageId: "same-id", text: "旧回复内容", createdAt },
          { kind: "assistant", id: "a2", text: "唯一的旧回复", createdAt },
          { kind: "assistant", id: "a3", text: "重复的回复", createdAt },
          { kind: "assistant", id: "a4", messageId: "old-id", text: "相同正文但 ID 不同", createdAt },
        ],
      }),
    );
    load.mockImplementationOnce(() => {
      const replies = [
        { messageId: "same-id", text: "重放回复内容" },
        { text: "唯一的旧回复" },
        { text: "重复的回复" },
        { text: "重复的回复" },
        { messageId: "other-id", text: "相同正文但 ID 不同" },
        { text: "没有本地记录" },
      ];
      replies.forEach((reply, index) => {
        emit(chunk(index === 0 ? "hello" : `prompt-${index}`, `user-${index}`));
        emit({ type: "agent_message_chunk", sessionId: sid, ...reply });
      });
      return Promise.resolve({});
    });
    await factory.load(runtime, sid);
    const items = runtime.store.getState().items;
    expect(items[0]).toMatchObject({ id: "saved-user", createdAt });
    expect(
      items.filter((item) => item.kind === "assistant").map((item) => item.createdAt),
    ).toEqual([createdAt, createdAt, "", "", "", ""]);
    expect(items[2]).toMatchObject({ kind: "user", createdAt: "" });
  });

  it("restores the verified preview when connection recovery interrupts a replay", async () => {
    const { runtime, factory, load, emit } = await setup();
    const preview = [user("last good history", "old")];
    runtime.store.setState({ items: preview });
    load.mockImplementationOnce(() => {
      emit(chunk("partial history", "partial"));
      runtime.recovering = true;
      runtime.store.getState().suspendForRecovery();
      return Promise.resolve({});
    });
    await expect(factory.load(runtime, sid)).rejects.toThrow("历史加载已失效");
    expect(runtime.store.getState().items).toEqual(preview);
    expect(runtime.store.getState().historyPreview).toBeUndefined();
  });
  it("lets a plugin wait until an in-flight history load has settled", async () => {
    const { runtime, factory, load, emit } = await setup();
    await factory.settled(runtime);
    let finish!: () => void;
    load.mockImplementationOnce(() => {
      emit(chunk("hello", "u"));
      return new Promise((resolve) => {
        finish = () => resolve({});
      });
    });
    const loading = factory.load(runtime, sid);
    let settled = false;
    void factory.settled(runtime).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    finish();
    await loading;
    await vi.waitFor(() => expect(settled).toBe(true));
  });
  it("keeps the verified preview visible until source validation completes", async () => {
    const { runtime, factory, read, evidence } = await setup();
    const preview = [user("previous view", "preview")];
    runtime.store.setState({ items: preview });
    let finish!: (value: HistoryEvidence) => void;
    let started!: () => void;
    const checking = new Promise<void>((resolve) => {
      started = resolve;
    });
    read.mockResolvedValueOnce(evidence).mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const loading = factory.load(runtime, sid);
    await checking;
    expect(runtime.store.getState().historyPreview?.items).toBe(preview);
    finish(evidence);
    await loading;
    expect(runtime.store.getState().historyPreview).toBeUndefined();
    expect(runtime.store.getState().items[1]?.kind).toBe("compaction");
  });
  it("preserves live content arriving during validation instead of rolling it back", async () => {
    const { runtime, factory, read, evidence } = await setup();
    read.mockResolvedValueOnce(evidence).mockImplementationOnce(() => {
      runtime.store.setState({ items: [user("live update", "live")] });
      return Promise.resolve(evidence);
    });
    await factory.load(runtime, sid);
    expect(runtime.store.getState().items).toEqual([
      user("live update", "live"),
    ]);
    expect(runtime.store.getState().historyPreview).toBeUndefined();
  });
  it("normalizes only after a successful complete replay and restores actual user images", async () => {
    const { runtime, factory, images, listeners } = await setup();
    const scope = JSON.stringify(["codeagent", "d:/repo#session-1"]);
    const picture = { type: "image", data: "AA", mimeType: "image/png" };
    await images.save(scope, [
      { ...user("hello", "u"), attachments: [picture] },
      user(summary, "s"),
    ]);
    await factory.load(runtime, sid);
    expect(runtime.store.getState().items.map((i) => i.kind)).toEqual([
      "user",
      "compaction",
    ]);
    expect(runtime.store.getState().items[0]).toMatchObject({
      text: "hello",
      attachments: [picture],
    });
    expect(listeners.size).toBe(0);
    await factory.load(runtime, sid);
    expect(
      runtime.store.getState().items.filter((i) => i.kind === "compaction"),
    ).toHaveLength(1);
  });
  it("retains the original replay when source evidence changes or cannot be read", async () => {
    const { runtime, factory, read, evidence } = await setup();
    read
      .mockResolvedValueOnce(evidence)
      .mockResolvedValueOnce({ ...evidence, version: "changed" });
    await factory.load(runtime, sid);
    expect(runtime.store.getState().items[1]).toMatchObject({
      kind: "user",
      text: summary,
    });
    read.mockRejectedValue(new Error("unavailable"));
    await factory.load(runtime, sid);
    expect(runtime.store.getState().items[1]).toMatchObject({
      kind: "user",
      text: summary,
    });
  });
  it("restores the last good preview after a partial replay failure", async () => {
    const { runtime, factory, load, emit } = await setup();
    const preview = [user("last good snapshot", "saved")];
    runtime.store.setState({ items: preview });
    load.mockImplementationOnce(() => {
      emit(chunk("partial", "x"));
      return Promise.reject(new Error("load failed"));
    });
    await expect(factory.load(runtime, sid)).rejects.toThrow("load failed");
    expect(runtime.store.getState().items).toEqual(preview);
  });
  it("does not commit, clear or restore anything after the runtime is disposed", async () => {
    const { runtime, factory, load, emit } = await setup();
    load.mockImplementationOnce(() => {
      emit(chunk(summary, "s"));
      runtime.disposed = true;
      runtime.store.getState().clear();
      runtime.store.setState({ items: [user("new view", "new")] });
      return Promise.resolve({});
    });
    await expect(factory.load(runtime, sid)).rejects.toThrow("历史加载已失效");
    expect(runtime.store.getState().items).toEqual([user("new view", "new")]);
  });
  it("rejects overlapping loads on one runtime instead of mixing their events", async () => {
    const { runtime, factory, read, evidence } = await setup();
    let release!: (value: HistoryEvidence) => void;
    read.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const first = factory.load(runtime, sid);
    await expect(factory.load(runtime, sid)).rejects.toThrow(
      "历史加载正在进行",
    );
    release(evidence);
    await first;
    expect(runtime.store.getState().items[1]?.kind).toBe("compaction");
  });
  it("does not read CodeAgent evidence for other adapters", async () => {
    const { runtime, factory, read } = await setup();
    runtime.adapter = {
      ...runtime.adapter,
      id: "icode",
      readHistoryEvidence: undefined,
    };
    await factory.load(runtime, sid);
    expect(read).not.toHaveBeenCalled();
    expect(runtime.store.getState().items[1]?.kind).toBe("user");
  });
  it("preserves older sent selections on offline preview saves only for the same agent and session", async () => {
    const { runtime, factory, read } = await setup();
    read.mockResolvedValue(null);
    const scope = "d:/repo#session-1";
    const key = (id: string) => sessionLogKey(JSON.stringify(["codeagent", id]));
    const records = [{
      id: "older",
      messageId: "first",
      editorContext: { version: 1, references: [{
        docId: "former", version: 2, path: "src/App.java",
        cursor: { line: 1, column: 2 },
        selection: { from: { line: 1, column: 1 }, to: { line: 1, column: 2 }, text: "x" },
      }] },
    }];
    localStorage.setItem(key(scope), JSON.stringify({
      version: 1, savedAt: "2024-01-04T00:00:00Z",
      items: [user("latest", "new")], editorRecords: records,
    }));
    await runtime.store.getState().setSessionLogTarget(scope);
    await factory.restorePreview(runtime, sid);
    expect(runtime.store.getState().items).toMatchObject([{ text: "latest" }]);
    runtime.store.setState({ items: [user("next", "newer")] });
    await runtime.store.getState().flushSessionLog();
    expect(JSON.parse(localStorage.getItem(key(scope)) ?? "null")).toMatchObject({
      items: [{ text: "next" }], editorRecords: records,
    });
    const different = "d:/repo#session-2";
    await runtime.store.getState().setSessionLogTarget(different);
    await factory.restorePreview(runtime, sid);
    runtime.store.setState({ items: [user("other", "separate")] });
    await runtime.store.getState().flushSessionLog();
    expect(JSON.parse(localStorage.getItem(key(different)) ?? "null")).not.toHaveProperty("editorRecords");
    await runtime.store.getState().setSessionLogTarget(null);
  });
  it("normalizes old snapshots before showing them; unavailable evidence preserves them", async () => {
    const { runtime, factory, read } = await setup();
    await runtime.store.getState().setSessionLogTarget("d:/repo#session-1");
    runtime.store.setState({ items: [user("hello", "u"), user(summary, "s")] });
    await runtime.store.getState().flushSessionLog();
    runtime.store.getState().clear();
    await factory.restorePreview(runtime, sid);
    expect(runtime.store.getState().items[1]?.kind).toBe("compaction");
    runtime.store.getState().clear();
    read.mockResolvedValue(null);
    await factory.restorePreview(runtime, sid);
    expect(runtime.store.getState().items[1]).toMatchObject({
      kind: "user",
      text: summary,
    });
    await runtime.store.getState().setSessionLogTarget(null);
  });
});
