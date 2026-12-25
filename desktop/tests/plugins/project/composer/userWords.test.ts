/** 一条消息里，哪些字是用户自己写的，哪些是他引用来的。 */
import { expect, it } from "vitest";
import { encodeAnnotationMessage } from "../../../../src/plugins/project/composer/annotationMessage.ts";
import { encodeFileReferenceMessage } from "../../../../src/plugins/project/composer/fileReferences.ts";
import { userWordsOf } from "../../../../src/plugins/project/composer/userWords.ts";
import { browserElement } from "../../../helpers/browserElement.ts";

const quote = (text: string, comment: string) => ({
  id: `q-${text}`,
  replyId: "m1",
  quote: text,
  prefix: "",
  suffix: "",
  comment,
});
const annotation = {
  id: "a1",
  project: "D:/project",
  path: "D:/project/design.md",
  source: false,
  quote: "文档原文",
  prefix: "",
  suffix: "",
  offset: 0,
  revision: "rev",
  comment: "这里写错了",
};

it("普通消息原样是他说的", () => {
  expect(userWordsOf(" 用整数分 ")).toEqual({ own: "用整数分", quoted: [] });
});

it("引用的回复、文档选区不算他说的，写的意见算", () => {
  const text = encodeAnnotationMessage(
    "先别改",
    [annotation],
    [browserElement],
    [quote("建议把门槛改成原价", "为什么？"), quote("要加一列", "")],
  );
  const files = [
    { type: "file" as const, path: "D:/project/a.ts", name: "a.ts" },
  ];
  for (const raw of [text, encodeFileReferenceMessage(text, files)])
    expect(userWordsOf(raw)).toEqual({
      own: "先别改\n为什么？\n这里写错了",
      quoted: ["建议把门槛改成原价", "要加一列", "文档原文"],
    });
});

it("只引用没写别的，他自己的话是空的", () => {
  expect(
    userWordsOf(encodeAnnotationMessage("", [], [], [quote("要加一列", "")])),
  ).toEqual({ own: "", quoted: ["要加一列"] });
});
