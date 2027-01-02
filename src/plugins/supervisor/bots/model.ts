/**
 * Supervisor 和自建 Bot 的配置，格式一样，每样东西只属于其中一项：
 * 定位（负责什么）、能力（凭什么做）、规则（要守什么）、自动化（什么时候做）。
 * 权限（哪些由用户定）在账本里，定时任务在定时任务插件里，都按编号认是谁的。
 */

/** 总的那个。它的主对话也用这个编号；别的 Bot 的编号就是它主对话的编号。 */
export const mainBot = "main";
export const mainName = "Supervisor";
export const mainDuty = "弄清需求，拆解并分派工作，核对结果，向你汇报";

/** 形象：支持三明治分层拼装、旧版狐狸图，以及自己上传的图片。 */
export const faceIds = [
  "suit",
  "smile",
  "consult",
  "wave",
  "goggles",
  "think",
  "calm",
  "nap",
] as const;
export type FaceId = (typeof faceIds)[number];
export const tintIds = [
  "lilac",
  "rose",
  "blue",
  "green",
  "yellow",
  "cyan",
] as const;
export type Tint = (typeof tintIds)[number];

export const avatarBgIds = [
  "lilac",
  "sky",
  "mint",
  "peach",
  "amber",
  "cyan",
  "coral",
  "indigo",
] as const;
export type AvatarBg = (typeof avatarBgIds)[number];

export const avatarOutfitIds = [
  "vest",
  "vest_blue",
  "vest_green",
  "trench",
  "labcoat",
  "jacket",
  "suit",
  "suit_navy",
  "hoodie",
  "hoodie_cyan",
  "hoodie_amber",
  "scarf",
  "scarf_blue",
  "scarf_red",
  "bowtie",
  "bowtie_blue",
  "bowtie_purple",
  "tee_navy",
  "tee_rose",
  "tee_amber",
  "tee_teal",
] as const;
export type AvatarOutfit = (typeof avatarOutfitIds)[number];

export const avatarHatIds = [
  "none",
  "cap",
  "cap_black",
  "crown",
  "ribbon",
  "ribbon_blue",
  "beret",
  "beret_camel",
  "beret_navy",
  "beret_black",
  "beanie",
  "beanie_red",
  "beanie_mint",
  "beanie_cream",
  "hardhat",
  "hardhat_orange",
  "hardhat_white",
  "goggles",
  "goggles_cyan",
  "goggles_amber",
] as const;
export type AvatarHat = (typeof avatarHatIds)[number];

export const avatarEyewearIds = [
  "none",
  "monocle",
  "square",
  "round",
  "shades",
  "goggles",
  "goggles_cyan",
  "goggles_amber",
] as const;
export type AvatarEyewear = (typeof avatarEyewearIds)[number];

export const avatarExprIds = [
  "smile",
  "focus",
  "think",
  "laugh",
  "wink",
  "chill",
] as const;
export type AvatarExpr = (typeof avatarExprIds)[number];

export const avatarIrisIds = [
  "purple",
  "blue",
  "amber",
  "green",
  "pink",
] as const;
export type AvatarIris = (typeof avatarIrisIds)[number];

export const avatarPropIds = [
  "none",
  "keyboard",
  "magnifier",
  "coffee",
  "tablet",
  "notebook",
] as const;
export type AvatarProp = (typeof avatarPropIds)[number];

export const avatarEarpieceIds = [
  "none",
  "cyan",
  "purple",
  "pink",
  "amber",
] as const;
export type AvatarEarpiece = (typeof avatarEarpieceIds)[number];

/** 三明治分层形象：同尺寸透明图层原位叠放，不给狐狸毛发做色相滤镜。 */
export interface AvatarLayers {
  readonly bg: AvatarBg;
  readonly outfit: AvatarOutfit;
  readonly hat: AvatarHat;
  readonly eyewear: AvatarEyewear;
  readonly expr: AvatarExpr;
  readonly iris: AvatarIris;
  readonly prop: AvatarProp;
  readonly earpiece: AvatarEarpiece;
  readonly tail: boolean;
}

export const defaultAvatarLayers: AvatarLayers = {
  bg: "lilac",
  outfit: "vest",
  hat: "none",
  eyewear: "none",
  expr: "smile",
  iris: "purple",
  prop: "none",
  earpiece: "none",
  tail: true,
};

export interface BotLook {
  readonly face: FaceId;
  readonly tint: Tint;
  /** 三明治分层形象；有它时按图层叠放（除非有 picture）。 */
  readonly layers?: AvatarLayers;
  /** 自己上传的图，压小后的 data URL；有它时不看 layers 和 face。 */
  readonly picture?: string;
}

/** 自动匹配形象时参考的岗位线索。 */
export interface BotLookHint {
  readonly name?: string;
  readonly duty?: string;
  readonly takes?: readonly string[];
}

/** 能用哪些工具。读写文件、运行命令是 Agent 自带的，在这里定它可不可以亲自做。 */
export const toolIds = [
  "sessions",
  "works",
  "files",
  "commands",
  "board",
] as const;
export type BotTool = (typeof toolIds)[number];

/** 方案列出来之后：等用户同意，还是直接开始。 */
export const startModes = ["agree", "direct"] as const;
export type StartMode = (typeof startModes)[number];
/** 交付前审查给哪些工作做：出错后难以挽回的、全部、都不做。 */
export const reviewModes = ["risk", "all", "none"] as const;
export type ReviewMode = (typeof reviewModes)[number];
/** 做事的几个尺度，用户都能调。 */
export interface Pace {
  readonly startMode: StartMode;
  readonly reviewMode: ReviewMode;
  /** 多久没有动静就停。 */
  readonly quietMinutes: number;
  /** 一次最多运行多久。 */
  readonly totalMinutes: number;
  /** 连着推进几次没有新进展就停。 */
  readonly stallLimit: number;
}
export const defaultPace: Pace = {
  startMode: "agree",
  reviewMode: "risk",
  quietMinutes: 10,
  totalMinutes: 90,
  stallLimit: 3,
};

export interface BotRule {
  readonly id: string;
  readonly text: string;
  /** 怎么来的：用户的原话，或在设置里加的。 */
  readonly from: string;
  readonly at: number;
}

export interface SkillText {
  readonly name: string;
  /** 什么时候用。 */
  readonly use: string;
  readonly text: string;
}
export interface BotSkill {
  /** 元素库里的编号；自己写的以 own- 开头。 */
  readonly id: string;
  readonly isOn: boolean;
  /** 改过的或自己写的才有；没有时用元素库里的，跟着应用更新。 */
  readonly own?: SkillText;
}

/** 哪类活做得不好、差在哪；改好并接连做对几件后自动去掉。 */
export interface BotWeakness {
  readonly what: string;
  readonly why: string;
  readonly at: number;
}
/** 只有用户能补上的一件事，和补上之后它能多做到什么；一次只提一件。 */
export interface BotWish {
  readonly text: string;
  readonly why: string;
  readonly at: number;
}

/** 实习期里，用户在对话里看它交来的结果看得怎样。 */
export interface BotTrial {
  /** 连着几次看过说没问题；提了意见就重新数。 */
  readonly ok: number;
  /** 最近一次看是什么时候。 */
  readonly at: number;
  /** 从什么时候数起；他说再带一带，就从那时重新数。 */
  readonly from: number;
}

/** startMode 和 reviewMode 只看 Supervisor 的，用户直接交代给 Bot 的也照它的来。 */
export interface Bot extends Pace {
  readonly id: string;
  readonly name: string;
  readonly look: BotLook;

  // ---- 定位：Supervisor 分派时只看这几项 ----
  readonly duty: string;
  readonly takes: readonly string[];
  readonly leaves: readonly string[];
  /** 做出来的文件放哪；空着时放在那段对话自己的目录里。 */
  readonly folder: string;
  /** 接受 Supervisor 分派；关掉后只听用户直接交代。 */
  readonly isOpen: boolean;

  // ---- 能力 ----
  readonly skills: readonly BotSkill[];
  readonly tools: readonly BotTool[];
  /** 动手前要看的文件和目录。 */
  readonly sources: readonly string[];
  /** 用哪个 Agent；空着时 Supervisor 跟着应用选中的，Bot 跟着 Supervisor。 */
  readonly agentId: string;
  /** agentId 是用户选的。以前 Supervisor 第一次用时会自己记下一个，那种没有这个标记，不算数。 */
  readonly isAgentChosen?: boolean;

  readonly rules: readonly BotRule[];

  // ---- 自动化 ----
  /** 会话停下后自己去看、自己接着推进。 */
  readonly isAuto: boolean;
  readonly dailyLimit: number;

  // ---- 带得怎样，见 standing.ts ----
  /** 实习：刚建，还要用户多看、多提意见；放不放手由他定。 */
  readonly isTrial?: boolean;
  readonly trial?: BotTrial | undefined;
  readonly weak?: readonly BotWeakness[];
  readonly wish?: BotWish | undefined;

  readonly createdAt: number;
  readonly updatedAt: number;
}

/** 能改的部分。 */
export type BotConfig = Omit<Bot, "id" | "createdAt" | "updatedAt">;

export const botName = (name: string) => name.trim().slice(0, 12);

export const hasTool = (bot: Pick<Bot, "tools">, tool: BotTool) =>
  bot.tools.includes(tool);

const callWords = "让 叫 找 请 派 由 喊 交给 转给 发给 推给 @".split(" ");
/** 他的话里点名要谁来做，例如「改完让测试测一遍」；只是说到这个词的不算，例如「补一条测试」。 */
export const calledBots = (
  said: string,
  bots: readonly Bot[],
): readonly Bot[] =>
  bots.filter(({ name }) =>
    said
      .split(name)
      .slice(0, -1)
      .some((before) => {
        const lead = before.replace(/[\s「“"']+$/, "");
        return callWords.some((word) => lead.endsWith(word));
      }),
  );

export const newBotId = () =>
  `bot-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
export const newRule = (text: string, from: string, at: number): BotRule => ({
  id: `r-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`,
  text,
  from,
  at,
});
/** 自己写的技能，编号和元素库里的分得开。 */
export const newSkillId = () =>
  `own-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const texts = (value: unknown): readonly string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
const flag = (value: unknown, otherwise: boolean) =>
  typeof value === "boolean" ? value : otherwise;
const pick = <T extends string>(
  values: readonly T[],
  value: unknown,
  otherwise: T,
): T => values.find((item) => item === value) ?? otherwise;

function parseRule(value: unknown): readonly BotRule[] {
  if (!isRecord(value) || !text(value.id) || !text(value.text)) return [];
  return [
    {
      id: text(value.id),
      text: text(value.text),
      from: text(value.from),
      at: typeof value.at === "number" ? value.at : 0,
    },
  ];
}
export const parseRules = (value: unknown): readonly BotRule[] =>
  Array.isArray(value) ? value.flatMap(parseRule) : [];

function parseNote(value: unknown) {
  if (!isRecord(value)) return undefined;
  const at = typeof value.at === "number" ? value.at : 0;
  return {
    why: text(value.why),
    what: text(value.what),
    text: text(value.text),
    at,
  };
}
function parseWeak(value: unknown): readonly BotWeakness[] {
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const note = parseNote(item);
    return note?.what ? [{ what: note.what, why: note.why, at: note.at }] : [];
  });
}
function parseWish(value: unknown): BotWish | undefined {
  const note = parseNote(value);
  return note?.text
    ? { text: note.text, why: note.why, at: note.at }
    : undefined;
}

function parseTrial(value: unknown): BotTrial | undefined {
  if (!isRecord(value)) return undefined;
  const number = (item: unknown) => (typeof item === "number" ? item : 0);
  return {
    ok: number(value.ok),
    at: number(value.at),
    from: number(value.from),
  };
}

function parseLayers(value: unknown): AvatarLayers | undefined {
  if (!isRecord(value)) return undefined;
  return {
    bg: pick(avatarBgIds, value.bg, defaultAvatarLayers.bg),
    outfit: pick(avatarOutfitIds, value.outfit, defaultAvatarLayers.outfit),
    hat: pick(avatarHatIds, value.hat, defaultAvatarLayers.hat),
    eyewear: pick(avatarEyewearIds, value.eyewear, defaultAvatarLayers.eyewear),
    expr: pick(avatarExprIds, value.expr, defaultAvatarLayers.expr),
    iris: pick(avatarIrisIds, value.iris, defaultAvatarLayers.iris),
    prop: pick(avatarPropIds, value.prop, defaultAvatarLayers.prop),
    earpiece: pick(
      avatarEarpieceIds,
      value.earpiece,
      defaultAvatarLayers.earpiece,
    ),
    tail: flag(value.tail, defaultAvatarLayers.tail),
  };
}

export function parseLook(value: unknown): BotLook {
  const look = isRecord(value) ? value : {};
  const layers = parseLayers(look.layers);
  return {
    face: pick(faceIds, look.face, "suit"),
    tint: pick(tintIds, look.tint, "lilac"),
    ...(layers ? { layers } : {}),
    ...(text(look.picture) ? { picture: text(look.picture) } : {}),
  };
}

function parseSkill(value: unknown): readonly BotSkill[] {
  if (!isRecord(value) || !text(value.id)) return [];
  const own = isRecord(value.own)
    ? {
        name: text(value.own.name),
        use: text(value.own.use),
        text: text(value.own.text),
      }
    : undefined;
  return [
    { id: text(value.id), isOn: value.isOn !== false, ...(own ? { own } : {}) },
  ];
}

const count = (value: unknown, otherwise: number) =>
  typeof value === "number" && value >= 1 ? value : otherwise;
const parsePace = (value: Record<string, unknown>): Pace => ({
  startMode: pick(startModes, value.startMode, defaultPace.startMode),
  reviewMode: pick(reviewModes, value.reviewMode, defaultPace.reviewMode),
  quietMinutes: count(value.quietMinutes, defaultPace.quietMinutes),
  totalMinutes: count(value.totalMinutes, defaultPace.totalMinutes),
  stallLimit: count(value.stallLimit, defaultPace.stallLimit),
});

/** 读出来的一条；没有编号和名字的不用，其余缺了就按默认的。 */
export function parseBot(value: unknown): Bot | null {
  if (!isRecord(value) || !text(value.id) || !text(value.name)) return null;
  const at = typeof value.createdAt === "number" ? value.createdAt : 0;
  return {
    id: text(value.id),
    name: text(value.name),
    look: parseLook(value.look),
    duty: text(value.duty),
    takes: texts(value.takes),
    leaves: texts(value.leaves),
    folder: text(value.folder),
    isOpen: flag(value.isOpen, true),
    skills: Array.isArray(value.skills) ? value.skills.flatMap(parseSkill) : [],
    tools: toolIds.filter((tool) => texts(value.tools).includes(tool)),
    sources: texts(value.sources),
    agentId: text(value.agentId),
    isAgentChosen: value.isAgentChosen === true,
    rules: parseRules(value.rules),
    isAuto: flag(value.isAuto, true),
    dailyLimit:
      typeof value.dailyLimit === "number" && value.dailyLimit >= 0
        ? value.dailyLimit
        : 60,
    ...parsePace(value),
    isTrial: value.isTrial === true,
    trial: parseTrial(value.trial),
    weak: parseWeak(value.weak),
    wish: parseWish(value.wish),
    createdAt: at,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : at,
  };
}
