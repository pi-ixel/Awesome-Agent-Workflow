import { useLayoutEffect, useState } from "react";
import { insidePath, pathKey } from "../../../shared/panelPaths.ts";
import type { CandidatePage } from "../../host/types.ts";
import type { DocumentsService } from "../service.ts";
import { draftSnapshot, type Grant } from "../search/textLocation.ts";
import { confirmPair } from "./useCodeNavigation.ts";
import { watchScope } from "./watch.ts";

export type PreviewSource = {
  documents: DocumentsService;
  request: { grant: Grant; sourcePath: string; valid: () => boolean; page: CandidatePage };
};
type Item = CandidatePage["items"][number];
type Excerpt = { text: string; firstLine: number; range: NonNullable<Item["range"]> };

// Stream ordinary windows, retaining only the lines around the target. Never request
// the navigation fast path (it can return the entire file) or fall back to preview().
async function excerpt(documents: DocumentsService, item: Item, active: () => boolean) {
  const range = item.range;
  if (!range || range.end.line - range.start.line > 10 || item.dirty) return null;
  const from = Math.max(0, range.start.line - 10);
  const lines: string[] = [];
  const draft = draftSnapshot(documents, item.path);
  if (draft === null || !!draft !== !!item.draft) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let offset = 0, line = 0, pending = "", version: string | undefined, size: number | undefined;
  for (let i = 0; i < 32 && active(); i++) {
    let part: string, done: boolean;
    if (draft) {
      part = draft.text.slice(offset, offset + 8192);
      offset += part.length;
      done = offset === draft.text.length;
    } else {
      const chunk = await documents.textWindow?.(item.path, { op: "read", offset });
      if (!active() || !chunk?.version || chunk.dirty || chunk.offset !== offset ||
          (version && (version !== chunk.version || size !== chunk.bytes))) return null;
      version = chunk.version;
      size = chunk.bytes;
      const raw = atob(chunk.content);
      if (!raw.length || raw.length > 8320 || offset + raw.length > size) return null;
      offset += raw.length;
      done = offset === size;
      part = decoder.decode(Uint8Array.from(raw, c => c.charCodeAt(0)), { stream: !done });
    }
    if (part.includes("\0")) return null;
    const split = (pending + part).split("\n");
    pending = done ? "" : split.pop()!;
    if (pending.length > 16384) return null;
    for (const value of split) {
      if (line >= from) lines.push(value.replace(/\r$/, ""));
      if (++line > range.start.line + 10) break;
    }
    if (done || line > range.start.line + 10) break;
  }
  const start = { ...range.start, line: range.start.line - from };
  const end = { ...range.end, line: range.end.line - from };
  if (!active() || !lines[start.line] || !lines[end.line] ||
      start.character > lines[start.line]!.length || end.character > lines[end.line]!.length ||
      draftSnapshot(documents, item.path)?.version !== draft?.version) return null;
  return { firstLine: from + 1, text: lines.join("\n"), range: { start, end } };
}

export function useCandidatePreview(source?: PreviewSource, item?: Item) {
  const [result, set] = useState<{ item: Item; request: PreviewSource["request"]; value: Excerpt | null }>();
  const { documents, request } = source ?? {};
  useLayoutEffect(() => {
    set(undefined);
    if (!documents || !request || !item) return;
    const { grant, sourcePath, page } = request;
    let live = true;
    const active = () => live && request.valid() && grant.current() && documents.isActive();
    const invalidate = () => {
      if (live) set({ item, request, value: null });
      live = false;
    };
    const root = [grant.root, ...(grant.related ?? [])].find(r => insidePath(r, item.path));
    if (!root || item.epoch === undefined || (page.epoch !== undefined && page.epoch !== item.epoch)) {
      invalidate();
      return;
    }
    const off = documents.editor.subscribeDraft((path) => {
      if ([sourcePath, item.path].some(p => pathKey(p) === pathKey(path))) invalidate();
    });
    const watches = [...new Set([grant.root, root])].map(r => watchScope(documents, r, invalidate));
    const ready = Promise.all(watches).catch(invalidate);
    const confirm = async () => active() && await confirmPair(grant, sourcePath, item.path, item.epoch) && active();
    const load = async () => {
      await ready;
      if (!await confirm()) return invalidate();
      const value = await excerpt(documents, item, active);
      if (!value || !await confirm()) return invalidate();
      if (active()) set({ item, request, value });
    };
    const timer = window.setTimeout(() => void load().catch(invalidate), 75);
    return () => {
      live = false;
      window.clearTimeout(timer);
      off();
      for (const watch of watches) void watch.then(stop => stop(), () => {});
    };
  }, [documents, request, item]);
  return result && result.request === request && result.item === item && request.valid() &&
    request.grant.current() && documents?.isActive() ? result.value : undefined;
}
