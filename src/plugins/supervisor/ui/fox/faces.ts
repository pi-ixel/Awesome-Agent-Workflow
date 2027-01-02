/** Bot 的形象目录：三明治分层拼装、10 套专职岗位推荐、以及旧版狐狸图兜底。 */
import { petFoxImages } from "../../../project/service.ts";
import {
  avatarBgIds,
  avatarEarpieceIds,
  avatarExprIds,
  avatarEyewearIds,
  avatarHatIds,
  avatarIrisIds,
  avatarOutfitIds,
  avatarPropIds,
  defaultAvatarLayers,
  type AvatarBg,
  type AvatarEarpiece,
  type AvatarExpr,
  type AvatarEyewear,
  type AvatarHat,
  type AvatarIris,
  type AvatarLayers,
  type AvatarOutfit,
  type AvatarProp,
  type BotLook,
  type BotLookHint,
  type FaceId,
  type Tint,
} from "../../bots/model.ts";
import { supervisorPortraitImages } from "./assets.ts";

// ---- 旧版单图与底色（保留给 Supervisor 正装与历史 Bot 兼容） ----

export const faceImages: Readonly<Record<FaceId, string>> = {
  suit: supervisorPortraitImages.ready,
  smile: supervisorPortraitImages.settled,
  consult: supervisorPortraitImages.consult,
  wave: petFoxImages.completed,
  goggles: petFoxImages.resting,
  think: petFoxImages.thinking,
  calm: petFoxImages.resting,
  nap: petFoxImages.sleeping,
};
export const faceNames: Readonly<Record<FaceId, string>> = {
  suit: "正装",
  smile: "微笑",
  consult: "记录",
  wave: "招手",
  goggles: "护目镜",
  think: "思考",
  calm: "安静",
  nap: "打盹",
};
export const tintNames: Readonly<Record<Tint, string>> = {
  lilac: "紫色",
  rose: "玫红",
  blue: "蓝色",
  green: "绿色",
  yellow: "橙色",
  cyan: "青色",
};
/** 半身的几张，小尺寸时只取上半截。 */
export const isPortrait = (face: FaceId) =>
  face === "suit" || face === "smile" || face === "consult";

export const tintClasses: Readonly<
  Record<Tint, { readonly back: string; readonly dot: string }>
> = {
  lilac: {
    back: "from-skill-reference-lilac/20",
    dot: "bg-skill-reference-lilac/50",
  },
  rose: {
    back: "from-skill-reference-rose/55",
    dot: "bg-skill-reference-rose",
  },
  blue: { back: "from-info/35", dot: "bg-info/60" },
  green: { back: "from-ok/35", dot: "bg-ok/60" },
  yellow: { back: "from-subagent-yellow/45", dot: "bg-subagent-yellow/70" },
  cyan: { back: "from-subagent-cyan/40", dot: "bg-subagent-cyan/70" },
};

/** Supervisor 默认的正装白狐形象。 */
export const mainDefaultLook: BotLook = { face: "suit", tint: "lilac" };

// ---- 三明治分层选项目录 ----

export interface AvatarOption<T extends string> {
  readonly id: T;
  readonly name: string;
}

export const avatarBgs: readonly AvatarOption<AvatarBg>[] = [
  { id: "lilac", name: "薰衣草" },
  { id: "sky", name: "晴空蓝" },
  { id: "mint", name: "薄荷绿" },
  { id: "peach", name: "蜜桃粉" },
  { id: "amber", name: "暖杏黄" },
  { id: "cyan", name: "冰川青" },
  { id: "coral", name: "暖橘色" },
  { id: "indigo", name: "极夜蓝" },
];

const avatarBgStyles: Readonly<Record<AvatarBg, string>> = {
  lilac:
    "linear-gradient(145deg, var(--color-bot-bg-lilac-from), var(--color-bot-bg-lilac-to))",
  sky: "linear-gradient(145deg, var(--color-bot-bg-sky-from), var(--color-bot-bg-sky-to))",
  mint: "linear-gradient(145deg, var(--color-bot-bg-mint-from), var(--color-bot-bg-mint-to))",
  peach:
    "linear-gradient(145deg, var(--color-bot-bg-peach-from), var(--color-bot-bg-peach-to))",
  amber:
    "linear-gradient(145deg, var(--color-bot-bg-amber-from), var(--color-bot-bg-amber-to))",
  cyan: "linear-gradient(145deg, var(--color-bot-bg-cyan-from), var(--color-bot-bg-cyan-to))",
  coral:
    "linear-gradient(145deg, var(--color-bot-bg-coral-from), var(--color-bot-bg-coral-to))",
  indigo:
    "linear-gradient(145deg, var(--color-bot-bg-indigo-from), var(--color-bot-bg-indigo-to))",
};

export const avatarBgBackground = (bg: AvatarBg): string =>
  avatarBgStyles[bg] ?? avatarBgStyles.lilac;

export const avatarExprs: readonly AvatarOption<AvatarExpr>[] = [
  { id: "smile", name: "微笑" },
  { id: "focus", name: "专注" },
  { id: "think", name: "思考审视" },
  { id: "laugh", name: "大笑" },
  { id: "wink", name: "眨眼" },
  { id: "chill", name: "闭眼" },
];

export const avatarIrises: readonly AvatarOption<AvatarIris>[] = [
  { id: "purple", name: "紫瞳" },
  { id: "blue", name: "蓝瞳" },
  { id: "amber", name: "金瞳" },
  { id: "green", name: "绿瞳" },
  { id: "pink", name: "粉瞳" },
];

const avatarIrisColors: Readonly<Record<AvatarIris, string>> = {
  purple: "var(--color-bot-iris-purple)",
  blue: "var(--color-bot-iris-blue)",
  amber: "var(--color-bot-iris-amber)",
  green: "var(--color-bot-iris-green)",
  pink: "var(--color-bot-iris-pink)",
};

export const avatarIrisColor = (iris: AvatarIris): string =>
  avatarIrisColors[iris] ?? avatarIrisColors.purple;

export const avatarProps: readonly AvatarOption<AvatarProp>[] = [
  { id: "none", name: "无" },
  { id: "keyboard", name: "键盘" },
  { id: "magnifier", name: "放大镜" },
  { id: "coffee", name: "咖啡杯" },
  { id: "tablet", name: "平板" },
  { id: "notebook", name: "简报本" },
];

export const avatarEarpieces: readonly AvatarOption<AvatarEarpiece>[] = [
  { id: "none", name: "无" },
  { id: "cyan", name: "青光" },
  { id: "purple", name: "紫光" },
  { id: "pink", name: "粉光" },
  { id: "amber", name: "金光" },
];

export interface AvatarOutfitOption extends AvatarOption<AvatarOutfit> {
  /** 是否裁掉胸毛用下巴版头部，让衣领/围巾自然压在下巴下面。 */
  readonly chin: boolean;
}

export const avatarOutfits: readonly AvatarOutfitOption[] = [
  { id: "vest", name: "燕麦马甲", chin: true },
  { id: "vest_blue", name: "雾蓝马甲", chin: true },
  { id: "vest_green", name: "森绿马甲", chin: true },
  { id: "trench", name: "侦探风衣", chin: true },
  { id: "labcoat", name: "白大褂", chin: true },
  { id: "jacket", name: "工装夹克", chin: true },
  { id: "suit", name: "黑西装", chin: true },
  { id: "suit_navy", name: "海蓝西装", chin: true },
  { id: "hoodie", name: "紫边卫衣", chin: true },
  { id: "hoodie_cyan", name: "青边卫衣", chin: true },
  { id: "hoodie_amber", name: "橙边卫衣", chin: true },
  { id: "scarf", name: "橘白围巾", chin: true },
  { id: "scarf_blue", name: "蓝白围巾", chin: true },
  { id: "scarf_red", name: "红白围巾", chin: true },
  { id: "bowtie", name: "红领结", chin: true },
  { id: "bowtie_blue", name: "蓝领结", chin: true },
  { id: "bowtie_purple", name: "紫领结", chin: true },
  { id: "tee_navy", name: "海蓝T恤", chin: false },
  { id: "tee_rose", name: "莓红T恤", chin: false },
  { id: "tee_amber", name: "焦糖T恤", chin: false },
  { id: "tee_teal", name: "青绿T恤", chin: false },
];

const chinOutfits = new Set<AvatarOutfit>(
  avatarOutfits.filter((item) => item.chin).map((item) => item.id),
);
export const usesChinHead = (outfit: AvatarOutfit) => chinOutfits.has(outfit);

export const avatarHats: readonly AvatarOption<AvatarHat>[] = [
  { id: "none", name: "无" },
  { id: "cap", name: "蓝棒球帽" },
  { id: "cap_black", name: "黑棒球帽" },
  { id: "crown", name: "小金皇冠" },
  { id: "ribbon", name: "粉蝴蝶结" },
  { id: "ribbon_blue", name: "蓝蝴蝶结" },
  { id: "beret", name: "红贝雷帽" },
  { id: "beret_camel", name: "驼贝雷帽" },
  { id: "beret_navy", name: "蓝贝雷帽" },
  { id: "beret_black", name: "黑贝雷帽" },
  { id: "beanie", name: "蓝针织帽" },
  { id: "beanie_red", name: "红针织帽" },
  { id: "beanie_mint", name: "青针织帽" },
  { id: "beanie_cream", name: "奶咖冷帽" },
  { id: "hardhat", name: "黄安全帽" },
  { id: "hardhat_orange", name: "橙安全帽" },
  { id: "hardhat_white", name: "白安全帽" },
  { id: "goggles", name: "紫额护镜" },
  { id: "goggles_cyan", name: "青额护镜" },
  { id: "goggles_amber", name: "金额护镜" },
];

export const avatarEyewear: readonly AvatarOption<AvatarEyewear>[] = [
  { id: "none", name: "无" },
  { id: "monocle", name: "金单片镜" },
  { id: "square", name: "黑方框" },
  { id: "round", name: "金圆框" },
  { id: "shades", name: "酷墨镜" },
  { id: "goggles", name: "紫护目镜" },
  { id: "goggles_cyan", name: "青护目镜" },
  { id: "goggles_amber", name: "金护目镜" },
];

// ---- 10 套专职岗位一键推荐 ----

export interface RoleKit {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly layers: AvatarLayers;
}

export const roleKits: readonly RoleKit[] = [
  {
    id: "dev",
    name: "研发开发",
    summary: "写代码 · 改需求",
    keywords: [
      "研发",
      "开发",
      "代码",
      "前端",
      "后端",
      "工程",
      "实现",
      "编码",
      "重构",
      "接口",
      "修复",
      "功能",
      "dev",
      "code",
    ],
    layers: {
      bg: "sky",
      outfit: "hoodie_cyan",
      hat: "cap",
      eyewear: "square",
      expr: "focus",
      iris: "blue",
      prop: "keyboard",
      earpiece: "cyan",
      tail: true,
    },
  },
  {
    id: "review",
    name: "代码审查",
    summary: "挑错 · 把关质量",
    keywords: [
      "审查",
      "评审",
      "把关",
      "挑错",
      "复核",
      "检视",
      "审校",
      "review",
      "pr",
    ],
    layers: {
      bg: "amber",
      outfit: "trench",
      hat: "beret_camel",
      eyewear: "monocle",
      expr: "think",
      iris: "amber",
      prop: "magnifier",
      earpiece: "none",
      tail: true,
    },
  },
  {
    id: "qa",
    name: "质量测试",
    summary: "回归验证 · 查缺陷",
    keywords: [
      "测试",
      "回归",
      "验收",
      "质量",
      "缺陷",
      "用例",
      "验证",
      "复现",
      "qa",
      "test",
    ],
    layers: {
      bg: "cyan",
      outfit: "labcoat",
      hat: "goggles_cyan",
      eyewear: "square",
      expr: "focus",
      iris: "green",
      prop: "magnifier",
      earpiece: "purple",
      tail: false,
    },
  },
  {
    id: "ops",
    name: "发布运维",
    summary: "上线检查 · 巡检",
    keywords: [
      "发布",
      "运维",
      "上线",
      "部署",
      "巡检",
      "监控",
      "告警",
      "构建",
      "发版",
      "ops",
      "sre",
    ],
    layers: {
      bg: "coral",
      outfit: "jacket",
      hat: "hardhat_orange",
      eyewear: "goggles_amber",
      expr: "wink",
      iris: "amber",
      prop: "keyboard",
      earpiece: "cyan",
      tail: true,
    },
  },
  {
    id: "writer",
    name: "周报文档",
    summary: "总结汇报 · 写稿",
    keywords: [
      "周报",
      "日报",
      "月报",
      "汇报",
      "文档",
      "文案",
      "公告",
      "写稿",
      "纪要",
      "总结",
      "翻译",
      "邮件",
    ],
    layers: {
      bg: "peach",
      outfit: "vest",
      hat: "beret",
      eyewear: "round",
      expr: "smile",
      iris: "purple",
      prop: "coffee",
      earpiece: "none",
      tail: true,
    },
  },
  {
    id: "data",
    name: "数据分析",
    summary: "看板指标 · 归因",
    keywords: [
      "数据",
      "指标",
      "看板",
      "报表",
      "统计",
      "分析",
      "归因",
      "埋点",
      "sql",
      "bi",
    ],
    layers: {
      bg: "sky",
      outfit: "vest_blue",
      hat: "none",
      eyewear: "square",
      expr: "think",
      iris: "blue",
      prop: "tablet",
      earpiece: "none",
      tail: false,
    },
  },
  {
    id: "security",
    name: "安全审计",
    summary: "权限风控 · 合规",
    keywords: [
      "安全",
      "审计",
      "风控",
      "权限",
      "合规",
      "漏洞",
      "密钥",
      "加密",
      "隐私",
      "security",
    ],
    layers: {
      bg: "indigo",
      outfit: "suit",
      hat: "cap_black",
      eyewear: "shades",
      expr: "focus",
      iris: "purple",
      prop: "tablet",
      earpiece: "amber",
      tail: false,
    },
  },
  {
    id: "product",
    name: "产品策划",
    summary: "需求梳理 · 方案",
    keywords: [
      "产品",
      "需求",
      "策划",
      "方案",
      "规划",
      "设计",
      "原型",
      "排期",
      "拆解",
      "prd",
    ],
    layers: {
      bg: "mint",
      outfit: "vest_green",
      hat: "beanie_cream",
      eyewear: "round",
      expr: "smile",
      iris: "green",
      prop: "tablet",
      earpiece: "none",
      tail: true,
    },
  },
  {
    id: "research",
    name: "调研侦探",
    summary: "查历史 · 溯源",
    keywords: [
      "调研",
      "溯源",
      "排查",
      "查历史",
      "资料",
      "竞品",
      "检索",
      "研究",
      "诊断",
      "根因",
    ],
    layers: {
      bg: "lilac",
      outfit: "trench",
      hat: "none",
      eyewear: "round",
      expr: "think",
      iris: "purple",
      prop: "magnifier",
      earpiece: "none",
      tail: true,
    },
  },
  {
    id: "assistant",
    name: "日常助理",
    summary: "提醒 · 纪要 · 杂务",
    keywords: [
      "助理",
      "助手",
      "提醒",
      "日程",
      "安排",
      "杂务",
      "跟进",
      "协调",
      "客服",
      "通知",
    ],
    layers: {
      bg: "peach",
      outfit: "scarf",
      hat: "ribbon",
      eyewear: "none",
      expr: "laugh",
      iris: "pink",
      prop: "coffee",
      earpiece: "pink",
      tail: true,
    },
  },
];

// ---- 换算、比较与自动分配 ----

const bgToTint: Readonly<Record<AvatarBg, Tint>> = {
  lilac: "lilac",
  sky: "blue",
  mint: "green",
  peach: "rose",
  amber: "yellow",
  cyan: "cyan",
  coral: "yellow",
  indigo: "blue",
};

const tintToBg: Readonly<Record<Tint, AvatarBg>> = {
  lilac: "lilac",
  rose: "peach",
  blue: "sky",
  green: "mint",
  yellow: "amber",
  cyan: "cyan",
};

/** 由三明治图层生成存盘用的 BotLook（同时保留近似 tint 给旧逻辑兼容）。 */
export const lookFromLayers = (layers: AvatarLayers): BotLook => ({
  face: "smile",
  tint: bgToTint[layers.bg],
  layers,
});

/** 把任意 BotLook（含旧版无 layers 数据）映射成可继续编辑的初始图层。 */
export function layersOf(look: BotLook): AvatarLayers {
  if (look.layers) return look.layers;
  const bg = tintToBg[look.tint];
  switch (look.face) {
    case "suit":
      return { ...defaultAvatarLayers, bg, outfit: "suit", expr: "smile" };
    case "consult":
      return {
        ...defaultAvatarLayers,
        bg,
        outfit: "vest_blue",
        prop: "tablet",
        expr: "focus",
      };
    case "goggles":
      return {
        ...defaultAvatarLayers,
        bg,
        outfit: "hoodie_cyan",
        hat: "goggles_cyan",
        expr: "focus",
      };
    case "think":
      return {
        ...defaultAvatarLayers,
        bg,
        outfit: "trench",
        eyewear: "round",
        expr: "think",
      };
    case "nap":
      return {
        ...defaultAvatarLayers,
        bg,
        outfit: "scarf",
        expr: "chill",
      };
    case "wave":
      return {
        ...defaultAvatarLayers,
        bg,
        outfit: "vest",
        expr: "laugh",
      };
    case "calm":
      return {
        ...defaultAvatarLayers,
        bg,
        outfit: "hoodie",
        expr: "smile",
      };
    default:
      return { ...defaultAvatarLayers, bg };
  }
}

export const isSameLayers = (a: AvatarLayers, b: AvatarLayers): boolean =>
  a.bg === b.bg &&
  a.outfit === b.outfit &&
  a.hat === b.hat &&
  a.eyewear === b.eyewear &&
  a.expr === b.expr &&
  a.iris === b.iris &&
  a.prop === b.prop &&
  a.earpiece === b.earpiece &&
  a.tail === b.tail;

export const isSameLook = (a: BotLook, b: BotLook): boolean => {
  if ((a.picture ?? "") !== (b.picture ?? "")) return false;
  if (a.picture) return true;
  if (a.layers && b.layers) return isSameLayers(a.layers, b.layers);
  if (a.layers || b.layers) return false;
  return a.face === b.face && a.tint === b.tint;
};

/** 按名字、职责和接收范围挑最贴切的一套岗位推荐。 */
export function matchRoleKit(hint?: BotLookHint): RoleKit | undefined {
  if (!hint) return undefined;
  const corpus = [hint.name ?? "", hint.duty ?? "", ...(hint.takes ?? [])]
    .join(" ")
    .toLowerCase();
  if (!corpus.trim()) return undefined;
  let best: RoleKit | undefined;
  let bestScore = 0;
  for (const kit of roleKits) {
    let score = 0;
    for (const word of kit.keywords) {
      if (corpus.includes(word)) score += word.length >= 2 ? 2 : 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = kit;
    }
  }
  return best;
}

const layerSignature = (look: BotLook): string => {
  if (look.layers) {
    const l = look.layers;
    return `${l.bg}|${l.outfit}|${l.hat}|${l.eyewear}|${l.expr}|${l.iris}|${l.prop}|${l.earpiece}|${l.tail}`;
  }
  return `legacy:${look.face}|${look.tint}`;
};

/** 给新建的 Bot 挑一个形象：先按职责匹配岗位套装，撞脸时自动换底色/细节避开。 */
export function freeLook(
  used: readonly BotLook[],
  hint?: BotLookHint,
): BotLook {
  const taken = new Set(used.map(layerSignature));
  const usedBgs = new Set(
    used.flatMap((look) => (look.layers ? [look.layers.bg] : [])),
  );
  const matched = matchRoleKit(hint);
  if (matched) {
    const exact = lookFromLayers(matched.layers);
    if (!taken.has(layerSignature(exact))) return exact;
    // 同岗位已有另一个 Bot：保留岗位穿搭与道具，优先换一个没用过的底色区分。
    const orderedBgs = [
      ...avatarBgIds.filter((bg) => !usedBgs.has(bg)),
      ...avatarBgIds.filter((bg) => usedBgs.has(bg)),
    ];
    for (const bg of orderedBgs) {
      const candidate = lookFromLayers({ ...matched.layers, bg });
      if (!taken.has(layerSignature(candidate))) return candidate;
    }
    for (const expr of avatarExprIds) {
      const bg = orderedBgs[used.length % orderedBgs.length]!;
      const candidate = lookFromLayers({ ...matched.layers, bg, expr });
      if (!taken.has(layerSignature(candidate))) return candidate;
    }
    return exact;
  }

  for (const kit of roleKits) {
    const candidate = lookFromLayers(kit.layers);
    if (!taken.has(layerSignature(candidate))) return candidate;
  }
  // 10 套岗位套装都用过时，在组合空间里顺序探查未占用的（底色 × 帽子 × 表情），保证不撞脸。
  const base = roleKits[used.length % roleKits.length]!.layers;
  for (let step = 0; step < 64; step += 1) {
    const index = used.length + step;
    const bg = avatarBgIds[(index * 3) % avatarBgIds.length]!;
    const hat = avatarHatIds[(index * 5) % avatarHatIds.length]!;
    const expr = avatarExprIds[index % avatarExprIds.length]!;
    const candidate = lookFromLayers({ ...base, bg, hat, expr });
    if (!taken.has(layerSignature(candidate))) return candidate;
  }
  return lookFromLayers(base);
}

const pickOne = <T>(items: readonly T[]): T =>
  items[Math.floor(Math.random() * items.length)]!;

/** 随机生成一套自然协调的三明治形象（控制配饰密度，不堆满屏幕）。 */
export function randomLook(): BotLook {
  return lookFromLayers({
    bg: pickOne(avatarBgIds),
    outfit: pickOne(avatarOutfitIds),
    hat: Math.random() < 0.72 ? pickOne(avatarHatIds.slice(1)) : "none",
    eyewear: Math.random() < 0.58 ? pickOne(avatarEyewearIds.slice(1)) : "none",
    expr: pickOne(avatarExprIds),
    iris: pickOne(avatarIrisIds),
    prop: Math.random() < 0.65 ? pickOne(avatarPropIds.slice(1)) : "none",
    earpiece:
      Math.random() < 0.3 ? pickOne(avatarEarpieceIds.slice(1)) : "none",
    tail: Math.random() < 0.6,
  });
}

/** 推荐形象列表（10 套岗位推荐对应的 BotLook）。 */
export const looks: readonly BotLook[] = roleKits.map((kit) =>
  lookFromLayers(kit.layers),
);
