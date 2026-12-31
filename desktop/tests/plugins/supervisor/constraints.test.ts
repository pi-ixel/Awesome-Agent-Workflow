/** 软约束：提醒在约束变化时生成好，越界由应用核对。 */
import { expect, it } from "vitest";
import { createStore } from "zustand/vanilla";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import {
  abilitiesOf,
  softNote,
  workStepsOf,
} from "../../../src/plugins/supervisor/bots/abilities.ts";
import { createBreaches } from "../../../src/plugins/supervisor/bots/breaches.ts";
import {
  createConstraints,
  reminderText,
} from "../../../src/plugins/supervisor/bots/constraints.ts";
import type {
  Bot,
  BotTool,
} from "../../../src/plugins/supervisor/bots/model.ts";
import { mainFrom } from "../../../src/plugins/supervisor/bots/store.ts";
import type { Permission } from "../../../src/plugins/supervisor/ledger/ledger.ts";
import { defaultSettings } from "../../../src/plugins/supervisor/settings/settings.ts";

const main = mainFrom(defaultSettings);
const botWith = (...tools: BotTool[]): Bot => ({
  ...main,
  id: "bot-write1",
  name: "文案",
  tools,
  rules: [],
});
const rule = (text: string) => ({ id: text, text, at: 1 }) as never;

it("新建和修改约束时就生成好提醒，取用时不再计算", () => {
  const bots = createStore(() => ({
    bots: [main, botWith("sessions")],
    common: [rule("统一用中文")],
  }));
  const ledger = createStore(() => ({
    permissions: [] as readonly Permission[],
  }));
  const constraints = createConstraints({ bots, ledger });
  const of = () => constraints.of("bot-write1");
  const first = of();
  expect(first.join("\n")).toMatch(
    /未启用「写入文件」[\s\S]*未启用「运行命令」[\s\S]*统一用中文/,
  );
  expect(of()).toBe(first);
  // 没有会话可派，不让它去派会话。
  expect(first.join("\n")).not.toContain("work_add");

  bots.setState({
    bots: [
      main,
      { ...botWith("files", "commands"), rules: [rule("标题不超过 15 字")] },
    ],
  });
  expect(of().join("\n")).not.toContain("未启用");
  expect(of()).toContain("标题不超过 15 字");
  // 没有会话可派的，不说交由会话处理。
  expect(of().join("\n")).toContain("只写自己的交付物");
  expect(constraints.of(main.id).join("\n")).toContain("交由会话处理");

  constraints.dispose();
  bots.setState({ bots: [main] });
  expect(of()).toContain("标题不超过 15 字");
});

it("提醒写明约束和已经发生的越界", () => {
  const text = reminderText(["不写文件"], ["写入了文件：a.md"]);
  expect(text).toMatch(/^<system-reminder>\n[\s\S]*\n<\/system-reminder>$/);
  expect(text).toContain("- 不写文件");
  expect(text).toContain("已经违反约束：写入了文件：a.md");
  expect(reminderText(["不写文件"])).not.toContain("违反");
});

const step = (toolCallId: string, extra: object) =>
  ({
    type: "tool_call_update",
    sessionId: "s",
    toolCallId,
    ...extra,
  }) as unknown as SessionEvent;

it("用了未启用的能力就记下；只读命令、没做成的、已启用的不算", () => {
  let at = 0;
  let bot = botWith("sessions");
  const breaches = createBreaches({ botOf: () => bot, now: () => ++at });
  const see = (id: string, extra: object) =>
    breaches.observe("t", step(id, extra));
  const run = (command: string, status = "completed") => ({
    kind: "execute",
    rawInput: { command },
    status,
  });
  breaches.started("t");
  see("1", run("git status --short"));
  see("2", run("rm a.md", "failed"));
  see("3", { kind: "read", status: "completed" });
  expect(breaches.latest("t")).toEqual([]);
  // 先说要做什么，做成的那次更新不再带命令。
  see("4", { kind: "execute", rawInput: { command: "npm run build" } });
  see("4", { status: "completed" });
  see("5", { kind: "edit", title: "docs/a.md", status: "completed" });
  expect(breaches.latest("t")).toEqual([
    "运行了命令：npm run build",
    "写入了文件：docs/a.md",
  ]);
  // 下一轮重新算，以前的仍留着给用户看。
  breaches.started("t");
  expect(breaches.latest("t")).toEqual([]);
  expect(breaches.store.getState()).toHaveLength(2);
  bot = botWith("files", "commands");
  see("6", run("npm test"));
  see("7", { kind: "edit", title: "b.md", status: "completed" });
  expect(breaches.latest("t")).toEqual([]);
});

it("能力范围写明停用后的限制；工作流程随能力和验收要求变化", () => {
  const limitOf = (bot: Bot, name: string) =>
    abilitiesOf(bot).find((item) => item.name === name)?.limit;
  expect(limitOf(botWith(), "写入文件")).toContain("停用时");
  expect(softNote(botWith("files"))).toMatch(/^运行命令停用后.*不强制拦截/);
  expect(softNote(botWith("files", "commands"))).toBe("");
  expect(softNote(main)).toBe("");
  expect(limitOf(botWith("files"), "写入文件")).not.toContain("停用时");
  expect(limitOf(botWith(), "工作流")).toBeUndefined();
  expect(limitOf(botWith("works"), "工作流")).toBeDefined();
  // Supervisor 不直接写文件、跑命令，不列出来。
  expect(limitOf(main, "写入文件")).toBeUndefined();
  expect(limitOf(main, "Bot 管理")).toBeDefined();

  const stepsOf = (bot: Bot, needsAcceptance: boolean) =>
    workStepsOf(bot, { main: "Supervisor", needsAcceptance }).map(
      ({ name }) => name,
    );
  expect(stepsOf(main, true).at(-1)).toBe("验收");
  expect(stepsOf(main, false).at(-1)).toBe("完成");
  expect(stepsOf(botWith("works"), false)).toContain("安排执行");
  expect(stepsOf(botWith(), false)).toContain("独立完成");
});
