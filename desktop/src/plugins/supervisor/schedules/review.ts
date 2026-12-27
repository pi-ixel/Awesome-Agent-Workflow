/**
 * 每周复盘：内置的一个定时任务，由 Supervisor 来做。
 *
 * - 只建一次；人改了时间、停用或删掉都照人的来，删掉后不再建；
 * - 数字由 ledger_review 算好；哪类事要不要先问，只提建议，人说了才改。
 */
import type { ScheduledTasksService } from "../../scheduledTasks/service.ts";
import { executorId } from "./executor.ts";

/** 配置键，要在 host/storage 登记；记着建过的那个任务。 */
export const reviewKey = "aaw-desktop/supervisor-review.v1";

export const reviewTask = {
  name: "每周复盘",
  prompt: [
    "复盘这一周你替我做的决定，看看以后哪些事可以多放手、哪些要多问我。",
    "1. 用 ledger_review 看最近 7 天的数字，按类别写一份简短报告：替我定了几件、被撤回或纠正几件，交给我几次、我直接通过、照你的建议回和自己回了话各几次。数字照工具给的写。",
    "2. 我自己回了话的、撤回或纠正后说了原因的，逐条拿我的原话和你的建议比：意思一样的算照建议回；不一样的写明我改了什么。几次都往同一个方向改，说明我有固定的偏好，写出来，问我要不要加进「规则」。",
    "3. 再看先问我的几类事要不要调整，写成建议，每条带上数字：",
    "- 一类事交给我至少 5 次，都是直接通过、照你的建议回或意思一样，建议这类以后不用问。",
    "- 一类你自己定的事被撤回或纠正过，建议这类以后先问我。",
    "4. 只提建议，不要自己改；我说了哪条可以，再用 ledger_ask_first 照我说的改。没有值得调整的就只写报告。",
  ].join("\n"),
} as const;

/** 没建过就建一个，每周五 18:00。 */
export async function seedReview(deps: {
  readonly scheduledTasks: Pick<ScheduledTasksService, "store" | "save">;
  readonly read: () => string | null;
  readonly write: (raw: string) => void;
}): Promise<void> {
  if (deps.read() !== null) return;
  if (deps.scheduledTasks.store.getState().error) return;
  const taskId = await deps.scheduledTasks.save({
    ...reviewTask,
    executor: executorId,
    project: "",
    agent: "",
    schedule: {
      kind: "weekly",
      time: "18:00",
      timeZone: "local",
      weekdays: [5],
    },
    notifications: "all",
  });
  deps.write(JSON.stringify({ taskId }));
}
