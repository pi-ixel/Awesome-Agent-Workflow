import { asRecord } from "../../../shared/valueGuards.ts";
import {
  editorWire,
  readEditorContext,
  type EditorContext,
} from "./editorContext.ts";
import type { SessionItem, UserMessageItem } from "./types.ts";

/** 随同一会话快照回收，不复制问题正文、附件或其他会话数据。 */
export interface EditorRecord {
  readonly id: string;
  readonly messageId?: string;
  readonly editorContext: EditorContext;
}

export function readEditorRecords(value: unknown): EditorRecord[] {
  const records: EditorRecord[] = [];
  if (!Array.isArray(value)) return records;
  for (const entry of value as unknown[]) {
    const row = asRecord(entry);
    if (typeof row?.id !== "string" || !row.id) continue;
    const editorContext = readEditorContext(row.editorContext);
    if (!editorContext) continue;
    records.push({
      id: row.id,
      ...(typeof row.messageId === "string"
        ? { messageId: row.messageId }
        : {}),
      editorContext,
    });
  }
  return records;
}

export function retainEditorRecords(
  previous: readonly EditorRecord[],
  items: readonly SessionItem[],
  preview: readonly SessionItem[],
): EditorRecord[] {
  const records = new Map(previous.map((record) => [record.id, record]));
  for (const item of items) {
    if (item.kind !== "user" || !item.editorContext) continue;
    const { id, messageId, editorContext } = item;
    records.set(id, { id, messageId, editorContext });
  }
  for (const item of preview) {
    if (item.kind === "user" && item.editorContext) records.delete(item.id);
  }
  return [...records.values()];
}

/** 调用方只传同一工作区、Agent 和会话的本地记录。优先为消息 ID 留位，
 * 缺失 ID 时按完整引用逐条认领，不从远端文本创建新引用。 */
export function restoreEditorWires(
  items: readonly SessionItem[],
  saved: readonly UserMessageItem[],
  retained: readonly EditorRecord[],
): readonly SessionItem[] {
  if (!retained.length && !saved.some((item) => item.editorContext))
    return items;
  const records = [...retained, ...saved];
  const indexed = new Map<string, EditorRecord | null>();
  const localIds = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const record of records) {
    if (localIds.has(record.id)) duplicateIds.add(record.id);
    localIds.add(record.id);
    if (!record.messageId) continue;
    indexed.set(
      record.messageId,
      indexed.has(record.messageId) || !record.editorContext
        ? null
        : { ...record, editorContext: record.editorContext },
    );
  }

  const replayIds = new Set<string>();
  const ambiguous = new Set<string>();
  const occupied = new Set<string>();
  for (const item of items) {
    occupied.add(item.id);
    if (item.kind !== "user" || !item.messageId) continue;
    if (replayIds.has(item.messageId)) ambiguous.add(item.messageId);
    replayIds.add(item.messageId);
  }
  // 同样的选文可以多次发送。反向入栈，按原顺序消费，避免长会话反复移位。
  const sent = new Map<string, EditorRecord[]>();
  for (const record of records.reverse()) {
    const { id, messageId, editorContext } = record;
    if (!editorContext || duplicateIds.has(id)) continue;
    if (messageId && (replayIds.has(messageId) || !indexed.get(messageId)))
      continue;
    const wire = editorWire("", editorContext);
    const matches = sent.get(wire) ?? [];
    matches.push({ id, messageId, editorContext });
    sent.set(wire, matches);
  }
  return items.map((item) => {
    if (item.kind !== "user" || item.editorContext) return item;
    const { messageId, text } = item;
    if (messageId && ambiguous.has(messageId)) return item;
    const index = text.lastIndexOf("\n\n");
    const suffix = index < 0 ? text : text.slice(index + 2);
    let match: EditorRecord | undefined;
    let body = text;
    if (messageId && indexed.has(messageId)) {
      const known = indexed.get(messageId);
      if (!known || duplicateIds.has(known.id)) return item;
      if (suffix === editorWire("", known.editorContext))
        body = index < 0 ? "" : text.slice(0, index);
      else if (text.includes("[AAW 编辑器引用")) return item;
      match = known;
    } else {
      const matches = sent.get(suffix);
      if (!matches?.length) return item;
      const candidate = matches[matches.length - 1]!;
      if (messageId && candidate.messageId) return item;
      match = matches.pop()!;
      body = index < 0 ? "" : text.slice(0, index);
    }
    if (match.id !== item.id && occupied.has(match.id)) return item;
    return {
      ...item,
      id: match.id,
      ...(match.messageId ? { messageId: match.messageId } : {}),
      text: body,
      editorContext: match.editorContext,
    };
  });
}
