/** 任务页和侧栏共用的时间与状态文字。 */
import type { TriggerStatus } from "../../../contracts/taskTriggers/types.ts";
import { isEventTrigger, minutesOf } from "../events/trigger.ts";
import { nextOccurrence } from "../scheduler/schedule.ts";
import type { RunStatus, ScheduledTask } from "../scheduler/state.ts";

export const statusLabel: Readonly<Record<RunStatus, string>> = {
  running: "运行中", waiting: "等待确认", success: "成功", failed: "失败",
  missed: "已错过", skipped: "已跳过", interrupted: "已中断",
};

const clockFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);

export function formatTime(at: number): string {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(at)) / 86_400_000);
  const date = new Date(at);
  const prefix = days === 0 ? "" : days === 1 ? "昨天 " : days === -1 ? "明天 "
    : `${date.getFullYear() === new Date().getFullYear() ? "" : `${date.getFullYear()}年`}${date.getMonth() + 1}月${date.getDate()}日 `;
  return prefix + clockFormat.format(at);
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

/** 标题下的一句：现在什么状态，下一次什么时候。 */
export function taskStatusText(task: ScheduledTask, status: TriggerStatus | undefined, isWriting: boolean, clock: number, isQueued = false): string {
  if (isWriting) return "AI 正在写脚本";
  const { schedule } = task;
  if (!task.enabled) return schedule.kind === "script" && !schedule.script.trim() ? "未启用，还没有脚本" : "已停用";
  if (task.paused) return "已暂停";
  if (isQueued) return "排队中，等其他自动任务做完";
  if (!isEventTrigger(schedule)) {
    const next = nextOccurrence(schedule, Math.max(clock, task.cursor));
    return next ? `下次运行 ${formatTime(next.at)}` : "暂无下次运行";
  }
  if (!status) return "正在启动监听…";
  if (status.isChecking) return "正在检查…";
  const next = status.nextAt ? `下次 ${formatTime(status.nextAt)}` : "";
  if (minutesOf(schedule)) return [status.lastAt && `上次检查 ${formatTime(status.lastAt)}`, next].filter(Boolean).join(" · ") || "正在启动监听…";
  if (next) return `监听断开，${formatTime(status.nextAt!)} 重试`;
  return status.lastAt ? "正在监听" : "正在启动监听…";
}
