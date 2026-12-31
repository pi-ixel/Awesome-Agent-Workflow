import { afterEach, expect, test } from "vitest";
import type { SessionRecordsHost } from "../../../src/plugins/host/types.ts";
import { needsUser } from "../../../src/plugins/supervisor/matters/asks.ts";
import {
  projectOf,
  statusOf,
  statusText,
  unowned,
} from "../../../src/plugins/supervisor/matters/model.ts";
import {
  api,
  createHarness,
  ended,
  oldSession,
  quoting,
  ran,
  said,
  settle,
  web,
  type Harness,
  type HarnessOptions,
} from "./harness.ts";

const opened: Harness[] = [];
const setup = async (options?: HarnessOptions) => {
  const sv = await createHarness(options);
  opened.push(sv);
  return sv;
};
afterEach(() => opened.splice(0).forEach((sv) => sv.dispose()));

const check = (criterion: string, evidence: object, note = "做到了") => ({
  checks: [{ criterion, met: true, note, evidence }],
});
const passed = "3 passed (3)";

/** 开始了，会话跑过测试并停下。 */
const tested = async (options?: HarnessOptions) => {
  const sv = await setup(options);
  await sv.begin();
  sv.reply("s-1", "做完了，测试通过", ran("npm test", passed));
  await settle();
  return sv;
};
const proveAll = async (sv: Harness) => {
  await sv.tool("matter_check", {
    id: sv.matter().id,
    ...check("c1", { kind: "command", quote: passed }),
  });
  await sv.tool("matter_check", {
    id: sv.matter().id,
    ...check("c2", { kind: "command", quote: passed }),
  });
};

// ---- 记下和开始 ----

test("记下之后只等用户确认，不开会话；商量过的内容带进事项自己的对话", async () => {
  const sv = await setup();
  const matter = await sv.plan({
    decisions: [{ text: "不与优惠券叠加", basis: "用户说的" }],
  });
  await settle();
  expect(matter.waiting?.kind).toBe("start");
  expect(matter.criteria.map(({ id }) => id)).toEqual(["c1", "c2"]);
  expect(sv.opened).toEqual([]);
  expect(sv.ensured).toEqual([[matter.id, "满减", "做个满减"]]);
});

test("目标、标准、交代、项目缺一样都不记，同一件事不记两遍", async () => {
  const sv = await setup();
  await expect(sv.plan({ criteria: [] })).rejects.toThrow("都要写");
  await expect(
    sv.plan({ works: [{ title: "写", task: "写", project: "没有的" }] }),
  ).rejects.toThrow("哪个项目");
  await expect(
    sv.plan({
      works: [{ title: "写", task: "写", project: "web", after: ["7"] }],
    }),
  ).rejects.toThrow("没有的一项");
  await sv.plan();
  await expect(sv.plan()).rejects.toThrow("已经有这件事了");
});

test("开始要有用户在记下之后说的原话，之前说的和编的都不算", async () => {
  const sv = await setup();
  sv.say("可以，开始吧");
  await settle();
  const { id } = await sv.plan();
  await expect(sv.tool("matter_start", { id })).rejects.toThrow("用户同意");
  await expect(
    sv.tool("matter_start", { id, userSaid: "都按你说的办" }),
  ).rejects.toThrow("没有说过");
  sv.fake.items.set("main-session", [
    said("可以，开始吧", undefined, Date.now() - 60_000),
  ]);
  await expect(
    sv.tool("matter_start", { id, userSaid: "可以，开始吧" }),
  ).rejects.toThrow("还没听过你的安排");
  sv.say("可以，开始吧");
  await sv.tool("matter_start", { id, userSaid: "可以，开始吧" });
  await settle();
  expect(statusOf(sv.matter())).toBe("active");
  expect(sv.matter().approved?.basis).toContain("可以，开始吧");
  expect(sv.opened).toHaveLength(1);
});

test("听完方案说了开始，才记下来的事直接开始，不用再说一遍", async () => {
  const sv = await setup();
  sv.reply("main-session", "这样做：满 300 减 50，在 web 新开一个会话。做吗？");
  sv.say("就按这个做，开始吧");
  await settle();
  const { id } = await sv.plan();
  const start = { id, userSaid: "就按这个做，开始吧" };
  // 会话停下叫它来看的那一轮，不是用户在回应。
  await expect(
    sv.runTool("matter_start", start, {
      ...sv.callerIn(),
      turn: { kind: "work", text: "" },
      isUnattended: true,
    }),
  ).rejects.toThrow("还没听过你的安排");
  await sv.tool("matter_start", start);
  expect(sv.matter().approved?.basis).toContain("就按这个做，开始吧");
});

test("标准写成一组 { text } 也认；缺哪一项说清楚", async () => {
  const sv = await setup();
  await expect(sv.plan({ criteria: [], goal: "" })).rejects.toThrow(
    "缺 goal、criteria",
  );
  const matter = await sv.plan({ criteria: [{ text: "满 300 减 50" }] });
  expect(matter.criteria.map(({ text }) => text)).toEqual(["满 300 减 50"]);
});

test("漏写了会话标题的自己取一个：只有一项用这件事的名字，有几项取交代的第一句，不带路径", async () => {
  const one = await setup();
  const task = "在 web（D:/work/web）里加满减，会员折后再减";
  const only = await one.plan({ works: [{ task, project: web }] });
  expect(only.works.map(({ title }) => title)).toEqual([only.title]);
  const two = await setup();
  const matter = await two.plan({
    criteria: ["满 300 减 50"],
    works: [
      { task, project: web, criteria: ["1"] },
      { task: "写说明", project: web, criteria: ["1"] },
    ],
  });
  expect(matter.works.map(({ title }) => title)).toEqual([
    "在 web里加满减",
    "写说明",
  ]);
});

test("用别的插件替用户发的话不能当成用户的同意", async () => {
  const sv = await setup();
  const { id } = await sv.plan();
  sv.add(
    "main-session",
    said("可以，开始吧", {
      visible: "可以，开始吧",
      source: "supervisor",
    } as never),
  );
  await expect(
    sv.tool("matter_start", { id, userSaid: "可以，开始吧" }),
  ).rejects.toThrow("没有说过");
});

test("接着用、分出旧会话只能用在它自己的项目里", async () => {
  const sv = await setup({ sessions: [oldSession("old")] });
  const work = (extra: object) => ({
    works: [{ title: "写", task: "写", sessionId: "old", ...extra }],
  });
  await expect(
    sv.plan(work({ project: "api", how: "continue" })),
  ).rejects.toThrow("不能用来做");
  sv.forkSupport.agent = true;
  await expect(sv.plan(work({ project: "web", how: "fork" }))).rejects.toThrow(
    "在 reason 写清为什么用它",
  );
  const matter = await sv.plan(
    work({ project: "web", how: "fork", reason: "规则是它定的" }),
  );
  expect(matter.works[0]!.from?.sessionId).toBe("old");
});

test("会在用户自己的会话里说话的，提醒它告诉用户", async () => {
  const sv = await setup({ sessions: [oldSession("old")] });
  const told = await sv.tool("matter_open", {
    title: "满减",
    goal: "满 300 减 50",
    criteria: ["折后满 300 减 50"],
    request: "做个满减",
    works: [
      {
        title: "写",
        task: "写",
        project: "web",
        how: "continue",
        sessionId: "old",
        reason: "规则是它定的",
      },
    ],
  });
  expect(told).toContain("会接着用用户的会话「旧会话 old」");
});

// ---- 改要求 ----

test("开始之后改标准要有用户原话；没变的标准保留核对结果，改了的重新核对", async () => {
  const sv = await tested();
  await proveAll(sv);
  const { id } = sv.matter();
  const criteria = [
    { id: "c1", text: "会员满 300 减 50，普通用户原价" },
    { id: "c2", text: "测试全部通过" },
  ];
  await expect(sv.tool("matter_update", { id, criteria })).rejects.toThrow(
    "用户说过",
  );
  // 用户是在执行会话里说的。
  sv.add("s-1", said("满减只给会员"));
  const output = await sv.tool("matter_update", {
    id,
    criteria,
    userSaid: "满减只给会员",
  });
  const matter = sv.matter();
  expect(matter.criteria.map(({ state }) => state)).toEqual(["open", "met"]);
  expect(matter.changes[0]!.basis).toContain("会话「写满减」");
  expect(output).toContain("work_say");
});

test("开始前改了内容，之前说的同意作废", async () => {
  const sv = await setup();
  const { id } = await sv.plan();
  sv.say("可以，开始吧");
  await settle();
  await sv.tool("matter_update", { id, goal: "满 200 减 30" });
  await expect(
    sv.tool("matter_start", { id, userSaid: "可以，开始吧" }),
  ).rejects.toThrow("要求又改过");
});

test("他同意时又加了一条：写明是照他哪句话改的，就能直接开始", async () => {
  const sv = await setup();
  const { id } = await sv.plan();
  sv.reply("main-session", "这样做：满 300 减 50。做吗？");
  sv.say("可以开始。再加一条：README 写上怎么用券");
  await settle();
  const start = () => sv.tool("matter_start", { id, userSaid: "可以开始" });
  const criteria = [{ text: "README 写了怎么用券" }];
  expect(await sv.tool("matter_update", { id, criteria })).toContain(
    "原话填进 userSaid",
  );
  await expect(start()).rejects.toThrow("要求又改过");
  await expect(
    sv.tool("matter_update", { id, userSaid: "文档也写上" }),
  ).rejects.toThrow("没有说过");
  await sv.tool("matter_update", {
    id,
    userSaid: "再加一条：README 写上怎么用券",
  });
  await start();
  expect(sv.matter().approved?.basis).toContain("可以开始");
  expect(sv.matter().changes[0]!.basis).toContain("README 写上怎么用券");
});

test("改标准只写要改的几条，别的不动；去掉的要点名，编号不再用", async () => {
  const sv = await setup();
  const { id } = await sv.plan();
  const listed = () => sv.matter().criteria.map((item) => [item.id, item.text]);
  const output = await sv.tool("matter_update", {
    id,
    criteria: [
      { text: "README 写了怎么用券" },
      { id: "c1", text: "折后满 200 减 30" },
    ],
    // 只写要改的那一栏；新标准写第几条，等谁写编号。
    works: [
      { id: "w1", title: "算价", criteria: ["c1", "c2"] },
      {
        title: "文档",
        task: "写",
        project: "api",
        criteria: ["1"],
        after: ["w1"],
      },
    ],
  });
  expect(listed()).toEqual([
    ["c1", "折后满 200 减 30"],
    ["c2", "测试全部通过"],
    ["c3", "README 写了怎么用券"],
  ]);
  expect(output).toContain("c3 README 写了怎么用券");
  expect(sv.matter().works).toMatchObject([
    { id: "w1", title: "算价", task: "实现满减", criteria: ["c1", "c2"] },
    { id: "w2", title: "文档", criteria: ["c3"], after: ["w1"] },
  ]);
  const works = (args: object) => sv.tool("matter_update", { id, ...args });
  await expect(works({ works: [{ id: "w9", task: "写" }] })).rejects.toThrow(
    "没有这几项：w9",
  );
  await expect(works({ works: [{ id: "w1", after: ["w2"] }] })).rejects.toThrow(
    "互相等着",
  );
  await expect(works({ dropWorks: ["w1", "w2"] })).rejects.toThrow(
    "至少留一项",
  );
  await works({ works: [{ title: "补测试", task: "补", project: "web" }] });
  await works({
    dropWorks: ["w1"],
    works: [{ id: "w2", criteria: ["c1", "c2", "c3"] }],
  });
  expect(sv.matter().works).toMatchObject([
    { id: "w2", after: [] },
    { id: "w3" },
  ]);
  // 加了标准却没说归谁：当场提醒，开始时挡住。
  expect(await works({ criteria: [{ text: "上线说明写了" }] })).toContain(
    "c4 上线说明写了。开始之前",
  );
  sv.say("可以，开始吧");
  await expect(
    sv.tool("matter_start", { id, userSaid: "可以，开始吧" }),
  ).rejects.toThrow("由谁负责：c4");
  await sv.tool("matter_update", { id, dropCriteria: ["c4"] });
  await expect(
    sv.tool("matter_update", { id, dropCriteria: ["c9"] }),
  ).rejects.toThrow("没有这几条：c9");
  await sv.tool("matter_update", { id, dropCriteria: ["c3"] });
  await sv.tool("matter_update", { id, criteria: [{ text: "接口文档写了" }] });
  expect(listed().map(([key]) => key)).toEqual(["c1", "c2", "c5"]);
  await expect(
    sv.tool("matter_update", { id, dropCriteria: ["c1", "c2", "c5"] }),
  ).rejects.toThrow("至少留一条");
});

test("换了人做：等着原来那项的改成等接手的，不会提前开始", async () => {
  const sv = await setup();
  const work = (title: string, extra: object) => ({
    title,
    task: title,
    project: "web",
    ...extra,
  });
  const { id } = await sv.plan({
    works: [
      work("写满减", { criteria: ["1"] }),
      work("写公告", { criteria: ["2"], after: ["1"] }),
    ],
  });
  const after = () =>
    sv.matter().works.map((item) => [item.id, ...item.after].join(" 等 "));
  await sv.tool("matter_update", {
    id,
    works: [work("两边都写满减", { criteria: ["c1"] })],
  });
  await sv.tool("matter_update", { id, dropWorks: ["w1"] });
  expect(after()).toEqual(["w2 等 w3", "w3"]);
  // 没有人接手的，就不用等了。
  await sv.tool("matter_update", {
    id,
    dropWorks: ["w3"],
    works: [{ id: "w2", criteria: ["c1", "c2"] }],
  });
  expect(after()).toEqual(["w2"]);
});

test("同意的同时改了要求，照他的话改完直接开始；没说过的话不能当依据", async () => {
  const sv = await setup();
  const { id } = await sv.plan();
  sv.reply("main-session", "满 300 减 50，做吗？");
  await settle();
  sv.say("改成满 200 减 30，然后开始吧");
  await settle();
  const change = (userSaid: string) =>
    sv.tool("matter_update", { id, goal: "满 200 减 30", userSaid });
  await expect(change("满 100 减 10")).rejects.toThrow("没有说过");
  await change("改成满 200 减 30");
  await sv.tool("matter_start", {
    id,
    userSaid: "改成满 200 减 30，然后开始吧",
  });
  expect(statusOf(sv.matter())).toBe("active");
});

test("重启后会话没开着，用户在里面说过的话仍然算数", async () => {
  const first = await setup();
  const { id } = await first.begin();
  first.add("s-1", said("满减只给会员"));
  first.reply("s-1", "好，只给会员");
  await settle();
  first.fake.shutDown();
  const sv = await setup({ docs: first.docs, fake: first.fake });
  const change = (userSaid: string) =>
    sv.tool("matter_update", { id, goal: "会员满 300 减 50", userSaid });
  await expect(change("满减给所有人")).rejects.toThrow("没有说过");
  await change("满减只给会员");
  expect(sv.matter().goal).toBe("会员满 300 减 50");
});

// ---- 核对 ----

test("命令输出里真的有才算做到；没有、没成功、开始之前跑的都不算", async () => {
  const sv = await tested();
  const { id } = sv.matter();
  const verify = (quote: string, extra: object = {}) =>
    sv.tool("matter_check", {
      id,
      ...check("c2", { kind: "command", quote, ...extra }),
    });
  expect(await verify("12 passed (12)")).toContain("没有这段话");
  sv.add("s-1", ran("npm test", "1 failed (3)", 1));
  expect(await verify("1 failed (3)")).toContain("退出码 1");
  expect(sv.matter().criteria[1]!.state).toBe("open");
  // 本来就要它失败的可以。
  await verify("1 failed (3)", { isFailureExpected: true });
  expect(sv.matter().criteria[1]!.state).toBe("met");

  const early = await setup();
  await early.begin();
  early.add("s-1", ran("npm test", passed, 0, Date.now() - 60_000));
  expect(
    await early.tool("matter_check", {
      id: early.matter().id,
      ...check("c2", { kind: "command", quote: passed }),
    }),
  ).toContain("没有这段话");
});

test("会话自己说做完了不算数，不能凭它结束", async () => {
  const sv = await tested();
  const { id } = sv.matter();
  for (const criterion of ["c1", "c2"])
    await sv.tool("matter_check", {
      id,
      ...check(criterion, { kind: "reply", quote: "做完了，测试通过" }),
    });
  expect(sv.matter().criteria.every(({ state }) => state === "met")).toBe(true);
  await expect(
    sv.tool("matter_end", { id, result: "满减上线" }),
  ).rejects.toThrow("没有能检验的证据");
  expect(statusOf(sv.matter())).toBe("active");
});

test("文件证据要在文件里；测试文件写了什么不说明它通过了", async () => {
  const sv = await tested({
    files: {
      [`${web}/src/discount.ts`]: "if (total >= 300) return total - 50;",
      [`${web}/tests/discount.test.ts`]: "expect(pay(300)).toBe(250)",
    },
  });
  const verify = (path: string, quote: string) =>
    sv.tool("matter_check", {
      id: sv.matter().id,
      ...check("c1", { kind: "file", path, quote }),
    });
  expect(await verify("src/discount.ts", "total - 80")).toContain("没有这段话");
  expect(
    await verify("tests/discount.test.ts", "expect(pay(300)).toBe(250)"),
  ).toContain("是测试");
  expect(await verify("src/discount.ts", "return total - 50")).toContain("1/2");
});

test("验证之后同一个项目又改过文件，要重新验证才能结束；别的项目改了不影响", async () => {
  const edits: Record<string, readonly string[]> = {};
  const records: Pick<SessionRecordsHost, "findQuote" | "toolCalls"> = {
    findQuote: () => Promise.resolve([]),
    toolCalls: ({ scope }) =>
      Promise.resolve({
        calls: (edits[/#(.+)"\]$/.exec(scope)?.[1] ?? ""] ?? []).map(
          (path) => ({
            turn: 1,
            kind: "edit",
            title: "改文件",
            status: "completed",
            files: [path],
          }),
        ),
        total: 0,
      } as never),
  };
  const sv = await tested({ records });
  await proveAll(sv);
  const { id } = sv.matter();
  edits["s-1"] = ["src/discount.ts"];
  await expect(sv.tool("matter_end", { id, result: "好了" })).rejects.toThrow(
    "src/discount.ts",
  );
  delete edits["s-1"];
  await sv.tool("work_add", {
    matterId: id,
    works: [{ title: "写接口", task: "写接口", project: "api" }],
  });
  await settle();
  sv.reply("s-2", "写完了");
  await settle();
  edits["s-2"] = ["src/route.ts"];
  await sv.tool("matter_end", { id, result: "满减上线" });
  expect(sv.matter()).toMatchObject({
    outcome: "completed",
    result: "满减上线",
  });
});

test("Supervisor 自己跑的验证算证据；它查到的会话记录、自己打印的不算", async () => {
  const sv = await tested();
  const own = (item: object) =>
    sv.add("main-session", { ...ran("", ""), ...item });
  const verify = (quote: string) =>
    sv.tool("matter_check", {
      id: sv.matter().id,
      ...check("c1", { kind: "command", quote }),
    });
  own({
    title: "work_evidence",
    toolKind: "other",
    rawOutput: "它说 9 passed",
  });
  expect(await verify("它说 9 passed")).toContain("没有这段话");
  own({
    title: "echo",
    toolKind: "execute",
    rawInput: { command: "echo '9 passed'" },
    rawOutput: "9 passed",
  });
  expect(await verify("9 passed")).toContain("由命令原样打印的");
  const run = { toolKind: "execute", rawInput: { command: "npm test" } };
  own({ ...run, title: "npm test", rawOutput: "8 passed\n[exit_code: 1]" });
  expect(await verify("8 passed")).toContain("退出码 1");
  own({ ...run, title: "npm test", rawOutput: "9 passed\n[exit_code: 0]" });
  expect(await verify("9 passed")).toContain("1/2");
  expect(sv.matter().criteria[0]!.evidence?.from).toContain(
    "Supervisor 自己跑的",
  );
});

test("Supervisor 自己在一个项目里跑的验证，别的项目后来改了文件不影响", async () => {
  let edited = "";
  const sv = await tested({
    records: {
      findQuote: () => Promise.resolve([]),
      toolCalls: ({ scope }) =>
        Promise.resolve({
          calls: scope.includes(edited)
            ? [{ turn: 2, kind: "edit", title: "改", files: ["src/a.ts"] }]
            : [],
          total: 0,
        } as never),
    },
  });
  edited = "没有改";
  await sv.tool("work_add", {
    matterId: sv.matter().id,
    works: [{ title: "写接口", task: "写接口", project: "api" }],
  });
  await settle();
  sv.reply("s-2", "写完了");
  await settle();
  const verify = async (rawInput: object, quote: string) => {
    sv.add("main-session", {
      ...ran("npm test", quote),
      toolKind: "execute",
      rawInput,
    } as never);
    return sv.tool("matter_check", {
      id: sv.matter().id,
      ...check("c1", { kind: "command", quote }),
    });
  };
  edited = "s-2";
  // 各 Agent 写目录的地方不同，有的写在命令里。
  const inWeb = [
    { command: "npm test", workdir: web },
    { command: "cd /d/work/web && npm test" },
    { command: "npm test", cwd: "D:\\work\\web\\" },
  ];
  for (const [index, input] of inWeb.entries())
    expect(await verify(input, `1${index} passed`)).toContain("1/2");
  const elsewhere = [
    { command: "npm test", workdir: api },
    { command: "npm test", workdir: `${web}-admin` },
    { command: "npm test" },
  ];
  for (const [index, input] of elsewhere.entries())
    expect(await verify(input, `2${index} passed`)).toContain("又改过");
});

test("引的输出在好几次运行里都有：过时的当场说，重新跑过就取新的那次", async () => {
  let editedAt = 0;
  const sv = await tested({
    records: {
      findQuote: () => Promise.resolve([]),
      toolCalls: ({ from }) =>
        Promise.resolve({
          calls:
            editedAt >= Date.parse(from!)
              ? [{ turn: 2, kind: "edit", title: "改", files: ["src/a.ts"] }]
              : [],
          total: 0,
        } as never),
    },
  });
  editedAt = Date.now() + 1_000;
  const { id } = sv.matter();
  const verify = (criterion: string) =>
    sv.tool("matter_check", {
      id,
      ...check(criterion, { kind: "command", quote: passed }),
    });
  expect(await verify("c1")).toContain("又改过 src/a.ts");
  expect(sv.matter().criteria[0]!.state).toBe("open");
  sv.add("main-session", {
    ...ran("npm test", passed, 0, editedAt + 1_000),
    toolKind: "execute",
  } as never);
  await verify("c1");
  expect(await verify("c2")).toContain("可以用 matter_end 结束");
  await sv.tool("matter_end", { id, result: "满减上线" });
  expect(sv.matter().outcome).toBe("completed");
});

test("核对期间标准被改过，那次核对不算", async () => {
  const sv = await tested({
    records: {
      findQuote: async () => {
        await sv.actions.changeTerms(
          sv.matter().id,
          { criteria: [{ id: "c1", text: "新的标准" }] },
          "user",
          "改了",
        );
        return [];
      },
      toolCalls: () => Promise.resolve({ calls: [], total: 0 } as never),
    },
  });
  await sv.tool("matter_check", {
    id: sv.matter().id,
    checks: [
      { criterion: "c1", met: false, note: "没做到" },
      {
        criterion: "c2",
        met: true,
        evidence: { kind: "command", quote: "没有的输出" },
      },
    ],
  });
  expect(sv.matter().criteria).toMatchObject([
    { text: "新的标准", state: "open" },
  ]);
});

// ---- 问用户和结束 ----

test("没核对完不能请用户验收，也要写清做成了什么；通过后留作结果", async () => {
  const sv = await tested();
  const { id } = sv.matter();
  const ask = (extra: object = {}) =>
    sv.tool("matter_ask", {
      id,
      kind: "review",
      text: "看一下弹窗的样子可以吗？",
      ...extra,
    });
  await expect(ask()).rejects.toThrow("result");
  await expect(ask({ result: "满减上线" })).rejects.toThrow("还没核对完");
  await proveAll(sv);
  // 都有证据的不用问他。
  await expect(ask({ result: "满减上线" })).rejects.toThrow("matter_end");
  await sv.tool("matter_check", {
    id,
    checks: [{ criterion: "c1", met: false, note: "看弹窗好不好看" }],
  });
  await ask({ result: "满减上线" });
  expect(sv.matter().waiting).toMatchObject({ kind: "review" });
  await sv.actions.finish(id, "completed", "", "user");
  expect(sv.matter()).toMatchObject({
    outcome: "completed",
    result: "满减上线",
  });
});

test("结果要由用户验收的，证据齐了也只是问他；不要的自己结束", async () => {
  const strict = await tested({ needsAcceptance: true });
  await proveAll(strict);
  await strict.tool("matter_end", {
    id: strict.matter().id,
    result: "满减上线",
    ask: "web 的[[满减]]做好了，你看一眼，行吗？",
  });
  expect(strict.matter().waiting).toMatchObject({
    kind: "review",
    text: "web 的[[满减]]做好了，你看一眼，行吗？",
    result: "满减上线",
  });
  expect(statusOf(strict.matter())).toBe("waiting");

  const routine = await tested();
  await proveAll(routine);
  await routine.tool("matter_end", {
    id: routine.matter().id,
    result: "满减上线",
  });
  expect(statusOf(routine.matter())).toBe("ended");
});

test("请用户验收要写清问句；汇报支持结构化改动清单、备选方案与留意事项，超长倾倒才退回", async () => {
  const sv = await tested({ needsAcceptance: true });
  await proveAll(sv);
  const end = (extra: object) =>
    sv.tool("matter_end", {
      id: sv.matter().id,
      result: "满减上线\n- 改动还没提交",
      ...extra,
    });
  await expect(end({})).rejects.toThrow("在 ask 里写");
  await expect(end({ ask: `${"满减".repeat(650)}？` })).rejects.toThrow(
    "汇报正文过长",
  );
  expect(sv.matter().waiting).toBeUndefined();
  await end({
    ask: "web 的[[满减]]核心改动已全部核实，详见下方改动清单。\n你看一眼，没问题我就收尾，行吗？",
    deliverables: [
      {
        target: "src/checkout/promo.ts",
        detail: "实现满 300 减 50 与优惠券叠加计算",
      },
    ],
    attention: "改动暂未提交到远端，请先本地体验下单页。",
  });
  expect(sv.matter().waiting).toMatchObject({
    result: "满减上线\n- 改动还没提交",
    deliverables: [
      {
        target: "src/checkout/promo.ts",
        detail: "实现满 300 减 50 与优惠券叠加计算",
      },
    ],
    attention: "改动暂未提交到远端，请先本地体验下单页。",
  });

  // 说完结论没问出口的，替它补上那一句，不用再交一次。
  const plain = await tested({ needsAcceptance: true });
  await proveAll(plain);
  await plain.tool("matter_end", {
    id: plain.matter().id,
    result: "满减上线",
    ask: "满减做好了。",
  });
  expect(plain.matter().waiting?.text).toBe(
    "满减做好了。\n你看一眼，没问题我就收尾，行吗？",
  );

  // 待决策支持携带备选方案对比。
  const decide = await tested();
  await decide.tool("matter_ask", {
    id: decide.matter().id,
    kind: "question",
    text: "结算面板有两种做法，等你拍板：",
    options: [
      { label: "DOM 浮层", detail: "字更清晰、5 分钟做完", recommended: true },
      { label: "Canvas 自绘", detail: "画风统一但维护重" },
    ],
  });
  expect(decide.matter().waiting?.options).toEqual([
    { label: "DOM 浮层", detail: "字更清晰、5 分钟做完", recommended: true },
    { label: "Canvas 自绘", detail: "画风统一但维护重" },
  ]);
});

test("请用户验收，他说可以了就通过：账本里记成直接通过", async () => {
  const sv = await tested({ needsAcceptance: true });
  await proveAll(sv);
  const { id } = sv.matter();
  await sv.runTool(
    "matter_end",
    { id, result: "满减上线", ask: "满减做好了，行吗？" },
    sv.callerIn(id),
    "r1",
  );
  expect(sv.matter().waiting).toMatchObject({ kind: "review", recordId: "r1" });
  // 他一说话就算回应了，说的是什么要等 Supervisor 看过才知道。
  sv.say("可以了", id);
  await sv.actions.answered(id, "可以了");
  await sv.tool(
    "matter_end",
    { id, result: "满减上线", userSaid: "可以了" },
    id,
  );
  expect(sv.matter().outcome).toBe("completed");
  expect(sv.handled).toEqual([
    ["r1", "followed", "可以了"],
    ["r1", "accepted", "可以了"],
  ]);
});

test("把开始时那句同意当成通过填进来：每条都有证据就当没填，照常请他看", async () => {
  const sv = await tested({ needsAcceptance: true });
  await proveAll(sv);
  const { id } = sv.matter();
  const end = { id, result: "满减上线", userSaid: "可以，开始吧" };
  await expect(sv.tool("matter_end", end)).rejects.toThrow("用户验收");
  await sv.tool("matter_end", { ...end, ask: "满减做好了，行吗？" });
  expect(sv.matter().waiting?.kind).toBe("review");
  expect(sv.matter().outcome).toBeUndefined();
});

test("他说可以收尾了：只记一条会提醒还没结束，不能拿这句话去开别的事", async () => {
  const sv = await tested({ needsAcceptance: true });
  await proveAll(sv);
  const { id } = sv.matter();
  await sv.tool("matter_end", {
    id,
    result: "满减上线",
    ask: "满减做好了，行吗？",
  });
  const accepted = "看过了，没问题，可以收尾了";
  sv.say(accepted, id);
  expect(
    await sv.tool(
      "matter_update",
      {
        id,
        addDecisions: [{ text: "验收通过", basis: accepted }],
        userSaid: accepted,
      },
      id,
    ),
  ).toContain("还没有结束");

  const commit = {
    title: "提交满减的改动",
    goal: "改动提交入库",
    criteria: ["有一个新提交"],
    request: accepted,
    works: [{ title: "提交", task: "提交改动", project: "web" }],
  };
  await expect(sv.tool("matter_open", commit, id)).rejects.toThrow(
    "先不记别的",
  );
  await sv.tool(
    "matter_end",
    { id, result: "满减上线", userSaid: accepted },
    id,
  );
  expect(sv.matter(id).outcome).toBe("completed");

  // 了结之后能记，但这句话不是同意开始。
  await sv.tool("matter_open", commit, id);
  const next = sv.matters.store
    .getState()
    .items.find(({ title }) => title === commit.title)!;
  await expect(
    sv.tool("matter_start", { id: next.id, userSaid: accepted }, id),
  ).rejects.toThrow("不是同意开始");
  expect(sv.matter(next.id).approved).toBeUndefined();
});

test("用户看到结果之前说的话不能当成通过", async () => {
  const sv = await setup();
  await sv.begin();
  const { id } = sv.matter();
  sv.say("这样可以了");
  await settle();
  sv.reply("s-1", "做完了", ran("npm test", passed));
  await settle();
  const end = { id, result: "满减上线", userSaid: "这样可以了" };
  await expect(sv.tool("matter_end", end)).rejects.toThrow("没有说过");
  sv.say("这样可以了");
  await sv.tool("matter_end", end);
  expect(sv.matter().outcome).toBe("completed");
});

test("还有会话在做时不能结束；用户说不做了要有原话", async () => {
  const sv = await setup();
  await sv.begin();
  const { id } = sv.matter();
  await expect(sv.tool("matter_end", { id, result: "好" })).rejects.toThrow(
    "没停下",
  );
  await expect(
    sv.tool("matter_end", { id, outcome: "dropped", result: "不做了" }),
  ).rejects.toThrow("用户说过");
  sv.say("这个先不做了");
  await sv.tool("matter_end", {
    id,
    outcome: "dropped",
    result: "先不做",
    userSaid: "这个先不做了",
  });
  expect(sv.matter()).toMatchObject({ outcome: "dropped" });
  expect(sv.cancelled).toEqual(["s-1"]);
});

/** 问了券不叠加行不行，用户依次说了这些话。 */
async function askedAbout(...said: readonly string[]) {
  const sv = await tested();
  const { id } = sv.matter();
  await sv.runTool(
    "matter_ask",
    { id, text: "券打算不能叠加，行吗？" },
    sv.callerIn(id),
    "r1",
  );
  expect(sv.matter().waiting).toMatchObject({
    kind: "question",
    text: "券打算不能叠加，行吗？",
  });
  for (const words of said) await sv.actions.answered(id, words);
  expect(sv.matter().waiting).toBeUndefined();
  return sv;
}

test("账本里记下用户怎么回的：只说了一句行的算照它的办，别的留下原话", async () => {
  for (const said of ["行", "可以，就这么办"])
    expect((await askedAbout(said)).handled).toEqual([
      ["r1", "followed", said],
    ]);
  for (const said of ["可以叠加，但最多两张", "好像不对", "行吗？"])
    expect((await askedAbout(said)).handled).toEqual([["r1", "replied", said]]);
});

test("问过用户的不用他定了，能自己撤下；等开始、等授权的撤不了", async () => {
  const sv = await tested();
  const { id } = sv.matter();
  await sv.actions.wait(id, { kind: "question", text: "先放行修改" });
  expect(await sv.tool("matter_update", { id, isSettled: true }, id)).toContain(
    "已经撤下",
  );
  expect(sv.matter().waiting).toBeUndefined();
  expect(sv.matter().isUnseen).toBeUndefined();
  await sv.actions.wait(id, { kind: "session", text: "在等你授权" });
  expect(await sv.tool("matter_update", { id, isSettled: true }, id)).toBe(
    "没有要改的。",
  );
  expect(sv.matter().waiting?.kind).toBe("session");
});

test("他先反问：问题接着挂着，定下来之前说的都记在这一条里", async () => {
  const sv = await askedAbout("为什么不能？");
  const { id } = sv.matter();
  // 解释完了，没有照着办什么：还是等原来那个问题；他知道这件事了，不再亮提示。
  expect(await sv.actions.askAgain(id, "为什么不能？")).toBe(true);
  expect(sv.matter().waiting).toMatchObject({
    text: "券打算不能叠加，行吗？",
    recordId: "r1",
    said: "为什么不能？",
  });
  expect(sv.matter().isUnseen).toBeUndefined();
  sv.say("那最多叠两张", id);
  await sv.actions.answered(id, "那最多叠两张");
  await sv.tool(
    "matter_update",
    { id, addDecisions: [{ text: "最多叠两张", basis: "他说的" }] },
    id,
  );
  // 记下了他定的，就不再问；之后说的是别的事。
  expect(await sv.actions.askAgain(id, "")).toBe(false);
  await sv.actions.answered(id, "顺便改下 README");
  expect(sv.handled).toEqual([
    ["r1", "replied", "为什么不能？"],
    ["r1", "replied", "那最多叠两张"],
  ]);
});

test("他说晚点再说：不再催，问题还留着；他再提起时接着办", async () => {
  const sv = await tested();
  const { id } = sv.matter();
  await sv.tool("matter_ask", { id, text: "券打算不能叠加，行吗？" }, id);
  expect(needsUser(sv.matter(), [])).toBe(true);
  // 在首页上答的，那时程序还不知道他说的是哪件。
  const inMain = {
    ...sv.callerIn(),
    turn: { kind: "user" as const, text: "这个晚点再说" },
  };
  expect(
    await sv.runTool("matter_update", { id, isLater: true }, inMain),
  ).toContain("先不催他了");
  expect(sv.matter().waiting).toMatchObject({
    text: "券打算不能叠加，行吗？",
    said: "这个晚点再说",
    isHeard: true,
  });
  expect(needsUser(sv.matter(), [])).toBe(false);
  expect(statusText(sv.matter())).toBe("已搁置");
  // 顺手跟会话交代一声，问题还留着；他真的定了才放下。
  const tell = (turn: string) =>
    sv.runTool(
      "work_say",
      { matterId: id, text: "叠加的规则先空着" },
      { ...inMain, turn: { kind: "user", text: turn } },
    );
  await tell("这个晚点再说");
  expect(sv.matter().waiting?.isHeard).toBe(true);
  sv.reply("s-1", "好");
  await settle();
  await tell("叠两张吧");
  expect(sv.matter().waiting).toBeUndefined();
});

test("还没安排会话时先归到一个项目；安排了就跟着会话走", async () => {
  const sv = await setup();
  await sv.tool("matter_open", {
    title: "导出对账单",
    goal: "能按月导出",
    criteria: ["按月导出的金额对得上"],
    request: "做个对账单导出",
    project: "api",
  });
  const { id } = sv.matter();
  expect(projectOf(sv.matter())).toBe(api);
  await sv.tool("matter_update", { id, project: "web" });
  expect(projectOf(sv.matter())).toBe(web);
  await expect(
    sv.tool("matter_update", { id, project: "没有的" }),
  ).rejects.toThrow("没有找到项目");
  await expect(
    sv.tool("matter_update", {
      id,
      project: "web",
      works: [{ title: "写导出", task: "写", project: "api" }],
    }),
  ).rejects.toThrow("不用写 project");
});

test("等他决定时他点了不做了，账本里也记着", async () => {
  const sv = await tested();
  const { id } = sv.matter();
  await sv.runTool(
    "matter_ask",
    { id, text: "券能不能叠加？" },
    sv.callerIn(id),
    "r1",
  );
  await sv.actions.finish(id, "dropped", "", "user");
  expect(sv.handled).toEqual([["r1", "replied", "不做了"]]);
});

test("它自己结束的，用户重新打开时账本那一条标成撤回", async () => {
  const sv = await tested();
  const { id } = sv.matter();
  await sv.actions.finish(id, "completed", "满减上线", "supervisor", {
    recordId: "r2",
  });
  await sv.actions.reopen(id);
  expect(sv.handled).toEqual([["r2", "withdrawn"]]);
  // 之后用户自己通过、再打开，不再算到那一条上。
  await sv.actions.finish(id, "completed", "", "user");
  await sv.actions.reopen(id);
  expect(sv.handled).toHaveLength(1);
});

// ---- 执行会话 ----

test("接着用用户的会话要他同意，自己派出去的不用", async () => {
  const sv = await tested({ sessions: [oldSession("old"), oldSession("s-1")] });
  const { id } = sv.matter();
  const add = (sessionId: string, extra: object = {}) =>
    sv.tool("work_add", {
      matterId: id,
      works: [
        {
          title: `接着 ${sessionId}`,
          task: "补一个用例",
          project: "web",
          how: "continue",
          sessionId,
          reason: "它做过",
        },
      ],
      ...extra,
    });
  await expect(add("old")).rejects.toThrow("要他同意");
  sv.say("就用那个旧会话做");
  await add("old", { userSaid: "就用那个旧会话做" });
  await settle();
  expect(sv.opened.at(-1)?.resumeSessionId).toBe("old");
});

test("接手的一项替下旧的，等着旧的改为等它", async () => {
  const sv = await setup();
  await sv.begin({
    works: [
      { title: "写接口", task: "写接口", project: "api", criteria: [1] },
      {
        title: "接上接口",
        task: "接上",
        project: "web",
        after: [1],
        criteria: [2],
      },
    ],
  });
  const { id, works } = sv.matter();
  const replace = {
    matterId: id,
    works: [
      {
        title: "重写接口",
        task: "重写",
        project: "api",
        replaces: works[0]!.id,
      },
    ],
  };
  await expect(sv.tool("work_add", replace)).rejects.toThrow("还在做");
  sv.emit("s-1", ended("failed", "断了"));
  await settle();
  await sv.tool("work_add", replace);
  await settle();
  const [old, next, heir] = sv.matter().works;
  expect(old).toMatchObject({ status: "closed", note: "由「重写接口」接手" });
  expect(next!.after).toEqual([heir!.id]);
  expect(heir!.status).toBe("running");
  // 没另外写的，接着负责它原来那几条。
  expect(heir!.criteria).toEqual(["c1"]);
  // 被接手的没有做完，交代里不能说它做完了。
  const brief = sv.sent.at(-1)!.text;
  expect(brief).toContain("接上接口");
  expect(brief).not.toContain("已做完");
});

test("分给几个会话时，每条标准都要写明由谁负责；后来加的也要交出去", async () => {
  const sv = await setup();
  const works = (first?: readonly unknown[], second?: readonly unknown[]) => [
    { title: "写接口", task: "写接口", project: "api", criteria: first },
    { title: "写页面", task: "写页面", project: "web", criteria: second },
  ];
  await expect(sv.plan({ works: works() })).rejects.toThrow(
    "还没写由谁负责：c1 折后满 300 减 50；c2 测试全部通过",
  );
  await expect(sv.plan({ works: works([1], [1]) })).rejects.toThrow(
    "c2 测试全部通过",
  );
  await expect(sv.plan({ works: works([1], [3]) })).rejects.toThrow(
    "指向了没有的一条：3",
  );
  // 写短句也认，对得上几条的不猜。
  const criteria = ["满减：折后满 300 减 50", "测试：接口", "测试：页面"];
  await expect(
    sv.plan({ criteria, works: works(["满减", 2], ["测试"]) }),
  ).rejects.toThrow("指向了没有的一条：测试");
  await expect(
    sv.plan({ criteria, works: works(["满减"], ["测试：页面"]) }),
  ).rejects.toThrow("由谁负责：c2 测试：接口。");
  const { id } = await sv.begin({ works: works([1, 2], ["c2"]) });
  expect(sv.matter().works.map(({ criteria }) => criteria)).toEqual([
    ["c1", "c2"],
    ["c2"],
  ]);
  // 交代里分开写哪几条归它。
  expect(sv.sent[1]!.text).toContain("这几条由你负责：\n- 测试全部通过");
  expect(sv.sent[1]!.text).toContain("别的会话负责：\n- 折后满 300 减 50");

  sv.say("接口文档也要跟着改", id);
  const updated = await sv.tool("matter_update", {
    id,
    criteria: [
      { id: "c1", text: "折后满 300 减 50" },
      { id: "c2", text: "测试全部通过" },
      { text: "接口文档写明满减" },
    ],
    userSaid: "接口文档也要跟着改",
  });
  const added = sv.matter().criteria[2]!;
  expect(updated).toContain(`还没有会话负责：${added.id} 接口文档写明满减`);
  await sv.tool("work_say", {
    matterId: id,
    workId: sv.matter().works[0]!.id,
    text: "把文档也改了",
    criteria: [added.id],
  });
  expect(sv.matter().works[0]!.criteria).toEqual(["c1", "c2", added.id]);
  expect(unowned(sv.matter())).toEqual([]);
});

test("原来只有一个会话，又加了一个：没交给新会话的还是它负责", async () => {
  const sv = await setup();
  const { id } = await sv.begin();
  await sv.tool("work_add", {
    matterId: id,
    works: [{ title: "补测试", task: "补", project: "api", criteria: ["c2"] }],
  });
  expect(sv.matter().works.map(({ criteria }) => criteria)).toEqual([
    ["c1"],
    ["c2"],
  ]);
});

test("用户停下的会话，他说接着做之后才能再说话", async () => {
  const sv = await setup();
  await sv.begin();
  const { id } = sv.matter();
  sv.emit("s-1", ended("cancelled"));
  await settle();
  expect(sv.matter().waiting?.kind).toBe("stopped");
  const say = (extra: object = {}) =>
    sv.tool("work_say", { matterId: id, text: "接着写", ...extra });
  await expect(say()).rejects.toThrow("用户停下了");
  sv.say("接着做吧", id);
  sv.fake.open.add(`thread-${id}`);
  await sv.runTool(
    "work_say",
    { matterId: id, text: "接着写", userSaid: "接着做吧" },
    sv.callerIn(id),
  );
  expect(sv.sent.at(-1)?.text).toContain("接着写");
  expect(sv.matter().waiting).toBeUndefined();
});

test("转达用户的话时核对他真的说过", async () => {
  const sv = await setup();
  await sv.begin();
  const { id } = sv.matter();
  const say = (userSaid: string) =>
    sv.tool("work_say", { matterId: id, text: "用整数分", userSaid });
  await expect(say("金额用整数分存")).rejects.toThrow("没有说过");
  // 他引用了这句来问，不是他说的。
  sv.say(quoting("我看过代码了。金额用整数分存。", "为什么要这样？"));
  await expect(say("金额用整数分存")).rejects.toThrow("没有说过");
  sv.say("金额用整数分存");
  expect(await say("金额用整数分存")).toContain("停下就发出");
});

test("连续推进几次没有新的标准做到，就停下找用户；有进展重新算", async () => {
  const sv = await tested();
  const { id } = sv.matter();
  const push = async () => {
    await sv.tool("work_say", { matterId: id, text: "再改改" });
    sv.reply("s-1", "改了", ran("npm test", passed));
    await settle();
  };
  await push();
  await push();
  await push();
  await expect(push()).rejects.toThrow("没有新的标准做到");
  await sv.tool("matter_check", {
    id,
    ...check("c2", { kind: "command", quote: passed }),
  });
  await push();
  expect(sv.matter().works[0]!.pushes).toBe(1);
});

test("依据里标明是用户的会话还是自己派出去的，会话要真的有", async () => {
  const sv = await setup({ sessions: [oldSession("old", { project: api })] });
  await expect(
    sv.plan({ sources: [{ sessionId: "none", said: "定过规则" }] }),
  ).rejects.toThrow("没有找到会话");
  const matter = await sv.plan({
    sources: [{ sessionId: "old", said: "定过规则" }],
  });
  expect(matter.sources).toMatchObject([
    { said: "定过规则", session: { sessionId: "old" } },
  ]);
});

test("查执行情况给出命令和改动，会话自己的说法单独标明", async () => {
  const sv = await tested({
    dirty: ["src/discount.ts"],
    records: {
      findQuote: () => Promise.resolve([]),
      toolCalls: () =>
        Promise.resolve({
          calls: [
            {
              turn: 1,
              kind: "execute",
              title: "npm test",
              command: "npm test",
              status: "completed",
              exitCode: 0,
              files: [],
              output: passed,
            },
          ],
          total: 1,
        } as never),
    },
  });
  const output = await sv.tool("work_evidence", { matterId: sv.matter().id });
  expect(output).toContain("npm test（退出码 0）");
  expect(output).toContain("没提交的改动：src/discount.ts");
  expect(output).toContain("只是它自己说的");
});

test("设了直接开始：他让做的不用等同意；不在场时发现的仍然等他看过", async () => {
  const sv = await setup({ pace: { startMode: "direct" } });
  const { id } = await sv.plan();
  await expect(
    sv.runTool(
      "matter_start",
      { id },
      { ...sv.callerIn(), isUnattended: true },
    ),
  ).rejects.toThrow("用户同意");
  await sv.tool("matter_start", { id });
  await settle();
  expect(sv.matter().approved?.basis).toContain("按你的设置直接开始");
  expect(sv.opened).toHaveLength(1);
});

test("几次没有进展就停，按设置的次数", async () => {
  const sv = await tested({ pace: { stallLimit: 1 } });
  const push = async () => {
    await sv.tool("work_say", { matterId: sv.matter().id, text: "再改改" });
    sv.reply("s-1", "改了", ran("npm test", passed));
    await settle();
  };
  await push();
  await expect(push()).rejects.toThrow("没有新的标准做到");
});
