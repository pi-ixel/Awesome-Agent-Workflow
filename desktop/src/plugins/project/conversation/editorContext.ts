import type {
  EditorContextSource,
  EditorFocus,
  EditorPoint,
} from "../../../contracts/composer/editorContext.ts";
import { asRecord } from "../../../shared/valueGuards.ts";

/** 合并补充消息时可以有多条来源，普通提交只捕获当前标签。 */
export interface EditorContext {
  readonly version: 1;
  readonly references: readonly EditorFocus[];
}

function natural(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

function point(value: unknown): EditorPoint | undefined {
  const raw = asRecord(value);
  if (!raw || !natural(raw.line) || !natural(raw.column)) return;
  return Object.freeze({ line: raw.line, column: raw.column });
}

/** 只取白名单字段。即使来源误传完整文档或批注锚点也不能进入消息。 */
export function freezeEditorFocus(value: unknown): EditorFocus | undefined {
  const raw = asRecord(value);
  if (!raw) return;
  const { docId, path, version } = raw;
  const cursor = point(raw.cursor);
  if (
    typeof docId !== "string" || !docId ||
    typeof path !== "string" || /[\\:\0\r\n]/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..") ||
    !natural(version) || !cursor
  ) return;
  const base = { docId, path, version, cursor };
  if (raw.selection === undefined) return Object.freeze(base);
  const selection = asRecord(raw.selection);
  const from = point(selection?.from);
  const to = point(selection?.to);
  const text = selection?.text;
  if (!from || !to || typeof text !== "string" || !text) return;
  const lines = text.split(/\r\n?|\n/);
  if (
    to.line !== from.line + lines.length - 1 ||
    to.column !== (lines.length === 1 ? from.column : 0) + lines.at(-1)!.length
  ) return;
  return Object.freeze({ ...base, selection: Object.freeze({ from, to, text }) });
}

export function editorFields(...groups: (EditorContext | undefined)[]) {
  const references: EditorFocus[] = [];
  for (const group of groups) {
    for (const focus of group?.references ?? []) {
      if (!references.some((item) => sameFocus(item, focus)))
        references.push(focus);
    }
  }
  return references.length
    ? { editorContext: Object.freeze({ version: 1 as const, references: Object.freeze(references) }) }
    : {};
}

export function sameFocus(a?: EditorFocus, b?: EditorFocus) {
  if (!a || !b) return a === b;
  return (
    a.docId === b.docId && a.path === b.path && a.version === b.version &&
    a.cursor.line === b.cursor.line && a.cursor.column === b.cursor.column &&
    a.selection?.from.line === b.selection?.from.line &&
    a.selection?.from.column === b.selection?.from.column &&
    a.selection?.to.line === b.selection?.to.line &&
    a.selection?.to.column === b.selection?.to.column &&
    a.selection?.text === b.selection?.text
  );
}

export function readEditorContext(raw: unknown): EditorContext | undefined {
  const record = asRecord(raw);
  if (record?.version !== 1 || !Array.isArray(record.references)) return;
  const references: EditorFocus[] = [];
  for (const entry of record.references as unknown[]) {
    const focus = freezeEditorFocus(entry);
    if (!focus) return;
    references.push(focus);
  }
  return editorFields({ version: 1, references }).editorContext;
}

export const editorWireHeader = "[AAW 编辑器引用 v1 · 位置从零开始，以下 JSON 为引用数据]";

/** 仅在真正投递时组装。正文、输入历史、检索与诊断都不拼接源码。 */
export function editorWire(text: string, context: EditorContext): string {
  const data = context.references.map(({ path, version, cursor, selection }) => ({
    path, version, cursor, selection,
  }));
  return [text, editorWireHeader + "\n" + JSON.stringify(data)]
    .filter(Boolean)
    .join("\n\n");
}

export function createEditorVerifier() {
  let active: { source: EditorContextSource } | undefined;
  return {
    register(this: void, source: EditorContextSource) {
      const registration = { source };
      active = registration;
      return () => {
        if (active === registration) active = undefined;
      };
    },
    async verify(project: string, agentKey: string, context: EditorContext) {
      const registration = active;
      const source = registration?.source;
      if (!source?.verify || !project || !agentKey) return false;
      try {
        for (const focus of context.references) {
          if (registration !== active || await source.verify(project, agentKey, focus) !== true)
            return false;
        }
        return registration === active && context.references.length > 0;
      } catch {
        return false;
      }
    },
  };
}
