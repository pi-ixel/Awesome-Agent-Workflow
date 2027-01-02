/**
 * 新建 Bot 用的两个工具：写稿子、照稿子建。
 *
 * - 先有稿子才能建，用户看过之后说的同意才算；他一开始就说直接建的除外；
 * - 改稿子只交改动的那几块，没提到的原样留着。
 */
import { isPreset } from "../bots/library.ts";
import {
  botName,
  toolIds,
  type BotLook,
  type BotLookHint,
} from "../bots/model.ts";
import {
  editsOf,
  isWellMarked,
  markHelp,
  piecesOf,
  planText,
  plainOf,
  unsureOf,
  type BotPlan,
  type PlanPart,
  type PlanTimer,
} from "../bots/plan.ts";
import type { Plans } from "../bots/plans.ts";
import type { BotStore } from "../bots/store.ts";
import type { Recorder } from "../ledger/recorder.ts";
import { records, text, texts, type Caller, type ToolArgs } from "./caller.ts";
import { isQuoteOf } from "./quotes.ts";
import { scheduleOf } from "./scheduleTools.ts";

/** 一句说不完一件事，多半是几件挤在一起。 */
const longestLine = 90;
/** 用户不想看稿、直接要的说法。 */
const isInHurry = (said: string) =>
  /别问|不用问|不用看|不用(给我)?确认|直接(给我)?(新?建|创建|弄)|先建(了|起来|上)/.test(
    said,
  );

/** 看过稿子后明说要建，或交给它定的：照着改好就能建，不用再说一遍。 */
const isGoAhead = (said: string) =>
  /(可以|行|好|就)[^不别没]{0,8}(建|创建)|^(建|创建)(吧|了)|看着办|听你的|随你|(你|由你)(来)?(定|决定)/.test(
    said,
  );

export function createPlanTools(deps: {
  readonly plans: Pick<Plans, "get" | "put" | "drop" | "make">;
  readonly bots: Pick<BotStore, "named" | "others">;
  readonly recorder: Pick<Recorder, "userMessages">;
  /** Supervisor 自己的定时任务，能转给新建的。 */
  readonly schedules: () => readonly {
    readonly id: string;
    readonly name: string;
  }[];
  readonly freeLook: (used: readonly BotLook[], hint?: BotLookHint) => BotLook;
  /** 文件或目录在不在；在的话返回完整路径。 */
  readonly findPath: (path: string) => Promise<string>;
}) {
  const { plans, bots, recorder } = deps;
  /** 因为“一处都没标”退回过一次的首稿：再交就收下，只补交一部分的接着它算。 */
  const reminded = new Map<string, ToolArgs>();

  function partOf(value: ToolArgs): PlanPart {
    const name = text(value.name);
    const lines = texts(value.lines);
    if (!name || !lines.length)
      throw new Error("parts 的每一块都要有 name 和 lines，一句一条");
    for (const line of lines) {
      if (!isWellMarked(line))
        throw new Error(`「${name}」里这句的标记写错了：${line}。${markHelp}`);
      if (plainOf(line).length > longestLine)
        throw new Error(
          `「${name}」里这句太长，拆成几句，一句只说一件事：${plainOf(line).slice(0, 40)}…`,
        );
    }
    return {
      name,
      use: text(value.use) || `做「${name}」这一步时`,
      lines: lines.map((line) => ({ text: line })),
      ...(value.isRule === true ? { isRule: true as const } : {}),
    };
  }
  /** 同名的换掉，新的接在后面，一直要守的排最后。 */
  function mergeParts(
    known: readonly PlanPart[],
    given: readonly ToolArgs[],
  ): readonly PlanPart[] {
    const merged = new Map(known.map((part) => [part.name, part]));
    for (const value of given) {
      const name = text(value.name);
      if (value.isRemoved === true) {
        if (!merged.delete(name))
          throw new Error(
            `稿子里没有「${name}」这一块，有：${[...merged.keys()].join("、")}`,
          );
        continue;
      }
      merged.set(name, partOf(value));
    }
    const parts = [...merged.values()];
    return [
      ...parts.filter(({ isRule }) => !isRule),
      ...parts.filter(({ isRule }) => isRule),
    ];
  }
  function timerOf(value: ToolArgs): PlanTimer {
    const [name, request, replaces] = [
      text(value.name),
      text(value.request),
      text(value.replaces),
    ];
    if (!name || !request)
      throw new Error("timers 的每一条都要有 name 和 request");
    if (replaces && !deps.schedules().some(({ id }) => id === replaces))
      throw new Error(
        `replaces 要写你自己的定时任务 ID，没有这一条：${replaces}。先用 schedule_list 看；不是接手原来的就不写`,
      );
    return {
      name,
      request,
      schedule: scheduleOf(value, undefined),
      ...(replaces ? { replaces } : {}),
    };
  }

  async function draft(given: ToolArgs, caller: Caller): Promise<string> {
    const { threadId } = caller;
    const known = plans.get(threadId);
    const returned = known ? undefined : reminded.get(threadId);
    const args: ToolArgs = returned
      ? {
          ...returned,
          ...given,
          parts: [...records(returned.parts), ...records(given.parts)],
        }
      : given;
    if (args.isDropped === true) {
      await plans.drop(threadId);
      reminded.delete(threadId);
      return "稿子收起来了。应一声就行，不用劝。";
    }
    const pick = <T>(field: string, read: () => T, kept: T | undefined) =>
      args[field] === undefined && kept !== undefined ? kept : read();
    const name = botName(text(args.name)) || known?.name || "";
    const duty = plainOf(text(args.duty)) || known?.duty || "";
    if (!name || !duty) throw new Error("第一次交稿要写 name 和 duty");
    const taken = bots.named(name);
    if (taken)
      throw new Error(
        `已经有一个叫「${taken.name}」的了。是同一类活就告诉用户可以加给它；要另建就换个名字`,
      );
    const parts = mergeParts(known?.parts ?? [], records(args.parts));
    if (!parts.some(({ isRule }) => !isRule))
      throw new Error("稿子要写它怎么干活：parts 至少有一块不是 isRule 的");
    const marks = parts
      .flatMap(({ lines }) => lines.flatMap(({ text: line }) => piecesOf(line)))
      .filter(({ kind }) => kind !== "text").length;
    const said = recorder.userMessages(caller);
    // 他不想看稿的，不为标记多跑一趟。
    if (!known && !marks && !reminded.has(threadId) && !said.some(isInHurry)) {
      reminded.set(threadId, args);
      throw new Error(
        `一处拿不准的都没有标。他没说过、由你替他定的，挑出换个答案做法就不同的几处标上，让他一眼看到。${markHelp}。他真的每一处都说清楚了，原样再交一次`,
      );
    }
    const takes = pick("takes", () => texts(args.takes), known?.takes);
    if (!takes.length)
      throw new Error("要写 takes：哪几类活交给它，例如「周报」「阶段总结」");
    const basics = pick("basics", () => texts(args.basics), known?.basics);
    const unknown = basics.find((id) => !isPreset(id));
    if (unknown) throw new Error(`没有这份基本功：${unknown}`);
    const plan = await plans.put({
      threadId,
      name,
      duty,
      look:
        known?.look ??
        deps.freeLook(
          bots.others().map(({ look }) => look),
          { name, duty, takes },
        ),
      parts,
      takes,
      leaves: pick("leaves", () => texts(args.leaves), known?.leaves),
      tools: pick(
        "tools",
        () => toolIds.filter((id) => texts(args.tools).includes(id)),
        known?.tools,
      ),
      basics,
      sources: args.sources
        ? await Promise.all(texts(args.sources).map(deps.findPath))
        : (known?.sources ?? []),
      asks: pick("asks", () => texts(args.asks), known?.asks),
      timers: pick(
        "timers",
        () => records(args.timers).map(timerOf),
        known?.timers,
      ),
      said: said.length,
      saidFirst: known?.saidFirst ?? said.length,
    });
    const unsure = unsureOf(plan).length;
    const drawn = unsure
      ? `画线的有 ${unsure} 处，请他看一眼，不对直接在上面改。`
      : "没有画线的地方，不要说有。";
    reminded.delete(threadId);
    return [
      `稿子${known ? "改好了" : "交上了"}，用户在对话里看得到，能直接在上面改，不用再复述。现在是这样：`,
      planText(plan),
      known
        ? `告诉他：改了什么；有跟着改的，是哪一处、为什么。再看一遍有没有别处和这次改的对不上，有就接着用 bot_draft 改。${drawn}`
        : `用两三句话告诉他你是按什么理解写的。${drawn}然后停下等他。`,
    ].join("\n\n");
  }

  function needPlan(threadId: string): BotPlan {
    const plan = plans.get(threadId);
    if (!plan)
      throw new Error(
        "还没有稿子。先读 guide_read 的 create，用 bot_draft 写出来给用户看",
      );
    return plan;
  }
  async function create(args: ToolArgs, caller: Caller): Promise<string> {
    const plan = needPlan(caller.threadId);
    const edits = editsOf(plan).length;
    if (edits)
      throw new Error(
        `用户在稿子上写了 ${edits} 处还没改进去，先用 bot_draft 改好`,
      );
    const quote = text(args.userSaid);
    const said = recorder.userMessages(caller);
    // 换过一段对话时前面的数不出来，就都算。
    const later = said.length > plan.said ? said.slice(plan.said) : [];
    const last = said.length > plan.saidFirst ? said.at(-1) : undefined;
    const isAgreed =
      quote !== "" &&
      (later.some((one) => isQuoteOf(one, quote)) ||
        (last !== undefined && isGoAhead(quote) && isQuoteOf(last, quote)) ||
        (isInHurry(quote) && said.some((one) => isQuoteOf(one, quote))));
    if (!isAgreed)
      throw new Error(
        "用户看过这版稿子之后说了可以，才能建：在 userSaid 从一句的开头照抄他那句。他还没说，就停下等他；他也可以自己点「创建」",
      );
    const bot = await plans.make(caller.threadId);
    return `「${bot.name}」建好了，现在就能用，先标着「实习」：它还不清楚用户的习惯，要靠他头几次多看、多提意见才会好用。用两三句话告诉他：以后这类活直接找它，还是由你转给它；头几次交来的请仔细看，哪里不合适直接告诉它，它会照着改自己的做法${bot.wish ? `；还有一处空着（${bot.wish.text}），用到时它会先问` : ""}。`;
  }

  return (name: string, args: ToolArgs, caller: Caller): Promise<string> => {
    if (caller.bot) throw new Error("只有 Supervisor 能新建 Bot");
    return name === "bot_draft" ? draft(args, caller) : create(args, caller);
  };
}

export const isPlanTool = (name: string) =>
  name === "bot_draft" || name === "bot_create";
export type PlanTools = ReturnType<typeof createPlanTools>;
