/** 日期相关的配色：到期提示、月视图横条上的小圆点、按所在列着色的日期条。 */
import type { DueMark } from "../board/dates.ts";
import type { TaskColumn } from "../board/state.ts";

/** 到期提示标签：逾期 danger、今天到期 warn、明天到期 info。 */
export const dueMarkTone: Readonly<Record<DueMark["kind"], string>> = {
  overdue: "bg-danger-bg text-danger-ink",
  today: "bg-warn-bg text-warn-ink",
  tomorrow: "bg-info-bg text-info-ink",
};

/** 只有一个小圆点时（月视图横条）用的颜色。 */
export const dueDotClass: Readonly<Record<DueMark["kind"], string>> = {
  overdue: "bg-danger-ink",
  today: "bg-warn-ink",
  tomorrow: "bg-info-ink",
};

/** 日期条按所在列着色：待办中性、进行中蓝、已完成绿（淡显）。 */
export const columnBarClass: Readonly<Record<TaskColumn, string>> = {
  todo: "border-ink-faint/60 bg-ink-faint/20 text-ink",
  doing: "border-info-ink/60 bg-info-ink/20 text-ink",
  done: "border-ok-ink/50 bg-ok-ink/15 text-ink-mute opacity-70",
};

/** 列的状态圆点。 */
export const columnDotClass: Readonly<Record<TaskColumn, string>> = {
  todo: "bg-ink-faint",
  doing: "bg-info-ink",
  done: "bg-ok-ink",
};

/** 日期条两端的拖动把手：比条的边框深一点，与条同色系。 */
export const columnGripClass: Readonly<Record<TaskColumn, string>> = {
  todo: "bg-ink-mute/50",
  doing: "bg-info-ink/60",
  done: "bg-ok-ink/50",
};
