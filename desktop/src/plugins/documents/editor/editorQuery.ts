import type { Text } from "@codemirror/state";
import type {
  DocumentSnapshot,
  DocumentEditor,
  DocumentEdit,
} from "../types.ts";
import type {
  EditorEntry,
  EditorAction,
  EditorIntelligence,
  EditorOperation,
  EditorPosition,
  EditorRange,
  EditorTextEdit,
} from "./intelligence.ts";

function isArray(value: unknown): boolean {
  return Array.isArray(value);
}

export interface QueryResult {
  readonly snapshot: DocumentSnapshot;
  readonly items: readonly EditorEntry[];
  readonly complete: boolean;
  readonly reason?: string;
  current(this: void): boolean;
  next?(this: void): Promise<QueryResult | undefined>;
}

export function position(text: Text, index: number): EditorPosition {
  const line = text.lineAt(index);
  return { line: line.number - 1, character: index - line.from };
}
function offset(text: Text, pos: EditorPosition) {
  if (
    !pos ||
    !Number.isSafeInteger(pos.line) ||
    !Number.isSafeInteger(pos.character) ||
    pos.line < 0 ||
    pos.line >= text.lines
  )
    return;
  const line = text.line(pos.line + 1);
  if (pos.character < 0 || pos.character > line.length) return;
  const index = line.from + pos.character;
  if (
    pos.character > 0 &&
    pos.character < line.length &&
    /[\uD800-\uDBFF]/.test(line.text[pos.character - 1]!) &&
    /[\uDC00-\uDFFF]/.test(line.text[pos.character]!)
  )
    return;
  return index;
}
export function span(text: Text, range: EditorRange) {
  if (!range) return;
  const from = offset(text, range.start),
    to = offset(text, range.end);
  if (from === undefined || to === undefined || from > to) return;
  return { from, to };
}

export function checkedEdits(
  text: Text,
  edits: readonly EditorTextEdit[],
): DocumentEdit[] | undefined {
  if (!isArray(edits) || !edits.length) return;
  const result: DocumentEdit[] = [];
  for (const edit of edits) {
    if (
      !edit ||
      typeof edit !== "object" ||
      "path" in edit ||
      "document" in edit ||
      "uri" in edit ||
      "location" in edit
    )
      return;
    const limits = span(text, edit.range);
    if (
      !limits ||
      typeof edit.insert !== "string" ||
      /[\uD800-\uDFFF]|\0/u.test(edit.insert) ||
      text.sliceString(limits.from, limits.to) !== edit.expected
    )
      return;
    result.push({ ...limits, insert: edit.insert.replace(/\r\n?/g, "\n") });
  }
  const ordered = [...result].sort((a, b) => a.from - b.from);
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1]!,
      next = ordered[i]!;
    if (prev.from === next.from || prev.to > next.from) return;
  }
  return result;
}

// editor.v1 的格式化补丁只有当前文件坐标。拒绝额外目标、歧义批次和选区右端点插入。
export function formatEdits(
  text: Text,
  items: readonly EditorEntry[],
  selection?: EditorRange,
): DocumentEdit[] | undefined {
  if (items.length === 0) return [];
  const entry = items[0];
  if (
    items.length !== 1 ||
    entry?.op !== "format" ||
    typeof entry.id !== "string" ||
    !entry.id.trim() ||
    Object.keys(entry).some((key) => !["op", "id", "edits"].includes(key)) ||
    !isArray(entry.edits)
  )
    return;
  if (!entry.edits.length) return [];
  const edits = checkedEdits(text, entry.edits);
  if (
    !edits ||
    entry.edits.some(
      (edit) =>
        Object.keys(edit).some(
          (key) => !["range", "expected", "insert"].includes(key),
        ) ||
        Object.keys(edit.range).some(
          (key) => key !== "start" && key !== "end",
        ) ||
        [edit.range.start, edit.range.end].some((point) =>
          Object.keys(point).some(
            (key) => key !== "line" && key !== "character",
          ),
        ),
    )
  )
    return;
  if (selection) {
    const range = span(text, selection);
    if (
      !range ||
      edits.some(
        (edit) =>
          edit.from < range.from || edit.from >= range.to || edit.to > range.to,
      )
    )
      return;
  }
  return edits.filter(
    (edit) => text.sliceString(edit.from, edit.to) !== edit.insert,
  );
}

/** 每个编辑视图独立持有票据，其他操作和其他编辑器不会被取消。 */
export function editorQueries(
  editor: DocumentEditor,
  path: string,
  provider: EditorIntelligence,
) {
  const requests = new Map<EditorOperation, AbortController>();
  let disposed = false;
  function cancel(op: EditorOperation) {
    requests.get(op)?.abort();
    requests.delete(op);
  }
  function supports(op: EditorOperation) {
    return !disposed && provider.current() && provider.operations.includes(op);
  }
  async function query(
    action: EditorAction,
    text: Text,
    incremental = false,
  ): Promise<QueryResult | undefined> {
    cancel(action.op);
    if (!supports(action.op)) return;
    const doc = editor.snapshot(path);
    if (!doc || doc.conflict || doc.text !== text.toString()) return;
    const controller = new AbortController();
    requests.set(action.op, controller);
    const requestId = crypto.randomUUID();
    const checks = new Set<() => boolean>();
    let first: (() => boolean) | undefined;
    const seen = new Set<string>();
    const valid = () => {
      const now = editor.snapshot(path);
      return (
        !controller.signal.aborted &&
        supports(action.op) &&
        now?.docId === doc.docId &&
        now.bufferVersion === doc.bufferVersion &&
        now.base === doc.base &&
        !now.conflict &&
        first?.() !== false
      );
    };
    // 逐页验证同一份请求的工作区票据。只留校验函数，不保留包含所有条目的原始页。
    const current = () => {
      if (!valid()) return false;
      for (const check of checks) if (!check()) return false;
      return true;
    };
    let cursor: string | undefined;
    let reason: string | undefined;
    const read = async (): Promise<QueryResult | undefined> => {
      const items: EditorEntry[] = [];
      do {
        if (!valid()) return;
        const page = await provider.query(
          {
            requestId,
            docId: doc.docId,
            bufferVersion: doc.bufferVersion,
            path,
            text: doc.text,
            action,
            cursor,
          },
          controller.signal,
        );
        if (
          !valid() ||
          !page ||
          page.requestId !== requestId ||
          page.docId !== doc.docId ||
          page.bufferVersion !== doc.bufferVersion ||
          !isArray(page.items) ||
          page.items.some((item) => item?.op !== action.op) ||
          typeof page.complete !== "boolean"
        )
          return;
        // 格式化只能提交一个已确认的原子补丁，分页或无复核票据时停止。
        if (
          action.op === "format" &&
          (page.nextCursor != null ||
            !page.current ||
            (page.reason != null &&
              (typeof page.reason !== "string" || !page.reason.trim())) ||
            "path" in page ||
            "uri" in page ||
            "document" in page ||
            "location" in page)
        ) {
          controller.abort();
          return;
        }
        if (page.current) {
          if (!page.current()) return;
          first ??= page.current;
          if (page.current !== first) checks.add(page.current);
        }
        for (const item of page.items) items.push(item);
        cursor = page.nextCursor ?? undefined;
        if (
          cursor !== undefined &&
          (typeof cursor !== "string" || !cursor.trim() || seen.has(cursor))
        )
          return;
        if (cursor) seen.add(cursor);
        if (page.reason) reason = page.reason;
        if (!cursor && !page.complete) reason ??= "结果不完整";
        if (incremental && items.length && cursor) break;
      } while (cursor);
      if (!current()) return;
      const expected = cursor;
      let used = false;
      const next = expected
        ? async () => {
            if (used || cursor !== expected || !valid()) return;
            used = true;
            return read();
          }
        : undefined;
      return {
        snapshot: doc,
        items,
        complete: !cursor && !reason,
        reason,
        current,
        next,
      };
    };
    return read();
  }
  return {
    query,
    cancel,
    supports,
    dispose() {
      disposed = true;
      for (const op of requests.keys()) cancel(op);
    },
  };
}
