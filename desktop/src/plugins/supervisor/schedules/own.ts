/** 定时任务插件里交给 Supervisor 的那些任务和运行；别人的不看也不动。 */
import type {
  ScheduledTask,
  ScheduledTasksService,
  TaskRun,
} from "../../scheduledTasks/service.ts";
import { executorId } from "./executor.ts";

export function ownSchedules({
  tasks,
  runs,
}: {
  readonly tasks: readonly ScheduledTask[];
  readonly runs: readonly TaskRun[];
}) {
  const own = tasks.filter((task) => task.executor === executorId);
  const ids = new Set(own.map(({ id }) => id));
  return { tasks: own, runs: runs.filter((run) => ids.has(run.taskId)) };
}

/** 记进账本时比较改了什么。 */
export const scheduleFields = (
  scheduledTasks: Pick<ScheduledTasksService, "store" | "scheduleText">,
) =>
  new Map(
    ownSchedules(scheduledTasks.store.getState())
      .tasks.filter((task) => !task.deleted)
      .map((task) => [
        task.id,
        {
          title: task.name,
          fields: {
            名称: task.name,
            时间: scheduledTasks.scheduleText(task.schedule),
            要求: task.prompt,
            状态: task.enabled ? "启用" : "停用",
          },
        },
      ]),
  );
