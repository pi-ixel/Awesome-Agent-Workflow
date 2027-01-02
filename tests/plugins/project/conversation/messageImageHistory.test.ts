import type { UserMessageItem } from "../../../../src/plugins/project/types.ts";
import { expect, it, vi } from "vitest";
import { nativeMessageImages } from "../../../../src/plugins/project/conversation/snapshotStorage.ts";
import { codeAgentAdapter } from "../../../../src/plugins/agents/enhancements/codeagent/adapter.ts";
import { IDBFactory } from "fake-indexeddb";
import {
  createMessageImageHistory,
  restoreMessageImages,
} from "../../../../src/plugins/project/conversation/messageImageHistory.ts";
const image = { type: "image", mimeType: "image/png", data: "YWJj" };
const analysis = "\n\n[已分析用户附件图片]\n图片描述";
const analysisOptions = {
  matchesImageReplaySuffix: codeAgentAdapter.matchesImageReplaySuffix,
};
const user = (
  id: string,
  text: string,
  attachments?: unknown[],
): UserMessageItem => ({ kind: "user", id, text, createdAt: "", attachments });

it("升级等待已发送图片写完，其他会话写入成功不能覆盖失败", async ({
  onTestFinished,
}) => {
  vi.spyOn(nativeMessageImages, "available").mockReturnValue(true);
  vi.spyOn(nativeMessageImages, "read").mockResolvedValue(null);
  let finishWrite!: () => void;
  const slowWrite = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  const write = vi
    .spyOn(nativeMessageImages, "write")
    .mockRejectedValueOnce(new Error("磁盘已满"))
    .mockReturnValueOnce(slowWrite)
    .mockResolvedValue(undefined);
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const history = createMessageImageHistory();
  const items = [user("1", "附图", [image])];
  await expect(history.save("a", items)).rejects.toThrow("磁盘已满");
  const saving = history.save("b", items);
  const flush = history.flushForUpdate();
  const failed = vi.fn();
  void flush.catch(failed);
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(failed).not.toHaveBeenCalled();
  finishWrite();
  await saving;
  await expect(flush).rejects.toThrow("磁盘已满");
  await history.saveFailure.retry();
  expect(write.mock.calls.map(([scope]) => scope)).toEqual(["a", "b", "a"]);
  await expect(history.flushForUpdate()).resolves.toBeUndefined();
});
it("restores missing images without replacing replay attachments", () => {
  const saved = [user("a", "这是啥", [image])];
  expect(restoreMessageImages([user("replay", "这是啥")], saved)[0]).toEqual(
    user("replay", "这是啥", [image]),
  );
  const replay = [
    user("replay", "这是啥", [{ type: "image", data: "remote" }]),
  ];
  expect(restoreMessageImages(replay, saved)).toEqual(replay);
});

it("只在 CodeAgent 回放中还原追加描述前的原文和纯图提示", () => {
  const marker = "请查看图片。\n[AAW 图片请求 123]";
  const literal = `正文里引用标记${analysis}`;
  const saved = [
    user("text", literal, [image]),
    { ...user("image", "", [image]), imageFallbackText: marker },
  ];
  const replay = [
    user("r1", literal + analysis),
    user("r2", marker + analysis),
  ];
  expect(restoreMessageImages(replay, saved)).toEqual(replay);
  expect(restoreMessageImages(replay, saved, analysisOptions)).toEqual([
    user("r1", literal, [image]),
    { ...user("r2", "", [image]), imageFallbackText: marker },
  ]);
});

it("回放正文同时可能属于原样提示或带图提示时保持原样", () => {
  const raw = "看一下" + analysis;
  const saved = [user("a", "看一下", [image]), user("b", raw)];
  const replay = [user("r", raw)];
  expect(restoreMessageImages(replay, saved, analysisOptions)).toEqual(replay);
  expect(
    restoreMessageImages(replay, saved, {
      ...analysisOptions,
      isFork: true,
    }),
  ).toEqual(replay);
});
it("does not guess repeated prompts in partial history", () => {
  const saved = [
    user("a", "这是啥", [image]),
    user("b", "这是啥", [{ ...image, data: "other" }]),
  ];
  const replay = [user("r", "这是啥")];
  expect(restoreMessageImages(replay, saved)).toEqual(replay);
  expect(
    restoreMessageImages([user("r1", "这是啥"), user("r2", "这是啥")], saved),
  ).toEqual([
    user("r1", "这是啥", [image]),
    user("r2", "这是啥", [{ ...image, data: "other" }]),
  ]);
});
it("copies only images from the verified history prefix when forking", () => {
  const saved = [
    user("a", "这是啥", [image]),
    user("b", "这是啥", [{ ...image, data: "later" }]),
    user("c", "最后一轮", [{ ...image, data: "last" }]),
  ];
  const replay = [user("r1", "这是啥")];
  expect(restoreMessageImages(replay, saved, { isFork: true })).toEqual([
    user("r1", "这是啥", [image]),
  ]);
  const unverified = [user("r2", "最后一轮")];
  expect(restoreMessageImages(unverified, saved, { isFork: true })).toEqual(
    unverified,
  );
});
it("isolates sessions and preserves images when replay omits them", async () => {
  globalThis.indexedDB = new IDBFactory();
  const images = createMessageImageHistory();
  await images.save("agent/a", [user("a", "图片", [image])]);
  await images.save("agent/a", [user("r", "图片")]);
  expect(await images.read("agent/a")).toEqual([
    { text: "图片", attachments: [image] },
  ]);
  expect(await images.read("agent/b")).toEqual([]);
});

it("部分回放重复提问后，再发图和多次重启都保住新旧原图", async () => {
  globalThis.indexedDB = new IDBFactory();
  const first = createMessageImageHistory();
  const older = { ...image, data: "b2xk" };
  const newest = { ...image, data: "bmV3" };
  await first.save("scope", [
    user("a", "看一下", [older]),
    user("b", "看一下", [image]),
  ]);
  await first.dispose();
  const restarted = createMessageImageHistory();
  const replay = [user("r", "看一下" + analysis)];
  expect(
    restoreMessageImages(
      replay,
      await restarted.read("scope"),
      analysisOptions,
    ),
  ).toEqual(replay);
  const latest = [...replay, user("c", "新图", [newest])];
  await restarted.save("scope", latest);
  await restarted.save("scope", latest);
  await restarted.dispose();

  const again = createMessageImageHistory();
  const saved = await again.read("scope");
  expect(saved.filter((item) => item.attachments?.length)).toEqual([
    { text: "新图", attachments: [newest] },
    { text: "看一下", attachments: [older], retained: true },
    { text: "看一下", attachments: [image], retained: true },
  ]);
  const chronological = [
    user("r1", "看一下" + analysis),
    user("r2", "新图" + analysis),
  ];
  expect(restoreMessageImages(chronological, saved, analysisOptions)).toEqual([
    chronological[0],
    user("r2", "新图", [newest]),
  ]);
  await again.removeSession("scope");
  expect(await createMessageImageHistory().read("scope")).toEqual([]);
});

it("原生附件读取失败时不覆盖文件，重试合并旧图和刚发的新图", async () => {
  vi.spyOn(nativeMessageImages, "available").mockReturnValue(true);
  vi.spyOn(nativeMessageImages, "read")
    .mockRejectedValueOnce(new Error("暂时无法读取"))
    .mockResolvedValue(
      JSON.stringify([{ text: "原图", attachments: [image] }]),
    );
  const write = vi
    .spyOn(nativeMessageImages, "write")
    .mockResolvedValue(undefined);
  try {
    const history = createMessageImageHistory();
    const newImage = { ...image, data: "bmV3" };
    await expect(
      history.save("scope", [user("n", "新图", [newImage])]),
    ).rejects.toThrow("暂时无法读取");
    expect(write).not.toHaveBeenCalled();
    await history.saveFailure.retry();
    expect(write).toHaveBeenCalledExactlyOnceWith(
      "scope",
      JSON.stringify([
        { text: "新图", attachments: [newImage] },
        { text: "原图", attachments: [image], retained: true },
      ]),
    );
  } finally {
    vi.restoreAllMocks();
  }
});

it("drains attachment writes on disposal and ignores writes from the old owner", async () => {
  globalThis.indexedDB = new IDBFactory();
  const old = createMessageImageHistory();
  const written = old.save("scope", [user("a", "image", [image])]);
  await old.dispose();
  await written;
  await old.save("scope", [user("a", "stale", [{ ...image, data: "old" }])]);
  expect(await old.read("scope")).toEqual([]);
  const current = createMessageImageHistory();
  expect(await current.read("scope")).toEqual([
    { text: "image", attachments: [image] },
  ]);
});

it("persists a per-message image fallback marker across storage owners", async () => {
  globalThis.indexedDB = new IDBFactory();
  const first = createMessageImageHistory();
  await first.save("codeagent/session", [
    {
      ...user("a", "", [image]),
      imageFallbackText: "请查看图片。 [id: unique]",
    },
  ]);
  await first.dispose();
  const second = createMessageImageHistory();
  expect(await second.read("codeagent/session")).toEqual([
    {
      text: "",
      attachments: [image],
      imageFallbackText: "请查看图片。 [id: unique]",
    },
  ]);
  expect(await second.read("other/session")).toEqual([]);
  await second.dispose();
});

it("only hides an exact unique persisted marker and restores its image", () => {
  const marker = "请查看图片。\n[AAW 图片请求 123]";
  const saved = [{ text: "", attachments: [image], imageFallbackText: marker }];
  const restored = restoreMessageImages(
    [user("r", marker)],
    saved,
  )[0] as UserMessageItem;
  expect(restored.text).toBe("");
  expect(restored.attachments).toEqual([image]);
  expect(restored.imageFallbackText).toBe(marker);
  const duplicate = [user("r1", marker), user("r2", marker)];
  expect(restoreMessageImages(duplicate, saved)).toEqual(duplicate);
  expect(
    restoreMessageImages(
      [user("r", marker)],
      [{ text: "", attachments: [image] }],
    ),
  ).toEqual([user("r", marker)]);
});
it("removes a session from memory and legacy storage and rejects late image saves", async () => {
  globalThis.indexedDB = new IDBFactory();
  const history = createMessageImageHistory();
  await history.save("deleted", [user("a", "private", [image])]);
  await history.save("retained", [user("b", "keep", [image])]);
  await history.removeSession("deleted");
  await history.save("deleted", [user("late", "private", [image])]);
  expect(await history.read("deleted")).toEqual([]);
  await history.dispose();
  const restarted = createMessageImageHistory();
  expect(await restarted.read("deleted")).toEqual([]);
  expect(await restarted.read("retained")).toHaveLength(1);
  await restarted.dispose();
});
