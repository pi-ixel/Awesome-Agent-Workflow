/**
 * Supervisor 的对话，显示在看板右侧抽屉和 Supervisor 页面（Layer 3 薄壳 UI）。
 *
 * - 支持自定义快捷指令（新增/编辑日报、周报等提示词，或恢复默认）；
 * - 支持在抽屉内勾选指定任务范围（如排除不进日报的杂事），空态与对话中均可随时调整；
 * - 统一 bg-base 底色、单一顶栏与 EmbeddedSessionView 同款输入框，支持单轮批次撤销。
 */
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ActionButton,
  Checkbox,
  Spinner,
} from "../../../shared/ui/controls.tsx";
import {
  composerFieldClass,
  settingsInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  BotIcon,
  ListFilterIcon,
  MessageCirclePlusIcon,
  PanelRightCloseIcon,
  PencilIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  TrashIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import type { ProjectService } from "../../project/service.ts";
import {
  assistantWidthBounds,
  columnTasks,
  type Board,
  type BoardTask,
  type TaskColumn,
} from "../board/state.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { columnLabel, useProjects } from "../ui/boardHooks.ts";
import type { AssistantController, AssistantQuickAction } from "./session.ts";

const pickerColumnOrder: readonly TaskColumn[] = ["doing", "todo", "done"];
const composerHeightBounds = { default: 84, min: 60, max: 360 } as const;

type PickerTab =
  | { readonly kind: "all" }
  | { readonly kind: "selected" }
  | { readonly kind: "none" }
  | { readonly kind: "project"; readonly path: string };

const samePickerTab = (a: PickerTab, b: PickerTab) =>
  a.kind === b.kind &&
  (a.kind !== "project" ||
    (b.kind === "project" && pathKey(a.path) === pathKey(b.path)));

interface EditingAction {
  readonly id?: string;
  readonly label: string;
  readonly prompt: string;
  readonly fillOnly: boolean;
}

export function AssistantPane({
  board,
  assistant,
  project,
  title = "Supervisor",
  width,
  onWidthChange,
  onClose,
}: {
  readonly board: Board;
  readonly assistant: AssistantController;
  readonly project: ProjectService;
  readonly title?: string;
  readonly width: number;
  readonly onWidthChange: (width: number | undefined) => void;
  readonly onClose: () => void;
}) {
  const {
    target,
    starting,
    running,
    error,
    undoBatch,
    origin,
    quickActions,
    selectedTaskIds,
  } = useStore(assistant.store);
  const { tasks, filter } = useStore(board.store);
  const projects = useProjects(project);

  const [draft, setDraft] = useState("");
  const [composerHeight, setComposerHeight] = useState<number>(
    composerHeightBounds.default,
  );
  const [pendingPrompt, setPendingPrompt] = useState("");
  const [actionError, setActionError] = useState("");
  const [undoing, setUndoing] = useState(false);
  const [mode, setMode] = useState<"chat" | "picker" | "manager">("chat");
  const [quickBarOpen, setQuickBarOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerTab, setPickerTab] = useState<PickerTab>({ kind: "all" });
  const [editing, setEditing] = useState<EditingAction | null>(null);

  const paneRef = useRef<HTMLElement>(null);
  const composerBoxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const EmbeddedView = project.conversation.EmbeddedView;

  const allOrderedTasks = useMemo(
    () => pickerColumnOrder.flatMap((col) => columnTasks(tasks, col)),
    [tasks],
  );

  const validSelectedIds = useMemo(() => {
    const existing = new Set(tasks.map((t) => t.id));
    return selectedTaskIds.filter((id) => existing.has(id));
  }, [tasks, selectedTaskIds]);

  const pickerProjectTabs = useMemo(() => {
    const map = new Map<string, { path: string; selected: number }>();
    const selectedSet = new Set(validSelectedIds);
    let hasUnassigned = false;
    let unassignedSelected = 0;
    for (const task of tasks) {
      if (!task.project) {
        hasUnassigned = true;
        if (selectedSet.has(task.id)) unassignedSelected += 1;
        continue;
      }
      const key = pathKey(task.project);
      const entry = map.get(key) ?? { path: task.project, selected: 0 };
      if (selectedSet.has(task.id)) entry.selected += 1;
      map.set(key, entry);
    }
    const list = [...map.values()].sort((a, b) =>
      projects.name(a.path).localeCompare(projects.name(b.path), "zh-CN"),
    );
    return { projects: list, hasUnassigned, unassignedSelected };
  }, [tasks, validSelectedIds, projects]);

  const pickerTasks = useMemo(() => {
    const selectedSet = new Set(validSelectedIds);
    const byTab = allOrderedTasks.filter((task) => {
      if (pickerTab.kind === "all") return true;
      if (pickerTab.kind === "selected") return selectedSet.has(task.id);
      if (pickerTab.kind === "none") return task.project === null;
      return (
        task.project !== null &&
        pathKey(task.project) === pathKey(pickerTab.path)
      );
    });
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return byTab;
    return byTab.filter(
      (task) =>
        task.title.toLowerCase().includes(q) ||
        (task.project && projects.name(task.project).toLowerCase().includes(q)),
    );
  }, [allOrderedTasks, pickerTab, pickerQuery, validSelectedIds, projects]);

  const filterScopeLabel =
    filter.kind === "all"
      ? "全部任务"
      : filter.kind === "none"
        ? "不挂项目"
        : projects.name(filter.path);

  const isNarrowed = validSelectedIds.length > 0 || filter.kind !== "all";
  const openPicker = () => {
    setPickerTab(
      filter.kind === "project"
        ? { kind: "project", path: filter.path }
        : filter.kind === "none"
          ? { kind: "none" }
          : { kind: "all" },
    );
    setQuickBarOpen(false);
    setMode("picker");
  };

  const submit = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || starting) return;
    setActionError("");
    setDraft("");
    setMode("chat");
    setQuickBarOpen(false);
    if (!target) setPendingPrompt(trimmed);
    void assistant
      .send(trimmed)
      .then(() => setPendingPrompt(""))
      .catch((cause: unknown) => {
        setPendingPrompt("");
        setActionError(cause instanceof Error ? cause.message : String(cause));
        if (!target) setDraft(trimmed);
      });
  };

  const runQuickAction = (item: AssistantQuickAction) => {
    if (item.fillOnly && !target) {
      setDraft(item.prompt);
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    submit(item.prompt);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      submit(draft);
    }
  };

  const onUndo = () => {
    if (undoing) return;
    setUndoing(true);
    setActionError("");
    void assistant
      .undoLastBatch()
      .catch((cause: unknown) =>
        setActionError(cause instanceof Error ? cause.message : String(cause)),
      )
      .finally(() => setUndoing(false));
  };

  /** 在当前可见列表内叠加勾选（保留其他项目已选任务）；若已全选则取消当前这批。 */
  const toggleCurrentGroup = (column?: TaskColumn) => {
    const targetList = column
      ? pickerTasks.filter((task) => task.column === column)
      : pickerTasks;
    if (!targetList.length) return;
    const targetIds = targetList.map((task) => task.id);
    const currentSet = new Set(validSelectedIds);
    const allAlreadySelected = targetIds.every((id) => currentSet.has(id));
    if (allAlreadySelected) {
      const removeSet = new Set(targetIds);
      assistant.setSelectedTaskIds(
        validSelectedIds.filter((id) => !removeSet.has(id)),
      );
    } else {
      assistant.setSelectedTaskIds([...validSelectedIds, ...targetIds]);
    }
  };

  const saveEditing = () => {
    if (!editing || !editing.label.trim() || !editing.prompt.trim()) return;
    assistant.saveQuickAction(editing);
    setEditing(null);
  };

  const message = actionError || error;

  return (
    <>
      <ColumnResizer
        label="调整对话宽度"
        hint="拖动调整宽度，双击恢复默认"
        placement="seam"
        defaultWidthPx={assistantWidthBounds.default}
        minPx={assistantWidthBounds.min}
        maxPx={assistantWidthBounds.max}
        growDirection="start"
        paneRef={paneRef}
        readWidth={() =>
          paneRef.current?.getBoundingClientRect().width ?? width
        }
        onPreviewWidth={(next) => {
          if (paneRef.current) paneRef.current.style.width = `${next}px`;
        }}
        onCommitWidth={(next) => onWidthChange(Math.round(next))}
        onReset={() => onWidthChange(undefined)}
      />
      <aside
        ref={paneRef}
        aria-label="Supervisor"
        style={{ width }}
        className="flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-base"
      >
        {/* 单一统一顶栏 */}
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {mode !== "chat" || origin ? (
              <IconButton
                iconSize="compact"
                aria-label="返回对话"
                data-hint="返回对话"
                onClick={() => {
                  if (mode === "chat") assistant.back();
                  setEditing(null);
                  setMode("chat");
                }}
              >
                <ArrowLeftIcon className="ui-icon-14" />
              </IconButton>
            ) : (
              <BotIcon className="ui-icon-14 shrink-0 text-ink-mute" />
            )}
            <h2 className="truncate text-ui-sm font-medium text-ink">
              {mode === "manager"
                ? "自定义快捷指令"
                : mode === "picker"
                  ? "选择关联任务"
                  : (origin?.title ?? title)}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {mode === "chat" && (starting || running) && (
              <span className="mr-1 inline-flex shrink-0 items-center gap-1.5 text-ui-xs text-ink-mute">
                <Spinner className="ui-icon-14" />
                <span>{starting ? "连接中…" : "处理中…"}</span>
              </span>
            )}
            {mode === "chat" &&
              !origin &&
              target &&
              quickActions.length > 0 && (
                <ActionButton
                  tone={quickBarOpen ? "secondary" : "ghost"}
                  size="compact"
                  aria-expanded={quickBarOpen}
                  onClick={() => setQuickBarOpen((prev) => !prev)}
                >
                  快捷指令
                </ActionButton>
              )}
            {mode === "chat" && !origin && !isNarrowed && (
              <IconButton
                iconSize="compact"
                aria-label="指定任务"
                data-hint="只针对指定的看板任务"
                onClick={openPicker}
              >
                <ListFilterIcon className="ui-icon-14" />
              </IconButton>
            )}
            {mode === "chat" && (
              <IconButton
                iconSize="compact"
                aria-label="自定义快捷指令"
                data-hint="自定义快捷指令"
                onClick={() => {
                  setQuickBarOpen(false);
                  setMode("manager");
                }}
              >
                <SlidersHorizontalIcon className="ui-icon-14" />
              </IconButton>
            )}
            {mode === "chat" && target && !origin && (
              <IconButton
                iconSize="compact"
                aria-label="新对话"
                data-hint="新对话"
                onClick={() => {
                  setActionError("");
                  setPendingPrompt("");
                  setQuickBarOpen(false);
                  void assistant.reset();
                }}
              >
                <MessageCirclePlusIcon className="ui-icon-14" />
              </IconButton>
            )}
            <IconButton
              iconSize="compact"
              aria-label="收起对话"
              data-hint="收起"
              onClick={onClose}
            >
              <PanelRightCloseIcon className="ui-icon-14" />
            </IconButton>
          </div>
        </header>

        {mode === "manager" ? (
          <QuickActionsManager
            actions={quickActions}
            editing={editing}
            onEdit={setEditing}
            onSave={saveEditing}
            onRemove={assistant.removeQuickAction}
            onReset={() => {
              setEditing(null);
              assistant.resetQuickActions();
            }}
          />
        ) : mode === "picker" ? (
          <TaskScopePicker
            tasks={pickerTasks}
            selectedIds={validSelectedIds}
            tab={pickerTab}
            projectTabs={pickerProjectTabs}
            query={pickerQuery}
            onTabChange={setPickerTab}
            onQueryChange={setPickerQuery}
            projectName={projects.name}
            onToggle={assistant.toggleSelectedTask}
            onToggleAll={() => toggleCurrentGroup()}
            onToggleColumn={toggleCurrentGroup}
            onClear={assistant.clearSelectedTasks}
            onDone={() => setMode("chat")}
          />
        ) : (
          <>
            {/* 缩小了任务范围时才出现（空态与对话态共用） */}
            <div
              hidden={origin !== null || !isNarrowed}
              className={`${origin || !isNarrowed ? "hidden" : "flex"} shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-ui-xs`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                {validSelectedIds.length > 0 ? (
                  <>
                    <span className="truncate font-medium text-ink">
                      仅限 {validSelectedIds.length} 项指定任务
                    </span>
                    <IconButton
                      iconSize="compact"
                      aria-label="清空指定任务"
                      data-hint="清空指定任务"
                      onClick={() => assistant.clearSelectedTasks()}
                    >
                      <XIcon className="ui-icon-12" />
                    </IconButton>
                  </>
                ) : (
                  <span className="truncate text-ink-mute">
                    看板范围：{filterScopeLabel}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <ActionButton
                  tone={validSelectedIds.length > 0 ? "secondary" : "ghost"}
                  size="compact"
                  leadingIcon={<ListFilterIcon className="ui-icon-12" />}
                  onClick={openPicker}
                >
                  {validSelectedIds.length > 0 ? "调整任务" : "指定任务"}
                </ActionButton>
              </div>
            </div>

            {/* 对话中按需展开的快捷指令条 */}
            {target && quickBarOpen && (
              <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-line bg-surface px-3 py-2">
                {quickActions.map((item) => (
                  <ActionButton
                    key={item.id}
                    tone="secondary"
                    size="compact"
                    disabled={starting || running}
                    onClick={() => runQuickAction(item)}
                  >
                    {item.label}
                  </ActionButton>
                ))}
              </div>
            )}

            {target && EmbeddedView ? (
              <EmbeddedView
                target={target}
                hideHeader
                ariaLabel="Supervisor 对话"
                placeholder={origin ? "接着说…" : "说一件要做的事…"}
                emptyText={
                  origin ? "没有对话记录" : "说一件要做的事，或整理看板任务。"
                }
                onSend={(text) => submit(text)}
              />
            ) : origin ? (
              <div className="flex min-h-0 flex-1 flex-col gap-3 px-3 py-3">
                {message ? (
                  <Callout tone="danger" title={message} />
                ) : (
                  <span
                    role="status"
                    className="flex items-center gap-2 text-ui-xs text-ink-mute"
                  >
                    <Spinner className="ui-icon-14 shrink-0" />
                    正在打开…
                  </span>
                )}
              </div>
            ) : (
              <section
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-base"
                aria-label="Supervisor 对话"
              >
                <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
                  {message && <Callout tone="danger" title={message} />}
                  {pendingPrompt ? (
                    <>
                      <div className="flex flex-col items-end">
                        <div className="max-w-[90%] rounded-popover border border-line bg-raised px-3 py-2 text-ui-sm whitespace-pre-wrap break-words text-ink">
                          {pendingPrompt}
                        </div>
                      </div>
                      <div
                        className="flex items-center gap-2 py-1 text-ui-xs text-ink-mute"
                        role="status"
                        aria-live="polite"
                      >
                        <Spinner className="ui-icon-14 shrink-0" />
                        <span>正在连接…</span>
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-col gap-3 pt-1">
                      <div className="flex flex-wrap gap-1.5">
                        {quickActions.map((item) => (
                          <ActionButton
                            key={item.id}
                            tone="secondary"
                            size="compact"
                            disabled={starting}
                            onClick={() => runQuickAction(item)}
                          >
                            {item.label}
                          </ActionButton>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <ColumnResizer
                  axis="y"
                  growDirection="start"
                  label="调整输入框高度"
                  hint="拖动调整输入框高度，双击恢复默认"
                  defaultWidthPx={composerHeightBounds.default}
                  minPx={composerHeightBounds.min}
                  maxPx={composerHeightBounds.max}
                  paneRef={composerBoxRef}
                  readWidth={() =>
                    composerBoxRef.current?.getBoundingClientRect().height ??
                    composerHeight
                  }
                  onPreviewWidth={(next) => {
                    if (composerBoxRef.current)
                      composerBoxRef.current.style.height = `${next}px`;
                  }}
                  onCommitWidth={(next) => setComposerHeight(Math.round(next))}
                  onReset={() =>
                    setComposerHeight(composerHeightBounds.default)
                  }
                />
                <div className="shrink-0 border-t border-line p-2.5">
                  <div
                    ref={composerBoxRef}
                    style={{ height: composerHeight }}
                    className="flex items-end gap-2 rounded-control border border-line bg-surface px-2.5 py-2"
                  >
                    <textarea
                      ref={inputRef}
                      value={draft}
                      disabled={starting}
                      aria-label="给 Supervisor 发消息"
                      placeholder="说一件要做的事…（Enter 发送）"
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={onKeyDown}
                      className={`${composerFieldClass} h-full min-h-0 flex-1 resize-none overflow-y-auto text-ui-sm leading-5 outline-none focus:outline-none disabled:opacity-60`}
                    />
                    <IconButton
                      iconSize="compact"
                      className="shrink-0 rounded-control bg-brand text-foreground-inverse hover:opacity-90 disabled:opacity-40"
                      aria-label="发送"
                      data-hint="发送"
                      disabled={starting || !draft.trim()}
                      onClick={() => submit(draft)}
                    >
                      <ArrowUpIcon className="ui-icon-14" />
                    </IconButton>
                  </div>
                </div>
              </section>
            )}

            {undoBatch && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-surface px-3 py-2 text-ui-xs text-ink-mute">
                <span>Supervisor 已更新 {undoBatch.count} 项任务</span>
                <ActionButton
                  tone="secondary"
                  size="compact"
                  disabled={undoing}
                  onClick={onUndo}
                >
                  {undoing ? "撤销中…" : "撤销"}
                </ActionButton>
              </div>
            )}
          </>
        )}
      </aside>
    </>
  );
}

function TaskScopePicker({
  tasks,
  selectedIds,
  tab,
  projectTabs,
  query,
  onTabChange,
  onQueryChange,
  projectName,
  onToggle,
  onToggleAll,
  onToggleColumn,
  onClear,
  onDone,
}: {
  readonly tasks: readonly BoardTask[];
  readonly selectedIds: readonly string[];
  readonly tab: PickerTab;
  readonly projectTabs: {
    readonly projects: readonly {
      readonly path: string;
      readonly selected: number;
    }[];
    readonly hasUnassigned: boolean;
    readonly unassignedSelected: number;
  };
  readonly query: string;
  readonly onTabChange: (tab: PickerTab) => void;
  readonly onQueryChange: (value: string) => void;
  readonly projectName: (path: string) => string;
  readonly onToggle: (id: string) => void;
  readonly onToggleAll: () => void;
  readonly onToggleColumn: (column: TaskColumn) => void;
  readonly onClear: () => void;
  readonly onDone: () => void;
}) {
  /** 范围切换：选中的一项用主按钮。 */
  const scopeButton = (
    key: string,
    itemTab: PickerTab,
    label: string,
    count?: number,
  ) => {
    const active = samePickerTab(tab, itemTab);
    return (
      <ActionButton
        key={key}
        tone={active ? "primary" : "secondary"}
        size="compact"
        aria-pressed={active}
        onClick={() => onTabChange(itemTab)}
        className="max-w-40"
        labelOverflow="truncate"
      >
        {count ? `${label} ${count}` : label}
      </ActionButton>
    );
  };

  return (
    <section
      aria-label="指定相关任务"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-base"
    >
      {/* 顶部引导 + 搜索 + 按项目切换 */}
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-line px-3 py-3">
        <p className="text-ui-xs leading-relaxed text-ink-mute">
          勾选后，接下来的对话或日报/周报将仅针对所选任务生成；可切换项目累积勾选。
        </p>
        <input
          type="text"
          value={query}
          aria-label="筛选任务"
          placeholder="搜索任务标题或项目…"
          onChange={(event) => onQueryChange(event.target.value)}
          className={settingsInputClass}
        />
        <div
          role="group"
          aria-label="按项目筛选任务"
          className="flex flex-wrap items-center gap-1.5"
        >
          {scopeButton("all", { kind: "all" }, "全部")}
          {selectedIds.length > 0 &&
            scopeButton(
              "selected",
              { kind: "selected" },
              "已选",
              selectedIds.length,
            )}
          {projectTabs.projects.map((item) =>
            scopeButton(
              item.path,
              { kind: "project", path: item.path },
              projectName(item.path),
              item.selected,
            ),
          )}
          {projectTabs.hasUnassigned &&
            scopeButton(
              "none",
              { kind: "none" },
              "不挂项目",
              projectTabs.unassignedSelected,
            )}
        </div>
      </div>

      {/* 列表内轻量快选行 */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 pb-1 text-ui-xs text-ink-mute">
        <span>当前列表（{tasks.length}）</span>
        <div className="flex items-center gap-1">
          <ActionButton tone="ghost" size="compact" onClick={onToggleAll}>
            全选当前
          </ActionButton>
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => onToggleColumn("todo")}
          >
            待办
          </ActionButton>
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => onToggleColumn("doing")}
          >
            进行中
          </ActionButton>
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => onToggleColumn("done")}
          >
            已完成
          </ActionButton>
        </div>
      </div>

      {/* 独立可滚动任务清单 */}
      <ul className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-2">
        {tasks.length === 0 ? (
          <li className="py-6 text-center text-ui-xs text-ink-faint">
            没有匹配的任务
          </li>
        ) : (
          tasks.map((task) => {
            const checked = selectedIds.includes(task.id);
            return (
              <li key={task.id}>
                <Checkbox
                  checked={checked}
                  onChange={() => onToggle(task.id)}
                  className={`flex w-full items-start gap-2.5 rounded-popover border px-2.5 py-2 transition-colors ${checked ? "border-line-strong bg-raised" : "border-line bg-surface hover:border-line-strong hover:bg-raised/60"}`}
                  label={
                    <>
                      <span className="line-clamp-2 block text-ui-sm leading-snug text-ink">
                        {task.title}
                      </span>
                      <span className="mt-1 flex items-center gap-1.5 text-ui-2xs text-ink-mute">
                        <span>{columnLabel[task.column]}</span>
                        {tab.kind !== "project" && task.project && (
                          <>
                            <span>·</span>
                            <span className="truncate">
                              {projectName(task.project)}
                            </span>
                          </>
                        )}
                      </span>
                    </>
                  }
                />
              </li>
            );
          })
        )}
      </ul>

      {/* 吸底操作栏：明确告知结果并一键确认返回对话 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-surface px-3 py-2.5">
        {selectedIds.length > 0 ? (
          <ActionButton tone="ghost" size="compact" onClick={onClear}>
            清空已选
          </ActionButton>
        ) : (
          <span className="text-ui-xs text-ink-faint">未勾选则默认全部</span>
        )}
        <ActionButton tone="primary" size="compact" onClick={onDone}>
          {selectedIds.length > 0
            ? `确定（已选 ${selectedIds.length} 项）`
            : "返回对话"}
        </ActionButton>
      </div>
    </section>
  );
}

function QuickActionsManager({
  actions,
  editing,
  onEdit,
  onSave,
  onRemove,
  onReset,
}: {
  readonly actions: readonly AssistantQuickAction[];
  readonly editing: EditingAction | null;
  readonly onEdit: (next: EditingAction | null) => void;
  readonly onSave: () => void;
  readonly onRemove: (id: string) => void;
  readonly onReset: () => void;
}) {
  if (editing) {
    const canSave = Boolean(editing.label.trim() && editing.prompt.trim());
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="flex flex-col gap-1">
          <label
            htmlFor="assistant-action-label"
            className="text-ui-xs font-medium text-ink-mute"
          >
            名称
          </label>
          <input
            id="assistant-action-label"
            type="text"
            value={editing.label}
            placeholder="例如：研发日报 / 项目周报"
            onChange={(event) =>
              onEdit({ ...editing, label: event.target.value })
            }
            className={settingsInputClass}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label
            htmlFor="assistant-action-prompt"
            className="text-ui-xs font-medium text-ink-mute"
          >
            提示词
          </label>
          <textarea
            id="assistant-action-prompt"
            rows={6}
            value={editing.prompt}
            placeholder="写清输出格式、关注维度或语气要求…"
            onChange={(event) =>
              onEdit({ ...editing, prompt: event.target.value })
            }
            className={settingsTextareaClass}
          />
        </div>
        <Checkbox
          checked={editing.fillOnly}
          onChange={(fillOnly) => onEdit({ ...editing, fillOnly })}
          className="inline-flex items-center gap-2 text-ui-xs text-ink-soft"
          label="空态点击时仅填入输入框（方便补充内容后再发送）"
        />
        <div className="flex items-center justify-end gap-2 pt-1">
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => onEdit(null)}
          >
            取消
          </ActionButton>
          <ActionButton
            tone="primary"
            size="compact"
            disabled={!canSave}
            onClick={onSave}
          >
            保存
          </ActionButton>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
        <ActionButton
          tone="secondary"
          size="compact"
          leadingIcon={<PlusIcon className="ui-icon-14" />}
          onClick={() => onEdit({ label: "", prompt: "", fillOnly: false })}
        >
          新建快捷指令
        </ActionButton>
        <ActionButton tone="ghost" size="compact" onClick={onReset}>
          恢复默认
        </ActionButton>
      </div>
      <ul className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
        {actions.map((item) => (
          <li
            key={item.id}
            className="flex items-start gap-2 rounded-popover border border-line bg-surface px-2.5 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-ui-sm font-medium text-ink">
                  {item.label}
                </span>
                {item.fillOnly && (
                  <span className="shrink-0 rounded-control bg-raised px-1.5 py-0.5 text-ui-2xs text-ink-mute">
                    仅填入
                  </span>
                )}
              </div>
              <p className="mt-0.5 line-clamp-2 text-ui-xs text-ink-mute">
                {item.prompt.trim()}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <IconButton
                iconSize="compact"
                aria-label={`编辑 ${item.label}`}
                data-hint="编辑"
                onClick={() =>
                  onEdit({
                    id: item.id,
                    label: item.label,
                    prompt: item.prompt,
                    fillOnly: item.fillOnly === true,
                  })
                }
              >
                <PencilIcon className="ui-icon-14" />
              </IconButton>
              <IconButton
                iconSize="compact"
                aria-label={`删除 ${item.label}`}
                data-hint="删除"
                onClick={() => onRemove(item.id)}
              >
                <TrashIcon className="ui-icon-14" />
              </IconButton>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
