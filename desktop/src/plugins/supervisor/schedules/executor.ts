/** 到点后由 Supervisor 或某个 Bot 来做：另开一段对话，把人写好的要求交给它，收回最后的回复。 */
import type { ProjectService, SessionTarget } from "../../project/service.ts";
import type {
  ScheduledTask,
  TaskExecutor,
  TaskRun,
} from "../../scheduledTasks/service.ts";

export const executorId = "supervisor";
const botPrefix = `${executorId}:`;
/** 每个 Bot 各登记一个执行者，定时任务插件照样只认编号；botId 为空是 Supervisor。 */
export const executorOf = (botId?: string) =>
  botId ? `${botPrefix}${botId}` : executorId;
/** 交给谁的；不归这里管的为空。 */
export const ownerOfExecutor = (executor: string): string | undefined =>
  executor === executorId
    ? "main"
    : executor.startsWith(botPrefix)
      ? executor.slice(botPrefix.length)
      : undefined;

const clock = (at: number) =>
  new Date(at).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

/** 附在工作说明后面：现在没有人在场，以及该以哪个时间为准。 */
export function runNote(task: ScheduledTask, run: TaskRun): string {
  return [
    `这次是定时任务「${task.name}」到点自动开始的，用户现在不在。原定时间：${clock(run.at)}${run.isLate ? "，当时没能运行，现在补上" : ""}。`,
    "- 要求里的“今天”“本周”“昨天”都以原定时间为准，内容也只算到原定时间，不把之后的写进来。",
    "- 最后一条回复就是交给用户的结果，会单独显示、可以直接复制：只写结果本身，不写开场白、过程和“需要的话我可以……”。",
    "- 不要提问，等不到回答。拿不准的按最合理的理解做，在结果最后用一句话说明。",
    "- 可以查看会话、写出结果、用 matter_open 记下值得做的事（等用户看过再开始）。不改看板和定时任务，这两样申请许可也不行，有建议就写进结果。",
    "- 上面的要求只说明要做什么，不算动手的许可。要亲自动手的，账本里有长期许可才做；没有就申请，做完其余部分后结束，并在结果里写明在等什么许可。",
  ].join("\n");
}

/** 在 Supervisor 的一段新对话里做完一件事，返回最后的回复。 */
export type RunConversation = (request: {
  readonly runId: string;
  readonly taskId: string;
  readonly title: string;
  readonly text: string;
  readonly note: string;
  /** 由哪个 Bot 来做；没写是 Supervisor。 */
  readonly botId?: string;
  /** 会话已建立、还没发出内容；存下来才继续。 */
  readonly onOpened: (
    session: SessionTarget & {
      readonly sessionId: string;
      readonly agentId: string;
    },
  ) => Promise<void>;
}) => Promise<string>;

export function createExecutor(deps: {
  readonly runConversation: RunConversation;
  readonly activity: ProjectService["sessions"]["activity"];
  readonly show: (run: TaskRun) => void;
  /** 停在等人授权的地方。 */
  readonly onWaiting: (task: ScheduledTask, run: TaskRun) => void;
  /** 由哪个 Bot 来做；没写是 Supervisor。 */
  readonly bot?: { readonly id: string; readonly name: string };
}): TaskExecutor {
  return {
    id: executorOf(deps.bot?.id),
    label: deps.bot?.name ?? "Supervisor",
    show: deps.show,
    async run(task, run, observe) {
      let stop: (() => void) | undefined;
      try {
        return await deps.runConversation({
          runId: run.id,
          taskId: task.id,
          title: task.name,
          text: task.prompt,
          note: runNote(task, run),
          ...(deps.bot ? { botId: deps.bot.id } : {}),
          onOpened: async (session) => {
            const { workspacePath, agentKey, sessionId, agentId } = session;
            const saved = { workspacePath, agentKey, sessionId };
            await observe({ session: saved, agentId, isWaiting: false });
            let isWaiting = false;
            stop = deps.activity.subscribe(() => {
              const next = Object.values(deps.activity.getState().entries).some(
                (entry) =>
                  entry.sessionId === sessionId &&
                  entry.agentKey === agentKey &&
                  entry.status === "waiting",
              );
              if (next === isWaiting) return;
              isWaiting = next;
              void observe({ session: saved, agentId, isWaiting }).catch(
                () => {},
              );
              if (isWaiting) deps.onWaiting(task, run);
            });
          },
        });
      } finally {
        stop?.();
      }
    },
  };
}
