/**
 * 一个 Bot 带得怎样，按它真实做过的活来看，不看它自己怎么说，也不由 Supervisor 随口定：
 *
 * - 新建的先标「实习」：一句话建不出好用的 Bot，标着是提醒用户多看、多提意见；
 *   他连着几次看过都没有要改的，就问他要不要放手，他点头才去掉。没看过的不算数；
 * - 同一份活打回两次，标「待改进」，写明是哪类活、差在哪；之后接连做对几件自动去掉；
 * - 标着的都能用，只是派活和收活的时候多留意。
 */
import type { Matter } from "../matters/model.ts";
import type { BotStore } from "./store.ts";
import type { Bot } from "./model.ts";

/** 用户连着几次看过都没有要改的，就问他要不要放手。 */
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
  /** 用户自己看过通过的。 */
  readonly isSeen: boolean;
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
                isSeen: true,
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
          isSeen: from.outcome === "completed" && !from.endRecordId,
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

/** 用户连着几次看过它的活、都没有要改的：对话里点的，加上事项里亲自验收的。 */
function seenGood(bot: Bot, matters: readonly Matter[]): number {
  const { ok = 0, at: seenAt = 0, from = 0 } = bot.trial ?? {};
  const deliveries = deliveriesOf(bot.id, matters);
  const accepted = streakOf(deliveries).filter(
    ({ isSeen, at }) => isSeen && at > from,
  );
  // 说没问题之后又返工过的，之前那几次不再算。
  const isBroken = deliveries.some(({ isGood, at }) => !isGood && at > seenAt);
  return (isBroken ? 0 : ok) + accepted.length;
}
/** 可以问用户要不要放手了；放不放由他定。 */
export const canLetGo = (bot: Bot, matters: readonly Matter[]) =>
  bot.isTrial === true && seenGood(bot, matters) >= trialGoal;

/** 悬停时的一句：这段时间要用户做什么。 */
export const trialHint = (bot: Bot, matters: readonly Matter[]) =>
  canLetGo(bot, matters)
    ? `实习中。最近 ${trialGoal} 次你都没有要改的，可以放手让它做了`
    : "实习中，需要你带一带。交来的结果请仔细看，不合适就直接告诉它，它会照着改自己的做法";
/** 说给 Supervisor 听的。 */
export const trialText = (bot: Bot, matters: readonly Matter[]) =>
  `还在实习，用户正在带它。他连着 ${seenGood(bot, matters)} 次看过没有要改的；满 ${trialGoal} 次可以问他要不要放手，放不放由他定`;

const shortestResult = 80;
/** 这一段像是交来的结果，值得请用户仔细看；应一声、反过来问他的不算。 */
export const isResult = (reply: string) =>
  reply.trim().length >= shortestResult && !/[？?][\s*_”」)）]*$/.test(reply);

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
    /** 用户看过它交来的：没问题就往上数；有要改的、还想再带一带，从现在起重新数。 */
    looked: (botId: string, isFine: boolean) =>
      bots.change(botId, ({ trial }) => ({
        trial: {
          from: isFine ? (trial?.from ?? 0) : now(),
          ok: isFine ? (trial?.ok ?? 0) + 1 : 0,
          at: now(),
        },
      })),
    /** 照他的意见改了做法：重新数；改好的这一稿他还没看过，接着请他看。 */
    taught: (botId: string) =>
      bots.change(botId, ({ trial }) => ({
        trial: { from: now(), ok: 0, at: trial?.at ?? 0 },
      })),
    /** 用户说可以放手了：实习结束。 */
    letGo: (botId: string) =>
      bots.change(botId, () => ({ isTrial: false, trial: undefined })),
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
      const streak = streakOf(deliveriesOf(botId, deps.matters()));
      // 刚够数时提一次，他不答应就不追着问。
      const isReady =
        bot.isTrial === true &&
        streak[0]?.isSeen === true &&
        seenGood(bot, deps.matters()) === trialGoal;
      const left = (bot.weak ?? []).filter(
        ({ at }) => streak.filter((item) => item.at > at).length < mendGoal,
      );
      const isMended = left.length < (bot.weak?.length ?? 0);
      if (isMended) await bots.change(botId, () => ({ weak: left }));
      return [
        isReady &&
          `「${bot.name}」还在实习，用户最近 ${trialGoal} 次看它的活都没有要改的。顺口问他一句，以后要不要放手让它做；他答应了，用 bot_manage 的 let_go。`,
        isMended && `「${bot.name}」之前做不好的已经接连做对，标记去掉了。`,
      ]
        .filter(Boolean)
        .join("");
    },
  };
}

export type Standing = ReturnType<typeof createStanding>;
