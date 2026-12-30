/** 一段对话归谁管：Supervisor，或哪个 Bot。Bot 已经删掉的，归 Supervisor。 */
import { mainBot } from "../bots/model.ts";
import type { BotStore } from "../bots/store.ts";
import type { MatterStore } from "../matters/store.ts";
import { isLeadThread, type Threads } from "./threads.ts";

export const createThreadOwner =
  (deps: {
    readonly bots: Pick<BotStore, "get">;
    readonly matters: Pick<MatterStore, "get">;
    readonly threads: () => Pick<Threads, "get">;
  }) =>
  (threadId: string): string => {
    const id = isLeadThread(threadId)
      ? threadId
      : (deps.matters.get(threadId)?.owner ??
        deps.threads().get(threadId)?.owner ??
        mainBot);
    return deps.bots.get(id) ? id : mainBot;
  };
