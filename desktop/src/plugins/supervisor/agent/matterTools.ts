/**
 * 事项和执行会话的工具。
 *
 * 判断由 Supervisor 做，这里守住几条规则：没有用户的同意不开始、不改要求、不碰他的旧会话；
 * 没有能检验的证据不算完成；用户停下的会话不推进；推进几次没有进展就找用户。
 */
import type { GitSnapshot, SessionRecordsHost } from "../../host/types.ts";
import type {
  LiveSessionSnapshot,
  SessionTarget,
} from "../../project/service.ts";
import type { WorkflowOption } from "../../workflow/types.ts";
import { choiceOf } from "../ledger/ledger.ts";
import {
  mergeCriteria,
  newMatterId,
  nextNumber,
  type MatterActions,
} from "../matters/actions.ts";
import {
  describeMatter,
  describeWork,
  matterLine,
} from "../matters/describe.ts";
import {
  isOpen,
  isProven,
  metCount,
  unowned,
  sameProject,
  sameSession,
  statusOf,
  type Criterion,
  type Matter,
  type MatterDecision,
  type MatterOrigin,
  type MatterSource,
  type Reference,
  type WaitingDeliverable,
  type WaitingOption,
  type Work,
  type WorkHow,
} from "../matters/model.ts";
import { traced, withWork, type MatterStore } from "../matters/store.ts";
import type { Consultant } from "../sessions/consult.ts";
import { toRef, type SessionFinder } from "../sessions/finder.ts";
import {
  mainThread,
  type Threads,
  type ThreadSeed,
} from "../threads/threads.ts";
import {
  maxPushes,
  saidInWork,
  userMessagesOf,
  type WorkRunner,
} from "../works/runner.ts";
import {
  records,
  text,
  texts,
  wholeOf,
  type Caller,
  type ToolArgs,
} from "./caller.ts";

import type { EvidenceChecker, EvidenceInput, Place } from "./evidence.ts";
import { scopeOf } from "./sessionTools.ts";

export interface MatterToolDeps {
  readonly matters: MatterStore;
  readonly actions: MatterActions;
  readonly runner: Pick<WorkRunner, "say" | "stop" | "close" | "pump">;
  readonly threads: Pick<Threads, "ensure" | "targetOf">;
  readonly finder: Pick<SessionFinder, "find" | "get">;
  readonly evidence: EvidenceChecker;
  readonly consultant: Pick<Consultant, "get" | "assign">;
  readonly workflows: () => readonly WorkflowOption[];
  readonly resolveProject: (input: string) => string | null;
  readonly taskTitle: (id: string) => string | undefined;
  readonly live: (target: SessionTarget) => LiveSessionSnapshot | undefined;
  readonly toolCalls?: SessionRecordsHost["toolCalls"];
  readonly gitStatus: (project: string) => Promise<GitSnapshot>;
  /** 用户要做完由他验收，不能自己结束。 */
  readonly needsAcceptance: () => boolean;
  /** 在主对话里说过的，带进事项自己的对话。 */
  readonly seedOf: (caller: Caller, request: string) => ThreadSeed;
  readonly onOpened: (matter: Matter) => void;
  readonly now?: () => number;
}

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

/** 请他验收的说明：说完结论和要点还要问出口，方便他直接确认收尾。 */
function reviewAsk(said: string): string {
  if (said && !/[？?]\s*$/.test(said))
    throw new Error(
      "请他验收的说明最后要问出口，例如「你看一眼，没问题我就收尾，行吗？」",
    );
  return checkAsk(said);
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

/** 依据是核对过的用户原话。 */
const saidPrefix = "用户在";

const hows: readonly WorkHow[] = ["new", "continue", "fork", "workflow"];
const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit)}…` : value;

export function createMatterTools(deps: MatterToolDeps) {
  const { matters, actions } = deps;
  const now = deps.now ?? Date.now;

  async function matterOf(
    args: ToolArgs,
    caller: Caller,
    key: "id" | "matterId" = "id",
  ): Promise<Matter> {
    const id = text(args[key]) || caller.matterId;
    if (!id) {
      const open = matters.store.getState().items.filter(isOpen).slice(0, 8);
      if (open.length === 1) return open[0]!;
      throw new Error(
        open.length
          ? `请写明是哪个事项（${key}）：${open.map((item) => `${item.id} ${item.title}`).join("、")}`
          : "还没有事项，先用 matter_open 记下",
      );
    }
    const matter = await matters.find(id);
    if (!matter) throw new Error(`没有这个事项：${id}`);
    return matter;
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

  const projectIn = (input: string): string => {
    const path = deps.resolveProject(input);
    if (!path) throw new Error(`没有找到项目：${input}`);
    return path;
  };

  const openMatter = (matter: Matter) => {
    if (!isOpen(matter))
      throw new Error(`「${matter.title}」已经结束了，要接着做请用户重新打开`);
    return matter;
  };

  /** 用户可能在哪些地方说过话。 */
  function placesOf(matter: Matter, caller: Caller): readonly Place[] {
    const own = deps.threads.targetOf(matter.id);
    const main = deps.threads.targetOf(mainThread);
    return [
      { label: "这段对话", target: caller.target },
      ...(own ? [{ label: "事项对话", target: own }] : []),
      ...(main ? [{ label: "主对话", target: main }] : []),
      ...matter.works.flatMap(({ id, session }) =>
        session
          ? [
              {
                label: `会话「${session.title}」`,
                target: session,
                said: (since: number) => saidInWork(matter, id, since),
              },
            ]
          : [],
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

  function referencesOf(value: unknown): readonly Reference[] {
    return texts(value).map((id) => {
      const asked = deps.consultant.get(id);
      if (!asked) throw new Error(`没有找到提问：${id}`);
      if (asked.status !== "answered")
        throw new Error(
          asked.status === "asking"
            ? "提问还没有回答"
            : `提问没有答案：${asked.note}`,
        );
      const { session, question, answer, source, at } = asked;
      return { id, session: toRef(session), question, answer, source, at };
    });
  }

  /** 标准写编号，或同一次提交里的第几条（written）；写了冒号前那个短句、又只对得上一条的也认。 */
  function criterionIds(
    value: unknown,
    criteria: readonly Criterion[],
    who: string,
    written: readonly Criterion[] = criteria,
  ): readonly string[] {
    const named = (raw: string) => {
      const same = criteria.filter(
        ({ text: item }) =>
          item === raw || item.split(/[：:]/)[0]!.trim() === raw,
      );
      return same.length === 1 ? same[0] : undefined;
    };
    const ids = (Array.isArray(value) ? value : []).map((entry: unknown) => {
      const raw = String(entry).trim();
      const found = /^\d+$/.test(raw)
        ? written[Number(raw) - 1]
        : (criteria.find(({ id }) => id === raw) ?? named(raw));
      if (!found)
        throw new Error(
          `「${who}」的 criteria 指向了没有的一条：${raw}，有：${criteria.map(({ id, text: item }) => `${id} ${item}`).join("；")}`,
        );
      return found.id;
    });
    return [...new Set(ids)];
  }

  /** 分给几个会话时每条都要有人负责，不然夹在中间的没人做。 */
  function refuseUnowned(
    works: readonly Work[],
    criteria: readonly Criterion[],
  ) {
    if (works.length < 2) return;
    const missing = works.some((work) => work.criteria)
      ? unowned({ works, criteria })
      : criteria;
    if (missing.length)
      throw new Error(
        `这几条标准还没写由谁负责：${missing.map(({ id, text: item }) => `${id} ${item}`).join("；")}。在 works 每一项的 criteria 里写上`,
      );
  }

  /** 几项互相等就谁都开始不了。 */
  function refuseLoops(works: readonly Work[]) {
    const done = new Set<string>();
    let rest = works;
    while (rest.length) {
      const ready = rest.filter(({ after }) =>
        after.every(
          (id) => done.has(id) || !works.some((item) => item.id === id),
        ),
      );
      if (!ready.length)
        throw new Error(
          `这几项互相等着，谁都开始不了：${rest.map(({ id, title }) => `${id} ${title}`).join("、")}。改一下 after`,
        );
      for (const { id } of ready) done.add(id);
      rest = rest.filter((item) => !ready.includes(item));
    }
  }

  const argsOf = (work: Work): ToolArgs => ({
    title: work.title,
    task: work.task,
    project: work.project,
    how: work.how,
    reason: work.reason,
    after: work.after,
    references: work.references.map(({ id }) => id),
    ...(work.from ? { sessionId: work.from.sessionId } : {}),
    ...(work.workflow ? { workflow: work.workflow.name } : {}),
    ...(work.criteria ? { criteria: work.criteria } : {}),
    ...(work.isReadOnly ? { isReadOnly: true } : {}),
  });

  /** 开始之前改安排：只写了要改的几项、其中要改的几栏，没写的照原来的。 */
  async function rearrange(
    args: ToolArgs,
    works: readonly Work[],
    criteria: readonly Criterion[],
    written: readonly Criterion[],
  ): Promise<readonly Work[]> {
    const items = records(args.works);
    const dropped = texts(args.dropWorks);
    const unknown = [...dropped, ...items.map(({ id }) => text(id))].filter(
      (id) => id && !works.some((work) => work.id === id),
    );
    if (unknown.length)
      throw new Error(
        `没有这几项：${unknown.join("、")}，有：${works.map(({ id, title }) => `${id} ${title}`).join("、") || "（还没有安排）"}。新加的不写 id`,
      );
    const targets = items.map((item) =>
      works.find(({ id, title }) =>
        text(item.id) ? id === text(item.id) : title === text(item.title),
      ),
    );
    const planned = await worksOf(
      items.map((item, index) => {
        const target = targets[index];
        return target ? { ...argsOf(target), ...item } : item;
      }),
      works,
      criteria,
      written,
      targets.map((target) => target?.id),
    );
    const next = [
      ...works.map((work) => planned.find(({ id }) => id === work.id) ?? work),
      ...planned.filter(({ id }) => !works.some((work) => work.id === id)),
    ]
      .filter(({ id }) => !dropped.includes(id))
      .map((work) => ({
        ...work,
        after: work.after.filter((id) => !dropped.includes(id)),
      }));
    if (!next.length) throw new Error("安排不能全去掉，至少留一项");
    refuseLoops(next);
    refuseUnowned(next, criteria);
    return next;
  }

  async function worksOf(
    value: unknown,
    existing: readonly Work[],
    criteria: readonly Criterion[],
    written?: readonly Criterion[],
    /** 改写原来哪一项；新加的没有。 */
    ids: readonly (string | undefined)[] = [],
  ): Promise<readonly Work[]> {
    const start = nextNumber(existing.map(({ id }) => id));
    const wanted = records(value);
    const planned: Work[] = [];
    const idAt = (index: number) =>
      ids[index] ??
      `w${start + index - ids.slice(0, index).filter(Boolean).length}`;
    for (const [index, item] of wanted.entries()) {
      const title = text(item.title);
      const task = text(item.task);
      const where = text(item.project);
      if (!title || !task)
        throw new Error(
          `works 第 ${index + 1} 项缺 ${[title ? "" : "title", task ? "" : "task"].filter(Boolean).join("、")}`,
        );
      const how = (text(item.how) || "new") as WorkHow;
      if (!hows.includes(how)) throw new Error(`how 只能是 ${hows.join("、")}`);
      const project = where ? deps.resolveProject(where) : null;
      if (!project)
        throw new Error(`「${title}」要写在哪个项目做；判断不出就问用户`);
      const after = (Array.isArray(item.after) ? item.after : []).map(
        (entry: unknown) => {
          const raw = String(entry).trim();
          const id = /^\d+$/.test(raw) ? idAt(Number(raw) - 1) : raw;
          const isKnown =
            existing.some((work) => work.id === id) ||
            wanted.some((_, other) => idAt(other) === id);
          if (!isKnown)
            throw new Error(`「${title}」的 after 指向了没有的一项：${raw}`);
          return id;
        },
      );
      let from: Work["from"];
      if (how === "continue" || how === "fork") {
        const sessionId = text(item.sessionId);
        if (!sessionId) throw new Error(`「${title}」用 ${how} 要写 sessionId`);
        const found = await deps.finder.get(sessionId);
        if (!found) throw new Error(`没有找到会话：${sessionId}`);
        if (!sameProject(found.workspacePath, project))
          throw new Error(
            `会话「${found.title}」在项目 ${found.workspacePath} 里，不能用来做 ${project} 的事。改用它的项目，或新开会话并把它知道的写进 task`,
          );
        const blocked = how === "fork" ? found.forkBlocked : found.blocked;
        if (blocked)
          throw new Error(
            `会话「${found.title}」现在不能${how === "fork" ? "分出" : "接着用"}：${blocked}`,
          );
        if (!text(item.reason))
          throw new Error(
            `「${title}」要用旧会话「${found.title}」，在 reason 写清为什么用它，用户会看到`,
          );
        from = toRef(found);
      }
      let workflow: Work["workflow"];
      if (how === "workflow") {
        const key = text(item.workflow);
        const option = deps
          .workflows()
          .find(
            ({ workflowId, entry, name }) =>
              key === `${workflowId}/${entry}` || key === name,
          );
        if (!option)
          throw new Error(
            `没有这个工作流：${key || "（没写）"}，用 workflow_list 查`,
          );
        workflow = {
          id: option.workflowId,
          entry: option.entry,
          name: option.name,
        };
      }
      const owned = criterionIds(item.criteria, criteria, title, written);
      planned.push({
        id: idAt(index),
        title,
        task,
        project,
        how,
        ...(from ? { from } : {}),
        ...(workflow ? { workflow } : {}),
        reason: text(item.reason),
        ...(owned.length ? { criteria: owned } : {}),
        ...(item.isReadOnly === true ? { isReadOnly: true as const } : {}),
        after,
        references: referencesOf(item.references),
        status: "planned",
        note: "",
        reply: "",
        seenAt: 0,
        pushes: 0,
      });
    }
    return planned;
  }

  // ---- 事项 ----

  async function list(args: ToolArgs): Promise<string> {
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
        isWanted &&
        (!query ||
          `${matter.title}\n${matter.goal}\n${matter.result}`
            .toLowerCase()
            .includes(query))
      );
    });
    return found.length
      ? found.slice(0, 40).map(matterLine).join("\n")
      : "没有符合的事项。";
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
    const taskId = text(args.taskId) || null;
    if (taskId && !deps.taskTitle(taskId))
      throw new Error(`没有找到看板任务：${taskId}`);
    const same = matters.store
      .getState()
      .items.find(
        (matter) =>
          isOpen(matter) &&
          (matter.title === title || (taskId && matter.taskId === taskId)),
      );
    if (same)
      throw new Error(
        `已经有这件事了：[${same.id}] ${same.title}。改它用 matter_update`,
      );
    const project = text(args.project) ? projectIn(text(args.project)) : null;
    const sources = await sourcesOf(args.sources);
    const terms = mergeCriteria(
      { criteria: [], changes: [] },
      criteria.map((item) => ({ text: item })),
    );
    const works = await worksOf(args.works, [], terms);
    refuseLoops(works);
    refuseUnowned(works, terms);
    const decisions = decisionsOf(args.decisions, 1);
    const at = now();
    const origin: MatterOrigin =
      caller.turn?.kind === "schedule"
        ? { kind: "schedule", text: caller.turn.text }
        : taskId
          ? { kind: "task", text: request }
          : { kind: "user", text: request };
    const matter: Matter = {
      id: newMatterId(),
      title,
      goal,
      criteria: terms,
      decisions,
      sources,
      unsure: texts(args.unsure),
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
      ...(works.length
        ? {
            waiting: {
              kind: "start" as const,
              text: "看过目标和完成标准，没问题就开始",
              at,
            },
          }
        : {}),
      ...(caller.threadId === mainThread ? {} : { isUnseen: true as const }),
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
            caller.isUnattended
              ? "用户现在不在，等他看过再开始。"
              : `还没有开始。这些已经和用户说过、他也说了开始的，现在就用 matter_start；没说过的，把目标、安排和拿不准的用几句话说给他听，问要不要开始。${reusedText(works)}`,
          ]
        : ["还没有安排执行会话，谈清之后用 matter_update 补上 works。"]),
    ].join("\n");
  }

  async function update(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = openMatter(await matterOf(args, caller));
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
        next: current.next + decisions.length,
      }));
      done.push("记录已更新");
    }
    const project = text(args.project);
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
    const running = latest.works.filter(({ status }) =>
      ["running", "waiting", "idle"].includes(status),
    );
    const loose = unowned(latest);
    return [
      `${done.join("；")}。`,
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
    const matter = openMatter(await matterOf(args, caller));
    if (matter.approved) return "已经开始了。";
    if (!matter.works.length)
      throw new Error("还没有安排执行会话，先用 matter_update 写 works");
    refuseUnowned(matter.works, matter.criteria);
    const quote = text(args.userSaid);
    const since = agreedSince(matter, caller);
    const places = placesOf(matter, caller);
    // 他说过，但说在记录变动之前：说清差在哪，免得让他把同意再说一遍。
    if (
      quote &&
      !deps.evidence.userQuote(quote, places, since) &&
      deps.evidence.userQuote(quote, places)
    )
      throw new Error(
        since > matter.createdAt
          ? `用户说「${clip(quote, 40)}」之后，要求又改过：${matter.changes.at(-1)!.basis}。照他的话改的，用 matter_update 把他要求改的那句原话填进 userSaid，再来开始；你自己要改的，先说给他听，等他同意`
          : `用户说「${clip(quote, 40)}」的时候还没听过你的安排。先把目标、安排和拿不准的说给他听，等他同意`,
      );
    const basis = saidBy(
      matter,
      caller,
      quote,
      since,
      "要用户同意才能开始：把他同意的那句话照抄进 userSaid",
    );
    await actions.approve(matter.id, basis);
    return `已开始。${matter.works.length} 个执行会话按安排进行，停下时会叫你来看。${reusedText(matter.works)}`;
  }

  async function check(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = openMatter(await matterOf(args, caller));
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
              id,
              text: criterion.text,
              state: "unmet" as const,
              note,
              checkedAt: now(),
            },
          };
        const raw = records([item.evidence])[0];
        if (!raw) return { error: `${id} 做到了要写 evidence` };
        const kind = text(raw.kind);
        if (!["command", "file", "user", "reply"].includes(kind))
          return { error: `${id} 的 evidence.kind 不对` };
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
              id,
              text: criterion.text,
              state: "met" as const,
              note,
              evidence,
              checkedAt: now(),
            },
          };
        } catch (cause) {
          return {
            error: `${id} 没有记成做到：${cause instanceof Error ? cause.message : String(cause)}`,
          };
        }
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
        : "每条都有证据了，可以用 matter_end 结束。",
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

  async function askUser(args: ToolArgs, caller: Caller, recordId?: string) {
    const matter = openMatter(await matterOf(args, caller));
    const isReview = text(args.kind) === "review";
    const said = (isReview ? reviewAsk : checkAsk)(text(args.text));
    if (!said) throw new Error("请写要用户定什么");
    if (!matter.approved)
      throw new Error("这件事还在商量，直接在对话里问用户就行");
    const result = text(args.result);
    if (isReview && !result)
      throw new Error("请用户验收时要写 result：做成了什么，他通过后留作结果");
    const deliverables = deliverablesOf(args.deliverables);
    const options = optionsOf(args.options);
    const attention = text(args.attention);
    const unchecked = matter.criteria.filter(({ state }) => state === "open");
    if (isReview && unchecked.length)
      throw new Error(
        `还没核对完，不能请用户验收：\n${unchecked.map((item) => `- ${item.id} ${item.text}`).join("\n")}\n先用 matter_check 逐条记下。只有用户能判断的，met 填 false，note 写要他看什么`,
      );
    if (isReview && matter.criteria.every(isProven)) {
      await refuseStale(matter);
      throw new Error(
        "每条标准都有证据了，用 matter_end 结束。要由用户验收的，它会替你请他看",
      );
    }
    await actions.wait(matter.id, {
      kind: isReview ? "review" : "question",
      text: said,
      ...(result ? { result } : {}),
      ...(deliverables.length ? { deliverables } : {}),
      ...(options.length ? { options } : {}),
      ...(attention ? { attention } : {}),
      ...(text(args.category) ? { category: text(args.category) } : {}),
      ...(recordId ? { recordId } : {}),
    });
    return `已经放进汇报箱等他处理了。${askedText}`;
  }

  async function end(args: ToolArgs, caller: Caller, recordId?: string) {
    const matter = openMatter(await matterOf(args, caller));
    const result = text(args.result);
    if (!result) throw new Error("请写 result");
    const quote = text(args.userSaid);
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
    if (!matter.approved) throw new Error("这件事还没有开始");
    const running = matter.works.filter(({ status }) =>
      ["running", "queued", "waiting"].includes(status),
    );
    if (running.length)
      throw new Error(
        `还有执行会话没停下：${running.map(({ title }) => title).join("、")}`,
      );
    if (quote) {
      // 他要看到最后做成的样子再说通过；之前说的不算。
      const shownAt = Math.max(
        matter.approved.at,
        ...matter.works.map(({ endedAt }) => endedAt ?? 0),
      );
      saidBy(matter, caller, quote, shownAt, "");
      await actions.finish(matter.id, "completed", result, "user", {
        said: quote,
      });
      return "用户已经通过，事项结束了。";
    }
    const missing = matter.criteria.filter((item) => !isProven(item));
    if (missing.length)
      throw new Error(
        `还不能结束，这几条没有能检验的证据：${missing.map((item) => `${item.id} ${item.text}`).join("；")}。补上证据，或用 matter_ask 请用户验收`,
      );
    await refuseStale(matter);
    // 只写在说明里，模型偶尔会忘：由程序拦下来。
    if (deps.needsAcceptance()) {
      const ask = reviewAsk(text(args.ask));
      if (!ask)
        throw new Error(
          "结果要由用户验收：再提交一次，在 ask 里写清楚给他的汇报与请示（说清做成了什么、去哪里看，最后问一句行不行），并尽量附上 deliverables 和 attention",
        );
      const deliverables = deliverablesOf(args.deliverables);
      const attention = text(args.attention);
      await actions.wait(matter.id, {
        kind: "review",
        text: ask,
        result,
        ...(deliverables.length ? { deliverables } : {}),
        ...(attention ? { attention } : {}),
        ...(recordId ? { recordId } : {}),
      });
      return `每条标准都有证据，用户要求结果由他验收，已经放进汇报箱请他看了。${askedText}`;
    }
    await actions.finish(matter.id, "completed", result, "supervisor", {
      ...(recordId ? { recordId } : {}),
    });
    return "已结束。用一两句话告诉用户做成了什么、凭什么、要留意什么。";
  }

  // ---- 执行会话 ----

  async function add(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = openMatter(await matterOf(args, caller, "matterId"));
    if (!matter.approved)
      throw new Error(
        "还没有开始：用 matter_update 改 works，用户同意后再用 matter_start",
      );
    const works = await worksOf(args.works, matter.works, matter.criteria);
    if (!works.length) throw new Error("请写 works");
    refuseLoops(works);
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
    await heard(matter, caller);
    void deps.runner.pump();
    return `已安排：\n${works.map((work) => describeWork(work, true)).join("\n")}`;
  }

  async function evidence(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = await matterOf(args, caller, "matterId");
    const work = workOf(matter, args);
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
    const snapshot = await deps.gitStatus(work.project).catch(() => null);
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

  async function say(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = openMatter(await matterOf(args, caller, "matterId"));
    if (!matter.approved) throw new Error("还没有开始");
    const work = workOf(matter, args);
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
    } else if (work.pushes >= maxPushes)
      throw new Error(
        `已经连续推进「${work.title}」${maxPushes} 次，没有新的标准做到。停下来用 matter_ask 找用户：卡在哪、试过什么、你建议怎么办`,
      );
    else if (text(args.userSaid))
      saidBy(matter, caller, text(args.userSaid), 0, "请写 userSaid");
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
    const held = await deps.runner.say(
      matter.id,
      work.id,
      said,
      args.isUrgent === true,
    );
    return held === "planned"
      ? "它还没有打开过，这句话已经补进交代里，轮到它就开始。"
      : held === "busy"
        ? "会话还在回复，等它停下就发出。"
        : held === "viewing"
          ? "用户正看着这个会话，先不打断。话放在事项里，用户离开后自动发出，也可以由他点发送。"
          : "已经告诉它了。它停下时会叫你来看。";
  }

  async function done(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = openMatter(await matterOf(args, caller, "matterId"));
    const work = workOf(matter, args);
    const summary = text(args.summary);
    if (!summary) throw new Error("请写 summary");
    await deps.runner.close(matter.id, work.id, summary);
    const next = matter.works.filter(({ after }) => after.includes(work.id));
    return next.length
      ? `已记下。接着开始：${next.map(({ title }) => title).join("、")}`
      : "已记下。";
  }

  async function stop(args: ToolArgs, caller: Caller): Promise<string> {
    const matter = openMatter(await matterOf(args, caller, "matterId"));
    const work = workOf(matter, args);
    await deps.runner.stop(matter.id, work.id, "supervisor", text(args.reason));
    return "已停下。";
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
        return list(args);
      case "matter_get":
        return matterOf(args, caller).then(describeMatter);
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
        return add(args, caller);
      case "work_evidence":
        return evidence(args, caller);
      case "work_say":
        return say(args, caller);
      case "work_done":
        return done(args, caller);
      case "work_stop":
        return stop(args, caller);
      default:
        return Promise.reject(new Error(`未知工具：${name}`));
    }
  };
}
