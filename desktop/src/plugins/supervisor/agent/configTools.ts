/** 改设置的工具：用户在对话里说的「以后都要怎样」，照他的原话记进配置，和他在设置里改的是同一份。 */
import type { BotConfigEditor, BotEdit } from "../bots/config.ts";
import { mainBot, type Bot, type BotRule } from "../bots/model.ts";
import type { BotStore } from "../bots/store.ts";
import type { Recorder } from "../ledger/recorder.ts";
import { text, type Caller, type ToolArgs } from "./caller.ts";
import { isQuoteOf, squash } from "./quotes.ts";

const everyone: ReadonlySet<string> = new Set(["所有人", "所有", "全部"]);
const tellHim = "用一句话应一声；他在这里看得到这条改动，也能撤回";

/** 说法有出入也认得出是哪一条；对得上几条时不猜。 */
function closest<T>(
  items: readonly T[],
  textOf: (item: T) => string,
  wanted: string,
): T | undefined {
  const same = items.find((item) => squash(textOf(item)) === squash(wanted));
  if (same) return same;
  const near = items.filter((item) => {
    const [a, b] = [squash(textOf(item)), squash(wanted)];
    return a.includes(b) || b.includes(a);
  });
  return near.length === 1 ? near[0] : undefined;
}

const listText = (items: readonly string[]) =>
  items.length ? `现有的：${items.join("；")}` : "现在一条都没有";

export function createConfigTools(deps: {
  readonly bots: Pick<BotStore, "store" | "named" | "get" | "main" | "others">;
  readonly config: Pick<BotConfigEditor, "edit" | "addRule">;
  readonly recorder: Pick<Recorder, "userMessages">;
}) {
  const { bots, config, recorder } = deps;

  /** 给谁记；所有 Bot 共用的规则也记在自己名下，只是写明是共用的。 */
  function targetOf(args: ToolArgs, { bot }: Caller) {
    const own = bot ?? bots.main();
    const who = text(args.who);
    if (!who || bot) return { target: own, isCommon: false };
    if (everyone.has(who)) return { target: own, isCommon: true };
    const named = bots.named(who);
    if (!named)
      throw new Error(
        `没有叫「${who}」的 Bot，有：${bots
          .others()
          .map(({ name }) => name)
          .join("、")}。给你自己记的不写 who`,
      );
    return { target: named, isCommon: false };
  }

  /** 加的、去掉的是哪一条；已经是这样了的说明一声，不算出错。 */
  function changeOf(
    what: string,
    wanted: string,
    isRemoved: boolean,
    target: Bot,
    isCommon: boolean,
  ): BotEdit | string {
    if (what === "rule") {
      const rules: readonly BotRule[] = isCommon
        ? bots.store.getState().common
        : target.rules;
      const known = closest(rules, (rule) => rule.text, wanted);
      if (!isRemoved)
        return known && squash(known.text) === squash(wanted)
          ? "这条规则已经有了，照着做就行"
          : "add";
      if (!known)
        throw new Error(
          `没有这条规则：${wanted}。${listText(rules.map((rule) => rule.text))}`,
        );
      return {
        kind: "rule",
        ...(isCommon ? { isCommon: true as const } : {}),
        before: known,
      };
    }
    if (target.id === mainBot || isCommon)
      throw new Error(
        "你自己只有规则能改；接收范围和职责是给 Bot 的，在 who 写它的名字",
      );
    if (what === "take" || what === "leave") {
      const field = what === "take" ? "takes" : "leaves";
      const items = target[field];
      const known = closest(items, (item) => item, wanted);
      if (!isRemoved)
        return known && squash(known) === squash(wanted)
          ? `「${target.name}」的${what === "take" ? "接收" : "不接收"}里已经有「${known}」了`
          : { kind: "item", field, after: wanted };
      if (!known)
        throw new Error(`没有「${wanted}」这一条。${listText(items)}`);
      return { kind: "item", field, before: known };
    }
    if (what !== "duty") throw new Error("what 只能是 rule、take、leave、duty");
    return {
      kind: "value",
      field: "duty",
      before: target.duty,
      after: isRemoved ? "" : wanted,
    };
  }

  return async (args: ToolArgs, caller: Caller): Promise<string> => {
    const wanted = text(args.text);
    const quote = text(args.userSaid);
    if (!wanted) throw new Error("请写 text：要记的内容");
    if (
      !quote ||
      !recorder.userMessages(caller).some((said) => isQuoteOf(said, quote))
    )
      throw new Error(
        "用户在这段对话里没有说过这句话，或者没有引全。请从一句的开头照抄原话；他没说过就不要改",
      );
    const { target, isCommon } = targetOf(args, caller);
    const edit = changeOf(
      text(args.what),
      wanted,
      args.isRemoved === true,
      target,
      isCommon,
    );
    const source = { basis: quote, threadId: caller.threadId };
    if (edit === "add") {
      await config.addRule(target.id, wanted, source, isCommon);
      return `已经记成${isCommon ? "所有人都要守的" : target.id === (caller.bot?.id ?? mainBot) ? "" : `「${target.name}」的`}规则：${wanted}。从现在起照着做。${tellHim}`;
    }
    if (typeof edit === "string") return `${edit}。`;
    // 原来归它、现在说不归它的，两边不能都写着。
    if (edit.kind === "item" && edit.after) {
      const other = edit.field === "takes" ? "leaves" : "takes";
      const opposite = closest(target[other], (item) => item, edit.after);
      if (opposite && squash(opposite) === squash(edit.after))
        await config.edit(
          target.id,
          { kind: "item", field: other, before: opposite },
          source,
        );
    }
    await config.edit(target.id, edit, source);
    return `已经${args.isRemoved === true ? "去掉" : "记下"}了，从现在起按这个来。${tellHim}`;
  };
}

export type ConfigTools = ReturnType<typeof createConfigTools>;
