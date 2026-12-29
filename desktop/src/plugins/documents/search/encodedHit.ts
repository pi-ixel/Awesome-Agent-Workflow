import { blockSize, inspect, type Page } from "../files/textWindow.ts";
import type { TextChunk } from "../../host/types.ts";
import type { DocumentsService } from "../service.ts";
import { verifiedHit, type Grant, type Hit } from "./textLocation.ts";

export interface EncodedTarget {
  path: string;
  encoding: "utf-16le" | "utf-16be" | "gb18030";
  version: string;
  start: number;
  end: number;
  index: number;
  prefix: string;
}

// Keep the signed, original byte range. A decoded excerpt is never a document.
export function encodedTarget(
  documents: DocumentsService, grant: Grant, id: string, row: Hit, active: () => boolean,
) {
  return verifiedHit(documents, grant, id, row, active, async (draft, valid): Promise<EncodedTarget | null> => {
    const { hitByte: start, endByte: end, encoding, matched } = row;
    if (!valid() || draft !== undefined || !row.proof || !matched || !encoding ||
        start === undefined || end === undefined || !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) || start < 0 || end <= start) return null;
    const first = await documents.textWindow?.(row.path, { op: "read", offset: 0 });
    if (!first || !valid() || first.offset !== 0 || !first.version || first.dirty ||
        first.edits.length || end > first.bytes) return null;
    const info = inspect(row.path, first);
    if (!info || info.binary || encoding !== info.encoding) return null;
    return { path: row.path, version: first.version, encoding, start, end,
      index: Math.max(0, Math.floor((start - 128) / blockSize)), prefix: matched };
  });
}

export function encodedMark(target: EncodedTarget, page: Page, chunk: TextChunk) {
  if (page.start >= target.end || page.end <= target.start) return;
  if (chunk.version !== target.version || chunk.dirty || chunk.edits.length)
    throw Error("原文件已变化，请重新搜索");
  const bytes = atob(chunk.content);
  const column = (byte: number) => {
    if (byte <= page.start) return 0;
    if (byte >= page.end) return page.text.length;
    const data = bytes.slice(page.start - chunk.offset, byte - chunk.offset);
    return new TextDecoder(target.encoding, { fatal: true, ignoreBOM: true })
      .decode(Uint8Array.from(data, c => c.charCodeAt(0))).length;
  };
  const start = column(target.start), end = column(target.end);
  const selected = page.text.slice(start, end);
  if (!selected || (page.start <= target.start &&
      !selected.startsWith(target.prefix) && !target.prefix.startsWith(selected)))
    throw Error("无法核实匹配位置，请重新搜索");
  return { start, end, target };
}

type Receiver = (target: EncodedTarget) => boolean;
const pending = new WeakMap<Grant, EncodedTarget>();
const listeners = new WeakMap<Grant, Set<Receiver>>();

export function receiveEncoded(grant: Grant, receive: Receiver) {
  const set = listeners.get(grant) ?? new Set<Receiver>();
  listeners.set(grant, set);
  set.add(receive);
  const target = pending.get(grant);
  if (target && grant.current() && receive(target)) pending.delete(grant);
  return () => { set.delete(receive); };
}

export function revealEncoded(grant: Grant, target: EncodedTarget) {
  if (!grant.current()) return;
  pending.set(grant, target);
  queueMicrotask(() => {
    if (pending.get(grant) !== target || !grant.current()) return;
    for (const receive of listeners.get(grant) ?? []) {
      if (receive(target)) {
        pending.delete(grant);
        return;
      }
    }
  });
  window.setTimeout(() => {
    if (pending.get(grant) === target) pending.delete(grant);
  }, 3000);
}
