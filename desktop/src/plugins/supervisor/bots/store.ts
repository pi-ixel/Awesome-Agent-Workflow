/**
 * 配置的保存：Supervisor 和每个 Bot 各一条，先写盘再生效。
 *
 * Supervisor 那份还没改过时，从原来的设置里读：原来的设置留着不动，改过一次之后以这里的为准。
 */
import { createStore } from "zustand/vanilla";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { DocStore } from "../storage/docs.ts";
import type { SupervisorSettings } from "../settings/settings.ts";
import { currentSkills, mainSkills, stepSkills } from "./library.ts";
import {
  botName,
  defaultPace,
  mainBot,
  mainDuty,
  mainName,
  newBotId,
  parseBot,
  parseRules,
  toolIds,
  type Bot,
  type BotConfig,
  type BotRule,
} from "./model.ts";

const kind = "bot";
/** 所有 Bot 共用的规则也存成一条。 */
const commonId = "common";

export interface BotState {
  /** Supervisor 在最前，其余按建的先后。 */
  readonly bots: readonly Bot[];
  readonly common: readonly BotRule[];
  readonly isLoaded: boolean;
  readonly error: string;
}

type Legacy = Pick<
  SupervisorSettings,
  "rules" | "disabled" | "isAuto" | "dailyLimit"
>;

/**
 * Supervisor 随应用带的几份一直都在：处理一件事的步骤始终启用，看板的跟着看板工具走；
 * 其余的可以停用，以前去掉过的算停用。
 */
const ownSkills = (skills: Bot["skills"]): Bot["skills"] => [
  ...mainSkills.map((id) => {
    const found = skills.find((skill) => skill.id === id);
    return stepSkills.includes(id) || id === "board"
      ? { ...(found ?? { id }), isOn: true }
      : (found ?? { id, isOn: id === "coach" || id === "create" });
  }),
  ...skills.filter(({ id }) => !mainSkills.includes(id)),
];

/** 原来的设置换成同一种格式。 */
export function mainFrom(legacy: Legacy): Bot {
  return {
    id: mainBot,
    name: mainName,
    look: { face: "suit", tint: "lilac" },
    duty: mainDuty,
    takes: [],
    leaves: [],
    folder: "",
    isOpen: false,
    skills: ownSkills(
      mainSkills.map((id) => ({ id, isOn: !legacy.disabled.includes(id) })),
    ),
    tools: toolIds,
    sources: [],
    // 原来存的是第一次用时自动记下的，不是用户选的。
    agentId: "",
    rules: legacy.rules
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((text, index) => ({
        id: `r-${index + 1}`,
        text,
        from: "",
        at: 0,
      })),
    isAuto: legacy.isAuto,
    dailyLimit: legacy.dailyLimit,
    ...defaultPace,
    createdAt: 0,
    updatedAt: 0,
  };
}

/** 应用后来加的、换了编号的技能，存着的配置里也跟上。 */
function skillsNow({ id, skills }: Bot): Bot["skills"] {
  const current = currentSkills(skills);
  return id === mainBot ? ownSkills(current) : current;
}

/** 存着的 Supervisor：自动记下的 Agent 去掉，改成跟着应用选中的。 */
const withOwnAgent = (bot: Bot): Bot =>
  bot.isAgentChosen ? bot : { ...bot, agentId: "" };

export function createBots(deps: {
  readonly docs: DocStore;
  readonly legacy: () => Legacy;
  readonly now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const store = createStore<BotState>(() => ({
    bots: [mainFrom(deps.legacy())],
    common: [],
    isLoaded: false,
    error: "",
  }));
  let queue: Promise<unknown> = Promise.resolve();
  let isBroken = false;
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  };

  const get = (id: string) =>
    store.getState().bots.find((bot) => bot.id === id);
  const main = () => get(mainBot)!;
  const others = () => store.getState().bots.filter(({ id }) => id !== mainBot);

  async function write(doc: {
    readonly id: string;
    readonly at: number;
    readonly data: unknown;
  }) {
    if (isBroken) throw new Error(store.getState().error);
    await deps.docs.put(kind, [doc]);
  }

  const load = () =>
    enqueue(async () => {
      try {
        const { docs } = await deps.docs.list({ kind });
        const common = docs.find(({ id }) => id === commonId)?.data;
        const saved = docs
          .filter(({ id }) => id !== commonId)
          .flatMap(({ data }) => {
            const bot = parseBot(data);
            if (!bot) isBroken = true;
            return bot ? [{ ...bot, skills: skillsNow(bot) }] : [];
          });
        store.setState({
          bots: [
            withOwnAgent(
              saved.find(({ id }) => id === mainBot) ?? mainFrom(deps.legacy()),
            ),
            ...saved
              .filter(({ id }) => id !== mainBot)
              .sort((a, b) => a.createdAt - b.createdAt),
          ],
          common: parseRules(
            typeof common === "object" && common !== null && "rules" in common
              ? common.rules
              : [],
          ),
          isLoaded: true,
          error: isBroken
            ? "有几份 Bot 的配置读不出来，暂时只能查看，不会改动原数据"
            : "",
        });
      } catch (cause) {
        isBroken = true;
        store.setState({
          isLoaded: true,
          error: `Bot 的配置读不出来：${describeUnknownError(cause)}`,
        });
      }
    });

  function checkName(name: string, except?: string): string {
    const wanted = botName(name);
    if (!wanted) throw new Error("名字不能空着");
    const isTaken = store
      .getState()
      .bots.some(
        (bot) =>
          bot.id !== except && bot.name.toLowerCase() === wanted.toLowerCase(),
      );
    if (isTaken) throw new Error(`已经有一个叫「${wanted}」的了`);
    return wanted;
  }

  const create = (config: BotConfig): Promise<Bot> =>
    enqueue(async () => {
      const at = now();
      const bot: Bot = {
        ...config,
        id: newBotId(),
        name: checkName(config.name),
        createdAt: at,
        updatedAt: at,
      };
      await write({ id: bot.id, at, data: bot });
      store.setState(({ bots }) => ({ bots: [...bots, bot] }));
      return bot;
    });

  /** 改一份；update 返回 null 时不改。 */
  const change = (
    id: string,
    update: (bot: Bot) => Partial<BotConfig> | null,
  ): Promise<Bot> =>
    enqueue(async () => {
      const current = get(id);
      if (!current) throw new Error("没有这个 Bot");
      const patch = update(current);
      if (!patch) return current;
      const next: Bot = {
        ...current,
        ...patch,
        ...(patch.name === undefined
          ? {}
          : { name: checkName(patch.name, id) }),
        updatedAt: now(),
      };
      await write({ id, at: next.updatedAt, data: next });
      store.setState(({ bots }) => ({
        bots: bots.map((bot) => (bot.id === id ? next : bot)),
      }));
      return next;
    });

  const changeCommon = (
    update: (rules: readonly BotRule[]) => readonly BotRule[],
  ): Promise<void> =>
    enqueue(async () => {
      const rules = update(store.getState().common);
      await write({ id: commonId, at: now(), data: { rules } });
      store.setState({ common: rules });
    });

  const remove = (id: string): Promise<void> =>
    enqueue(async () => {
      if (id === mainBot) throw new Error("Supervisor 不能删除");
      if (isBroken) throw new Error(store.getState().error);
      await deps.docs.delete({ kind, id });
      store.setState(({ bots }) => ({
        bots: bots.filter((bot) => bot.id !== id),
      }));
    });

  return {
    store,
    load,
    get,
    main,
    others,
    /** 接受分派的。 */
    roster: () =>
      others().filter(
        // 刚建的空 Bot 还没写负责什么，派不了。
        ({ isOpen, duty, takes }) =>
          isOpen && (duty !== "" || takes.length > 0),
      ),
    /** 按名字或编号找；Agent 用名字指明。 */
    named: (name: string) => {
      const wanted = name.trim().toLowerCase();
      return store
        .getState()
        .bots.find(
          (bot) => bot.id === wanted || bot.name.toLowerCase() === wanted,
        );
    },
    create,
    change,
    changeCommon,
    remove,
    settled: () => queue.then(() => undefined),
  };
}

export type BotStore = ReturnType<typeof createBots>;
