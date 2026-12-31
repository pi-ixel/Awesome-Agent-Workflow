/**
 * 自己目录里的对话停下来等用户允许或回答：主对话、事项的对话和定时任务的运行。
 * 一般的会话提醒不管私有目录，由这里提醒，才写得清是谁的哪件事，点开也到得了。
 */
import type {
  ScheduledTasksService,
  TaskRun,
} from "../../scheduledTasks/service.ts";
import { ownSchedules } from "../schedules/own.ts";
import type { Threads } from "../threads/threads.ts";

export function watchStopped(deps: {
  readonly threads: Pick<Threads, "store">;
  readonly scheduledTasks: Pick<ScheduledTasksService, "store">;
  readonly onThread: (threadId: string) => void;
  readonly onRun: (run: TaskRun) => void;
}): () => void {
  const isWaiting = ({ status }: TaskRun) => status === "waiting";
  const stops = [
    deps.threads.store.subscribe(({ asking }, previous) => {
      asking
        .filter((id) => !previous.asking.includes(id))
        .forEach((id) => deps.onThread(id));
    }),
    deps.scheduledTasks.store.subscribe((next, previous) => {
      if (next.runs === previous.runs) return;
      const known = new Set(
        ownSchedules(previous)
          .runs.filter(isWaiting)
          .map(({ id }) => id),
      );
      ownSchedules(next)
        .runs.filter((run) => isWaiting(run) && !known.has(run.id))
        .forEach((run) => deps.onRun(run));
    }),
  ];
  return () => stops.forEach((stop) => stop());
}
