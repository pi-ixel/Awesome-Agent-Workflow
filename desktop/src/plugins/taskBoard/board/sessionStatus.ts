/**
 * 关联会话现在怎么样：读会话活动（侧栏会话行用的同一份），说法与侧栏一致。
 * 会话在这个窗口里还没打开过时没有活动记录，不显示状态。
 */
import { pathKey } from "../../../shared/panelPaths.ts";
import type { SessionActivity } from "../../project/types.ts";
import type { BoardTask, TaskSessionLink } from "./state.ts";

export type LinkStatus =
  /** Agent 正在回复。 */
  | "running"
  /** 等你处理权限或问题。 */
  | "waiting"
  /** 这一轮出错。 */
  | "failed"
  /** 回复完了，你还没看。 */
  | "unread"
  /** 你停下了这一轮。 */
  | "cancelled";

export type ActivityEntries = Readonly<Record<string, SessionActivity>>;

const linkKey = (workspacePath: string, sessionId: string) =>
  JSON.stringify([pathKey(workspacePath), sessionId]);

/** 按项目和会话 ID 建索引；同一会话有带 Agent 与不带 Agent 两种记录时取带 Agent 的。 */
export function indexActivity(entries: ActivityEntries) {
  const index = new Map<string, ActivityEntries[string][]>();
  for (const entry of Object.values(entries)) {
    const key = linkKey(entry.project, entry.sessionId);
    const list = index.get(key);
    if (list) list.push(entry);
    else index.set(key, [entry]);
  }
  return (
    link: Pick<TaskSessionLink, "workspacePath" | "agentKey" | "sessionId">,
  ) => {
    const list = index.get(linkKey(link.workspacePath, link.sessionId));
    return (
      list?.find((entry) => entry.agentKey === link.agentKey) ??
      list?.find((entry) => entry.agentKey === undefined)
    );
  };
}

export type ActivityLookup = ReturnType<typeof indexActivity>;

export function linkStatus(
  entry: ActivityEntries[string] | undefined,
): LinkStatus | null {
  switch (entry?.status) {
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "completed":
      return entry.unread ? "unread" : null;
    default:
      return null;
  }
}

/** 要你去会话里看一眼或处理。 */
export const needsAttention = (status: LinkStatus | null) =>
  status === "waiting" || status === "failed" || status === "unread";

/** 卡片上代表整张任务的会话状态：要你处理的优先，其次是正在运行的。 */
export function taskStatus(
  task: BoardTask,
  lookup: ActivityLookup,
): LinkStatus | null {
  const statuses = task.sessions.map((link) => linkStatus(lookup(link)));
  for (const wanted of [
    "waiting",
    "failed",
    "unread",
    "running",
    "cancelled",
  ] as const)
    if (statuses.includes(wanted)) return wanted;
  return null;
}
