/**
 * 每周复盘：内置的一个定时任务，由 Supervisor 来做。
 *
 * - 只建一次；人改了时间、停用或删掉都照人的来，删掉后不再建；
 * - 数字由 ledger_review 算好，调整只用 ledger_request_permission 提出，等人批准。
 */
import type { ScheduledTasksService } from "../../scheduledTasks/service.ts";
import { executorId } from "./executor.ts";

/** 配置键，要在 host/storage 登记；记着建过的那个任务。 */
export const reviewKey = "aaw-desktop/supervisor-review.v1";

export const reviewTask = {
  name: "每周复盘",
  prompt: [
    "复盘这一周你替我做的决定，看看以后哪些事可以多放手、哪些要多问我。",
    "1. 用 ledger_review 看最近 7 天的数字，按执行环境和类别写一份简短报告：替我定了几件、被撤回或纠正几件，交给我几次、我直接通过、照你的建议回和自己回了话各几次。数字照工具给的写。",
    "2. 我自己回了话的、撤回或纠正后说了原因的，逐条拿我的原话和你的建议比：意思一样的算照建议回；不一样的写明我改了什么。几次都往同一个方向改，说明我有固定的偏好，写出来，问我要不要加进「做事准则」。",
    "3. 再提出调整，每条都用 ledger_request_permission 申请，reason 里写上数字：",
    "- 一类事交给我至少 5 次，都是直接通过、照你的建议回或意思一样，申请这类以后你自己定（kind: decision）；一个环境里这样的类别多，也可以申请调高那个环境的放手程度（kind: stance）。“做完验收”只能靠调高放手程度少问，不按类别申请。",
    "- 一类你自己定的事被撤回或纠正过，申请这类以后要问我（kind: ask）。",
    "- 还在等我决定的、我拒绝过的不要再提，除非有新的依据。",
    "4. 没有值得调整的就只写报告。结果最后用一句话说提了几条申请。",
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
