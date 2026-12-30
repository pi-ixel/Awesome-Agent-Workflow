/**
 * 可用的工作流。工作流插件可能没有装、晚一点才就绪或中途停用，
 * 这里始终有一份可以读的状态；没有接上时列表是空的。
 */
import { createStore } from "zustand/vanilla";
import type {
  WorkflowDelegation,
  WorkflowOption,
} from "../../workflow/types.ts";

export function createWorkflowSource() {
  const options = createStore<readonly WorkflowOption[]>(() => []);
  const listeners = new Set<() => void>();
  let delegate: WorkflowDelegation | null = null;
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    options,
    current: () => delegate,
    /** 运行的情况变了，或工作流接上、断开了。 */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attach(next: WorkflowDelegation): () => void {
      delegate = next;
      options.setState(next.options.getState(), true);
      const stopOptions = next.options.subscribe((value) =>
        options.setState(value, true),
      );
      const stopRuns = next.subscribe(notify);
      notify();
      return () => {
        stopOptions();
        stopRuns();
        if (delegate !== next) return;
        delegate = null;
        options.setState([], true);
        notify();
      };
    },
  };
}

export type WorkflowSource = ReturnType<typeof createWorkflowSource>;
