import { asRecord } from "../../../shared/valueGuards.ts";
import { editorWire, readEditorContext, type EditorContext } from "./editorContext.ts";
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
      ...(typeof row.messageId === "string" ? { messageId: row.messageId } : {}),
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

/** 只恢复本地确实发送过的引用，不把远端文本解析为新的授权。
 *  先匹配既有消息 ID；缺少 ID 时只能匹配完全相同的引用数据。 */
export function restoreEditorWires(
  items: readonly SessionItem[],
  saved: readonly UserMessageItem[],
  retained: readonly EditorRecord[],
) {
  const sent = new Map<string, EditorRecord[]>();
  const indexed = new Map<string, EditorRecord>();
  for (const item of retainEditorRecords(retained, saved, [])) {
    if (item.messageId) indexed.set(item.messageId, item);
    const wire = editorWire("", item.editorContext);
    const matches = sent.get(wire) ?? [];
    matches.push(item);
    sent.set(wire, matches);
  }
  if (!sent.size) return items;
  return items.map((item) => {
    if (item.kind !== "user" || item.editorContext) return item;
    const index = item.text.lastIndexOf("\n\n");
    const suffix = index < 0 ? item.text : item.text.slice(index + 2);
    const matches = sent.get(suffix);
    if (!matches?.length) return item;
    const identified = item.messageId ? indexed.get(item.messageId) : undefined;
    const match = identified ?? (item.messageId
      ? matches.find((entry) => !entry.messageId)
      : matches[0]);
    if (!match || !matches.includes(match)) return item;
    return {
      ...item,
      ...(identified ? { id: identified.id } : {}),
      text: index < 0 ? "" : item.text.slice(0, index),
      editorContext: match.editorContext,
    };
  });
}
