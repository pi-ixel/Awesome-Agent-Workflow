import type { SessionEvent } from "../../agentRuntime/events.ts";
import type { ToolCallItem } from "./types.ts";

type ToolEvent = Extract<
  SessionEvent,
  { type: "tool_call" | "tool_call_update" }
>;

/** ACP 重发可能产生新对象。只在同状态且引用不同时比较 JSON 字段，不序列化大结果。 */
function sameValue(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (
    !before ||
    !after ||
    typeof before !== "object" ||
    typeof after !== "object"
  )
    return false;
  if (Array.isArray(after)) {
    return (
      Array.isArray(before) &&
      before.length === after.length &&
      (after as unknown[]).every((value, i) => sameValue(before[i], value))
    );
  }
  if (Array.isArray(before)) return false;
  const keys = Object.keys(after);
  return (
    keys.length === Object.keys(before).length &&
    keys.every(
      (key) =>
        Object.hasOwn(before, key) &&
        sameValue(
          (before as Record<string, unknown>)[key],
          (after as Record<string, unknown>)[key],
        ),
    )
  );
}

/** 重复结果不能封口正在输出的正文/思考，也不能把旧工具推回组标题。 */
export function isUnchangedTool(
  item: ToolCallItem,
  event: ToolEvent,
  metadata: ToolCallItem["_meta"],
): boolean {
  // 重连后可能连开始通知也一起重发。已确认的同一任务操作不能因此退回等待状态。
  const repeatedStart =
    item.taskSummary !== undefined &&
    item.status === "completed" &&
    event.type === "tool_call" &&
    event.status === "pending";
  return (
    (repeatedStart || (event.status ?? item.status) === item.status) &&
    (event.title ?? item.title) === item.title &&
    (event.kind ?? item.toolKind) === item.toolKind &&
    (event.toolName ?? item.toolName) === item.toolName &&
    (event.inputFallback === undefined ||
      event.inputFallback === item.inputFallback) &&
    sameValue(item.rawInput, event.rawInput ?? item.rawInput) &&
    sameValue(item.rawOutput, event.rawOutput ?? item.rawOutput) &&
    sameValue(
      item.content,
      event.content === undefined ? item.content : event.content,
    ) &&
    sameValue(item.locations, event.locations ?? item.locations) &&
    sameValue(item.edit, event.edit ?? item.edit) &&
    sameValue(item.subagent, event.subagent ?? item.subagent) &&
    sameValue(item._meta, metadata)
  );
}
