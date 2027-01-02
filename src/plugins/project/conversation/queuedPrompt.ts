import type { ConversationViewState, QueuedPrompt } from "./types.ts";
import { editorFields } from "./editorContext.ts";
import type { ContentBlock } from "../../../contracts/agent/session.ts";

export function isSteerOutboxEntry(prompt: QueuedPrompt): prompt is Exclude<QueuedPrompt, string> & { steerDelivery: "pending" | "unknown" } {
  return typeof prompt !== "string" && prompt.steerDelivery !== undefined;
}

export function isVisibleQueuedPrompt(
  item: QueuedPrompt,
  state: Pick<ConversationViewState, "directSteering" | "steerEditableId" | "activeSteerIds">,
): boolean {
  if (!isSteerOutboxEntry(item))
    return !state.directSteering || (typeof item !== "string" && item.waitsForModel === true);
  return item.steerDelivery === "pending" &&
    (!item.id || item.id === state.steerEditableId || !state.activeSteerIds?.includes(item.id));
}
export const queuedText = (prompt: QueuedPrompt): string =>
  typeof prompt === "string" ? prompt : prompt.text;
export const queuedAttachments = (
  prompt: QueuedPrompt,
): readonly ContentBlock[] =>
  typeof prompt === "string" ? [] : prompt.attachments;

export const queuedSkillOptions = (prompt: QueuedPrompt) =>
  typeof prompt !== "string" &&
  (prompt.skillReferences?.length || prompt.display || prompt.editorContext)
    ? {
        skillReferences: prompt.skillReferences,
        display: prompt.display,
        ...editorFields(prompt.editorContext),
      }
    : undefined;

export const identifyQueuedPrompt = (prompt: QueuedPrompt): QueuedPrompt =>
  typeof prompt === "string"
    ? { id: crypto.randomUUID(), text: prompt, attachments: [] }
    : prompt.id
      ? prompt
      : { ...prompt, id: crypto.randomUUID() };
