import {
  REPLY_QUOTE_CONTEXT,
  type ReplyQuote,
} from "../../composer/replyQuotes.ts";
import type { AssistantMessageItem, SessionItem } from "../types.ts";

/** 标在 Agent 回复的正文上；选区只从带这个标记的元素里取。 */
export const replyTextSelector = "[data-reply-text]";

const ignored =
  'svg,style,script,input,select,textarea,[data-icon-hover-button],[aria-hidden="true"],[data-file-find-ignore]';
const blocks =
  "address,article,aside,blockquote,details,div,dl,dd,dt,figure,h1,h2,h3,h4,h5,h6,hr,li,ol,p,pre,section,summary,table,tr,ul";

interface Chunk {
  /** 文字节点，或整体代表一条公式的元素。 */
  readonly node: Text | Element;
  readonly start: number;
  readonly end: number;
}

/** 读出回复渲染后的文字：块之间换行，单元格用竖线隔开，公式还原成 TeX。 */
export function readReplyText(root: HTMLElement) {
  const chunks: Chunk[] = [];
  let text = "";
  let separator = "";

  const append = (node: Text | Element, value: string) => {
    if (separator && text) text += separator;
    separator = "";
    chunks.push({ node, start: text.length, end: text.length + value.length });
    text += value;
  };
  const visit = (node: Node, isCode: boolean) => {
    if (node instanceof Text) {
      // Markdown 块之间的排版换行不是正文。
      if (!isCode && node.data.includes("\n") && !node.data.trim()) return;
      if (node.data) append(node, node.data);
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.matches(".katex")) {
      const tex = node.querySelector(
        'annotation[encoding="application/x-tex"]',
      )?.textContent;
      if (tex) append(node, `$${tex.trim()}$`);
      return;
    }
    if (node.matches(ignored)) return;
    const isBlock = node.matches(blocks);
    if (isBlock || node.tagName === "BR") separator = "\n";
    else if (node.matches("td,th") && node.previousElementSibling)
      separator ||= " | ";
    for (const child of node.childNodes)
      visit(child, isCode || node.tagName === "PRE");
    if (isBlock) separator = "\n";
  };
  visit(root, false);

  function selection(range: Range): { start: number; end: number } | null {
    let start = -1;
    let end = -1;
    for (const chunk of chunks) {
      if (!range.intersectsNode(chunk.node)) continue;
      const from = chunk.node === range.startContainer ? range.startOffset : 0;
      const to =
        chunk.node === range.endContainer
          ? range.endOffset
          : chunk.end - chunk.start;
      if (to <= from) continue;
      if (start < 0) start = chunk.start + from;
      end = chunk.start + to;
    }
    if (start < 0) return null;
    const picked = text.slice(start, end);
    if (!picked.trim()) return null;
    return {
      start: start + picked.length - picked.trimStart().length,
      end: end - (picked.length - picked.trimEnd().length),
    };
  }

  function range(start: number, end: number): Range | null {
    const first = chunks.find((chunk) => chunk.end > start);
    const last = chunks.filter((chunk) => chunk.start < end).at(-1);
    if (!first || !last) return null;
    const result = document.createRange();
    if (first.node instanceof Text)
      result.setStart(first.node, Math.max(0, start - first.start));
    else result.setStartBefore(first.node);
    if (last.node instanceof Text)
      result.setEnd(last.node, Math.min(last.node.length, end - last.start));
    else result.setEndAfter(last.node);
    return result;
  }
  return { text, selection, range };
}

/** 当前选区落在哪条回复、选了哪些字；跨多条回复时不作为引用。 */
export function readReplySelection(
  viewport: HTMLElement,
  selection: Selection | null,
) {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const selected = selection.getRangeAt(0);
  const hits = Array.from(
    viewport.querySelectorAll<HTMLElement>(replyTextSelector),
  ).flatMap((root) => {
    if (!selected.intersectsNode(root)) return [];
    const reply = readReplyText(root);
    const found = reply.selection(selected);
    return found ? [{ root, reply, ...found }] : [];
  });
  const [hit] = hits;
  if (!hit || hits.length > 1) return null;
  const { root, reply, start, end } = hit;
  const itemId = root.closest<HTMLElement>("[data-item-id]")?.dataset.itemId;
  const range = reply.range(start, end);
  if (!itemId || !range) return null;
  return {
    itemId,
    range,
    quote: reply.text.slice(start, end),
    prefix: reply.text.slice(Math.max(0, start - REPLY_QUOTE_CONTEXT), start),
    suffix: reply.text.slice(end, end + REPLY_QUOTE_CONTEXT),
  };
}

const squeeze = (text: string) => text.replace(/\s+/g, "");

/** 在已渲染的回复里找回原文；流式与落定后的换行可能不同，比较时不计空白。 */
export function locateReplyQuote(
  root: HTMLElement,
  quote: ReplyQuote,
): Range | null {
  const reply = readReplyText(root);
  const offsets: number[] = [];
  let text = "";
  for (let index = 0; index < reply.text.length; index += 1) {
    const char = reply.text[index]!;
    if (/\s/.test(char)) continue;
    offsets.push(index);
    text += char;
  }
  const wanted = squeeze(quote.quote);
  if (!wanted) return null;
  const prefix = squeeze(quote.prefix);
  const suffix = squeeze(quote.suffix);
  let found = -1;
  for (
    let at = text.indexOf(wanted);
    at >= 0;
    at = text.indexOf(wanted, at + 1)
  ) {
    if (found < 0) found = at;
    if (
      text.slice(Math.max(0, at - prefix.length), at) === prefix &&
      text.startsWith(suffix, at + wanted.length)
    ) {
      found = at;
      break;
    }
  }
  if (found < 0) return null;
  return reply.range(offsets[found]!, offsets[found + wanted.length - 1]! + 1);
}

const words = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * 引用出自哪条回复。同一个消息 ID 可能拆成多段，重新载入历史后 ID 也可能变，
 * 所以 ID 只缩小范围，再比较原文；链接、公式等渲染后与源码不同，按词比对。
 */
export function findQuotedReply(
  items: readonly SessionItem[],
  quote: ReplyQuote,
): { readonly item: AssistantMessageItem; readonly index: number } | null {
  const replies = items.flatMap((item, index) =>
    item.kind === "assistant" ? [{ item, index }] : [],
  );
  const sameId = replies.filter(
    ({ item }) => (item.messageId ?? item.id) === quote.replyId,
  );
  if (sameId.length === 1) return sameId[0]!;
  const quoted = words(quote.quote);
  const around = [...words(quote.prefix), ...words(quote.suffix)];
  const share = (text: string, list: readonly string[]) =>
    list.length
      ? list.filter((word) => text.includes(word)).length / list.length
      : 0;
  let best: { reply: (typeof replies)[number]; score: number } | null = null;
  for (const reply of sameId.length ? sameId : replies) {
    const match = quoted.length
      ? share(reply.item.text, quoted)
      : Number(reply.item.text.includes(quote.quote));
    if (!sameId.length && match < 0.8) continue;
    const score = match * 2 + share(reply.item.text, around);
    if (!best || score > best.score) best = { reply, score };
  }
  return best?.reply ?? null;
}

const HIGHLIGHT = "reply-quote";

/** 与文档批注的定位标记同一种样子。 */
export const replyQuoteHighlightStyle = `::highlight(${HIGHLIGHT}) { background: color-mix(in srgb, var(--color-annotation-underline) 22%, transparent); text-decoration: underline var(--color-annotation-underline); }`;

/** 标出一段原文，返回清除函数；后标的会顶掉先标的。 */
export function highlightReplyQuote(range: Range): () => void {
  if (typeof CSS === "undefined" || !CSS.highlights) return () => {};
  const highlight = new Highlight(range);
  // 会话查找的当前命中要压在它上面。
  highlight.priority = -1;
  CSS.highlights.set(HIGHLIGHT, highlight);
  return () => {
    if (CSS.highlights.get(HIGHLIGHT) === highlight)
      CSS.highlights.delete(HIGHLIGHT);
  };
}
