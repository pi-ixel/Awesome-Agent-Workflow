import { asRecord } from "../../../shared/valueGuards.ts";
import { editorWireHeader } from "./editorContext.ts";
import type { QueuedPrompt, SessionItem, UserMessageItem } from "./types.ts";

export const blockedReference =
  "无法核实原编辑器引用，已隐藏引用。请重新确认后手动发送。";

// 只识别独立协议段，不从回放文本创建 EditorContext。普通标题、代码示例和
// 任意 JSON 不应触发。队列合并时协议段之后还可能有下一条补充消息。
function wireOffset(text: string) {
  if (!text.includes(editorWireHeader)) return -1;
  const pattern = /(?:^|\r?\n\r?\n)([^\r\n]+)\r?\n([^\r\n]+)(?=$|\r?\n\r?\n)/g;
  for (const match of text.trimEnd().matchAll(pattern)) {
    if (match[1] !== editorWireHeader) continue;
    try {
      const data: unknown = JSON.parse(match[2]!);
      if (
        Array.isArray(data) &&
        data.length &&
        data.every((entry: unknown) => {
          const row = asRecord(entry);
          const cursor = asRecord(row?.cursor);
          return (
            typeof row?.path === "string" &&
            Number.isSafeInteger(row.version) &&
            typeof cursor?.line === "number" &&
            typeof cursor.column === "number"
          );
        })
      )
        return match.index;
    } catch {
      // 用户可以在普通消息中讨论协议或粘贴示例。
    }
  }
  return -1;
}

export function blockedEditorReplay(item: QueuedPrompt | UserMessageItem) {
  return typeof item === "string"
    ? wireOffset(item) >= 0
    : item.editorReplayBlocked === true || wireOffset(item.text) >= 0;
}

export function protectEditorReplay(item: SessionItem): SessionItem {
  return item.kind === "user" ? protectEditorText(item) : item;
}

export function protectEditorText<
  T extends UserMessageItem | Exclude<QueuedPrompt, string>,
>(item: T) {
  const offset = wireOffset(item.text);
  if (offset < 0) return item;
  const body = item.text.slice(0, offset);
  return {
    ...item,
    text: body ? body + "\n\n" + blockedReference : blockedReference,
    editorReplayBlocked: true as const,
    editorContext: undefined,
    display: undefined,
    skillReferences: undefined,
  };
}
