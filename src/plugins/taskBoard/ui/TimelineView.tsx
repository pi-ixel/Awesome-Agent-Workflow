/**
 * 时间线视图（甘特）：左侧任务、右侧按天排开的日期条。
 *
 * - 「全部」筛选下按项目分组，其他筛选按状态分组；未排期的放在最后一组，组可折叠；
 * - 有开始日的画成横条，只有截止日的画成菱形（当作一天的条）；点开详情；
 * - 只能拖左右边缘改开始日或截止日，不整条拖动：悬停时两端出把手，拖动时原位置留虚线框、
 *   日期条高亮、整列一条参考线、表头标出那一天，旁边写新的日期和天数；
 * - 平移与清除走右键菜单（与看板卡片的日期操作相同），未排期的在详情里设日期。
 */
import type { CSSProperties, MouseEvent, PointerEvent } from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { pathKey } from "../../../shared/panelPaths.ts";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import {
  ActionButton,
  keyboardFocusClass,
} from "../../../shared/ui/controls.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { ChevronDownIcon } from "../../../shared/ui/icons.tsx";
import {
  addDays,
  dateRangeText,
  daysBetween,
  dueMark,
  formatDay,
  fromDateKey,
  normalizeDates,
  startOfWeek,
  type DateKey,
  type TaskDates,
} from "../board/dates.ts";
import {
  taskColumns,
  type Board,
  type BoardFilter,
  type BoardTask,
  type TimelineScale,
} from "../board/state.ts";
import {
  columnLabel,
  dateMenuEntries,
  type useProjects,
} from "./boardHooks.ts";
import {
  columnBarClass,
  columnDotClass,
  columnGripClass,
} from "./dateStyles.ts";
import { DueBadge } from "./DueBadge.tsx";

const listWidth = 260;
const dayWidth: Readonly<Record<TimelineScale, number>> = { day: 36, week: 14 };
/** 今天前后至少留出的天数。 */
const padBefore = 21;
const padAfter = 63;

interface Group {
  readonly key: string;
  readonly label: string;
  readonly tasks: readonly BoardTask[];
}

type Edge = "start" | "due";

/** 正在拖的边缘：拖动开始时的日期与指针位置。 */
interface Gesture {
  readonly edge: Edge;
  readonly task: BoardTask;
  readonly x: number;
}

/** 拖动中的预览：哪条、哪一侧、现在的日期。 */
interface Preview extends TaskDates {
  readonly id: string;
  readonly edge: Edge;
}

/** 拖一侧边缘后的日期：另一侧不动，不越过另一侧；只有截止日的当作一天的条。 */
function resize(task: TaskDates, edge: Edge, offset: number): TaskDates {
  const { dueDate } = task;
  if (!dueDate) return task;
  const begin = task.startDate ?? dueDate;
  if (edge === "start") {
    const next = addDays(begin, offset);
    return normalizeDates(next > dueDate ? dueDate : next, dueDate);
  }
  const next = addDays(dueDate, offset);
  return normalizeDates(begin, next < begin ? begin : next);
}

export function TimelineView({
  board,
  tasks,
  today,
  scale,
  filter,
  projects,
  onError,
}: {
  readonly board: Board;
  readonly tasks: readonly BoardTask[];
  readonly today: DateKey;
  readonly scale: TimelineScale;
  readonly filter: BoardFilter;
  readonly projects: ReturnType<typeof useProjects>;
  readonly onError: (promise: Promise<unknown>) => void;
}) {
  const width = dayWidth[scale];
  const scroller = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [jump, setJump] = useState(0);
  const { menu, open: openMenu, dismiss } = useMenuController();

  // 时间范围：今天前三周到后九周，有更早或更晚的任务时放宽；按整周对齐。
  const { start, days } = useMemo(() => {
    let first = addDays(today, -padBefore);
    let last = addDays(today, padAfter);
    for (const task of tasks) {
      if (!task.dueDate) continue;
      const begin = task.startDate ?? task.dueDate;
      if (begin < first) first = begin;
      if (task.dueDate > last) last = task.dueDate;
    }
    const start = startOfWeek(first);
    return {
      start,
      days: Math.ceil((daysBetween(start, last) + 1) / 7) * 7,
    };
  }, [tasks, today]);

  const groups = useMemo((): Group[] => {
    const dated = tasks
      .filter((task) => task.dueDate)
      .sort(
        (a, b) =>
          (a.startDate ?? a.dueDate ?? "").localeCompare(
            b.startDate ?? b.dueDate ?? "",
          ) || a.order - b.order,
      );
    const list: Group[] = [];
    if (filter.kind === "all") {
      const byProject = new Map<string, Group>();
      for (const task of dated) {
        const key = task.project ? pathKey(task.project) : "";
        const group = byProject.get(key) ?? {
          key: `project:${key}`,
          label: task.project ? projects.name(task.project) : "不挂项目",
          tasks: [],
        };
        byProject.set(key, { ...group, tasks: [...group.tasks, task] });
      }
      list.push(
        ...[...byProject.entries()]
          .sort(([a, x], [b, y]) =>
            !a ? 1 : !b ? -1 : x.label.localeCompare(y.label, "zh-CN"),
          )
          .map(([, group]) => group),
      );
    } else {
      for (const column of taskColumns) {
        const inColumn = dated.filter((task) => task.column === column);
        if (inColumn.length)
          list.push({
            key: `column:${column}`,
            label: columnLabel[column],
            tasks: inColumn,
          });
      }
    }
    const unscheduled = tasks.filter(
      (task) => !task.dueDate && task.column !== "done",
    );
    if (unscheduled.length)
      list.push({ key: "unscheduled", label: "未排期", tasks: unscheduled });
    return list;
  }, [tasks, filter.kind, projects]);

  // 打开、切换刻度或点「今天」时，把今天放在左侧偏一点的位置。
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element)
      element.scrollLeft = Math.max(
        0,
        (daysBetween(start, today) - (scale === "day" ? 3 : 10)) * width,
      );
    // 只在刻度变化或点「今天」时滚动；任务变化不打断你正在看的位置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale, jump]);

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

  const onEdgeDown = (
    event: PointerEvent<HTMLElement>,
    task: BoardTask,
    edge: Edge,
  ) => {
    if (event.button !== 0 || !task.dueDate) return;
    // 捕获在把手上：拖出日期条时光标仍是左右箭头，事件也不丢。
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
    gesture.current = { edge, task, x: event.clientX };
    setPreview({
      id: task.id,
      edge,
      startDate: task.startDate,
      dueDate: task.dueDate,
    });
  };
  const onEdgeMove = (event: PointerEvent<HTMLElement>) => {
    const current = gesture.current;
    if (!current) return;
    const offset = Math.round((event.clientX - current.x) / width);
    setPreview({
      id: current.task.id,
      edge: current.edge,
      ...resize(current.task, current.edge, offset),
    });
  };
  const onEdgeUp = () => {
    const current = gesture.current;
    const result = preview;
    gesture.current = null;
    setPreview(null);
    if (
      !current ||
      !result ||
      (result.startDate === current.task.startDate &&
        result.dueDate === current.task.dueDate)
    )
      return;
    onError(board.setDates(current.task.id, result, current.edge));
  };

  // 拖动中的那条边缘：参考线与表头标记的位置。
  const guide =
    preview?.dueDate &&
    (preview.edge === "start"
      ? {
          x: daysBetween(start, preview.startDate ?? preview.dueDate) * width,
          day: preview.startDate ?? preview.dueDate,
        }
      : {
          x: (daysBetween(start, preview.dueDate) + 1) * width,
          day: preview.dueDate,
        });

  const totalWidth = days * width;
  const todayIndex = daysBetween(start, today);
  const style = {
    "--row": "calc(var(--ui-font-size) + 20px)",
    "--head": "calc(var(--ui-font-size) + 10px)",
  } as CSSProperties;

  return (
    <div className="flex min-h-0 flex-1 flex-col px-6 pb-6">
      <div className="mb-3 flex shrink-0 items-center gap-2">
        <ActionButton
          tone="secondary"
          size="compact"
          type="button"
          onClick={() => setJump((count) => count + 1)}
        >
          今天
        </ActionButton>
        <SegmentedControl<TimelineScale>
          groupLabel="时间刻度"
          value={scale}
          options={[
            { value: "day", label: "日" },
            { value: "week", label: "周" },
          ]}
          onChange={(next) => board.store.setState({ timelineScale: next })}
        />
        <ul
          aria-label="图例"
          className="ml-auto flex items-center gap-3 text-ui-sm text-ink-mute"
        >
          {taskColumns.map((column) => (
            <li key={column} className="flex items-center gap-1.5">
              <span
                aria-hidden
                className={`size-2 rounded-pill ${columnDotClass[column]}`}
              />
              {columnLabel[column]}
            </li>
          ))}
          <li className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-2 rotate-45 border border-ink-mute"
            />
            只有截止日
          </li>
        </ul>
      </div>
      <div
        ref={scroller}
        role="region"
        aria-label="时间线"
        className={`min-h-0 flex-1 overflow-auto rounded-panel border border-line ${preview ? "cursor-ew-resize select-none" : ""}`}
        style={style}
      >
        <div className="relative" style={{ width: listWidth + totalWidth }}>
          {/* 周末底色与今天的竖线，铺在所有行下面。 */}
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 bottom-0"
            style={{
              left: listWidth,
              width: totalWidth,
              backgroundImage: `repeating-linear-gradient(to right, transparent 0 ${5 * width}px, color-mix(in srgb, var(--color-raised) 45%, transparent) ${5 * width}px ${7 * width}px)`,
            }}
          >
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-info-ink/70"
              style={{ left: todayIndex * width + width / 2 - 1 }}
            />
          </div>
          {guide && (
            <div
              aria-hidden
              data-timeline-guide
              className="pointer-events-none absolute top-0 bottom-0 z-[5] border-l-2 border-dashed border-info-ink"
              style={{ left: listWidth + guide.x - 1 }}
            />
          )}
          <TimelineHeader
            start={start}
            days={days}
            width={width}
            scale={scale}
            today={today}
            marked={guide ? guide.day : null}
          />
          {groups.map((group) => {
            const isClosed = closed.has(group.key);
            return (
              <section key={group.key} aria-label={group.label}>
                <div className="flex" style={{ height: "var(--row)" }}>
                  <NavigationRow
                    layout="compound"
                    aria-expanded={!isClosed}
                    onClick={() =>
                      setClosed((current) => {
                        const next = new Set(current);
                        if (isClosed) next.delete(group.key);
                        else next.add(group.key);
                        return next;
                      })
                    }
                    className={`sticky left-0 z-10 flex-none shrink-0 items-center gap-1.5 border-r border-b border-line bg-sidebar px-2.5 text-ui-sm font-medium text-ink`}
                    style={{ width: listWidth }}
                  >
                    <ChevronDownIcon
                      className={`ui-icon-12 shrink-0 text-ink-mute transition-transform ${isClosed ? "-rotate-90" : ""}`}
                    />
                    <span className="min-w-0 truncate">{group.label}</span>
                    <span className="font-normal text-ink-mute tabular-nums">
                      {group.tasks.length}
                    </span>
                  </NavigationRow>
                  <div
                    className="shrink-0 border-b border-line bg-raised/30"
                    style={{ width: totalWidth }}
                  />
                </div>
                {!isClosed &&
                  group.tasks.map((task) => (
                    <TimelineRow
                      key={task.id}
                      task={
                        preview?.id === task.id ? { ...task, ...preview } : task
                      }
                      source={task}
                      draggingEdge={
                        preview?.id === task.id ? preview.edge : null
                      }
                      start={start}
                      width={width}
                      totalWidth={totalWidth}
                      today={today}
                      onOpen={openDetail}
                      onMenu={showMenu}
                      onEdgeDown={onEdgeDown}
                      onEdgeMove={onEdgeMove}
                      onEdgeUp={onEdgeUp}
                    />
                  ))}
              </section>
            );
          })}
          {!groups.length && (
            <p className="sticky left-0 px-4 py-8 text-ui-sm text-ink-faint">
              暂无任务
            </p>
          )}
        </div>
      </div>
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

function TimelineHeader({
  start,
  days,
  width,
  scale,
  today,
  marked,
}: {
  readonly start: DateKey;
  readonly days: number;
  readonly width: number;
  readonly scale: TimelineScale;
  readonly today: DateKey;
  /** 正在拖到的那一天。 */
  readonly marked: DateKey | null;
}) {
  const indexes = Array.from({ length: days }, (_, index) => index);
  return (
    <div
      className="sticky top-0 z-20 flex"
      style={{ height: "calc(var(--head) * 2)" }}
    >
      <div
        className="sticky left-0 z-10 flex shrink-0 items-end border-r border-b border-line bg-base px-2.5 pb-1.5 text-ui-sm text-ink-mute"
        style={{ width: listWidth }}
      >
        任务
      </div>
      <div
        className="relative shrink-0 border-b border-line bg-base text-ui-caption tabular-nums"
        style={{ width: days * width }}
      >
        {indexes
          .filter(
            (index) =>
              index === 0 || fromDateKey(addDays(start, index)).getDate() === 1,
          )
          .map((index) => {
            const date = fromDateKey(addDays(start, index));
            return (
              <span
                key={index}
                className="absolute top-0 flex items-center border-l border-line pl-1.5 font-medium whitespace-nowrap text-ink"
                style={{ left: index * width, height: "var(--head)" }}
              >
                {date.getFullYear()}年{date.getMonth() + 1}月
              </span>
            );
          })}
        {marked && (
          <span
            aria-hidden
            data-timeline-marked={marked}
            className="absolute z-[1] flex items-center justify-center rounded-control bg-info-ink px-1 font-semibold whitespace-nowrap text-foreground-inverse"
            style={{
              left: daysBetween(start, marked) * width + width / 2,
              top: "var(--head)",
              height: "calc(var(--head) - 4px)",
              transform: "translateX(-50%)",
              minWidth: width - 6,
            }}
          >
            {scale === "day"
              ? fromDateKey(marked).getDate()
              : `${fromDateKey(marked).getMonth() + 1}/${fromDateKey(marked).getDate()}`}
          </span>
        )}
        {indexes
          .filter((index) => scale === "day" || index % 7 === 0)
          .map((index) => {
            const day = addDays(start, index);
            const date = fromDateKey(day);
            const isToday = day === today;
            return (
              <span
                key={day}
                className={`absolute flex items-center whitespace-nowrap ${scale === "day" ? "justify-center" : "pl-1.5"} ${isToday && scale === "day" ? "rounded-control bg-info-ink font-semibold text-foreground-inverse" : index % 7 >= 5 ? "text-ink-faint" : "text-ink-mute"}`}
                style={{
                  left: index * width + (scale === "day" ? 3 : 0),
                  width: scale === "day" ? width - 6 : width * 7,
                  top: "var(--head)",
                  height: "calc(var(--head) - 4px)",
                }}
              >
                {scale === "day"
                  ? date.getDate()
                  : `${date.getMonth() + 1}/${date.getDate()}`}
              </span>
            );
          })}
      </div>
    </div>
  );
}

function TimelineRow({
  task,
  source,
  draggingEdge,
  start,
  width,
  totalWidth,
  today,
  onOpen,
  onMenu,
  onEdgeDown,
  onEdgeMove,
  onEdgeUp,
}: {
  /** 拖动中时是预览的日期。 */
  readonly task: BoardTask;
  /** 存着的任务（菜单、点击与拖动起点以它为准）。 */
  readonly source: BoardTask;
  /** 正在拖这一条的哪一侧。 */
  readonly draggingEdge: Edge | null;
  readonly start: DateKey;
  readonly width: number;
  readonly totalWidth: number;
  readonly today: DateKey;
  readonly onOpen: (task: BoardTask) => void;
  readonly onMenu: (event: MouseEvent, task: BoardTask) => void;
  readonly onEdgeDown: (
    event: PointerEvent<HTMLElement>,
    task: BoardTask,
    edge: Edge,
  ) => void;
  readonly onEdgeMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onEdgeUp: () => void;
}) {
  const isDone = task.column === "done";
  const isDragging = draggingEdge !== null;
  const mark = dueMark(task, today);
  const range = dateRangeText(task, today);
  const place = (dates: TaskDates) => {
    const begin = dates.startDate ?? dates.dueDate;
    return begin && dates.dueDate
      ? {
          left: daysBetween(start, begin) * width,
          span: (daysBetween(begin, dates.dueDate) + 1) * width,
        }
      : null;
  };
  const now = place(task);
  const before = place(source);
  const isRange = Boolean(task.startDate);
  const days =
    task.dueDate && task.startDate
      ? daysBetween(task.startDate, task.dueDate) + 1
      : 1;
  const handleState = (edge: Edge) =>
    draggingEdge === edge ? "active" : isDragging ? "hidden" : "hover";
  return (
    <div className="flex" style={{ height: "var(--row)" }}>
      <div
        className="sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-b border-line/60 bg-base pr-2 pl-3"
        style={{ width: listWidth }}
      >
        <span
          aria-hidden
          className={`size-2 shrink-0 rounded-pill ${columnDotClass[task.column]}`}
        />
        <NavigationRow
          layout="compound"
          onClick={() => onOpen(source)}
          onContextMenu={(event) => onMenu(event, source)}
          className={`hover:underline ${isDone ? "text-ink-mute line-through" : "text-ink"}`}
        >
          <span className="min-w-0 truncate text-ui-sm">{task.title}</span>
        </NavigationRow>
        <DueBadge task={task} today={today} isMarkOnly />
      </div>
      <div
        data-timeline-row={task.id}
        className="relative shrink-0 border-b border-line/60"
        style={{ width: totalWidth }}
        onContextMenu={(event) => onMenu(event, source)}
      >
        {/* 拖动中：原来的位置留一个虚线框。 */}
        {isDragging && before && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-control border border-dashed border-ink-faint"
            style={{
              left: before.left + 2,
              width: Math.max(before.span - 4, 6),
              height: "calc(var(--ui-font-size) + 6px)",
            }}
          />
        )}
        {now && (
          <div
            className="group absolute inset-y-0"
            style={{ left: now.left, width: now.span }}
          >
            {isRange ? (
              <NavigationRow
                layout="compound"
                data-timeline-bar={task.id}
                aria-label={`${task.title}，${range}`}
                {...hintTooltipProps(`${range}，拖两端改起止`)}
                onClick={() => onOpen(source)}
                className={`absolute inset-x-0.5 top-1/2 -translate-y-1/2 cursor-pointer rounded-control border transition-shadow ${columnBarClass[task.column]} ${mark?.kind === "overdue" ? "border-danger-ink" : ""} ${isDragging ? "ring-2 ring-info-ink" : ""} ${keyboardFocusClass}`}
                style={{ minHeight: "calc(var(--ui-font-size) + 6px)" }}
              />
            ) : (
              <NavigationRow
                layout="compound"
                data-timeline-bar={task.id}
                aria-label={`${task.title}，${range}`}
                {...hintTooltipProps(`${range} 截止，拖两侧拉成一段`)}
                onClick={() => onOpen(source)}
                className={`absolute top-1/2 left-1/2 min-h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-pointer border ${columnBarClass[task.column]} ${mark?.kind === "overdue" ? "border-danger-ink" : ""} ${isDragging ? "ring-2 ring-info-ink" : ""} ${keyboardFocusClass}`}
              />
            )}
            <EdgeHandle
              edge="start"
              side={{ left: -3 }}
              state={handleState("start")}
              grip={columnGripClass[task.column]}
              onDown={(event) => onEdgeDown(event, source, "start")}
              onMove={onEdgeMove}
              onUp={onEdgeUp}
            />
            <EdgeHandle
              edge="due"
              side={{ right: -3 }}
              state={handleState("due")}
              grip={columnGripClass[task.column]}
              onDown={(event) => onEdgeDown(event, source, "due")}
              onMove={onEdgeMove}
              onUp={onEdgeUp}
            />
          </div>
        )}
        {now && (
          <span
            aria-hidden
            data-timeline-label={task.id}
            className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-ui-caption whitespace-nowrap tabular-nums ${isDragging ? "rounded-control bg-info-bg px-1.5 py-0.5 font-medium text-info-ink" : "text-ink-mute"}`}
            style={{ left: now.left + now.span + 8 }}
          >
            {isDragging
              ? `${draggingEdge === "start" ? "开始" : "截止"} ${formatDay(
                  draggingEdge === "start"
                    ? (task.startDate ?? task.dueDate ?? "")
                    : (task.dueDate ?? ""),
                  today,
                )} · 共 ${days} 天`
              : range}
          </span>
        )}
      </div>
    </div>
  );
}

/** 日期条一端的拖动把手：条内侧一道同色系的细短线，悬停时淡入，拖动中的那一侧变蓝。 */
function EdgeHandle({
  edge,
  side,
  state,
  grip,
  onDown,
  onMove,
  onUp,
}: {
  readonly edge: Edge;
  readonly side: CSSProperties;
  readonly state: "hover" | "active" | "hidden";
  /** 把手线的颜色（随所在列）。 */
  readonly grip: string;
  readonly onDown: (event: PointerEvent<HTMLElement>) => void;
  readonly onMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onUp: () => void;
}) {
  return (
    <span
      data-edge={edge}
      aria-hidden
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onClick={(event) => event.stopPropagation()}
      className={`absolute inset-y-0 z-[2] flex w-3.5 cursor-ew-resize touch-none items-center ${edge === "start" ? "justify-end pr-0.5" : "justify-start pl-0.5"}`}
      style={side}
    >
      <span
        className={`w-0.5 rounded-pill transition-[opacity,height] duration-150 ${state === "active" ? "h-1/2 bg-info-ink opacity-100" : state === "hidden" ? `h-2/5 opacity-0 ${grip}` : `h-2/5 opacity-0 group-hover:opacity-100 ${grip}`}`}
      />
    </span>
  );
}
