/**
 * 把一件事拆成几份，写清各由谁来做、负责哪几条标准、等着谁。
 *
 * 判断由 Supervisor 和 Bot 做，这里只拦说不通的：没人负责的标准、互相等着的几项、
 * 不存在的项目和会话、不接受分派的 Bot。
 */
import type { WorkflowOption } from "../../workflow/types.ts";
import { hasTool, mainBot } from "../bots/model.ts";
import {
  sameProject,
  type Criterion,
  type Reference,
  type Work,
  type WorkHow,
} from "../matters/model.ts";
import { nextNumber } from "../matters/numbers.ts";
import type { Consultant } from "../sessions/consult.ts";
import { toRef, type SessionFinder } from "../sessions/finder.ts";
import { records, text, texts, type Caller, type ToolArgs } from "./caller.ts";
import type { BotDirectory } from "./matterScope.ts";
import type { KnownProject } from "./projects.ts";

export interface PlannerDeps {
  readonly finder: Pick<SessionFinder, "find" | "get">;
  readonly consultant: Pick<Consultant, "get" | "assign">;
  readonly workflows: () => readonly WorkflowOption[];
  readonly resolveProject: (input: string) => string | null;
  /** 用户的项目，用来看出交代里提到了别的项目。 */
  readonly projects?: () => readonly KnownProject[];
  /** 手下的 Bot；一个都没建时为空。 */
  readonly bots?: BotDirectory;
}

const hows: readonly WorkHow[] = ["new", "continue", "fork", "workflow"];

const phraseChars = 20;
/** 漏写了标题的，用交代里的第一个短句：界面上认得出是什么事就行。括号里多半是路径，不要。 */
const firstPhrase = (task: string) => {
  const said = task.replace(/[（(][^）)]*[）)]/g, "");
  const [first = ""] = /^[^，。；：！？,;:!?\n]+/.exec(said) ?? [];
  const chars = [...first.trim()];
  return chars.length > phraseChars
    ? `${chars.slice(0, phraseChars).join("")}…`
    : first.trim();
};

/** 和项目无关的有时会写成 none，和没写一样。 */
export const projectNamed = (value: unknown) => {
  const name = text(value);
  return name.toLowerCase() === "none" ? "" : name;
};

/** 标准写编号，或同一次提交里的第几条（written）；写了冒号前那个短句、又只对得上一条的也认。 */
export function criterionIds(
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

/** 每条标准都要有人负责，不然夹在中间的没人做。只有一项、又没写负责哪几条的，就是全归它。 */
export function refuseUnowned(
  works: readonly Work[],
  criteria: readonly Criterion[],
) {
  if (works.length < 2 && !works[0]?.criteria) return;
  const missing = criteria.filter(
    ({ id }) => !works.some((work) => work.criteria?.includes(id)),
  );
  if (missing.length)
    throw new Error(
      `这几条标准还没写由谁负责：${missing.map(({ id, text: item }) => `${id} ${item}`).join("；")}。归已有的哪一项，写进它的 criteria；还没安排人做的，在 works 里加一项`,
    );
}

/** 几项互相等就谁都开始不了。 */
export function refuseLoops(works: readonly Work[]) {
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
  project: work.project || "none",
  ...(work.bot ? { bot: work.bot.name } : { how: work.how }),
  reason: work.reason,
  after: work.after,
  references: work.references.map(({ id }) => id),
  ...(work.from ? { sessionId: work.from.sessionId } : {}),
  ...(work.workflow ? { workflow: work.workflow.name } : {}),
  ...(work.criteria ? { criteria: work.criteria } : {}),
  ...(work.isReadOnly ? { isReadOnly: true } : {}),
});

export function createPlanner(deps: PlannerDeps) {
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

  /** 开始之前改安排：只写了要改的几项、其中要改的几栏，没写的照原来的。 */
  async function rearrange(
    args: ToolArgs,
    works: readonly Work[],
    criteria: readonly Criterion[],
    caller: Caller,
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
        // 改成开会话来做的，不再交给原来的 Bot。
        return target
          ? {
              ...argsOf(target),
              ...(text(item.how) ? { bot: "" } : {}),
              ...item,
            }
          : item;
      }),
      works,
      criteria,
      caller,
      written,
      targets.map((target) => target?.id),
    );
    const kept = [
      ...works.map((work) => planned.find(({ id }) => id === work.id) ?? work),
      ...planned.filter(({ id }) => !works.some((work) => work.id === id)),
    ].filter(({ id }) => !dropped.includes(id));
    /** 等着的那项去掉了：改成等接手它那几条标准的，没有人接手就等它原来等的。 */
    const standIns = (id: string, waiting: Work): readonly string[] => {
      const gone = works.find((work) => work.id === id)!;
      const heirs = kept.filter(
        (work) =>
          work.id !== waiting.id &&
          !work.after.includes(waiting.id) &&
          work.criteria?.some((item) => gone.criteria?.includes(item)),
      );
      return heirs.length
        ? heirs.map((work) => work.id)
        : gone.after.filter((one) => !dropped.includes(one));
    };
    const next = kept.map((work) => ({
      ...work,
      after: [
        ...new Set(
          work.after.flatMap((id) =>
            dropped.includes(id) ? standIns(id, work) : [id],
          ),
        ),
      ],
    }));
    if (!next.length) throw new Error("安排不能全去掉，至少留一项");
    refuseLoops(next);
    refuseUnowned(next, criteria);
    return next;
  }

  /** 手下有接受分派的 Bot 时，每一项都要写明由谁来做：漏写了会悄悄变成直接开会话。 */
  function refuseNobody(item: ToolArgs, title: string, caller: Caller) {
    const roster = caller.bot ? [] : (deps.bots?.roster() ?? []);
    if (!roster.length || text(item.bot) || text(item.how)) return;
    throw new Error(
      `「${title}」没写由谁来做。归 Bot 接收的，bot 写它的名字（${roster.map(({ name }) => name).join("、")}）；直接开会话做的，bot 写 none`,
    );
  }

  /** 交给哪个 Bot；写 none 的开会话来做。 */
  function botOf(item: ToolArgs, title: string, caller: Caller) {
    const name = text(item.bot);
    if (!name || name.toLowerCase() === "none") return undefined;
    if (caller.bot)
      throw new Error(
        `「${title}」不能交给别的 Bot：归你做的，去掉 bot、开会话来做；不归你的，做完交回时写进 next，由 Supervisor 安排`,
      );
    const roster = deps.bots?.roster() ?? [];
    const bot = deps.bots?.named(name);
    if (!bot || !roster.some(({ id }) => id === bot.id))
      throw new Error(
        bot && bot.id !== mainBot
          ? `「${bot.name}」现在不接受分派。去掉 bot、直接开会话来做，或请用户在它的设置里打开`
          : `没有叫「${name}」的 Bot${roster.length ? `，有：${roster.map((one) => one.name).join("、")}` : ""}。直接开会话来做的，去掉 bot`,
      );
    if (text(item.sessionId))
      throw new Error(
        `「${title}」交给「${bot.name}」，不写 sessionId：想让它接着用哪个旧会话，在 task 里告诉它`,
      );
    return { id: bot.id, name: bot.name };
  }

  async function worksOf(
    value: unknown,
    existing: readonly Work[],
    criteria: readonly Criterion[],
    caller: Caller,
    written?: readonly Criterion[],
    /** 改写原来哪一项；新加的没有。 */
    ids: readonly (string | undefined)[] = [],
    /** 这件事叫什么：只有一项又漏写标题时用它。 */
    matterTitle = "",
  ): Promise<readonly Work[]> {
    const start = nextNumber(existing.map(({ id }) => id));
    const wanted = records(value);
    const planned: Work[] = [];
    const idAt = (index: number) =>
      ids[index] ??
      `w${start + index - ids.slice(0, index).filter(Boolean).length}`;
    for (const [index, item] of wanted.entries()) {
      const task = text(item.task);
      const title =
        text(item.title) ||
        (wanted.length === 1 && matterTitle) ||
        firstPhrase(task);
      const where = projectNamed(item.project);
      if (!task) throw new Error(`works 第 ${index + 1} 项缺 task`);
      refuseNobody(item, title, caller);
      const bot = botOf(item, title, caller);
      const how: WorkHow = bot ? "bot" : ((text(item.how) || "new") as WorkHow);
      if (!bot && !hows.includes(how))
        throw new Error(`how 只能是 ${hows.join("、")}`);
      // 交给 Bot 的可以和项目无关。
      const project = (where ? deps.resolveProject(where) : null) ?? "";
      if (!project && !bot)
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
        ...(bot ? { bot } : {}),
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

  /**
   * 直接开会话的几项分在几个项目里，或交代里提到了别的项目：多半是跨项目的工作。
   * 手下有能开会话的 Bot 时提醒一句，归不归它由 Supervisor 对照定位决定。
   */
  function strayText(caller: Caller, works: readonly Work[]): string {
    const roster = caller.bot ? [] : (deps.bots?.roster() ?? []);
    const known = deps.projects?.() ?? [];
    if (!roster.some((bot) => hasTool(bot, "works"))) return "";
    const own = works.filter(({ how, project }) => how !== "bot" && project);
    const nameIn = (path: string) =>
      known.find((item) => sameProject(item.path, path))?.name ?? path;
    const places = [...new Set(own.map(({ project }) => nameIn(project)))];
    const strays =
      places.length > 1
        ? [`直接开会话的几项分在 ${places.join("、")}`]
        : own.flatMap(({ title, task, project }) => {
            const others = known.filter(
              ({ path, name }) =>
                !sameProject(path, project) && task.includes(name),
            );
            return others.length
              ? [
                  `「${title}」开在 ${nameIn(project)}，交代里还提到 ${others.map(({ name }) => name).join("、")}`,
                ]
              : [];
          });
    return strays.length
      ? `${strays.join("；")}。几个项目都要改的是跨项目的工作：对照各个 Bot 的定位，有接收的就整份交给它，先用 matter_update 改好再说给用户听；只是参考、不改那边的，不用动。`
      : "";
  }

  return { worksOf, rearrange, strayText };
}

export type Planner = ReturnType<typeof createPlanner>;
