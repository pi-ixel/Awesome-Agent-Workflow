import type { SessionItem, ToolCallItem } from "../types.ts";
import { asRecord } from "../../../../shared/valueGuards.ts";

function line(value: unknown) {
  return typeof value === "string"
    ? value.trim().replace(/[\r\n]+/g, " ") || undefined
    : undefined;
}

export function toolDescription(item: ToolCallItem) {
  return line(asRecord(item.rawInput)?.description);
}

const taskStatuses = {
  pending: "待处理",
  in_progress: "进行中",
  completed: "已完成",
  interrupt: "已中断",
};

export function taskText(item: ToolCallItem) {
  const task = item.taskSummary;
  if (!task || item.status !== "completed") return;
  return {
    action: task.action === "create" ? "创建任务" : "更新任务",
    subject: line(task.subject),
    status: task.status && taskStatuses[task.status],
  };
}

/** 有序更新优先于旧快照。均无顺序时按时间、条目位置依次决胜。 */
function isLater(item: ToolCallItem, previous: ToolCallItem) {
  if (item.updateOrder !== undefined || previous.updateOrder !== undefined)
    return (item.updateOrder ?? 0) >= (previous.updateOrder ?? 0);
  return (
    (item.endedAt ?? item.startedAt ?? 0) >=
    (previous.endedAt ?? previous.startedAt ?? 0)
  );
}

/** 工作组标题只展示动作，状态由展开后的每条工具明细展示。 */
export function workTitle(items: readonly SessionItem[]): string {
  const last = items.at(-1);
  if (last?.kind === "thought" && last.isStreaming) return "正在思考…";
  let latest: ToolCallItem | undefined;
  for (const item of items) {
    if (item.kind === "tool" && (!latest || isLater(item, latest)))
      latest = item;
  }
  if (!latest) return "已思考";
  const task = taskText(latest);
  if (task) return `${task.action}\u3000${task.subject}`;
  return (
    toolDescription(latest) ??
    line(latest.toolName) ??
    (latest.title !== latest.toolCallId ? line(latest.title) : undefined) ??
    latest.toolKind ??
    "工具调用"
  );
}

export function toolStatistics(items: readonly SessionItem[]) {
  // 会话 Store 已按 toolCallId 合并，更新与任务派生事件不产生额外条目。
  let total = 0;
  let failed = 0;
  for (const item of items) {
    if (item.kind !== "tool") continue;
    total++;
    if (item.status === "failed") failed++;
  }
  return total
    ? `${total} 次工具调用${failed ? ` · ${failed} 次失败` : ""}`
    : "";
}
