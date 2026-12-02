/**
 * 任务详情：新建和编辑是同一个视图。
 *
 * - 新建时还没有任务，填了标题（回车、离开标题框或关闭弹窗）才创建，之后就是编辑；
 * - 标题和备注离开输入框或关闭弹窗时保存；状态和项目改了立即保存；
 * - 新建时直接「关联会话」或「交给 Agent」，先按当前填写创建任务。
 */
import { useRef, useState } from "react";
import { useStore } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { composerFieldClass } from "../../../shared/ui/inputStyles.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import {
  SegmentedControl,
  SettingRow,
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
  columnLabel,
  errorText,
  useActivity,
  useProjects,
  useSendToAgent,
  useSessionTitle,
} from "./boardHooks.ts";
import { LinkStatusMark } from "./LinkStatusMark.tsx";

const noProject = "";

export function TaskDetail({
  task,
  draft,
  board,
  project,
  dispatch,
  openSession,
}: {
  /** 编辑的任务；新建时为空。 */
  readonly task: BoardTask | undefined;
  readonly draft: TaskDraft;
  readonly board: Board;
  readonly project: ProjectService;
  readonly dispatch: (taskId: string, workspacePath?: string) => Promise<void>;
  readonly openSession: (link: TaskSessionLink) => Promise<void>;
}) {
  const projects = useProjects(project);
  const lookup = useActivity(project);
  const sessionTitle = useSessionTitle(project);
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
      board.create({ title, notes, project: projectPath, column }),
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
  const close = () => {
    save();
    board.store.setState({ detail: null });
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
    save();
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
        <header className="flex shrink-0 items-start gap-2 px-6 pt-5 pb-3">
          <textarea
            aria-label="任务标题"
            placeholder="任务标题"
            rows={1}
            value={title}
            onChange={(event) =>
              setTitle(event.currentTarget.value.replace(/\r?\n/g, " "))
            }
            onBlur={save}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            className={`${composerFieldClass} flex-1 resize-none [field-sizing:content] rounded-control px-1 py-0.5 text-ui-lg font-semibold hover:bg-surface-hover`}
          />
          <div className="flex shrink-0 items-center gap-1 pt-0.5">
            {task && (
              <ConfirmIconAction
                label="删除任务"
                icon={<TrashIcon className="ui-icon-16" />}
                confirming={confirming}
                setConfirming={setConfirming}
                onConfirm={() =>
                  void run(board.remove(task.id)).catch(() => {})
                }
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
          </div>
        </header>
        <div className="min-h-0 overflow-y-auto px-5 pb-5 [scrollbar-gutter:stable]">
          <div className="divide-y divide-line rounded-panel border border-line">
            <SettingRow density="compact" label="状态">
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
            </SettingRow>
            <SettingRow density="compact" label="项目">
              <Listbox
                label="项目"
                appearance="quiet"
                className="max-w-full py-1 text-ui-sm"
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
            </SettingRow>
          </div>
          <label className="mt-5 block">
            <span className="mb-2 block px-1 text-ui-base font-semibold text-ink">
              备注
            </span>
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
          <section aria-label="会话" className="mt-5">
            <div className="mb-2 flex items-center gap-2 px-1">
              <h2 className="text-ui-base font-semibold text-ink">会话</h2>
              {sessions.length > 0 && (
                <span className="text-ui-sm text-ink-mute tabular-nums">
                  {sessions.length}
                </span>
              )}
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
                  tone="primary"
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
                  {isSending ? "正在发送…" : "交给 Agent"}
                </ActionButton>
              </div>
            </div>
            {sessions.length ? (
              <ul className="divide-y divide-line rounded-panel border border-line">
                {sessions.map((link) => (
                  <li
                    key={`${link.agentKey}:${link.workspacePath}:${link.sessionId}`}
                    className="group flex items-center gap-1 pr-2"
                  >
                    <NavigationRow
                      layout="launcher"
                      onClick={() => jumpTo(link)}
                      className="min-h-10 flex-1 gap-2.5 px-3 py-0"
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
                    </NavigationRow>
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
          {error && (
            <p role="alert" className="mt-3 px-1 text-ui-sm text-danger-ink">
              {error}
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
