/**
 * 改设置的工具：用户说的「以后都要怎样」、他纠正过的做法，附着原话记进配置，和他在设置里改的是同一份。
 *
 * - 纠正的只是眼前这一件，就只记给这一类事，不推到别处；他说了以后都这样才每次都用；
 * - 新说的换掉旧的；他删掉、撤回过的，不拿同一句话再学回来；
 * - 会让它少问用户、多做主的，要他自己这么说过；
 * - Bot 还能照他说的改自己的工作方法和参考资料：只动说到的那一步，不在旁边另加规则。
 */
import {
  editText,
  reviewTexts,
  startTexts,
  type BotConfigEditor,
  type BotEdit,
} from "../bots/config.ts";
import {
  mainBot,
  newRule,
  reviewModes,
  startModes,
  type Bot,
  type BotRule,
} from "../bots/model.ts";
import { skillText } from "../bots/library.ts";
import { editSteps, stepsOf } from "../bots/method.ts";
import type { BotStore } from "../bots/store.ts";
import type { Recorder } from "../ledger/recorder.ts";
import { text, type Caller, type ToolArgs } from "./caller.ts";
import { isQuoteOf, squash } from "./quotes.ts";

const everyone: ReadonlySet<string> = new Set(["所有人", "所有", "全部"]);
const tellHim = "用一句话应一声；他在这里看得到这条改动，也能撤回";

/** 说法有出入也认得出是哪一条；对得上几条时不猜。 */
export function closest<T>(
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

/** 他说的是以后都这样，不只是眼前这一件。 */
const lasting =
  /以后|今后|往后|从现在起|每次|每回|每个|一律|统一|所有|任何|凡是|不管|总是|永远|从来|记住|都要|都别|都不|都用|都按|always|never/i;
/** 他说的只是这一次。 */
const onlyOnce =
  /(就|只|仅|先)是?(这一?次|这一?回|今天)|这一?(次|回|份)(先|就|例外|特殊)|下不为例/;
/** 照着做会少问他、替他多做主的说法。 */
export const loosening =
  /(不用|不必|无需|不需要|别)再?(先|来|跟我)?(问|确认|请示|等)|(直接|自动|自行)(就)?(提交|推送|发布|发送|删除|合并|上线|付款)/;

export const listText = (items: readonly string[]) =>
  items.length ? `现有的：${items.join("；")}` : "现在一条都没有";

export function createConfigTools(deps: {
  readonly bots: Pick<BotStore, "store" | "named" | "get" | "main" | "others">;
  readonly config: Pick<BotConfigEditor, "edit" | "addRule" | "store">;
  readonly recorder: Pick<Recorder, "userMessages">;
  /** 文件或目录在的话返回完整路径，不在就报错。 */
  readonly findPath: (path: string) => Promise<string>;
  /** 用户对还在实习的 Bot 提了意见。 */
  readonly onTaught?: (botId: string) => Promise<unknown>;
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

  /** 从这句话记下的规则，他后来删掉或撤回过。 */
  const isForgotten = (targetId: string, quote: string) =>
    config.store.getState().some(({ botId, edit, undoneAt }) => {
      if (botId !== targetId || edit.kind !== "rule") return false;
      if (undoneAt) return edit.after?.from === quote;
      return !edit.after && edit.before?.from === quote;
    });

  /** 记成规则之前：说清只用在哪类事上，不替他放宽，不学回他删掉的。 */
  function ruleText(
    wanted: string,
    when: string,
    quote: string,
    targetId: string,
  ): string {
    if (isForgotten(targetId, quote))
      throw new Error("从这句话记下的规则，他已经删掉了，不再记回来");
    if (loosening.test(wanted) && !loosening.test(quote))
      throw new Error(
        "这样记会少问他、替他多做主，他没有这么说过。只记他说到的；以后某类事不用再问他，要他自己说了，用 ledger_ask_first 改",
      );
    if (when) return wanted.startsWith(when) ? wanted : `${when}：${wanted}`;
    if (!lasting.test(quote))
      throw new Error(
        "他这句说的是眼前这一件，没说以后都这样：在 when 写明是哪类事，几个字，例如「公告」「接口改动」，以后只在这类事上照着做",
      );
    return wanted;
  }

  /** 改它自己工作方法里的一步：找到是哪一份、哪一步，其余不动。 */
  function stepEdit(args: ToolArgs, target: Bot, quote: string): BotEdit {
    const wanted = text(args.text);
    const isRemoved = args.isRemoved === true;
    if (onlyOnce.test(quote) && !lasting.test(quote))
      throw new Error(
        "他说的只是这一次，工作方法不用改：把手上的改好，告诉他「只改这一次」",
      );
    if (!isRemoved && loosening.test(wanted) && !loosening.test(quote))
      throw new Error(
        "这样改会少问他、替他多做主，他没有这么说过。只改他说到的",
      );
    const all = target.skills.flatMap((skill) =>
      skill.own ? [{ skill, own: skill.own }] : [],
    );
    if (!all.length)
      throw new Error(
        "你没有自己的工作方法可改，把他的要求记成 rule，when 写是哪类事",
      );
    const names = `你自己的有：${all.map(({ own }) => own.name).join("、")}`;
    const method = text(args.method);
    const named = method
      ? (all.find(({ skill }) => skill.id === method) ??
        closest(all, ({ own }) => own.name, method))
      : undefined;
    if (method && !named)
      throw new Error(`「${method}」没有，或者是随应用来的，改不了。${names}`);
    const within = named ? [named] : all;
    const findStep = (said: string) => {
      const found = closest(
        within.flatMap((one) =>
          stepsOf(one.own.text).map((step) => ({ one, step })),
        ),
        ({ step }) => step,
        said,
      );
      if (found) return found;
      const shipped = target.skills.find(
        (skill) => !skill.own && skillText(skill)?.text.includes(said),
      );
      throw new Error(
        shipped
          ? `「${skillText(shipped)!.name}」是随应用来的，改不了。把他的要求记成 rule，when 写是哪类事`
          : `找不到这一步，或者对得上好几处：${said}。照抄原来的整步。${within
              .map(
                ({ own }) =>
                  `\n「${own.name}」：\n${stepsOf(own.text)
                    .map((step) => `- ${step}`)
                    .join("\n")}`,
              )
              .join("")}`,
      );
    };
    const replaced = text(args.replaces) || (isRemoved ? wanted : "");
    const from = replaced ? findStep(replaced) : undefined;
    const after = text(args.after) ? findStep(text(args.after)) : undefined;
    const one = from?.one ?? after?.one ?? (within.length === 1 && within[0]);
    if (!one) throw new Error(`加在哪一份里？在 method 写它的名字。${names}`);
    if (after && after.one !== one)
      throw new Error("replaces 和 after 要在同一份工作方法里");
    const { skill, own } = one;
    const next = editSteps(own.text, {
      ...(from ? { from: from.step } : {}),
      ...(isRemoved ? {} : { to: wanted }),
      ...(after && after.step !== from?.step ? { after: after.step } : {}),
    });
    if (!stepsOf(next).length)
      throw new Error("只剩这一步了，去掉就什么也没有。问他想换成怎么做");
    return {
      kind: "skill",
      before: skill,
      after: { ...skill, own: { ...own, text: next } },
    };
  }

  /** 动手前要先看的资料。 */
  async function sourceEdit(
    wanted: string,
    isRemoved: boolean,
    { sources }: Bot,
  ): Promise<BotEdit | string> {
    if (!isRemoved) {
      const after = await deps.findPath(wanted);
      return sources.includes(after)
        ? "这份资料已经有了，每次动手前先看它"
        : { kind: "item", field: "sources", after };
    }
    const before = closest(sources, (path) => path, wanted);
    if (!before)
      throw new Error(`没有这份资料：${wanted}。${listText(sources)}`);
    return { kind: "item", field: "sources", before };
  }

  /** 照这句话改过，他撤回了。 */
  const isTakenBack = (targetId: string, quote: string, edit: BotEdit) =>
    config.store
      .getState()
      .some(
        (change) =>
          change.botId === targetId &&
          change.undoneAt !== undefined &&
          change.basis === quote &&
          editText(change.edit) === editText(edit),
      );

  /** 加的、去掉的是哪一条；已经是这样了的说明一声，不算出错。 */
  function changeOf(
    what: string,
    wanted: string,
    isRemoved: boolean,
    target: Bot,
    isCommon: boolean,
    callerId: string | undefined,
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
    if (what === "start" || what === "review") {
      if (target.id !== mainBot || isCommon)
        throw new Error("这一项只有一份，对所有人都算，不写 who");
      const options =
        what === "start"
          ? startModes.map((mode) => [mode, startTexts[mode]] as const)
          : reviewModes.map((mode) => [mode, reviewTexts[mode]] as const);
      const chosen = options.find(
        ([, name]) => squash(name) === squash(wanted),
      );
      if (!chosen)
        throw new Error(
          `text 只能写：${options.map(([, name]) => name).join("、")}`,
        );
      const field = what === "start" ? "startMode" : "reviewMode";
      return target[field] === chosen[0]
        ? `现在就是「${chosen[1]}」`
        : { kind: "value", field, before: target[field], after: chosen[0] };
    }
    if (target.id === mainBot || isCommon)
      throw new Error(
        "你自己的接收范围和职责不在这里改，记成规则；接收范围和职责是给 Bot 的，在 who 写它的名字",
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
    if (what !== "duty")
      throw new Error(
        `请写 what，只能是 ${target.id === callerId ? "step（改你工作方法里的一步）、rule、source、take、leave、duty" : "rule、take、leave、duty、start、review"}`,
      );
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
    // 照抄的就是工作方法里的一步、或写了放在哪一步后面，那改的就是它，不在旁边另记规则。
    const isStep =
      caller.bot !== undefined &&
      (text(args.after) !== "" ||
        (text(args.replaces) !== "" &&
          target.skills.some(
            ({ own }) =>
              own &&
              closest(stepsOf(own.text), (step) => step, text(args.replaces)),
          ) &&
          !closest(target.rules, (rule) => rule.text, text(args.replaces))));
    const given = text(args.what);
    const what = isStep && (!given || given === "rule") ? "step" : given;
    const isRemoved = args.isRemoved === true;
    const source = { basis: quote, threadId: caller.threadId };
    const taught = async () => {
      if (target.isTrial && !isCommon) await deps.onTaught?.(target.id);
    };
    if (what === "step" || what === "source") {
      if (!caller.bot) throw new Error("工作方法和参考资料，用 bot_improve 改");
      const edit =
        what === "step"
          ? stepEdit(args, target, quote)
          : await sourceEdit(wanted, isRemoved, target);
      if (typeof edit === "string") return `${edit}。`;
      if (isTakenBack(target.id, quote, edit))
        throw new Error("照这句话改过，他撤回了，不再改回去");
      await config.edit(target.id, edit, source);
      await taught();
      return `改好了，从现在起照着做。${editText(edit)}。${tellHim}`;
    }
    const edit = changeOf(
      what,
      wanted,
      isRemoved,
      target,
      isCommon,
      caller.bot?.id,
    );
    if (edit === "add") {
      const rule = ruleText(wanted, text(args.when), quote, target.id);
      const whose = isCommon
        ? "所有人都要守的"
        : target.id === (caller.bot?.id ?? mainBot)
          ? ""
          : `「${target.name}」的`;
      const rules = isCommon ? bots.store.getState().common : target.rules;
      const replaced = text(args.replaces);
      if (replaced) {
        const before = closest(rules, (item) => item.text, replaced);
        if (!before)
          throw new Error(
            `没有这条规则：${replaced}。${listText(rules.map((item) => item.text))}`,
          );
        await config.edit(
          target.id,
          {
            kind: "rule",
            ...(isCommon ? { isCommon: true as const } : {}),
            before,
            after: { ...newRule(rule, quote, Date.now()), id: before.id },
          },
          source,
        );
        await taught();
        return `已经把${whose}规则「${before.text}」换成：${rule}。从现在起照着做。${tellHim}`;
      }
      if (rules.some((item) => squash(item.text) === squash(rule)))
        return "这条规则已经有了，照着做就行。";
      await config.addRule(target.id, rule, source, isCommon);
      await taught();
      return `已经记成${whose}规则：${rule}。从现在起照着做。${tellHim}`;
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
    await taught();
    return `已经${isRemoved ? "去掉" : "记下"}了，从现在起按这个来。${tellHim}`;
  };
}

export type ConfigTools = ReturnType<typeof createConfigTools>;
