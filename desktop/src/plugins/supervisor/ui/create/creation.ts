/** 正在新建的那个 Bot：去别的页面再回来还在，建成了才清掉。 */
import { createStore } from "zustand/vanilla";
import {
  blankProposal,
  parsePartial,
  type BotAdvisor,
  type BotProposal,
  type DraftTimer,
} from "../../bots/advisor.ts";
import { applyTo, inCreation, type BotEdit } from "../../bots/config.ts";
import type { BotLifecycle } from "../../bots/lifecycle.ts";
import {
  defaultPace,
  newRule,
  type Bot,
  type BotSkill,
} from "../../bots/model.ts";
import type { BotStore } from "../../bots/store.ts";
import { freeLook } from "../fox/faces.ts";

/** 每一步列出来过的：取消选择还留在原处，能再选回来。 */
interface Offered {
  readonly scope: readonly string[];
  readonly skills: readonly BotSkill[];
  readonly rules: readonly string[];
  readonly asks: readonly string[];
  readonly timers: readonly DraftTimer[];
}
export interface BotInMaking {
  readonly from: BotProposal;
  /** 和存下来的同一种格式，编号还没有。 */
  readonly bot: Bot;
  readonly asks: readonly string[];
  readonly timers: readonly DraftTimer[];
  readonly offered: Offered;
}

/** 起草到哪了。 */
export interface Draft {
  readonly said: string;
  readonly since: number;
  /** 接上 Agent 了。 */
  readonly isConnected: boolean;
  /** 已经写出来的那些；还没写出职责时为空。 */
  readonly soFar: BotProposal | undefined;
  /** 正在写哪一步的内容；还没动笔时为空。 */
  readonly writing: number | undefined;
}

export interface CreationState {
  readonly step: number;
  /** 停留过的几步；没去过的按推荐的配置来，创建前告诉用户。 */
  readonly visited: readonly number[];
  /** 最近反复做的几类；没读过时为空，读不出来就当没有。 */
  readonly recent: readonly BotProposal[] | undefined;
  /** 一类都还没有，正在看。 */
  readonly isReading: boolean;
  /** 描述一类工作的输入框。 */
  readonly said: string;
  /** 正在照描述起草；没在起草时为空。 */
  readonly draft: Draft | null;
  /** 上一次没起草出来，现在填的是常用的配置。 */
  readonly isFallback: boolean;
  readonly made: BotInMaking | null;
  readonly isSaving: boolean;
}

const started: CreationState = {
  step: 0,
  visited: [0],
  recent: undefined,
  isReading: false,
  said: "",
  draft: null,
  isFallback: false,
  made: null,
  isSaving: false,
};
const union = <T>(
  keyOf: (item: T) => string,
  ...lists: readonly (readonly T[])[]
): readonly T[] => [
  ...new Map(lists.flat().map((item) => [keyOf(item), item])).values(),
];
const own = (text: string) => text;

/** 回答里的每一栏属于哪一步；先后和要求它写的一致。 */
const stepFields: readonly (readonly string[])[] = [
  ["title", "name", "duty", "takes", "leaves"],
  ["skills", "moreSkills", "newSkills", "tools"],
  ["rules", "moreRules"],
  ["asks", "moreAsks"],
  ["timers", "moreTimers"],
];
/** 写到哪一步了：看最靠后的那一步有没有开头。 */
const writingStep = (reply: string): number | undefined => {
  const started = stepFields.flatMap((fields, index) =>
    fields.some((field) => reply.includes(`"${field}"`)) ? [index] : [],
  );
  return started.at(-1);
};
const idOf = ({ id }: { readonly id: string }) => id;

export function createCreation(deps: {
  readonly bots: Pick<BotStore, "store" | "named" | "others">;
  readonly advisor: BotAdvisor;
  readonly lifecycle: Pick<BotLifecycle, "create">;
  readonly now?: () => number;
}) {
  const { bots, advisor } = deps;
  const now = deps.now ?? Date.now;
  const store = createStore<CreationState>(() => started);
  /** 正在路上的那次起草；换了主意就停下，写出来的也不算数。 */
  let drafting: AbortController | undefined;
  /** 建成一个之后，之前看出来的几类要重新看。 */
  let reading = 0;

  function stopDraft() {
    drafting?.abort(new Error("不用起草了"));
    drafting = undefined;
    store.setState({ draft: null });
  }

  /** 和已有的重名就加个数字，用户自己再改。 */
  function freeName(name: string): string {
    for (let count = 1; ; count += 1) {
      const wanted = count === 1 ? name : `${name}${count}`;
      if (!bots.named(wanted)) return wanted;
    }
  }

  function choose(from: BotProposal) {
    stopDraft();
    const at = now();
    const bot: Bot = {
      id: "",
      name: from.name && freeName(from.name),
      look: freeLook(bots.others().map(({ look }) => look)),
      duty: from.duty,
      takes: from.takes,
      leaves: from.leaves,
      folder: "",
      isOpen: true,
      skills: from.skills,
      tools: from.tools,
      sources: [],
      agentId: "",
      rules: from.rules.map((text) => newRule(text, inCreation, at)),
      isAuto: true,
      dailyLimit: 60,
      ...defaultPace,
      createdAt: at,
      updatedAt: at,
    };
    store.setState({
      visited: [0],
      isFallback: false,
      made: {
        from,
        bot,
        asks: from.asks,
        timers: from.timers,
        offered: {
          scope: union(own, from.takes, from.leaves),
          skills: union(idOf, from.skills, from.more.skills),
          rules: union(own, from.rules, from.more.rules),
          asks: union(own, from.asks, from.more.asks),
          timers: union(idOf, from.timers, from.more.timers),
        },
      },
    });
  }

  const change = (update: (made: BotInMaking) => Partial<BotInMaking>) =>
    store.setState(({ made }) =>
      made ? { made: { ...made, ...update(made) } } : {},
    );
  const offer = (made: BotInMaking, extra: Partial<Offered>) => ({
    offered: { ...made.offered, ...extra },
  });

  return {
    store,
    /**
     * 看看最近反复在做什么。上次看出来的马上列出来，有变化的在后台重新看；
     * 已经列着的不当面换掉，下次打开才是新的。
     */
    read() {
      if (store.getState().isReading) return;
      const known = advisor.known();
      const hasShown = Boolean(known?.length);
      store.setState({ recent: known, isReading: !hasShown });
      const mine = ++reading;
      void advisor
        .recent()
        .catch(() => known ?? [])
        .then((found) => {
          if (mine !== reading) return;
          store.setState({
            isReading: false,
            ...(hasShown ? {} : { recent: found }),
          });
        });
    },
    choose,
    write: (said: string) => store.setState({ said }),
    /** 照描述起草；起草不出来就只带上他说的那句，由他接着填。 */
    async describe() {
      const said = store.getState().said.trim();
      if (!said || drafting) return;
      const mine = new AbortController();
      drafting = mine;
      store.setState({
        made: null,
        isFallback: false,
        draft: {
          said,
          since: now(),
          isConnected: false,
          soFar: undefined,
          writing: undefined,
        },
      });
      const found = await advisor
        .describe(said, mine.signal, (reply) => {
          if (drafting !== mine) return;
          store.setState(({ draft }) => ({
            draft: draft && {
              ...draft,
              isConnected: true,
              soFar: parsePartial(reply) ?? draft.soFar,
              writing: writingStep(reply) ?? draft.writing,
            },
          }));
        })
        .catch(() => null);
      if (drafting !== mine) return;
      choose(found ?? blankProposal(said));
      if (!found) store.setState({ isFallback: true });
    },
    /** 不起草了，回到描述那一步；说的那句还在。 */
    cancelDraft: stopDraft,
    /** 不等了：带上他说的那句，其余先用常用的，由他接着填。 */
    fillOwn() {
      const { draft } = store.getState();
      if (draft) choose(blankProposal(draft.said));
    },
    goTo: (step: number) =>
      store.setState(({ visited }) => ({
        step,
        visited: visited.includes(step) ? visited : [...visited, step],
      })),
    /** 和设置里改的是同一种改动，只是还没存。 */
    edit: (edit: BotEdit) =>
      change(({ bot }) => ({ bot: { ...bot, ...applyTo(bot, edit) } })),

    /** 一类工作归不归它；新加的也列进来。 */
    place: (text: string, isIn: boolean) =>
      change((made) => {
        const { bot, offered } = made;
        const without = (list: readonly string[]) =>
          list.filter((item) => item !== text);
        return {
          bot: {
            ...bot,
            takes: isIn ? [...without(bot.takes), text] : without(bot.takes),
            leaves: isIn ? without(bot.leaves) : [...without(bot.leaves), text],
          },
          ...offer(made, { scope: union(own, offered.scope, [text]) }),
        };
      }),
    /** 这一类和它没关系：不列出来，也不写成不归它。 */
    unlist: (text: string) =>
      change((made) => {
        const { bot, offered } = made;
        const without = (list: readonly string[]) =>
          list.filter((item) => item !== text);
        return {
          bot: {
            ...bot,
            takes: without(bot.takes),
            leaves: without(bot.leaves),
          },
          ...offer(made, { scope: without(offered.scope) }),
        };
      }),
    /** 用不用这份技能；改过的、自己写的也从这里进来。 */
    useSkill: (skill: BotSkill, isUsed: boolean) =>
      change((made) => {
        const { bot, offered } = made;
        const others = bot.skills.filter(({ id }) => id !== skill.id);
        const has = others.length < bot.skills.length;
        return {
          bot: {
            ...bot,
            skills: !isUsed
              ? others
              : has
                ? bot.skills.map((old) => (old.id === skill.id ? skill : old))
                : [...others, skill],
          },
          ...offer(made, { skills: union(idOf, offered.skills, [skill]) }),
        };
      }),
    useRule: (text: string, isUsed: boolean) =>
      change((made) => {
        const { bot, offered } = made;
        const others = bot.rules.filter((rule) => rule.text !== text);
        return {
          bot: {
            ...bot,
            rules: isUsed
              ? [...others, newRule(text, inCreation, now())]
              : others,
          },
          ...offer(made, { rules: union(own, offered.rules, [text]) }),
        };
      }),
    useAsk: (text: string, isUsed: boolean) =>
      change((made) => {
        const others = made.asks.filter((item) => item !== text);
        return {
          asks: isUsed ? [...others, text] : others,
          ...offer(made, { asks: union(own, made.offered.asks, [text]) }),
        };
      }),
    useTimer: (timer: DraftTimer, isUsed: boolean) =>
      change((made) => {
        const others = made.timers.filter(({ id }) => id !== timer.id);
        return {
          timers: isUsed ? [...others, timer] : others,
          ...offer(made, {
            timers: union(idOf, made.offered.timers, [timer]),
          }),
        };
      }),

    /** 建好了返回它；没建成时抛出原因，填的都还在。 */
    async save(): Promise<Bot | undefined> {
      const { made, isSaving } = store.getState();
      if (!made || isSaving) return undefined;
      store.setState({ isSaving: true });
      try {
        const bot = await deps.lifecycle.create({
          config: made.bot,
          asks: made.asks,
          timers: made.timers.map(({ name, prompt, schedule }) => ({
            name,
            prompt,
            schedule,
          })),
        });
        advisor.forget(made.from.id);
        reading += 1;
        store.setState(started);
        return bot;
      } finally {
        store.setState({ isSaving: false });
      }
    },
  };
}

export type Creation = ReturnType<typeof createCreation>;
