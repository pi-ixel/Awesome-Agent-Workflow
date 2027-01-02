/**
 * 新建 Bot 的稿子：按它干的活分块，一句一条。
 *
 * - 拿不准的写成 `{原文|为什么}`，猜不出来、要用户填的写成 `{?问题|为什么}`；
 * - 用户在哪处写了什么、看过哪处，都记在稿子上，交给 Supervisor 之后由它改写；
 * - 改过一轮之后，和上一版比出动了哪几句。
 */
import type { TaskSchedule } from "../../scheduledTasks/service.ts";
import { inCreation } from "./config.ts";
import { skillText, toolTexts } from "./library.ts";
import type { BotDraft } from "./lifecycle.ts";
import {
  defaultPace,
  newRule,
  newSkillId,
  type BotLook,
  type BotTool,
} from "./model.ts";

export interface PlanLine {
  /** 带标记的原文。 */
  readonly text: string;
  /** 上一版怎么写的，空字符串是新加的；这一轮没动过的没有这一项。 */
  readonly was?: string;
}
export interface PlanPart {
  readonly name: string;
  readonly use: string;
  readonly lines: readonly PlanLine[];
  /** 不管做哪一步都要守的。 */
  readonly isRule?: true;
}
export interface PlanTimer {
  readonly name: string;
  readonly request: string;
  readonly schedule: TaskSchedule;
  /** 原来由 Supervisor 到点做的那条，建好后转给它。 */
  readonly replaces?: string;
}
export interface BotPlan {
  /** 在哪段对话里谈的。 */
  readonly threadId: string;
  readonly name: string;
  readonly duty: string;
  readonly look: BotLook;
  readonly parts: readonly PlanPart[];
  readonly takes: readonly string[];
  readonly leaves: readonly string[];
  readonly tools: readonly BotTool[];
  /** 带上哪几份基本功。 */
  readonly basics: readonly string[];
  readonly sources: readonly string[];
  /** 哪几类事先问用户。 */
  readonly asks: readonly string[];
  readonly timers: readonly PlanTimer[];
  /** 接哪些活、能用什么，由上面几项写成句子，和别的块一样看、一样改。 */
  readonly facts: readonly PlanLine[];
  /** 用户写在某一处的话；和原文一样的是看过、没意见。键见 placeOf。 */
  readonly notes: Readonly<Record<string, string>>;
  /** 用户看过或亲手写的说法，不再标成拿不准。 */
  readonly settled: readonly string[];
  /** 交这一版时用户说过几句话：同意要在这之后说才算。 */
  readonly said: number;
  /** 交第一版时说过几句话。 */
  readonly saidFirst: number;
  readonly status: "open" | "made" | "dropped";
  /** 照它建成的那个。 */
  readonly botId?: string;
  readonly at: number;
}

// ---- 标记 ----

export type Piece =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "unsure" | "ask";
      readonly text: string;
      readonly why: string;
    };

const mark = /\{([?？]?)([^{}|｜]+)[|｜]([^{}]+)\}/g;
export const markHelp =
  "拿不准的写成 {原文|为什么这样写}，要用户填的写成 {?要他填什么|为什么猜不出来}，例如：每{周五 17:30|原来就定在这个时间}写好，数据去{?哪里看数据|脚本里没写}看";

export function piecesOf(line: string): readonly Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  for (const found of line.matchAll(mark)) {
    if (found.index > from)
      pieces.push({ kind: "text", text: line.slice(from, found.index) });
    pieces.push({
      kind: found[1] ? "ask" : "unsure",
      text: found[2]!.trim(),
      why: found[3]!.trim(),
    });
    from = found.index + found[0].length;
  }
  if (from < line.length) pieces.push({ kind: "text", text: line.slice(from) });
  return pieces;
}
/** 去掉标记之后有没有落下的括号。 */
export const isWellMarked = (line: string) =>
  !/[{}]/.test(line.replace(mark, ""));
/** 读出来是什么样；要用户填的带上括号，看得出还空着。 */
export const plainOf = (line: string) =>
  piecesOf(line)
    .map(({ kind, text }) => (kind === "ask" ? `（${text}）` : text))
    .join("");
/** 用户已经看过或写过的，不再标。 */
const unmark = (line: string, settled: readonly string[]) =>
  line.replace(mark, (whole, isAsk: string, text: string) =>
    !isAsk && settled.includes(text.trim()) ? text : whole,
  );

// ---- 和上一版比 ----

const pairsOf = (text: string) =>
  new Set([...text].slice(1).map((char, index) => text[index]! + char));
/** 两句有多像：相同的两字组合占较短那句的几成。 */
function likeness(a: string, b: string): number {
  const [left, right] = [pairsOf(a), pairsOf(b)];
  const shared = [...left].filter((pair) => right.has(pair)).length;
  return shared / Math.max(1, Math.min(left.size, right.size));
}
const sameLine = 0.35;

/** 同一轮里改了几次的，原来怎么写按用户看过的那一版算。 */
function sinceSeen(
  lines: readonly PlanLine[],
  before: readonly PlanLine[],
): readonly PlanLine[] {
  const seen = new Map(
    before.flatMap(({ text, was }) =>
      was === undefined ? [] : [[plainOf(text), was] as const],
    ),
  );
  return lines.map(({ text, was: last }) => {
    const plain = plainOf(text);
    const was = seen.get(last || plain) ?? last;
    return was === undefined || was === plain ? { text } : { text, was };
  });
}

/** 哪几句是新的、是从哪句改来的。 */
export function compareLines(
  lines: readonly string[],
  before: readonly PlanLine[],
): readonly PlanLine[] {
  const old = before.map(({ text }) => plainOf(text));
  const now = lines.map(plainOf);
  const gone = new Set(old.filter((text) => !now.includes(text)));
  return lines.map((text, index) => {
    const plain = now[index]!;
    if (old.includes(plain)) return { text };
    const [from] = [...gone]
      .map((was) => ({ was, score: likeness(was, plain) }))
      .filter(({ score }) => score >= sameLine)
      .sort((a, b) => b.score - a.score);
    if (from) gone.delete(from.was);
    return { text, was: from?.was ?? "" };
  });
}

/** 一段字里哪几截是这一轮动过的：按标点断开，原来那句里没有的算。 */
export function freshParts(
  text: string,
  was: string | undefined,
): readonly { readonly text: string; readonly isFresh: boolean }[] {
  if (was === undefined) return [{ text, isFresh: false }];
  const clauses =
    text.match(/[^，。；：、！？]+[，。；：、！？]*|[，。；：、！？]+/g) ?? [];
  const merged: { text: string; isFresh: boolean }[] = [];
  for (const clause of clauses) {
    const words = clause.replace(/[，。；：、！？]+$/, "");
    const isFresh = words !== "" && !was.includes(words);
    const last = merged.at(-1);
    if (last && (last.isFresh === isFresh || !words)) last.text += clause;
    else merged.push({ text: clause, isFresh });
  }
  return merged;
}

// ---- 各处 ----

export interface PlanSection {
  readonly name: string;
  readonly lines: readonly PlanLine[];
}
const factsName = "接什么、能用什么";
/** 界面上的几块：它写的，加上由程序写成句子的那一块。 */
export const sectionsOf = ({
  parts,
  facts,
}: Pick<BotPlan, "parts" | "facts">): readonly PlanSection[] => [
  ...parts,
  ...(facts.length ? [{ name: factsName, lines: facts }] : []),
];

/** 第几块、第几句、第几截；改整句时没有第三个数，用户加的排在原有几句的后面。 */
export const placeOf = (section: number, line: number, piece?: number) =>
  [section, line, ...(piece === undefined ? [] : [piece])].join(".");
const numbersOf = (place: string) => place.split(".").map(Number);

interface Found {
  readonly section: number;
  readonly name: string;
  readonly line: string;
  readonly piece: Piece | undefined;
  /** 原来写的是什么；空着要填的是空字符串。 */
  readonly original: string;
}
export function findPlace(
  plan: Pick<BotPlan, "parts" | "facts">,
  place: string,
): Found | undefined {
  const [section = -1, at = -1, index] = numbersOf(place);
  const found = sectionsOf(plan)[section];
  if (!found || at < 0) return undefined;
  // 用户加的一句，原来没有。
  const line = found.lines[at]?.text ?? "";
  const piece = index === undefined ? undefined : piecesOf(line)[index];
  if (index !== undefined && !piece) return undefined;
  return {
    section,
    name: found.name,
    line,
    piece,
    original: !piece ? plainOf(line) : piece.kind === "ask" ? "" : piece.text,
  };
}

/** 用户在这一块加的几句，和再加一句时写在哪。 */
export function addedTo(
  { parts, facts, notes }: Pick<BotPlan, "parts" | "facts" | "notes">,
  section: number,
): { readonly places: readonly string[]; readonly next: string } {
  const from = sectionsOf({ parts, facts })[section]?.lines.length ?? 0;
  const lines = Object.keys(notes)
    .map(numbersOf)
    .filter(
      ([at, line = -1, piece]) =>
        at === section && line >= from && piece === undefined,
    )
    .map(([, line = 0]) => line)
    .sort((a, b) => a - b);
  return {
    places: lines.map((line) => placeOf(section, line)),
    next: placeOf(section, (lines.at(-1) ?? from - 1) + 1),
  };
}

/** 还没看过的几处，按先后。 */
export const unsureOf = (
  plan: Pick<BotPlan, "parts" | "facts" | "notes">,
): readonly { readonly place: string; readonly section: number }[] =>
  sectionsOf(plan).flatMap(({ lines }, section) =>
    lines.flatMap(({ text }, line) =>
      plan.notes[placeOf(section, line)] !== undefined
        ? []
        : piecesOf(text).flatMap(({ kind }, index) => {
            const place = placeOf(section, line, index);
            return kind !== "text" && plan.notes[place] === undefined
              ? [{ place, section }]
              : [];
          }),
    ),
  );
/** 从这一处往后的下一处；后面没有了就从头找。 */
export function nextUnsure(
  plan: Pick<BotPlan, "parts" | "facts" | "notes">,
  from?: string,
): { readonly place: string; readonly section: number } | undefined {
  const all = unsureOf(plan);
  if (!from) return all[0];
  const [a = 0, b = 0, c = 0] = numbersOf(from);
  return (
    all.find(({ place }) => {
      const [x = 0, y = 0, z = 0] = numbersOf(place);
      return x !== a ? x > a : y !== b ? y > b : z > c;
    }) ?? all[0]
  );
}

export interface PlanEdit {
  readonly place: string;
  readonly section: number;
  readonly name: string;
  readonly original: string;
  /** 空着是不要这一句。 */
  readonly text: string;
  readonly ask?: string;
}
/** 用户真的写了不一样的几处，按先后。 */
export const editsOf = (
  plan: Pick<BotPlan, "parts" | "facts" | "notes">,
): readonly PlanEdit[] =>
  Object.entries(plan.notes)
    .flatMap(([place, text]): readonly PlanEdit[] => {
      const found = findPlace(plan, place);
      if (!found || found.original === text) return [];
      const { section, name, original, piece } = found;
      return [
        {
          place,
          section,
          name,
          original,
          text,
          ...(piece?.kind === "ask" ? { ask: piece.text } : {}),
        },
      ];
    })
    .sort((a, b) => {
      const [left, right] = [numbersOf(a.place), numbersOf(b.place)];
      return (
        left[0]! - right[0]! ||
        left[1]! - right[1]! ||
        (left[2] ?? -1) - (right[2] ?? -1)
      );
    });
/** 交给 Supervisor 的那句话，对话里也照样显示。 */
export const editsText = (plan: Pick<BotPlan, "parts" | "facts" | "notes">) =>
  editsOf(plan)
    .map(({ name, original, text, ask }) =>
      ask
        ? `- ${name}，${ask}：${text}`
        : !original
          ? `- ${name}：加一句「${text}」`
          : text
            ? `- ${name}：「${original}」改成「${text}」`
            : `- ${name}：不要「${original}」`,
    )
    .join("\n");

// ---- 写成句子 ----

/** 接什么活、能用什么、什么时候自动做：建的时候真的会设成这样，所以由程序写。 */
export function factsOf(
  plan: Pick<
    BotPlan,
    "takes" | "leaves" | "tools" | "basics" | "sources" | "asks" | "timers"
  >,
  scheduleText: (schedule: TaskSchedule) => string,
): readonly string[] {
  const list = (items: readonly string[]) => items.join("、");
  const basics = plan.basics.flatMap(
    (id) => skillText({ id, isOn: true })?.name ?? [],
  );
  return [
    plan.takes.length ? `交给它的活：${list(plan.takes)}。` : "",
    plan.leaves.length ? `不归它的：${list(plan.leaves)}。` : "",
    ...plan.timers.map(
      ({ name, schedule, replaces }) =>
        `到点自动做：${scheduleText(schedule)}，${name}${replaces ? "；原来由 Supervisor 做的那条转给它" : ""}。`,
    ),
    plan.asks.length ? `先问你再做：${list(plan.asks)}。` : "",
    plan.tools.length
      ? `能用的：${list(plan.tools.map((id) => toolTexts[id].name))}。`
      : "",
    basics.length ? `自带的基本功：${list(basics)}。` : "",
    ...plan.sources.map((path) => `动手前先看：${path}`),
  ].filter(Boolean);
}

/** 稿子的全文，带标记，给 Supervisor 看。 */
export const planText = (plan: BotPlan): string =>
  [
    `${plan.name}：${plan.duty}`,
    ...sectionsOf(plan).map(
      ({ name, lines }) =>
        `【${name}】\n${lines.map(({ text }) => `- ${text}`).join("\n")}`,
    ),
  ].join("\n\n");

/** 新的一版接上旧的：看过的不再标，动过的记下来。 */
export function revisePlan(
  plan: BotPlan,
  before: BotPlan | undefined,
  scheduleText: (schedule: TaskSchedule) => string,
): BotPlan {
  const words = before
    ? Object.entries(before.notes).flatMap(([place, text]) => {
        const found = findPlace(before, place);
        return text && found?.piece ? [text] : [];
      })
    : [];
  const settled = [...new Set([...(before?.settled ?? []), ...words])];
  const clean = (line: string) => unmark(line, settled);
  const facts = factsOf(plan, scheduleText);
  // 用户还没看过的首稿，接着补的不算改动。
  const isFirst = !before || plan.said === plan.saidFirst;
  const isSameTurn =
    before?.said === plan.said && !Object.keys(before.notes).length;
  const compared = (lines: readonly string[], old: readonly PlanLine[]) => {
    if (isFirst) return lines.map((text) => ({ text }));
    const fresh = compareLines(lines, old);
    return isSameTurn ? sinceSeen(fresh, old) : fresh;
  };
  return {
    ...plan,
    settled,
    notes: {},
    parts: plan.parts.map((part) => {
      const lines = part.lines.map(({ text }) => clean(text));
      const old = before?.parts.find(({ name }) => name === part.name);
      return {
        ...part,
        lines: compared(lines, old?.lines ?? []),
      };
    }),
    facts: compared(facts, before?.facts ?? []),
  };
}

/** 稿子是写给用户看的，称他「你」；交给 Bot 照着做时换成「用户」。引号里是要照写的话，不换。 */
const toBot = (line: string) =>
  line
    .split(/(「[^」]*」|“[^”]*”)/)
    .map((part, index) =>
      index % 2
        ? part
        : part.replaceAll("你们", "用户那边").replace(/[你您]/g, "用户"),
    )
    .join("");

/** 照稿子建；还空着的写明要先问，也请他以后补上。 */
export function draftOf(plan: BotPlan, now: number): BotDraft {
  const written = (line: string) =>
    toBot(
      piecesOf(line)
        .map(({ kind, text }) =>
          kind === "ask" ? `（还没定：${text}。用到时先问用户）` : text,
        )
        .join(""),
    );
  const given = (line: string) => toBot(plainOf(line));
  const [missing] = plan.parts
    .flatMap(({ lines }) => lines.flatMap(({ text }) => piecesOf(text)))
    .flatMap((piece) => (piece.kind === "ask" ? [piece] : []));
  return {
    config: {
      name: plan.name,
      duty: plan.duty,
      look: plan.look,
      takes: plan.takes.map(given),
      leaves: plan.leaves.map(given),
      folder: "",
      isOpen: true,
      skills: [
        ...plan.basics.map((id) => ({ id, isOn: true })),
        ...plan.parts
          .filter(({ isRule }) => !isRule)
          .map(({ name, use, lines }) => ({
            id: newSkillId(),
            isOn: true,
            own: {
              name,
              use,
              text: lines
                .map(({ text }, index) => `${index + 1}. ${written(text)}`)
                .join("\n"),
            },
          })),
      ],
      tools: plan.tools,
      sources: plan.sources,
      agentId: "",
      rules: plan.parts
        .filter(({ isRule }) => isRule)
        .flatMap(({ lines }) =>
          lines.map(({ text }) => newRule(written(text), inCreation, now)),
        ),
      isAuto: true,
      dailyLimit: 60,
      ...defaultPace,
      ...(missing
        ? { wish: { text: missing.text, why: missing.why, at: now } }
        : {}),
    },
    asks: plan.asks.map(given),
    timers: plan.timers.map(({ name, request, schedule, replaces }) => ({
      name,
      prompt: given(request),
      schedule,
      ...(replaces ? { replaces } : {}),
    })),
  };
}
