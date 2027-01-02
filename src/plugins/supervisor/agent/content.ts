/**
 * 固定的预制内容：身份、底线和动手的规矩，随应用发布，不能停用也不能改。
 * 能改的做事方法是技能，在元素库里（bots/library.ts）。
 */
import bot from "./content/bot.md?raw";
import botOwn from "./content/bot-own.md?raw";
import botTrial from "./content/bot-trial.md?raw";
import botWorks from "./content/bot-works.md?raw";
import handsOn from "./content/hands-on.md?raw";
import persona from "./content/persona.md?raw";
import { parseContent } from "./contentSection.ts";

export const fixedContent = {
  /** Supervisor 是谁、看重什么、怎么说话。 */
  persona: parseContent("persona", persona).text,
  /** Supervisor 亲自动手之前。 */
  handsOn: parseContent("hands-on", handsOn).text,
  /** Bot 是谁、看重什么、边界在哪。 */
  bot: parseContent("bot", bot).text,
  /** 实习的 Bot 怎么让用户带得省力。 */
  botTrial: parseContent("bot-trial", botTrial).text,
  /** 能开会话的 Bot 怎么用会话。 */
  botWorks: parseContent("bot-works", botWorks).text,
  /** 不开会话的 Bot 怎么自己做完。 */
  botOwn: parseContent("bot-own", botOwn).text,
} as const;
