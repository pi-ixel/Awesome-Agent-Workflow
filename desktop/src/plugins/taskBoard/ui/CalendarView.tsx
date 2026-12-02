/**
 * 日历视图：月 / 周两档，按截止日排期，有开始日的任务画成跨天横条。
 *
 * - 月视图每格最多三层，放不下的写「还有 N 项」，点开切到那一周的周视图；
 * - 周视图的横条高一些，带日期标签与项目；
 * - 点横条打开详情，右键改日期，双击空白日子新建一条当天截止的任务。
 */
import type { CSSProperties, MouseEvent } from "react";
import { useState } from "react";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import {
  ActionButton,
  keyboardFocusClass,
} from "../../../shared/ui/controls.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { ChevronRightIcon } from "../../../shared/ui/icons.tsx";
import {
  addDays,
  dateRangeText,
  dueMark,
  formatDay,
  fromDateKey,
  monthWeeks,
  startOfWeek,
  toDateKey,
  weekSegments,
  type DateKey,
  type WeekSegment,
} from "../board/dates.ts";
import {
  draftProject,
  type Board,
  type BoardFilter,
  type BoardTask,
  type CalendarMode,
} from "../board/state.ts";
import { dateMenuEntries, type useProjects } from "./boardHooks.ts";
import { columnBarClass, dueDotClass } from "./dateStyles.ts";
import { DueBadge } from "./DueBadge.tsx";

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
/** 月视图一格里最多几层横条。 */
const monthLanes = 3;

export function CalendarView({
  board,
  tasks,
  today,
  mode,
  filter,
  projects,
  onError,
}: {
  readonly board: Board;
  readonly tasks: readonly BoardTask[];
  readonly today: DateKey;
  readonly mode: CalendarMode;
  readonly filter: BoardFilter;
  readonly projects: ReturnType<typeof useProjects>;
  readonly onError: (promise: Promise<unknown>) => void;
}) {
  const [anchor, setAnchor] = useState(today);
  const { menu, open: openMenu, dismiss } = useMenuController();
  const isMonth = mode === "month";
  const anchorDate = fromDateKey(anchor);
  const go = (offset: -1 | 1) =>
    setAnchor(
      isMonth
        ? toDateKey(
            new Date(
              anchorDate.getFullYear(),
              anchorDate.getMonth() + offset,
              1,
            ),
          )
        : addDays(anchor, offset * 7),
    );
  const weekStart = startOfWeek(anchor);
  const weeks = isMonth ? monthWeeks(anchor) : [weekStart];
  const label = isMonth
    ? `${anchorDate.getFullYear()}年${anchorDate.getMonth() + 1}月`
    : `${fromDateKey(weekStart).getFullYear()}年 ${formatDay(weekStart, weekStart)} – ${formatDay(addDays(weekStart, 6), weekStart)}`;
  const setMode = (next: CalendarMode) =>
    board.store.setState({ calendarMode: next });
  const openDetail = (task: BoardTask) =>
    board.store.setState({ detail: task.id });
  const showMenu = (event: MouseEvent, task: BoardTask) => {
    event.preventDefault();
    openMenu(
      task.id,
      `${task.title} 的操作`,
      [
        { id: "open", label: "打开详情", onSelect: () => openDetail(task) },
        { type: "separator" },
        ...dateMenuEntries(task, board, today, onError),
      ],
      { x: event.clientX, y: event.clientY, side: "bottom" },
    );
  };
  const createOn = (day: DateKey) =>
    board.store.setState({
      detail: { column: "todo", project: draftProject(filter), dueDate: day },
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col px-6 pb-6">
      <div className="mb-3 flex shrink-0 items-center gap-1.5">
        <IconButton
          iconSize="compact"
          type="button"
          aria-label={isMonth ? "上个月" : "上一周"}
          {...hintTooltipProps(isMonth ? "上个月" : "上一周")}
          onClick={() => go(-1)}
          className={`rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
        >
          <ChevronRightIcon className="ui-icon-14 rotate-180" />
        </IconButton>
        <IconButton
          iconSize="compact"
          type="button"
          aria-label={isMonth ? "下个月" : "下一周"}
          {...hintTooltipProps(isMonth ? "下个月" : "下一周")}
          onClick={() => go(1)}
          className={`rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
        >
          <ChevronRightIcon className="ui-icon-14" />
        </IconButton>
        <ActionButton
          tone="secondary"
          size="compact"
          type="button"
          onClick={() => setAnchor(today)}
        >
          今天
        </ActionButton>
        <h2 className="ml-2 text-ui-base font-semibold text-ink tabular-nums">
          {label}
        </h2>
        <div className="ml-auto">
          <SegmentedControl<CalendarMode>
            groupLabel="日历范围"
            value={mode}
            options={[
              { value: "month", label: "月" },
              { value: "week", label: "周" },
            ]}
            onChange={setMode}
          />
        </div>
      </div>
      <section
        aria-label={`日历：${label}`}
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel border border-line"
      >
        <div className="grid shrink-0 grid-cols-7 border-b border-line text-ui-sm text-ink-mute">
          {weekdays.map((name, index) => {
            const day = addDays(weekStart, index);
            return (
              <div key={name} className="px-2 py-1.5">
                {isMonth ? (
                  name
                ) : (
                  <>
                    周{name}
                    <span
                      className={`ml-1.5 text-ui-base font-semibold tabular-nums ${day === today ? "text-info-ink" : "text-ink"}`}
                    >
                      {fromDateKey(day).getDate()}
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {weeks.map((start) => (
            <WeekRow
              key={start}
              weekStart={start}
              segments={weekSegments(tasks, start, today)}
              month={isMonth ? anchorDate.getMonth() : null}
              today={today}
              showProject={filter.kind === "all"}
              projects={projects}
              onOpen={openDetail}
              onMenu={showMenu}
              onCreate={createOn}
              onMore={(day) => {
                setAnchor(day);
                setMode("week");
              }}
            />
          ))}
        </div>
      </section>
      {menu && (
        <ContextMenu
          entries={menu.entries}
          placement={menu.placement}
          label={menu.label}
          trigger={menu.trigger}
          closing={menu.closing}
          onDismiss={dismiss}
        />
      )}
    </div>
  );
}

function WeekRow({
  weekStart,
  segments,
  month,
  today,
  showProject,
  projects,
  onOpen,
  onMenu,
  onCreate,
  onMore,
}: {
  readonly weekStart: DateKey;
  readonly segments: readonly WeekSegment[];
  /** 月视图里当前是几月（不在本月的日子淡显）；周视图为空。 */
  readonly month: number | null;
  readonly today: DateKey;
  readonly showProject: boolean;
  readonly projects: ReturnType<typeof useProjects>;
  readonly onOpen: (task: BoardTask) => void;
  readonly onMenu: (event: MouseEvent, task: BoardTask) => void;
  readonly onCreate: (day: DateKey) => void;
  readonly onMore: (day: DateKey) => void;
}) {
  const isWeek = month === null;
  const maxLanes = isWeek ? Infinity : monthLanes;
  const lanes = Math.min(
    maxLanes,
    segments.reduce((count, segment) => Math.max(count, segment.lane + 1), 0),
  );
  const hidden = Array.from(
    { length: 7 },
    (_, day) =>
      segments.filter(
        (segment) =>
          segment.lane >= maxLanes && segment.from <= day && segment.to >= day,
      ).length,
  );
  // 行高随字号走：日期一行、每层横条一行（周视图两行），留出「还有 N 项」的位置。
  const style = {
    "--head": isWeek ? "6px" : "calc(var(--ui-font-size) + 14px)",
    "--lane": isWeek
      ? "calc(var(--ui-font-size) * 2 + 18px)"
      : "calc(var(--ui-font-size) + 8px)",
    minHeight: isWeek
      ? `calc(var(--head) + ${lanes} * (var(--lane) + 4px) + 24px)`
      : `calc(var(--head) + ${monthLanes} * (var(--lane) + 2px) + var(--ui-font-size) + 12px)`,
  } as CSSProperties;
  return (
    <div
      className="relative grid flex-1 grid-cols-7 border-b border-line last:border-b-0"
      style={style}
    >
      {hidden.map((count, index) => {
        const day = addDays(weekStart, index);
        const date = fromDateKey(day);
        const isOutside = month !== null && date.getMonth() !== month;
        return (
          <div
            key={day}
            data-day={day}
            onDoubleClick={(event) => {
              if (event.target === event.currentTarget) onCreate(day);
            }}
            className={`relative border-r border-line px-1.5 pt-1 last:border-r-0 ${index > 4 ? "bg-raised/30" : ""}`}
          >
            {!isWeek && (
              <span
                className={`pointer-events-none inline-flex min-w-6 items-center justify-center rounded-pill px-1 text-ui-sm tabular-nums ${day === today ? "bg-info-ink font-semibold text-foreground-inverse" : isOutside ? "text-ink-faint" : "text-ink-soft"}`}
                style={{ height: "calc(var(--ui-font-size) + 8px)" }}
              >
                {date.getDate() === 1
                  ? `${date.getMonth() + 1}月1日`
                  : date.getDate()}
              </span>
            )}
            {count > 0 && (
              <span className="absolute bottom-0.5 left-0.5">
                <ActionButton
                  tone="ghost"
                  size="compact"
                  type="button"
                  onClick={() => onMore(day)}
                >
                  还有 {count} 项
                </ActionButton>
              </span>
            )}
          </div>
        );
      })}
      <div className="pointer-events-none absolute inset-0">
        {segments
          .filter((segment) => segment.lane < maxLanes)
          .map((segment) => (
            <CalendarBar
              key={segment.task.id}
              segment={segment}
              isTall={isWeek}
              today={today}
              project={
                showProject
                  ? segment.task.project
                    ? projects.name(segment.task.project)
                    : "不挂项目"
                  : null
              }
              onOpen={onOpen}
              onMenu={onMenu}
            />
          ))}
      </div>
    </div>
  );
}

function CalendarBar({
  segment,
  isTall,
  today,
  project,
  onOpen,
  onMenu,
}: {
  readonly segment: WeekSegment;
  readonly isTall: boolean;
  readonly today: DateKey;
  readonly project: string | null;
  readonly onOpen: (task: BoardTask) => void;
  readonly onMenu: (event: MouseEvent, task: BoardTask) => void;
}) {
  const { task, from, to, lane, continuesBefore, continuesAfter } = segment;
  const mark = dueMark(task, today);
  const range = dateRangeText(task, today);
  return (
    <NavigationRow
      layout="compound"
      data-calendar-task={task.id}
      aria-label={`${task.title}，${range}`}
      {...hintTooltipProps(`${task.title} · ${range}`)}
      onClick={() => onOpen(task)}
      onContextMenu={(event) => onMenu(event, task)}
      style={{
        left: `calc(${from} * 100% / 7 + 3px)`,
        width: `calc(${to - from + 1} * 100% / 7 - 6px)`,
        top: `calc(var(--head) + ${lane} * (var(--lane) + ${isTall ? 4 : 2}px))`,
        height: "var(--lane)",
        // 这一周之前 / 之后还有：那一侧用虚线。
        borderLeftStyle: continuesBefore ? "dashed" : undefined,
        borderRightStyle: continuesAfter ? "dashed" : undefined,
      }}
      className={`pointer-events-auto absolute flex min-w-0 overflow-hidden border text-left text-ui-caption ${columnBarClass[task.column]} ${mark?.kind === "overdue" ? "border-danger-ink" : ""} ${isTall ? "flex-col justify-center gap-1 px-2" : "items-center gap-1.5 px-1.5"} hover:brightness-95 ${keyboardFocusClass}`}
    >
      {!isTall && mark && (
        <span
          aria-hidden
          className={`size-1.5 shrink-0 rounded-pill ${dueDotClass[mark.kind]}`}
        />
      )}
      <span
        className={`min-w-0 truncate ${isTall ? "text-ui-sm font-medium" : ""} ${task.column === "done" ? "line-through" : ""}`}
      >
        {task.title}
      </span>
      {isTall && (
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          <DueBadge task={task} today={today} />
          {project && (
            <span className="min-w-0 truncate text-ink-mute">{project}</span>
          )}
        </span>
      )}
    </NavigationRow>
  );
}
