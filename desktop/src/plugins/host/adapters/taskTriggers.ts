import type {
  TaskTriggersHost,
  TriggerStatus,
} from "../../../contracts/taskTriggers/types.ts";

export function createTaskTriggersHost(
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
  listen: (start: () => Promise<() => void>) => Promise<() => void>,
): TaskTriggersHost {
  return {
    sync: (watches) => invoke("task_triggers_sync", { watches }),
    check: (taskId) => invoke("task_trigger_check", { taskId }),
    tryOnce: (request) => invoke("task_trigger_try", { ...request }),
    view: (taskId) => invoke("task_trigger_view", { taskId }),
    pending: () => invoke("task_trigger_pending"),
    finish: (seqs) => invoke("task_trigger_finish", { seqs }),
    discard: (taskId) => invoke("task_trigger_discard", { taskId }),
    setHeader: (taskId, header) =>
      invoke("task_trigger_set_header", { taskId, header }),
    forget: (taskId) => invoke("task_trigger_forget", { taskId }),
    draft: (taskId, script) =>
      invoke("task_trigger_draft", { taskId, script }),
    program: () => invoke("task_trigger_program"),
    listenStatus: (receive) =>
      listen(async () => {
        const events = await import("@tauri-apps/api/event");
        return events.listen<TriggerStatus>(
          "aaw://task-trigger-status",
          ({ payload }) => receive(payload),
        );
      }),
    listenEvents: (receive) =>
      listen(async () => {
        const events = await import("@tauri-apps/api/event");
        return events.listen("aaw://task-trigger-events", () => receive());
      }),
  };
}
