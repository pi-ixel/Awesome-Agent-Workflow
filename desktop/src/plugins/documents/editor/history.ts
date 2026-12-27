import { pathKey } from "../../../shared/panelPaths.ts";
import type { DocumentEditor, DocumentSnapshot } from "../types.ts";

// 快照可以跨项目共用，但撤销历史只归对应的标签或显式持有者所有。
// 关闭后同名标签获取新令牌，即使另一项目仍持有相同 docId 也不能还原。
const fields = new WeakMap<DocumentSnapshot, WeakMap<object, unknown>>();
export const historyOwners = new WeakMap<
  DocumentEditor,
  (
    project: string,
    doc: DocumentSnapshot,
    contextTab?: string,
  ) => { token: object; retain(): boolean } | undefined
>();

type State = DocumentEditor["state"];
const leases = new WeakMap<State, Map<string, { count: number }>>();
function keyOf(path: string, project: string) {
  return JSON.stringify([pathKey(path), pathKey(project)]);
}

// 无面板的独立预览只使用现有 retain 的生命周期，不额外持有文档。
export function holdHistory(state: State, path: string, project: string) {
  const map = leases.get(state) ?? new Map<string, { count: number }>();
  leases.set(state, map);
  const key = keyOf(path, project);
  const lease = map.get(key) ?? { count: 0 };
  lease.count++;
  map.set(key, lease);
  return () => {
    if (--lease.count === 0 && map.get(key) === lease) map.delete(key);
  };
}

export function forgetHistory(state: State, path: string, project: string) {
  leases.get(state)?.delete(keyOf(path, project));
}

export function openHistory(
  editor: DocumentEditor,
  doc: DocumentSnapshot,
  owner: string,
  contextTab?: string,
) {
  const tab = historyOwners.get(editor)?.(pathKey(owner), doc, contextTab);
  const key = keyOf(doc.path, owner);
  const token = tab?.token ?? leases.get(editor.state)?.get(key);
  if (!token) return;
  const docId = doc.docId;
  const history = fields.get(doc)?.get(token);
  fields.get(doc)?.delete(token);
  return {
    history,
    park(current: DocumentSnapshot, value: unknown) {
      if (current.docId !== docId) return;
      if (tab ? !tab.retain() : leases.get(editor.state)?.get(key) !== token)
        return;
      const byOwner = fields.get(current) ?? new WeakMap<object, unknown>();
      byOwner.set(token, value);
      fields.set(current, byOwner);
    },
  };
}

// 保存回执只更新元数据。外部替换、丢弃、后台改写或重开文件后禁止沿用旧偏移。
export function carryHistory(
  previous: DocumentSnapshot,
  next?: DocumentSnapshot,
) {
  const value = fields.get(previous);
  if (!value) return;
  fields.delete(previous);
  if (
    next?.docId === previous.docId &&
    next.bufferVersion === previous.bufferVersion &&
    next.text === previous.text
  )
    fields.set(next, value);
}
