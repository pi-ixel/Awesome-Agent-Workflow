/** 已安排的任务：到点由它做的事；新建和编辑用应用里定时任务的弹窗。 */
import { useState } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../../shared/ui/Callout.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { ToggleSwitch } from "../../../../shared/ui/controls.tsx";
import {
  PencilIcon,
  PlayIcon,
  PlusIcon,
} from "../../../../shared/ui/icons.tsx";
import type { ScheduledTask } from "../../../scheduledTasks/service.ts";
import { executorId } from "../../schedules/executor.ts";
import { iconClass } from "../parts.tsx";
import { useRun, useSchedules, useSupervisor } from "../supervisorHooks.ts";
import { Block, RemoveAction, rowActionsClass } from "./blocks.tsx";

export function ScheduleSettings() {
  const { scheduledTasks } = useSupervisor();
  const { TaskEditor } = scheduledTasks;
  const error = useStore(scheduledTasks.store, (state) => state.error);
  const { tasks, runs } = useSchedules();
  const [editing, setEditing] = useState<ScheduledTask | "new" | null>(null);
  return (
    <Block
      title="已安排的任务"
      action={
        <IconButton
          iconSize="compact"
          aria-label="新建"
          data-hint="新建"
          className={iconClass}
          onClick={() => setEditing("new")}
        >
          <PlusIcon className="ui-icon-14" />
        </IconButton>
      }
    >
      {error && <Callout tone="danger" title={error} className="mb-2" />}
      <ul>
        {tasks
          .filter(({ deleted }) => !deleted)
          .map((task) => (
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
          executor={executorId}
          task={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Block>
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
  // 「工作日 18:00」拆成大的时刻和小的重复方式；不是按时间的整句写。
  const text = scheduledTasks.scheduleText(task.schedule);
  const [, repeat = text, clock = ""] =
    /^(.*) (\d{1,2}:\d{2})$/.exec(text) ?? [];
  return (
    <li className="group flex min-h-14 items-center gap-2 border-t border-line first:border-t-0">
      <NavigationRow
        layout="compound"
        data-hint={task.prompt}
        className={`min-h-13 items-center gap-4 ${task.enabled ? "" : "opacity-50"}`}
        onClick={onEdit}
      >
        <span className="flex w-24 shrink-0 flex-col">
          {clock && (
            <span className="text-ui-lg leading-tight font-semibold text-ink tabular-nums">
              {clock}
            </span>
          )}
          <span className="truncate text-ui-sm text-ink-mute">{repeat}</span>
        </span>
        <span className="min-w-0 text-ui-base text-ink [overflow-wrap:anywhere]">
          {task.name}
        </span>
      </NavigationRow>
      <span className={rowActionsClass}>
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
        <IconButton
          iconSize="compact"
          aria-label={`编辑 ${task.name}`}
          data-hint="编辑"
          className={iconClass}
          onClick={onEdit}
        >
          <PencilIcon className="ui-icon-14" />
        </IconButton>
        <RemoveAction
          label={task.name}
          onRemove={() =>
            void run(scheduledTasks.change(task.id, { deleted: true }))
          }
        />
      </span>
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
