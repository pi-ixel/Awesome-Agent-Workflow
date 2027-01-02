/** 每段对话开头交代它的话，和它上次说话之后有了什么变化。各说各的：只提归它管的事。 */
import { forCreating } from "../bots/library.ts";
import { editsText, planText, type BotPlan } from "../bots/plan.ts";
import { digest } from "../agent/contentSection.ts";
import { projectsText, type KnownProject } from "../agent/projects.ts";
import { hasTool, mainBot, type Bot } from "../bots/model.ts";
import { assemble, type ThreadKind } from "../bots/prompt.ts";
import type { BotStore } from "../bots/store.ts";
import { askRules, type Ledger } from "../ledger/ledger.ts";
import { askQueue } from "../matters/asks.ts";
import {
  describeAsk,
  describeBotAsk,
  describeMatter,
  describeNews,
  describeReview,
} from "../matters/describe.ts";
import { isOpen, isOwnedBy, type Matter } from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import { isRunThread } from "../schedules/conversation.ts";
import { isCreateThread, isLeadThread } from "./threads.ts";

/** 开头列出的项目：多了没用，找不到的有工具查。 */
const projectLimit = 20;
/** 主对话换了新的一段时，提起多久以内结束的事项。 */
const recentMs = 3 * 24 * 60 * 60_000;

const kindOf = (threadId: string): ThreadKind =>
  isLeadThread(threadId)
    ? "main"
    : isCreateThread(threadId)
      ? "create"
      : isRunThread(threadId)
        ? "run"
        : "matter";

export function createBriefing({
  matters,
  ledger,
  bots,
  ownerOf,
  asking,
  askOf,
  projects,
  planOf,
}: {
  readonly matters: Pick<MatterStore, "store" | "get">;
  readonly ledger: Pick<Ledger, "store">;
  readonly bots: Pick<BotStore, "store" | "get" | "main" | "roster">;
  /** 这段对话归谁：Supervisor 或哪个 Bot。 */
  readonly ownerOf: (threadId: string) => string;
  /** 停在等用户授权或回答的地方的对话。 */
  readonly asking: () => readonly string[];
  /** 首页上问他的那句话。 */
  readonly askOf: (matter: Matter) => string;
  /** 用户的项目，最近用过的在前。 */
  readonly projects: () => readonly KnownProject[];
  /** 这段对话里正在写的新建 Bot 的稿子。 */
  readonly planOf: (threadId: string) => BotPlan | undefined;
}) {
  const botOf = (threadId: string): Bot => {
    const bot = bots.get(ownerOf(threadId)) ?? bots.main();
    return isCreateThread(threadId) ? forCreating(bot) : bot;
  };
  /** 用户写在稿子上、还没单独交来的几处，随他这句话一起告诉它。 */
  const planNotes = (threadId: string) => {
    const plan = planOf(threadId);
    const words = plan ? editsText(plan) : "";
    return words ? [`他还在稿子上写了这几处，一起改：\n${words}`] : [];
  };
  const planNote = (threadId: string) => {
    const plan = planOf(threadId);
    return plan
      ? [`这段对话里正在写的新建 Bot 的稿子：\n${planText(plan)}`]
      : [];
  };
  const promptOf = (threadId: string, bot: Bot) =>
    assemble({
      kind: kindOf(threadId),
      bot,
      common: bots.store.getState().common,
      roster: bots.roster(),
      pace: bots.main(),
    }).text;
  const asksOf = ({ id }: Bot) =>
    askRules(
      ledger.store.getState().permissions,
      id === mainBot ? undefined : id,
    );
  const recordOf = (matter: Matter, bot: Bot) =>
    describeMatter(matter, { hasSessions: hasTool(bot, "works") });
  /** 一句话往往牵涉几个项目：先让它知道有哪些，不靠猜。 */
  const projectNote = () => {
    const known = projects().slice(0, projectLimit);
    return known.length
      ? [`用户的项目，最近用过的在前：\n${projectsText(known)}`]
      : [];
  };

  return {
    /** 说明和先问用户的事都算：改了哪样，下一句话都重新带上。 */
    rulesVersion: (threadId: string) => {
      const bot = botOf(threadId);
      return digest(`${promptOf(threadId, bot)}\n${asksOf(bot)}`);
    },
    preamble: (threadId: string, handover: string, hasRecord: boolean) => {
      const matter = matters.get(threadId);
      const bot = botOf(threadId);
      return [
        promptOf(threadId, bot),
        ...(isLeadThread(threadId) || isCreateThread(threadId)
          ? projectNote()
          : []),
        ...planNote(threadId),
        ...(hasRecord
          ? []
          : [
              ...(matter
                ? [
                    `这段对话只谈这一件事，现在的记录：\n${recordOf(matter, bot)}`,
                  ]
                : []),
              asksOf(bot),
            ]),
        ...(handover ? [`前面说过的：\n${handover}`] : []),
      ].join("\n\n");
    },
    news: (threadId: string, since: number | undefined) => {
      const matter = matters.get(threadId);
      const bot = botOf(threadId);
      if (matter)
        return [
          ...(matter.updatedAt > (since ?? 0)
            ? [
                `这件事现在的记录（你上次说话之后有变化，以这里为准）：\n${recordOf(matter, bot)}`,
              ]
            : []),
          ...(isOpen(matter) && matter.waiting?.kind === "review"
            ? [describeReview(matter)]
            : []),
        ].join("\n\n");
      if (!isLeadThread(threadId)) return planNotes(threadId).join("");
      const { items } = matters.store.getState();
      const own = items.filter((item) => isOwnedBy(item, bot.id));
      const from = since ?? Date.now() - recentMs;
      // Supervisor 的首页也替各个 Bot 问，Bot 那边只问它自己的。
      const [asked] = askQueue(bot.id === mainBot ? items : own, asking());
      const asker =
        asked && !isOwnedBy(asked, bot.id)
          ? bots.get(asked.owner ?? mainBot)
          : undefined;
      return [
        ...planNotes(threadId),
        asked
          ? asker
            ? describeBotAsk(asked, askOf(asked), asker.name)
            : describeAsk(asked, askOf(asked), hasTool(bot, "works"))
          : "",
        describeNews(
          own.filter(
            (item) =>
              item.updatedAt > from || (since === undefined && isOpen(item)),
          ),
          since,
        ),
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  };
}
