import type { SessionItem } from "./types.ts";

type Chunk = {
  readonly type: string;
  readonly sessionId: string;
  readonly messageId?: string;
  readonly partId?: string;
  readonly text: string;
  readonly replace?: boolean;
  readonly removed?: boolean;
};

type Span = {
  readonly itemId: string;
  readonly siblings: Span[];
  length: number;
  attachments: number;
};

function key(event: Chunk) {
  return JSON.stringify([
    event.sessionId,
    event.messageId,
    event.type,
    event.partId,
  ]);
}

/** 仅记各片段在条目中的长度，不复制正文。相邻文本仍然共用一条可播放的消息。 */
export class MessageParts {
  private readonly spans = new Map<string, Span>();
  private readonly byItem = new Map<string, Span[]>();

  clear() {
    this.spans.clear();
    this.byItem.clear();
  }

  append(event: Chunk, itemId: string, count: number) {
    const id = key(event);
    let span = this.spans.get(id);
    if (!span) {
      const siblings = this.byItem.get(itemId) ?? [];
      span = { itemId, siblings, length: 0, attachments: 0 };
      siblings.push(span);
      this.byItem.set(itemId, siblings);
      this.spans.set(id, span);
    }
    span.length += event.text.length;
    span.attachments += count;
  }

  /** 返回空值时沿用流式缓冲。封口后的补充、回写及删除按原条目位置更新。 */
  edit(
    event: Chunk,
    openId: string | null,
    attachments: readonly unknown[],
    readItems: (itemId: string) => readonly SessionItem[],
  ) {
    const id = key(event);
    const span = this.spans.get(id);
    if (!span) return event.removed ? {} : undefined;
    const { siblings, itemId } = span;
    if (
      !event.replace &&
      !event.removed &&
      itemId === openId &&
      siblings.at(-1) === span
    )
      return;
    const items = readItems(itemId);
    const index = items.findIndex((item) => item.id === itemId);
    const item = items[index];
    if (
      item?.kind !== "assistant" &&
      item?.kind !== "thought" &&
      item?.kind !== "user"
    )
      return {};
    let start = 0;
    let firstAttachment = 0;
    for (const preceding of siblings) {
      if (preceding === span) break;
      start += preceding.length;
      firstAttachment += preceding.attachments;
    }
    const end = start + span.length;
    const lastAttachment = firstAttachment + span.attachments;
    const replace = event.removed || event.replace;
    const added = event.removed ? "" : event.text;
    const text =
      item.text.slice(0, replace ? start : end) + added + item.text.slice(end);
    const files = [...(item.attachments ?? [])];
    files.splice(
      replace ? firstAttachment : lastAttachment,
      replace ? span.attachments : 0,
      ...(event.removed ? [] : attachments),
    );
    const next = items.slice();
    span.length = (replace ? 0 : span.length) + added.length;
    span.attachments = (replace ? 0 : span.attachments) + attachments.length;
    if (event.removed || (!span.length && !span.attachments)) {
      this.spans.delete(id);
      siblings.splice(siblings.indexOf(span), 1);
    }
    if (!siblings.length) {
      this.byItem.delete(itemId);
      next.splice(index, 1);
      return { items: next, removedId: itemId };
    }
    next[index] = { ...item, text, attachments: files };
    return { items: next };
  }
}
