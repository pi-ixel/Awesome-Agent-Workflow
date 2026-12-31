/**
 * 执行会话的工具：再安排一份、看证据、说一句、收下、叫停。交给 Bot 的那一份用的也是这几个。
 *
 * 守住的规则：用户停下的不推进，推进几次没有进展就找用户，不碰他的旧会话；
 * Bot 做过的让它接着改同一份，带着没做到的不能收下。
 */
import type { GitSnapshot, SessionRecordsHost } from "../../host/types.ts";
import { defaultPace } from "../bots/model.ts";
import type { Standing } from "../bots/standing.ts";
import { choiceOf } from "../ledger/ledger.ts";
import type { MatterActions } from "../matters/actions.ts";
import { describeMatter, describeWork } from "../matters/describe.ts";
import {
  isProven,
  sameSession,
  type Matter,
  type Work,
} from "../matters/model.ts";
import { traced, withWork, type MatterStore } from "../matters/store.ts";
import type { WorkRunner } from "../works/runner.ts";
import {
  records,
  text,
  wholeOf,
  type Caller,
  type ToolArgs,
} from "./caller.ts";
import type { MatterScope } from "./matterScope.ts";
import { criterionIds, refuseLoops, type Planner } from "./planning.ts";
import { scopeOf } from "./sessionTools.ts";

export interface WorkToolDeps {
  readonly matters: MatterStore;
  readonly actions: Pick<MatterActions, "finish">;
  readonly runner: Pick<WorkRunner, "say" | "stop" | "close" | "pump">;
  readonly toolCalls?: SessionRecordsHost["toolCalls"];
  readonly gitStatus: (project: string) => Promise<GitSnapshot>;
  /** 对用户直接交代给 Bot 的那件事说一句。 */
  readonly tellBot?: (
    matter: Matter,
    text: string,
    options: { readonly isUrgent: boolean; readonly isAnswer: boolean },
  ) => Promise<void>;
  /** 手下的 Bot 靠不靠得住。 */
  readonly standing?: Pick<Standing, "struggled" | "settle">;
  /** 连着推进几次没有新进展就停；botId 为空是 Supervisor。 */
  readonly stallLimitOf?: (botId?: string) => number;
  readonly now?: () => number;
}

export function createWorkTools(
  deps: WorkToolDeps,
  scope: MatterScope,
  planner: Pick<Planner, "worksOf">,
) {
  const { matters, actions } = deps;
  const now = deps.now ?? Date.now;
  const {
    isMine,
    nameOf,
    matterOf,
    ownMatter,
    openMatter,
    workOf,
    heard,
    saidBy,
  } = scope;

  /** Bot 做过的那几条有问题，让它接着改同一份：另开一份来补，它不知道，也没人对整份负责。 */
  function refuseSplit(matter: Matter, works: readonly Work[], args: ToolArgs) {
    const items = records(args.works);
    works.forEach((work, index) => {
      if (text(items[index]?.replaces)) return;
      const owner = matter.works.find(
        ({ bot, status, isReplaced, criteria }) =>
          bot !== undefined &&
          status !== "planned" &&
          !isReplaced &&
          (!work.bot || work.bot.id === bot.id) &&
          criteria?.some((id) => work.criteria?.includes(id)),
      );
      if (!owner) return;
      const shared = owner.criteria!.filter((id) =>
        work.criteria?.includes(id),
      );
      throw new Error(
        `${shared.join("、")} 是「${owner.bot!.name}」在 ${owner.id}「${owner.title}」里负责的，不用另外安排：用 work_say 告诉它哪里不对、怎么复现，workId 写 ${owner.id}，它接着改同一份。真要换人做，在这一项写 replaces: ${owner.id}`,
      );
    });
  }

  async function add(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = await ownMatter(args, caller, "matterId");
    if (!matter.approved)
      throw new Error(
        "还没有开始：用 matter_update 改 works，用户同意后再用 matter_start",
      );
    const works = await planner.worksOf(
      args.works,
      matter.works,
      matter.criteria,
      caller,
    );
    if (!works.length) throw new Error("请写 works");
    refuseLoops(works);
    refuseSplit(matter, works, args);
    const borrowed = works.filter(
      ({ how, from }) =>
        how === "continue" &&
        !matter.works.some(
          ({ session }) => session && from && sameSession(session, from),
        ),
    );
    if (borrowed.length)
      saidBy(
        matter,
        caller,
        text(args.userSaid),
        matter.createdAt,
        `接着用用户的会话「${borrowed[0]!.from?.title}」要他同意：先问他，再把同意的原话写进 userSaid；或改用 fork、new`,
      );
    // 接手的：旧的收掉，等着旧的改为等新的。
    const replaced = new Map(
      records(args.works).flatMap((item, index) => {
        const old = text(item.replaces);
        return old ? [[old, works[index]!] as const] : [];
      }),
    );
    for (const id of replaced.keys()) {
      const old = matter.works.find((item) => item.id === id);
      if (!old) throw new Error(`replaces 指向了没有的一项：${id}`);
      if (old.status === "running" || old.status === "waiting")
        throw new Error(`「${old.title}」还在做，先用 work_stop 让它停下`);
    }
    await matters.change(matter.id, (current) => ({
      ...traced(current, {
        at: now(),
        by: "supervisor",
        text: `又安排了：${works.map(({ title }) => title).join("、")}`,
      }),
      works: [
        ...current.works.map((item) => {
          const heir = replaced.get(item.id);
          return {
            ...item,
            // 原来只有它一个、没写过分工的：没交给新会话的都还是它负责。
            ...(current.works.length === 1 && !item.criteria && !heir
              ? {
                  criteria: current.criteria.flatMap(({ id }) =>
                    works.some((next) => next.criteria?.includes(id))
                      ? []
                      : [id],
                  ),
                }
              : {}),
            after: item.after.map((id) => replaced.get(id)?.id ?? id),
            ...(heir
              ? {
                  status: "closed" as const,
                  note: `由「${heir.title}」接手`,
                  isReplaced: true as const,
                  outbox: undefined,
                }
              : {}),
          };
        }),
        ...works.map((item) => {
          const old = current.works.find(
            ({ id }) => replaced.get(id)?.id === item.id,
          );
          return old?.criteria && !item.criteria
            ? { ...item, criteria: old.criteria }
            : item;
        }),
      ],
      waiting: current.waiting?.kind === "limit" ? undefined : current.waiting,
    }));
    // 交给 Bot 的那份由别人接手了，它那边也收掉。
    for (const [id, heir] of replaced) {
      const old = matter.works.find((item) => item.id === id);
      if (old?.matterId)
        await actions.finish(
          old.matterId,
          "dropped",
          `由「${heir.title}」接手`,
          "supervisor",
          { isFromParent: true },
        );
    }
    await heard(matter, caller);
    void deps.runner.pump();
    return `已安排：\n${works.map((work) => describeWork(work, true)).join("\n")}`;
  }

  /** 交给 Bot 的那一份：它那边的记录，和它开的每个会话真的做了什么。 */
  async function botEvidence(args: ToolArgs, work: Work, child: Matter) {
    const parts = await Promise.all(
      child.works.map((one) => evidenceOf(args, child, one)),
    );
    return [
      describeWork(work, true),
      `它那边的记录：\n${describeMatter(child, { self: `「${work.bot?.name ?? "Bot"}」` })}`,
      ...parts,
    ].join("\n\n");
  }

  async function evidence(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = await matterOf(args, caller, "matterId");
    if (!matter.works.length)
      return "这件事没有开会话，不用查。你自己运行的命令，把输出里说明结果的那几行原样抄进 matter_check 的 quote。";
    const work = workOf(matter, args);
    const child = work.matterId ? matters.get(work.matterId) : undefined;
    return child
      ? botEvidence(args, work, child)
      : evidenceOf(args, matter, work);
  }

  async function evidenceOf(
    args: ToolArgs,
    matter: Matter,
    work: Work,
  ): Promise<string> {
    const parts = [describeWork(work, true)];
    if (work.session && deps.toolCalls) {
      const limit = wholeOf(args.limit, 1, 60) ?? 12;
      const page = await deps.toolCalls({
        scope: scopeOf(work.session),
        ...(work.how === "continue" && matter.approved
          ? { from: new Date(matter.approved.at).toISOString() }
          : {}),
        onlyActions: true,
        limit,
        maxOutput: args.isFull === true ? 6000 : 1200,
        ...(text(args.query) ? { query: text(args.query) } : {}),
      });
      parts.push(
        page.calls.length
          ? `运行过的命令和改动（${page.total} 次${page.total > page.calls.length ? `中最近的 ${page.calls.length} 次` : ""}，旧的在前）：\n${page.calls
              .map(
                (call) =>
                  `- 第 ${call.turn} 轮${call.at ? ` ${new Date(call.at).toLocaleTimeString("zh-CN", { hour12: false })}` : ""} ${call.command ?? call.title}${
                    call.exitCode === undefined
                      ? call.status && call.status !== "completed"
                        ? `（${call.status}）`
                        : ""
                      : `（退出码 ${call.exitCode}）`
                  }${call.files.length ? `｜改了 ${call.files.join("、")}` : ""}${call.output ? `\n  ${call.output.replace(/\n/g, "\n  ")}` : ""}`,
              )
              .join("\n")}`
          : `没有${text(args.query) ? `提到「${text(args.query)}」的` : "运行过命令，也没有改"}${text(args.query) ? "命令或输出" : "过文件"}。`,
      );
    }
    const snapshot = work.project
      ? await deps.gitStatus(work.project).catch(() => null)
      : null;
    if (snapshot?.repoRoot)
      parts.push(
        snapshot.changes.length
          ? `项目里没提交的改动：${snapshot.changes
              .slice(0, 30)
              .map(({ path }) => path)
              .join(
                "、",
              )}${snapshot.changes.length > 30 ? ` 等 ${snapshot.changes.length} 个` : ""}`
          : "项目里没有未提交的改动。",
      );
    if (work.reply)
      parts.push(`会话最后的回复（只是它自己说的）：\n${work.reply}`);
    return parts.join("\n\n");
  }

  /** Supervisor 对 Bot 自己的那件事说话：从原来那件事交过去的，算在那一份上。 */
  async function sayToBot(
    args: ToolArgs,
    caller: Caller,
    child: Matter,
  ): Promise<string> {
    if (child.parent)
      return say(
        {
          ...args,
          matterId: child.parent.matterId,
          workId: child.parent.workId,
        },
        caller,
      );
    openMatter(child);
    const said = text(args.text);
    if (!said) throw new Error("请写要说的话");
    if (!deps.tellBot) throw new Error("现在不能和 Bot 说话");
    const quote = text(args.userSaid);
    if (quote) saidBy(child, caller, quote, 0, "");
    if (child.waiting?.kind === "stopped" && !quote)
      throw new Error(
        "用户停下了这件事。他说接着做之后再说，并在 userSaid 照抄那句原话",
      );
    await heard(child, caller);
    await deps.tellBot(child, said, {
      isUrgent: args.isUrgent === true,
      isAnswer: quote !== "",
    });
    return `已经告诉「${nameOf(child.owner)}」了。`;
  }

  async function say(args: ToolArgs, caller: Caller): Promise<string> {
    const wanted = await matterOf(args, caller, "matterId");
    if (!isMine(wanted, caller)) return sayToBot(args, caller, wanted);
    const matter = openMatter(wanted);
    if (!matter.approved) throw new Error("还没有开始");
    const work = workOf(matter, args);
    const child = work.matterId ? matters.get(work.matterId) : undefined;
    const stallLimit =
      deps.stallLimitOf?.(caller.bot?.id) ?? defaultPace.stallLimit;
    const said = text(args.text);
    if (!said) throw new Error("请写要说的话");
    const choice = choiceOf(args);
    if (choice && !(choice.what && choice.basis && choice.category))
      throw new Error(
        "ownChoice 要写明定成什么（what）、依据（basis）和是哪类事（category），用户才看得懂、才能说以后这类要不要问他。没有替他定什么就不填",
      );
    if (work.status === "stopped" || matter.waiting?.kind === "stopped") {
      saidBy(
        matter,
        caller,
        text(args.userSaid),
        matter.waiting?.kind === "stopped"
          ? matter.waiting.at
          : (work.endedAt ?? 0),
        "用户停下了这个会话。他说接着做之后再说，并在 userSaid 照抄那句原话",
      );
      await matters.change(matter.id, (current) => ({
        ...withWork(current, work.id, { status: "idle", pushes: 0 }),
        waiting:
          current.waiting?.kind === "stopped" ? undefined : current.waiting,
      }));
    } else if (work.pushes >= stallLimit)
      throw new Error(
        `已经连续推进「${work.title}」${stallLimit} 次，没有新的标准做到。停下来用 matter_ask 找用户：卡在哪、试过什么、你建议怎么办`,
      );
    else if (text(args.userSaid))
      saidBy(matter, caller, text(args.userSaid), 0, "请写 userSaid");
    const why = text(records([args.rework])[0]?.why);
    const different = text(records([args.rework])[0]?.different);
    const count = work.rework?.count ?? 0;
    // 说不出和上次有什么不同的重试，多半还是一样的结果。
    if (why && work.pushes > 0 && !different)
      throw new Error(
        `「${work.title}」已经打回过，还是不行。先弄清上次为什么没改好，在 rework 的 different 写这次换了什么做法；想不出新做法，就用 matter_ask 找用户，说清试过什么`,
      );
    const plan = await reviewDesign(matter, work, text(args.plan));
    const added = criterionIds(args.criteria, matter.criteria, work.title);
    if (work.status === "closed" || added.length)
      await matters.change(matter.id, (current) => {
        const latest = current.works.find(({ id }) => id === work.id) ?? work;
        return withWork(current, work.id, {
          ...(latest.status === "closed" ? { status: "idle" as const } : {}),
          ...(added.length
            ? {
                criteria: [...new Set([...(latest.criteria ?? []), ...added])],
              }
            : {}),
        });
      });
    await heard(matter, caller);
    // 他在首页回的多半是 Bot 问的那句。
    if (child && text(args.userSaid)) await heard(child, caller);
    if (why)
      await matters.change(matter.id, (current) =>
        withWork(current, work.id, {
          rework: { count: count + 1, why, at: matters.now() },
        }),
      );
    const held = await deps.runner.say(
      matter.id,
      work.id,
      different ? `${said}\n\n上次没改好，这次换个做法：${different}` : said,
      args.isUrgent === true,
      text(args.userSaid) !== "",
    );
    if (work.bot && held === null) {
      const hint =
        why &&
        (await deps.standing?.struggled(
          work.bot.id,
          text(records([args.rework])[0]?.kind) || work.title,
          why,
          count + 1,
        ));
      return `已经告诉「${work.bot.name}」了。它交回或有问题时会叫你来看。${hint || ""}`;
    }
    return held === "planned"
      ? "它还没有打开过，这句话已经补进交代里，轮到它就开始。"
      : held === "busy"
        ? "会话还在回复，等它停下就发出。"
        : held === "viewing"
          ? "用户正看着这个会话，先不打断。话放在事项里，用户离开后自动发出，也可以由他点发送。"
          : plan === "look" || plan === "try"
            ? "已经让它照着查了，查完会叫你来看。现在停下，用一两句话告诉用户准备重点查哪几件事，要补的说一声，不想等说「直接交」。不用等他回。"
            : "已经告诉它了。它停下时会叫你来看。";
  }

  /** 审负责审查的会话写的设计：没审过不让它查，要不要放开命令也由这里定。 */
  async function reviewDesign(matter: Matter, work: Work, plan: string) {
    if (!work.isCritique) return "";
    if (!plan) {
      if (work.critiqueStep === "design" && work.status === "idle")
        throw new Error(
          "它在等你审审视设计：在 plan 写 redo（重想）、look（照着看，不跑命令）或 try（有非跑不可的，而且确定碰不到真的，才放开命令）",
        );
      return "";
    }
    if (plan !== "redo" && plan !== "look" && plan !== "try")
      throw new Error("plan 只能写 redo、look 或 try");
    if (work.status === "running" || work.status === "waiting")
      throw new Error("它还在忙，等它停下看过它写的，再定 plan");
    await matters.change(matter.id, (current) =>
      withWork(current, work.id, {
        critiqueStep: plan === "redo" ? "design" : plan,
      }),
    );
    return plan;
  }

  /** Bot 带着没做到的交回来，不能当没看见就收下；原来那件事里已经另外证明了的不算。 */
  function refuseUnmet(matter: Matter, work: Work) {
    const child = work.matterId ? matters.get(work.matterId) : undefined;
    const missing = (child?.criteria ?? []).filter(
      (item) =>
        !isProven(item) &&
        matter.criteria.some(({ id }) => id === item.of) &&
        !matter.criteria.some((own) => own.id === item.of && isProven(own)),
    );
    if (!missing.length) return;
    const lines = missing.map(
      ({ of, id, text: item, note }) =>
        `- ${of ?? id} ${item}${note ? `：${note}` : ""}`,
    );
    throw new Error(
      `「${work.bot?.name}」交回时有没做到的，还不能收下：\n${lines.join("\n")}\n差在它身上的，用 work_say 让它接着做；是别人那份的问题，先让做那份的改好，再用 work_say 让它重新验一遍；只有用户看了才能判断的，用 matter_ask 问他，他说行就用 matter_check 记下，再来收下`,
    );
  }

  async function done(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = await ownMatter(args, caller, "matterId");
    const work = workOf(matter, args);
    const summary = text(args.summary);
    if (!summary) throw new Error("请写 summary");
    refuseUnmet(matter, work);
    await deps.runner.close(matter.id, work.id, summary);
    const news = work.bot
      ? ((await deps.standing?.settle(work.bot.id)) ?? "")
      : "";
    const next = matter.works.filter(({ after }) => after.includes(work.id));
    return `${
      next.length
        ? `已记下。接着开始：${next.map(({ title }) => title).join("、")}`
        : "已记下。"
    }${news}`;
  }

  async function stop(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = await ownMatter(args, caller, "matterId");
    const work = workOf(matter, args);
    await deps.runner.stop(matter.id, work.id, "supervisor", text(args.reason));
    return "已停下。";
  }

  return { add, evidence, say, done, stop };
}
