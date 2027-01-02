import { decodeAnnotationMessage } from "./annotationMessage.ts";

/** 一条用户消息里，哪些字是他自己写的，哪些是他引用来的。 */
export interface UserWords {
  /** 正文和他对每段引用写的意见。 */
  readonly own: string;
  /** 引用的原文：Agent 说过的话、文档里的选区。不能当成他说的。 */
  readonly quoted: readonly string[];
}

export function userWordsOf(raw: string): UserWords {
  const message = decodeAnnotationMessage(raw);
  if (!message) return { own: raw.trim(), quoted: [] };
  const cited = [...message.quotes, ...message.annotations];
  return {
    own: [message.text, ...cited.map(({ comment }) => comment)]
      .map((part) => part.trim())
      .filter(Boolean)
      .join("\n"),
    quoted: cited.map(({ quote }) => quote),
  };
}
