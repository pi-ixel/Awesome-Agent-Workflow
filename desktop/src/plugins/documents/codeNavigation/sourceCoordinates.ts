import type { Text } from "@codemirror/state";
import { normalizedText } from "../editor/textChanges.ts";

type Point = { line: number; character: number };

// H1 用原始文本按 LF 分行。CM 已隐藏 BOM，并把 CRLF 与单个 CR 都规范化为一个换行。
// 两者的列均按 UTF-16 计数。只接受与当前文档逐字一致的快照。
export function sourceCoordinates(raw: string, doc: Text) {
  const actual = doc.toString();
  const unchanged = actual === raw;
  if (!unchanged && actual !== normalizedText(raw)) return;
  const bom = !unchanged && raw.startsWith("\uFEFF") ? 1 : 0;
  const boundary = (offset: number) =>
    offset >= 0 &&
    offset <= actual.length &&
    !(
      offset > 0 &&
      /[\uD800-\uDBFF]/.test(actual[offset - 1]!) &&
      /[\uDC00-\uDFFF]/.test(actual[offset] ?? "")
    );
  return {
    point(offset: number): Point | undefined {
      if (!Number.isSafeInteger(offset) || !boundary(offset)) return;
      const line = doc.lineAt(offset);
      if (unchanged || !/\r(?!\n)/.test(raw))
        return {
          line: line.number - 1,
          character: offset - line.from + (line.number === 1 ? bom : 0),
        };
      let at = bom,
        start = 0,
        number = 0;
      for (let i = 0; i < offset; i++) {
        if (raw[at] === "\r" && raw[at + 1] === "\n") at++;
        if (raw[at++] === "\n") {
          start = at;
          number++;
        }
      }
      return { line: number, character: at - start };
    },
    offset({ line, character }: Point): number | undefined {
      if (
        !Number.isSafeInteger(line) ||
        !Number.isSafeInteger(character) ||
        line < 0 ||
        character < 0
      )
        return;
      let start = 0,
        removed = bom;
      for (let i = 0; i < line; i++) {
        const end = raw.indexOf("\n", start);
        if (end < 0) return;
        if (!unchanged && raw[end - 1] === "\r") removed++;
        start = end + 1;
      }
      const end = raw.indexOf("\n", start);
      const at = start + character;
      const limit = end === -1 ? raw.length : end;
      // The middle of a CRLF is invalid. A final bare CR is already a full line break.
      if (at > limit || (at === end && raw[at - 1] === "\r")) return;
      const offset = at - removed;
      if (boundary(offset)) return offset;
    },
  };
}
