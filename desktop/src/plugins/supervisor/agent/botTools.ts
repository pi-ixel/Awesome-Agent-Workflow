/**
 * Supervisor 带 Bot 用的工具：看它做得怎样、新建、改进、停用。改的和用户在设置里改的是同一份，都撤得回来。
 *
 * - 工作方法和参考资料，它看出缺什么就直接补，写明为什么；
 * - 用户亲手写的、负责什么、能用什么工具、删掉它，要用户说过；
 * - 靠不靠得住由程序按真实的活来定（bots/standing.ts），这里只能标出不足，去不掉标记。
 */
import type { BotConfigEditor } from "../bots/config.ts";
import {
  isPreset,
  mainSkills,
  skillText,
  stepSkills,
} from "../bots/library.ts";
import type { BotLifecycle } from "../bots/lifecycle.ts";
import {
  botName,
  defaultPace,
  faceIds,
  mainBot,
  newSkillId,
  tintIds,
  toolIds,
  type Bot,
  type BotSkill,
  type BotTool,
} from "../bots/model.ts";
import { positionText } from "../bots/prompt.ts";
import { deliveriesOf, trialText, weakText } from "../bots/standing.ts";
import type { BotStore } from "../bots/store.ts";
import type { Recorder } from "../ledger/recorder.ts";
import type { Matter } from "../matters/model.ts";
import { records, text, texts, type Caller, type ToolArgs } from "./caller.ts";
import { closest, listText, loosening } from "./configTools.ts";
import { isQuoteOf } from "./quotes.ts";

const shownDeliveries = 8;
/** 说得太空的方法，写了等于没写。 */
const shortestSkill = 40;

export function createBotTools(deps: {
  readonly bots: Pick<
    BotStore,
    "store" | "named" | "get" | "main" | "others" | "change"
  >;
  readonly config: Pick<BotConfigEditor, "edit" | "store">;
  readonly lifecycle: Pick<BotLifecycle, "create" | "remove">;
  readonly recorder: Pick<Recorder, "userMessages">;
  readonly matters: () => readonly Matter[];
  /** 文件或目录在不在；在的话返回完整路径。 */
  readonly findPath: (path: string) => Promise<string>;
}) {
  const { bots, config } = deps;

  function targetOf(args: ToolArgs): Bot {
    const who = text(args.who);
    const bot =
      !who || /^(你|我|自己|你自己|我自己)$/.test(who)
        ? bots.main()
        : bots.named(who);
    if (!bot)
      throw new Error(
        `没有叫「${who}」的 Bot，有：${
          bots
            .others()
            .map(({ name }) => name)
            .join("、") || "一个都没有"
        }`,
      );
    return bot;
  }

  /** 他在这段对话里说过这句；没说过返回空。 */
  const quoteOf = (args: ToolArgs, caller: Caller): string => {
    const quote = text(args.userSaid);
    return quote &&
      deps.recorder.userMessages(caller).some((said) => isQuoteOf(said, quote))
      ? quote
      : "";
  };
  function needQuote(args: ToolArgs, caller: Caller, what: string): string {
    const quote = quoteOf(args, caller);
    if (!quote)
      throw new Error(
        `${what}要用户说过才行：在 userSaid 从一句的开头照抄他在这段对话里的原话。他没说过，就把你的建议和理由告诉他，等他答应`,
      );
    return quote;
  }

  /** 最近一次是用户改的，或他说了才改的，就算他写的。 */
  const isWrittenByUser = (botId: string, skillId: string) => {
    const last = config.store
      .getState()
      .find(
        ({ botId: owner, edit, undoneAt }) =>
          owner === botId &&
          !undoneAt &&
          edit.kind === "skill" &&
          (edit.after ?? edit.before)?.id === skillId,
      );
    return last !== undefined && last.by !== "supervisor";
  };

  function read(args: ToolArgs): string {
    const bot = targetOf(args);
    const matters = deps.matters();
    const isMain = bot.id === mainBot;
    const done = deliveriesOf(bot.id, matters).slice(0, shownDeliveries);
    const skills = bot.skills.flatMap((skill) => {
      const shown = skillText(skill);
      if (!shown) return [];
      const about = `- ${shown.name}（${shown.use}）${skill.isOn ? "" : "，停用着"}`;
      return [
        skill.own
          ? `${about}${isWrittenByUser(bot.id, skill.id) ? "，用户写的" : ""}：\n${shown.text}`
          : `${about}，随应用来的`,
      ];
    });
    return [
      `${bot.name}${bot.isTrial ? "（实习）" : ""}${bot.isOpen || isMain ? "" : "（停用着，不接受分派）"}`,
      positionText(bot),
      `工具：${bot.tools.join("、") || "没有"}`,
      bot.sources.length
        ? `参考资料：\n${bot.sources.map((path) => `- ${path}`).join("\n")}`
        : "参考资料：没有",
      `工作方法：\n${skills.join("\n") || "没有"}`,
      `规则：\n${bot.rules.map((rule) => `- ${rule.text}`).join("\n") || "没有"}`,
      ...(isMain
        ? []
        : [
            bot.isTrial ? trialText(bot, matters) : "",
            bot.weak?.length
              ? `待改进：\n${bot.weak.map((item) => `- ${weakText(item)}`).join("\n")}`
              : "",
            bot.wish ? `在请用户补：${bot.wish.text}（${bot.wish.why}）` : "",
            done.length
              ? `最近做完的，新的在前：\n${done
                  .map(
                    ({ title, isGood, why, isChecked }) =>
                      `- ${title}：${isGood ? "一次通过" : `打回过，${why}`}${isChecked ? "，有人另外看过" : ""}`,
                  )
                  .join("\n")}`
              : "还没有做完过一件，靠不靠得住还说不好。",
          ]),
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  const skillOf = (value: ToolArgs): BotSkill => {
    const [name, use, content] = [
      text(value.name),
      text(value.use),
      text(value.text),
    ];
    if (!name || !use || !content)
      throw new Error(
        "工作方法要写全 name、use（什么时候用）和 text（怎么做）",
      );
    if (content.length < shortestSkill)
      throw new Error(
        `「${name}」写得太空，它照着做不了。写清每一步看什么、做成什么样算好、哪里容易错`,
      );
    if (loosening.test(content))
      throw new Error(
        "工作方法里不能写少问用户、自己推送或发布这类放宽的话，那要用户自己定",
      );
    return { id: newSkillId(), isOn: true, own: { name, use, text: content } };
  };

  async function create(args: ToolArgs, caller: Caller): Promise<string> {
    needQuote(args, caller, "新建 Bot ");
    const name = botName(text(args.name));
    const duty = text(args.duty);
    const takes = texts(args.takes);
    if (!name || !duty || !takes.length)
      throw new Error("要写全 name、duty 和 takes");
    const presets = texts(args.basics).map((id): BotSkill => {
      if (!isPreset(id)) throw new Error(`没有这份基本功：${id}`);
      return { id, isOn: true };
    });
    const sources = await Promise.all(texts(args.sources).map(deps.findPath));
    const count = bots.others().length;
    const bot = await deps.lifecycle.create({
      config: {
        name,
        duty,
        takes,
        leaves: texts(args.leaves),
        look: {
          face: faceIds[(count + 1) % faceIds.length]!,
          tint: tintIds[(count + 1) % tintIds.length]!,
        },
        folder: "",
        isOpen: true,
        skills: [...presets, ...records(args.skills).map(skillOf)],
        tools: toolIds.filter((id) => texts(args.tools).includes(id)),
        sources,
        agentId: "",
        rules: [],
        isAuto: true,
        dailyLimit: 60,
        ...defaultPace,
      },
      asks: [],
      timers: [],
    });
    return `「${bot.name}」建好了，现在就能派活。它先标着「实习」，连续几件真实的活通过复查就转正。\n还差什么现在就补：找用户以前怎么做这类活，没写进去的做法用 bot_improve 补；只有他知道的，用 wish 记最要紧的一件。最后告诉用户：它叫什么、负责什么、照什么做、最想请他补的那一件是什么。`;
  }

  async function improve(args: ToolArgs, caller: Caller): Promise<string> {
    // 漏写时不替它猜：改错了人，它还会告诉用户补好了。
    if (!text(args.who))
      throw new Error(
        `请写 who：改的是谁。Bot 写名字（${
          bots
            .others()
            .map(({ name }) => name)
            .join("、") || "还没有建过"
        }），改你自己写「我自己」`,
      );
    const bot = targetOf(args);
    const why = text(args.why);
    if (!why) throw new Error("请写 why：看到了什么才这么改，用户看得到");
    const quote = quoteOf(args, caller);
    const source = quote
      ? { basis: quote, threadId: caller.threadId }
      : {
          basis: why,
          by: "supervisor" as const,
          threadId: caller.threadId,
        };
    const whose = bot.id === mainBot ? "你自己的" : `「${bot.name}」的`;
    const isRemoved = args.isRemoved === true;
    const wanted = text(args.replaces) || text(args.name) || text(args.text);
    switch (text(args.what)) {
      case "skill": {
        const known = closest(
          bot.skills.filter((skill) => skillText(skill)),
          (skill) => skillText(skill)!.name,
          wanted,
        );
        if (known && !known.own && !quote)
          throw new Error(
            `「${skillText(known)!.name}」是随应用来的，会跟着更新，不改它。另外写一份补充的，name 换一个，use 写清什么时候用`,
          );
        if (known && !quote && isWrittenByUser(bot.id, known.id))
          throw new Error(
            `「${skillText(known)!.name}」是用户写的。告诉他你想怎么改、为什么，他答应了再改，在 userSaid 照抄那句`,
          );
        if (isRemoved) {
          if (!known)
            throw new Error(
              `没有这份工作方法：${wanted}。${listText(bot.skills.flatMap((skill) => skillText(skill)?.name ?? []))}`,
            );
          // Supervisor 随应用带的几份一直都在：步骤不能少，其余的停用就行。
          if (bot.id === mainBot && stepSkills.includes(known.id))
            throw new Error(
              `「${skillText(known)!.name}」是处理一件事必经的步骤，不能去掉，只能改写`,
            );
          await config.edit(
            bot.id,
            bot.id === mainBot && mainSkills.includes(known.id)
              ? {
                  kind: "skill",
                  before: known,
                  after: { ...known, isOn: false },
                }
              : { kind: "skill", before: known },
            source,
          );
          return `已经去掉${whose}工作方法「${skillText(known)!.name}」。`;
        }
        // 只改怎么做的，名称和什么时候用照原来的。
        const before = known && skillText(known);
        const made = skillOf({
          name: text(args.name) || before?.name,
          use: text(args.use) || before?.use,
          text: args.text,
        });
        await config.edit(
          bot.id,
          {
            kind: "skill",
            ...(known ? { before: known } : {}),
            after: known ? { ...made, id: known.id } : made,
          },
          source,
        );
        return `已经${known ? "改好" : "加上"}${whose}工作方法「${made.own!.name}」，下一句话起照着做。用下一件真实的活看有没有变好。`;
      }
      case "source": {
        if (isRemoved) {
          const known = closest(bot.sources, (path) => path, wanted);
          if (!known) throw new Error(`没有这份资料。${listText(bot.sources)}`);
          await config.edit(
            bot.id,
            { kind: "item", field: "sources", before: known },
            source,
          );
          return `已经去掉${whose}参考资料 ${known}。`;
        }
        const path = await deps.findPath(wanted);
        if (bot.sources.includes(path)) return "这份资料已经在了。";
        await config.edit(
          bot.id,
          { kind: "item", field: "sources", after: path },
          source,
        );
        return `已经加上${whose}参考资料 ${path}，动手前会先看。`;
      }
      case "wish": {
        if (bot.id === mainBot)
          throw new Error("你自己缺什么，直接在对话里问用户");
        const wish = isRemoved
          ? undefined
          : { text: text(args.text), why, at: Date.now() };
        if (wish && !wish.text)
          throw new Error("请写 text：要用户补什么，一句话");
        await bots.change(bot.id, () => ({ wish }));
        return wish
          ? "记下了，用户在它的页面上看得到。这次也顺口问他一句，说清补上之后它能多做到什么；他补了，就写进它的工作方法或参考资料，再用 isRemoved 去掉这一条。"
          : "去掉了。";
      }
      case "weak": {
        if (isRemoved)
          throw new Error(
            "「待改进」由程序按真实的活去掉：补好之后接连做对几件就没了",
          );
        const what = text(args.text);
        if (!what) throw new Error("请写 text：哪一类活，几个字");
        if (bot.id === mainBot) throw new Error("这个标记只给 Bot 用");
        await bots.change(bot.id, ({ weak = [] }) => ({
          weak: [
            ...weak.filter((item) => item.what !== what),
            { what, why, at: Date.now() },
          ],
        }));
        return "标上了。光标出来没有用：接着补它缺的，你能补的现在就补。";
      }
      default:
        throw new Error("what 只能是 skill、source、wish、weak");
    }
  }

  async function manage(args: ToolArgs, caller: Caller): Promise<string> {
    const bot = targetOf(args);
    const quote = needQuote(args, caller, "这一步");
    const source = { basis: quote, threadId: caller.threadId };
    const action = text(args.action);
    if (bot.id === mainBot)
      throw new Error("这些只对手下的 Bot 用，在 who 写它的名字");
    const setTools = async (after: readonly BotTool[]) => {
      await config.edit(
        bot.id,
        { kind: "value", field: "tools", before: bot.tools, after },
        source,
      );
    };
    const tool = toolIds.find((id) => id === text(args.tool));
    switch (action) {
      case "pause":
      case "resume": {
        const after = action === "resume";
        await config.edit(
          bot.id,
          { kind: "value", field: "isOpen", before: bot.isOpen, after },
          source,
        );
        return after
          ? `「${bot.name}」又接受分派了。`
          : `「${bot.name}」停用了，不再给它派活；用户直接找它还能用。`;
      }
      case "add_tool":
      case "remove_tool": {
        if (!tool) throw new Error(`tool 只能是 ${toolIds.join("、")}`);
        await setTools(
          toolIds.filter((id) =>
            id === tool ? action === "add_tool" : bot.tools.includes(id),
          ),
        );
        return `「${bot.name}」的工具改好了。`;
      }
      case "delete": {
        if (!/删|去掉|不要|移除|清掉/.test(quote))
          throw new Error(
            "删掉了找不回来，要他明说删掉它才行。只是先不用，用 pause",
          );
        await deps.lifecycle.remove(bot.id);
        return `「${bot.name}」删掉了。它做过的记录都在，手上没做完的归回你。`;
      }
      default:
        throw new Error(
          "action 只能是 pause、resume、add_tool、remove_tool、delete",
        );
    }
  }

  return (name: string, args: ToolArgs, caller: Caller): Promise<string> => {
    if (caller.bot) throw new Error("只有 Supervisor 能改 Bot");
    switch (name) {
      case "bot_read":
        return Promise.resolve(read(args));
      case "bot_create":
        return create(args, caller);
      case "bot_improve":
        return improve(args, caller);
      case "bot_manage":
        return manage(args, caller);
      default:
        return Promise.reject(new Error(`未知工具：${name}`));
    }
  };
}

export type BotTools = ReturnType<typeof createBotTools>;
