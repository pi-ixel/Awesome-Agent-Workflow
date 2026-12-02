/**
 * 任务看板的侧栏（按项目筛选）与工作区（三列看板）。
 *
 * 卡片：标题 + 备注首行 + 底部「项目 · 会话状态」；悬停在右上角出「交给 Agent」与删除。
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
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import {
  MessageCircleIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from "../../../shared/ui/icons.tsx";
import type { ProjectService } from "../../project/service.ts";
import {
  columnTasks,
  draftProject,
  matchesFilter,
  taskColumns,
  type Board,
  type BoardFilter,
  type BoardTask,
  type TaskColumn,
  type TaskSessionLink,
} from "../board/state.ts";
import { taskStatus, type ActivityLookup } from "../board/sessionStatus.ts";
import {
  columnLabel,
  errorText,
  latestSession,
  useActivity,
  useProjects,
  useSendToAgent,
} from "./boardHooks.ts";
import { LinkStatusMark } from "./LinkStatusMark.tsx";
import { TaskDetail } from "./TaskDetail.tsx";

type OpenSession = (
  link: Pick<TaskSessionLink, "workspacePath" | "agentKey" | "sessionId">,
) => Promise<void>;
type Dispatch = (taskId: string, workspacePath?: string) => Promise<void>;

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
          <>
            <h2 className="mt-3 px-2 pb-1 text-ui-caption text-ink-mute">
              项目
            </h2>
            <ul>
              {groups.map((group) =>
                row({
                  filter: { kind: "project", path: group.path },
                  label: projects.name(group.path),
                  count: group.count,
                  hint: group.path,
                }),
              )}
            </ul>
          </>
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
}: {
  readonly board: Board;
  readonly project: ProjectService;
  readonly dispatch: Dispatch;
  readonly openSession: OpenSession;
}) {
  const { tasks, filter, error, detail, sending } = useStore(board.store);
  const projects = useProjects(project);
  const lookup = useActivity(project);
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
    <section
      aria-label="任务看板"
      className="flex h-full min-h-0 w-full flex-col"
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
      />
      {message && (
        <p
          role="alert"
          className="mx-6 mb-3 shrink-0 text-ui-sm text-danger-ink"
        >
          {message}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-x-auto px-6 pb-6">
        <div className="grid h-full min-w-[720px] grid-cols-3 gap-3">
          {taskColumns.map((column) => (
            <BoardColumn
              key={column}
              column={column}
              tasks={columnTasks(visible, column)}
              board={board}
              filter={filter}
              lookup={lookup}
              showProject={filter.kind === "all"}
              projects={projects}
              sending={sending}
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
      {(detailTask || (detail && typeof detail === "object")) && (
        <TaskDetail
          key="task-detail"
          task={detailTask}
          draft={
            detail && typeof detail === "object" ? detail : { column: "todo" }
          }
          board={board}
          project={project}
          dispatch={dispatch}
          openSession={openSession}
        />
      )}
    </section>
  );
}

function BoardColumn({
  column,
  tasks,
  board,
  filter,
  lookup,
  showProject,
  projects,
  sending,
  dispatch,
  dragging,
  drop,
  onDragState,
  onDropTarget,
  onError,
  openSession,
}: {
  readonly column: TaskColumn;
  readonly tasks: readonly BoardTask[];
  readonly board: Board;
  readonly filter: BoardFilter;
  readonly lookup: ActivityLookup;
  readonly showProject: boolean;
  readonly projects: ReturnType<typeof useProjects>;
  readonly sending: readonly string[];
  readonly dispatch: Dispatch;
  readonly dragging: string | null;
  readonly drop: DropTarget | null;
  readonly onDragState: (id: string | null) => void;
  readonly onDropTarget: (target: DropTarget | null) => void;
  readonly onError: (promise: Promise<unknown>) => void;
  readonly openSession: OpenSession;
}) {
  const list = useRef<HTMLOListElement>(null);
  const label = columnLabel[column];
  /** 指针位置落在哪张卡片之前（按卡片中线判断）。 */
  const targetAt = (clientY: number): DropTarget => {
    const cards = [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-task-card]") ??
        []),
    ];
    const next = cards.find((card) => {
      const bounds = card.getBoundingClientRect();
      return clientY < bounds.top + bounds.height / 2;
    });
    return { column, before: next?.dataset.taskCard ?? null };
  };
  const onDragOver = (event: DragEvent) => {
    if (!dragging) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const target = targetAt(event.clientY);
    if (drop?.before !== target.before) onDropTarget(target);
  };
  const onDrop = (event: DragEvent) => {
    if (!dragging) return;
    event.preventDefault();
    const target = targetAt(event.clientY);
    onDropTarget(null);
    onDragState(null);
    onError(board.move(dragging, column, target.before));
  };
  const indicator = (
    <li
      aria-hidden
      className="pointer-events-none -my-1 h-0.5 rounded-pill bg-accent-ink"
    />
  );
  return (
    <section
      aria-label={label}
      className="flex min-h-0 flex-col rounded-panel bg-surface-subtle"
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          onDropTarget(null);
      }}
      onDrop={onDrop}
    >
      <header className="flex shrink-0 items-center gap-2 pt-2 pr-2 pb-1 pl-3">
        <h2 className="text-ui-sm font-medium text-ink">{label}</h2>
        <span className="text-ui-sm text-ink-mute tabular-nums">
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
        className="flex min-h-16 flex-1 flex-col gap-2 overflow-y-auto px-2 pt-1 pb-3"
      >
        {tasks.map((task) => (
          <Fragment key={task.id}>
            {drop?.before === task.id && dragging !== task.id && indicator}
            <TaskCard
              task={task}
              board={board}
              lookup={lookup}
              projects={projects}
              showProject={showProject}
              isSending={sending.includes(task.id)}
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
  );
}

function TaskCard({
  task,
  board,
  lookup,
  projects,
  showProject,
  isSending,
  dispatch,
  isDragging,
  onDragState,
  onError,
  openSession,
}: {
  readonly task: BoardTask;
  readonly board: Board;
  readonly lookup: ActivityLookup;
  readonly projects: ReturnType<typeof useProjects>;
  readonly showProject: boolean;
  readonly isSending: boolean;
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
  const note = task.notes.trim().split(/\r?\n/, 1)[0];
  const openDetail = () => board.store.setState({ detail: task.id });
  const startDispatch = () =>
    sendToAgent(task, sendButton.current ?? card.current);
  const moveTo = (column: TaskColumn) => onError(board.move(task.id, column));
  const menuEntries: ContextMenuEntry[] = [
    { id: "open", label: "打开详情", onSelect: openDetail },
    {
      id: "dispatch",
      label: "交给 Agent",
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
        className={`group relative flex cursor-pointer flex-col gap-1.5 rounded-popover border border-line bg-surface px-3 py-2.5 transition-[border-color,opacity] hover:border-line-strong ${isDragging ? "opacity-40" : ""}`}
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
            className={`text-ui-base leading-snug [overflow-wrap:anywhere] line-clamp-3 ${isDone ? "text-ink-mute" : "text-ink"}`}
          >
            {task.title}
          </NavigationRow>
          <div
            className={`absolute top-1.5 right-1.5 flex items-center rounded-control bg-surface ${confirming ? "" : "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"}`}
          >
            {!confirming && (
              <IconButton
                ref={sendButton}
                iconSize="compact"
                type="button"
                disabled={isSending}
                aria-label="交给 Agent"
                {...hintTooltipProps("交给 Agent")}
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
        {note && <p className="truncate text-ui-sm text-ink-mute">{note}</p>}
        {(showProject && task.project) || session || isSending ? (
          <div className="flex min-h-5 items-center gap-2">
            {showProject && task.project && (
              <span
                className="min-w-0 truncate text-ui-caption text-ink-mute"
                {...hintTooltipProps(task.project)}
              >
                {projects.name(task.project)}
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
