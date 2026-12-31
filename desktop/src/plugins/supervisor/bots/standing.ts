/**
 * 一个 Bot 靠不靠得住，按它真实做过的活来定，不看它自己怎么说，也不由 Supervisor 随口定：
 *
 * - 新建的先标「实习」：照样干活，连续几件一次通过、其中有一件用户看过或另外挑过错，就去掉；
 * - 同一份活打回两次，标「待改进」，写明是哪类活、差在哪；之后接连做对几件自动去掉；
 * - 标着的都能用，只是派活和收活的时候多留意。
 */
import { critiqueOf } from "../works/critique.ts";
import type { Matter } from "../matters/model.ts";
import type { BotStore } from "./store.ts";
import type { Bot } from "./model.ts";

/** 连续几件一次通过，实习才算完。 */
export const trialGoal = 3;
/** 标了待改进之后，再连续做对几件去掉。 */
export const mendGoal = 2;
/** 打回第几次，就算这类活做得不好。 */
const weakFrom = 2;

export interface Delivery {
  readonly title: string;
  readonly at: number;
  /** 一次就通过，没有打回过。 */
  readonly isGood: boolean;
  /** 打回过几次，最近一次差在哪。 */
  readonly why: string;
  /** 用户自己看过通过的，或经没参与的会话挑过错的。 */
  readonly isChecked: boolean;
}

/** 它做完、被收下的活，新的在前；没做完、不要了的不算。 */
export function deliveriesOf(
  botId: string,
  matters: readonly Matter[],
): readonly Delivery[] {
  return matters
    .flatMap((matter): readonly Delivery[] => {
      if (matter.owner !== botId || matter.outcome !== "completed") return [];
      const { title, parent, updatedAt: at } = matter;
      if (!parent)
        // 它自己结束的没人看过，不拿来证明什么。
        return matter.endRecordId
          ? []
          : [
              {
                title,
                at,
                isGood: !matter.rework,
                why: matter.rework?.why ?? "",
                isChecked: true,
              },
            ];
      const from = matters.find(({ id }) => id === parent.matterId);
      const work = from?.works.find(({ id }) => id === parent.workId);
      if (!from || !work || work.isReplaced) return [];
      return [
        {
          title,
          at: work.endedAt ?? at,
          isGood: !work.rework,
          why: work.rework?.why ?? "",
          isChecked:
            critiqueOf(from) !== undefined ||
            (from.outcome === "completed" && !from.endRecordId),
        },
      ];
    })
    .sort((a, b) => b.at - a.at);
}

/** 最近连续几件是一次通过的。 */
const streakOf = (deliveries: readonly Delivery[]) => {
  const broken = deliveries.findIndex(({ isGood }) => !isGood);
  return broken < 0 ? deliveries : deliveries.slice(0, broken);
};

/** 实习到哪了，给人看的一句。 */
export function trialText(bot: Bot, matters: readonly Matter[]): string {
  const done = streakOf(deliveriesOf(bot.id, matters)).length;
  return `新建的 Bot 处于实习阶段，优先承担易于挽回的工作。连续 ${trialGoal} 件一次通过，且其中至少 1 件经你验收或独立审查，即转为正式。当前 ${Math.min(done, trialGoal)} 件`;
}

export const weakText = ({ what, why }: NonNullable<Bot["weak"]>[number]) =>
  `${what}：${why}`;

export function createStanding(deps: {
  readonly bots: Pick<BotStore, "get" | "change">;
  readonly matters: () => readonly Matter[];
  readonly now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const { bots } = deps;

  return {
    /** 又打回了一次；到第二次就标出来。返回要告诉 Supervisor 的话。 */
    async struggled(
      botId: string,
      what: string,
      why: string,
      count: number,
    ): Promise<string> {
      if (count < weakFrom || !bots.get(botId)) return "";
      await bots.change(botId, ({ weak = [] }) => ({
        weak: [
          ...weak.filter((item) => item.what !== what),
          { what, why, at: now() },
        ],
      }));
      return "这类活已经给它标上「待改进」，用户看得到。它这样多半不是没用心，是缺了什么：读 guide_read 的 coach，弄清缺的是情况、做法还是交代，用 bot_improve 补上。";
    },
    /** 收下一件之后：够了就去掉标记。返回要告诉用户的话。 */
    async settle(botId: string): Promise<string> {
      const bot = bots.get(botId);
      if (!bot) return "";
      const deliveries = deliveriesOf(botId, deps.matters());
      const streak = streakOf(deliveries);
      const isDone =
        bot.isTrial === true &&
        streak.length >= trialGoal &&
        streak.some(({ isChecked }) => isChecked);
      const left = (bot.weak ?? []).filter(
        ({ at }) => streak.filter((item) => item.at > at).length < mendGoal,
      );
      const isMended = left.length < (bot.weak?.length ?? 0);
      if (!isDone && !isMended) return "";
      await bots.change(botId, () => ({
        ...(isDone ? { isTrial: false } : {}),
        ...(isMended ? { weak: left } : {}),
      }));
      return [
        isDone &&
          `「${bot.name}」连续 ${trialGoal} 件一次通过，已经转正，顺口告诉用户一声。`,
        isMended && `「${bot.name}」之前做不好的已经接连做对，标记去掉了。`,
      ]
        .filter(Boolean)
        .join("");
    },
  };
}

export type Standing = ReturnType<typeof createStanding>;
