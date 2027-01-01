/** 新建 Bot 的稿子：标记怎么读、用户写的怎么交、改过一轮之后看得出动了哪里、照它建成什么。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlanTools } from "../../../src/plugins/supervisor/agent/planTools.ts";
import type { BotDraft } from "../../../src/plugins/supervisor/bots/lifecycle.ts";
import type { Bot } from "../../../src/plugins/supervisor/bots/model.ts";
import {
  addedTo,
  draftOf,
  editsText,
  freshParts,
  isWellMarked,
  nextUnsure,
  piecesOf,
  plainOf,
  unsureOf,
} from "../../../src/plugins/supervisor/bots/plan.ts";
import { createPlans } from "../../../src/plugins/supervisor/bots/plans.ts";
import { createMemoryDocs } from "../../../src/plugins/supervisor/storage/docs.ts";

const thread = "new-bot-a";
const caller = { threadId: thread, sessionId: "s", bot: undefined } as never;

let docs = createMemoryDocs();
let create = vi.fn<(draft: BotDraft) => Promise<Bot>>();
let plans = createPlans({
  docs,
  lifecycle: { create },
  scheduleText: () => "",
});
let said: string[] = [];
let names: string[] = [];
const open = () => {
  plans = createPlans({
    docs,
    lifecycle: { create },
    scheduleText: () => "每周五 17:30",
  });
};
const toolsOf = () =>
  createPlanTools({
    plans,
    bots: {
      named: (name) =>
        names.includes(name) ? ({ name } as unknown as Bot) : undefined,
      others: () => [],
    },
    recorder: { userMessages: () => said },
    schedules: () => [{ id: "t-old", name: "汇总周报" }],
    freeLook: () => ({ face: "wave", tint: "rose" }),
    findPath: (path) =>
      path.includes("没有")
        ? Promise.reject(new Error("没有这个文件"))
        : Promise.resolve(path),
  });
let tools = toolsOf();
const draft = (args: Record<string, unknown>) =>
  tools("bot_draft", args, caller);
const make = (userSaid: string) => tools("bot_create", { userSaid }, caller);

const first = {
  name: "汇报",
  duty: "每周写一份能直接发的周报",
  takes: ["周报"],
  tools: ["sessions"],
  parts: [
    { name: "一直要守的", isRule: true, lines: ["没发布的不写「已上线」"] },
    {
      name: "周报",
      use: "写周报时",
      lines: [
        "每{周五 17:30|原来就定在这个时间}写好。",
        "数据去{?哪里看数据|脚本里没写}看。",
        "先写结论，再写依据，写好先给你看，不写「你辛苦了」。",
      ],
    },
    {
      name: "检查",
      use: "写完之后",
      lines: ["改动超过{20 个|上次是这个数}的另外看"],
    },
  ],
  timers: [
    {
      name: "写周报",
      request: "写本周周报，写好给你看",
      repeat: "weekly",
      weekdays: [5],
      time: "17:30",
      replaces: "t-old",
    },
  ],
};

beforeEach(async () => {
  docs = createMemoryDocs();
  create = vi.fn(({ config }) =>
    Promise.resolve({ ...config, id: "bot-new" } as unknown as Bot),
  );
  said = ["建一个写汇报的"];
  names = [];
  open();
  tools = toolsOf();
  await plans.load();
});

describe("标记", () => {
  it("拿不准的、要填的分得开，全角的竖线和问号也认；写坏了看得出来", () => {
    expect(piecesOf("每{周五|一直这样}写，去{？哪里｜没找到}看")).toEqual([
      { kind: "text", text: "每" },
      { kind: "unsure", text: "周五", why: "一直这样" },
      { kind: "text", text: "写，去" },
      { kind: "ask", text: "哪里", why: "没找到" },
      { kind: "text", text: "看" },
    ]);
    expect(plainOf("去{?哪里|没找到}看")).toBe("去（哪里）看");
    expect(isWellMarked("每{周五|一直这样}写")).toBe(true);
    expect(isWellMarked("每{周五}写")).toBe(false);
  });

  it("动过的按标点断开标出来，没动的半句不标", () => {
    expect(
      freshParts(
        "每周三下午一次，两个项目一起发。",
        "每周二发，两个项目一起发。",
      ),
    ).toEqual([
      { text: "每周三下午一次，", isFresh: true },
      { text: "两个项目一起发。", isFresh: false },
    ]);
  });
});

describe("写稿子", () => {
  it("一直要守的排最后；接什么、能用什么由程序写成一块；交代它接着做什么", async () => {
    const reply = await draft(first);
    const plan = plans.get(thread)!;
    expect(plan.parts.map(({ name }) => name)).toEqual([
      "周报",
      "检查",
      "一直要守的",
    ]);
    expect(plan.facts[0]!.text).toBe("交给它的活：周报。");
    expect(plan.facts[1]!.text).toContain("原来由 Supervisor 做的那条转给它");
    expect(reply).toContain("画线的有 3 处");
    expect(reply).toContain("停下等他");
  });

  it("写得不对的说清楚怎么改：标记坏了、一句太长、重名、没有的资料和任务", async () => {
    const withLine = (line: string) => ({
      ...first,
      parts: [{ name: "周报", lines: [line] }],
    });
    await expect(draft(withLine("每{周五}写"))).rejects.toThrow("标记写错了");
    await expect(draft(withLine("长".repeat(91)))).rejects.toThrow("拆成几句");
    await expect(draft({ ...first, sources: ["D:/没有.md"] })).rejects.toThrow(
      "没有这个文件",
    );
    await expect(
      draft({ ...first, timers: [{ ...first.timers[0], replaces: "x" }] }),
    ).rejects.toThrow("schedule_list");
    await expect(draft({ ...first, parts: [first.parts[0]] })).rejects.toThrow(
      "怎么干活",
    );
    names = ["汇报"];
    await expect(draft(first)).rejects.toThrow("已经有一个叫「汇报」");
  });

  it("一处拿不准的都没标时提醒一次，再交就收下", async () => {
    const sure = { ...first, parts: [{ name: "周报", lines: ["先写结论"] }] };
    await expect(draft(sure)).rejects.toThrow("一处拿不准的都没有标");
    await draft(sure);
    expect(unsureOf(plans.get(thread)!)).toEqual([]);
    // 退回之后只补交一部分的，其余照第一次交的。
    await draft({ isDropped: true });
    await expect(draft(sure)).rejects.toThrow("一处拿不准的都没有标");
    await draft({ parts: [{ name: "交付", lines: ["{周五|猜的}交"] }] });
    expect(plans.get(thread)).toMatchObject({
      name: "汇报",
      parts: [{ name: "周报" }, { name: "交付" }],
    });
  });
});

describe("用户改稿子", () => {
  beforeEach(() => draft(first));

  it("一处处往下走，跨块，走到头从头找；写过的、看过的不再算", () => {
    const at = (from?: string) => nextUnsure(plans.get(thread)!, from)?.place;
    expect(at()).toBe("0.0.1");
    plans.note(thread, "0.0.1", "周五 17:30");
    expect(at("0.0.1")).toBe("0.1.1");
    expect(at("0.1.1")).toBe("1.0.1");
    expect(at("1.0.1")).toBe("0.1.1");
    // 整句改了，里面的就不用单独看。
    plans.note(thread, "0.1", "数据看大盘");
    expect(at()).toBe("1.0.1");
  });

  it("只交真的改了的；填的、改的、不要的各有说法", () => {
    plans.note(thread, "0.0.1", "周五 17:30");
    plans.note(thread, "0.1.1", "监控平台");
    plans.note(thread, "0.2", "");
    plans.note(thread, "1.0.1", "40 个");
    plans.note(thread, "9.9", "没有这一处");
    expect(editsText(plans.get(thread)!).split("\n")).toEqual([
      "- 周报，哪里看数据：监控平台",
      "- 周报：不要「先写结论，再写依据，写好先给你看，不写「你辛苦了」。」",
      "- 检查：「20 个」改成「40 个」",
    ]);
  });

  it("改完只交动过的块：别的留着，看过的不再标，看得出动了哪句、原来是什么", async () => {
    plans.note(thread, "0.0.1", "周五 17:30");
    plans.note(thread, "1.0.1", "40 个");
    said = [...said, "稿子上这几处按我写的改"];
    await draft({
      parts: [
        { name: "检查", lines: ["改动超过{40 个|你写的}的另外看"] },
        { name: "给团队的一份", lines: ["写细一点"] },
      ],
    });
    const plan = plans.get(thread)!;
    expect(plan.notes).toEqual({});
    expect(plan.parts.map(({ name }) => name)).toEqual([
      "周报",
      "检查",
      "给团队的一份",
      "一直要守的",
    ]);
    const [weekly, check, team] = plan.parts;
    expect(weekly!.lines[0]).toEqual({ text: "每周五 17:30写好。" });
    expect(check!.lines[0]).toEqual({
      text: "改动超过40 个的另外看",
      was: "改动超过20 个的另外看",
    });
    expect(team!.lines[0]!.was).toBe("");
    expect(unsureOf(plan)).toHaveLength(1);

    // 同一轮里接着改别处：前面改的还标着，原来怎么写按用户看过的算。
    await draft({
      parts: [
        { name: "检查", lines: ["改动超过 50 个的另外看"] },
        { name: "周报", lines: plan.parts[0]!.lines.map(({ text }) => text) },
      ],
    });
    const next = plans.get(thread)!;
    expect(next.parts[1]!.lines[0]!.was).toBe("改动超过20 个的另外看");
    expect(next.parts[2]!.lines[0]!.was).toBe("");
    // 用户又说了话，再改时只标这一轮的。
    said = [...said, "不错"];
    await draft({ parts: [{ name: "给团队的一份", lines: ["写得再细一点"] }] });
    const last = plans.get(thread)!;
    expect(last.parts[1]!.lines[0]!.was).toBeUndefined();
    expect(last.parts[2]!.lines[0]!.was).toBe("写细一点");
  });

  it("用户还没看过的首稿，接着补的不标成改动", async () => {
    await draft({ parts: [{ name: "检查", lines: ["改动多的另外看"] }] });
    expect(plans.get(thread)!.parts[1]!.lines).toEqual([
      { text: "改动多的另外看" },
    ]);
  });

  it("能往一块里加几句：不算拿不准，交出去写明是加的，清掉就没有了", async () => {
    await draft(first);
    const before = unsureOf(plans.get(thread)!).length;
    expect(addedTo(plans.get(thread)!, 0)).toEqual({
      places: [],
      next: "0.3",
    });
    plans.note(thread, "0.3", "写完抄送一份给我。");
    plans.note(thread, "0.4", "节假日顺延。");
    expect(addedTo(plans.get(thread)!, 0)).toEqual({
      places: ["0.3", "0.4"],
      next: "0.5",
    });
    plans.note(thread, "0.3", undefined);
    expect(addedTo(plans.get(thread)!, 0).places).toEqual(["0.4"]);
    expect(editsText(plans.get(thread)!)).toBe(
      "- 周报：加一句「节假日顺延。」",
    );
    expect(unsureOf(plans.get(thread)!)).toHaveLength(before);
  });

  it("写的重启之后还在；单独交过的不再随别的话说一遍，没送到就还说", async () => {
    plans.note(thread, "1.0.1", "40 个");
    await plans.settled();
    open();
    await plans.load();
    expect(editsText(plans.unsent(thread)!)).toContain("40 个");
    expect(plans.send(thread)).toContain("40 个");
    expect(editsText(plans.unsent(thread)!)).toBe("");
    plans.unsend(thread);
    expect(editsText(plans.unsent(thread)!)).toContain("40 个");
  });
});

describe("创建", () => {
  it("开口要建不算同意；还有没改进去的先改；看过稿子说可以才建", async () => {
    await expect(make("可以")).rejects.toThrow("还没有稿子");
    await draft(first);
    await expect(make("建一个写汇报的")).rejects.toThrow("看过这版稿子");
    said = [...said, "可以，建吧"];
    plans.note(thread, "1.0.1", "40 个");
    await expect(make("可以，建吧")).rejects.toThrow("还没改进去");
    plans.note(thread, "1.0.1", undefined);
    await expect(make("好的")).rejects.toThrow("看过这版稿子");
    expect(await make("可以，建吧")).toContain("哪里看数据");
    expect(create).toHaveBeenCalledOnce();
    expect(plans.get(thread)).toBeUndefined();
    expect(plans.latest(thread)!.status).toBe("made");
  });

  it("说了建吧的，把他一并答应的改好就能建；只说改哪里的不算", async () => {
    await draft(first);
    const change = { parts: [{ name: "检查", lines: ["超过 40 个的另外看"] }] };
    said = [...said, "一周一次就够了"];
    await draft(change);
    await expect(make("一周一次就够了")).rejects.toThrow("看过这版稿子");
    for (const yes of ["可以，建吧", "都行吧，你看着办"]) {
      if (!plans.get(thread)) await draft(first);
      said = [...said, yes];
      await draft(change);
      await make(yes);
    }
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("一开始就说直接建的，交了稿就能建", async () => {
    said = ["建一个写汇报的，别问了，直接建"];
    // 不为没标记多跑一趟；标在接收范围里的，建的时候去掉。
    await draft({
      ...first,
      takes: ["{周报|你只说了汇报}"],
      parts: [{ name: "周报", lines: ["先写结论"] }],
    });
    await make("建一个写汇报的，别问了，直接建");
    expect(create.mock.calls[0]![0].config.takes).toEqual(["周报"]);
  });

  it("连点两下只建一个；没建成的稿子还在，能再点", async () => {
    await draft(first);
    create.mockRejectedValueOnce(new Error("重名"));
    await expect(plans.make(thread)).rejects.toThrow("重名");
    expect(plans.get(thread)).toBeDefined();
    await Promise.all([plans.make(thread), plans.make(thread)]);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("建成的留着：同一段对话里再写一份、再建一个都不盖掉，重启之后还在", async () => {
    await draft(first);
    await plans.make(thread);
    expect(plans.get(thread)).toBeUndefined();
    await draft({ ...first, name: "总结" });
    const kept = () =>
      plans.store.getState().made.map(({ name, botId }) => [name, botId]);
    expect(kept()).toEqual([["汇报", "bot-new"]]);
    create.mockResolvedValueOnce({ id: "bot-two" } as unknown as Bot);
    await plans.make(thread);
    open();
    await plans.load();
    expect(kept()).toEqual([
      ["汇报", "bot-new"],
      ["总结", "bot-two"],
    ]);
    expect(plans.latest(thread)?.botId).toBe("bot-two");
    // 收起来的不算建成。
    await draft(first);
    await draft({ isDropped: true });
    expect(kept()).toHaveLength(2);
  });

  it("以前建成的只存了一份，也认得", async () => {
    await draft(first);
    await plans.make(thread);
    await docs.delete({ kind: "botPlan", id: "made-bot-new" });
    open();
    await plans.load();
    expect(plans.store.getState().made).toMatchObject([
      { name: "汇报", threadId: thread, botId: "bot-new" },
    ]);
  });

  it("不建了就收起来，再交是新的一份；别的 Bot 不能建", async () => {
    await draft(first);
    await draft({ isDropped: true });
    expect(plans.get(thread)).toBeUndefined();
    await draft({ ...first, name: "总结" });
    expect(plans.get(thread)!.parts[0]!.lines[0]!.was).toBeUndefined();
    expect(() =>
      tools("bot_draft", first, { threadId: "bot-x", bot: {} } as never),
    ).toThrow("只有 Supervisor");
  });

  it("每块成一份工作方法，一直要守的成规则；空着的写明先问，并请他补", async () => {
    await draft(first);
    const made = draftOf(plans.get(thread)!, 1);
    expect(made.config.skills.map(({ own }) => own)).toMatchObject([
      {
        name: "周报",
        use: "写周报时",
        text: "1. 每周五 17:30写好。\n2. 数据去（还没定：哪里看数据。用到时先问用户）看。\n3. 先写结论，再写依据，写好先给用户看，不写「你辛苦了」。",
      },
      { name: "检查" },
    ]);
    expect(made.config.rules).toMatchObject([
      { text: "没发布的不写「已上线」" },
    ]);
    expect(made.config.wish).toEqual({
      text: "哪里看数据",
      why: "脚本里没写",
      at: 1,
    });
    expect(made.timers).toMatchObject([
      { name: "写周报", prompt: "写本周周报，写好给用户看", replaces: "t-old" },
    ]);
  });
});
