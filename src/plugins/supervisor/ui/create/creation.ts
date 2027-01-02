/** 新建 Bot：在一段专门的对话里谈，稿子跟在对话后面；没谈完的离开再回来还在。 */
import { createStore } from "zustand/vanilla";
import type { BotAdvisor, BotIdea } from "../../bots/advisor.ts";
import type { BotLifecycle } from "../../bots/lifecycle.ts";
import { defaultPace, type Bot } from "../../bots/model.ts";
import type { Plans } from "../../bots/plans.ts";
import { isCreateThread, type Threads } from "../../threads/threads.ts";
import { freeLook } from "../fox/faces.ts";

export interface CreationState {
  /** 最近反复做的几类；没读过时为空，读不出来就当没有。 */
  readonly recent: readonly BotIdea[] | undefined;
}

const title = "新建 Bot";
const blankName = "新 Bot";
const newThreadId = () =>
  `new-bot-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;

export function createCreation(deps: {
  readonly threads: Pick<Threads, "store" | "ensure">;
  readonly plans: Pick<Plans, "latest" | "send" | "unsend" | "make">;
  readonly lifecycle: Pick<BotLifecycle, "create">;
  readonly bots: () => readonly Bot[];
  readonly advisor: BotAdvisor;
  readonly openThread: (threadId: string) => void;
  /** 当他在那段对话里说的；没送到时返回 false。 */
  readonly send: (threadId: string, text: string) => Promise<boolean>;
}) {
  const { advisor, plans, threads } = deps;
  const store = createStore<CreationState>(() => ({ recent: undefined }));
  let reading = 0;

  async function begin() {
    const id = newThreadId();
    await threads.ensure(id, title);
    deps.openThread(id);
  }

  return {
    store,
    /** 上次看出来的马上列出来；没有时在后台看，看出来再列。已经列着的不当面换掉。 */
    read() {
      const known = advisor.known();
      if (known?.length) store.setState({ recent: known });
      const mine = ++reading;
      void advisor.recent().then(
        (found) => {
          if (mine === reading && !known?.length)
            store.setState({ recent: found });
        },
        () => {},
      );
    },
    /** 接着上次没谈完的；都谈完了就新开一段。 */
    async open() {
      const [last] = Object.values(threads.store.getState().threads)
        .filter(({ id }) => isCreateThread(id))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const status = last && plans.latest(last.id)?.status;
      if (last && status !== "made" && status !== "dropped")
        deps.openThread(last.id);
      else await begin();
    },
    /** 另建一个：现在这段放下，新开一段。 */
    begin,
    /** 自己填：建一个空的，到它的设置里写。 */
    blank() {
      const others = deps.bots();
      const isTaken = (name: string) => others.some((bot) => bot.name === name);
      let name = blankName;
      for (let count = 2; isTaken(name); count += 1)
        name = `${blankName}${count}`;
      return deps.lifecycle.create({
        config: {
          name,
          duty: "",
          look: freeLook(others.map(({ look }) => look)),
          takes: [],
          leaves: [],
          folder: "",
          isOpen: true,
          skills: [],
          tools: ["sessions"],
          sources: [],
          agentId: "",
          rules: [],
          isAuto: true,
          dailyLimit: 60,
          ...defaultPace,
        },
        asks: [],
        timers: [],
      });
    },
    /** 写在稿子上的几处一起交给 Supervisor 改。 */
    async submit(threadId: string) {
      const words = plans.send(threadId);
      if (!words) return;
      const isSent = await deps.send(
        threadId,
        `稿子上这几处按我写的改：\n${words}`,
      );
      if (!isSent) {
        plans.unsend(threadId);
        throw new Error("没有送到，写的都还在，稍后再点一次");
      }
    },
    /** 照稿子建，建好就去和它说话。 */
    async make(threadId: string) {
      const bot = await plans.make(threadId);
      deps.openThread(bot.id);
    },
  };
}

export type Creation = ReturnType<typeof createCreation>;
