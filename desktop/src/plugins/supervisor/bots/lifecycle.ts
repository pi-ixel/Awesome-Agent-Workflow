/**
 * 建一个、去掉一个 Bot。配置、先问用户的事、定时任务、手上的事各归各的地方管，
 * 这里只负责一次做全：建的时候都建好，去掉的时候谁也不悬着。
 */
import type {
  ScheduledTask,
  ScheduledTasksService,
  TaskExecutor,
} from "../../scheduledTasks/service.ts";
import type { Ledger } from "../ledger/ledger.ts";
import type { MatterActions } from "../matters/actions.ts";
import { isOpen } from "../matters/model.ts";
import { traced, type MatterStore } from "../matters/store.ts";
import { executorOf } from "../schedules/executor.ts";
import type { Threads } from "../threads/threads.ts";
import { mainBot, type Bot, type BotConfig } from "./model.ts";
import type { BotStore } from "./store.ts";

export interface BotDraft {
  readonly config: BotConfig;
  /** 要先问用户的几类事。 */
  readonly asks: readonly string[];
  readonly timers: readonly (Pick<
    ScheduledTask,
    "name" | "prompt" | "schedule"
  > & {
    /** 接手原来的哪一条：这条建好后去掉它。 */
    readonly replaces?: string;
  })[];
}

export function createBotLifecycle(deps: {
  readonly bots: BotStore;
  readonly ledger: Pick<Ledger, "allow">;
  readonly scheduledTasks: Pick<
    ScheduledTasksService,
    "store" | "save" | "change" | "registerExecutor"
  >;
  readonly matters: MatterStore;
  readonly actions: Pick<MatterActions, "finish">;
  readonly threads: Pick<Threads, "ensure">;
  /** 到点由它来做。 */
  readonly executorFor: (bot: Bot) => TaskExecutor;
}) {
  const { bots, matters, scheduledTasks } = deps;
  const registered = new Map<string, { name: string; stop: () => void }>();

  /** 每个 Bot 登记一个执行者；改了名字的重新登记，定时任务那边显示的也跟着变。 */
  function syncExecutors() {
    const { bots: all, isLoaded } = bots.store.getState();
    if (!isLoaded) return;
    const wanted = all.filter(({ id }) => id !== mainBot);
    for (const [id, { name, stop }] of registered)
      if (!wanted.some((bot) => bot.id === id && bot.name === name)) {
        stop();
        registered.delete(id);
      }
    for (const bot of wanted)
      if (!registered.has(bot.id))
        registered.set(bot.id, {
          name: bot.name,
          stop: scheduledTasks.registerExecutor(deps.executorFor(bot)),
        });
  }
  const unsubscribe = bots.store.subscribe(syncExecutors);

  async function create({ config, asks, timers }: BotDraft): Promise<Bot> {
    // 建好就能干活，标着实习，提醒用户头几次多看、多提意见。
    const bot = await bots.create({ ...config, isTrial: true });
    await deps.threads.ensure(bot.id, bot.name);
    for (const action of asks)
      await deps.ledger.allow({
        action,
        isAsk: true,
        project: null,
        bot: bot.id,
      });
    for (const { replaces, ...timer } of timers) {
      await scheduledTasks.save({
        ...timer,
        executor: executorOf(bot.id),
        project: "",
        agent: "",
        notifications: "all",
      });
      if (replaces) await scheduledTasks.change(replaces, { deleted: true });
    }
    return bot;
  }

  /**
   * 手上没做完的不丢：Supervisor 交来的告诉它不做了，由它另外安排；
   * 用户直接交代的归回 Supervisor。做过的记录都留着。
   */
  async function remove(id: string): Promise<void> {
    const bot = bots.get(id);
    if (!bot || id === mainBot) throw new Error("没有这个 Bot");
    const executor = executorOf(id);
    for (const task of scheduledTasks.store.getState().tasks)
      if (task.executor === executor && !task.deleted)
        await scheduledTasks.change(task.id, { deleted: true });
    for (const matter of matters.store.getState().items) {
      if (matter.owner !== id || !isOpen(matter)) continue;
      if (matter.parent)
        await deps.actions.finish(
          matter.id,
          "dropped",
          `「${bot.name}」已经删除`,
          "supervisor",
        );
      else
        await matters.change(matter.id, (current) => ({
          ...traced(current, {
            at: matters.now(),
            by: "user",
            text: `删除了「${bot.name}」，这件事归 Supervisor`,
          }),
          owner: undefined,
        }));
    }
    await bots.remove(id);
  }

  return {
    create,
    remove,
    dispose: () => {
      unsubscribe();
      for (const { stop } of registered.values()) stop();
      registered.clear();
    },
  };
}

export type BotLifecycle = ReturnType<typeof createBotLifecycle>;
