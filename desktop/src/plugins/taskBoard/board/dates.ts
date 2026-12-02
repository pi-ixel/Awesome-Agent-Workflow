/**
 * 任务日期：只记本地日期（YYYY-MM-DD），不记时刻，换时区也不会跳到前后一天。
 *
 * - 截止日可以单独设；开始日只有设了截止日才有，且不晚于截止日；
 * - 「逾期 / 今天到期 / 明天到期」不存，按今天现算；已完成的任务不再提示；
 * - 日历一周一行，跨天的任务画成横条，这里排好每条横条在第几层。
 */
import type { BoardTask, TaskColumn } from "./state.ts";

export type DateKey = string;

export interface TaskDates {
  readonly startDate: DateKey | null;
  readonly dueDate: DateKey | null;
}

const pattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (value: number) => String(value).padStart(2, "0");

export const toDateKey = (date: Date): DateKey =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export function fromDateKey(key: DateKey): Date {
  const [, year, month, day] = pattern.exec(key) ?? [];
  return new Date(Number(year), Number(month) - 1, Number(day));
}

/** 是不是一个真实存在的日期（拒绝 2026-02-30 之类）。 */
export function isDateKey(value: unknown): value is DateKey {
  return (
    typeof value === "string" &&
    pattern.test(value) &&
    toDateKey(fromDateKey(value)) === value
  );
}

export function addDays(key: DateKey, days: number): DateKey {
  const date = fromDateKey(key);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

/** to 比 from 晚几天（早则为负）。按日历日算，夏令时切换不影响。 */
export const daysBetween = (from: DateKey, to: DateKey) =>
  Math.round((fromDateKey(to).getTime() - fromDateKey(from).getTime()) / 864e5);

/** 所在周的周一。 */
export const startOfWeek = (key: DateKey) =>
  addDays(key, -((fromDateKey(key).getDay() + 6) % 7));

/** 月视图要画的各周（每项是那一周的周一），覆盖该月每一天。 */
export function monthWeeks(key: DateKey): DateKey[] {
  const date = fromDateKey(key);
  const first = toDateKey(new Date(date.getFullYear(), date.getMonth(), 1));
  const last = toDateKey(new Date(date.getFullYear(), date.getMonth() + 1, 0));
  const start = startOfWeek(first);
  const count = Math.ceil((daysBetween(start, last) + 1) / 7);
  return Array.from({ length: count }, (_, index) => addDays(start, index * 7));
}

/** 「12月5日」；不在今年时带上年份。 */
export function formatDay(key: DateKey, today: DateKey): string {
  const date = fromDateKey(key);
  const text = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === fromDateKey(today).getFullYear()
    ? text
    : `${date.getFullYear()}年${text}`;
}

/** 「12月5日」或「12月1日 – 12月5日」；没排期时为空。 */
export function dateRangeText(dates: TaskDates, today: DateKey): string {
  if (!dates.dueDate) return "";
  return dates.startDate
    ? `${formatDay(dates.startDate, today)} – ${formatDay(dates.dueDate, today)}`
    : formatDay(dates.dueDate, today);
}

/**
 * 规整一对日期：没有截止日就没有开始日；开始晚于截止时，keep 指明以哪个为准
 * （改开始日时截止日跟上，改截止日时开始日让开）；同一天只记截止日。
 */
export function normalizeDates(
  startDate: DateKey | null,
  dueDate: DateKey | null,
  keep: "start" | "due" = "due",
): TaskDates {
  if (!dueDate) return { startDate: null, dueDate: null };
  if (!startDate || startDate === dueDate) return { startDate: null, dueDate };
  if (startDate < dueDate) return { startDate, dueDate };
  return keep === "start"
    ? { startDate: null, dueDate: startDate }
    : { startDate: null, dueDate };
}

/** 起止一起前后挪几天。 */
export const shiftDates = (dates: TaskDates, days: number): TaskDates =>
  dates.dueDate
    ? {
        startDate: dates.startDate && addDays(dates.startDate, days),
        dueDate: addDays(dates.dueDate, days),
      }
    : dates;

/** 截止日换到 dueDate，有开始日时保持天数不变。 */
export const moveDueTo = (dates: TaskDates, dueDate: DateKey): TaskDates =>
  dates.dueDate
    ? shiftDates(dates, daysBetween(dates.dueDate, dueDate))
    : { startDate: null, dueDate };

export type DueMark =
  | { readonly kind: "overdue"; readonly days: number }
  | { readonly kind: "today" }
  | { readonly kind: "tomorrow" };

/** 到期提示：逾期、今天到期、明天到期；已完成或没有截止日时没有。 */
export function dueMark(
  task: { readonly column: TaskColumn; readonly dueDate: DateKey | null },
  today: DateKey,
): DueMark | null {
  if (task.column === "done" || !task.dueDate) return null;
  const days = daysBetween(today, task.dueDate);
  if (days < 0) return { kind: "overdue", days: -days };
  if (days === 0) return { kind: "today" };
  if (days === 1) return { kind: "tomorrow" };
  return null;
}

export const dueMarkText = (mark: DueMark) =>
  mark.kind === "overdue"
    ? `逾期 ${mark.days} 天`
    : mark.kind === "today"
      ? "今天到期"
      : "明天到期";

export interface WeekSegment {
  readonly task: BoardTask;
  /** 在这一周里从第几天到第几天（0 = 周一）。 */
  readonly from: number;
  readonly to: number;
  /** 第几层（0 在最上）。 */
  readonly lane: number;
  /** 这一周之前 / 之后还有。 */
  readonly continuesBefore: boolean;
  readonly continuesAfter: boolean;
}

/**
 * 一周里的横条与层次。层数有限放不下时，先保住有到期提示的，其次未完成的，已完成的最后；
 * 同一档里先开始的、跨度长的在上。
 */
export function weekSegments(
  tasks: readonly BoardTask[],
  weekStart: DateKey,
  today: DateKey,
): WeekSegment[] {
  const weekEnd = addDays(weekStart, 6);
  const rank = (task: BoardTask) =>
    task.column === "done" ? 2 : dueMark(task, today) ? 0 : 1;
  const placed = tasks
    .flatMap((task) => {
      if (!task.dueDate) return [];
      const start = task.startDate ?? task.dueDate;
      if (task.dueDate < weekStart || start > weekEnd) return [];
      return [
        {
          task,
          from: Math.max(0, daysBetween(weekStart, start)),
          to: Math.min(6, daysBetween(weekStart, task.dueDate)),
          continuesBefore: start < weekStart,
          continuesAfter: task.dueDate > weekEnd,
        },
      ];
    })
    .sort(
      (a, b) =>
        rank(a.task) - rank(b.task) ||
        a.from - b.from ||
        b.to - b.from - (a.to - a.from) ||
        a.task.order - b.task.order,
    );
  const lanes: boolean[][] = [];
  return placed.map((segment) => {
    let lane = 0;
    while (lanes[lane]?.slice(segment.from, segment.to + 1).some(Boolean))
      lane += 1;
    const row = (lanes[lane] ??= Array<boolean>(7).fill(false));
    for (let day = segment.from; day <= segment.to; day += 1) row[day] = true;
    return { ...segment, lane };
  });
}
