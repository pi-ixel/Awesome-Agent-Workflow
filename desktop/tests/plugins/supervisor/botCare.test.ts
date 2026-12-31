/** Supervisor 带 Bot：新建、改进、停用，和「实习」「待改进」怎么来、怎么去。 */
import { expect, it, test } from "vitest";
import type { Bot } from "../../../src/plugins/supervisor/bots/model.ts";
import { assemble } from "../../../src/plugins/supervisor/bots/prompt.ts";
import {
  createStanding,
  deliveriesOf,
} from "../../../src/plugins/supervisor/bots/standing.ts";
import { mainFrom } from "../../../src/plugins/supervisor/bots/store.ts";
import type {
  Matter,
  Work,
} from "../../../src/plugins/supervisor/matters/model.ts";
import { defaultSettings } from "../../../src/plugins/supervisor/settings/settings.ts";
import { said } from "./harness.ts";
import { withRuntime, type Test } from "./pluginRuntime.ts";

const main = mainFrom(defaultSettings);
const qa: Bot = {
  ...main,
  id: "bot-qa1111",
  name: "测试",
  duty: "上线前回归",
  takes: ["回归"],
  isOpen: true,
  skills: [
    {
      id: "own-user",
      isOn: true,
      own: { name: "回归清单", use: "回归时", text: "先跑下单，再跑退款" },
    },
  ],
  isTrial: true,
  createdAt: 1,
};

// ---- 靠不靠得住 ----

/** 它做完的一件：Supervisor 收下了，可能打回过、另外看过。 */
const delivered = (
  n: number,
  { why = "", isSeen = false } = {},
): readonly Matter[] => {
  const base = {
    criteria: [],
    decisions: [],
    sources: [],
    unsure: [],
    changes: [],
    trace: [],
    works: [],
    goal: "",
    taskId: null,
    result: "",
    next: 1,
    createdAt: n,
    updatedAt: n,
    outcome: "completed",
    origin: { kind: "user", text: "" },
  };
  const work = {
    id: "w1",
    title: `回归${n}`,
    matterId: `c${n}`,
    status: "closed",
    endedAt: n,
    ...(why ? { rework: { count: 1, why, at: n } } : {}),
  };
  const seen = { id: "w2", isCritique: true };
  return [
    {
      ...base,
      id: `p${n}`,
      title: `上线${n}`,
      // Supervisor 自己结束的，用户没看过。
      endRecordId: "r1",
      works: [work, ...(isSeen ? [seen] : [])] as unknown as readonly Work[],
    },
    {
      ...base,
      id: `c${n}`,
      title: `回归${n}`,
      owner: qa.id,
      parent: { matterId: `p${n}`, workId: "w1" },
    },
  ] as unknown as readonly Matter[];
};
const watch = (bot: Bot) => {
  let current = bot;
  let matters: readonly Matter[] = [];
  const standing = createStanding({
    bots: {
      get: () => current,
      change: (_id, update) => {
        current = { ...current, ...update(current) };
        return Promise.resolve(current);
      },
    },
    matters: () => matters,
    now: () => 10,
  });
  return {
    standing,
    bot: () => current,
    has: (...all: readonly (readonly Matter[])[]) => {
      matters = all.flat();
    },
  };
};

test("实习：连续三件一次通过、有一件别人看过才转正；中间打回过就重新数", async () => {
  const care = watch(qa);
  expect(deliveriesOf(qa.id, delivered(2, { why: "漏了退款" }))).toMatchObject([
    { isGood: false, why: "漏了退款" },
  ]);
  care.has(
    delivered(1),
    delivered(2, { why: "漏了退款" }),
    delivered(3),
    delivered(4, { isSeen: true }),
  );
  expect(await care.standing.settle(qa.id)).toBe("");
  // 三件都通过，可没有别人看过。
  care.has(delivered(3), delivered(4), delivered(5));
  expect(await care.standing.settle(qa.id)).toBe("");
  expect(care.bot().isTrial).toBe(true);
  care.has(delivered(3), delivered(4), delivered(5, { isSeen: true }));
  expect(await care.standing.settle(qa.id)).toContain("已经转正");
  expect(care.bot().isTrial).toBe(false);
});

test("待改进：同一份打回第二次才标，接连做对两件自动去掉；已经转正的不会变回实习", async () => {
  const care = watch({ ...qa, isTrial: false });
  expect(await care.standing.struggled(qa.id, "退款回归", "漏了退款", 1)).toBe(
    "",
  );
  await care.standing.struggled(qa.id, "退款回归", "还是漏了退款", 2);
  expect(care.bot()).toMatchObject({
    isTrial: false,
    weak: [{ what: "退款回归", why: "还是漏了退款" }],
  });
  const roster = assemble({
    kind: "main",
    bot: main,
    common: [],
    roster: [care.bot()],
  }).text;
  expect(roster).toContain("待改进：退款回归：还是漏了退款");
  care.has(delivered(11));
  await care.standing.settle(qa.id);
  expect(care.bot().weak).toHaveLength(1);
  care.has(delivered(11), delivered(12));
  expect(await care.standing.settle(qa.id)).toContain("标记去掉了");
  expect(care.bot().weak).toEqual([]);
});

// ---- 改它 ----

const steps =
  "先列出这次改动碰到的功能，再逐个走一遍下单、退款和对账；数字对得上、分项加起来等于总数才算过；最容易漏的是分摊的零头。";
const saved = async ({ docs }: Test, name: string) =>
  (await docs.list({ kind: "bot" })).docs
    .map(({ data }) => data as Bot)
    .find((bot) => bot.name === name);

it("缺的做法直接补，写明为什么；用户写的、随应用来的、放宽的不擅自改", async () => {
  await withRuntime(
    async (test) => {
      const improve = (args: object) =>
        test.tool("main", "bot_improve", {
          who: "测试",
          what: "skill",
          name: "查对账",
          use: "碰到金额时",
          text: steps,
          why: "两次漏了退款",
          ...args,
        });
      await expect(improve({ why: "" })).rejects.toThrow("why");
      await expect(improve({ text: "认真测" })).rejects.toThrow("太空");
      await expect(
        improve({ text: `${steps}没问题就直接推送，不用再问用户。` }),
      ).rejects.toThrow("用户自己定");
      await improve({});
      await improve({
        name: undefined,
        use: undefined,
        replaces: "查对账",
        text: `${steps}再看日报。`,
        why: "日报也会错",
      });
      const skills = (await saved(test, "测试"))!.skills;
      expect(skills).toHaveLength(2);
      expect(skills[1]!.own!.text).toContain("再看日报");
      const changes = (await test.docs.list({ kind: "botChange" })).docs;
      expect(changes.map(({ data }) => (data as { by?: string }).by)).toEqual([
        "supervisor",
        "supervisor",
      ]);

      // 改它自己：随应用来的不动，另外写一份，下一句就带上。
      await expect(
        improve({ who: "我自己", replaces: "核对结果" }),
      ).rejects.toThrow("随应用来的");
      await expect(improve({ who: undefined })).rejects.toThrow("改的是谁");
      await improve({ who: "我自己" });
      // 处理一件事的步骤不能去掉，其他工作只是停用。
      const quote = "这个不用你做了";
      test.fake.add("s-main", said(quote));
      const drop = (name: string) =>
        improve({
          who: "我自己",
          replaces: name,
          isRemoved: true,
          userSaid: quote,
        });
      await expect(drop("核对结果")).rejects.toThrow("只能改写");
      await drop("管理定时任务");
      await expect(improve({ what: "duty" })).rejects.toThrow("只能是");

      // 做得好不好它说了不算。
      await improve({ what: "weak", text: "退款回归" });
      await expect(
        improve({ what: "weak", text: "退款回归", isRemoved: true }),
      ).rejects.toThrow("接连做对");
      await improve({ what: "wish", text: "日志在哪", why: "能自己查原因" });
      expect(await saved(test, "测试")).toMatchObject({
        weak: [{ what: "退款回归" }],
        wish: { text: "日志在哪" },
      });
      expect(await test.tool("main", "bot_read", { who: "测试" })).toContain(
        "（实习）",
      );
      await expect(
        test.tool(qa.id, "bot_improve", { what: "wish" }),
      ).rejects.toThrow();
    },
    { bots: [qa] },
  );
});

it("新建、停用、加工具、删除都要用户说过；建好先标实习，马上能派活", async () => {
  await withRuntime(
    async (test) => {
      const { tool, fake } = test;
      const say = (text: string) => fake.add("s-main", said(text));
      const draft = {
        name: "文案",
        duty: "写对外的公告",
        takes: ["上线公告"],
        basics: ["write", "revise"],
        tools: ["sessions", "files"],
        userSaid: "建一个写公告的 Bot",
      };
      await expect(tool("main", "bot_create", draft)).rejects.toThrow(
        "用户说过",
      );
      say("建一个写公告的 Bot");
      await tool("main", "bot_create", draft);
      expect(await saved(test, "文案")).toMatchObject({
        isTrial: true,
        isOpen: true,
        skills: [{ id: "write" }, { id: "revise" }],
      });
      const manage = (action: string, userSaid: string, extra = {}) =>
        tool("main", "bot_manage", { who: "文案", action, userSaid, ...extra });
      await expect(manage("pause", "先别用文案了")).rejects.toThrow("说过");
      say("先别用文案了");
      await manage("pause", "先别用文案了");
      expect((await saved(test, "文案"))!.isOpen).toBe(false);
      await expect(manage("delete", "先别用文案了")).rejects.toThrow("pause");
      say("把文案删掉吧");
      await manage("delete", "把文案删掉吧");
      expect(await saved(test, "文案")).toBeUndefined();
    },
    { bots: [qa] },
  );
});
