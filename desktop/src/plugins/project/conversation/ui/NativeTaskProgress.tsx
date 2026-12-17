import { useId, useState } from "react";
import {
  ChevronRightIcon,
  ClockIcon,
  PauseIcon,
  TriangleAlertIcon,
} from "../../../../shared/ui/icons.tsx";
import { ProgressBar } from "../../../../shared/ui/controls.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../../shared/ui/TreeMotion.tsx";
import { taskLabel } from "../sessionStatusModel.ts";
import type { SessionTask } from "../sessionTasks.ts";
import { EntryStatusIcon } from "./PlanCard.tsx";

export function TaskIndicator({ label }: { label: string }) {
  if (label === "已中断")
    return (
      <TriangleAlertIcon
        aria-label={label}
        className="ui-icon-14 shrink-0 text-danger-ink"
      />
    );
  if (label === "已暂停")
    return (
      <PauseIcon
        aria-label={label}
        className="ui-icon-14 shrink-0 text-ink-mute"
      />
    );
  if (label === "等待继续")
    return (
      <ClockIcon
        aria-label={label}
        className="ui-icon-14 shrink-0 text-ink-mute"
      />
    );
  return (
    <EntryStatusIcon
      status={
        label === "已完成"
          ? "completed"
          : label === "进行中"
            ? "in_progress"
            : "pending"
      }
    />
  );
}

export function NativeTaskProgress({
  tasks,
}: {
  tasks: readonly SessionTask[];
}) {
  const branchId = useId();
  const [expanded, setExpanded] = useState(false);
  const completed = tasks.filter((task) => task.status === "completed");
  function rows(entries: readonly SessionTask[]) {
    if (!entries.length) return null;
    return (
      <ol className="space-y-2 px-2 py-1">
        {entries.map((task) => (
          <li
            key={task.id}
            className="flex items-start gap-2 text-ui-sm leading-snug"
          >
            <TaskIndicator label={taskLabel(task)} />
            <span
              className={`line-clamp-2 min-w-0 break-words ${task.status === "completed" ? "text-ink-faint line-through" : "text-ink-soft"}`}
            >
              {task.subject}
            </span>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <>
      <div className="flex px-2 pb-2 pt-1">
        <ProgressBar
          label="任务完成进度"
          value={completed.length}
          max={tasks.length}
          className="h-1 w-full"
        />
      </div>
      <div className="max-h-[min(40dvh,16rem)] overflow-y-auto overscroll-contain">
        {rows(tasks.filter((task) => task.status !== "completed"))}
        {completed.length > 0 && (
          <>
            <NavigationRow
              layout="tree"
              aria-controls={branchId}
              aria-expanded={expanded}
              className="text-ink-mute"
              onClick={() => setExpanded(!expanded)}
            >
              <ChevronRightIcon
                aria-hidden="true"
                className={`ui-icon-12 ${treeChevronClass} ${expanded ? "rotate-90" : ""}`}
              />
              <span>已完成 {completed.length} 项</span>
            </NavigationRow>
            <TreeBranch id={branchId} open={expanded}>
              {rows(completed)}
            </TreeBranch>
          </>
        )}
      </div>
    </>
  );
}
