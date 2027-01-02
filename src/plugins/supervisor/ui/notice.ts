/** 提示点什么时候亮：有要处理的、有没看过的回复。点开看过就灭，有新情况再亮。 */
import type { ScheduledTasksService } from "../../scheduledTasks/service.ts";
import type { WorkbenchContributions } from "../../workbench/types.ts";
import type { Ledger } from "../ledger/ledger.ts";
import { isOpen, type Matter } from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import { ownSchedules } from "../schedules/own.ts";
import {
  isLeadThread,
  type Threads,
  type ThreadsState,
} from "../threads/threads.ts";

/** 对话里有用户没看过的回复。 */
export const isUnread = ({ threads }: ThreadsState, threadId: string) =>
  threads[threadId]?.isUnread === true;

export const hasNotice = (state: ThreadsState, matter: Matter) =>
  isOpen(matter) &&
  (matter.isUnseen === true ||
    state.asking.includes(matter.id) ||
    isUnread(state, matter.id));

/** 没看过的有几处，图标上就是几。 */
export function createUnread(deps: {
  readonly matters: Pick<MatterStore, "store">;
  readonly threads: Pick<Threads, "store">;
  readonly ledger: Pick<Ledger, "store">;
  readonly scheduledTasks: Pick<ScheduledTasksService, "store">;
}): NonNullable<WorkbenchContributions["sidebar"]["unread"]> {
  const { matters, threads, ledger, scheduledTasks } = deps;
  return {
    getCount() {
      const state = threads.store.getState();
      return (
        matters.store
          .getState()
          .items.filter((matter) => hasNotice(state, matter)).length +
        // 和 Supervisor、和每个 Bot 的主对话。
        Object.keys(state.threads).filter(
          (id) =>
            isLeadThread(id) &&
            (state.asking.includes(id) || isUnread(state, id)),
        ).length +
        ledger.store
          .getState()
          .permissions.filter(({ status }) => status === "pending").length +
        ownSchedules(scheduledTasks.store.getState()).runs.filter(
          ({ unread }) => unread,
        ).length
      );
    },
    subscribe(listener) {
      const stops = [
        matters.store.subscribe((next, previous) => {
          if (next.items !== previous.items) listener();
        }),
        ledger.store.subscribe((next, previous) => {
          if (next.permissions !== previous.permissions) listener();
        }),
        threads.store.subscribe((next, previous) => {
          if (
            next.asking !== previous.asking ||
            next.threads !== previous.threads
          )
            listener();
        }),
        scheduledTasks.store.subscribe((next, previous) => {
          if (next.runs !== previous.runs) listener();
        }),
      ];
      return () => stops.forEach((stop) => stop());
    },
  };
}
