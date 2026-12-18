/** 跟进项在卡片和详情里共用的部分：状态、摘要、操作、项目和关联。 */
import { useEffect, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  keyboardFocusClass,
  Listbox,
  Spinner,
} from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import {
  BanIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  FolderGlyph,
  KanbanIcon,
  MessageCircleIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  ReplyIcon,
  WorkflowIcon,
} from "../../../shared/ui/icons.tsx";
import {
  canReply,
  checklistOf,
  isStarted,
  statusText,
  type FollowUp,
  type Source,
} from "../followUps/state.ts";
import type { WorkflowSource } from "../workflows/source.ts";
import { SessionPicker } from "./SessionPicker.tsx";
import {
  useIsReadonly,
  useProjects,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

const iconActionClass = `flex items-center justify-center rounded-pill text-ink-mute transition-colors hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`;

/** 已经跑了多久。 */
function Elapsed({ since }: { readonly since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  return minutes < 1
    ? "不到 1 分钟"
    : minutes < 60
      ? `${minutes} 分钟`
      : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

const toneDot = {
  info: "bg-info",
  ok: "bg-ok",
  warn: "bg-warn",
  danger: "bg-danger",
  neutral: "bg-ink-mute",
} as const;

/** 状态：一个色点加几个字；在忙时转圈。颜色只给要人处理的。 */
export function StatusMark({ item }: { readonly item: FollowUp }) {
  const isBusy = Boolean(item.pendingLook) || item.status === "running";
  const tone =
    item.status === "proposed"
      ? "info"
      : item.status === "review"
        ? item.result?.text
          ? "ok"
          : "warn"
        : item.status === "attention"
          ? item.attention === "waiting" || item.attention === "stalled"
            ? "warn"
            : "danger"
          : "neutral";
  return (
    <span
      role="status"
      aria-label={statusText(item)}
      className="flex shrink-0 items-center gap-1.5 text-ui-sm text-ink-soft"
    >
      {isBusy ? (
        <Spinner className="ui-icon-12 text-ink-mute" />
      ) : (
        <span
          aria-hidden="true"
          className={`size-1.5 rounded-pill ${toneDot[tone]}`}
        />
      )}
      {statusText(item)}
    </span>
  );
}

/** 在忙什么、多久了。 */
export function BusyNote({ item }: { readonly item: FollowUp }) {
  // Supervisor 在看时，状态上已经写了。
  const text = item.pendingLook ? null : item.status === "running" &&
    item.startedAt ? (
    <Elapsed since={item.startedAt} />
  ) : null;
  return text ? (
    <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
      {text}
    </span>
  ) : null;
}

/** 一个操作：只用图标，悬停说明；主操作是实心圆。 */
function ActionIcon({
  label,
  icon,
  onClick,
  isPrimary = false,
  disabled = false,
  hint = label,
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
  readonly isPrimary?: boolean;
  readonly disabled?: boolean;
  readonly hint?: string;
}) {
  return (
    <IconButton
      iconSize="dialog"
      type="button"
      aria-label={label}
      {...hintTooltipProps(hint)}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={
        isPrimary
          ? "flex items-center justify-center rounded-pill bg-conversation-send text-conversation-send-ink transition-opacity enabled:hover:opacity-85"
          : "flex items-center justify-center rounded-pill text-ink-mute transition-colors enabled:hover:bg-surface-hover enabled:hover:text-ink"
      }
    >
      {icon}
    </IconButton>
  );
}

/** 主操作：每种状态下人最可能要做的那一件事，用图标。 */
export function PrimaryActions({
  item,
  isDetail = false,
}: {
  readonly item: FollowUp;
  /** 详情里另有「暂停」；卡片上在忙时用图标，停着时不放。 */
  readonly isDetail?: boolean;
}) {
  const { store, engine, openSession, workflows, overseer } = useSupervisor();
  const run = useRun();
  const isReadonly = useIsReadonly();
  const isOverseen = useStore(overseer.store, (state) => state.isOn);
  const action = (
    label: string,
    icon: ReactNode,
    act: () => Promise<unknown>,
    options: {
      readonly isPrimary?: boolean;
      readonly disabled?: boolean;
      readonly hint?: string;
    } = {},
  ) => (
    <ActionIcon
      key={label}
      label={label}
      icon={icon}
      hint={options.hint}
      // Supervisor 还在看时不用人管，只留入口。
      isPrimary={Boolean(options.isPrimary) && !item.pendingLook}
      disabled={Boolean(options.disabled) || isReadonly}
      onClick={() => void run(act())}
    />
  );
  const handBack = () =>
    isOverseen && item.isTakenOver && !item.run
      ? action(
          "交还",
          <BotIcon className="ui-icon-16" />,
          () => engine.handBack(item.id),
          {
            hint: "你在会话里发过消息，Supervisor 让开了；交还后它接着跟进",
          },
        )
      : null;
  const pause = () =>
    isDetail
      ? action("暂停", <PauseIcon className="ui-icon-16" />, () =>
          engine.pause(item.id),
        )
      : null;
  const reply = (label: string, isPrimary: boolean) =>
    action(
      label,
      <ReplyIcon className="ui-icon-16" />,
      () => {
        store.setState({ replying: item.id });
        return Promise.resolve();
      },
      { isPrimary },
    );
  const play = <PlayIcon className="ui-icon-14" fill="currentColor" />;
  switch (item.status) {
    case "proposed":
      return action("开始", play, () => engine.start(item.id), {
        isPrimary: true,
        disabled: !item.project,
        hint: item.project ? "开始" : "先选项目再开始",
      });
    case "queued":
      return action("立即开始", play, () => engine.start(item.id, true));
    case "running":
      return (
        <>
          {handBack()}
          {pause()}
        </>
      );
    case "attention": {
      const { session, run: workflowRun } = item;
      return (
        <>
          {handBack()}
          {pause()}
          {canReply(item)
            ? reply("回答", true)
            : (item.attention === "waiting" ||
                  item.attention === "stalled" ||
                  item.isStuck) &&
                (session ?? workflowRun)
              ? action(
                  "去处理",
                  <MessageCircleIcon className="ui-icon-16" />,
                  () => {
                    if (session) return openSession(session);
                    openRun(workflows, workflowRun);
                    return Promise.resolve();
                  },
                  { isPrimary: true },
                )
              : action(
                  item.attention === "unsent" ? "重新发送" : "重试",
                  <RefreshIcon className="ui-icon-16" />,
                  () => engine.retry(item.id),
                  { isPrimary: true },
                )}
        </>
      );
    }
    case "review": {
      const hasResult = Boolean(item.result?.text);
      // 什么都没说就停下的，多半要再说一句；说了结果的多半可以验收。
      return (
        <>
          {handBack()}
          {canReply(item) && reply("回复", !hasResult)}
          {action(
            "验收通过",
            <CheckIcon className="ui-icon-16" />,
            () => engine.complete(item.id),
            { isPrimary: hasResult },
          )}
        </>
      );
    }
    case "paused":
      return action("继续执行", play, () => engine.resume(item.id), {
        isPrimary: true,
      });
    default:
      return null;
  }
}

/** 完成标准逐条列出：没核对的空圈，做到的打勾，没做到的红圈；核对的证据写在下面。 */
export function Checklist({
  item,
  limit = Infinity,
}: {
  readonly item: FollowUp;
  readonly limit?: number;
}) {
  const list = checklistOf(item);
  if (!list.length) return null;
  return (
    <ul aria-label="完成标准" className="flex flex-col gap-1.5">
      {list.slice(0, limit).map(({ criterion, check }) => (
        <li
          key={criterion}
          className="grid grid-cols-[1rem_minmax(0,1fr)] gap-2 text-ui-caption leading-relaxed"
        >
          <span
            role="img"
            aria-label={
              !check ? "还没核对" : check.isMet ? "做到了" : "还没做到"
            }
            className={`mt-[0.2rem] flex size-3.5 items-center justify-center rounded-pill ${
              !check
                ? "border-[1.5px] border-line-muted"
                : check.isMet
                  ? "bg-ok text-surface"
                  : "border-[1.5px] border-danger"
            }`}
          >
            {check?.isMet && (
              <CheckIcon className="ui-icon-10" strokeWidth={3.5} />
            )}
          </span>
          <span className="min-w-0 text-ink [overflow-wrap:anywhere]">
            {criterion}
            {check && (
              <span className="block text-ui-sm text-ink-mute">
                {check.evidence}
              </span>
            )}
          </span>
        </li>
      ))}
      {list.length > limit && (
        <li className="pl-6 text-ui-sm text-ink-mute">
          还有 {list.length - limit} 条
        </li>
      )}
    </ul>
  );
}

/** Supervisor 整理时拿不准的事：琥珀色单独一行。 */
export function Unsure({ text }: { readonly text: string }) {
  return (
    <p className="grid grid-cols-[1rem_minmax(0,1fr)] gap-2 text-ui-caption leading-relaxed text-warn-ink">
      <CircleHelpIcon className="ui-icon-14 mt-[0.2rem]" />
      <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">
        {text}
      </span>
    </p>
  );
}

const SourceGlyph = ({ isOwn }: { readonly isOwn?: boolean }) =>
  isOwn ? (
    <BotIcon className="ui-icon-12" />
  ) : (
    <MessageCircleIcon className="ui-icon-12" />
  );

/** 依据收成一行：几个会话摞在一起，点开看各自说明了什么。 */
export function SourcesToggle({
  sources,
  isOpen,
  onToggle,
}: {
  readonly sources: readonly Source[];
  readonly isOpen: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <NavigationRow
      layout="compound"
      aria-expanded={isOpen}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={`!flex-none items-center gap-2 !rounded-pill py-0.5 pr-2 pl-0.5 text-ui-sm text-ink-mute hover:bg-surface-hover hover:text-ink-soft ${isOpen ? "bg-surface-hover" : ""}`}
    >
      <span aria-hidden="true" className="flex shrink-0">
        {sources.slice(0, 4).map((source, index) => (
          <span
            key={index}
            className={`-ml-1.5 flex size-5 items-center justify-center rounded-pill border-2 border-surface first:ml-0 ${source.isOwn ? "bg-info-bg text-info-ink" : "bg-surface-hover text-ink-soft"}`}
          >
            <SourceGlyph isOwn={source.isOwn} />
          </span>
        ))}
      </span>
      <span className="truncate">依据 {sources.length} 个会话</span>
      <ChevronDownIcon
        className={`ui-icon-12 shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}
      />
    </NavigationRow>
  );
}

/** 读过的会话，各自说明了什么；自己和用户的对话用机器人标出。 */
export function SourceList({
  sources,
}: {
  readonly sources: readonly Source[];
}) {
  return (
    <ul className="flex flex-col">
      {sources.map(({ title, said, isOwn }, index) => (
        <li
          key={index}
          className="grid grid-cols-[1rem_minmax(0,1fr)] gap-2 border-t border-line py-1.5 first:border-t-0 first:pt-0 last:pb-0"
        >
          <span
            className={`mt-[0.2rem] ${isOwn ? "text-info-ink" : "text-ink-mute"}`}
            {...hintTooltipProps(isOwn ? "你和 Supervisor 的对话" : "会话")}
          >
            <SourceGlyph isOwn={isOwn} />
          </span>
          <span className="min-w-0 text-ui-caption leading-relaxed [overflow-wrap:anywhere]">
            <span className="font-medium text-ink">{title}</span>
            <span className="block text-ui-sm text-ink-mute">{said}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 卡片上的暂停：只在会话或工作流正在跑时出现。 */
export function PauseButton({ item }: { readonly item: FollowUp }) {
  const { engine } = useSupervisor();
  const run = useRun();
  const isReadonly = useIsReadonly();
  if (item.status !== "running") return null;
  return (
    <IconButton
      iconSize="dialog"
      type="button"
      aria-label="暂停"
      {...hintTooltipProps("暂停")}
      disabled={isReadonly}
      onClick={(event) => {
        event.stopPropagation();
        void run(engine.pause(item.id));
      }}
      className={iconActionClass}
    >
      <PauseIcon className="ui-icon-16" />
    </IconButton>
  );
}

/** 打开工作流的这次运行；有会话在等人时直接到那个会话。 */
export function openRun(workflows: WorkflowSource, run: FollowUp["run"]) {
  if (run) workflows.current()?.open(run.project, run.runId);
}

/** 打开正在做这件事的会话或工作流运行。 */
export function SessionButton({ item }: { readonly item: FollowUp }) {
  const { openSession, workflows } = useSupervisor();
  const run = useRun();
  const { session } = item;
  if (item.run)
    return (
      <IconButton
        iconSize="dialog"
        type="button"
        aria-label="打开工作流"
        {...hintTooltipProps("打开工作流")}
        onClick={(event) => {
          event.stopPropagation();
          openRun(workflows, item.run);
        }}
        className={iconActionClass}
      >
        <WorkflowIcon className="ui-icon-16" />
      </IconButton>
    );
  if (!session) return null;
  return (
    <IconButton
      iconSize="dialog"
      type="button"
      aria-label="打开会话"
      {...hintTooltipProps("打开会话")}
      onClick={(event) => {
        event.stopPropagation();
        void run(openSession(session));
      }}
      className={iconActionClass}
    >
      <MessageCircleIcon className="ui-icon-16" />
    </IconButton>
  );
}

export function DropButton({ item }: { readonly item: FollowUp }) {
  const { engine } = useSupervisor();
  const run = useRun();
  const isReadonly = useIsReadonly();
  const [confirming, setConfirming] = useState(false);
  if (item.status === "done") return null;
  return (
    <ConfirmIconAction
      label="不做了"
      disabled={isReadonly}
      icon={<BanIcon className="ui-icon-16" />}
      iconSize="dialog"
      confirming={confirming}
      setConfirming={setConfirming}
      onConfirm={() => void run(engine.drop(item.id))}
    />
  );
}

export function ProjectTag({ path }: { readonly path: string }) {
  const projects = useProjects();
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1 text-ui-sm text-ink-mute"
      {...hintTooltipProps(path)}
    >
      <FolderGlyph
        isExpanded={false}
        className="ui-icon-12 shrink-0 text-ink-mute"
      />
      <span className="min-w-0 truncate">{projects.name(path)}</span>
    </span>
  );
}

export function ProjectPicker({ item }: { readonly item: FollowUp }) {
  const { engine } = useSupervisor();
  const run = useRun();
  const projects = useProjects();
  const isReadonly = useIsReadonly();
  return (
    <div onClick={(event) => event.stopPropagation()}>
      <Listbox
        label="项目"
        placeholder="选择项目"
        value={item.project}
        options={projects.options(item.project)}
        disabled={isReadonly}
        onChange={(project) =>
          void run(engine.edit(item.id, { project }, "user"))
        }
      />
    </div>
  );
}

/** 开始前写明用哪个会话或工作流，随时能换。 */
export function ArrangementPicker({
  item,
  isField,
}: {
  readonly item: FollowUp;
  readonly isField?: boolean;
}) {
  const { engine, finder, workflows } = useSupervisor();
  const run = useRun();
  const isReadonly = useIsReadonly();
  const hasWorkflows = useStore(workflows.options, ({ length }) => length > 0);
  if (
    (!finder.isAvailable && !hasWorkflows && !item.workflow) ||
    isStarted(item) ||
    (item.status !== "proposed" && item.status !== "queued")
  )
    return null;
  return (
    <SessionPicker
      project={item.project}
      value={item}
      exceptId={item.id}
      isField={isField}
      disabled={isReadonly}
      references={{
        value: item.references ?? [],
        onChange: (references) =>
          void run(engine.edit(item.id, { references }, "user")),
      }}
      onChange={({ arrangement, workflow }) =>
        void run(
          engine.edit(
            item.id,
            workflow ? { workflow } : { arrangement: arrangement ?? null },
            "user",
          ),
        )
      }
    />
  );
}

/** 关联的待办；待办删掉后不再显示。 */
export function TaskLink({ taskId }: { readonly taskId: string }) {
  const { taskBoard, openTask } = useSupervisor();
  const task = useStore(taskBoard.store, (state) =>
    state.tasks.find((item) => item.id === taskId),
  );
  if (!task) return null;
  return (
    <IconButton
      iconSize="dialog"
      type="button"
      aria-label={`打开待办：${task.title}`}
      {...hintTooltipProps(`待办：${task.title}`)}
      onClick={(event) => {
        event.stopPropagation();
        openTask(taskId);
      }}
      className={iconActionClass}
    >
      <KanbanIcon className="ui-icon-16" />
    </IconButton>
  );
}
