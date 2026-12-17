/**
 * 任务看板的侧栏（按项目筛选）与工作区（看板 / 日历 / 时间线三种视图）。
 *
 * 卡片：加粗标题 + 至多两行备注 + 底部「日期 · 项目标签 · 会话状态」；悬停在右上角出「新建会话处理」与删除。
 * 列可收起成窄条，也可拖右缘调宽；卡片宽度在 220–440px 之间，列拉宽时一行多排几张卡片。
 * 拖动卡片换列或排序；键盘上聚焦卡片后 Alt+←/→ 换列、Alt+↑/↓ 排序，Enter 打开详情。
 */
import {
  Fragment,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { useStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { SidebarCreateButton } from "../../../shared/ui/SidebarCreateButton.tsx";
import { SidebarItemTitle } from "../../../shared/ui/SidebarItemTitle.tsx";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import {
  ActionButton,
  keyboardFocusClass,
} from "../../../shared/ui/controls.tsx";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGlyph,
  MessageCircleIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from "../../../shared/ui/icons.tsx";
import type { ProjectService } from "../../project/service.ts";
import {
  assistantWidthBounds,
  columnTasks,
  columnWidth,
  draftProject,
  matchesFilter,
  taskColumns,
  type Board,
  type BoardFilter,
  type BoardTask,
  type BoardViewMode,
  type TaskColumn,
  type TaskSessionLink,
} from "../board/state.ts";
import { AssistantPane } from "../assistant/AssistantPane.tsx";
import type { AssistantController } from "../assistant/session.ts";
import type { DateKey } from "../board/dates.ts";
import { taskStatus, type ActivityLookup } from "../board/sessionStatus.ts";
import {
  columnLabel,
  dateMenuEntries,
  errorText,
  latestSession,
  useActivity,
  useProjects,
  useSendToAgent,
  useToday,
} from "./boardHooks.ts";
import { CalendarView } from "./CalendarView.tsx";
import { DueBadge } from "./DueBadge.tsx";
import { TimelineView } from "./TimelineView.tsx";
import { LinkStatusMark } from "./LinkStatusMark.tsx";
import { TaskDetail } from "./TaskDetail.tsx";
import { TaskFollowUpMark } from "./TaskFollowUpMark.tsx";
import type { TaskFollowUp, TaskSupervisorActions } from "../types.ts";

type OpenSession = (
  link: Pick<TaskSessionLink, "workspacePath" | "agentKey" | "sessionId">,
) => Promise<void>;
type Dispatch = (taskId: string, workspacePath?: string) => Promise<void>;

const viewOptions: readonly { value: BoardViewMode; label: string }[] = [
  { value: "board", label: "看板" },
  { value: "calendar", label: "日历" },
  { value: "timeline", label: "时间线" },
];

const sameFilter = (a: BoardFilter, b: BoardFilter) =>
  a.kind === b.kind &&
  (a.kind !== "project" || (b.kind === "project" && a.path === b.path));

export function BoardSidebar({
  board,
  project,
}: {
  readonly board: Board;
  readonly project: ProjectService;
}) {
  const { tasks, filter } = useStore(board.store);
  const projects = useProjects(project);
  const open = tasks.filter((task) => task.column !== "done");
  const groups = useMemo(() => {
    const counts = new Map<string, { path: string; count: number }>();
    for (const task of tasks) {
      if (!task.project) continue;
      const key = pathKey(task.project);
      const entry = counts.get(key) ?? { path: task.project, count: 0 };
      if (task.column !== "done") entry.count += 1;
      counts.set(key, entry);
    }
    return [...counts.values()].sort((a, b) =>
      projects.name(a.path).localeCompare(projects.name(b.path), "zh-CN"),
    );
  }, [tasks, projects]);
  const unassigned = tasks.filter((task) => !task.project);
  const rows: { filter: BoardFilter; label: string; count: number }[] = [
    { filter: { kind: "all" }, label: "全部", count: open.length },
    ...(unassigned.length
      ? [
          {
            filter: { kind: "none" } as const,
            label: "不挂项目",
            count: unassigned.filter((task) => task.column !== "done").length,
          },
        ]
      : []),
  ];
  const [isProjectsOpen, setProjectsOpen] = useState(true);
  const row = (item: {
    filter: BoardFilter;
    label: string;
    count: number;
    hint?: string;
  }) => (
    <li
      key={item.filter.kind === "project" ? item.filter.path : item.filter.kind}
    >
      <NavigationRow
        aria-current={sameFilter(filter, item.filter) || undefined}
        onClick={() => board.store.setState({ filter: item.filter })}
      >
        {item.filter.kind === "project" && <FolderGlyph isExpanded={false} />}
        <SidebarItemTitle hint={item.hint}>{item.label}</SidebarItemTitle>
        {item.count > 0 && (
          <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
            {item.count}
          </span>
        )}
      </NavigationRow>
    </li>
  );
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-2"
      aria-label="任务筛选"
    >
      <SidebarCreateButton
        label="新建任务"
        Icon={PlusIcon}
        onClick={() =>
          board.store.setState({
            detail: {
              column: "todo",
              project: draftProject(filter),
            },
          })
        }
      />
      <nav aria-label="按项目筛选" className="min-h-0 overflow-y-auto">
        <ul>{rows.map(row)}</ul>
        {groups.length > 0 && (
          <section aria-label="项目" className="mt-3">
            {/* 「项目」与「全部」「不挂项目」同级，只隔开一点；各项目缩进在它下面。 */}
            <NavigationRow
              aria-expanded={isProjectsOpen}
              onClick={() => setProjectsOpen(!isProjectsOpen)}
            >
              <SidebarItemTitle>项目</SidebarItemTitle>
              {isProjectsOpen ? (
                <ChevronDownIcon className="ui-icon-14 shrink-0 text-ink-mute" />
              ) : (
                <ChevronRightIcon className="ui-icon-14 shrink-0 text-ink-mute" />
              )}
            </NavigationRow>
            <ul
              hidden={!isProjectsOpen}
              className="ml-2 border-l border-line pl-1.5"
            >
              {groups.map((group) =>
                row({
                  filter: { kind: "project", path: group.path },
                  label: projects.name(group.path),
                  count: group.count,
                  hint: group.path,
                }),
              )}
            </ul>
          </section>
        )}
      </nav>
    </section>
  );
}

interface DropTarget {
  readonly column: TaskColumn;
  /** 放在这张卡片之前；null 放到最下面。 */
  readonly before: string | null;
}

export function BoardWorkspace({
  board,
  project,
  dispatch,
  openSession,
  assistant: chat,
  supervisor: actions,
}: {
  readonly board: Board;
  readonly project: ProjectService;
  readonly dispatch: Dispatch;
  readonly openSession: OpenSession;
  readonly assistant?: AssistantController;
  readonly supervisor?: TaskSupervisorActions;
}) {
  const {
    tasks,
    filter,
    error,
    detail,
    sending,
    collapsed,
    widths,
    view,
    calendarMode,
    timelineScale,
    assistantOpen,
    assistantWidth,
    highlightedIds,
    followUps,
    hasSupervisor,
  } = useStore(board.store);
  // Supervisor 没打开时，它的对话和「交给 Supervisor」都不显示。
  const assistant = hasSupervisor ? chat : undefined;
  const supervisor = hasSupervisor ? actions : undefined;
  const projects = useProjects(project);
  const lookup = useActivity(project);
  const today = useToday();
  const [viewError, setViewError] = useState("");
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const visible = tasks.filter((task) => matchesFilter(task, filter));
  const title =
    filter.kind === "all"
      ? "全部任务"
      : filter.kind === "none"
        ? "不挂项目"
        : projects.name(filter.path);
  const run = (promise: Promise<unknown>) => {
    setViewError("");
    void promise.catch((cause: unknown) => setViewError(errorText(cause)));
  };
  const detailTask =
    typeof detail === "string"
      ? tasks.find((task) => task.id === detail)
      : undefined;
  const message = viewError || error;
  return (
    <div className="flex h-full min-h-0 w-full">
      <section
        aria-label="任务看板"
        className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      >
        <PageHeader
          className="shrink-0 px-6 pt-5 pb-4"
          title={title}
          count={
            visible.filter((task) => task.column !== "done").length || undefined
          }
          description={
            filter.kind === "project" ? (
              <span className="font-mono">{filter.path}</span>
            ) : undefined
          }
          actions={
            <div className="flex items-center gap-2">
              <SegmentedControl<BoardViewMode>
                groupLabel="视图"
                value={view}
                options={viewOptions}
                onChange={(next) => board.store.setState({ view: next })}
              />
              {assistant && (
                <ActionButton
                  tone={assistantOpen ? "primary" : "secondary"}
                  size="compact"
                  leadingIcon={<BotIcon className="ui-icon-14" />}
                  aria-pressed={assistantOpen}
                  onClick={() =>
                    board.store.setState({ assistantOpen: !assistantOpen })
                  }
                >
                  Supervisor
                </ActionButton>
              )}
            </div>
          }
        />
        {message && (
          <p
            role="alert"
            className="mx-6 mb-3 shrink-0 text-ui-sm text-danger-ink"
          >
            {message}
          </p>
        )}
        {view === "calendar" && (
          <CalendarView
            board={board}
            tasks={visible}
            today={today}
            mode={calendarMode}
            filter={filter}
            projects={projects}
            onError={run}
          />
        )}
        {view === "timeline" && (
          <TimelineView
            board={board}
            tasks={visible}
            today={today}
            scale={timelineScale}
            filter={filter}
            projects={projects}
            onError={run}
          />
        )}
        {view === "board" && (
          <div className="min-h-0 flex-1 overflow-x-auto px-6 pb-6">
            {/* 展开的列按各自宽度排开（可拖右缘调节），收起的列是窄条；多出来的宽度留在右侧，卡片不会被拉得过宽。 */}
            <div className="flex h-full gap-1">
              {taskColumns.map((column) => (
                <BoardColumn
                  key={column}
                  column={column}
                  width={widths[column] ?? columnWidth.default}
                  onWidthChange={(width) =>
                    board.store.setState(({ widths: current }) => {
                      const next = { ...current };
                      if (width === null) delete next[column];
                      else next[column] = width;
                      return { widths: next };
                    })
                  }
                  isCollapsed={collapsed.includes(column)}
                  onCollapsedChange={(isCollapsed) =>
                    board.store.setState(({ collapsed: current }) => ({
                      collapsed: taskColumns.filter((item) =>
                        item === column ? isCollapsed : current.includes(item),
                      ),
                    }))
                  }
                  tasks={columnTasks(visible, column)}
                  today={today}
                  board={board}
                  filter={filter}
                  lookup={lookup}
                  showProject={filter.kind === "all"}
                  projects={projects}
                  sending={sending}
                  highlightedIds={highlightedIds}
                  followUps={followUps}
                  supervisor={supervisor}
                  dispatch={dispatch}
                  dragging={dragging}
                  drop={drop?.column === column ? drop : null}
                  onDragState={setDragging}
                  onDropTarget={setDrop}
                  onError={run}
                  openSession={openSession}
                />
              ))}
            </div>
          </div>
        )}
        {(detailTask || (detail && typeof detail === "object")) && (
          <TaskDetail
            key="task-detail"
            task={detailTask}
            draft={
              detail && typeof detail === "object" ? detail : { column: "todo" }
            }
            today={today}
            board={board}
            project={project}
            dispatch={dispatch}
            supervisor={supervisor}
            openSession={openSession}
          />
        )}
      </section>
      {assistant && assistantOpen && (
        <AssistantPane
          board={board}
          assistant={assistant}
          project={project}
          width={assistantWidth ?? assistantWidthBounds.default}
          onWidthChange={(next) =>
            board.store.setState({ assistantWidth: next })
          }
          onClose={() => board.store.setState({ assistantOpen: false })}
        />
      )}
    </div>
  );
}

function BoardColumn({
  column,
  width,
  onWidthChange,
  isCollapsed,
  onCollapsedChange,
  tasks,
  today,
  board,
  filter,
  lookup,
  showProject,
  projects,
  sending,
  highlightedIds,
  followUps,
  supervisor,
  dispatch,
  dragging,
  drop,
  onDragState,
  onDropTarget,
  onError,
  openSession,
}: {
  readonly column: TaskColumn;
  readonly width: number;
  /** 调好的宽度；null 恢复默认。 */
  readonly onWidthChange: (width: number | null) => void;
  readonly isCollapsed: boolean;
  readonly onCollapsedChange: (isCollapsed: boolean) => void;
  readonly tasks: readonly BoardTask[];
  readonly today: DateKey;
  readonly board: Board;
  readonly filter: BoardFilter;
  readonly lookup: ActivityLookup;
  readonly showProject: boolean;
  readonly projects: ReturnType<typeof useProjects>;
  readonly sending: readonly string[];
  readonly highlightedIds: readonly string[];
  readonly followUps: Readonly<Record<string, TaskFollowUp>>;
  readonly supervisor: TaskSupervisorActions | undefined;
  readonly dispatch: Dispatch;
  readonly dragging: string | null;
  readonly drop: DropTarget | null;
  readonly onDragState: (id: string | null) => void;
  readonly onDropTarget: (target: DropTarget | null) => void;
  readonly onError: (promise: Promise<unknown>) => void;
  readonly openSession: OpenSession;
}) {
  const list = useRef<HTMLOListElement>(null);
  const pane = useRef<HTMLElement>(null);
  const label = columnLabel[column];
  /** 指针位置落在哪张卡片之前（按卡片中线判断）。 */
  /**
   * 指针落在哪张卡片之前：卡片按阅读顺序（先行后列）排。
   * 一行只有一张卡片时按卡片的上下中线判断，一行多张时按左右中线判断。
   */
  const targetAt = (clientX: number, clientY: number): DropTarget => {
    const listWidth = list.current?.clientWidth ?? 0;
    const cards = [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-task-card]") ??
        []),
    ];
    const next = cards.find((card) => {
      const bounds = card.getBoundingClientRect();
      if (clientY < bounds.top) return true;
      if (clientY > bounds.bottom) return false;
      return bounds.width > listWidth / 2
        ? clientY < bounds.top + bounds.height / 2
        : clientX < bounds.left + bounds.width / 2;
    });
    return { column, before: next?.dataset.taskCard ?? null };
  };
  const onDragOver = (event: DragEvent) => {
    if (!dragging) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const target = targetAt(event.clientX, event.clientY);
    if (drop?.before !== target.before) onDropTarget(target);
  };
  const onDrop = (event: DragEvent) => {
    if (!dragging) return;
    event.preventDefault();
    // 收起的列没有卡片可对位，放到这列最下面。
    const target = isCollapsed
      ? { column, before: null }
      : targetAt(event.clientX, event.clientY);
    onDropTarget(null);
    onDragState(null);
    onError(board.move(dragging, column, target.before));
  };
  // 落点占一个卡片位：单列时是一条空槽，多列网格里是一个空格子。
  const indicator = (
    <li
      aria-hidden
      className="pointer-events-none min-h-10 rounded-popover border-2 border-dashed border-accent-ink/60"
    />
  );
  const dropProps = {
    onDragOver: (event: DragEvent) => {
      if (!dragging) return;
      if (!isCollapsed) return onDragOver(event);
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (drop?.column !== column) onDropTarget({ column, before: null });
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        onDropTarget(null);
    },
    onDrop,
  };
  if (isCollapsed)
    return (
      <section
        aria-label={label}
        className={`mr-2 flex w-10 shrink-0 flex-col rounded-panel bg-surface-subtle transition-shadow ${drop ? "ring-2 ring-accent-ink ring-inset" : ""}`}
        {...dropProps}
      >
        <NavigationRow
          layout="compound"
          aria-expanded={false}
          aria-label={`展开${label}，${tasks.length} 项`}
          {...hintTooltipProps(`展开${label}`)}
          onClick={() => onCollapsedChange(false)}
          className="cursor-pointer flex-col items-center gap-2 rounded-panel pt-2.5 pb-3 hover:bg-surface-hover"
        >
          <ChevronRightIcon className="ui-icon-14 shrink-0 text-ink-mute" />
          <span className="text-ui-sm font-medium text-ink [writing-mode:vertical-rl]">
            {label}
          </span>
          <span className="text-ui-sm text-ink-mute tabular-nums">
            {tasks.length}
          </span>
        </NavigationRow>
      </section>
    );
  return (
    <>
      <section
        ref={pane}
        aria-label={label}
        style={{ width }}
        className="flex min-h-0 shrink-0 flex-col rounded-panel bg-surface-subtle"
        {...dropProps}
      >
        <header className="flex shrink-0 items-center gap-1 pt-2 pr-2 pb-1 pl-1">
          <IconButton
            iconSize="compact"
            type="button"
            aria-expanded
            aria-label={`收起${label}`}
            {...hintTooltipProps("收起")}
            onClick={() => onCollapsedChange(true)}
            className={`rounded-control text-ink-mute hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
          >
            <ChevronRightIcon className="ui-icon-14 rotate-180" />
          </IconButton>
          <h2 className="text-ui-sm font-medium text-ink">{label}</h2>
          <span className="ml-1 text-ui-sm text-ink-mute tabular-nums">
            {tasks.length}
          </span>
          <IconButton
            iconSize="compact"
            type="button"
            aria-label={`在${label}中新建任务`}
            {...hintTooltipProps("新建任务")}
            onClick={() =>
              board.store.setState({
                detail: {
                  column,
                  project: draftProject(filter),
                },
              })
            }
            className={`ml-auto rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
          >
            <PlusIcon className="ui-icon-14" />
          </IconButton>
        </header>
        <ol
          ref={list}
          className="grid min-h-16 flex-1 auto-rows-max content-start items-start gap-2 overflow-y-auto px-2 pt-1 pb-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr))]"
        >
          {tasks.map((task) => (
            <Fragment key={task.id}>
              {drop?.before === task.id && dragging !== task.id && indicator}
              <TaskCard
                task={task}
                today={today}
                board={board}
                lookup={lookup}
                projects={projects}
                showProject={showProject}
                isSending={sending.includes(task.id)}
                isHighlighted={highlightedIds.includes(task.id)}
                followUp={followUps[task.id]}
                supervisor={supervisor}
                dispatch={dispatch}
                isDragging={dragging === task.id}
                onDragState={onDragState}
                onError={onError}
                openSession={openSession}
              />
            </Fragment>
          ))}
          {drop?.before === null && dragging && indicator}
          {!tasks.length && !dragging && (
            <li className="px-1 py-2 text-center text-ui-sm text-ink-faint">
              暂无
            </li>
          )}
        </ol>
      </section>
      <ColumnResizer
        label={`调整${label}列宽`}
        hint="拖动调整列宽，双击恢复默认"
        defaultWidthPx={columnWidth.default}
        minPx={columnWidth.min}
        maxPx={columnWidth.max}
        growDirection="end"
        paneRef={pane}
        readWidth={() => pane.current?.getBoundingClientRect().width ?? width}
        onPreviewWidth={(next) => {
          if (pane.current) pane.current.style.width = `${next}px`;
        }}
        onCommitWidth={(next) => onWidthChange(Math.round(next))}
        onReset={() => onWidthChange(null)}
      />
    </>
  );
}

function TaskCard({
  task,
  today,
  board,
  lookup,
  projects,
  showProject,
  isSending,
  isHighlighted,
  followUp,
  supervisor,
  dispatch,
  isDragging,
  onDragState,
  onError,
  openSession,
}: {
  readonly task: BoardTask;
  readonly today: DateKey;
  readonly board: Board;
  readonly lookup: ActivityLookup;
  readonly projects: ReturnType<typeof useProjects>;
  readonly showProject: boolean;
  readonly isSending: boolean;
  readonly isHighlighted: boolean;
  readonly followUp: TaskFollowUp | undefined;
  readonly supervisor: TaskSupervisorActions | undefined;
  readonly dispatch: Dispatch;
  readonly isDragging: boolean;
  readonly onDragState: (id: string | null) => void;
  readonly onError: (promise: Promise<unknown>) => void;
  readonly openSession: OpenSession;
}) {
  const [confirming, setConfirming] = useState(false);
  const { menu, open: openMenu, dismiss } = useMenuController();
  const sendButton = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLLIElement>(null);
  const status = isSending ? "running" : taskStatus(task, lookup);
  const sendToAgent = useSendToAgent({ dispatch, projects, openMenu, onError });
  const session = latestSession(task);
  const isDone = task.column === "done";
  const note = task.notes.trim();
  const openDetail = () => board.store.setState({ detail: task.id });
  const startDispatch = () =>
    sendToAgent(task, sendButton.current ?? card.current);
  const handOver = () => {
    if (followUp?.isOpen) supervisor?.openFollowUp(followUp.id);
    else if (supervisor) onError(supervisor.handOver(task.id));
  };
  const moveTo = (column: TaskColumn) => onError(board.move(task.id, column));
  const menuEntries: ContextMenuEntry[] = [
    { id: "open", label: "打开详情", onSelect: openDetail },
    ...(supervisor
      ? [
          {
            id: "hand-over",
            label: followUp?.isOpen ? "打开跟进项" : "交给 Supervisor",
            icon: <BotIcon className="ui-icon-16" />,
            onSelect: handOver,
          },
        ]
      : []),
    {
      id: "dispatch",
      label: "新建会话处理",
      icon: <SparklesIcon className="ui-icon-16" />,
      onSelect: startDispatch,
    },
    ...(session
      ? [
          {
            id: "session",
            label: "打开会话",
            icon: <MessageCircleIcon className="ui-icon-16" />,
            onSelect: () => onError(openSession(session)),
          },
        ]
      : []),
    {
      id: "dates",
      label: "日期",
      children: dateMenuEntries(task, board, today, onError),
    },
    { type: "separator" },
    ...taskColumns
      .filter((column) => column !== task.column)
      .map((column) => ({
        id: `move-${column}`,
        label: `移到${columnLabel[column]}`,
        onSelect: () => moveTo(column),
      })),
    { type: "separator" },
    {
      id: "delete",
      label: "删除",
      icon: <TrashIcon className="ui-icon-16" />,
      danger: true,
      onSelect: () => setConfirming(true),
    },
  ];
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.altKey) return;
    const index = taskColumns.indexOf(task.column);
    if (event.key === "ArrowLeft" && index > 0) moveTo(taskColumns[index - 1]!);
    else if (event.key === "ArrowRight" && index < taskColumns.length - 1)
      moveTo(taskColumns[index + 1]!);
    else if (event.key === "ArrowUp") onError(board.shift(task.id, -1));
    else if (event.key === "ArrowDown") onError(board.shift(task.id, 1));
    else return;
    event.preventDefault();
  };
  return (
    <>
      <li
        ref={card}
        data-task-card={task.id}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", task.title);
          onDragState(task.id);
        }}
        onDragEnd={() => onDragState(null)}
        onClick={openDetail}
        onContextMenu={(event) => {
          event.preventDefault();
          openMenu(task.id, `${task.title} 的操作`, menuEntries, {
            x: event.clientX,
            y: event.clientY,
            side: "bottom",
          });
        }}
        className={`group relative flex cursor-pointer flex-col gap-1 rounded-popover border bg-surface px-3 py-2.5 transition-[border-color,box-shadow,opacity] ${isHighlighted ? "border-focus-ring ring-1 ring-focus-ring/40" : "border-line hover:border-line-strong"} ${isDragging ? "opacity-40" : ""}`}
      >
        <div className="flex items-start">
          <NavigationRow
            layout="compound"
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
            onKeyDown={onKeyDown}
            onClick={(event) => {
              event.stopPropagation();
              openDetail();
            }}
            className={`text-ui-base leading-snug font-semibold [overflow-wrap:anywhere] line-clamp-3 ${isDone ? "text-ink-mute" : "text-ink"}`}
          >
            {task.title}
          </NavigationRow>
          <div
            className={`absolute top-1.5 right-1.5 flex items-center rounded-control bg-surface ${confirming ? "" : "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"}`}
          >
            {!confirming && supervisor && !isDone && !followUp?.isOpen && (
              <IconButton
                iconSize="compact"
                type="button"
                aria-label="交给 Supervisor"
                {...hintTooltipProps("交给 Supervisor")}
                onClick={(event) => {
                  event.stopPropagation();
                  handOver();
                }}
                className={`rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
              >
                <BotIcon className="ui-icon-14" />
              </IconButton>
            )}
            {!confirming && (
              <IconButton
                ref={sendButton}
                iconSize="compact"
                type="button"
                disabled={isSending}
                aria-label="新建会话处理"
                {...hintTooltipProps("新建会话处理")}
                onClick={(event) => {
                  event.stopPropagation();
                  startDispatch();
                }}
                className={`rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
              >
                <SparklesIcon className="ui-icon-14" />
              </IconButton>
            )}
            <ConfirmIconAction
              label="删除任务"
              icon={<TrashIcon className="ui-icon-14" />}
              confirming={confirming}
              setConfirming={setConfirming}
              onConfirm={() => onError(board.remove(task.id))}
            />
          </div>
        </div>
        {note && (
          <p className="mt-0.5 ml-0.5 line-clamp-2 border-l-2 border-line pl-2 text-ui-sm leading-snug whitespace-pre-line text-ink-mute [overflow-wrap:anywhere]">
            {note}
          </p>
        )}
        {(showProject && task.project) ||
        task.dueDate ||
        session ||
        followUp ||
        isSending ? (
          <div className="mt-1.5 flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <DueBadge task={task} today={today} />
            {showProject && task.project && (
              <span
                className="inline-flex min-w-0 items-center gap-1 rounded-control bg-surface-hover px-1.5 py-0.5 text-ui-caption text-ink-soft"
                {...hintTooltipProps(task.project)}
              >
                <FolderGlyph
                  isExpanded={false}
                  className="ui-icon-12 shrink-0 text-ink-mute"
                />
                <span className="min-w-0 truncate">
                  {projects.name(task.project)}
                </span>
              </span>
            )}
            {followUp && supervisor && (
              <span className="-ml-2">
                <TaskFollowUpMark
                  followUp={followUp}
                  onOpen={supervisor.openFollowUp}
                />
              </span>
            )}
            {isSending && !session && (
              <span className="ml-auto">
                <LinkStatusMark status="running" />
              </span>
            )}
            {session && (
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <LinkStatusMark status={status} />
                <ActionButton
                  tone="ghost"
                  size="compact"
                  aria-label={`打开会话${task.sessions.length > 1 ? `（共 ${task.sessions.length} 个）` : ""}`}
                  {...hintTooltipProps("打开会话")}
                  leadingIcon={<MessageCircleIcon className="ui-icon-14" />}
                  onClick={(event) => {
                    event.stopPropagation();
                    onError(openSession(session));
                  }}
                >
                  {task.sessions.length > 1 ? task.sessions.length : null}
                </ActionButton>
              </div>
            )}
          </div>
        ) : null}
      </li>
      {/* 菜单渲染在卡片外：门户里的点击仍会冒泡到 React 父级，放在卡片里会顺带打开详情。 */}
      {menu && (
        <ContextMenu
          entries={menu.entries}
          placement={menu.placement}
          label={menu.label}
          trigger={menu.trigger}
          closing={menu.closing}
          onDismiss={dismiss}
          variant={menu.id === "send-project" ? "selection" : "menu"}
        />
      )}
    </>
  );
}
