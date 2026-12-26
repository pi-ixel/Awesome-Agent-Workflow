import type { DocumentEditor, DocumentSnapshot } from "../types.ts";

// 只保存不透明的历史字段，不能持有旧视图、插件、DOM 或工作区授权。
const fields = new WeakMap<DocumentSnapshot, unknown>();
export const retainHistory = new WeakMap<
  DocumentEditor,
  (path: string) => void
>();

export function parkHistory(
  editor: DocumentEditor,
  doc: DocumentSnapshot,
  value: unknown,
) {
  fields.set(doc, value);
  retainHistory.get(editor)?.(doc.path);
}

export function takeHistory(doc: DocumentSnapshot) {
  const value = fields.get(doc);
  fields.delete(doc);
  return value;
}

// 保存回执只更新元数据。外部替换、丢弃、后台改写或重开文件后禁止沿用旧偏移。
export function carryHistory(
  previous: DocumentSnapshot,
  next?: DocumentSnapshot,
) {
  if (!fields.has(previous)) return;
  const value = takeHistory(previous);
  if (
    next?.docId === previous.docId &&
    next.bufferVersion === previous.bufferVersion &&
    next.text === previous.text
  )
    fields.set(next, value);
}
