/**
 * 每个 Bot 的约束，和对应的提醒。
 *
 * - 约束建立或修改时就把提醒生成好，每轮发消息直接取用：附在消息最末尾，对话再长也不会被忘记；
 * - 这是软限制：由 Agent 遵守，应用不拦截。有没有遵守由 breaches.ts 核对，越界的写进下一轮提醒。
 */
import {
  asksOf,
  fixedAsks,
  pushText,
  type LedgerState,
  type Permission,
} from "../ledger/ledger.ts";
import { hasTool, mainBot, type Bot, type BotRule } from "./model.ts";
import type { BotState } from "./store.ts";

const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, "；");

/** 一个 Bot 现在有哪些约束，一条一句。 */
export function constraintsOf(
  bot: Bot,
  common: readonly BotRule[],
  permissions: readonly Permission[],
): readonly string[] {
  const isMain = bot.id === mainBot;
  const hasWorks = isMain || hasTool(bot, "works");
  const instead = hasWorks
    ? "需要时用 work_add 安排会话处理"
    : "用户直接要求时同样不做，说明原因，并告诉用户可以在设置的「能力」中启用";
  const botId = isMain ? undefined : bot.id;
  const asks = asksOf(permissions, botId);
  return [
    isMain || hasTool(bot, "files")
      ? `不直接修改项目中的代码和文件${hasWorks ? "，交由会话处理" : "，只写自己的交付物"}。`
      : `未启用「写入文件」：不新建、不修改、不删除任何文件，也不通过命令写文件。${instead}。`,
    isMain || hasTool(bot, "commands")
      ? ""
      : `未启用「运行命令」：只运行只读命令，如 git status、ls；测试、构建和脚本（包括 node -e）都不运行。${instead}。`,
    `以下事项须先征得用户同意：${[...fixedAsks, ...asks.map(({ action }) => oneLine(action))].join("、")}。推送包括发布和合并 PR，删除包括强制丢弃未提交的改动。`,
    pushText(permissions, botId),
    ...[...bot.rules, ...common].map(({ text }) => oneLine(text)),
  ].filter(Boolean);
}

export const reminderText = (
  constraints: readonly string[],
  breaches: readonly string[] = [],
): string =>
  [
    "<system-reminder>",
    "本对话始终有效的约束，以此为准：",
    ...constraints.map((text) => `- ${text}`),
    ...(breaches.length
      ? [
          `已经违反约束：${breaches.join("；")}。不得重复，并向用户说明已造成的影响。`,
        ]
      : []),
    "</system-reminder>",
  ].join("\n");

interface Source<State> {
  readonly getState: () => State;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createConstraints(deps: {
  readonly bots: Source<Pick<BotState, "bots" | "common">>;
  readonly ledger: Source<Pick<LedgerState, "permissions">>;
}) {
  const ready = new Map<string, readonly string[]>();
  const build = () => {
    const { bots, common } = deps.bots.getState();
    const { permissions } = deps.ledger.getState();
    ready.clear();
    for (const bot of bots)
      ready.set(bot.id, constraintsOf(bot, common, permissions));
  };
  build();
  const stops = [deps.bots.subscribe(build), deps.ledger.subscribe(build)];
  return {
    of: (botId: string): readonly string[] => ready.get(botId) ?? [],
    dispose: () => stops.forEach((stop) => stop()),
  };
}
