import { blockSize } from "../files/textWindow.ts";
import type { DocumentsService } from "../service.ts";
import {
  location,
  readSmallText,
  verifiedHit,
  type Grant,
  type Hit,
} from "./textLocation.ts";

// Local coordinates only. A preview cannot be handed to the navigation channel.
export interface HitPreview {
  text: string;
  firstLine: number;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}
const radius = 2048;
function excerpt(
  row: Hit,
  before: string,
  match: string,
  after: string,
): HitPreview | null {
  if (!match || match.includes("\0")) return null;
  const shown = match.replace(/\r\n?/g, "\n");
  const last = shown.lastIndexOf("\n");
  const left = before.replace(/\r\n?/g, "\n");
  const line = left.split("\n").length - 1;
  const character = left.length - left.lastIndexOf("\n") - 1;
  if (row.line <= line || character > row.column - 1) return null;
  const cut = character < row.column - 1;
  if (cut && line) return null;
  const start = character + Number(cut);
  return {
    firstLine: row.line - line,
    text: (cut ? "…" : "") + left + shown + after.replace(/\r\n?/g, "\n"),
    range: {
      start: { line, character: start },
      end: {
        line: line + shown.split("\n").length - 1,
        character: last < 0 ? start + shown.length : shown.length - last - 1,
      },
    },
  };
}

function fromText(row: Hit, query: string, text: string) {
  const hit = location(row, query, text);
  if (!hit) return null;
  let from = 0;
  for (let i = 0; i < hit.range.start.line; i++)
    from = text.indexOf("\n", from) + 1;
  let finalLine = from;
  for (let i = hit.range.start.line; i < hit.range.end.line; i++)
    finalLine = text.indexOf("\n", finalLine) + 1;
  const end = finalLine + hit.range.end.character;
  from += hit.range.start.character;
  const slice = (a: number, b: number) => {
    if (/^[\uDC00-\uDFFF]$/.test(text.charAt(a))) a++;
    if (/^[\uDC00-\uDFFF]$/.test(text.charAt(b))) b--;
    return text.slice(a, b).split("").join("");
  };
  const match =
    end - from <= radius
      ? slice(from, end)
      : slice(from, from + radius / 2) + "…" + slice(end - radius / 2, end);
  const bom = !row.dirty && text.startsWith("\uFEFF") ? 1 : 0;
  if (end - from > radius && (row.endLine ?? row.line) !== row.line)
    return excerpt(row, slice(Math.max(bom, from - radius), from), slice(from, from + radius) + "…", "");
  return excerpt(
    row,
    slice(Math.max(bom, from - radius), from),
    match,
    slice(end, end + radius),
  );
}

type Read = (offset: number) => Promise<Uint8Array>;

// Older hosts return only UTF-16 coordinates. Walk verified chunks without
// collecting the preceding text or allocating the full matching line.
async function seek(read: Read, row: Hit, endColumn: number) {
  let line = 1,
    column = 1,
    cr = false,
    start = -1;
  for (let offset = 0; ;) {
    const bytes = await read(offset);
    if (!bytes.length) throw Error("搜索位置已失效");
    let i =
      offset === 0 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191
        ? 3
        : 0;
    for (; i < bytes.length; i++) {
      const b = bytes[i]!;
      if ((b & 192) === 128) continue;
      if (cr && b === 10) {
        cr = false;
        continue;
      }
      if (line === row.line && column === row.column) start = offset + i;
      cr = b === 13;
      if (cr || b === 10) {
        line++;
        column = 1;
      } else column += b >= 240 ? 2 : 1;
      if (line > row.line || (line === row.line && column > endColumn))
        throw Error("搜索位置已失效");
      if (line === row.line && column === endColumn && start >= 0) {
        const n = b < 128 ? 1 : b < 224 ? 2 : b < 240 ? 3 : 4;
        return [start, offset + i + n] as const;
      }
    }
    offset += bytes.length;
  }
}

export async function previewHit(
  documents: DocumentsService,
  grant: Grant,
  id: string,
  row: Hit,
  query: string,
  active: () => boolean,
): Promise<HitPreview | null> {
  const match = row.matched ?? query;
  const endLine = row.endLine ?? row.line;
  const multiple = endLine !== row.line;
  const endColumn = row.endColumn ?? row.column + match.length;
  if (
    !query ||
    !match ||
    endLine < row.line ||
    ![row.line, row.column, endLine, endColumn].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) ||
    (multiple
      ? !row.proof || !row.matched || row.endColumn === undefined
      : row.matchedTruncated
        ? !row.proof || endColumn <= row.column + match.length
        : endColumn !== row.column + match.length)
  )
    return null;
  return verifiedHit(
    documents,
    grant,
    id,
    row,
    active,
    async (draft, valid) => {
      if (draft !== undefined) return fromText(row, query, draft);
      // The native proof covers the original bytes and the display prefix.
      // Never decode a range of the original legacy bytes as UTF-8.
      if (row.encoding) {
        if (!row.proof || !row.matched) return null;
        return excerpt(row, "", row.matched, row.matchedTruncated ? "…" : "");
      }
      const readWindow = documents.textWindow;
      if (!readWindow) {
        const text = await readSmallText(documents, row.path, valid);
        return text === null ? null : fromText(row, query, text);
      }
      let version: string | undefined, size: number | undefined;
      const read: Read = async (offset) => {
        if (!valid()) throw Error("项目已变化");
        const chunk = await readWindow(row.path, { op: "read", offset });
        if (
          !valid() ||
          !chunk ||
          !chunk.version ||
          !Number.isSafeInteger(chunk.bytes) ||
          chunk.dirty ||
          chunk.edits.length ||
          chunk.offset !== offset ||
          (version !== undefined &&
            (chunk.version !== version || chunk.bytes !== size))
        )
          throw Error("搜索文件已变化");
        version = chunk.version;
        size = chunk.bytes;
        const n = Math.min(blockSize, size - offset);
        if (chunk.content.length > 2 * blockSize) throw Error("文本窗口过大");
        const raw = atob(chunk.content);
        if (n < 0 || raw.length < n) throw Error("读取不完整");
        return Uint8Array.from(raw.slice(0, n), (c) => c.charCodeAt(0));
      };
      let { hitByte: start, endByte: end } = row;
      if (start === undefined && end === undefined) {
        if (multiple) return null;
        [start, end] = await seek(read, row, endColumn);
      }
      else if (
        !row.proof ||
        start === undefined ||
        end === undefined ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start
      )
        return null;
      const offset = Math.max(0, start - radius);
      const head = await read(offset);
      if (size === undefined || end > size) return null;
      const decode = (bytes: Uint8Array, head = false, tail = false) => {
        let i = 0;
        if (head) while (i < bytes.length && (bytes[i]! & 192) === 128) i++;
        return new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes.subarray(i), { stream: tail });
      };
      let left = decode(head.subarray(0, start - offset), offset > 0);
      if (!offset) left = left.replace(/^\uFEFF/, "");
      const split = end - start > radius;
      const finish = split ? end - radius / 2 : offset;
      const tail = split ? await read(finish) : head;
      const prefix = split
        ? decode(
            head.subarray(start - offset, start - offset + radius / 2),
            false,
            true,
          )
        : decode(head.subarray(start - offset, end - offset));
      const suffix = split ? decode(tail.subarray(0, radius / 2), true) : "";
      if (row.matchedTruncated) {
        if (!prefix.startsWith(match)) return null;
      } else if (
        split
          ? !match.startsWith(prefix) || !match.endsWith(suffix)
          : prefix !== match
      )
        return null;
      if (multiple) {
        if (split) return excerpt(row, left, prefix + "…", "");
        const lines = prefix.split(/\r\n?|\n/);
        if (lines.length !== endLine - row.line + 1 || lines.at(-1)!.length !== endColumn - 1) return null;
      } else if (!split && prefix.length !== endColumn - row.column) return null;
      const shown = split ? prefix + "…" + suffix : prefix;
      const right = decode(
        tail.subarray(end - finish, end - finish + radius),
        false,
        true,
      );
      return excerpt(row, left, shown, right);
    },
  );
}
