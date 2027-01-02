import { useMemo, useSyncExternalStore } from "react";
import { useConversation } from "../../ui/bindings/conversationView.ts";
import type { ReadonlySnapshot } from "../../../../shared/state/readonlySnapshot.ts";
import type { ConversationValues } from "../types.ts";

function visible(state?: ConversationValues) {
  return state &&
    !state.isConnecting &&
    !state.openingSessionId &&
    state.activeSessionId === state.taskSnapshot?.sessionId
    ? state.taskSnapshot
    : undefined;
}

/** 只合并运行中原生任务的展示。切换会话、清空、结束和标准计划立即同步。 */
export function useTaskProgress(enabled: boolean) {
  const session = useConversation()?.session;
  const source = enabled ? session : undefined;
  const view = useMemo(() => createTaskView(source), [source]);
  return useSyncExternalStore(view.subscribe, view.read, view.read);
}

function createTaskView(source?: ReadonlySnapshot<ConversationValues>) {
  let shown = visible(source?.getState());
  return {
    read: () => shown,
    subscribe: (notify: () => void) => {
      if (!source) return () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      function publish() {
        clearTimeout(timer);
        timer = undefined;
        const next = visible(source?.getState());
        if (next === shown) return;
        shown = next;
        notify();
      }
      const unsubscribe = source.subscribe((state, previous) => {
        const next = visible(state);
        if (
          next === visible(previous) &&
          state.isAgentRunning === previous.isAgentRunning
        )
          return;
        if (
          !state.isAgentRunning ||
          !next?.tasks.length ||
          next.standard ||
          shown?.standard ||
          state.activeSessionId !== previous.activeSessionId ||
          state.isConnecting !== previous.isConnecting ||
          state.openingSessionId !== previous.openingSessionId
        ) {
          publish();
        } else {
          // 固定窗口而非防抖，持续更新也不会推迟到回合末尾。
          timer ??= setTimeout(publish, 100);
        }
      });
      publish();
      return () => {
        clearTimeout(timer);
        unsubscribe();
      };
    },
  };
}
