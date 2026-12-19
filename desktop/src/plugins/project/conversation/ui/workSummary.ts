import { action } from "./toolAction.ts";
import type { SessionItem, ToolCallItem } from "../types.ts";
import {
  BotIcon,
  BrainIcon,
  GlobeIcon,
  PencilIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "../../../../shared/ui/icons.tsx";
import { subagentTool } from "../subagentPresentation.ts";

/** 组标题和明细使用同一套工具图标，未知类型沿用扳手。 */
export const workIcons = {
  thought: BrainIcon,
  subagent: BotIcon,
  read: SearchIcon,
  search: SearchIcon,
  edit: PencilIcon,
  execute: SquareTerminalIcon,
  fetch: GlobeIcon,
  other: WrenchIcon,
};

export function toolIconKey(item: ToolCallItem): keyof typeof workIcons {
  if (subagentTool(item)) return "subagent";
  switch (item.toolKind) {
    case "read":
    case "search":
    case "edit":
    case "execute":
    case "fetch":
      return item.toolKind;
    default:
      return "other";
  }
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

/** 一次选出当前动作，让标题和图标在乱序结果和思考切换时一起更新。 */
export function currentWork(items: readonly SessionItem[]) {
  const last = items.at(-1);
  if (last?.kind === "thought" && last.isStreaming) return "正在思考…";
  let latest: ToolCallItem | undefined;
  for (const item of items) {
    if (item.kind === "tool" && (!latest || isLater(item, latest)))
      latest = item;
  }
  return latest ?? "已思考";
}
export function workSummary(items: readonly SessionItem[]) {
  const latest = currentWork(items);
  return typeof latest === "string"
    ? { title: latest, icon: "thought" as const }
    : { title: action(latest).title, icon: toolIconKey(latest) };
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
