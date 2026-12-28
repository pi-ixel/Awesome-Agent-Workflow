import { isRemoteProjectPath } from "../../../shared/panelPaths.ts";
import type { TextChunk } from "../../host/types.ts";

export const blockSize = 8192;
export type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "gb18030";
export interface Page {
  index: number;
  start: number;
  end: number;
  text: string;
}
export function utf8Bytes(text: string, end = text.length) {
  let bytes = 0;
  for (let i = 0; i < end; i++) {
    const c = text.codePointAt(i)!;
    bytes += c < 128 ? 1 : c < 2048 ? 2 : c < 65536 ? 3 : 4;
    if (c >= 65536) i++;
  }
  return bytes;
}

// Convert an already verified UTF-16 search target to one segmented read,
// without keeping its full text or allocating a second full byte buffer.
export function sourceSegment(
  text: string,
  point: { line: number; character: number },
  length = 1,
) {
  let offset = 0;
  for (let n = 0; n < point.line; n++) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return;
    offset = next + 1;
  }
  const start = offset + point.character;
  if (start < offset || start >= text.length) return;
  const byte = utf8Bytes(text, start);
  let index = Math.floor(byte / blockSize);
  // The previous block consumes through the first LF in the 128-byte overlap.
  const relative = byte - index * blockSize;
  if (index > 0 && relative < 128) {
    const tail = text.slice(start, start + 128);
    const next = tail.indexOf("\n");
    if (
      next >= 0 &&
      relative + utf8Bytes(tail, next) < 128 &&
      utf8Bytes(text.slice(Math.max(offset, start - 128), start)) >= relative
    )
      index--;
  }
  const selected = text.slice(
    start,
    start + Math.max(1, Math.min(blockSize, length)),
  );
  // Copy a bounded fragment so the JS engine cannot retain the backing file string.
  return { index, byte, prefix: selected.split("").join("") };
}
export interface WindowInfo {
  bytes: number;
  version: string;
  encoding: Encoding;
  binary: boolean;
  dirty: boolean;
}

// Display policy only. Search, conflict verification and explicit full editing
// use editableSource independently and must not truncate at the display boundary.
export const preferSegments = (bytes: number) => bytes > 10 * 1024 * 1024;

// Keep arbitrary logs and binary formats on the segmented viewer. A selected
// UTF-8 source file is decoded through the same versioned channel as small
// documents, without raising the native preview limit for unrelated callers.
export const editableSource = (path: string, info: WindowInfo) =>
  !info.binary && !info.dirty && info.encoding === "utf-8" &&
  /\.(?:java|[cm]?[jt]sx?|vue|rs|tsx|svelte|css|less|scss|html?|py|go|c|cpp|cc|h|hpp|cs|kt|kts|scala|groovy|rb|php|sql|sh|ps1|jsonc?|ya?ml|toml|xml|properties)$/i.test(path);

export async function sourceContents(
  first: TextChunk,
  read: (offset: number) => Promise<TextChunk | null>,
  valid: () => boolean,
) {
  const decoder = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true});
  const parts: string[] = [];
  const verify = (chunk: TextChunk | null, offset: number): TextChunk => {
    if (!valid() || !chunk || chunk.offset !== offset || chunk.bytes !== first.bytes ||
      chunk.version !== first.version || chunk.dirty || chunk.edits.length) {
      throw Error("文件已变化，请重新打开");
    }
    return chunk;
  };
  for (let offset=0; offset<first.bytes; offset+=blockSize) {
    if (!valid()) throw Error("文件已切换");
    const chunk = verify(offset===0 ? first : await read(offset),offset);
    const size = Math.min(first.bytes-offset,blockSize);
    const bytes=raw(chunk).subarray(0,size);
    if(bytes.length!==size) throw Error("源码读取不完整");
    if(bytes.includes(0)) throw Error("文件含二进制数据");
    try {
      parts.push(decoder.decode(bytes,{stream:offset+size<first.bytes}));
    } catch {
      throw Error("文件不是有效 UTF-8 编码");
    }
  }
  verify(await read(0),0);
  return parts.join("");
}
export const imagePath = /\.(?:apng|png|jpe?g|gif|webp|bmp|ico|avif)$/i;

function raw(chunk: TextChunk) {
  const data = atob(chunk.content);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}
// Old hosts may return only a prefix. Never use it as the full document.
export function navigationRead(path: string) {
  const navigation = /\.(?:java|rs|[jt]sx?|vue)$/i.test(path) && !isRemoteProjectPath(path);
  return { op: "read" as const, offset: 0, ...(navigation ? { navigation } : {}) };
}

export function completeNavigationText(chunk: TextChunk) {
  if (!chunk.version || chunk.offset !== 0 || chunk.dirty || chunk.edits?.length !== 0 ||
      chunk.bytes > 256 * 1024) return;
  const bytes = raw(chunk);
  if (bytes.length !== chunk.bytes || bytes.includes(0)) return;
  try {
    // Preserve the BOM just like the native UTF-8 preview.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function inspect(path: string, chunk: TextChunk): WindowInfo | null {
  const b = raw(chunk);
  const encoding =
    b[0] === 255 && b[1] === 254
      ? "utf-16le"
      : b[0] === 254 && b[1] === 255
        ? "utf-16be"
        : "utf-8";
  const binary =
    /\.(?:exe|dll|msi|pdf|docx?|xlsx?|xlsm|pptx?|mp[34]|wav|zip|rar|7z|gz|tar|class|so|bin|woff2?)$/i.test(
      path,
    ) ||
    (encoding === "utf-8" && b.includes(0));
  const info = {
    bytes: chunk.bytes,
    version: chunk.version,
    encoding,
    binary,
    dirty: chunk.dirty,
  } as WindowInfo;
  if (binary || chunk.dirty || encoding !== "utf-8") return info;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b, {
      stream: b.length < chunk.bytes,
    });
    return chunk.bytes > 256 * 1024 ? info : null;
  } catch {
    return { ...info, encoding: "gb18030" };
  }
}

// 相邻块使用完全相同的重叠区决定断点，优先换行，其次完整字符。
function boundary(b: Uint8Array, at: number, encoding: Encoding) {
  if (at >= b.length) return b.length;
  const utf16 = encoding.startsWith("utf-16");
  for (let i = at; i < Math.min(at + 128, b.length); i += utf16 ? 2 : 1) {
    if (!utf16 && b[i] === 10) return i + 1;
    if (
      utf16 &&
      b[i + (encoding === "utf-16be" ? 1 : 0)] === 10 &&
      b[i + (encoding === "utf-16be" ? 0 : 1)] === 0
    )
      return i + 2;
  }
  if (utf16) {
    const high = b[at + (encoding === "utf-16le" ? 1 : 0)]!;
    return high >= 220 && high <= 223 ? at + 2 : at;
  }
  if (encoding === "gb18030") {
    for (let i = at; i < Math.min(at + 128, b.length); i++)
      if (b[i]! < 48 || b[i] === 127) return i;
    return at;
  }
  let i = at;
  while (i < at + 4 && (b[i]! & 192) === 128) i++;
  return i;
}

export function decodePage(
  chunk: TextChunk,
  index: number,
  encoding: Encoding,
  previousEnd?: number,
): Page {
  const offset = index * blockSize;
  const b = raw(chunk);
  const first =
    index === 0
      ? 0
      : previousEnd === undefined
        ? boundary(b, 0, encoding)
        : previousEnd - offset;
  let last = boundary(b, blockSize, encoding);
  if (encoding === "gb18030" && last === blockSize && b.length > blockSize) {
    let i = first;
    while (i < blockSize) {
      const next = b[i + 1] ?? 0;
      i += b[i]! < 129 ? 1 : next >= 48 && next <= 57 ? 4 : 2;
    }
    last = i;
  }
  const start = offset + first,
    end = offset + last;
  const edit = chunk.edits[0];
  if (edit && (edit[0] !== start || edit[1] !== end))
    throw Error("原文分段已变化");
  const text =
    edit?.[2] ??
    new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(
      b.subarray(first, last),
    );
  if (text.includes("\0")) throw Error("该段包含二进制数据");
  return { index, start, end, text };
}

// textarea 对换行统一使用 LF，写回时恢复各行的原始换行符。
export function editedText(source: string, input: string) {
  const endings = source.match(/\r\n?|\n/g) ?? [];
  let i = 0;
  return input.replace(/\n/g, () => endings[i++] ?? endings[0] ?? "\n");
}

// 只缓存解析状态和字节偏移，跳转时从最近的检查点继续。
export interface Context {
  end: number;
  fence: string;
  comment: boolean;
  columns: number;
}
export const initial: Context = {
  end: 0,
  fence: "",
  comment: false,
  columns: 0,
};
export function advance(ctx: Context, page: Page, language: string): Context {
  let { fence, comment, columns } = ctx;
  if (/^(md|markdown)$/.test(language)) {
    for (const line of page.text.split(/\r?\n/)) {
      const marker = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/.exec(line);
      if (marker) {
        if (!fence) fence = marker[1]!.slice(0, 64) + marker[2]!.slice(0, 32);
        else if (
          fence.startsWith(marker[1]![0]!) &&
          marker[1]!.length >= fence.split(/[^`~]/)[0]!.length
        )
          fence = "";
        columns = 0;
      } else if (!fence && line.trim()) {
        if (!line.includes("|")) columns = 0;
        else if (/^\s*\|?\s*:?-+:?\s*\|/.test(line))
          columns = Math.min(
            64,
            line
              .trim()
              .replace(/^\||\|$/g, "")
              .split("|").length,
          );
      }
    }
  } else if (/^(js|ts|jsx|tsx|css|c|cpp|java|rs|go|cs)$/.test(language)) {
    for (const m of page.text.matchAll(/\/\*|\*\//g)) comment = m[0] === "/*";
  }
  return { end: page.end, fence, comment, columns };
}
export function markdownPrefix(ctx: Context, text: string) {
  if (ctx.fence) return ctx.fence + "\n";
  if (ctx.columns && text.split("\n", 1)[0]?.includes("|"))
    return (
      "| ".repeat(ctx.columns) + "|\n" + "|---".repeat(ctx.columns) + "|\n"
    );
  return "";
}
