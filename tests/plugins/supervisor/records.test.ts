/** 引用核对、旧数据转换、运行记录导出、变化说明：输入输出都是数据的部分。 */
import { describe, expect, it } from "vitest";
import {
  includesQuote,
  isQuoteOf,
  textsOf,
} from "../../../src/plugins/supervisor/agent/quotes.ts";
import { createMemoryDocs } from "../../../src/plugins/supervisor/storage/docs.ts";
import { describeNews } from "../../../src/plugins/supervisor/matters/describe.ts";
import { migrateLegacy } from "../../../src/plugins/supervisor/matters/migrate.ts";
import {
  statusOf,
  type Matter,
} from "../../../src/plugins/supervisor/matters/model.ts";
import {
  createRuns,
  exportRuns,
} from "../../../src/plugins/supervisor/runs/runs.ts";
import type { EndedTurn } from "../../../src/plugins/supervisor/threads/threads.ts";

describe("引用原话", () => {
  it.each([
    ["不要直接改", "直接改", false],
    ["可以，开始吧", "开始吧", true],
    ["可以，\n  开始吧", "可以，开始吧", true],
    ["可以先看看再说", "可以", false],
    ["可以", "可以", true],
    ["可以。", "“可以”", false],
    ["满减只给会员，其他不变", "满减只给会员", true],
    ["拒绝：推送代码到远端", "推送代码到远端", false],
    ["", "可以", false],
  ])("%s ← %s：%s", (message, quote, expected) => {
    expect(isQuoteOf(message, quote)).toBe(expected);
  });

  it("命令输出不计空白和颜色", () => {
    expect(
      includesQuote(
        "\u001b[32m Tests  3 passed\u001b[0m\n (3)",
        "3 passed (3)",
      ),
    ).toBe(true);
    expect(includesQuote("3 failed", "3 passed")).toBe(false);
    expect(includesQuote("任何内容", " ")).toBe(false);
    // 漏抄耗时、几行中间隔着别的行都算；有一行对不上就不算。
    const output =
      "✔ 满 300 减 50 (0.13ms)\n✔ 每单只减一次 (0.2ms)\n✔ 退款按实付 (1.1ms)\nℹ fail 0";
    expect(includesQuote(output, "✔ 满 300 减 50\n✔ 退款按实付")).toBe(true);
    expect(includesQuote(output, "✔ 满 300 减 50\n…\nℹ fail 0")).toBe(true);
    expect(includesQuote(output, "✔ 满 300 减 50\nℹ fail 1")).toBe(false);
    expect(textsOf({ a: [{ text: "一" }, { b: { text: "二" } }] })).toBe(
      "一\n二",
    );
  });
});

describe("旧的跟进项转成事项", () => {
  const legacy = {
    version: 1,
    items: [
      {
        id: "f1",
        title: "修登录",
        goal: "能登录",
        criteria: "- 密码错误有提示\n- 测试通过",
        project: "D:/work/web",
        status: "review",
        advice: "看一下提示文案",
        approved: { at: 5, goal: "能登录", criteria: "" },
        session: {
          workspacePath: "D:/work/web",
          agentId: "codex",
          agentKey: "codex",
          sessionId: "s1",
        },
        checks: [
          { criterion: "测试通过", isMet: true, evidence: "会话说通过" },
        ],
        trace: [{ at: 9, kind: "user", text: "开始" }],
        createdAt: 1,
      },
      {
        id: "f2",
        title: "旧的",
        status: "done",
        outcome: "dropped",
        createdAt: 1,
      },
      { id: "f3", title: "想法", status: "proposed", createdAt: 1 },
    ],
  };

  it("原来在等什么、关联哪个会话都还在；旧的核对只作参考", async () => {
    const docs = createMemoryDocs();
    const read = () => JSON.stringify(legacy);
    expect(await migrateLegacy({ docs, read })).toBe(3);
    const matters = (await docs.list({ kind: "matter" })).docs.map(
      ({ data }) => data as Matter,
    );
    const of = (id: string) => matters.find((matter) => matter.id === id)!;
    expect(of("f1")).toMatchObject({
      waiting: { kind: "review", text: "看一下提示文案" },
      criteria: [
        { text: "密码错误有提示", state: "open" },
        { text: "测试通过", state: "met", note: "会话说通过" },
      ],
      works: [{ status: "idle", session: { sessionId: "s1" } }],
    });
    expect(of("f1").criteria[1]!.evidence).toBeUndefined();
    expect(statusOf(of("f2"))).toBe("ended");
    expect(statusOf(of("f3"))).toBe("discussing");
    // 只转一次。
    expect(await migrateLegacy({ docs, read })).toBe(0);
  });

  it("有一条转不了就整批不写，下次再试", async () => {
    const docs = createMemoryDocs();
    const items = [...legacy.items, { id: "f4" }];
    await expect(
      migrateLegacy({ docs, read: () => JSON.stringify({ items }) }),
    ).rejects.toThrow("缺少名称");
    expect((await docs.list({ kind: "matter" })).total).toBe(0);
    expect(
      await migrateLegacy({ docs, read: () => JSON.stringify(legacy) }),
    ).toBe(3);
  });
});

describe("运行记录", () => {
  const turn: EndedTurn = {
    threadId: "m-1",
    target: { workspacePath: "", agentKey: "codex", sessionId: "s1" },
    trigger: { kind: "user", text: "找一下会话，token: abcdef123456" },
    startedAt: 1000,
    endedAt: 9000,
    outcome: "completed",
    error: "",
    reply: "找到了",
  };
  const setup = () =>
    createRuns({
      docs: createMemoryDocs(),
      matterOf: (id) => (id === "m-1" ? { id, title: "满减" } : undefined),
      version: () => "7",
      agentOf: () => "Codex",
    });
  const step = {
    at: 1,
    name: "session_read",
    title: "读会话",
    input: "{}",
    output: "用户以前说过的话",
  };

  it("一次运行记下起因、步骤、回复；按对话查，过期的清掉", async () => {
    const runs = setup();
    runs.started(turn);
    runs.step("s1", step);
    await runs.ended(turn);
    const { runs: found, total } = await runs.list({ threadId: "m-1" });
    expect(total).toBe(1);
    expect(found[0]).toMatchObject({
      matterTitle: "满减",
      version: "7",
      steps: [{ name: "session_read" }],
      reply: "找到了",
    });
    expect((await runs.list({ threadId: "main" })).total).toBe(0);
    await runs.prune(30);
    expect((await runs.list({})).total).toBe(0);
  });

  it("导出遮盖密钥，默认不带会话原文", async () => {
    const runs = setup();
    runs.started(turn);
    runs.step("s1", step);
    await runs.ended(turn);
    const { runs: found } = await runs.list({});
    const plain = exportRuns(found, { title: "满减", hasSessionText: false });
    expect(plain).not.toContain("abcdef123456");
    expect(plain).not.toContain("用户以前说过的话");
    expect(
      exportRuns(found, { title: "满减", hasSessionText: true }),
    ).toContain("用户以前说过的话");
  });
});

describe("这期间的变化", () => {
  const matter = {
    id: "m-1",
    title: "满减",
    goal: "满 300 减 50",
    criteria: [],
    works: [],
    result: "",
    trace: [
      { at: 5, by: "user", text: "以前说的" },
      { at: 20, by: "user", text: "在会话里说：只给会员" },
    ],
  } as unknown as Matter;

  it("只说上次之后发生的；没有事项时不说", () => {
    const news = describeNews([matter], 10);
    expect(news).toContain("只给会员");
    expect(news).not.toContain("以前说的");
    expect(describeNews([], 10)).toBe("");
    expect(describeNews([matter], undefined)).toContain("现在的事项");
  });
});
