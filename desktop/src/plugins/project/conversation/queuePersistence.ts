import type { QueuedPrompt } from "./types.ts";
import { editorFields, readEditorContext } from "./editorContext.ts";
import { protectEditorText } from "./editorReplay.ts";
import { identifyQueuedPrompt } from "./queuedPrompt.ts";
import { nativePromptQueue } from "./snapshotStorage.ts";
import { readPromptSkillReferences } from "../composer/skillReferences.ts";
export const queuePrefix = "aaw-desktop/prompt-queue.v1/";
export function readPromptQueue(scope: string): readonly QueuedPrompt[] {
  try {
    return parsePromptQueue(localStorage.getItem(queuePrefix + encodeURIComponent(scope)));
  } catch {
    return [];
  }
}

function parsePromptQueue(raw: string | null): readonly QueuedPrompt[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    const valid = (value as unknown[]).filter(
      (entry): entry is QueuedPrompt => {
        if (typeof entry === "string") return entry.trim().length > 0;
        if (entry === null || typeof entry !== "object") return false;
        const record = entry as Record<string, unknown>;
        return (
          typeof record.text === "string" &&
          Array.isArray(record.attachments) &&
          (record.waitsForModel === undefined ||
            record.waitsForModel === true) &&
          (record.display === undefined ||
            (record.display !== null &&
              typeof record.display === "object" &&
              "source" in record.display &&
              typeof record.display.source === "string" &&
              "visible" in record.display &&
              typeof record.display.visible === "string" &&
              "foldLabel" in record.display &&
              typeof record.display.foldLabel === "string")) &&
          (record.text.trim().length > 0 || record.attachments.length > 0) &&
          (record.id === undefined ||
            (typeof record.id === "string" && record.id.length > 0)) &&
          (record.steerDelivery === undefined ||
            record.steerDelivery === "pending" ||
            record.steerDelivery === "unknown") &&
          (record.steerOriginal === undefined ||
            (record.steerOriginal === true && record.steerDelivery === "unknown")) &&
          (record.steerQuiet === undefined ||
            (record.steerQuiet === true && record.steerDelivery === "pending")) &&
          (record.steerPaused === undefined ||
            (record.steerPaused === true && record.steerDelivery === "pending")) &&
          record.attachments.every((block: unknown) => {
            if (!block || typeof block !== "object") return false;
            const image = block as Record<string, unknown>;
            return (
              image.type === "image" &&
              typeof image.data === "string" &&
              typeof image.mimeType === "string" &&
              /^image\/(png|jpeg|webp|gif)$/.test(image.mimeType)
            );
          })
        );
      },
    );
    const ids = new Set<string>();
    return valid.map((entry) => {
      let identified = identifyQueuedPrompt(entry);
      if (typeof identified === "string") return identified;
      identified = protectEditorText(identified);
      if ("editorContext" in identified) {
        const { editorContext, ...rest } = identified;
        identified = { ...rest, ...editorFields(readEditorContext(editorContext)) };
      }
      if ("skillReferences" in identified) {
        const { skillReferences, ...rest } = identified;
        const references = readPromptSkillReferences(
          skillReferences,
          identified.text,
        );
        identified = {
          ...rest,
          ...(references ? { skillReferences: references } : {}),
        };
      }
      if (ids.has(identified.id!)) {
        const replacement = { ...identified, id: crypto.randomUUID() };
        ids.add(replacement.id);
        return replacement;
      }
      ids.add(identified.id!);
      return identified;
    });
  } catch {
    return [];
  }
}

export async function readPersistedPromptQueue(scope: string): Promise<readonly QueuedPrompt[]> {
  const legacy = localStorage.getItem(queuePrefix + encodeURIComponent(scope));
  if (legacy !== null) await nativePromptQueue.write(scope, legacy, true);
  return parsePromptQueue(await nativePromptQueue.read(scope));
}

export function writePromptQueue(
  scope: string,
  prompts: readonly QueuedPrompt[],
): void | Promise<void> {
  if (nativePromptQueue.available())
    return nativePromptQueue.write(scope, prompts.length ? JSON.stringify(prompts) : null);
  const key = queuePrefix + encodeURIComponent(scope);
  if (!prompts.length) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(prompts));
}
