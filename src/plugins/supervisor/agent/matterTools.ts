/**
 * 事项的工具，Supervisor 和 Bot 用的是同一套：记下、改、开始、核对、问用户、结束。
 *
 * 判断由它们做，这里守住几条规则：没有用户的同意不开始（他设了直接开始的除外）、不改要求；没有能检验的证据不算完成；
 * 结果由谁来看按用户设的办。谁能碰哪件事见 matterScope，怎么拆成几份见 planning，
 * 执行会话的几个工具见 workTools。
 */
import type {
  LiveSessionSnapshot,
  SessionTarget,
} from "../../project/service.ts";
import { inspectSkill, skillText } from "../bots/library.ts";
import {
  defaultPace,
  type Bot,
  type ReviewMode,
  type StartMode,
} from "../bots/model.ts";
import {
  mergeCriteria,
  newMatterId,
  type MatterActions,
} from "../matters/actions.ts";
import {
  calledIn,
  describeMatter,
  describeQuestion,
  describeReview,
  describeWork,
  matterLine,
} from "../matters/describe.ts";
import {
  isOpen,
  isProven,
  metCount,
  sameSession,
  statusOf,
  unowned,
  type Criterion,
  type Matter,
  type MatterDecision,
  type MatterOrigin,
  type MatterSource,
  type Waiting,
  type WaitingDeliverable,
  type WaitingOption,
  type Work,
} from "../matters/model.ts";
import { traced } from "../matters/store.ts";
import { toRef } from "../sessions/finder.ts";
import {
  isLeadThread,
  type Threads,
  type ThreadSeed,
} from "../threads/threads.ts";
import { userMessagesOf } from "../works/runner.ts";
import {
  clip,
  records,
  text,
  texts,
  type Caller,
  type ToolArgs,
} from "./caller.ts";
import type { EvidenceChecker, EvidenceInput } from "./evidence.ts";
import {
  createMatterScope,
  saidPrefix,
  type ScopeDeps,
} from "./matterScope.ts";
import {
  createPlanner,
  projectNamed,
  refuseLoops,
  refuseUnowned,
  type PlannerDeps,
} from "./planning.ts";
import { createHandover, riskOf } from "./handover.ts";
import { createWorkTools, type WorkToolDeps } from "./workTools.ts";

/** 用户定的做事尺度，见 bots/model.ts。 */
export interface MatterPace {
  readonly startMode: StartMode;
  readonly reviewMode: ReviewMode;
  readonly inspectGuide: string;
}
const usualPace = (): MatterPace => ({
  ...defaultPace,
  inspectGuide: skillText({ id: inspectSkill, isOn: true })!.text,
});

export interface MatterToolDeps extends ScopeDeps, PlannerDeps, WorkToolDeps {
  readonly actions: MatterActions;
  readonly threads: Pick<Threads, "ensure" | "targetOf">;
  readonly evidence: EvidenceChecker;
  readonly pace?: () => MatterPace;
  readonly taskTitle: (id: string) => string | undefined;
  readonly live: (target: SessionTarget) => LiveSessionSnapshot | undefined;
  /** 用户要做完由他验收，不能自己结束。botId 为空是 Supervisor。 */
  readonly needsAcceptance: (botId?: string) => boolean;
  /** 这类事要先问用户，不能只问 Supervisor。 */
  readonly isAskFirst?: (category: string, botId?: string) => boolean;
  /** 在主对话里说过的，带进事项自己的对话。 */
  readonly seedOf: (caller: Caller, request: string) => ThreadSeed;
  readonly onOpened: (matter: Matter) => void;
}

/** 用户设了直接开始，不用再等他点头。 */
export const directBasis = ({ origin }: Pick<Matter, "origin">) =>
  `按你的设置直接开始：${origin.text}`;

/** 问过他之后，这段对话里也要留下问的是什么，他回头看得懂自己答的是哪句。 */
const askedText =
  "最后把问他的那句话原样说一遍（不带 [[ ]]），不加别的，然后停下等他。";

/** 汇报箱请示正文上限：放开足够篇幅交代背景与依据，只拦异常倾倒整篇日志。 */
const askChars = 1200;
function checkAsk(said: string): string {
  const { length } = [...said];
  if (length > askChars)
    throw new Error(
      `汇报正文过长：现在有 ${length} 个字，最多 ${askChars} 个；把改动清单放进 deliverables，备选方案放进 options，要点写清即可`,
    );
  return said;
}

/** 请他验收的说明，说完结论还要问出口，他才好直接答；漏了的补上。 */
function reviewAsk(said: string): string {
  const isAsked = !said || /[？?]\s*$/.test(said);
  return checkAsk(isAsked ? said : `${said}\n你看一眼，没问题我就收尾，行吗？`);
}

function deliverablesOf(value: unknown): readonly WaitingDeliverable[] {
  return records(value)
    .map((item) => ({
      target: text(item.target),
      detail: text(item.detail),
    }))
    .filter(({ target, detail }) => target || detail)
    .slice(0, 8);
}

function optionsOf(value: unknown): readonly WaitingOption[] {
  return records(value)
    .map((item) => ({
      label: text(item.label),
      detail: text(item.detail),
      ...(item.recommended === true ? { recommended: true as const } : {}),
    }))
    .filter(({ label, detail }) => label && detail)
    .slice(0, 4);
}

/** 只是应了一声，没说要做什么。 */
const isNod = (said: string) =>
  said.replace(
    /行|好的?|可以|没问题|同意|就这[么样]|[按照]你说的|嗯|对|是的?|ok|yes|开始|做|吧|了|呀|啊|[\s，,。！!~、]/gi,
    "",
  ) === "";

/** 催着要，不想等挑错。 */
const hurry = /直接交|不(?:用|要|必)?(?:再)?挑|别挑|不等了|不用等|别等了/;

export function createMatterTools(deps: MatterToolDeps) {
  const { matters, actions } = deps;
  const now = deps.now ?? Date.now;
  const scope = createMatterScope(deps);
  const {
    isMine,
    hasWorks,
    nameOf,
    ownText,
    matterOf,
    ownMatter,
    placeOf,
    placesOf,
    saidBy,
  } = scope;
  const { worksOf, rearrange, strayText } = createPlanner(deps);
  const pace = deps.pace ?? usualPace;
  const handoverGate = createHandover({
    ...deps,
    reviewMode: () => pace().reviewMode,
    inspectGuide: () => pace().inspectGuide,
  });
  const workTools = createWorkTools(deps, scope, { worksOf });

  const projectIn = (input: string): string => {
    const path = deps.resolveProject(input);
    if (!path) throw new Error(`没有找到项目：${input}`);
    return path;
  };

  const decisionsOf = (
    value: unknown,
    start: number,
  ): readonly MatterDecision[] =>
    records(value).map((item, index) => {
      const decided = text(item.text);
      const basis = text(item.basis);
      if (!decided || !basis)
        throw new Error("decisions 每条要写 text 和 basis");
      return { id: `d${start + index}`, text: decided, basis, at: now() };
    });

  /** 会在用户自己的会话里说话，要让他知道。 */
  const reusedText = (works: readonly Work[]) => {
    const titles = works.flatMap(({ how, from }) =>
      how === "continue" && from ? [`「${from.title}」`] : [],
    );
    return titles.length
      ? `会接着用用户的会话${titles.join("")}，回复里要告诉他。`
      : "";
  };

  async function sourcesOf(value: unknown): Promise<readonly MatterSource[]> {
    const wanted = records(value).map((item) => ({
      id: text(item.sessionId),
      said: text(item.said),
    }));
    if (!wanted.length) return [];
    if (wanted.some(({ id, said }) => !id || !said))
      throw new Error("sources 每条要写 sessionId 和 said");
    const { sessions } = await deps.finder.find({
      sessionIds: wanted.map(({ id }) => id),
      limit: 50,
    });
    return wanted.map(({ id, said }) => {
      const found = sessions.find(({ sessionId }) => sessionId === id);
      if (!found) throw new Error(`没有找到会话：${id}`);
      return {
        session: toRef(found),
        said,
        ...(found.isOwn ? { isOwn: true as const } : {}),
      };
    });
  }

  // ---- 事项 ----

  async function list(args: ToolArgs, caller: Caller): Promise<string> {
    const group = text(args.group) || "open";
    const query = text(args.query).toLowerCase();
    if (group === "ended" || group === "all") await matters.loadEnded();
    const found = matters.store.getState().items.filter((matter) => {
      const status = statusOf(matter);
      const isWanted =
        group === "all" ||
        (group === "open" && status !== "ended") ||
        group === status;
      return (
        // 交给 Bot 的几份在原来那件事里看，不另列。
        (isMine(matter, caller) || (!caller.bot && !matter.parent)) &&
        isWanted &&
        (!query ||
          `${matter.title}\n${matter.goal}\n${matter.result}`
            .toLowerCase()
            .includes(query))
      );
    });
    return found.length
      ? found
          .slice(0, 40)
          .map((matter) =>
            matterLine(
              matter,
              isMine(matter, caller) ? "" : nameOf(matter.owner),
            ),
          )
          .join("\n")
      : "没有符合的事项。";
  }

  function followedBy(id: string): Matter | undefined {
    if (!id) return undefined;
    const matter = matters.get(id);
    if (!matter?.owner || matter.parent)
      throw new Error(
        `follows 要写 Bot 做完的、用户直接交代它的那件事的 id，没有这样的：${id}`,
      );
    return matter;
  }

  /** 他在 Bot 那边就说过要接着做这一步的，不用再说一遍；只是答应那边开始的不算。 */
  function askedThere({ follows }: Matter, quote: string): string | undefined {
    const followed = follows ? matters.get(follows) : undefined;
    if (!followed || isNod(quote)) return undefined;
    const name = nameOf(followed.owner);
    const found = deps.evidence.userQuote(quote, [
      ...placeOf(`「${name}」的事项对话`, followed.id),
      ...placeOf(`和「${name}」的对话`, followed.owner),
    ]);
    return found && `${saidPrefix}${found.from}里说：${quote}`;
  }

  /** 记下之后接着做什么。他一开口就让做的，还没听过安排，这一轮开始不了，直接说清，免得白试一次。 */
  function nextText(
    caller: Caller,
    works: readonly Work[],
    follows: Matter | undefined,
  ): string {
    if (follows)
      return `用户在「${nameOf(follows.owner)}」那边说过要做这一步的，现在就用 matter_start，userSaid 照抄他说这一步的那句；没说过的，等他看过再开始。`;
    if (caller.isUnattended) return "用户现在不在，等他看过再开始。";
    if (pace().startMode === "direct")
      return `用户选了「直接开始」：他让做的，现在就用 matter_start，userSaid 不填；再用几句话告诉他目标、完成标准和安排。他只是在商量的，说给他听就停下。${reusedText(works)}`;
    const tell = "把目标、安排和拿不准的用几句话说给他听，问要不要开始";
    return `${
      answeredAt(caller) === undefined
        ? `还没有开始：用户还没听过这个安排，这一轮不能开始。${tell}，然后停下等他。`
        : `还没有开始。这些已经和用户说过、他也说了开始的，现在就用 matter_start；没说过的，${tell}。`
    }${reusedText(works)}`;
  }

  async function open(args: ToolArgs, caller: Caller): Promise<string> {
    const title = text(args.title);
    const goal = text(args.goal);
    const criteria = texts(args.criteria);
    const request = text(args.request);
    const missing = Object.entries({ title, goal, criteria, request }).flatMap(
      ([name, value]) => (value.length ? [] : [name]),
    );
    if (missing.length)
      throw new Error(
        `title、goal、criteria 和 request 都要写，缺 ${missing.join("、")}`,
      );
    // 他说的是「没问题，收尾吧」：先把手上这件了结，不能拿这句话去开别的事。
    const reviewing = matters.get(caller.threadId);
    if (
      caller.turn?.kind === "user" &&
      reviewing &&
      isOpen(reviewing) &&
      reviewing.waiting?.kind === "review"
    )
      throw new Error(
        `先不记别的：${describeReview(reviewing)}他还提了别的事的，了结之后再记`,
      );
    const taskId = text(args.taskId) || null;
    if (taskId && !deps.taskTitle(taskId))
      throw new Error(`没有找到看板任务：${taskId}`);
    const same = matters.store
      .getState()
      .items.find(
        (matter) =>
          isOpen(matter) &&
          isMine(matter, caller) &&
          (matter.title === title || (taskId && matter.taskId === taskId)),
      );
    if (same)
      throw new Error(
        `已经有这件事了：[${same.id}] ${same.title}。改它用 matter_update`,
      );
    const where = projectNamed(args.project);
    const project = where ? projectIn(where) : null;
    const follows = caller.bot ? undefined : followedBy(text(args.follows));
    const sources = await sourcesOf(args.sources);
    const terms = mergeCriteria(
      { criteria: [], changes: [] },
      criteria.map((item) => ({ text: item })),
    );
    const works = hasWorks(caller)
      ? await worksOf(args.works, [], terms, caller, undefined, [], title)
      : [];
    refuseLoops(works);
    refuseUnowned(works, terms);
    // 不开会话的自己做，不用等安排。
    const isPlanned = works.length > 0 || !hasWorks(caller);
    const decisions = decisionsOf(args.decisions, 1);
    const risk = riskOf(args.risk);
    const at = now();
    const origin: MatterOrigin =
      caller.turn?.kind === "schedule"
        ? { kind: "schedule", text: caller.turn.text }
        : taskId
          ? { kind: "task", text: request }
          : { kind: "user", text: request };
    const matter: Matter = {
      id: newMatterId(),
      ...(caller.bot ? { owner: caller.bot.id } : {}),
      ...(follows ? { follows: follows.id } : {}),
      title,
      goal,
      criteria: terms,
      decisions,
      sources,
      unsure: texts(args.unsure),
      ...(risk ? { risk } : {}),
      works,
      origin,
      taskId,
      ...(project ? { project } : {}),
      result: "",
      changes: [],
      trace: [{ at, by: "supervisor", text: "记下了这件事" }],
      next: 1 + decisions.length,
      createdAt: at,
      updatedAt: at,
      ...(isPlanned
        ? {
            waiting: {
              kind: "start" as const,
              text: "看过目标和完成标准，没问题就开始",
              at,
            },
          }
        : {}),
      ...(isLeadThread(caller.threadId) ? {} : { isUnseen: true as const }),
    };
    await deps.threads.ensure(matter.id, title, deps.seedOf(caller, request));
    await matters.create(matter);
    deps.consultant.assign(matter.id);
    deps.onOpened(matter);
    return [
      `已记下：[${matter.id}] ${title}`,
      `完成标准：${matter.criteria.map(({ id, text: item }) => `${id} ${item}`).join("；")}`,
      ...(works.length
        ? [
            `安排：\n${works.map((work) => describeWork(work, true)).join("\n")}`,
          ]
        : []),
      strayText(caller, works),
      isPlanned
        ? nextText(caller, works, follows)
        : "还没有安排执行会话，谈清之后用 matter_update 补上 works。",
    ]
      .filter(Boolean)
      .join("\n");
  }

  async function update(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = await ownMatter(args, caller);
    const written = records(args.criteria).map((item) => ({
      id: text(item.id),
      text: text(item.text),
    }));
    if (written.some((item) => !item.text))
      throw new Error("criteria 每条都要写 text；要去掉的写进 dropCriteria");
    const dropped = texts(args.dropCriteria);
    const missing = dropped.filter(
      (id) => !matter.criteria.some((item) => item.id === id),
    );
    if (missing.length)
      throw new Error(
        `dropCriteria 里没有这几条：${missing.join("、")}，有：${matter.criteria.map(({ id, text: item }) => `${id} ${item}`).join("；")}`,
      );
    const rewritten = matter.criteria.flatMap((item) =>
      dropped.includes(item.id)
        ? []
        : [written.find(({ id }) => id === item.id) ?? item],
    );
    // 改完之后的标准；编号和存下时给的一样。
    const terms =
      written.length || dropped.length
        ? mergeCriteria(matter, [
            ...rewritten,
            ...written.filter(
              ({ id, text: item }) =>
                !matter.criteria.some((old) => old.id === id) &&
                !rewritten.some((old) => old.text === item),
            ),
          ])
        : matter.criteria;
    if (dropped.length && !terms.length)
      throw new Error("完成标准不能全去掉，至少留一条");
    const wanted = {
      ...(text(args.title) ? { title: text(args.title) } : {}),
      ...(text(args.goal) ? { goal: text(args.goal) } : {}),
      ...(terms === matter.criteria ? {} : { criteria: terms }),
    };
    const works =
      args.works === undefined && args.dropWorks === undefined
        ? undefined
        : matter.approved
          ? null
          : await rearrange(
              args,
              matter.works,
              terms,
              caller,
              written.length
                ? written.flatMap(
                    ({ id, text: item }) =>
                      terms.find((term) => term.id === id) ??
                      terms.find((term) => term.text === item) ??
                      [],
                  )
                : terms,
            );
    if (works === null)
      throw new Error(
        "这件事已经开始了，这里不能再改 works，去掉它再提交。改某一项要做的，用 work_say 告诉那个会话（还没打开的也行）；再加会话用 work_add",
      );
    const decisions = decisionsOf(args.addDecisions, matter.next);
    const sources = await sourcesOf(args.addSources);
    const risk = riskOf(args.risk);
    const done: string[] = [];
    if (Object.keys(wanted).length) {
      const basis = matter.approved
        ? saidBy(
            matter,
            caller,
            text(args.userSaid),
            matter.approved.at,
            "已经开始的事，改目标或标准要用户说过：在 userSaid 照抄他的原话。他没说就用 matter_ask 问",
          )
        : text(args.userSaid)
          ? saidBy(matter, caller, text(args.userSaid), 0, "")
          : text(args.reason) || "整理时改的";
      if (await actions.changeTerms(matter.id, wanted, "supervisor", basis))
        done.push(
          `要求已改，用户能看到改动前后${wanted.criteria ? `。现在的标准：${terms.map(({ id, text: item }) => `${id} ${item}`).join("；")}` : ""}`,
        );
    }
    if (!matter.approved && text(args.userSaid)) {
      const basis = saidBy(matter, caller, text(args.userSaid), 0, "");
      if (await credit(matter.id, caller, basis))
        done.push("记下了前面的改动是照他的话改的");
    }
    if (
      works ||
      decisions.length ||
      sources.length ||
      risk ||
      args.unsure !== undefined
    ) {
      await matters.change(matter.id, (current) => ({
        ...current,
        ...(works
          ? {
              works,
              waiting: {
                kind: "start" as const,
                text: "看过目标和完成标准，没问题就开始",
                at: now(),
              },
            }
          : {}),
        decisions: [...current.decisions, ...decisions],
        sources: [
          ...current.sources.filter(
            (old) =>
              !sources.some((next) => sameSession(old.session, next.session)),
          ),
          ...sources,
        ],
        ...(args.unsure === undefined ? {} : { unsure: texts(args.unsure) }),
        ...(risk ? { risk } : {}),
        next: current.next + decisions.length,
      }));
      await actions.shareDecisions(
        matter.id,
        decisions,
        // 要求也一起改了的，那边已经叫 Supervisor 看过。
        caller.turn?.kind === "user" && !Object.keys(wanted).length,
      );
      done.push("记录已更新");
    }
    const project = projectNamed(args.project);
    if (project) {
      if (matter.works.length || works?.length)
        throw new Error("已经安排了执行会话，归在它们的项目里，不用写 project");
      const path = projectIn(project);
      if (path !== matter.project) {
        await matters.change(matter.id, (current) => ({
          ...current,
          project: path,
        }));
        done.push("归到了这个项目");
      }
    }
    if (args.isLater === true) {
      const said = caller.turn?.kind === "user" ? caller.turn.text : "";
      if (await actions.shelve(matter.id, said))
        done.push("先不催他了，等他再提起");
    }
    if (args.isSettled === true) {
      if (await actions.unask(matter.id)) done.push("问用户的那件事已经撤下");
    }
    if (!done.length) return "没有要改的。";
    if (Object.keys(wanted).length || decisions.length)
      await actions.decided(matter.id);
    const latest = matters.get(matter.id) ?? matter;
    if (latest.waiting?.kind === "review" && caller.turn?.kind === "user")
      done.push(describeReview(latest).replace(/。$/, ""));
    const running = latest.works.filter(({ status }) =>
      ["running", "waiting", "idle"].includes(status),
    );
    const loose = unowned(latest);
    return [
      `${done.join("；")}。`,
      ...(Object.keys(wanted).length && matter.parent
        ? [
            "Supervisor 那边对应的标准也跟着改了，别的几份受不受影响由它看，不用你管。",
          ]
        : []),
      ...(loose.length
        ? [
            `这几条还没有会话负责：${loose.map(({ id, text: item }) => `${id} ${item}`).join("；")}。${matter.approved ? "用 work_say 的 criteria 交给做过它的会话，或用 work_add 另外安排" : "开始之前用 works 写明归哪一项，写它的 id 和负责的全部 criteria"}`,
          ]
        : []),
      ...(Object.keys(wanted).length && matter.approved && running.length
        ? [
            `执行会话还不知道要求变了（用户就是在那个会话里说的除外），用 work_say 告诉它：${running.map(({ id, title }) => `${id} ${title}`).join("、")}`,
          ]
        : Object.keys(wanted).length && matter.approved && latest.works.length
          ? [
              `现在没有会话在做。要接着改的，用 work_say 让做过它的会话接着做：${latest.works.map(({ id, title }) => `${id} ${title}`).join("、")}`,
            ]
          : []),
      ...(works
        ? [
            `现在的安排：\n${works.map((work) => describeWork(work, true)).join("\n")}\n还没有开始，等用户同意。`,
          ]
        : []),
      ...(Object.keys(wanted).length && !matter.approved && !text(args.userSaid)
        ? [
            "这次没写是照用户哪句话改的，开始前要先说给他听。就是他说的，再用 matter_update 把那句原话填进 userSaid。",
          ]
        : []),
    ].join("\n");
  }

  const isHis = ({ basis }: Matter["changes"][number]) =>
    basis.startsWith(saidPrefix);

  /** 开始之前照他刚说的话改的，补上是哪句：他同意的就是这些，不用再说一遍。 */
  async function credit(id: string, caller: Caller, basis: string) {
    const answered = answeredAt(caller);
    let isCredited = false;
    await matters.change(id, (matter) => {
      const changes = matter.changes.map((change) => {
        if (answered === undefined || change.at < answered || isHis(change))
          return change;
        isCredited = true;
        return { ...change, basis };
      });
      return isCredited ? { ...matter, changes } : null;
    });
    return isCredited;
  }

  /** 引起这一轮的那句话是什么时候说的；它要是在回应 Supervisor，不是一开口就说的。 */
  function answeredAt({ turn, target }: Caller): number | undefined {
    if (turn?.kind !== "user") return undefined;
    const items = deps.live(target)?.items ?? [];
    const index = items.map(({ kind }) => kind).lastIndexOf("user");
    const message = items[index];
    if (message?.kind !== "user" || !userMessagesOf([message]).length)
      return undefined;
    const isAnswer = items
      .slice(0, index)
      .some((item) => item.kind === "assistant" && item.text.trim());
    const at = Date.parse(message.createdAt);
    return isAnswer && Number.isFinite(at) ? at : undefined;
  }

  /**
   * 什么时候之后说的同意才算：用户要看过现在的内容。
   * 先谈清、他说了开始才记下来的，和照他的话改的，就是他同意的内容，不用再说一遍。
   */
  function agreedSince(matter: Matter, caller: Caller): number {
    const answered = answeredAt(caller);
    if (answered !== undefined && matter.createdAt >= answered)
      return answered - 1;
    return Math.max(
      matter.createdAt,
      ...matter.changes
        .filter(
          (change) =>
            !(answered !== undefined && change.at >= answered && isHis(change)),
        )
        .map(({ at }) => at),
    );
  }

  async function start(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = await ownMatter(args, caller);
    if (matter.approved) return "已经开始了。";
    if (!matter.works.length && hasWorks(caller))
      throw new Error("还没有安排执行会话，先用 matter_update 写 works");
    refuseUnowned(matter.works, matter.criteria);
    const quote = text(args.userSaid);
    // 用户不在场时自己发现的事，还是等他看过。
    const isDirect =
      !quote && pace().startMode === "direct" && !caller.isUnattended;
    if (/收尾|验收/.test(quote) && !/开始|开工|动手|去做|做吧/.test(quote))
      throw new Error(
        `没有开始：用户说「${clip(quote, 40)}」是让做完的那件收尾，不是同意开始「${matter.title}」。先说给他听，问他要不要做，然后停下等他`,
      );
    const since = agreedSince(matter, caller);
    const places = placesOf(matter, caller);
    const asked = askedThere(matter, quote);
    // 他说过，但说在记录变动之前：说清差在哪，免得让他把同意再说一遍。
    if (
      !asked &&
      quote &&
      !deps.evidence.userQuote(quote, places, since) &&
      deps.evidence.userQuote(quote, places)
    )
      throw new Error(
        since > matter.createdAt
          ? `用户说「${clip(quote, 40)}」之后，要求又改过：${matter.changes.at(-1)!.basis}。照他的话改的，用 matter_update 把他要求改的那句原话填进 userSaid，再来开始；你自己要改的，先说给他听，等他同意`
          : `没有开始，不要说已经开工了。用户说「${clip(quote, 40)}」的时候还没听过你的安排：现在把目标、安排和拿不准的说给他听，问他要不要开始，然后停下等他同意`,
      );
    const basis =
      asked ??
      (isDirect ? directBasis(matter) : undefined) ??
      saidBy(
        matter,
        caller,
        quote,
        since,
        "要用户同意才能开始：把他同意的那句话照抄进 userSaid",
      );
    await actions.approve(matter.id, basis);
    if (!matter.works.length)
      return caller.threadId === matter.id
        ? "已开始。现在就做，做完用 matter_check 逐条记下，再用 matter_end 结束。"
        : "已开始，接下来在这件事自己的对话里做，做完会告诉用户。在这里用一句话说一声就停下，不要在这里做。";
    const names = [
      ...new Set(matter.works.flatMap(({ bot }) => bot?.name ?? [])),
    ];
    const sessions = matter.works.filter(({ bot }) => !bot).length;
    return `已开始。${[
      ...(sessions
        ? [`${sessions} 个执行会话按安排进行，停下时会叫你来看`]
        : []),
      ...(names.length
        ? [`「${names.join("」「")}」各做各的那份，交回或有问题时会叫你来看`]
        : []),
    ].join("；")}。${reusedText(matter.works)}`;
  }

  async function check(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = await ownMatter(args, caller);
    const wanted = records(args.checks);
    if (!wanted.length) throw new Error("请写 checks");
    const results = await Promise.all(
      wanted.map(async (item) => {
        const id = text(item.criterion);
        const criterion = matter.criteria.find((entry) => entry.id === id);
        if (!criterion)
          return {
            error: `没有 ${id}，有：${matter.criteria.map((entry) => entry.id).join("、")}`,
          };
        const note = text(item.note);
        if (item.met !== true)
          return {
            next: {
              ...criterion,
              evidence: undefined,
              state: "unmet" as const,
              note,
              checkedAt: now(),
            },
          };
        // 给了几份的，取第一份对得上的。
        const given = records([item.evidence].flat());
        if (!given.length) return { error: `${id} 做到了要写 evidence` };
        let problem = "";
        for (const raw of given) {
          const kind = text(raw.kind);
          if (!["command", "file", "user", "reply"].includes(kind)) {
            problem ||= "evidence.kind 只能是 command、file、user、reply";
            continue;
          }
          const input: EvidenceInput = {
            kind: kind as EvidenceInput["kind"],
            quote: text(raw.quote),
            ...(text(raw.path) ? { path: text(raw.path) } : {}),
            ...(raw.isFailureExpected === true
              ? { isFailureExpected: true }
              : {}),
          };
          try {
            const evidence = await deps.evidence.verify(
              matter,
              input,
              placesOf(matter, caller),
              caller.target,
            );
            return {
              next: {
                ...criterion,
                state: "met" as const,
                note,
                evidence,
                checkedAt: now(),
              },
            };
          } catch (cause) {
            problem ||= cause instanceof Error ? cause.message : String(cause);
          }
        }
        return { error: `${id} 没有记成做到：${problem}` };
      }),
    );
    const nexts = new Map<string, Criterion>(
      results.flatMap(({ next }) => (next ? [[next.id, next]] : [])),
    );
    const saved = nexts.size
      ? await matters.change(matter.id, (current) => {
          const criteria = current.criteria.map((item) => {
            const next = nexts.get(item.id);
            // 核对期间标准改过的不算。
            return next && next.text === item.text ? next : item;
          });
          const isAdvancing =
            criteria.filter(isProven).length >
            current.criteria.filter(isProven).length;
          return {
            ...traced(current, {
              at: now(),
              by: "supervisor",
              text: `核对了标准：做到 ${metCount({ criteria })}/${criteria.length}`,
            }),
            criteria,
            works: isAdvancing
              ? current.works.map((work) => ({ ...work, pushes: 0 }))
              : current.works,
          };
        })
      : matter;
    const latest = saved ?? matter;
    const missing = latest.criteria.filter((item) => !isProven(item));
    return [
      ...results.flatMap(({ error }) => (error ? [error] : [])),
      `现在做到 ${metCount(latest)}/${latest.criteria.length}。`,
      missing.length
        ? `还没有能检验的证据：\n${missing.map((item) => `- ${item.id} ${item.text}${item.state === "met" ? "（只有会话自己说）" : item.note ? `：${item.note}` : ""}`).join("\n")}`
        : `每条都有证据了，可以用 matter_end ${matter.parent ? "交回" : "结束"}。`,
    ].join("\n");
  }

  /** 每条都有证据、可以结束时，再看证据有没有过时。 */
  async function refuseStale(matter: Matter): Promise<void> {
    const stale = await Promise.all(
      matter.criteria.map(async ({ id, evidence }) => {
        const reason =
          evidence && (await deps.evidence.staleReason(matter, evidence));
        return reason ? [`${id}：${reason}`] : [];
      }),
    );
    if (stale.flat().length)
      throw new Error(
        `这几条的证据过时了：\n${stale.flat().join("\n")}\n再用 matter_check 记一次`,
      );
  }

  /** 同一轮里接着问第二件：和还没答的那句合成一次问，不让后一句把前一句顶掉。有一句归用户定的，就一起问他。 */
  function joined(
    { waiting }: Matter,
    { turnStartedAt }: Caller,
    next: Omit<Waiting, "at">,
  ): Omit<Waiting, "at"> {
    if (
      !waiting ||
      turnStartedAt === undefined ||
      waiting.at < turnStartedAt ||
      !["question", "upward"].includes(waiting.kind) ||
      next.text.includes(waiting.text)
    )
      return next;
    const attention = [waiting.attention, next.attention]
      .filter(Boolean)
      .join("\n");
    const category =
      (waiting.kind === "question" && waiting.category) || next.category;
    return {
      kind: [waiting.kind, next.kind].includes("question")
        ? "question"
        : "upward",
      // 选法各是各的，写进各自那句后面。
      text: [waiting, next].map(describeQuestion).join("\n\n"),
      ...(attention ? { attention } : {}),
      ...(category ? { category } : {}),
      ...(next.recordId ? { recordId: next.recordId } : {}),
    };
  }

  /** Bot 问的：属于先问用户的、用户直接交代的，送到用户；其余送到 Supervisor。 */
  async function askUp(
    args: ToolArgs,
    caller: Caller,
    { id }: Bot,
    matter: Matter,
    recordId?: string,
  ) {
    const said = checkAsk(text(args.text));
    if (!said) throw new Error("请写要问什么");
    const category = text(args.category);
    const options = optionsOf(args.options);
    const attention = text(args.attention);
    const isForUser =
      !matter.parent || (deps.isAskFirst?.(category, id) ?? false);
    const asking = joined(matter, caller, {
      kind: isForUser ? "question" : "upward",
      text: said,
      ...(options.length ? { options } : {}),
      ...(attention ? { attention } : {}),
      ...(category ? { category } : {}),
      ...(recordId ? { recordId } : {}),
    });
    await actions.wait(matter.id, asking);
    return asking.kind === "question"
      ? `${asking.text === said ? "" : "和前面那句合在一起，"}已经放进汇报箱等用户处理了。${askedText}`
      : "已经送到 Supervisor 那里，它答复了会叫你接着做。现在停下，用一句话说你在等什么。";
  }

  async function askUser(args: ToolArgs, caller: Caller, recordId?: string) {
    // 手上没有事项时，要问的就是眼前说的这些：不能逼它为了问一句去建一件。
    if (
      !text(args.id) &&
      !caller.matterId &&
      !matters.store
        .getState()
        .items.some((matter) => isOpen(matter) && isMine(matter, caller))
    )
      throw new Error(
        caller.isUnattended
          ? "现在没有在办的事项，不用这个工具问：把要问的写在结果里，用户会看到"
          : "现在没有在办的事项，不用这个工具问：直接在回复里问用户，问完停下等他。不要为了问去建事项",
      );
    const matter = await ownMatter(args, caller);
    if (!matter.approved)
      throw new Error("这件事还在商量，直接在对话里问用户就行");
    if (caller.bot) return askUp(args, caller, caller.bot, matter, recordId);
    const isReview = text(args.kind) === "review";
    /** 他要先看：没查完也给，写明哪些没查。 */
    const unseen = isReview ? text(args.unchecked) : "";
    if (unseen)
      saidBy(
        matter,
        caller,
        text(args.userSaid),
        0,
        "用户说要先看，才能没查完就给他：在 userSaid 照抄他那句。他没说就先查完",
      );
    const said = (isReview ? reviewAsk : checkAsk)(text(args.text));
    if (!said) throw new Error("请写要用户定什么");
    const result = text(args.result);
    if (isReview && !result)
      throw new Error("请用户验收时要写 result：做成了什么，他通过后留作结果");
    const deliverables = deliverablesOf(args.deliverables);
    const options = optionsOf(args.options);
    const attention = text(args.attention);
    const unchecked = matter.criteria.filter(({ state }) => state === "open");
    if (isReview && !unseen && unchecked.length)
      throw new Error(
        `还没核对完，不能请用户验收：\n${unchecked.map((item) => `- ${item.id} ${item.text}`).join("\n")}\n先用 matter_check 逐条记下。只有用户能判断的，met 填 false，note 写要他看什么`,
      );
    if (isReview && !unseen && matter.criteria.every(isProven)) {
      await refuseStale(matter);
      throw new Error(
        "每条标准都有证据了，用 matter_end 结束。要由用户验收的，它会替你请他看",
      );
    }
    let checked = unseen && `先给你看的，这些还没查：${unseen}`;
    if (isReview && !unseen) {
      const passed = await handoverGate.check(
        await skipped(matter, args, caller),
        args,
      );
      if ("wait" in passed) return passed.wait;
      ({ checked } = passed);
    }
    const asking = {
      kind: isReview ? ("review" as const) : ("question" as const),
      text: said,
      ...(result ? { result } : {}),
      ...(deliverables.length ? { deliverables } : {}),
      ...(checked ? { checked } : {}),
      ...(options.length ? { options } : {}),
      ...(attention ? { attention } : {}),
      ...(text(args.category) ? { category: text(args.category) } : {}),
      ...(recordId ? { recordId } : {}),
    };
    await actions.wait(
      matter.id,
      isReview ? asking : joined(matter, caller, asking),
    );
    return `已经放进汇报箱等他处理了。${askedText}`;
  }

  /** 交给 Bot 的那份可以带着没做到的交回，但每条都要核对过：没看的、只听会话说的不行。 */
  function refuseUnproven(matter: Matter) {
    const missing = matter.criteria.filter((item) => !isProven(item));
    const loose = matter.parent
      ? missing.filter(({ state }) => state !== "unmet")
      : missing;
    if (!loose.length) return;
    const lines = loose.map((item) => `${item.id} ${item.text}`).join("；");
    throw new Error(
      matter.parent
        ? `还不能交回，这几条没有能检验的证据：${lines}。做到了的，用 matter_check 补上证据；确实没做到、或测出来就是不行的，用 matter_check 把 met 记成 false，note 写清差在哪、怎么复现，再交回`
        : `还不能结束，这几条没有能检验的证据：${lines}。补上证据，或用 matter_ask 请用户验收`,
    );
  }

  /** 用户点过名要别的 Bot 接着做的，交回时没写上，这一步就没人管了。 */
  function refuseForgotten(matter: Matter, { bot }: Caller, next: string) {
    if (!bot || matter.parent) return;
    const forgotten = calledIn(matter, deps.bots?.others() ?? []).filter(
      ({ id, name }) => id !== bot.id && !next.includes(name),
    );
    if (!forgotten.length) return;
    const names = forgotten.map(({ name }) => `「${name}」`).join("、");
    throw new Error(
      `用户说过做完要${names}接着做。把这一步写进 next，写上它的名字，由 Supervisor 安排；你自己跑过测试不算替它做了。真的不用做的，在 next 里写明为什么`,
    );
  }

  /**
   * 做完了要不要请用户看：自己设了「结果验收」的，每一份都请他看。
   * 没设的 Bot，分派来的由 Supervisor 核对；用户直接交代的，后面没有别人接着做才请他看，
   * 免得整件事还没好就来问几遍。
   */
  const needsReview = ({ parent }: Matter, { bot }: Caller, next: string) =>
    deps.needsAcceptance(bot?.id) ||
    (bot !== undefined && !parent && !next && deps.needsAcceptance());

  /** 他说了不用挑错、直接交的，照办；没说过的不算。 */
  async function skipped(matter: Matter, args: ToolArgs, caller: Caller) {
    const quote = text(args.skipSaid);
    if (!quote || matter.isDirect) return matter;
    return handoverGate.skip(
      matter,
      saidBy(
        matter,
        caller,
        quote,
        0,
        "不挑错要用户说过：在 skipSaid 照抄他那句",
      ),
    );
  }

  /** 用户直接交代给 Bot 的，他看过没通过又改了一遍：记下差在哪，次数多了标出来。 */
  async function noteMiss(matter: Matter, args: ToolArgs, { bot }: Caller) {
    if (!bot || matter.parent || !matter.reviews) return;
    const [miss] = records([args.lastMiss]);
    const why = text(miss?.why);
    if (miss?.isNewAsk === true) return;
    if (!why)
      throw new Error(
        "这件事请用户看过一次，他没有通过。在 lastMiss 写上次差在哪（why）、这是哪类活（kind）；他只是加了新要求的，isNewAsk 填 true",
      );
    const count = (matter.rework?.count ?? 0) + 1;
    await matters.change(matter.id, (current) => ({
      ...current,
      rework: { count, why },
    }));
    await deps.standing?.struggled(
      bot.id,
      text(miss?.kind) || matter.title,
      why,
      count,
    );
  }

  async function end(args: ToolArgs, caller: Caller, recordId?: string) {
    let matter = await ownMatter(args, caller);
    const result = text(args.result);
    if (!result) throw new Error("请写 result");
    // 「直接交」是不等挑错了，不是看过结果说通过。
    const isHurry =
      (Boolean(matter.risk) || pace().reviewMode === "all") &&
      !matter.reviews &&
      !text(args.skipSaid) &&
      hurry.test(text(args.userSaid));
    const quote = isHurry ? "" : text(args.userSaid);
    const deliverables = deliverablesOf(args.deliverables);
    const attention = text(args.attention);
    const next = text(args.next);
    const handover = {
      ...(deliverables.length ? { deliverables } : {}),
      ...(attention ? { attention } : {}),
      ...(next ? { next } : {}),
    };
    if (text(args.outcome) === "dropped") {
      const basis = saidBy(
        matter,
        caller,
        quote,
        matter.createdAt,
        "不做了要用户说过：在 userSaid 照抄他的原话",
      );
      await actions.finish(
        matter.id,
        "dropped",
        `${result}（${basis}）`,
        "supervisor",
      );
      return "已结束。";
    }
    // 他自己就写成了、没有安排会话的：用户说了可以就结束，不必再补一次开始。
    if (!matter.approved && !matter.works.length && quote) {
      saidBy(matter, caller, quote, matter.createdAt, "");
      await actions.finish(matter.id, "completed", result, "user", {
        said: quote,
        handover,
      });
      return "用户已经通过，事项结束了。";
    }
    const { approved } = matter;
    if (!approved) throw new Error("这件事还没有开始");
    matter = await skipped(
      matter,
      isHurry ? { ...args, skipSaid: args.userSaid } : args,
      caller,
    );
    const running = matter.works.filter(({ status }) =>
      ["running", "queued", "waiting"].includes(status),
    );
    if (running.length)
      throw new Error(
        `还有执行会话没停下：${running.map(({ title }) => title).join("、")}`,
      );
    refuseForgotten(matter, caller, next);
    // 他要看到最后做成的样子再说通过；之前说的不算。
    const shownAt = Math.max(
      approved.at,
      ...matter.works.map(({ endedAt }) => endedAt ?? 0),
    );
    // 每条都有证据、只是把以前那句同意填了进来的，当没填：照常请他看。
    const isEarlier =
      matter.criteria.every(isProven) &&
      !deps.evidence.userQuote(quote, placesOf(matter, caller), shownAt);
    if (quote && !isEarlier) {
      saidBy(matter, caller, quote, shownAt, "");
      await actions.finish(matter.id, "completed", result, "user", {
        said: quote,
        handover,
      });
      return matter.parent
        ? "用户已经通过，也交回给 Supervisor 了。"
        : "用户已经通过，事项结束了。";
    }
    refuseUnproven(matter);
    await refuseStale(matter);
    const passed = await handoverGate.check(matter, args);
    if ("wait" in passed) return passed.wait;
    const { checked } = passed;
    // 只写在说明里，模型偶尔会忘：由程序拦下来。
    if (needsReview(matter, caller, next) && matter.criteria.every(isProven)) {
      const ask = reviewAsk(text(args.ask));
      if (!ask)
        throw new Error(
          "结果要由用户验收：再提交一次，在 ask 里写清楚给他的汇报与请示（说清做成了什么、去哪里看，最后问一句行不行），并尽量附上 deliverables 和 attention",
        );
      await noteMiss(matter, args, caller);
      await actions.wait(matter.id, {
        kind: "review",
        text: ask,
        result,
        ...handover,
        ...(checked ? { checked } : {}),
        ...(recordId ? { recordId } : {}),
      });
      return `每条标准都有证据，用户要求结果由他验收，已经放进汇报箱请他看了。${askedText}`;
    }
    if (matter.parent) {
      await actions.handBack(matter.id, { result, ...handover });
      return "已经交回，Supervisor 核对后有问题会再找你。现在停下，用一两句话说做成了什么、要留意什么。";
    }
    await actions.finish(matter.id, "completed", result, "supervisor", {
      handover,
      ...(recordId ? { recordId } : {}),
    });
    return `已结束。${next && matter.owner ? "后面还要做的已经告诉 Supervisor，由它安排。" : ""}用一两句话告诉用户做成了什么、凭什么、要留意什么${next && matter.owner ? "，后面的由 Supervisor 接着安排" : ""}。`;
  }

  return (
    name: string,
    args: ToolArgs,
    caller: Caller,
    /** 账本里先记下的那一条，交给用户的事处理后标上结果。 */
    recordId?: string,
  ): Promise<string> => {
    switch (name) {
      case "matter_list":
        return list(args, caller);
      case "matter_get":
        return matterOf(args, caller).then((matter) =>
          describeMatter(matter, ownText(matter, caller)),
        );
      case "matter_open":
        return open(args, caller);
      case "matter_update":
        return update(args, caller);
      case "matter_start":
        return start(args, caller);
      case "matter_check":
        return check(args, caller);
      case "matter_ask":
        return askUser(args, caller, recordId);
      case "matter_end":
        return end(args, caller, recordId);
      case "work_add":
        return workTools.add(args, caller);
      case "work_evidence":
        return workTools.evidence(args, caller);
      case "work_say":
        return workTools.say(args, caller);
      case "work_done":
        return workTools.done(args, caller);
      case "work_stop":
        return workTools.stop(args, caller);
      default:
        return Promise.reject(new Error(`未知工具：${name}`));
    }
  };
}
