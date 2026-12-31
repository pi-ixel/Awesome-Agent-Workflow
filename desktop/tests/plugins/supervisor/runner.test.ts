import { afterEach, expect, test } from "vitest";
import {
  api,
  createHarness,
  ended,
  oldSession,
  quoting,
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

const two = (first: object = {}, second: object = {}) => ({
  works: [
    {
      title: "写接口",
      task: "写接口",
      project: "api",
      criteria: [1],
      ...first,
    },
    {
      title: "写页面",
      task: "写页面",
      project: "web",
      criteria: [2],
      ...second,
    },
  ],
});

test("开始后按项目开会话，交代里有目标、标准、别的会话负责什么", async () => {
  const sv = await setup();
  await sv.begin(two());
  expect(sv.opened.map(({ workspacePath }) => workspacePath)).toEqual([
    api,
    web,
  ]);
  const [first] = sv.sent;
  expect(first!.display?.visible).toBe("写接口");
  expect(first!.display?.source).toBe("supervisor");
  for (const part of ["满 300 减 50", "测试全部通过", "写页面（D:/work/web）"])
    expect(first!.text).toContain(part);
});

test("同一个项目同时只有一个会话在改，做完一个再开下一个；只看不改的不用等", async () => {
  const sv = await setup();
  await sv.begin({
    works: [
      { title: "写接口", task: "写", project: "web", criteria: [1] },
      { title: "写页面", task: "写", project: "web", criteria: [2] },
      { title: "查日志", task: "查", project: "web", isReadOnly: true },
    ],
  });
  expect(sv.matter().works.map(({ status }) => status)).toEqual([
    "running",
    "queued",
    "running",
  ]);
  sv.reply("s-1", "写完了");
  await settle();
  // 停下就不再占着项目，等不等由先后关系说。
  expect(sv.matter().works[1]!.status).toBe("running");
});

test("要等前一项的，前一项确认做完才开始", async () => {
  const sv = await setup();
  await sv.begin(two({}, { after: [1] }));
  sv.reply("s-1", "写完了");
  await settle();
  expect(sv.opened).toHaveLength(1);
  await sv.tool("work_done", {
    matterId: sv.matter().id,
    workId: sv.matter().works[0]!.id,
    summary: "接口是 /discount",
  });
  await settle();
  expect(sv.opened).toHaveLength(2);
  expect(sv.sent.at(-1)!.text).toContain("已做完，接口是 /discount");
});

test("会话停下时告诉 Supervisor，带上用户这期间在会话里说的话", async () => {
  const sv = await setup();
  await sv.begin();
  sv.add("s-1", said("满减只给会员"));
  sv.reply("s-1", "改成只给会员了");
  await settle();
  expect(sv.events).toMatchObject([
    { event: { kind: "stopped", userSaid: ["满减只给会员"] } },
  ]);
  expect(sv.matter().trace.at(-1)).toMatchObject({
    by: "user",
    text: "在会话里说：满减只给会员",
  });
  expect(sv.matter().works[0]!.reply).toBe("改成只给会员了");
});

test("会话还在忙时要说的话先放着，停下后自动发；几句合成一条", async () => {
  const sv = await setup();
  const { id } = await sv.begin();
  const say = (text: string) => sv.tool("work_say", { matterId: id, text });
  expect(await say("加一个用例")).toContain("等它停下");
  await say("再改下命名");
  expect(sv.sent).toHaveLength(1);
  sv.reply("s-1", "写完了");
  await settle();
  expect(sv.sent.at(-1)!.display?.visible).toBe("加一个用例\n\n再改下命名");
  expect(sv.matter().works[0]!.outbox).toBeUndefined();
  // 话已经接着发出去了，不用叫 Supervisor 来看。
  expect(sv.events).toEqual([]);
});

test("用户又说了话，放着的作废，由 Supervisor 重新想", async () => {
  const sv = await setup();
  const { id } = await sv.begin();
  await sv.tool("work_say", { matterId: id, text: "加一个用例" });
  sv.add("s-1", said("先别加用例"));
  sv.reply("s-1", "好");
  await settle();
  expect(sv.sent).toHaveLength(1);
  expect(sv.events[0]!.event).toMatchObject({
    dropped: "加一个用例",
    userSaid: ["先别加用例"],
  });
});

test("用户正看着会话时不插话，离开后发出，也可以由他点发送或不发", async () => {
  const sv = await setup();
  const { id } = await sv.begin();
  sv.reply("s-1", "写完了");
  await settle();
  sv.viewing.setState({ sessionId: "s-1" });
  expect(await sv.tool("work_say", { matterId: id, text: "补测试" })).toContain(
    "正看着",
  );
  expect(sv.sent).toHaveLength(1);
  sv.viewing.setState({ sessionId: null });
  await settle();
  expect(sv.sent).toHaveLength(2);

  sv.reply("s-1", "补了");
  await settle();
  sv.viewing.setState({ sessionId: "s-1" });
  const workId = sv.matter().works[0]!.id;
  await sv.tool("work_say", { matterId: id, text: "再补一个" });
  await sv.runner.sendNow(id, workId);
  expect(sv.sent.at(-1)!.display?.visible).toBe("再补一个");

  sv.reply("s-1", "补了");
  await settle();
  await sv.tool("work_say", { matterId: id, text: "不想发的" });
  await sv.runner.dropOutbox(id, workId);
  sv.viewing.setState({ sessionId: null });
  await settle();
  expect(sv.sent).toHaveLength(3);
});

test("着急的话先让它停下再说；用户正在里面说话时不打断", async () => {
  const sv = await setup();
  const { id } = await sv.begin();
  await sv.tool("work_say", { matterId: id, text: "方向错了", isUrgent: true });
  await settle();
  expect(sv.cancelled).toEqual(["s-1"]);
  expect(sv.sent.at(-1)!.display?.visible).toBe("方向错了");
  // 是程序让它停的，不算用户停下。
  expect(sv.matter().waiting).toBeUndefined();

  sv.add("s-1", said("我来说两句"));
  await sv.tool("work_say", { matterId: id, text: "停一下", isUrgent: true });
  expect(sv.cancelled).toHaveLength(1);
});

test("用户停下会话后不再推进；他直接在会话里说话就是接着做", async () => {
  const sv = await setup();
  await sv.begin();
  sv.emit("s-1", ended("cancelled"));
  await settle();
  expect(sv.matter()).toMatchObject({
    waiting: { kind: "stopped" },
    works: [{ status: "stopped" }],
  });
  expect(sv.events).toEqual([]);
  sv.emit("s-1", { type: "started" });
  await settle();
  expect(sv.matter().waiting).toBeUndefined();
  expect(sv.matter().works[0]!.status).toBe("running");
});

test("收了工的会话里用户又说了话：重新算在做，等着验收的先撤下，Supervisor 听得到", async () => {
  const sv = await setup();
  const { id } = await sv.begin();
  sv.reply("s-1", "写完了");
  await settle();
  const { id: workId } = sv.matter().works[0]!;
  await sv.tool("work_done", { matterId: id, workId, summary: "写好了" });
  await sv.actions.wait(id, { kind: "review", text: "看看", recordId: "r1" });
  sv.events.length = 0;

  sv.add("s-1", said("零头算在第一件上"));
  sv.emit("s-1", { type: "started" });
  await settle();
  // 又占着项目，别的会话不会同时去改。
  expect(sv.matter().works[0]!.status).toBe("running");
  expect(sv.matter().waiting).toBeUndefined();
  sv.reply("s-1", "改好了");
  await settle();
  expect(sv.events).toMatchObject([
    {
      event: {
        kind: "stopped",
        userSaid: ["零头算在第一件上"],
        isReviewWithdrawn: true,
      },
    },
  ]);
  expect(sv.matter().works[0]!.status).toBe("idle");
});

test("用户在会话里引用一段回复再问：经过里只记他写的，叫 Supervisor 来看时写明引用的是哪段", async () => {
  const sv = await setup();
  await sv.begin();
  sv.add("s-1", said(quoting("建议把门槛改成原价", "为什么？")));
  sv.reply("s-1", "因为更简单");
  await settle();
  const own = sv.matter().trace.filter(({ by }) => by === "user");
  expect(own.at(-1)?.text).toBe("在会话里说：为什么？");
  expect(sv.events.at(-1)?.event.userSaid).toEqual([
    "（引用的原文，不是他说的：「建议把门槛改成原价」）\n为什么？",
  ]);
});

test("收了工的会话动起来但用户没说话，当没发生过；正被别的事项用着的不算这里的", async () => {
  const sv = await setup();
  const { id } = await sv.begin();
  sv.reply("s-1", "写完了");
  await settle();
  const { id: workId } = sv.matter().works[0]!;
  await sv.tool("work_done", { matterId: id, workId, summary: "写好了" });
  await sv.actions.wait(id, { kind: "review", text: "看看" });
  sv.events.length = 0;
  sv.emit("s-1", { type: "started" });
  await settle();
  sv.emit("s-1", ended("completed"));
  await settle();
  expect(sv.matter()).toMatchObject({
    waiting: { kind: "review" },
    works: [{ status: "closed", note: "写好了" }],
  });
  expect(sv.events).toEqual([]);

  const { session } = sv.matter().works[0]!;
  await sv.matters.create({
    ...sv.matter(),
    id: "m-other",
    works: [{ ...sv.matter().works[0]!, status: "running", session: session! }],
  });
  sv.emit("s-1", { type: "started" });
  await settle();
  expect(sv.matter(id).works[0]!.status).toBe("closed");
});

test("会话在等授权时请用户去看，处理完自己接着走", async () => {
  const sv = await setup();
  await sv.begin();
  sv.setActivity("s-1", "waiting");
  await settle();
  expect(sv.matter()).toMatchObject({
    waiting: { kind: "session" },
    works: [{ status: "waiting" }],
  });
  sv.setActivity("s-1", "running");
  await settle();
  expect(sv.matter().waiting).toBeUndefined();
  expect(sv.matter().works[0]!.status).toBe("running");
});

test("两个会话同时等授权：处理完一个接着请他看另一个", async () => {
  const sv = await setup();
  await sv.begin(two());
  const [first, second] = sv.matter().works.map(({ id }) => id);
  sv.setActivity("s-1", "waiting");
  sv.setActivity("s-2", "waiting");
  await settle();
  expect(sv.matter().waiting).toMatchObject({ workId: first });
  await sv.actions.markSeen(sv.matter().id);
  sv.setActivity("s-1", "running");
  await settle();
  expect(sv.matter()).toMatchObject({
    waiting: { kind: "session", workId: second },
    isUnseen: true,
  });
  sv.setActivity("s-2", "running");
  await settle();
  expect(sv.matter().waiting).toBeUndefined();
  expect(sv.matter().isUnseen).toBeUndefined();
});

test("会话没打开成的，说一句就重新开始，话补进交代", async () => {
  const sv = await setup();
  sv.flags.openError = "Agent 连不上";
  const { id } = await sv.begin();
  expect(sv.matter().works[0]).toMatchObject({
    status: "failed",
    note: "Agent 连不上",
  });
  expect(sv.events).toMatchObject([{ event: { kind: "failed" } }]);
  sv.flags.openError = "";
  await sv.tool("work_say", { matterId: id, text: "再试一次" });
  await settle();
  expect(sv.sent[0]!.text).toContain("补充：再试一次");
  expect(sv.matter().works[0]!.status).toBe("running");
});

test("分出的会话带上原会话停下后的变化，原会话不动", async () => {
  const sv = await setup({
    sessions: [oldSession("old")],
    commits: [
      {
        hash: "abc1234",
        subject: "改了折扣",
        at: "2026-12-02",
        files: [],
      } as never,
    ],
  });
  sv.forkSupport.agent = true;
  await sv.begin({
    works: [
      {
        title: "写",
        task: "写",
        project: "web",
        how: "fork",
        sessionId: "old",
        reason: "它做过",
      },
    ],
  });
  expect(sv.forked).toMatchObject([{ sessionId: "old", title: "写" }]);
  expect(sv.sent[0]).toMatchObject({ sessionId: "f-1" });
  expect(sv.sent[0]!.text).toContain("项目里有这些变化");
  expect(sv.sent[0]!.text).toContain("分出来的");
});

test("接着用的会话收起来了的先取回来", async () => {
  const sv = await setup({ sessions: [oldSession("old")] });
  await sv.begin({
    works: [
      {
        title: "写",
        task: "写",
        project: "web",
        how: "continue",
        sessionId: "old",
        reason: "它做过",
      },
    ],
  });
  expect(sv.opened[0]!.resumeSessionId).toBe("old");
  expect(sv.unarchived).toEqual(["old"]);
  expect(
    sv.runner.isDispatched({
      workspacePath: web,
      sessionId: "old",
    }),
  ).toBe(true);
});

test("应用关过：发过交代的叫 Supervisor 看，没发出去的重新开始", async () => {
  const sv = await setup();
  await sv.begin(two({}, { after: [1] }));
  sv.fake.shutDown();
  sv.dispose();
  const again = await setup({ docs: sv.docs, fake: sv.fake });
  await settle();
  expect(again.events).toMatchObject([{ event: { kind: "interrupted" } }]);
  expect(again.matter().works[0]).toMatchObject({
    status: "idle",
    note: "应用关闭时还没做完",
  });
  await again.tool("work_say", {
    matterId: again.matter().id,
    workId: again.matter().works[0]!.id,
    text: "接着写",
  });
  // 接着原来的会话，不另开一个。
  expect(again.opened.at(-1)?.resumeSessionId).toBe("s-1");
  expect(again.sent.at(-1)!.display?.visible).toBe("接着写");
});

test("不做还没开始的一项：有别的在等它时要先安排好", async () => {
  const sv = await setup();
  await sv.begin(two({}, { after: [1] }));
  const { id, works } = sv.matter();
  sv.emit("s-1", ended("completed"));
  await settle();
  await sv.runner.stop(id, works[1]!.id, "supervisor", "用不上了");
  expect(sv.matter().works[1]).toMatchObject({
    status: "closed",
    note: "用不上了",
  });
});

test("用工作流做的：跑完叫 Supervisor 核对，在等用户时放到「等你」", async () => {
  const sv = await setup({ hasWorkflows: true });
  sv.workflow.control.outcome = { text: "写完了", evidence: "", reason: "" };
  const matter = await sv.begin({
    works: [
      {
        title: "写满减",
        task: "写",
        project: "web",
        how: "workflow",
        workflow: "dev/full",
      },
    ],
  });
  expect(sv.workflow.started).toMatchObject([
    { project: web, workflowId: "dev", entry: "full" },
  ]);
  sv.workflow.setRun("run-1", "waiting", "设计");
  await settle();
  expect(sv.matter().waiting).toMatchObject({ kind: "session" });
  await expect(
    sv.tool("work_say", { matterId: matter.id, text: "快点" }),
  ).rejects.toThrow("工作流");
  sv.workflow.setRun("run-1", "running", "开发");
  await settle();
  expect(sv.matter().waiting).toBeUndefined();
  sv.workflow.setRun("run-1", "completed");
  await settle();
  expect(sv.events).toMatchObject([{ event: { kind: "stopped" } }]);
  expect(sv.matter().works[0]).toMatchObject({
    status: "idle",
    reply: "写完了",
  });
});

test("停下由工作流做的那一项，运行也停", async () => {
  const sv = await setup({ hasWorkflows: true });
  const matter = await sv.begin({
    works: [
      {
        title: "写满减",
        task: "写",
        project: "web",
        how: "workflow",
        workflow: "轻量开发",
      },
    ],
  });
  sv.workflow.setRun("run-1", "running", "开发");
  await sv.runner.stop(matter.id, matter.works[0]!.id, "user");
  expect(sv.workflow.stopped).toEqual(["run-1"]);
  expect(sv.matter().works[0]!.status).toBe("stopped");
});

test("别的事项正占着同一个项目时，给闲着的老会话发话也先排队，等那边停下再发", async () => {
  const sv = await setup();
  const first = await sv.begin({
    title: "贺卡留言",
    works: [{ title: "改订单页", task: "改", project: "web" }],
  });
  sv.reply("s-1", "先改好了");
  await settle();
  const second = await sv.begin({
    title: "收货时间段",
    works: [{ title: "加时间段", task: "加", project: "web" }],
  });
  expect(sv.matter(second.id).works[0]!.status).toBe("running");

  expect(
    await sv.tool("work_say", { matterId: first.id, text: "改成 50 个字" }),
  ).toContain("等它停下");
  expect(sv.sent.filter(({ sessionId }) => sessionId === "s-1")).toHaveLength(
    1,
  );
  expect(sv.matter(first.id).works[0]!.outbox).toMatchObject({
    reason: "busy",
    text: "改成 50 个字",
  });

  sv.reply("s-2", "时间段改好了");
  await settle();
  expect(sv.sent.filter(({ sessionId }) => sessionId === "s-1")).toHaveLength(
    2,
  );
  expect(sv.sent.at(-1)!.display?.visible).toBe("改成 50 个字");
  expect(sv.matter(first.id).works[0]!.outbox).toBeUndefined();
});

test("停下一个正在改项目的会话时，等它真正退出来才启动同一个项目里排队的会话", async () => {
  const sv = await setup();
  const first = await sv.begin({
    title: "收货时间段",
    works: [{ title: "改接口", task: "改", project: "api" }],
  });
  const second = await sv.begin({
    title: "贺卡留言",
    works: [{ title: "加留言", task: "加", project: "api" }],
  });
  expect(sv.matter(second.id).works[0]!.status).toBe("queued");

  // 模拟真实 Agent：cancel 发出后会话还要一小会儿才停稳。
  sv.fake.service.conversation.cancel = () => {
    sv.cancelled.push("s-1");
  };
  await sv.runner.stop(first.id, first.works[0]!.id, "user", "不做了");
  await settle();
  expect(sv.cancelled).toEqual(["s-1"]);
  expect(sv.matter(second.id).works[0]!.status).toBe("queued");

  sv.emit("s-1", ended("cancelled"));
  await settle();
  expect(sv.matter(second.id).works[0]!.status).toBe("running");
});
