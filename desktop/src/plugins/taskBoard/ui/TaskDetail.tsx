/**
 * 任务详情：新建和编辑是同一个视图。
 *
 * - 新建时还没有任务，点「创建」（或标题框回车）才落盘；取消、Esc 或关闭都放弃这次填写；
 * - 编辑时标题和备注离开输入框或关闭弹窗时保存，状态、项目和日期改了立即保存，「完成」保存并关闭；
 * - 新建时直接「关联会话」或「新建会话处理」，先按当前填写创建任务，之后就是编辑。
 */
import { useRef, useState } from "react";
import { useStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import {
  SegmentedControl,
  settingsTextareaClass,
} from "../../../shared/ui/SettingsPageParts.tsx";
import {
  ActionButton,
  keyboardFocusClass,
  Listbox,
} from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import {
  ArrowRightIcon,
  BotIcon,
  MessageCircleIcon,
  SparklesIcon,
  TrashIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import type { ProjectService } from "../../project/service.ts";
import {
  sameLink,
  taskColumns,
  type Board,
  type BoardTask,
  type TaskColumn,
  type TaskDraft,
  type TaskSessionLink,
} from "../board/state.ts";
import { linkStatus } from "../board/sessionStatus.ts";
import {
  isDateKey,
  normalizeDates,
  type DateKey,
  type TaskDates,
} from "../board/dates.ts";
import {
  columnLabel,
  errorText,
  useActivity,
  useProjects,
  useSendToAgent,
  useSessionTitle,
} from "./boardHooks.ts";
import { DueBadge } from "./DueBadge.tsx";
import { LinkStatusMark } from "./LinkStatusMark.tsx";
import { TaskFollowUpMark } from "./TaskFollowUpMark.tsx";
import type { TaskSupervisorActions } from "../types.ts";

const noProject = "";

/** 详情里每块内容的小标题，样式统一。 */
const fieldLabelClass = "text-ui-sm font-medium text-ink-soft";
const dateFieldClass = `${fieldSurfaceClass} min-h-8 px-2 text-ui-sm tabular-nums`;
const iconActionClass = `shrink-0 rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`;

export function TaskDetail({
  task,
  draft,
  today,
  board,
  project,
  dispatch,
  openSession,
  supervisor,
}: {
  /** 编辑的任务；新建时为空。 */
  readonly task: BoardTask | undefined;
  readonly draft: TaskDraft;
  readonly today: DateKey;
  readonly board: Board;
  readonly project: ProjectService;
  readonly dispatch: (taskId: string, workspacePath?: string) => Promise<void>;
  readonly openSession: (link: TaskSessionLink) => Promise<void>;
  readonly supervisor?: TaskSupervisorActions;
}) {
  const projects = useProjects(project);
  const lookup = useActivity(project);
  const sessionTitle = useSessionTitle(project);
  const followUp = useStore(board.store, (state) =>
    task ? state.followUps[task.id] : undefined,
  );
  const isSending = useStore(board.store, (state) =>
    task ? state.sending.includes(task.id) : false,
  );
  const [title, setTitle] = useState(task?.title ?? "");
  const [notes, setNotes] = useState(task?.notes ?? "");
  // 最近一次从任务同步来的值：任务被别处（如 Agent）改了、而你没动过输入框时跟着更新，
  // 保存时只写你改过的字段，不会用旧内容盖掉别处的修改。
  const [syncedTitle, setSyncedTitle] = useState(task?.title ?? "");
  const [syncedNotes, setSyncedNotes] = useState(task?.notes ?? "");
  if (task && task.title !== syncedTitle) {
    if (title === syncedTitle) setTitle(task.title);
    setSyncedTitle(task.title);
  }
  if (task && task.notes !== syncedNotes) {
    if (notes === syncedNotes) setNotes(task.notes);
    setSyncedNotes(task.notes);
  }
  const edits = () => ({
    ...(title !== syncedTitle ? { title } : {}),
    ...(notes !== syncedNotes ? { notes } : {}),
  });
  const [column, setColumn] = useState<TaskColumn>(
    task?.column ?? draft.column,
  );
  const [projectPath, setProjectPath] = useState(
    task
      ? task.project
      : draft.project === undefined
        ? projects.active
        : draft.project,
  );
  // 新建时日期先记在这里；编辑时改了立即保存，以任务上的为准。
  const [draftDates, setDraftDates] = useState<TaskDates>({
    startDate: null,
    dueDate: draft.dueDate ?? null,
  });
  // 先选了开始日、还没选截止日时记在这里：先按这一天截止保存，开始框里仍显示它。
  const [pendingStart, setPendingStart] = useState<DateKey | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const { menu, open: openMenu, dismiss } = useMenuController();
  const linkButton = useRef<HTMLButtonElement>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  /** 新建中的创建（只发一次）。 */
  const creating = useRef<Promise<BoardTask | undefined> | null>(null);
  const run = <T,>(promise: Promise<T>): Promise<T> => {
    setError("");
    return promise.catch((cause: unknown) => {
      setError(errorText(cause));
      throw cause;
    });
  };
  const sendToAgent = useSendToAgent({
    dispatch,
    projects,
    openMenu,
    onError: (promise) => void run(promise).catch(() => {}),
  });

  /** 拿到落了盘的任务：编辑时就是它；新建时有标题才创建。 */
  const ensureTask = (): Promise<BoardTask | undefined> => {
    if (task) return Promise.resolve(task);
    if (!title.trim()) return Promise.resolve(undefined);
    creating.current ??= run(
      board.create({
        title,
        notes,
        project: projectPath,
        column,
        ...draftDates,
      }),
    ).then((id) => {
      board.store.setState({ detail: id });
      return board.store.getState().tasks.find((item) => item.id === id);
    });
    return creating.current;
  };
  const save = () => {
    if (!task) return void ensureTask().catch(() => {});
    void run(board.change(task.id, edits())).catch(() => {});
  };
  /** 编辑时关闭即保存；新建时关闭是放弃（要创建就点「创建」）。 */
  const close = () => {
    if (task) save();
    board.store.setState({ detail: null });
  };
  const submit = () => {
    if (!title.trim()) return setError("请填写任务标题");
    void ensureTask()
      .then(() => board.store.setState({ detail: null }))
      .catch(() => {});
  };
  const withTask = (action: (current: BoardTask) => void) =>
    void ensureTask()
      .then((current) => {
        if (current) action(current);
        else setError("请填写任务标题");
      })
      .catch(() => {});

  /** 跳到会话：先存下标题和备注，打开后关掉详情。 */
  const jumpTo = (link: TaskSessionLink) => {
    if (task) save();
    void run(openSession(link))
      .then(() => board.store.setState({ detail: null }))
      .catch(() => {});
  };

  const projectOptions = [
    { value: noProject, label: "不挂项目" },
    ...Array.from(
      new Set([...projects.paths, ...(projectPath ? [projectPath] : [])]),
    ).map((path) => ({ value: path, label: projects.name(path) })),
  ];
  const sessions = [...(task?.sessions ?? [])].sort(
    (a, b) => b.linkedAt - a.linkedAt,
  );
  const currentColumn = task?.column ?? column;
  const currentProject = task ? task.project : projectPath;
  const dates: TaskDates = task ?? draftDates;
  const shownStart =
    dates.startDate ??
    (pendingStart && dates.dueDate === pendingStart ? pendingStart : null);
  /** 改日期：开始晚于截止时以刚改的一方为准（见 normalizeDates）。 */
  const changeDates = (next: TaskDates, keep: "start" | "due") => {
    const normalized = normalizeDates(next.startDate, next.dueDate, keep);
    if (task)
      void run(board.setDates(task.id, normalized, keep)).catch(() => {});
    else setDraftDates(normalized);
  };
  const dateValue = (value: string): DateKey | null =>
    isDateKey(value) ? value : null;

  /** 列出当前 Agent 的会话（任务挂了项目时只列这个项目的），选一个关联上。 */
  const showLinkMenu = async (current: BoardTask) => {
    const trigger = linkButton.current;
    if (!trigger) return;
    const paths = current.project ? [current.project] : projects.paths;
    await Promise.all(
      paths.map((path) =>
        project.sessions.preloadSessionList(path).catch(() => {}),
      ),
    );
    const { agentKey, sessionsByPath } = project.sessions.catalog.getState();
    if (!agentKey) return;
    const listed = Object.entries(sessionsByPath);
    const entries: ContextMenuEntry[] = paths.flatMap((path) =>
      (listed.find(([key]) => pathKey(key) === pathKey(path))?.[1] ?? [])
        .filter(
          (session) =>
            !current.sessions.some((link) =>
              sameLink(link, {
                workspacePath: path,
                agentKey,
                sessionId: session.id,
              }),
            ),
        )
        .map((session): ContextMenuEntry => ({
          id: `${path}\n${session.id}`,
          label: session.title || "未命名会话",
          description: paths.length > 1 ? projects.name(path) : undefined,
          isLabelSingleLine: true,
          onSelect: () =>
            void run(
              board.link(current.id, {
                workspacePath: path,
                agentKey,
                sessionId: session.id,
                title: session.title,
              }),
            ).catch(() => {}),
        })),
    );
    openMenu("link", "关联会话", entries, {
      trigger,
      side: "bottom",
      align: "end",
    });
  };

  return (
    <ModalShell label="任务详情" size="form" onDismiss={close}>
      <div className="flex min-h-0 flex-col">
        <header className="flex shrink-0 items-center gap-2 px-6 pt-5 pb-4">
          <h2 className="min-w-0 flex-1 truncate text-ui-lg font-semibold text-ink">
            {task ? "任务详情" : "新建任务"}
          </h2>
          {task && (
            <ConfirmIconAction
              label="删除任务"
              icon={<TrashIcon className="ui-icon-16" />}
              confirming={confirming}
              setConfirming={setConfirming}
              onConfirm={() => void run(board.remove(task.id)).catch(() => {})}
            />
          )}
          <IconButton
            iconSize="dialog"
            type="button"
            aria-label="关闭"
            onClick={close}
            className={`flex items-center justify-center rounded-pill text-ink-mute hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
          >
            <XIcon className="ui-icon-16" />
          </IconButton>
        </header>
        {/* 每块内容都是「小标题 + 内容」，左右边缘与页头、页脚对齐。 */}
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-6 pb-5">
          <label className="block">
            <span className={`mb-1.5 block ${fieldLabelClass}`}>标题</span>
            <textarea
              aria-label="任务标题"
              autoFocus={!task}
              placeholder="一句话说明要做什么"
              rows={1}
              value={title}
              onChange={(event) => {
                setTitle(event.currentTarget.value.replace(/[\r\n]+/g, " "));
                if (error) setError("");
              }}
              onBlur={() => {
                if (task) save();
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                // 编辑时回车即保存；新建时回车等于「创建」。
                if (task) event.currentTarget.blur();
                else submit();
              }}
              className={`${fieldSurfaceClass} block w-full resize-none [field-sizing:content] px-2.5 py-1.5 text-ui-base leading-snug font-medium`}
            />
          </label>
          {/* 状态和项目都是一个短控件，小标题放在左边排成一行。 */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <div className="flex items-center gap-2.5">
              <span className={fieldLabelClass}>状态</span>
              <SegmentedControl<TaskColumn>
                groupLabel="状态"
                value={currentColumn}
                options={taskColumns.map((value) => ({
                  value,
                  label: columnLabel[value],
                }))}
                onChange={(value) => {
                  setColumn(value);
                  if (task)
                    void run(board.move(task.id, value)).catch(() => {});
                }}
              />
            </div>
            <div className="flex min-w-0 items-center gap-2.5">
              <span className={fieldLabelClass}>项目</span>
              <Listbox
                label="项目"
                className="max-w-60 text-ui-sm"
                value={currentProject ?? noProject}
                options={projectOptions}
                onChange={(value) => {
                  setProjectPath(value || null);
                  if (task)
                    void run(
                      board.change(task.id, { project: value || null }),
                    ).catch(() => {});
                }}
              />
            </div>
          </div>
          {/* 日期：开始和截止并排，先选哪个都行；只有一天时只记截止日。 */}
          <div
            role="group"
            aria-label="日期"
            className="flex flex-wrap items-center gap-x-2 gap-y-2"
          >
            <span className={`mr-0.5 ${fieldLabelClass}`}>日期</span>
            <label className="flex items-center gap-1.5 text-ui-sm text-ink-mute">
              开始
              <input
                type="date"
                aria-label="开始日"
                value={shownStart ?? ""}
                onChange={(event) => {
                  const value = dateValue(event.currentTarget.value);
                  setPendingStart(value);
                  // 还没有截止日：先按开始这一天截止，选了截止日再连成一段。
                  if (value && !dates.dueDate)
                    changeDates({ startDate: null, dueDate: value }, "due");
                  else
                    changeDates(
                      { startDate: value, dueDate: dates.dueDate },
                      "start",
                    );
                }}
                className={dateFieldClass}
              />
            </label>
            <span aria-hidden className="text-ink-mute">
              →
            </span>
            <label className="flex items-center gap-1.5 text-ui-sm text-ink-mute">
              截止
              <input
                type="date"
                aria-label="截止日"
                value={dates.dueDate ?? ""}
                onChange={(event) => {
                  const value = dateValue(event.currentTarget.value);
                  if (!value) setPendingStart(null);
                  changeDates({ startDate: shownStart, dueDate: value }, "due");
                }}
                className={dateFieldClass}
              />
            </label>
            {dates.dueDate && (
              <IconButton
                iconSize="compact"
                type="button"
                aria-label="清除日期"
                {...hintTooltipProps("清除日期")}
                onClick={() => {
                  setPendingStart(null);
                  changeDates({ startDate: null, dueDate: null }, "due");
                }}
                className={iconActionClass}
              >
                <XIcon className="ui-icon-14" />
              </IconButton>
            )}
            <DueBadge
              task={{ column: currentColumn, ...dates }}
              today={today}
              isMarkOnly
            />
          </div>
          <label className="block">
            <span className={`mb-1.5 block ${fieldLabelClass}`}>备注</span>
            <textarea
              placeholder="补充说明"
              rows={5}
              value={notes}
              onChange={(event) => setNotes(event.currentTarget.value)}
              onBlur={() => {
                if (task) save();
              }}
              className={settingsTextareaClass}
            />
          </label>
          {supervisor && (
            <div className="flex min-h-7 items-center gap-2">
              <span className={fieldLabelClass}>跟进项</span>
              <div className="ml-auto flex items-center gap-2">
                {followUp && (
                  <TaskFollowUpMark
                    followUp={followUp}
                    onOpen={(id) => {
                      if (task) save();
                      supervisor.openFollowUp(id);
                    }}
                  />
                )}
                {!followUp?.isOpen && (
                  <ActionButton
                    tone="secondary"
                    size="compact"
                    type="button"
                    leadingIcon={<BotIcon className="ui-icon-14" />}
                    onClick={() =>
                      withTask((current) => {
                        // 备注刚改完还没离开输入框：先存再交，交出去的是看到的内容。
                        void run(board.change(current.id, edits()))
                          .then(() => run(supervisor.handOver(current.id)))
                          .catch(() => {});
                      })
                    }
                  >
                    交给 Supervisor
                  </ActionButton>
                )}
              </div>
            </div>
          )}
          <section aria-label="会话">
            <div className="mb-1.5 flex min-h-7 items-center gap-2">
              <span className={`flex items-center ${fieldLabelClass}`}>
                会话
                {sessions.length > 0 && (
                  <span className="ml-1.5 font-normal text-ink-mute tabular-nums">
                    {sessions.length}
                  </span>
                )}
              </span>
              <div className="ml-auto flex items-center gap-2">
                <ActionButton
                  ref={linkButton}
                  tone="secondary"
                  size="compact"
                  type="button"
                  aria-haspopup="menu"
                  onClick={() =>
                    withTask((current) => void showLinkMenu(current))
                  }
                >
                  关联会话
                </ActionButton>
                <ActionButton
                  ref={sendButton}
                  tone="secondary"
                  size="compact"
                  type="button"
                  disabled={isSending}
                  leadingIcon={<SparklesIcon className="ui-icon-14" />}
                  onClick={() =>
                    withTask((current) => {
                      // 备注刚改完还没离开输入框：先存再发，发出去的是看到的内容。
                      void run(board.change(current.id, edits()))
                        .then(() => sendToAgent(current, sendButton.current))
                        .catch(() => {});
                    })
                  }
                >
                  {isSending ? "正在发送…" : "新建会话处理"}
                </ActionButton>
              </div>
            </div>
            {sessions.length ? (
              <ul className="divide-y divide-line rounded-panel border border-line">
                {sessions.map((link) => (
                  <li
                    key={`${link.agentKey}:${link.workspacePath}:${link.sessionId}`}
                    className="group flex min-h-10 items-center gap-2.5 pr-2 pl-3"
                  >
                    <MessageCircleIcon className="ui-icon-16 shrink-0 text-ink-mute" />
                    <span className="min-w-0 flex-1 truncate text-ui-base text-ink">
                      {sessionTitle(link)}
                    </span>
                    <LinkStatusMark status={linkStatus(lookup(link))} />
                    <span
                      className="max-w-[40%] shrink-0 truncate text-ui-caption text-ink-mute"
                      {...hintTooltipProps(link.workspacePath)}
                    >
                      {projects.name(link.workspacePath)}
                    </span>
                    <IconButton
                      iconSize="compact"
                      type="button"
                      aria-label={`打开会话：${sessionTitle(link)}`}
                      {...hintTooltipProps("打开会话")}
                      onClick={() => jumpTo(link)}
                      className={`shrink-0 rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
                    >
                      <ArrowRightIcon className="ui-icon-14" />
                    </IconButton>
                    <IconButton
                      iconSize="compact"
                      type="button"
                      aria-label="取消关联"
                      {...hintTooltipProps("取消关联")}
                      onClick={() =>
                        task &&
                        void run(board.unlink(task.id, link)).catch(() => {})
                      }
                      className={`shrink-0 rounded-control text-ink-soft opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
                    >
                      <XIcon className="ui-icon-14" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-panel border border-dashed border-line px-3 py-4 text-center text-ui-sm text-ink-mute">
                暂无会话
              </p>
            )}
          </section>
        </div>
        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-6 py-3">
          {error && (
            <p role="alert" className="min-w-0 text-ui-sm text-danger-ink">
              {error}
            </p>
          )}
          {task ? (
            <ActionButton
              tone="primary"
              size="compact"
              type="button"
              className="ml-auto"
              onClick={close}
            >
              完成
            </ActionButton>
          ) : (
            <>
              <ActionButton
                tone="secondary"
                size="compact"
                type="button"
                className="ml-auto"
                onClick={close}
              >
                取消
              </ActionButton>
              <ActionButton
                tone="primary"
                size="compact"
                type="button"
                disabled={!title.trim()}
                onClick={submit}
              >
                创建
              </ActionButton>
            </>
          )}
        </footer>
      </div>
      {menu && (
        <ContextMenu
          entries={menu.entries}
          placement={menu.placement}
          label={menu.label}
          trigger={menu.trigger}
          closing={menu.closing}
          onDismiss={dismiss}
          variant="selection"
          search={
            menu.id === "link"
              ? {
                  label: "搜索会话",
                  emptyLabel: "没有可关联的会话",
                  noMatchesLabel: "没有匹配的会话",
                }
              : undefined
          }
        />
      )}
    </ModalShell>
  );
}
