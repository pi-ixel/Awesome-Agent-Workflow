import { beforeEach, describe, expect, it } from "vitest";
import { webviewStorage } from "../../../../src/plugins/host/storage/storage.ts";
import { createAnnotationDraftStore } from "../../../../src/plugins/project/composer/annotationDraftStore.ts";
import {
  decodeAnnotationMessage,
  encodeAnnotationMessage,
  mergePromptText,
} from "../../../../src/plugins/project/composer/annotationMessage.ts";
import { encodeFileReferenceMessage } from "../../../../src/plugins/project/composer/fileReferences.ts";
import {
  decodeReplyQuotes,
  encodeReplyQuotes,
  REPLY_QUOTE_LIMIT,
  type ReplyQuote,
} from "../../../../src/plugins/project/composer/replyQuotes.ts";
import type { DocumentAnnotation } from "../../../../src/plugins/documents/types.ts";
import { browserElement } from "../../../helpers/browserElement.ts";

const quote: ReplyQuote = {
  id: "q1",
  replyId: "m1",
  quote: "把重试次数改成 2\n并等待",
  prefix: "建议",
  suffix: "。",
  comment: "为什么是两次？",
};
const annotation: DocumentAnnotation = {
  id: "a1",
  project: "D:/project",
  path: "D:/project/design.md",
  source: false,
  quote: "原文",
  prefix: "",
  suffix: "",
  offset: 0,
  revision: "rev",
  comment: "",
};
const scope = "scope-a";

describe("回复引用的消息格式", () => {
  it.each(["先解释", "", "多行\n\n正文"])("正文 %j 和引用原样往返", (text) => {
    const raw = encodeReplyQuotes(text, [quote]);
    expect(raw.startsWith(text)).toBe(true);
    expect(decodeReplyQuotes(raw)).toMatchObject({ text, quotes: [quote] });
  });

  it("和文档批注、页面元素、文件引用同时存在时各自还原", () => {
    const file = {
      type: "file" as const,
      path: "D:/project/a.ts",
      name: "a.ts",
    };
    for (const [annotations, elements] of [
      [[], []],
      [[annotation], []],
      [[], [browserElement]],
      [[annotation], [browserElement]],
    ] as const) {
      const inner = encodeAnnotationMessage("看这里", annotations, elements, [
        quote,
      ]);
      expect(decodeAnnotationMessage(inner)).toMatchObject({
        text: "看这里",
        annotations,
        quotes: [quote],
      });
      expect(
        decodeAnnotationMessage(encodeFileReferenceMessage(inner, [file])),
      ).toMatchObject({
        text: "看这里",
        annotations,
        quotes: [quote],
        files: [{ path: file.path }],
      });
    }
  });

  it("没有引用的旧消息照常读取", () => {
    expect(decodeAnnotationMessage("普通消息")).toBeNull();
    expect(
      decodeAnnotationMessage(encodeAnnotationMessage("旧", [annotation])),
    ).toMatchObject({ text: "旧", annotations: [annotation], quotes: [] });
  });

  it("引用的原文里带有引用格式也不会被误认", () => {
    const nested = { ...quote, quote: encodeReplyQuotes("里层", [quote]) };
    expect(
      decodeReplyQuotes(encodeReplyQuotes("外层", [nested])),
    ).toMatchObject({ text: "外层", quotes: [nested] });
  });

  it("给 Agent 的说明改过措辞后，旧消息仍能读出引用", () => {
    for (const text of ["看这里", ""]) {
      const raw = encodeReplyQuotes(text, [quote]);
      const reworded = raw.replace(/(\[AAW 回复引用：).*(\]\n)/, "$1旧说明$2");
      expect(reworded).not.toBe(raw);
      expect(decodeReplyQuotes(reworded)).toMatchObject({
        text,
        quotes: [quote],
      });
    }
    expect(decodeReplyQuotes("[AAW 回复引用：只是提到这几个字")).toBeNull();
  });

  it("补充消息合并时保留双方的引用", () => {
    const second = { ...quote, id: "q2", quote: "另一段" };
    const merged = mergePromptText(
      encodeAnnotationMessage("先", [], [], [quote]),
      encodeAnnotationMessage("后", [], [], [second]),
    );
    expect(decodeAnnotationMessage(merged ?? "")).toMatchObject({
      text: "先\n\n后",
      quotes: [quote, second],
    });
  });
});

describe("回复引用的草稿", () => {
  beforeEach(() => localStorage.clear());

  it("按会话保存，重启后还在，损坏的条目被丢弃", () => {
    const { service } = createAnnotationDraftStore(webviewStorage);
    expect(service.putQuotes(scope, [quote])).toBe(true);
    const key = `${scope}/document-annotations-v1`;
    const saved = JSON.parse(localStorage.getItem(key)!) as {
      quotes: unknown[];
    };
    saved.quotes.push({ id: "broken" });
    localStorage.setItem(key, JSON.stringify(saved));

    const restarted = createAnnotationDraftStore(webviewStorage).service;
    restarted.ensure(scope);
    restarted.ensure("scope-b");
    expect(restarted.getState().drafts[scope]?.quotes).toEqual([quote]);
    expect(restarted.getState().drafts["scope-b"]?.quotes).toEqual([]);
  });

  it("旧版草稿没有引用字段，批注照常读出", () => {
    localStorage.setItem(
      `${scope}/document-annotations-v1`,
      JSON.stringify({
        annotations: [annotation],
        browserElements: [],
        submissions: {},
      }),
    );
    const { service } = createAnnotationDraftStore(webviewStorage);
    service.ensure(scope);
    expect(service.getState().drafts[scope]).toMatchObject({
      annotations: [annotation],
      quotes: [],
    });
  });

  it("提交后移出草稿，失败时能取回，不影响期间新加的引用", () => {
    const { service } = createAnnotationDraftStore(webviewStorage);
    service.putQuotes(scope, [quote]);
    const prompt = encodeAnnotationMessage("发送", [], [], [quote]);
    expect(service.submit(scope, prompt)).toBe(true);
    expect(service.getState().drafts[scope]?.quotes).toEqual([]);

    const later = { ...quote, id: "q2" };
    service.putQuotes(scope, [later]);
    service.settle(prompt, true);
    const [id] = Object.keys(service.getState().drafts[scope]!.submissions);
    expect(service.recover(scope, id!)).toBe("发送");
    expect(service.getState().drafts[scope]?.quotes).toEqual([later, quote]);
  });

  it("新会话转正时引用跟着草稿走", () => {
    const { service } = createAnnotationDraftStore(webviewStorage);
    service.putQuotes(scope, [quote]);
    service.migrate(scope, "scope-b");
    expect(service.getState().drafts["scope-b"]?.quotes).toEqual([quote]);
    expect(service.getState().drafts[scope]?.quotes).toEqual([]);
  });

  it("过长时拒绝保存并保留原有内容", () => {
    const { service } = createAnnotationDraftStore(webviewStorage);
    service.putQuotes(scope, [quote]);
    const long = { ...quote, quote: "字".repeat(REPLY_QUOTE_LIMIT + 1) };
    expect(service.putQuotes(scope, [quote, long])).toBe(false);
    expect(service.getState().error).toContain("引用过长");
    expect(service.getState().drafts[scope]?.quotes).toEqual([quote]);
  });
});
