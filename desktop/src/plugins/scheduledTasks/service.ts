import type { ComponentType } from "react";
import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { TaskSchedule, TaskTrigger } from "./scheduler/schedule.ts";
import type { RunSession, ScheduledTask, Scheduler, TaskInput, TaskRun } from "./scheduler/state.ts";

export type { RunSession, ScheduledTask, TaskInput, TaskRun, TaskSchedule, TaskTrigger };

/**
 * 到点后由别的插件来做：定时任务只管计时、补跑、记录和提醒，不了解它怎么做。
 * 交给执行者的任务错过了会补最近一次。
 */
export interface TaskExecutor {
  readonly id: string;
  readonly label: string;
  /** 做完返回结果文字，没做成时抛出原因；开始后尽早报告会话，等人处理时报告 waiting。 */
  run(
    task: ScheduledTask,
    run: TaskRun,
    observe: (state: { readonly session: RunSession; readonly agentId: string; readonly isWaiting: boolean }) => Promise<void>,
  ): Promise<string>;
  /** 打开这一次的结果。 */
  show(run: TaskRun): void;
}

export interface TaskEditorProps {
  readonly task?: ScheduledTask;
  /** 新建时固定由它来做，不再选择。 */
  readonly executor?: string;
  readonly onClose: () => void;
}

export interface ScheduledTasksService extends Omit<Scheduler, "dispose" | "store"> {
  /** 只读；要改用下面的操作。 */
  readonly store: ReadonlySnapshot<ReturnType<Scheduler["store"]["getState"]>>;
  registerExecutor(executor: TaskExecutor): () => void;
  scheduleText(schedule: TaskTrigger): string;
  /** 下次运行的时间；停用、删除或不再触发时为 null。 */
  nextAt(task: ScheduledTask): number | null;
  readonly TaskEditor: ComponentType<TaskEditorProps>;
}

declare module "cordis" {
  interface Context {
    scheduledTasks: ScheduledTasksService;
  }
}
