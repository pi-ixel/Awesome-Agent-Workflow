/** 自动化：到点自己开工的定时任务，和会话停下之后要不要接着推进。 */
import { useState } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../../shared/ui/Callout.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { IntegerSettingInput } from "../../../../shared/ui/SettingsPageParts.tsx";
import { ActionButton, ToggleSwitch } from "../../../../shared/ui/controls.tsx";
import {
  HandIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
} from "../../../../shared/ui/icons.tsx";
import type {
  ScheduledTask,
  TaskTrigger,
} from "../../../scheduledTasks/service.ts";
import { hasTool, mainBot } from "../../bots/model.ts";
import { executorOf } from "../../schedules/executor.ts";
import { maxPushes } from "../../works/runner.ts";
import { limit } from "../../works/wake.ts";
import { iconClass } from "../parts.tsx";
import { useRun, useSchedules, useSupervisor } from "../supervisorHooks.ts";
import {
  Block,
  OpenRow,
  RemoveAction,
  Row,
  type SectionProps,
} from "./blocks.tsx";

const icon = "ui-icon-16";

export function AutoSettings({ bot, onEdit }: SectionProps) {
  // 不开会话的，工作都由自己做完，没有停下来要不要继续的事。
  const hasSessions = bot.id === mainBot || hasTool(bot, "works");
  const value = <Field extends "isAuto" | "dailyLimit">(
    field: Field,
    after: (typeof bot)[Field],
  ) => void onEdit({ kind: "value", field, before: bot[field], after });
  return (
    <>
      <Timers botId={bot.id} />
      {hasSessions && (
        <Block title="自动推进">
          <Row
            icon={<PlayIcon className={icon} />}
            label="会话停止后自动继续"
            about={
              bot.isAuto
                ? "会话停止后，核对结果并安排后续工作"
                : "会话停止后仅通知你，由你决定是否继续"
            }
          >
            <ToggleSwitch
              label="会话停止后自动继续"
              checked={bot.isAuto}
              onChange={(isAuto) => value("isAuto", isAuto)}
            />
          </Row>
          {bot.isAuto && (
            <Row
              icon={<RefreshIcon className={icon} />}
              label="每日次数上限"
              about="达到上限后暂停，并询问你是否继续"
            >
              <IntegerSettingInput
                key={bot.dailyLimit}
                label="每日自动推进次数上限"
                value={bot.dailyLimit}
                min={1}
                max={500}
                round={Math.round}
                emptyValue={60}
                blurOnEnter
                onChange={(dailyLimit) => value("dailyLimit", dailyLimit)}
              />
            </Row>
          )}
          <Row
            icon={<HandIcon className={icon} />}
            label="自动停止条件"
            about={`连续 ${limit.quietMs / 60_000} 分钟无响应、单次运行满 ${limit.totalMs / 60_000} 分钟，或连续 ${maxPushes} 次推进没有新进展时停止，并通知你`}
          />
        </Block>
      )}
    </>
  );
}

/** 新建和编辑用应用里定时任务的弹窗，和那边是同一份。 */
function Timers({ botId }: { readonly botId: string }) {
  const { scheduledTasks } = useSupervisor();
  const { TaskEditor } = scheduledTasks;
  const error = useStore(scheduledTasks.store, (state) => state.error);
  const { tasks, runs } = useSchedules(botId);
  const [editing, setEditing] = useState<ScheduledTask | "new" | null>(null);
  const shown = tasks.filter(({ deleted }) => !deleted);
  return (
    <Block
      title="定时任务"
      action={
        shown.length > 0 && (
          <IconButton
            iconSize="compact"
            aria-label="添加定时任务"
            data-hint="添加"
            className={iconClass}
            onClick={() => setEditing("new")}
          >
            <PlusIcon className="ui-icon-14" />
          </IconButton>
        )
      }
    >
      {error && <Callout tone="danger" title={error} className="mb-2" />}
      {!shown.length && <AddTimer onClick={() => setEditing("new")} />}
      <ul>
        {shown.map((task) => (
          <TaskRow
            key={task.id}
            task={task}
            isRunning={runs.some(
              ({ taskId, status }) =>
                taskId === task.id &&
                (status === "running" || status === "waiting"),
            )}
            onEdit={() => setEditing(task)}
          />
        ))}
      </ul>
      {editing && (
        <TaskEditor
          executor={executorOf(botId === mainBot ? undefined : botId)}
          task={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Block>
  );
}

/** 一条都没有时占一整行，点了就加。 */
export const AddTimer = ({ onClick }: { readonly onClick: () => void }) => (
  <ActionButton
    tone="ghost"
    className="min-h-14 w-full rounded-popover! border border-dashed border-line-strong text-ui-base"
    leadingIcon={<PlusIcon className="ui-icon-16" />}
    onClick={onClick}
  >
    添加定时任务
  </ActionButton>
);

/** 「工作日 18:00」拆成大的时刻和小的重复方式；不是按时间的整句写。 */
export function TimerClock({ schedule }: { readonly schedule: TaskTrigger }) {
  const { scheduledTasks } = useSupervisor();
  const text = scheduledTasks.scheduleText(schedule);
  const [, repeat = text, clock = ""] =
    /^(.*) (\d{1,2}:\d{2})$/.exec(text) ?? [];
  return (
    <span className="flex w-24 shrink-0 flex-col">
      {clock && (
        <span className="text-ui-lg leading-tight font-semibold text-ink tabular-nums">
          {clock}
        </span>
      )}
      <span className="truncate text-ui-sm text-ink-mute">{repeat}</span>
    </span>
  );
}

function TaskRow({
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
  return (
    <li className="group flex min-h-14 items-center gap-2 border-t border-line first:border-t-0">
      <OpenRow
        hint={task.prompt}
        className={`min-h-13 gap-4 ${task.enabled ? "" : "opacity-50"}`}
        onOpen={onEdit}
        actions={
          <>
            <IconButton
              iconSize="compact"
              aria-label={`立即运行 ${task.name}`}
              data-hint="立即运行"
              disabled={isRunning}
              className={iconClass}
              onClick={() => void run(scheduledTasks.runNow(task.id))}
            >
              <PlayIcon className="ui-icon-14" />
            </IconButton>
            <RemoveAction
              label={task.name}
              onRemove={() =>
                void run(scheduledTasks.change(task.id, { deleted: true }))
              }
            />
          </>
        }
      >
        <TimerClock schedule={task.schedule} />
        <span className="min-w-0 text-ui-base text-ink [overflow-wrap:anywhere]">
          {task.name}
        </span>
      </OpenRow>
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
