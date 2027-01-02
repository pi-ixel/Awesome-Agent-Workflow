/** 自建的 Bot：Supervisor 把活交过去、它自己做完交回，全程走正式的装配。 */
import { expect, it, vi } from "vitest";
import { mainFrom } from "../../../src/plugins/supervisor/bots/store.ts";
import type { Bot } from "../../../src/plugins/supervisor/bots/model.ts";
import {
  isProven,
  statusText,
  type Matter,
} from "../../../src/plugins/supervisor/matters/model.ts";
import { defaultSettings } from "../../../src/plugins/supervisor/settings/settings.ts";
import {
  api,
  ended,
  home,
  ran,
  replied,
  said,
  settle,
  web,
} from "./harness.ts";
import { items, withRuntime, type Test } from "./pluginRuntime.ts";

const botOf = (id: string, name: string, extra: Partial<Bot> = {}): Bot => ({
  ...mainFrom(defaultSettings),
  id,
  name,
  duty: `负责${name}`,
  isOpen: true,
  skills: [],
  createdAt: 1,
  ...extra,
});
const dev = botOf("bot-dev111", "开发", {
  takes: ["跨项目的功能"],
  leaves: ["上线前回归"],
  tools: ["sessions", "works"],
});
const qa = botOf("bot-qa1111", "测试", {
  takes: ["上线前回归"],
  tools: ["sessions", "works", "commands"],
  createdAt: 2,
});
const writer = botOf("bot-write1", "文案", {
  takes: ["上线公告"],
  tools: ["sessions", "files"],
  createdAt: 3,
});
const team = [dev, qa, writer];

const promo = {
  title: "满减优惠券",
  goal: "下单能用满减券",
  criteria: ["满 300 减 50", "回归通过"],
  request: "做个满减券",
  works: [
    {
      title: "满减开发",
      task: "实现满减，会员折后再减",
      project: web,
      bot: "开发",
      criteria: ["1"],
    },
    {
      title: "满减回归",
      task: "上线前回归满减",
      project: web,
      bot: "测试",
      criteria: ["2"],
      after: ["1"],
    },
  ],
};

/** 用户在某段对话里说一句。 */
const sayIn = ({ fake }: Test, sessionId: string, text: string) =>
  fake.add(sessionId, said(text));
const ownerOf = (test: Test, owner: string | undefined) =>
  items(test.ctx).filter((matter) => matter.owner === owner);
const parentOf = (test: Test): Matter => ownerOf(test, undefined)[0]!;
const childOf = (test: Test, { id }: Bot): Matter => ownerOf(test, id)[0]!;
/** 这件事自己的对话现在用的是哪个会话。 */
const sessionIn = async ({ docs }: Test, threadId: string) => {
  const threads = (await docs.list({ kind: "thread" })).docs;
  const thread = threads.find(({ id }) => id === threadId)?.data as
    | { readonly segments: readonly { readonly sessionId: string }[] }
    | undefined;
  return thread?.segments.at(-1)?.sessionId ?? "";
};
const sentTo = ({ fake }: Test, sessionId: string) =>
  fake.sent.filter((message) => message.sessionId === sessionId);
/** 它这一轮说完了。 */
async function finishTurn(test: Test, threadId: string, text = "好了") {
  test.fake.reply(await sessionIn(test, threadId), text);
  await settle(60);
}

/** 记下这件事、用户点头，开发随即接到自己的那一份。 */
async function begin(test: Test, plan: object = promo) {
  const { tool, fake } = test;
  fake.add("s-main", replied("打算这样做，要开始吗？"));
  await tool("main", "matter_open", plan as Record<string, unknown>);
  const { id } = parentOf(test);
  sayIn(test, "s-main", "可以，开始吧");
  await tool("main", "matter_start", { id, userSaid: "可以，开始吧" });
  await settle(80);
  return id;
}
it("交给 Bot 的那一份在它那边是一件自己的事：带着目标、标准和决定，后面的等着", async () => {
  await withRuntime(
    async (test) => {
      await begin(test, {
        ...promo,
        decisions: [{ text: "先打折再减券", basis: "用户说的" }],
      });
      const parent = parentOf(test);
      expect(parent.works.map(({ status }) => status)).toEqual([
        "running",
        "planned",
      ]);
      expect(statusText(parent)).toBe("开发执行中");
      const child = childOf(test, dev);
      expect(child).toMatchObject({
        title: "满减开发",
        parent: { matterId: parent.id, workId: "w1" },
        criteria: [{ id: "c1", text: "满 300 减 50", of: "c1", state: "open" }],
        decisions: [{ text: "先打折再减券" }],
        approved: { basis: parent.approved!.basis },
      });
      // 它在自己的对话里接到交代，Supervisor 的话只有一行显示出来。
      const sessionId = await sessionIn(test, child.id);
      const [message] = sentTo(test, sessionId);
      expect(message!.display).toMatchObject({
        visible: "Supervisor 交来：满减开发",
        isNotice: true,
      });
      for (const part of [
        "你是用户的 Bot「开发」",
        "接收：跨项目的功能",
        "实现满减，会员折后再减",
        "同一件事里别人负责的部分，不用你做",
        "满减回归（交给「测试」）",
        "用户已经同意做整件事",
      ])
        expect(message!.text).toContain(part);
      expect(ownerOf(test, qa.id)).toEqual([]);
    },
    { bots: team },
  );
});

/** 每条都核对过之后交回，写上后面还要做什么。 */
async function handBack(test: Test, id: string, next: string) {
  await test.tool(id, "matter_end", {
    outcome: "completed",
    result: "满 300 减 50 做好了",
    deliverables: [{ target: "src/price.js", detail: "加了满减" }],
    next,
  });
  await finishTurn(test, id, "交回了");
}

/** 开发开一个会话做完、核对过、交回。 */
async function develop(
  test: Test,
  id: string,
  isAgain = false,
  next = "上线前让测试回归一遍",
) {
  const { tool, fake } = test;
  if (!isAgain) {
    await tool(id, "work_add", {
      works: [{ title: "写满减", task: "实现满减", project: web }],
    });
    await settle(60);
  }
  const { sessionId } = items(test.ctx).find((item) => item.id === id)!
    .works[0]!.session!;
  fake.reply(sessionId, "写完了，测试通过", ran("npm test", "Tests 9 passed"));
  await vi.waitFor(
    () =>
      expect(
        items(test.ctx).find((item) => item.id === id)!.works[0]!.status,
      ).toBe("idle"),
    { timeout: 5000 },
  );
  await settle(60);
  await tool(id, "matter_check", {
    checks: [
      {
        criterion: "c1",
        met: true,
        note: "9 条测试通过",
        evidence: { kind: "command", quote: "Tests 9 passed" },
      },
    ],
  });
  await handBack(test, id, next);
}

it("交回后 Supervisor 来核对，收下时证据一起带上来，等着的那份才开始", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      const id = await begin(test);
      const { id: childId } = childOf(test, dev);
      await develop(test, childId);
      expect(childOf(test, dev).waiting).toMatchObject({
        kind: "handed",
        next: "上线前让测试回归一遍",
      });
      // Supervisor 在这件事的对话里看到交回的内容。
      const message = sentTo(test, await sessionIn(test, id)).at(-1)!;
      expect(message.display?.visible).toBe(
        "「开发」交回了「满减开发」，来核对",
      );
      for (const part of [
        "满 300 减 50 做好了",
        "src/price.js：加了满减",
        "9 条测试通过",
        "建议下一步：上线前让测试回归一遍",
      ])
        expect(message.text).toContain(part);
      expect(ownerOf(test, qa.id)).toEqual([]);

      await tool(id, "work_done", { workId: "w1", summary: "满减做好了" });
      await settle(80);
      const parent = parentOf(test);
      expect(parent.criteria[0]).toMatchObject({
        state: "met",
        evidence: { kind: "command", by: "开发" },
      });
      expect(isProven(parent.criteria[0]!)).toBe(true);
      expect(childOf(test, dev).outcome).toBe("completed");
      expect(parent.works[1]!.status).toBe("running");
      expect(childOf(test, qa)).toMatchObject({
        parent: { matterId: id, workId: "w2" },
        criteria: [{ text: "回归通过", of: "c2" }],
      });
    },
    { bots: team },
  );
});

it("测出问题的交回来不能收下；打回去改的是同一份，改好再让它验一遍", async () => {
  await withRuntime(
    async (test) => {
      const { tool, fake, ctx } = test;
      const id = await begin(test);
      const { id: devId } = childOf(test, dev);
      await develop(test, devId);
      await tool(id, "work_done", { workId: "w1", summary: "满减做好了" });
      await settle(80);
      await finishTurn(test, id, "接着让测试回归");
      const { id: qaId } = childOf(test, qa);
      // 没核对过的不能交回；记成没做到的可以。
      await expect(
        tool(qaId, "matter_end", { outcome: "completed", result: "测完了" }),
      ).rejects.toThrow("还不能交回");
      await tool(qaId, "matter_check", {
        checks: [{ criterion: "c1", met: false, note: "买两件只减了一件的券" }],
      });
      await tool(qaId, "matter_end", {
        outcome: "completed",
        result: "测出一个问题：买两件只减了一件的券",
      });
      await finishTurn(test, qaId, "交回了");
      const message = sentTo(test, await sessionIn(test, id)).at(-1)!;
      expect(message.text).toContain("有 1 条没做到，先别收下：c2");
      await expect(
        tool(id, "work_done", { workId: "w2", summary: "测完了" }),
      ).rejects.toThrow("买两件只减了一件的券");

      // 另开会话、另给它一份来补都不行；让别的 Bot 看同一条的可以。
      const patch = (bot: string) =>
        tool(id, "work_add", {
          works: [
            {
              title: "补满减",
              task: "买两件只减了一件的券，改对",
              project: web,
              bot,
              criteria: ["c1"],
            },
          ],
        });
      for (const bot of ["none", "开发"])
        await expect(patch(bot)).rejects.toThrow("workId 写 w1");
      expect(await patch("测试")).toContain("已安排");
      await tool(id, "work_stop", { workId: "w3" });

      // 告诉开发接着改同一份：它那边重新打开，不多出一件事。
      await tool(id, "work_say", {
        workId: "w1",
        text: "测试发现买两件只减了一件的券，改一下",
      });
      await settle(80);
      expect(ownerOf(test, dev.id)).toHaveLength(1);
      expect(childOf(test, dev)).toMatchObject({ id: devId });
      expect(childOf(test, dev).outcome).toBeUndefined();
      expect(sentTo(test, await sessionIn(test, devId)).at(-1)!.text).toContain(
        "> 测试发现买两件只减了一件的券，改一下",
      );
      expect(items(ctx).find((item) => item.id === id)!.works[0]!.status).toBe(
        "running",
      );
      expect(fake.cancelled).toEqual([]);
    },
    { bots: team },
  );
});

it("它那份出错先告诉 Supervisor，说一声就接着做；接着做又出错才来找用户", async () => {
  await withRuntime(
    async (test) => {
      const { tool, fake } = test;
      const id = await begin(test);
      const { id: devId } = childOf(test, dev);
      const session = await sessionIn(test, devId);
      fake.emit(session, ended("failed", "模型服务断开了"));
      await settle(80);
      expect(childOf(test, dev).waiting).toMatchObject({
        kind: "upward",
        text: "没有做完：模型服务断开了。接着做吗？",
      });
      const lead = await sessionIn(test, id);
      expect(sentTo(test, lead).at(-1)!.display?.visible).toBe(
        "「开发」来问：没有做完：模型服务断开了。接着做吗？",
      );
      await tool(id, "work_say", { workId: "w1", text: "接着做" });
      await settle(80);
      expect(childOf(test, dev).waiting).toBeUndefined();
      expect(sentTo(test, session).at(-1)!.text).toContain("> 接着做");

      const asked = sentTo(test, lead).length;
      fake.emit(session, ended("failed", "模型服务断开了"));
      await settle(80);
      expect(childOf(test, dev).waiting).toMatchObject({
        kind: "failed",
        text: "没有做完：模型服务断开了",
      });
      expect(parentOf(test).works[0]!.status).toBe("waiting");
      expect(sentTo(test, lead)).toHaveLength(asked);
    },
    { bots: team },
  );
});

it("分派来的由 Supervisor 核对，不逐份请用户验收；用户直接交代的做完先请他看", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      await begin(test);
      await develop(test, childOf(test, dev).id);
      expect(childOf(test, dev).waiting?.kind).toBe("handed");

      const own = "修一下运费的取整";
      sayIn(test, `s-${dev.id}`, own);
      await tool(dev.id, "matter_open", {
        title: "运费取整",
        goal: "运费按分取整",
        criteria: ["运费按分取整"],
        request: own,
        works: [{ title: "改取整", task: "改取整", project: web }],
      });
      const mine = () =>
        ownerOf(test, dev.id).find(({ title }) => title === "运费取整")!;
      test.fake.add(`s-${dev.id}`, replied("开一个会话来改，可以吗？"));
      sayIn(test, `s-${dev.id}`, "可以，开始吧");
      await tool(dev.id, "matter_start", {
        id: mine().id,
        userSaid: "可以，开始吧",
      });
      await settle(80);
      const { session } = mine().works[0]!;
      test.fake.reply(
        session!.sessionId,
        "改好了",
        ran("npm test", "Tests 4 passed"),
      );
      await vi.waitFor(() => expect(mine().works[0]!.status).toBe("idle"), {
        timeout: 5000,
      });
      await tool(mine().id, "matter_check", {
        checks: [
          {
            criterion: "c1",
            met: true,
            note: "测试通过",
            evidence: { kind: "command", quote: "Tests 4 passed" },
          },
        ],
      });
      const end = {
        outcome: "completed",
        result: "运费按分取整了",
      };
      await expect(tool(mine().id, "matter_end", end)).rejects.toThrow(
        "用户验收",
      );
      await tool(mine().id, "matter_end", { ...end, ask: "改好了，行吗？" });
      expect(mine().waiting?.kind).toBe("review");

      // 他看过没通过，改好再请他看：要说上次差在哪；第二次就标出来，写的是哪类活。
      const again = async (lastMiss?: object) => {
        sayIn(test, await sessionIn(test, mine().id), "不对，再改");
        await tool(mine().id, "matter_end", {
          ...end,
          ask: "这次行吗？",
          lastMiss,
        });
      };
      await expect(again()).rejects.toThrow("lastMiss");
      await again({ isNewAsk: true });
      expect(mine().rework).toBeUndefined();
      await again({ why: "负数没取整", kind: "金额计算" });
      await again({ why: "负数还是错", kind: "金额计算" });
      expect(mine().rework?.count).toBe(2);
      const { docs } = await test.docs.list({ kind: "bot" });
      expect(docs.find(({ id }) => id === dev.id)?.data).toMatchObject({
        weak: [{ what: "金额计算", why: "负数还是错" }],
      });
    },
    { bots: team, talked: [dev.id] },
  );
});

it("Bot 问的：先问用户的几类送到用户，其余送到 Supervisor，它答了就接着做", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      const id = await begin(test);
      const { id: devId } = childOf(test, dev);
      const told = await tool(devId, "matter_ask", {
        text: "两张券一起用时只算一张，行吗？",
        category: "功能细节",
      });
      expect(told).toContain("送到 Supervisor");
      expect(childOf(test, dev).waiting?.kind).toBe("upward");
      await finishTurn(test, devId, "在等 Supervisor 答复");
      expect(sentTo(test, await sessionIn(test, id)).at(-1)!.text).toContain(
        "> 两张券一起用时只算一张，行吗？",
      );
      await tool(id, "work_say", { workId: "w1", text: "只算减得多的那张" });
      await settle(80);
      expect(childOf(test, dev).waiting).toBeUndefined();
      // 回答提问不算推进。
      expect(parentOf(test).works[0]!.pushes).toBe(0);
      await finishTurn(test, devId, "知道了");

      await tool(devId, "matter_ask", {
        text: "要把改动推送到远端吗？",
        category: "推送",
      });
      expect(childOf(test, dev).waiting).toMatchObject({
        kind: "question",
        category: "推送",
      });
      expect(parentOf(test).works[0]!.status).toBe("waiting");
    },
    { bots: team },
  );
});

it("一个 Bot 来问的事别人正在问用户：告诉 Supervisor 那件还挂着，不替用户定", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      const id = await begin(test, {
        ...promo,
        works: [
          promo.works[0]!,
          {
            title: "满减公告",
            task: "写满减公告",
            project: "none",
            bot: "文案",
            criteria: ["2"],
          },
        ],
      });
      const { id: devId } = childOf(test, dev);
      const { id: writerId } = childOf(test, writer);
      await tool(devId, "matter_ask", {
        text: "改完要推送到远端吗？",
        category: "推送",
      });
      await finishTurn(test, devId, "等你答复");
      await tool(writerId, "matter_ask", {
        text: "公告里写哪天能用上？",
        category: "上线时间",
      });
      await finishTurn(test, writerId, "在等 Supervisor 答复");
      const note = sentTo(test, await sessionIn(test, id)).at(-1)!.text;
      expect(note).toContain("> 公告里写哪天能用上？");
      expect(note).toContain("> 「开发」问：改完要推送到远端吗？");
      expect(note).toContain("你不替他定");
    },
    { bots: team },
  );
});

it("同一轮里问了两件：合成一次问，前一句不会被顶掉；有一件归用户定就一起问他", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      await begin(test);
      const { id } = childOf(test, dev);
      // 建好之后程序就叫它开始，它在这一轮里连着问两件。
      await tool(id, "matter_ask", {
        text: "字段叫什么？",
        category: "起名",
        options: [{ label: "discount", detail: "和接口一致" }],
      });
      expect(childOf(test, dev).waiting?.kind).toBe("upward");
      await tool(id, "matter_ask", {
        text: "改完要推送到远端吗？",
        category: "推送",
      });
      const { waiting } = childOf(test, dev);
      expect(waiting).toMatchObject({ kind: "question", category: "推送" });
      expect(waiting?.text).toBe(
        "字段叫什么？\n- discount：和接口一致\n\n改完要推送到远端吗？",
      );
    },
    { bots: team },
  );
});

it("手上的工具按配置给：只有 Supervisor 能交给别的 Bot，不开会话的没有执行会话的工具", async () => {
  await withRuntime(
    async (test) => {
      const names = async (threadId: string) =>
        (await test.toolsOf(threadId)).map(({ name }) => name);
      const shape = async (threadId: string) =>
        JSON.stringify(await test.toolsOf(threadId));
      expect(await shape("main")).toContain('"bot"');
      for (const { id } of team) expect(await shape(id)).not.toContain('"bot"');
      expect(await names(dev.id)).toContain("work_add");
      const own = await names(writer.id);
      expect(own.filter((name) => /^work|^board/.test(name))).toEqual([]);
      expect(await shape(writer.id)).not.toContain('"works"');
      expect(own).toContain("config_update");
      // 没给看板的也查得到项目在哪，不用自己在硬盘上找。
      expect(own).toContain("project_list");
      expect(await test.tool(writer.id, "project_list", {})).toContain(web);
      // 编出来的也不行。
      await expect(
        test.tool(dev.id, "matter_open", {
          ...promo,
          works: [{ ...promo.works[1], after: [], bot: "测试" }],
          criteria: ["回归通过"],
        }),
      ).rejects.toThrow("由 Supervisor 安排");
    },
    { bots: team },
  );
});

it("手上没有事项时，要问的直接在对话里问，不让它为了问一句去建事项", async () => {
  await withRuntime(
    async ({ tool }) => {
      for (const id of [writer.id, "main"])
        await expect(
          tool(id, "matter_ask", {
            text: "网站地址是哪个？",
            category: "地址",
          }),
        ).rejects.toThrow("不要为了问去建事项");
    },
    { bots: team },
  );
});

it("没单独选过 Agent 的 Bot 和 Supervisor 用同一个，选过的用自己的", async () => {
  await withRuntime(
    async (test) => {
      const { agents } = test.ctx;
      expect(["codex", "native-opencode"]).not.toContain(agents.selectedId);
      await begin(test, {
        ...promo,
        works: promo.works.map((work) => ({ ...work, after: [] })),
      });
      const usedBy = (bot: Bot) =>
        test.fake.opened.find(({ cwd }) =>
          cwd?.endsWith(`/threads/${childOf(test, bot).id}`),
        )?.agentId;
      expect(usedBy(dev)).toBe("codex");
      expect(usedBy(qa)).toBe("native-opencode");
    },
    {
      bots: [
        { ...mainFrom(defaultSettings), agentId: "codex", isAgentChosen: true },
        dev,
        { ...qa, agentId: "native-opencode" },
      ],
    },
  );
});

it("直接开会话却提到别的项目：提醒对照各个 Bot 的定位；一个项目里的事、已经交给 Bot 的不提", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      test.ctx.project.projects.togglePinned(api);
      const plan = (title: string, works: readonly object[]) =>
        tool("main", "matter_open", {
          title,
          goal: title,
          criteria: ["做好"],
          request: title,
          works,
        });
      const one = { title: "贺卡留言", project: web, bot: "none" };
      expect(
        await plan("一边", [{ ...one, task: "订单页显示一行留言" }]),
      ).not.toContain("跨项目");
      expect(
        await plan("两边", [
          { ...one, task: "订单页显示留言，api 的下单接口一并加字段" },
        ]),
      ).toContain("「贺卡留言」开在 web，交代里还提到 api");
      expect(
        await plan("两项", [
          { ...one, criteria: ["1"], task: "订单页显示留言" },
          {
            ...one,
            criteria: ["1"],
            title: "下单收留言",
            project: api,
            task: "加字段",
          },
        ]),
      ).toContain("直接开会话的几项分在 web、api");
      expect(
        await plan("整份", [
          { ...one, bot: "开发", task: "web 和 api 两边都加留言" },
        ]),
      ).not.toContain("跨项目的工作");
      test.ctx.project.projects.togglePinned(api);
    },
    { bots: team },
  );
});

it("各管各的：Bot 看不到别人的事；Supervisor 看得到，但要改就跟它说", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      const id = await begin(test);
      const { id: devId } = childOf(test, dev);
      expect(await tool(writer.id, "matter_list")).toBe("没有符合的事项。");
      for (const other of [id, devId])
        await expect(
          tool(writer.id, "matter_get", { id: other }),
        ).rejects.toThrow("没有这个事项");
      // Supervisor 的列表里只有原来那件；要看细节再打开。
      const list = await tool("main", "matter_list");
      expect(list).toContain(id);
      expect(list).not.toContain(`[${devId}]`);
      expect(await tool("main", "matter_get", { id: devId })).toContain(
        "归 「开发」 管",
      );
      await expect(
        tool("main", "matter_update", { id: devId, title: "改个名" }),
      ).rejects.toThrow("用 work_say 告诉它");
      // 对着它那件事说话，算在交给它的那一份上。
      await tool("main", "work_say", { matterId: devId, text: "先做接口" });
      expect(parentOf(test).trace.at(-1)!.text).toBe("对「开发」说：先做接口");
    },
    { bots: team },
  );
});

it("用户直接跟 Bot 改了要求：原来那件事的标准跟着改，Supervisor 来看别的几份", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      const id = await begin(test);
      const { id: devId } = childOf(test, dev);
      sayIn(test, await sessionIn(test, devId), "改成满 200 减 30");
      await tool(devId, "matter_update", {
        criteria: [{ id: "c1", text: "满 200 减 30" }],
        userSaid: "改成满 200 减 30",
      });
      await settle(80);
      expect(parentOf(test).criteria[0]!.text).toBe("满 200 减 30");
      const message = sentTo(test, await sessionIn(test, id)).at(-1)!;
      expect(message.display?.visible).toBe(
        "你跟「开发」改了要求，看看别的几份",
      );
      expect(message.text).toContain("「满 300 减 50」改成「满 200 减 30」");
      // 反过来也一样：Supervisor 改了，它那边跟着变。
      await finishTurn(test, id);
      sayIn(test, await sessionIn(test, id), "门槛再改成 250");
      await tool(id, "matter_update", {
        criteria: [{ id: "c1", text: "满 250 减 30" }],
        userSaid: "门槛再改成 250",
      });
      expect(childOf(test, dev).criteria[0]!.text).toBe("满 250 减 30");
    },
    { bots: team },
  );
});

it("用户在一个 Bot 那边定了一件事：原来那件事和别的几份都记上，交回时附着他说过的话", async () => {
  await withRuntime(
    async (test) => {
      const { tool, fake } = test;
      const id = await begin(test, {
        ...promo,
        works: [
          promo.works[0]!,
          {
            title: "满减公告",
            task: "写满减公告",
            project: "none",
            bot: "文案",
            criteria: ["2"],
          },
        ],
      });
      const { id: writerId } = childOf(test, writer);
      const session = await sessionIn(test, writerId);
      await tool(writerId, "matter_ask", {
        text: "活动到哪天？",
        category: "推送",
      });
      await finishTurn(test, writerId, "活动到哪天？");
      sayIn(test, session, "活动到 1 月 15 日");
      fake.emit(session, { type: "started" });
      await tool(writerId, "matter_update", {
        id: writerId,
        addDecisions: [
          { text: "活动到 1 月 15 日", basis: "用户原话「活动到 1 月 15 日」" },
        ],
      });
      await settle(80);
      const texts = (matter: Matter) =>
        matter.decisions.map(({ text }) => text);
      expect(texts(parentOf(test))).toEqual(["活动到 1 月 15 日"]);
      expect(texts(childOf(test, dev))).toEqual(["活动到 1 月 15 日"]);
      const told = sentTo(test, await sessionIn(test, id)).at(-1)!;
      expect(told.display?.visible).toBe(
        "你跟「文案」定了一件事，看看别的几份",
      );
      expect(told.text).toContain("- 活动到 1 月 15 日");
      await finishTurn(test, id, "告诉开发了");

      await tool(writerId, "matter_check", {
        checks: [{ criterion: "c1", met: false, note: "还差回归" }],
      });
      await tool(writerId, "matter_end", {
        outcome: "completed",
        result: "公告写好了",
      });
      await finishTurn(test, writerId, "交回了");
      const handed = sentTo(test, await sessionIn(test, id)).at(-1)!.text;
      expect(handed).toContain("用户在它那边说过，照这些做的不用再问他");
      expect(handed).toContain("> 活动到 1 月 15 日");
    },
    { bots: team },
  );
});

it("喊停、结束都一起：它那边正在说的停下，开的会话也停；别的事不动", async () => {
  await withRuntime(
    async (test) => {
      const { tool, fake } = test;
      const id = await begin(test);
      const { id: devId } = childOf(test, dev);
      await tool(devId, "work_add", {
        works: [{ title: "写满减", task: "实现满减", project: web }],
      });
      await settle(60);
      const worker = childOf(test, dev).works[0]!.session!.sessionId;
      const talking = await sessionIn(test, devId);
      await tool(id, "work_stop", { workId: "w1", reason: "先不做了" });
      await settle(60);
      expect(fake.cancelled).toEqual(expect.arrayContaining([worker, talking]));
      expect(childOf(test, dev).waiting?.kind).toBe("handed");
      expect(parentOf(test).works[0]!.status).toBe("idle");
      sayIn(test, "s-main", "满减不做了");
      await tool("main", "matter_end", {
        id,
        outcome: "dropped",
        result: "用户不要了",
        userSaid: "满减不做了",
      });
      expect(childOf(test, dev).outcome).toBe("dropped");
    },
    { bots: team },
  );
});

it("同一个项目只有一个会话在改；交给 Bot 的那份自己不占位置", async () => {
  await withRuntime(
    async (test) => {
      const { tool } = test;
      await begin(test, {
        ...promo,
        title: "两件都改 web",
        works: [
          { ...promo.works[0] },
          {
            title: "改文案",
            task: "改首页文案",
            project: web,
            bot: "none",
            criteria: ["2"],
          },
        ],
      });
      const parent = parentOf(test);
      // 开发那份在做，但没有占住 web：另一个会话照样开始。
      expect(parent.works.map(({ status }) => status)).toEqual([
        "running",
        "running",
      ]);
      const { id: devId } = childOf(test, dev);
      await tool(devId, "work_add", {
        works: [{ title: "写满减", task: "实现满减", project: web }],
      });
      await settle(60);
      expect(childOf(test, dev).works[0]!.status).toBe("queued");
    },
    { bots: team },
  );
});

it("手下有 Bot 时每一项都要写明由谁来做，漏写的不会悄悄变成直接开会话", async () => {
  const draft = {
    title: "首页文案",
    goal: "首页文案换成新的",
    criteria: ["首页是新文案"],
    request: "首页文案换一下",
  };
  const work = { title: "改文案", task: "改首页文案" };
  await withRuntime(
    async (test) => {
      const open = (extra: object) =>
        test.tool("main", "matter_open", {
          ...draft,
          works: [{ ...work, ...extra }],
        });
      sayIn(test, "s-main", draft.request);
      await expect(open({})).rejects.toThrow(
        "「改文案」没写由谁来做。归 Bot 接收的，bot 写它的名字（开发、测试、文案）",
      );
      await expect(open({ project: web })).rejects.toThrow("bot 写 none");
      expect(items(test.ctx)).toHaveLength(0);
      // 他一开口就让做的，还没听过安排：说清这一轮开始不了，不引它白试一次。
      expect(await open({ project: web, bot: "none" })).toContain(
        "用户还没听过这个安排，这一轮不能开始",
      );
      expect(parentOf(test).works[0]).toMatchObject({ how: "new" });
      expect(parentOf(test).works[0]!.bot).toBeUndefined();
    },
    { bots: team },
  );
  // 只排了一项，又写明它只负责第一条的，剩下的也不能没人管。
  await withRuntime(
    async (test) => {
      sayIn(test, "s-main", promo.request);
      await expect(
        test.tool("main", "matter_open", {
          ...promo,
          works: [promo.works[0]],
        }),
      ).rejects.toThrow("还没写由谁负责：c2 回归通过");
      expect(items(test.ctx)).toHaveLength(0);
    },
    { bots: team },
  );
  // 一个 Bot 都没有时没有这一说。
  await withRuntime(async (test) => {
    sayIn(test, "s-main", draft.request);
    await test.tool("main", "matter_open", {
      ...draft,
      works: [{ ...work, project: web }],
    });
    expect(parentOf(test).works).toHaveLength(1);
  });
});

it("用户直接交代的做完了，后面的由 Supervisor 接着安排：他说过要做的不用再问一遍", async () => {
  await withRuntime(
    async (test) => {
      const { tool, fake } = test;
      const lead = `s-${dev.id}`;
      const request = "日报加个退款笔数，改完让测试回归一遍";
      sayIn(test, lead, request);
      fake.add(
        lead,
        replied("打算在 web 里改，测试由 Supervisor 安排，开始吗？"),
      );
      await tool(dev.id, "matter_open", {
        title: "日报退款笔数",
        goal: "日报看得到退款笔数",
        criteria: ["日报有退款笔数"],
        request,
        works: [{ title: "加笔数", task: "日报加退款笔数", project: web }],
      });
      const { id } = childOf(test, dev);
      sayIn(test, lead, "可以，开始吧");
      await tool(dev.id, "matter_start", { id, userSaid: "可以，开始吧" });
      await settle(80);
      // 用户点了测试的名，交回时没写上就没人管了；自己跑过测试不算。
      await expect(develop(test, id, true, "提交代码")).rejects.toThrow(
        "用户说过做完要「测试」接着做",
      );
      expect(childOf(test, dev).outcome).toBeUndefined();
      await handBack(test, id, "上线前让测试回归一遍");
      await settle(80);
      const own = childOf(test, dev);
      expect(own.outcome).toBe("completed");
      // 测试没有直接接到，是 Supervisor 在主对话里看到。
      expect(ownerOf(test, qa.id)).toEqual([]);
      const message = sentTo(test, await sessionIn(test, "main")).at(-1)!;
      expect(message.display).toMatchObject({
        visible: "「开发」做完了「日报退款笔数」，看看后面怎么安排",
        isNotice: true,
      });
      for (const part of [
        `> ${request}`,
        "它说后面还要：上线前让测试回归一遍",
        "他点了名：测试",
        `follows 写 ${id}`,
      ])
        expect(message.text).toContain(part);

      await expect(
        tool("main", "matter_open", { ...promo, follows: "m-none" }),
      ).rejects.toThrow("follows 要写");
      expect(
        await tool("main", "matter_open", {
          title: "回归日报退款笔数",
          goal: "确认日报的退款笔数对",
          criteria: ["回归通过"],
          request,
          follows: id,
          works: [
            { title: "回归", task: "回归日报", project: web, bot: "测试" },
          ],
        }),
      ).toContain("那边说过要做这一步的，现在就用 matter_start");
      const next = parentOf(test);
      expect(next.follows).toBe(id);
      // 只是答应开发开始的那句不算。
      await expect(
        tool("main", "matter_start", {
          id: next.id,
          userSaid: "可以，开始吧",
        }),
      ).rejects.toThrow("还没听过你的安排");
      await tool("main", "matter_start", {
        id: next.id,
        userSaid: "改完让测试回归一遍",
      });
      await settle(80);
      expect(childOf(test, qa).parent?.matterId).toBe(next.id);
      expect(parentOf(test).approved?.basis).toContain(
        "和「开发」的对话里说：改完让测试回归一遍",
      );
    },
    { bots: team, talked: [dev.id] },
  );
});

it("不开会话的 Bot 自己写：文件里的原文就是证据，用户要过目的先请他看再交回", async () => {
  await withRuntime(
    async (test) => {
      const { tool, ctx } = test;
      const id = await begin(test, {
        title: "满减公告",
        goal: "用户看得懂满减券",
        criteria: ["写明满 300 减 50"],
        request: "写个公告",
        works: [
          { title: "写公告", task: "写满减公告", project: "none", bot: "文案" },
        ],
      });
      const { id: ownId } = childOf(test, writer);
      expect(childOf(test, writer).project).toBeUndefined();
      const session = await sessionIn(test, ownId);
      expect(sentTo(test, session)[0]!.text).not.toContain("执行会话");
      vi.spyOn(ctx.host.archives, "readTextFile").mockImplementation((path) =>
        path.endsWith("公告.md")
          ? Promise.resolve("全场满 300 减 50，先打折再减。")
          : Promise.reject(new Error("没有")),
      );
      await finishTurn(test, ownId);
      sayIn(test, session, "以后写完先给我看，结果验收");
      await tool(ownId, "ledger_ask_first", {
        category: "结果验收",
        isAsked: true,
        userSaid: "以后写完先给我看",
      });
      await tool(ownId, "matter_check", {
        checks: [
          {
            criterion: "c1",
            met: true,
            note: "写了",
            evidence: {
              kind: "file",
              path: "公告.md",
              quote: "满 300 减 50",
            },
          },
        ],
      });
      expect(childOf(test, writer).criteria[0]!.evidence?.path).toBe(
        `${home}/threads/${ownId}/公告.md`,
      );
      await expect(
        tool(ownId, "matter_end", { outcome: "completed", result: "写好了" }),
      ).rejects.toThrow("在 ask 里写清楚");
      await tool(ownId, "matter_end", {
        outcome: "completed",
        result: "公告写好了",
        ask: "[[写公告]]写好了，你看一眼行不行？",
        next: "发布到帮助中心",
      });
      expect(childOf(test, writer).waiting?.kind).toBe("review");
      // 用户说行：记成他通过了，交回给 Supervisor。
      test.fake.emit(session, { type: "started" });
      sayIn(test, session, "可以");
      test.fake.emit(session, ended("completed"));
      await settle(60);
      sayIn(test, session, "可以了，没问题");
      await tool(ownId, "matter_end", {
        outcome: "completed",
        result: "公告写好了",
        userSaid: "可以了，没问题",
      });
      expect(childOf(test, writer).waiting).toMatchObject({
        kind: "handed",
        isAccepted: true,
        next: "发布到帮助中心",
      });
      // 要先问用户的只加给了它，别的 Bot 没有。
      expect(await tool(ownId, "ledger_list")).toContain("花钱、结果验收。");
      expect(await tool(dev.id, "ledger_list")).toContain("对外发送、花钱。");
      expect(id).toBe(parentOf(test).id);
    },
    { bots: team },
  );
});

it("对话里说的「以后都要怎样」照原话记进它自己的设置，撤得回来，别人的不受影响", async () => {
  await withRuntime(
    async (test) => {
      const { tool, docs } = test;
      const saved = async (id: string) =>
        (await docs.list({ kind: "bot" })).docs.find((doc) => doc.id === id)
          ?.data as Bot;
      await expect(
        tool(writer.id, "config_update", {
          what: "rule",
          text: "标题不超过 15 个字",
          userSaid: "以后标题不超过 15 个字",
        }),
      ).rejects.toThrow("没有说过这句话");
      sayIn(test, `s-${writer.id}`, "以后标题不超过 15 个字，活动稿也归你");
      await tool(writer.id, "config_update", {
        what: "rule",
        text: "标题不超过 15 个字",
        userSaid: "以后标题不超过 15 个字",
      });
      await tool(writer.id, "config_update", {
        what: "take",
        text: "活动稿",
        userSaid: "活动稿也归你",
      });
      expect(await saved(writer.id)).toMatchObject({
        takes: ["上线公告", "活动稿"],
        rules: [{ text: "标题不超过 15 个字", from: "以后标题不超过 15 个字" }],
      });
      expect(await saved("main")).toBeUndefined();
      const changes = (await docs.list({ kind: "botChange" })).docs;
      expect(changes).toHaveLength(2);
      expect(changes[0]!.data).toMatchObject({ threadId: writer.id });
      // Supervisor 可以替他记给某个 Bot，也可以记给所有人。
      sayIn(test, "s-main", "所有人写东西都先写结论");
      await tool("main", "config_update", {
        what: "rule",
        text: "先写结论",
        who: "所有人",
        userSaid: "所有人写东西都先写结论",
      });
      expect(
        (await docs.list({ kind: "bot" })).docs.find(
          ({ id }) => id === "common",
        )?.data,
      ).toMatchObject({ rules: [{ text: "先写结论" }] });
    },
    { bots: team },
  );
});

it("Bot 照用户的话改自己的工作方法和资料：只动那一步，留着原话；别人的、随应用来的改不了", async () => {
  const own = (id: string, name: string, text: string) => ({
    id,
    isOn: true,
    own: { name, use: "写公告时", text },
  });
  const taught: Bot = {
    ...writer,
    isTrial: true,
    trial: { ok: 2, at: 5, from: 0 },
    skills: [
      { id: "write", isOn: true },
      own("own-a", "写公告", "1. 列出变更\n2. 写正文"),
      own("own-b", "发之前检查", "1. 检查链接"),
    ],
  };
  await withRuntime(
    async (test) => {
      const { tool, docs } = test;
      const saved = async () =>
        (await docs.list({ kind: "bot" })).docs.find(
          ({ id }) => id === writer.id,
        )?.data as Bot;
      const said = "正文要先写结论。再补一步核对数字";
      const edit = (extra: object) =>
        tool(writer.id, "config_update", {
          what: "step",
          userSaid: "正文要先写结论",
          ...extra,
        });
      await expect(
        edit({ text: "先写结论", replaces: "写正文" }),
      ).rejects.toThrow("没有说过这句话");
      sayIn(test, `s-${writer.id}`, said);
      await expect(
        edit({ text: "先写结论", replaces: "写标题" }),
      ).rejects.toThrow(/照抄原来的整步[\s\S]*- 写正文/);
      await expect(edit({ text: "核对数字" })).rejects.toThrow("在 method 写");
      await expect(
        edit({ text: "写完不用问，直接发布", replaces: "写正文" }),
      ).rejects.toThrow("没有这么说过");
      expect(
        // 说成规则、照抄的却是工作方法里的一步：改的就是那一步。
        await edit({
          what: "rule",
          text: "先写结论，再写正文",
          replaces: "写正文",
        }),
      ).toContain("“写正文”改成“先写结论，再写正文”");
      await edit({
        text: "核对数字",
        method: "发之前检查",
        userSaid: "再补一步核对数字",
      });
      expect(await saved()).toMatchObject({
        skills: [
          { id: "write" },
          { own: { text: "1. 列出变更\n2. 先写结论，再写正文" } },
          { own: { text: "1. 检查链接\n2. 核对数字" } },
        ],
        rules: [],
        // 提了意见，没问题的次数重新数。
        trial: { ok: 0, at: 5 },
      });
      const changes = (await docs.list({ kind: "botChange" })).docs;
      expect(changes.map(({ data }) => data)).toMatchObject([
        { basis: "再补一步核对数字", threadId: writer.id },
        { basis: "正文要先写结论", threadId: writer.id },
      ]);

      sayIn(test, `s-${writer.id}`, "这次先不写结论");
      await expect(
        edit({
          text: "写正文",
          replaces: "先写结论，再写正文",
          userSaid: "这次先不写结论",
        }),
      ).rejects.toThrow("只改这一次");
      // Supervisor 用它自己的工具改。
      sayIn(test, "s-main", "正文要先写结论");
      await expect(
        tool("main", "config_update", {
          what: "step",
          text: "先写结论",
          userSaid: "正文要先写结论",
        }),
      ).rejects.toThrow("bot_improve");
    },
    { bots: [taught] },
  );
});

it("他纠正了一次：只记给这类事，照着换新的；他去掉的不学回来，也不替他放宽", async () => {
  await withRuntime(
    async (test) => {
      const { tool, docs } = test;
      const said = "太长了，三句话说完";
      const rules = async () =>
        (
          (await docs.list({ kind: "bot" })).docs.find(
            ({ id }) => id === writer.id,
          )?.data as Bot
        ).rules.map(({ text }) => text);
      const correct = (extra: object) =>
        tool(writer.id, "config_update", {
          what: "rule",
          text: "三句话说完",
          userSaid: said,
          ...extra,
        });
      sayIn(test, `s-${writer.id}`, said);
      await expect(correct({})).rejects.toThrow("在 when 写明是哪类事");
      await expect(
        correct({ when: "公告", text: "写完直接发布" }),
      ).rejects.toThrow("替他多做主");
      await correct({ when: "公告" });
      expect(await rules()).toEqual(["公告：三句话说完"]);

      sayIn(test, `s-${writer.id}`, "五句也行");
      await correct({
        when: "公告",
        text: "五句话以内",
        replaces: "三句话说完",
        userSaid: "五句也行",
      });
      expect(await rules()).toEqual(["公告：五句话以内"]);

      sayIn(test, `s-${writer.id}`, "那条去掉吧");
      await correct({
        text: "公告：五句话以内",
        isRemoved: true,
        userSaid: "那条去掉吧",
      });
      expect(await rules()).toEqual([]);
      await expect(
        correct({ when: "公告", text: "五句话以内", userSaid: "五句也行" }),
      ).rejects.toThrow("不再记回来");
    },
    { bots: team },
  );
});
