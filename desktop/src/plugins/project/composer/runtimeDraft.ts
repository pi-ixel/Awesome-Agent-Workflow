import { decodeRecord } from "./draftStore.ts";
import { readFileReferenceDraft } from "./fileReferences.ts";
import { readSkillReferences } from "./skillReferences.ts";
import type { ImageDrafts } from "./types.ts";

export interface RuntimeDraft {
  text: Record<string, string | null>;
  images: ImageDrafts;
}

export function draftPreview(draft: RuntimeDraft) {
  const lines: string[] = [];
  for (const raw of Object.values(draft.text)) {
    if (!raw) continue;
    const { text, files } = readFileReferenceDraft(decodeRecord(raw).text);
    const body = readSkillReferences(text);
    if (body.text.trim()) lines.push(body.text);
    for (const file of files) lines.push("@" + file.path);
    for (const skill of body.references) lines.push("/" + skill.name);
  }
  for (const image of Object.values(draft.images).flat())
    lines.push("图片 · " + image.name);
  return lines.join("\n") || "空草稿";
}

type Listener = (draft: RuntimeDraft) => void;
const listeners = new Set<Listener>();

export function onDraftSelected(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyDraftSelected(draft: RuntimeDraft) {
  for (const listener of listeners) listener(draft);
}
