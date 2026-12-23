/** 事件任务交给界面的入口；没有原生宿主时不提供，只剩按时间触发。 */
import type { TaskTriggersHost } from "../../../contracts/taskTriggers/types.ts";
import type { Scheduler, TaskInput } from "../scheduler/state.ts";
import type { EventListener } from "./listener.ts";
import type { ScriptAssistant } from "./scriptAssistant.ts";

export interface EventTasks {
  readonly host: Pick<TaskTriggersHost, "check" | "tryOnce" | "view" | "program">;
  readonly pickFolder?: () => Promise<string | null>;
  readonly listener: EventListener;
  readonly assistant: ScriptAssistant;
  /** 先存请求头再存任务：任务一保存就会开始监听。 */
  save(input: TaskInput, id: string | undefined, header: string | undefined, enabled?: boolean): Promise<string>;
}

export function createEventTasks(deps: {
  readonly host: TaskTriggersHost;
  readonly pickFolder?: () => Promise<string | null>;
  readonly scheduler: Pick<Scheduler, "save">;
  readonly listener: EventListener;
  readonly assistant: ScriptAssistant;
}): EventTasks {
  const { host, pickFolder, scheduler, listener, assistant } = deps;
  return {
    host,
    pickFolder,
    listener,
    assistant,
    async save(input, id, header, enabled) {
      const { schedule } = input;
      if (schedule.kind !== "http" || header === undefined) return scheduler.save(input, id, enabled);
      const taskId = id ?? crypto.randomUUID();
      const value = header.trim();
      await host.setHeader(taskId, value || null);
      const saved = await scheduler.save({ ...input, schedule: { ...schedule, hasHeader: value !== "" } }, taskId, enabled);
      if (id) await host.check(id);
      return saved;
    },
  };
}
