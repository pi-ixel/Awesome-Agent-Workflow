/** 跟进项在卡片和详情里共用的部分：状态、摘要、操作、项目和关联。 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ActionButton,
  Badge,
  keyboardFocusClass,
  Listbox,
  Spinner,
} from "../../../shared/ui/controls.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import {
  BanIcon,
  FolderGlyph,
  KanbanIcon,
  MessageCircleIcon,
  PauseIcon,
  WorkflowIcon,
} from "../../../shared/ui/icons.tsx";
import {
  canReply,
  isStarted,
  statusText,
  type FollowUp,
} from "../followUps/state.ts";
import type { WorkflowSource } from "../workflows/source.ts";
import { SessionPicker } from "./SessionPicker.tsx";
import {
  useIsReadonly,
  useProjects,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

const iconActionClass = `rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink ${keyboardFocusClass}`;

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

/** 标题前的状态：在忙时转圈，其余是一枚标记。 */
export function StatusMark({ item }: { readonly item: FollowUp }) {
  if (item.pendingLook || item.status === "running")
    return (
      <span
        role="status"
        aria-label={statusText(item)}
        {...hintTooltipProps(statusText(item))}
        className="flex shrink-0 items-center self-center text-ink-mute"
      >
        <Spinner className="ui-icon-14" />
      </span>
    );
  const tone =
    item.status === "proposed"
      ? "info"
      : item.status === "review"
        ? item.result?.isReported
          ? "ok"
          : "warn"
        : item.status === "attention"
          ? item.attention === "waiting" || item.attention === "stalled"
            ? "warn"
            : "danger"
          : "neutral";
  return (
    <span className="flex shrink-0">
      <Badge tone={tone} compact>
        {statusText(item)}
      </Badge>
    </span>
  );
}

/** 在忙什么、多久了。 */
export function BusyNote({ item }: { readonly item: FollowUp }) {
  const text = item.pendingLook ? (
    statusText(item)
  ) : item.status === "running" && item.startedAt ? (
    <Elapsed since={item.startedAt} />
  ) : null;
  return text ? (
    <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
      {text}
    </span>
  ) : null;
}

/** 完成标准逐条列出；limit 之外的只写还有几条。 */
export function Criteria({
  text,
  limit = Infinity,
}: {
  readonly text: string;
  readonly limit?: number;
}) {
  const lines = text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*·•]|\d+[.、)])\s*/, "").trim())
    .filter(Boolean);
  if (lines.length < 2) return lines[0] ?? null;
  return (
    <ul className="flex flex-col gap-0.5">
      {lines.slice(0, limit).map((line, index) => (
        <li key={index} className="flex gap-1.5">
          <span aria-hidden="true" className="text-ink-mute">
            ·
          </span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{line}</span>
        </li>
      ))}
      {lines.length > limit && (
        <li className="text-ink-mute">还有 {lines.length - limit} 条</li>
      )}
    </ul>
  );
}

/** 主操作：每种状态下人最可能要做的那一件事。 */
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
  const button = (
    label: string,
    action: () => Promise<unknown>,
    tone: "primary" | "secondary" = "primary",
    disabled = false,
    hint?: string,
  ) => (
    <ActionButton
      key={label}
      // Supervisor 还在看时不用人管，只留入口。
      tone={item.pendingLook ? "secondary" : tone}
      size="compact"
      type="button"
      disabled={disabled || isReadonly}
      data-hint={hint}
      onClick={(event) => {
        event.stopPropagation();
        void run(action());
      }}
    >
      {label}
    </ActionButton>
  );
  const handBack = () =>
    isOverseen && item.isTakenOver && !item.run
      ? button(
          "交还",
          () => engine.handBack(item.id),
          "secondary",
          false,
          "你在会话里发过消息，Supervisor 让开了；交还后它接着跟进",
        )
      : null;
  const pause = () =>
    isDetail ? button("暂停", () => engine.pause(item.id), "secondary") : null;
  const reply = (label: string, tone: "primary" | "secondary") =>
    button(
      label,
      () => {
        store.setState({ replying: item.id });
        return Promise.resolve();
      },
      tone,
    );
  switch (item.status) {
    case "proposed":
      return button(
        "开始",
        () => engine.start(item.id),
        "primary",
        !item.project,
      );
    case "queued":
      return button("立即开始", () => engine.start(item.id, true), "secondary");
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
            ? reply("回答", "primary")
            : (item.attention === "waiting" ||
                  item.attention === "stalled" ||
                  item.isStuck) &&
                (session ?? workflowRun)
              ? button("去处理", () => {
                  if (session) return openSession(session);
                  openRun(workflows, workflowRun);
                  return Promise.resolve();
                })
              : button(item.attention === "unsent" ? "重新发送" : "重试", () =>
                  engine.retry(item.id),
                )}
        </>
      );
    }
    case "review": {
      const isReported = item.result?.isReported === true;
      const complete = button(
        "完成",
        () => engine.complete(item.id),
        isReported ? "primary" : "secondary",
      );
      // 没汇报就停下的，多半要再说一句；汇报了的多半可以验收。
      return (
        <>
          {handBack()}
          {!isReported && complete}
          {canReply(item) &&
            (isReported
              ? reply("继续改", "secondary")
              : reply("回复", "primary"))}
          {isReported && complete}
        </>
      );
    }
    case "paused":
      return button("继续执行", () => engine.resume(item.id));
    default:
      return null;
  }
}

/** 卡片上的暂停：只在会话或工作流正在跑时出现。 */
export function PauseButton({ item }: { readonly item: FollowUp }) {
  const { engine } = useSupervisor();
  const run = useRun();
  const isReadonly = useIsReadonly();
  if (item.status !== "running") return null;
  return (
    <IconButton
      iconSize="compact"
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
      <PauseIcon className="ui-icon-14" />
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
        iconSize="compact"
        type="button"
        aria-label="打开工作流"
        {...hintTooltipProps("打开工作流")}
        onClick={(event) => {
          event.stopPropagation();
          openRun(workflows, item.run);
        }}
        className={iconActionClass}
      >
        <WorkflowIcon className="ui-icon-14" />
      </IconButton>
    );
  if (!session) return null;
  return (
    <IconButton
      iconSize="compact"
      type="button"
      aria-label="打开会话"
      {...hintTooltipProps("打开会话")}
      onClick={(event) => {
        event.stopPropagation();
        void run(openSession(session));
      }}
      className={iconActionClass}
    >
      <MessageCircleIcon className="ui-icon-14" />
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
      label="放弃"
      disabled={isReadonly}
      icon={<BanIcon className="ui-icon-14" />}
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
      className="inline-flex min-w-0 items-center gap-1 rounded-control bg-surface-hover px-1.5 py-0.5 text-ui-sm text-ink-soft"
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
