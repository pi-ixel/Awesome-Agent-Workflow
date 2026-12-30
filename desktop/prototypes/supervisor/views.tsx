/** Supervisor 的侧栏、跟进项列表、详情，以及看板卡片上的跟进项标记。 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { ConfirmIconAction } from "../../src/shared/ui/ConfirmIconAction.tsx";
import { Callout } from "../../src/shared/ui/Callout.tsx";
import { Disclosure } from "../../src/shared/ui/Disclosure.tsx";
import { EmptyState } from "../../src/shared/ui/EmptyState.tsx";
import { IconButton } from "../../src/shared/ui/IconButton.tsx";
import { ModalShell } from "../../src/shared/ui/ModalShell.tsx";
import { NavigationRow } from "../../src/shared/ui/NavigationRow.tsx";
import { PageHeader } from "../../src/shared/ui/PageHeader.tsx";
import { SidebarCreateButton } from "../../src/shared/ui/SidebarCreateButton.tsx";
import { SidebarItemTitle } from "../../src/shared/ui/SidebarItemTitle.tsx";
import {
  ActionButton,
  Badge,
  keyboardFocusClass,
  Listbox,
  Spinner,
} from "../../src/shared/ui/controls.tsx";
import { hintTooltipProps } from "../../src/shared/ui/controls/HintTooltip.tsx";
import {
  fieldSurfaceClass,
  settingsTextareaClass,
} from "../../src/shared/ui/inputStyles.ts";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGlyph,
  KanbanIcon,
  MessageCircleIcon,
  PlusIcon,
  XIcon,
} from "../../src/shared/ui/icons.tsx";
import {
  agentKey,
  groupOf,
  projectName,
  repo,
  site,
  statusText,
  type Filter,
  type FollowUp,
} from "./model.ts";
import { useApp } from "./context.ts";

const projectOptions = [repo, site].map((path) => ({
  value: path,
  label: projectName(path),
}));
const iconActionClass = `rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`;
const groupLabel = {
  need: "需要我",
  active: "进行中",
  done: "已结束",
} as const;

export function StatusMark({ item }: { readonly item: FollowUp }) {
  if (item.status === "running")
    return (
      <span
        role="img"
        aria-label="运行中"
        {...hintTooltipProps("运行中")}
        className="flex ui-icon-14 shrink-0 items-center justify-center"
      >
        <Spinner className="ui-icon-14 text-ink-mute" />
      </span>
    );
  const tone =
    item.status === "proposed"
      ? "info"
      : item.status === "review"
        ? "ok"
        : item.status === "attention"
          ? item.attention === "permission"
            ? "warn"
            : "danger"
          : "neutral";
  return (
    <span className="shrink-0">
      <Badge tone={tone} compact>
        {statusText(item)}
      </Badge>
    </span>
  );
}

const matches = (item: FollowUp, filter: Filter) =>
  filter.kind === "all" ||
  (filter.kind === "project"
    ? item.project === filter.path
    : groupOf(item) === filter.kind);

export function SupervisorSidebar() {
  const { model } = useApp();
  const { items, filter } = useStore(model.store);
  const [isProjectsOpen, setProjectsOpen] = useState(true);
  const open = items.filter((item) => item.status !== "done");
  const count = (kind: "need" | "active" | "done") =>
    items.filter((item) => groupOf(item) === kind).length;
  const row = (next: Filter, label: string, total: number, hint?: string) => (
    <li key={label}>
      <NavigationRow
        aria-current={
          JSON.stringify(next) === JSON.stringify(filter) || undefined
        }
        onClick={() => model.store.setState({ filter: next })}
      >
        {next.kind === "project" && <FolderGlyph isExpanded={false} />}
        <SidebarItemTitle hint={hint}>{label}</SidebarItemTitle>
        {total > 0 && (
          <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
            {total}
          </span>
        )}
      </NavigationRow>
    </li>
  );
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-2"
      aria-label="跟进项筛选"
    >
      <SidebarCreateButton
        label="新建跟进项"
        Icon={PlusIcon}
        onClick={() => model.store.setState({ detail: "new" })}
      />
      <nav aria-label="筛选跟进项" className="min-h-0 overflow-y-auto">
        <ul>
          {row({ kind: "all" }, "全部", open.length)}
          {row({ kind: "need" }, "需要我", count("need"))}
          {row({ kind: "active" }, "进行中", count("active"))}
          {row({ kind: "done" }, "已结束", count("done"))}
        </ul>
        <section aria-label="项目" className="mt-3">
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
            {[repo, site].map((path) =>
              row(
                { kind: "project", path },
                projectName(path),
                open.filter((item) => item.project === path).length,
                path,
              ),
            )}
          </ul>
        </section>
      </nav>
    </section>
  );
}

export function SupervisorWorkspace({ chat }: { readonly chat: ReactNode }) {
  const { model } = useApp();
  const { items, filter, detail, error, readonly, chatOpen } = useStore(
    model.store,
  );
  const visible = items.filter((item) => matches(item, filter));
  const groups = (["need", "active", "done"] as const)
    .map((kind) => ({
      kind,
      list: visible.filter((item) => groupOf(item) === kind),
    }))
    .filter((group) => group.list.length);
  const title =
    filter.kind === "all"
      ? "跟进项"
      : filter.kind === "project"
        ? projectName(filter.path)
        : groupLabel[filter.kind];
  const opened = items.find((item) => item.id === detail);
  return (
    <div className="flex h-full min-h-0 w-full">
      <section
        aria-label="跟进项"
        className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      >
        <PageHeader
          className="shrink-0 px-6 pt-5 pb-4"
          title={title}
          count={
            visible.filter((item) => item.status !== "done").length || undefined
          }
          actions={
            <ActionButton
              tone={chatOpen ? "primary" : "secondary"}
              size="compact"
              leadingIcon={<MessageCircleIcon className="ui-icon-14" />}
              aria-pressed={chatOpen}
              onClick={() => model.store.setState({ chatOpen: !chatOpen })}
            >
              对话
            </ActionButton>
          }
        />
        {readonly ? (
          <Callout
            tone="danger"
            title="跟进项记录无法读取"
            className="mx-6 mb-3"
            details="supervisor.v1：第 1 条记录缺少 status 字段"
          >
            原记录没有改动，当前只能查看。
          </Callout>
        ) : (
          error && (
            <Callout
              tone="danger"
              title={error}
              className="mx-6 mb-3"
              onDismiss={() => model.store.setState({ error: "" })}
            />
          )
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          {!groups.length && (
            <EmptyState
              icon={<BotIcon />}
              title="没有跟进项"
              description="在对话里说一件要做的事，或新建跟进项"
              className="pt-20"
            />
          )}
          {groups.map(({ kind, list }) =>
            kind === "done" && filter.kind !== "done" ? (
              <Disclosure
                key={kind}
                className="mt-5"
                summary={
                  <GroupTitle label={groupLabel[kind]} count={list.length} />
                }
              >
                <ul className="-ml-[18px] flex flex-col gap-2 pt-1">
                  {list.map((item) => (
                    <FollowUpCard key={item.id} item={item} />
                  ))}
                </ul>
              </Disclosure>
            ) : (
              <section
                key={kind}
                aria-label={groupLabel[kind]}
                className="mt-5 first:mt-0"
              >
                {filter.kind !== kind && (
                  <div className="mb-2">
                    <GroupTitle label={groupLabel[kind]} count={list.length} />
                  </div>
                )}
                <ul className="flex flex-col gap-2">
                  {list.map((item) => (
                    <FollowUpCard key={item.id} item={item} />
                  ))}
                </ul>
              </section>
            ),
          )}
        </div>
      </section>
      {chatOpen && chat}
      {(opened || detail === "new") && (
        <FollowUpDetail key={opened ? "detail" : "new"} item={opened} />
      )}
    </div>
  );
}

function GroupTitle({
  label,
  count,
}: {
  readonly label: string;
  readonly count: number;
}) {
  return (
    <span className="text-ui-sm font-medium text-ink-soft">
      {label}
      <span className="ml-1.5 font-normal text-ink-mute tabular-nums">
        {count}
      </span>
    </span>
  );
}

/** 主操作：每种状态下人最可能要做的那一件事。 */
function PrimaryActions({ item }: { readonly item: FollowUp }) {
  const { model, openSession } = useApp();
  const isReadonly = useStore(model.store, (state) => state.readonly);
  const button = (
    label: string,
    action: () => void,
    tone: "primary" | "secondary" = "primary",
    disabled = false,
  ) => (
    <ActionButton
      key={label}
      tone={tone}
      size="compact"
      disabled={disabled || isReadonly}
      onClick={(event) => {
        event.stopPropagation();
        action();
      }}
    >
      {label}
    </ActionButton>
  );
  switch (item.status) {
    case "proposed":
      return button(
        "开始",
        () => model.start(item.id),
        "primary",
        !item.project,
      );
    case "queued":
      return button("立即开始", () => model.start(item.id, true), "secondary");
    case "running":
      return button("暂停", () => model.pause(item.id), "secondary");
    case "attention":
      return item.attention === "permission" ? (
        <>
          {button("暂停", () => model.pause(item.id), "secondary")}
          {button("去处理", () => openSession(item.sessionId!))}
        </>
      ) : (
        <>
          {button("暂停", () => model.pause(item.id), "secondary")}
          {button(item.attention === "unsent" ? "重新发送" : "重试", () =>
            model.retry(item.id),
          )}
        </>
      );
    case "review":
      return button("完成", () => model.complete(item.id));
    case "paused":
      return button("继续执行", () => model.resume(item.id));
    default:
      return null;
  }
}

function SessionButton({ item }: { readonly item: FollowUp }) {
  const { openSession } = useApp();
  if (!item.sessionId) return null;
  return (
    <IconButton
      iconSize="compact"
      type="button"
      aria-label="打开会话"
      {...hintTooltipProps("打开会话")}
      onClick={(event) => {
        event.stopPropagation();
        openSession(item.sessionId!);
      }}
      className={iconActionClass}
    >
      <MessageCircleIcon className="ui-icon-14" />
    </IconButton>
  );
}

/** 与右上角的关闭区分开。 */
const DropIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    aria-hidden="true"
    className="ui-icon-14"
  >
    <circle cx="12" cy="12" r="9" />
    <path d="m5.7 5.7 12.6 12.6" />
  </svg>
);

function DropButton({ item }: { readonly item: FollowUp }) {
  const { model } = useApp();
  const isReadonly = useStore(model.store, (state) => state.readonly);
  const [confirming, setConfirming] = useState(false);
  if (item.status === "done") return null;
  return (
    <ConfirmIconAction
      label="放弃"
      disabled={isReadonly}
      icon={<DropIcon />}
      confirming={confirming}
      setConfirming={setConfirming}
      onConfirm={() => model.drop(item.id)}
    />
  );
}

function summary(item: FollowUp): {
  readonly label: string;
  readonly text: string;
} {
  switch (item.status) {
    case "proposed":
      return { label: "完成标准", text: item.criteria };
    case "queued":
      return { label: "等待", text: item.note };
    case "running":
      return { label: "进展", text: item.note };
    case "attention":
      return {
        label: item.attention === "permission" ? "等待" : "原因",
        text: item.note,
      };
    case "review":
      return { label: "结果", text: item.result?.text ?? "" };
    case "paused":
      return { label: item.interrupted ? "原因" : "停在", text: item.note };
    case "done":
      return {
        label: item.outcome === "completed" ? "结果" : "放弃前",
        text: item.result?.text ?? (item.note || "还没开始"),
      };
  }
}

function FollowUpCard({ item }: { readonly item: FollowUp }) {
  const { model } = useApp();
  const isHighlighted = useStore(
    model.store,
    (state) => state.highlighted === item.id,
  );
  const line = summary(item);
  const open = () => model.store.setState({ detail: item.id });
  return (
    <li
      data-follow-up={item.id}
      data-status={item.status}
      onClick={open}
      className={`group flex cursor-pointer flex-col gap-1.5 rounded-popover border bg-surface px-3.5 py-3 transition-[border-color,box-shadow] ${isHighlighted ? "border-focus-ring ring-1 ring-focus-ring/40" : "border-line hover:border-line-strong"}`}
    >
      <div className="flex min-h-6 items-start gap-2">
        <NavigationRow
          layout="compound"
          onClick={(event) => {
            event.stopPropagation();
            open();
          }}
          className={`text-ui-base leading-snug font-semibold [overflow-wrap:anywhere] ${item.status === "done" ? "text-ink-mute" : "text-ink"}`}
        >
          {item.title}
        </NavigationRow>
        <div className="-mt-0.5 -mr-1.5 flex shrink-0 items-center">
          <SessionButton item={item} />
          <DropButton item={item} />
        </div>
      </div>
      <dl className="flex flex-col gap-0.5 text-ui-sm leading-snug text-ink-soft">
        <Line label={line.label}>{line.text}</Line>
        {item.status === "review" && item.result?.evidence && (
          <Line label="证据">{item.result.evidence}</Line>
        )}
        {item.status === "proposed" && item.project && (
          <Line label="安排">
            在 {projectName(item.project)} 新建会话
            {item.reason && (
              <span className="text-ink-mute">（{item.reason}）</span>
            )}
          </Line>
        )}
      </dl>
      <div className="mt-1 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1.5">
        <StatusMark item={item} />
        {item.project ? (
          <ProjectTag path={item.project} />
        ) : item.status === "done" ? null : (
          <ProjectPicker item={item} />
        )}
        {item.taskId && <TaskLink taskId={item.taskId} />}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <PrimaryActions item={item} />
        </div>
      </div>
    </li>
  );
}

function Line({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <dt className="w-[4em] shrink-0 text-ink-mute">{label}</dt>
      <dd className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}

function ProjectTag({ path }: { readonly path: string }) {
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1 rounded-control bg-surface-hover px-1.5 py-0.5 text-ui-caption text-ink-soft"
      {...hintTooltipProps(path)}
    >
      <FolderGlyph
        isExpanded={false}
        className="ui-icon-12 shrink-0 text-ink-mute"
      />
      <span className="min-w-0 truncate">{projectName(path)}</span>
    </span>
  );
}

function ProjectPicker({ item }: { readonly item: FollowUp }) {
  const { model } = useApp();
  return (
    <div onClick={(event) => event.stopPropagation()}>
      <Listbox
        label="项目"
        placeholder="选择项目"
        value={item.project}
        options={projectOptions}
        onChange={(project) => model.edit(item.id, { project })}
      />
    </div>
  );
}

function TaskLink({ taskId }: { readonly taskId: string }) {
  const { board, openTask } = useApp();
  const task = useStore(board.store, (state) =>
    state.tasks.find((item) => item.id === taskId),
  );
  if (!task) return null;
  return (
    <IconButton
      iconSize="compact"
      type="button"
      aria-label={`打开待办：${task.title}`}
      {...hintTooltipProps(`待办：${task.title}`)}
      onClick={(event) => {
        event.stopPropagation();
        openTask(taskId);
      }}
      className={iconActionClass}
    >
      <KanbanIcon className="ui-icon-14" />
    </IconButton>
  );
}

const fieldLabelClass = "text-ui-sm font-medium text-ink-soft";
const time = (at: number) =>
  new Date(at).toLocaleTimeString("zh-CN", { hour12: false });

function FollowUpDetail({ item }: { readonly item: FollowUp | undefined }) {
  const { model, openSession } = useApp();
  const isReadonly = useStore(model.store, (state) => state.readonly);
  const [title, setTitle] = useState(item?.title ?? "");
  const [goal, setGoal] = useState(item?.goal ?? "");
  const [criteria, setCriteria] = useState(item?.criteria ?? "");
  const [project, setProject] = useState<string | null>(item?.project ?? null);
  const canEdit =
    !isReadonly &&
    (!item || item.status === "proposed" || item.status === "queued");
  const save = () => {
    if (item && canEdit && title.trim())
      model.edit(item.id, {
        title: title.trim(),
        goal: goal.trim(),
        criteria: criteria.trim(),
        project,
      });
  };
  const close = () => {
    save();
    model.store.setState({ detail: null });
  };
  const create = () => {
    model.create(
      {
        title: title.trim(),
        goal: goal.trim(),
        criteria: criteria.trim(),
        project,
      },
      "user",
    );
    model.store.setState({ detail: null });
  };
  return (
    <ModalShell label="跟进项详情" size="form" onDismiss={close}>
      <div className="flex min-h-0 flex-col" onBlur={save}>
        <header className="flex shrink-0 items-center gap-2 px-6 pt-5 pb-4">
          <h2 className="min-w-0 truncate text-ui-lg font-semibold text-ink">
            {item ? "跟进项" : "新建跟进项"}
          </h2>
          {item && <StatusMark item={item} />}
          <div className="ml-auto flex items-center gap-1">
            {item && <DropButton item={item} />}
            <IconButton
              iconSize="dialog"
              type="button"
              aria-label="关闭"
              autoFocus={!!item}
              onClick={close}
              className={`flex items-center justify-center rounded-pill text-ink-mute hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`}
            >
              <XIcon className="ui-icon-16" />
            </IconButton>
          </div>
        </header>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-6 pb-5">
          {canEdit ? (
            <>
              <Field label="名称">
                <input
                  aria-label="名称"
                  autoFocus={!item}
                  value={title}
                  placeholder="一句话说明要做什么"
                  onChange={(event) => setTitle(event.currentTarget.value)}
                  className={`${fieldSurfaceClass} block min-h-8 w-full px-2.5 text-ui-base font-medium`}
                />
              </Field>
              <Field label="目标">
                <textarea
                  aria-label="目标"
                  rows={3}
                  value={goal}
                  placeholder="会话会收到这段内容"
                  onChange={(event) => setGoal(event.currentTarget.value)}
                  className={settingsTextareaClass}
                />
              </Field>
              <Field label="完成标准">
                <textarea
                  aria-label="完成标准"
                  rows={2}
                  value={criteria}
                  placeholder="例如：登录测试通过"
                  onChange={(event) => setCriteria(event.currentTarget.value)}
                  className={settingsTextareaClass}
                />
              </Field>
              <div className="flex items-center gap-2.5">
                <span className={fieldLabelClass}>项目</span>
                <Listbox
                  label="项目"
                  placeholder="选择项目"
                  value={project}
                  options={projectOptions}
                  onChange={(path) => {
                    setProject(path);
                    if (item) model.edit(item.id, { project: path });
                  }}
                />
              </div>
            </>
          ) : (
            item && (
              <>
                <p className="text-ui-base font-semibold text-ink">
                  {item.title}
                </p>
                <Field label="目标">
                  <ReadText>{item.goal || item.title}</ReadText>
                </Field>
                <Field label="完成标准">
                  <ReadText>{item.criteria}</ReadText>
                </Field>
              </>
            )
          )}
          {item && (item.result || item.note) && (
            <Field label={item.result ? "结果" : summary(item).label}>
              <ReadText>
                {item.result?.text ?? item.note}
                {item.result?.evidence && `\n${item.result.evidence}`}
              </ReadText>
            </Field>
          )}
          {item && (
            <>
              <Field label="来由">
                <ReadText>
                  {item.origin}
                  {item.reason && `\n${item.reason}`}
                </ReadText>
              </Field>
              {item.sessionId && (
                <Field label="会话">
                  <NavigationRow
                    onClick={() => openSession(item.sessionId!)}
                    className="rounded-panel border border-line"
                  >
                    <MessageCircleIcon className="ui-icon-16 shrink-0 text-ink-mute" />
                    <span className="min-w-0 flex-1 truncate text-ui-base">
                      {item.title}
                    </span>
                    {item.project && (
                      <span className="text-ui-caption text-ink-mute">
                        {projectName(item.project)}
                      </span>
                    )}
                    <ChevronRightIcon className="ui-icon-14 text-ink-mute" />
                  </NavigationRow>
                </Field>
              )}
              <Field label="过程">
                <ol className="flex flex-col gap-1.5 border-l border-line pl-3 text-ui-sm">
                  {item.trace.map((entry, index) => (
                    <li key={index} className="flex items-baseline gap-2">
                      <span className="shrink-0 text-ui-caption text-ink-mute tabular-nums">
                        {time(entry.at)}
                      </span>
                      <span className="min-w-0 [overflow-wrap:anywhere] text-ink-soft">
                        {entry.text}
                      </span>
                      {entry.isIntervention && (
                        <span className="shrink-0">
                          <Badge compact>介入</Badge>
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
              </Field>
            </>
          )}
        </div>
        {item?.status !== "done" && (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-6 py-3">
            {item ? (
              <PrimaryActions item={item} />
            ) : (
              <>
                <ActionButton
                  tone="secondary"
                  size="compact"
                  onClick={() => model.store.setState({ detail: null })}
                >
                  取消
                </ActionButton>
                <ActionButton
                  tone="primary"
                  size="compact"
                  disabled={!title.trim() || isReadonly}
                  onClick={create}
                >
                  创建
                </ActionButton>
              </>
            )}
          </footer>
        )}
      </div>
    </ModalShell>
  );
}

function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div>
      <div className={`mb-1.5 ${fieldLabelClass}`}>{label}</div>
      {children}
    </div>
  );
}
const ReadText = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-ui-base whitespace-pre-line text-ink [overflow-wrap:anywhere]">
    {children}
  </p>
);

/** 待办关联的跟进项：先取没结束的，再取最近的。 */
export function useTaskFollowUp(taskId: string): FollowUp | undefined {
  const { model } = useApp();
  return useStore(model.store, ({ items }) => {
    const linked = items.filter((item) => item.taskId === taskId);
    return linked.find((item) => item.status !== "done") ?? linked[0];
  });
}

/** 看板卡片和待办详情：关联的跟进项现在怎么样，点开直达。 */
export function TaskFollowUp({ taskId }: { readonly taskId: string }) {
  const { openFollowUp } = useApp();
  const item = useTaskFollowUp(taskId);
  if (!item) return null;
  return (
    <ActionButton
      tone="ghost"
      size="compact"
      data-task-follow-up={item.id}
      aria-label={`跟进项：${statusText(item)}`}
      {...hintTooltipProps("打开跟进项")}
      leadingIcon={<BotIcon className="ui-icon-14" />}
      onClick={(event) => {
        event.stopPropagation();
        openFollowUp(item.id);
      }}
    >
      {statusText(item)}
    </ActionButton>
  );
}

/** 会话页：对话沿用应用的内嵌会话视图，等授权时在上方给出处理按钮。 */
export function SessionPage() {
  const { model, project, openFollowUp } = useApp();
  const selected = useStore(model.store, (state) => state.selectedSession);
  const current = useStore(model.sessions, (state) =>
    state.list.find((item) => item.id === selected),
  );
  const item = useStore(model.store, (state) =>
    state.items.find((other) => other.sessionId === selected),
  );
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    pane.current?.querySelector("textarea")?.focus();
  }, [selected]);
  const View = project.conversation.EmbeddedView;
  if (!current || !View)
    return (
      <EmptyState
        icon={<MessageCircleIcon />}
        title="选择一个会话"
        className="pt-28"
      />
    );
  return (
    <div
      ref={pane}
      className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col"
    >
      {item && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2 text-ui-sm">
          <BotIcon className="ui-icon-14 shrink-0 text-ink-mute" />
          <StatusMark item={item} />
          <span className="min-w-0 flex-1 truncate text-ink-mute">
            {item.criteria}
          </span>
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() => openFollowUp(item.id)}
          >
            打开跟进项
          </ActionButton>
        </div>
      )}
      {item?.attention === "permission" && (
        <Callout
          tone="warn"
          title="允许运行 npm install？"
          className="mx-3 mt-3 shrink-0"
          actions={
            <>
              <ActionButton
                tone="secondary"
                size="compact"
                onClick={() => model.answer(item.id, false)}
              >
                拒绝
              </ActionButton>
              <ActionButton
                tone="primary"
                size="compact"
                onClick={() => model.answer(item.id, true)}
              >
                允许
              </ActionButton>
            </>
          }
        />
      )}
      <View
        key={current.id}
        target={{
          workspacePath: current.project,
          agentKey,
          sessionId: current.id,
        }}
        hideHeader
        ariaLabel="会话"
        placeholder="发消息（Enter 发送，Shift+Enter 换行）"
        emptyText="还没有消息"
      />
    </div>
  );
}
