/**
 * 任务的日期标签：逾期（danger）、今天到期（warn）、明天到期（info）时显示提示，
 * 其他时候显示日期本身；悬停看完整起止。
 */
import { CalendarIcon } from "../../../shared/ui/icons.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import {
  dateRangeText,
  dueMark,
  dueMarkText,
  type DateKey,
} from "../board/dates.ts";
import type { BoardTask } from "../board/state.ts";
import { dueMarkTone } from "./dateStyles.ts";

export function DueBadge({
  task,
  today,
  isMarkOnly = false,
}: {
  readonly task: Pick<BoardTask, "column" | "startDate" | "dueDate">;
  readonly today: DateKey;
  /** 只在有到期提示时显示（时间线左侧已有日期条，不重复写日期）。 */
  readonly isMarkOnly?: boolean;
}) {
  if (!task.dueDate) return null;
  const mark = dueMark(task, today);
  if (!mark && isMarkOnly) return null;
  const range = dateRangeText(task, today);
  return (
    <span
      data-due-mark={mark?.kind}
      className={`inline-flex max-w-full items-center gap-1 rounded-control px-1.5 py-0.5 text-ui-caption leading-tight whitespace-normal tabular-nums ${mark ? dueMarkTone[mark.kind] : "bg-surface-hover text-ink-soft"}`}
      {...hintTooltipProps(task.startDate ? range : `${range} 截止`)}
    >
      <CalendarIcon className="ui-icon-12 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {mark ? dueMarkText(mark) : range}
      </span>
    </span>
  );
}
