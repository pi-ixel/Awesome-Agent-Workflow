/** 定时任务：到点由 Supervisor 做的事，和每次的结果。 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import {
  ActionButton,
  Badge,
  Spinner,
  ToggleSwitch,
} from "../../../shared/ui/controls.tsx";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  MessageCircleIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from "../../../shared/ui/icons.tsx";
import type { ScheduledTask, TaskRun } from "../../scheduledTasks/service.ts";
import { executorId } from "../schedules/executor.ts";
import { PendingPermissions } from "./LedgerView.tsx";
import { useRun, useSchedules, useSupervisor } from "./supervisorHooks.ts";

const iconClass =
  "rounded-control text-ink-soft hover:bg-surface-hover hover:text-ink";
const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0);
/** 约好的时间：近的写今天、明天，远的写日期。 */
const planTime = (at: number) => {
  const days = Math.round((dayStart(at) - dayStart(Date.now())) / 86_400_000);
  const date = new Date(at);
  const day =
    ({ [-1]: "昨天", 0: "今天", 1: "明天" } as Record<number, string>)[days] ??
    `${date.getMonth() + 1}月${date.getDate()}日`;
  return `${day} ${date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
};
const isActive = ({ status }: TaskRun) =>
  status === "running" || status === "waiting";

export function SchedulesView({ actions }: { readonly actions: ReactNode }) {
  const { scheduledTasks, store } = useSupervisor();
  const { TaskEditor } = scheduledTasks;
  const loadError = useStore(scheduledTasks.store, (state) => state.error);
  const pageError = useStore(store, (state) => state.error);
  const { tasks, runs } = useSchedules();
  const [editing, setEditing] = useState<ScheduledTask | "new" | null>(null);
  const rules = tasks.filter((task) => !task.deleted);
  const nameOf = (run: TaskRun) =>
    tasks.find((task) => task.id === run.taskId)?.name ?? "";
  const error = loadError || pageError;
  return (
    <section
      aria-label="定时任务"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <PageHeader
        className="shrink-0 px-6 pt-5 pb-4"
        title="定时任务"
        actions={
          <>
            <ActionButton
              tone="secondary"
              size="compact"
              type="button"
              leadingIcon={<PlusIcon className="ui-icon-14" />}
              onClick={() => setEditing("new")}
            >
              新建
            </ActionButton>
            {actions}
          </>
        }
      />
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mx-6 mb-3"
          onDismiss={
            loadError ? undefined : () => store.setState({ error: "" })
          }
        />
      )}
      <PendingPermissions />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        {rules.length > 0 ? (
          <ul
            aria-label="已安排"
            className="divide-y divide-line rounded-popover border border-line bg-surface"
          >
            {rules.map((task) => (
              <RuleRow
                key={task.id}
                task={task}
                isRunning={runs.some(
                  (run) => run.taskId === task.id && isActive(run),
                )}
                onEdit={() => setEditing(task)}
              />
            ))}
          </ul>
        ) : (
          !runs.length && (
            <EmptyState
              icon={<ClockIcon />}
              title="没有定时任务"
              description="在对话里说什么时候做什么，例如「每个工作日 18 点写日报」"
              className="pt-20"
            />
          )
        )}
        {runs.length > 0 && (
          <section aria-label="结果" className="mt-6">
            <h3 className="mb-2 text-ui-caption font-medium text-ink-soft">
              结果
            </h3>
            <ul className="flex flex-col gap-2">
              {runs.map((run) => (
                <RunCard key={run.id} run={run} name={nameOf(run)} />
              ))}
            </ul>
          </section>
        )}
      </div>
      {editing && (
        <TaskEditor
          executor={executorId}
          task={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}

function RuleRow({
  task,
  isRunning,
  onEdit,
}: {
  readonly task: ScheduledTask;
  readonly isRunning: boolean;
  readonly onEdit: () => void;
}) {
  const { scheduledTasks } = useSupervisor();
  const run = useRun();
  const [isConfirming, setConfirming] = useState(false);
  const next = scheduledTasks.nextAt(task);
  return (
    <li className="group flex min-h-12 items-center gap-3 px-3.5 py-2">
      <div className="min-w-0 flex-1">
        <div
          className={`text-ui-caption font-medium [overflow-wrap:anywhere] ${task.enabled ? "text-ink" : "text-ink-mute"}`}
          data-hint={task.prompt}
        >
          {task.name}
        </div>
        <div className="text-ui-sm text-ink-mute tabular-nums">
          {scheduledTasks.scheduleText(task.schedule)}
          {next !== null && ` · 下次${planTime(next)}`}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          iconSize="compact"
          type="button"
          aria-label={`立即运行 ${task.name}`}
          data-hint="立即运行"
          disabled={isRunning}
          className={iconClass}
          onClick={() => void run(scheduledTasks.runNow(task.id))}
        >
          <PlayIcon className="ui-icon-14" />
        </IconButton>
        <IconButton
          iconSize="compact"
          type="button"
          aria-label={`编辑 ${task.name}`}
          data-hint="编辑"
          className={iconClass}
          onClick={onEdit}
        >
          <PencilIcon className="ui-icon-14" />
        </IconButton>
        <ConfirmIconAction
          label="删除"
          icon={<TrashIcon className="ui-icon-14" />}
          confirming={isConfirming}
          setConfirming={setConfirming}
          onConfirm={() =>
            void run(scheduledTasks.change(task.id, { deleted: true }))
          }
        />
      </div>
      <ToggleSwitch
        label={`启用 ${task.name}`}
        checked={task.enabled}
        onChange={(enabled) =>
          void run(scheduledTasks.change(task.id, { enabled }))
        }
      />
    </li>
  );
}

function RunCard({
  run: item,
  name,
}: {
  readonly run: TaskRun;
  readonly name: string;
}) {
  const { scheduledTasks, openRunChat } = useSupervisor();
  const openedRun = useStore(scheduledTasks.store, (state) => state.openedRun);
  const run = useRun();
  const isOpen = openedRun === item.id;
  const { result, error } = item;
  const isStopped = item.status === "failed" || item.status === "interrupted";
  const detailId = `supervisor-run-${item.id}`;
  return (
    <li
      data-run={item.id}
      className="rounded-popover border border-line bg-surface px-3.5 py-1.5"
    >
      <div className="flex min-h-8 items-center gap-2">
        <NavigationRow
          layout="compound"
          aria-expanded={isOpen}
          aria-controls={detailId}
          className="flex min-w-0 flex-1 items-center gap-2 text-ui-caption"
          onClick={() =>
            isOpen
              ? scheduledTasks.store.setState({ openedRun: null })
              : void run(scheduledTasks.openRunDetails(item.id))
          }
        >
          {isOpen ? (
            <ChevronDownIcon className="ui-icon-14 shrink-0 text-ink-mute" />
          ) : (
            <ChevronRightIcon className="ui-icon-14 shrink-0 text-ink-mute" />
          )}
          <span
            className={`truncate ${item.unread ? "font-semibold text-ink" : "text-ink-soft"}`}
          >
            {name}
          </span>
          <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
            {planTime(item.at)}
          </span>
          {item.unread && (
            <span
              role="img"
              aria-label="未读"
              className="size-1.5 shrink-0 rounded-pill bg-brand"
            />
          )}
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
            {item.isLate && (
              <Badge compact>
                {item.missedBefore
                  ? `补跑，之前还错过 ${item.missedBefore} 次`
                  : "补跑"}
              </Badge>
            )}
            {isStopped && (
              <Badge compact tone="danger">
                {item.status === "failed" ? "没做成" : "中断"}
              </Badge>
            )}
            {item.status === "waiting" && (
              <Badge compact tone="warn">
                等你处理
              </Badge>
            )}
          </span>
          {item.status === "running" && <Spinner className="ui-icon-14" />}
        </NavigationRow>
        <div className="flex shrink-0 items-center gap-0.5">
          {result && <CopyButton iconOnly size="md" getText={() => result} />}
          {isStopped && (
            <IconButton
              iconSize="compact"
              type="button"
              aria-label="重新运行"
              data-hint="重新运行"
              className={iconClass}
              onClick={() =>
                void run(scheduledTasks.runNow(item.taskId, item.at))
              }
            >
              <RefreshIcon className="ui-icon-14" />
            </IconButton>
          )}
          {item.session && (
            <IconButton
              iconSize="compact"
              type="button"
              aria-label="打开对话"
              data-hint="打开对话"
              className={iconClass}
              onClick={() => void run(openRunChat(item))}
            >
              <MessageCircleIcon className="ui-icon-14" />
            </IconButton>
          )}
        </div>
      </div>
      {isOpen && (
        <div
          id={detailId}
          className="border-t border-line py-3 text-ui-caption [overflow-wrap:anywhere]"
        >
          {result ? (
            <MarkdownView text={result} />
          ) : (
            <p className="text-ink-mute">
              {error ||
                (item.status === "waiting"
                  ? "在等你授权"
                  : isActive(item)
                    ? "正在运行"
                    : "结果在对话里")}
            </p>
          )}
        </div>
      )}
    </li>
  );
}
