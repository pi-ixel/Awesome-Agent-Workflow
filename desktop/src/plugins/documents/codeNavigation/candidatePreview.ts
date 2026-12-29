import { useLayoutEffect, useMemo, useState } from "react";
import { insidePath, pathKey } from "../../../shared/panelPaths.ts";
import type { CandidatePage } from "../../host/types.ts";
import type { DocumentsService } from "../service.ts";
import { draftSnapshot, type Grant } from "../search/textLocation.ts";
import { watchScope } from "./watch.ts";

export type PreviewSource = {
  documents: DocumentsService;
  request: { grant: Grant; sourcePath: string; valid: () => boolean; page: CandidatePage };
};
type Item = CandidatePage["items"][number];
type Excerpt = { text: string; firstLine: number; range: NonNullable<Item["range"]> };

function clip(item: Item, window: { text: string; first: number; column: number; epoch: number }): Excerpt | null {
  const { text, first, column, epoch } = window;
  const range = item.range;
  if (!range || epoch !== item.epoch || first !== Math.max(0, range.start.line - 10) ||
      !Number.isSafeInteger(column) || column < 0 || column !== Math.min(range.start.character, 160)) return null;
  const lines = text.split("\n");
  const line = range.start.line - first;
  if (lines.length > 21 || lines.some(value => value.length > 513) ||
      lines[line] === undefined || column > lines[line]!.length) return null;
  const last = Math.min(lines.length - 1, range.end.line - first);
  const length = lines[last]?.length;
  if (last < line || length === undefined) return null;
  const end = last < range.end.line - first ? length : Math.min(length,
    range.end.character - (last === line ? range.start.character - column : 0));
  if (end < 0 || (last === line && end < column)) return null;
  return { firstLine: first + 1, text, range: {
    start: { line, character: column }, end: { line: last, character: end },
  } };
}

export function useCandidatePreview(source?: PreviewSource, item?: Item) {
  const [result, set] = useState<{ key: object; value: Excerpt | null }>();
  const { documents, request } = source ?? {};
  const key = useMemo(() => ({ documents, request, item }), [documents, request, item]);
  useLayoutEffect(() => {
    if (!documents || !request || !item) return;
    const { grant, sourcePath, page } = request;
    let live = true;
    const active = () => live && request.valid() && grant.current() && documents.isActive();
    const invalidate = () => {
      if (live) set({ key, value: null });
      live = false;
    };
    const root = [grant.root, ...(grant.related ?? [])].find(r => insidePath(r, item.path));
    if (!root) return;
    const off = documents.editor.subscribeDraft((path) => {
      if ([sourcePath, item.path].some(p => pathKey(p) === pathKey(path))) invalidate();
    });
    const watches = [...new Set([grant.root, root])].map(r => watchScope(documents, r, invalidate));
    const ready = Promise.all(watches).catch(invalidate);
    const load = async () => {
      await ready;
      const { epoch, range } = item;
      if (!active() || !range || !grant.previewCandidate || item.dirty || epoch === undefined ||
          (page.epoch !== undefined && page.epoch !== epoch)) return invalidate();
      const draft = draftSnapshot(documents, item.path);
      if (draft === null || !!item.draft !== !!draft) return invalidate();
      const window = await grant.previewCandidate(item.path, epoch, range.start);
      if (!active()) return;
      const value = clip(item, window);
      if (!value || (sourcePath !== item.path && !await grant.confirm(sourcePath, epoch))) return invalidate();
      if (active() && draftSnapshot(documents, item.path)?.version === draft?.version) set({ key, value });
    };
    const timer = window.setTimeout(() => void load().catch(invalidate), 75);
    return () => {
      live = false;
      window.clearTimeout(timer);
      off();
      for (const watch of watches) void watch.then(stop => stop(), () => {});
    };
  }, [documents, request, item, key]);
  return result?.key === key && request?.valid() &&
    request.grant.current() && documents?.isActive() ? result.value : undefined;
}
