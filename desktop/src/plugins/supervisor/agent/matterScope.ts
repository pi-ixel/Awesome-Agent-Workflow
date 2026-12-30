/**
 * 谁能碰哪件事，和用户说过的话去哪里找。
 *
 * 各管各的：Bot 只看得到、改得了自己的事，也叫不动别的 Bot；Supervisor 都看得到，
 * 要 Bot 怎么做就跟它说，不替它改。
 */
import { hasTool, mainBot, type Bot } from "../bots/model.ts";
import type { MatterActions } from "../matters/actions.ts";
import { isOpen, isOwnedBy, type Matter, type Work } from "../matters/model.ts";
import type { MatterStore } from "../matters/store.ts";
import { mainThread, type Threads } from "../threads/threads.ts";
import { saidInWork } from "../works/runner.ts";
import { clip, text, type Caller, type ToolArgs } from "./caller.ts";
import type { EvidenceChecker, Place } from "./evidence.ts";

/** 手下的 Bot。 */
export interface BotDirectory {
  readonly get: (id: string) => Bot | undefined;
  readonly named: (name: string) => Bot | undefined;
  /** 接受分派的。 */
  readonly roster: () => readonly Bot[];
  readonly others: () => readonly Bot[];
}

export interface ScopeDeps {
  readonly matters: MatterStore;
  readonly actions: Pick<MatterActions, "answered" | "decided">;
  readonly threads: Pick<Threads, "targetOf">;
  readonly evidence: Pick<EvidenceChecker, "userQuote">;
  /** 一个都没建时为空。 */
  readonly bots?: BotDirectory;
}

/** 依据是核对过的用户原话。 */
export const saidPrefix = "用户在";

export function createMatterScope(deps: ScopeDeps) {
  const { matters, actions } = deps;
  const selfOf = ({ bot }: Caller) => bot?.id ?? mainBot;
  const isMine = (matter: Matter, caller: Caller) =>
    isOwnedBy(matter, selfOf(caller));
  const hasWorks = ({ bot }: Caller) => !bot || hasTool(bot, "works");
  const nameOf = (botId: string | undefined) =>
    (botId && deps.bots?.get(botId)?.name) || "Bot";
  /** 在结果里怎么称呼交代它的一方。 */
  const ownText = (matter: Matter, caller: Caller) => ({
    ...(isMine(matter, caller) ? {} : { self: `「${nameOf(matter.owner)}」` }),
    hasSessions: isMine(matter, caller) ? hasWorks(caller) : true,
  });

  async function matterOf(
    args: ToolArgs,
    caller: Caller,
    key: "id" | "matterId" = "id",
  ): Promise<Matter> {
    const id = text(args[key]) || caller.matterId;
    if (!id) {
      const open = matters.store
        .getState()
        .items.filter((matter) => isOpen(matter) && isMine(matter, caller))
        .slice(0, 8);
      if (open.length === 1) return open[0]!;
      throw new Error(
        open.length
          ? `请写明是哪个事项（${key}）：${open.map((item) => `${item.id} ${item.title}`).join("、")}`
          : "还没有事项，先用 matter_open 记下",
      );
    }
    const matter = await matters.find(id);
    // Bot 看不到别人的，和没有一样。
    if (!matter || (caller.bot && !isMine(matter, caller)))
      throw new Error(`没有这个事项：${id}`);
    return matter;
  }

  /** 要改的只能是自己的；Bot 的由它自己改，跟它说就行。 */
  async function ownMatter(
    args: ToolArgs,
    caller: Caller,
    key: "id" | "matterId" = "id",
  ): Promise<Matter> {
    const matter = await matterOf(args, caller, key);
    if (!isMine(matter, caller))
      throw new Error(
        `「${matter.title}」归「${nameOf(matter.owner)}」管，这里不能替它改。要它怎么做，用 work_say 告诉它，matterId 写 ${matter.id}`,
      );
    return openMatter(matter);
  }

  function workOf(matter: Matter, args: ToolArgs): Work {
    const id = text(args.workId);
    if (id) {
      const work = matter.works.find((item) => item.id === id);
      if (!work)
        throw new Error(
          `「${matter.title}」里没有 ${id}，有：${matter.works.map((item) => `${item.id} ${item.title}`).join("、")}`,
        );
      return work;
    }
    const open = matter.works.filter(({ status }) => status !== "closed");
    const only =
      open.length === 1
        ? open[0]
        : matter.works.length === 1
          ? matter.works[0]
          : undefined;
    if (!only)
      throw new Error(
        matter.works.length
          ? `有几个执行会话，请写明 workId：${matter.works.map((item) => `${item.id} ${item.title}`).join("、")}`
          : "这个事项还没有执行会话",
      );
    return only;
  }

  /** 照用户说的办了，他可能是在别处（如主对话）说的：事项不用再等他。 */
  async function heard(matter: Matter, caller: Caller) {
    if (caller.turn?.kind !== "user") return;
    // 他这句说的是晚点再定：跟会话交代一声不等于定下来了。
    const { waiting } = matter;
    if (waiting?.isHeard && waiting.said === caller.turn.text) return;
    await actions.answered(matter.id, caller.turn.text);
    await actions.decided(matter.id);
  }

  const openMatter = (matter: Matter) => {
    if (!isOpen(matter))
      throw new Error(`「${matter.title}」已经结束了，要接着做请用户重新打开`);
    return matter;
  };

  /** 一段对话是用户说话的地方；还没开过的没有。 */
  function placeOf(label: string, id: string | undefined): readonly Place[] {
    const target = id && deps.threads.targetOf(id);
    return target ? [{ label, target }] : [];
  }

  /** 用户可能在哪些地方说过话：交代它的那件事、它交给 Bot 的几份里说的也算。 */
  function placesOf(matter: Matter, caller: Caller): readonly Place[] {
    const related: readonly Matter[] = [
      matter,
      ...[
        matter.parent?.matterId,
        matter.follows,
        ...matter.works.map(({ matterId }) => matterId),
      ].flatMap((id) => (id && matters.get(id)) || []),
    ];
    const leads = [
      ...new Set([mainThread, ...related.map(({ owner }) => owner)]),
    ];
    return [
      { label: "这段对话", target: caller.target },
      ...related.flatMap((one) =>
        placeOf(
          one.owner === matter.owner
            ? "事项对话"
            : one.owner
              ? `「${nameOf(one.owner)}」的事项对话`
              : "Supervisor 的事项对话",
          one.id,
        ),
      ),
      ...leads.flatMap((id) =>
        id === mainThread
          ? placeOf("主对话", id)
          : placeOf(`和「${nameOf(id)}」的对话`, id),
      ),
      ...related.flatMap((one) =>
        one.works.flatMap(({ id, session }) =>
          session
            ? [
                {
                  label: `会话「${session.title}」`,
                  target: session,
                  said: (since: number) => saidInWork(one, id, since),
                },
              ]
            : [],
        ),
      ),
    ];
  }

  function saidBy(
    matter: Matter,
    caller: Caller,
    quote: string,
    since: number,
    need: string,
  ): string {
    if (!quote) throw new Error(need);
    const found = deps.evidence.userQuote(
      quote,
      placesOf(matter, caller),
      since,
    );
    if (!found)
      throw new Error(
        `用户${since ? "在这之后" : ""}没有说过「${clip(quote, 40)}」。从一句的开头照抄原话；他没说过就先问他`,
      );
    return `${saidPrefix}${found.from}里说：${quote}`;
  }

  return {
    isMine,
    hasWorks,
    nameOf,
    ownText,
    matterOf,
    ownMatter,
    openMatter,
    workOf,
    heard,
    placeOf,
    placesOf,
    saidBy,
  };
}

export type MatterScope = ReturnType<typeof createMatterScope>;
