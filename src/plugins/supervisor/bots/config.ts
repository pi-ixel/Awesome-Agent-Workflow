/**
 * 改配置只有这一个入口：设置里改的、对话里说一句的、它提议后用户点头的，都走这里。
 *
 * - 每次改动记下改前、改后、凭什么，在哪段对话里改的；
 * - 撤回按条来：只把那一条改回去，之后又改过别的不受影响；
 * - 权限归账本、定时任务归定时任务插件，这里请它们改，记法一样。
 */
import { createStore } from "zustand/vanilla";
import type { DocStore } from "../storage/docs.ts";
import { skillText } from "./library.ts";
import { stepsText } from "./method.ts";
import {
  newRule,
  type Bot,
  type BotConfig,
  type BotRule,
  type BotSkill,
  type ReviewMode,
  type StartMode,
} from "./model.ts";
import type { BotStore } from "./store.ts";

type ListField = "takes" | "leaves" | "sources";
/** 一栏只有一个值的。 */
type ValueField = Exclude<keyof BotConfig, ListField | "rules" | "skills">;

/** 加的没有 before，去掉的没有 after，两样都有的是改。 */
export type BotEdit =
  | {
      readonly kind: "item";
      readonly field: ListField;
      readonly before?: string;
      readonly after?: string;
    }
  | {
      readonly kind: "rule";
      /** 所有 Bot 共用的。 */
      readonly isCommon?: true;
      readonly before?: BotRule;
      readonly after?: BotRule;
    }
  | {
      readonly kind: "skill";
      readonly before?: BotSkill;
      readonly after?: BotSkill;
    }
  | {
      readonly kind: "value";
      readonly field: ValueField;
      readonly before: BotConfig[ValueField];
      readonly after: BotConfig[ValueField];
    }
  | { readonly kind: "ask"; readonly before?: string; readonly after?: string }
  | {
      readonly kind: "timer";
      readonly taskId: string;
      readonly name: string;
      readonly isRemoved?: true;
    };

export interface BotChange {
  readonly id: string;
  readonly at: number;
  readonly botId: string;
  readonly edit: BotEdit;
  /** 用户的原话，或在设置里改的；Supervisor 自己改的写理由。 */
  readonly basis: string;
  /** Supervisor 看它做得不好、自己动手改的。 */
  readonly by?: "supervisor";
  /** 在哪段对话里改的；在设置里改的没有。 */
  readonly threadId?: string;
  readonly undoneAt?: number;
}

/** 没有原话的几种来处；对话里改的写用户的原话。 */
export const inSettings = "你写的";
export const inCreation = "新建时选的";
const byUndo = "撤回";
export const wordless: readonly string[] = [inSettings, inCreation, byUndo];
/** 存着的是这几个词，给人看时换成正式的说法。 */
const sources: Readonly<Record<string, string>> = {
  [inSettings]: "手动添加",
  [inCreation]: "创建时选择",
};
/** 凭什么改的，给人看的一句。 */
export const basisText = (basis: string): string =>
  !basis || wordless.includes(basis)
    ? (sources[basis] ?? basis)
    : `依据：“${basis}”`;

const kind = "botChange";
const shownLimit = 200;

/** 出现在设置的哪一页。 */
export type ConfigTab = "position" | "ability" | "rules" | "asks" | "auto";
const tabs: Readonly<Record<string, ConfigTab>> = {
  item: "position",
  rule: "rules",
  skill: "ability",
  ask: "asks",
  timer: "auto",
};
const valueTabs: Partial<Readonly<Record<ValueField, ConfigTab>>> = {
  tools: "ability",
  startMode: "ability",
  reviewMode: "ability",
  folder: "ability",
  isAuto: "auto",
  dailyLimit: "auto",
  quietMinutes: "auto",
  totalMinutes: "auto",
  stallLimit: "auto",
};
export const tabOf = (edit: BotEdit): ConfigTab =>
  edit.kind === "value"
    ? (valueTabs[edit.field] ?? "position")
    : edit.kind === "item" && edit.field === "sources"
      ? "ability"
      : tabs[edit.kind]!;

/** 一条规则是怎么来的，写在它后面；以前设置里写的不知道，为空。 */
export const ruleSource = ({ from, at }: BotRule): string => {
  if (!from) return "";
  const day = new Date(at);
  return `${day.getMonth() + 1}-${day.getDate()} ${basisText(from)}`;
};

const listNames: Readonly<Record<ListField, string>> = {
  takes: "负责",
  leaves: "不负责",
  sources: "参考资料",
};
const valueNames: Partial<Readonly<Record<ValueField, string>>> = {
  name: "名称",
  duty: "职责",
  folder: "存放位置",
  isOpen: "接受分派",
  tools: "可以使用的能力",
  isAuto: "自动推进",
  dailyLimit: "每日次数上限",
  startMode: "确认方案",
  reviewMode: "交付前审查",
  quietMinutes: "无响应停止时间（分钟）",
  totalMinutes: "单次运行上限（分钟）",
  stallLimit: "无进展停止次数",
};
/** 确认方案、交付前审查各能选什么；设置里的选项和对话里的记录用同一套说法。 */
export const startTexts: Readonly<Record<StartMode, string>> = {
  agree: "经你同意后开始",
  direct: "直接开始",
};
export const reviewTexts: Readonly<Record<ReviewMode, string>> = {
  risk: "仅高风险工作",
  all: "全部工作",
  none: "不审查",
};
const optionText = (value: unknown): string =>
  typeof value === "number"
    ? String(value)
    : typeof value === "string"
      ? (startTexts[value as StartMode] ??
        reviewTexts[value as ReviewMode] ??
        value)
      : "";
const optionFields: readonly string[] = [
  "startMode",
  "reviewMode",
  "dailyLimit",
  "quietMinutes",
  "totalMinutes",
  "stallLimit",
];
const changed = (
  name: string,
  before: string | undefined,
  after: string | undefined,
) =>
  after === undefined
    ? `${name}移除：${before ?? ""}`
    : before === undefined
      ? `${name}：${after}`
      : `${name}改为：${after}`;

/** 只动了一份工作方法里怎么做的：是哪一份、动了哪一步。 */
export function stepChange(
  edit: BotEdit,
): { readonly name: string; readonly text: string } | undefined {
  if (edit.kind !== "skill") return undefined;
  const [old, now] = [edit.before?.own, edit.after?.own];
  return old && now && old.name === now.name && old.text !== now.text
    ? { name: now.name, text: stepsText(old.text, now.text) }
    : undefined;
}

/** 给人看的一句：改了什么。 */
export function editText(edit: BotEdit): string {
  switch (edit.kind) {
    case "item":
      return changed(listNames[edit.field], edit.before, edit.after);
    case "rule":
      return changed(
        edit.isCommon ? "共用规则" : "规则",
        edit.before?.text,
        edit.after?.text,
      );
    case "skill": {
      const nameOf = (skill: BotSkill | undefined) =>
        skill && (skillText(skill)?.name ?? skill.id);
      if (edit.before && edit.after && edit.before.isOn !== edit.after.isOn)
        return `工作方法${edit.after.isOn ? "启用" : "停用"}：${nameOf(edit.after)!}`;
      const step = stepChange(edit);
      if (step) return `工作方法“${step.name}”：${step.text}`;
      return changed("工作方法", nameOf(edit.before), nameOf(edit.after));
    }
    case "value":
      // 存的是编号，不给人看。
      if (edit.field === "agentId") return "Agent 已更换";
      if (optionFields.includes(edit.field))
        return `${valueNames[edit.field]!}改为：${optionText(edit.after)}`;
      return `${valueNames[edit.field] ?? "形象"}${
        typeof edit.after === "string" && edit.after
          ? `改为：${edit.after}`
          : typeof edit.after === "boolean"
            ? edit.after
              ? "启用"
              : "停用"
            : "已修改"
      }`;
    case "ask":
      return edit.after === undefined
        ? `不再需要确认：${edit.before ?? ""}`
        : `需要确认：${edit.after}`;
    case "timer":
      return edit.isRemoved
        ? `定时任务移除：${edit.name}`
        : `定时任务：${edit.name}`;
  }
}

/** 一组里换一条：有 before 就在原来的位置换，没有就加在最前。 */
function swap<T>(
  items: readonly T[],
  isSame: (item: T) => boolean,
  before: T | undefined,
  after: T | undefined,
): readonly T[] {
  if (before === undefined)
    return after === undefined || items.some(isSame)
      ? items
      : [after, ...items];
  return items.flatMap((item) =>
    isSame(item) ? (after === undefined ? [] : [after]) : [item],
  );
}

/** 改完之后变了哪几栏；没有变化、或不归配置管的为 null。新建时还没存，也按它改。 */
export function applyTo(
  bot: BotConfig,
  edit: BotEdit,
): Partial<BotConfig> | null {
  switch (edit.kind) {
    case "item": {
      const { field, before, after } = edit;
      const wanted = before ?? after;
      const items = bot[field];
      // 新加的接在后面，读起来先后不变。
      const next =
        before === undefined
          ? after === undefined || items.includes(after)
            ? items
            : [...items, after]
          : swap(items, (item) => item === wanted, before, after);
      return next === items ? null : { [field]: next };
    }
    case "rule": {
      const id = (edit.before ?? edit.after)?.id;
      return {
        rules: swap(
          bot.rules,
          (rule) => rule.id === id,
          edit.before,
          edit.after,
        ),
      };
    }
    case "skill": {
      const id = (edit.before ?? edit.after)?.id;
      const { before, after } = edit;
      return {
        skills:
          before === undefined
            ? after === undefined || bot.skills.some((skill) => skill.id === id)
              ? bot.skills
              : [...bot.skills, after]
            : swap(bot.skills, (skill) => skill.id === id, before, after),
      };
    }
    case "value":
      return {
        [edit.field]: edit.after,
        ...(edit.field === "agentId" ? { isAgentChosen: !!edit.after } : {}),
      };
    default:
      return null;
  }
}

/** 反过来改一次就是撤回。 */
const reversed = (edit: BotEdit): BotEdit => {
  if (edit.kind === "timer") return { ...edit, isRemoved: true };
  const { before, after, ...rest } = edit;
  return {
    ...rest,
    ...(after === undefined ? {} : { before: after }),
    ...(before === undefined ? {} : { after: before }),
  } as BotEdit;
};

const sameValue = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** 现在还是它改成的那样，才能撤；后来又改过的不盖掉。 */
function isStillThere(bot: Bot, common: readonly BotRule[], edit: BotEdit) {
  switch (edit.kind) {
    case "item":
      return edit.after === undefined
        ? !bot[edit.field].includes(edit.before!)
        : bot[edit.field].includes(edit.after);
    case "rule": {
      const rules = edit.isCommon ? common : bot.rules;
      const now = rules.find(
        ({ id }) => id === (edit.after ?? edit.before)!.id,
      );
      return sameValue(now?.text, edit.after?.text);
    }
    case "skill": {
      const now = bot.skills.find(
        ({ id }) => id === (edit.after ?? edit.before)!.id,
      );
      return sameValue(now, edit.after);
    }
    case "value":
      return sameValue(bot[edit.field], edit.after);
    default:
      return true;
  }
}

export interface EditSource {
  readonly basis: string;
  readonly by?: "supervisor";
  readonly threadId?: string;
}

export function createBotConfig(deps: {
  readonly docs: DocStore;
  readonly bots: BotStore;
  /** 改某个 Bot 要先问用户的事；没有这一类时去掉、已经有时再加，都不算出错。 */
  readonly setAsk: (
    botId: string,
    before: string | undefined,
    after: string | undefined,
    basis: string,
  ) => Promise<void>;
  readonly removeTimer: (taskId: string) => Promise<void>;
  /** 用户在设置里改的，记进账本；对话里改的由工具那一条记。 */
  readonly onEdited?: (bot: Bot, change: BotChange) => void;
  readonly now?: () => number;
}) {
  const { bots } = deps;
  const now = deps.now ?? Date.now;
  /** 新的在前。 */
  const store = createStore<readonly BotChange[]>(() => []);

  const save = (change: BotChange) =>
    deps.docs.put(kind, [
      { id: change.id, owner: change.botId, at: change.at, data: change },
    ]);

  async function run(botId: string, edit: BotEdit, basis: string) {
    if (edit.kind === "ask")
      return deps.setAsk(botId, edit.before, edit.after, basis);
    if (edit.kind === "timer")
      return edit.isRemoved ? deps.removeTimer(edit.taskId) : undefined;
    if (edit.kind === "rule" && edit.isCommon) {
      const id = (edit.before ?? edit.after)?.id;
      return bots.changeCommon((rules) =>
        swap(rules, (rule) => rule.id === id, edit.before, edit.after),
      );
    }
    await bots.change(botId, (bot) => applyTo(bot, edit));
  }

  async function edit(
    botId: string,
    wanted: BotEdit,
    { basis, threadId, by }: EditSource,
  ): Promise<BotChange> {
    const bot = bots.get(botId);
    if (!bot) throw new Error("没有这个 Bot");
    await run(botId, wanted, basis);
    const change: BotChange = {
      id: `g-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: now(),
      botId,
      edit: wanted,
      basis,
      ...(by ? { by } : {}),
      ...(threadId ? { threadId } : {}),
    };
    store.setState(
      (changes) => [change, ...changes].slice(0, shownLimit),
      true,
    );
    // 已经生效了，记录写不进去不算没改成。
    await save(change).catch(() => {});
    if (!threadId) deps.onEdited?.(bots.get(botId) ?? bot, change);
    return change;
  }

  async function undo(id: string): Promise<void> {
    const change = store.getState().find((item) => item.id === id);
    if (!change || change.undoneAt) return;
    const bot = bots.get(change.botId);
    if (!bot) throw new Error("这个 Bot 已经删除了");
    if (!isStillThere(bot, bots.store.getState().common, change.edit))
      throw new Error("之后又改过这一条，到设置里看现在的内容");
    await run(change.botId, reversed(change.edit), byUndo);
    const next = { ...change, undoneAt: now() };
    store.setState(
      (changes) => changes.map((item) => (item.id === id ? next : item)),
      true,
    );
    await save(next).catch(() => {});
  }

  return {
    store,
    async load() {
      const { docs } = await deps.docs
        .list({ kind, limit: shownLimit })
        .catch(() => ({ docs: [] }));
      store.setState(
        docs.flatMap(({ data }) =>
          typeof data === "object" && data !== null && "edit" in data
            ? [data as BotChange]
            : [],
        ),
        true,
      );
    },
    edit,
    undo,
    /** 加一条规则，写明怎么来的。 */
    addRule: (
      botId: string,
      text: string,
      source: EditSource,
      isCommon = false,
    ) =>
      edit(
        botId,
        {
          kind: "rule",
          ...(isCommon ? { isCommon: true as const } : {}),
          after: newRule(text, source.basis, now()),
        },
        source,
      ),
  };
}

export type BotConfigEditor = ReturnType<typeof createBotConfig>;
