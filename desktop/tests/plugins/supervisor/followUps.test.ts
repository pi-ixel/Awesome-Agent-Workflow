/** 迭代 1 验收用例里的 A–E 组（docs/super-agent/iteration-1-design.md）。 */
import { expect, it } from "vitest";
import {
  groupOf,
  needsYou,
  statusText,
} from "../../../src/plugins/supervisor/followUps/state.ts";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import {
  api,
  createHarness,
  ended,
  oldSession,
  settle,
  web,
} from "./harness.ts";

const traceOf = (item: {
  readonly trace: readonly { readonly text: string }[];
}) => item.trace.map(({ text }) => text).join("\n");

// ---- 主流程 ----

it("A1 Supervisor 整理出等你确认的跟进项，不新建会话，也没有派发工具", async () => {
  const test = createHarness();
  const message = await test.tools.runChatTool("follow_up_propose", {
    unsure: "没找到相关会话",
    title: "修登录页报错",
    goal: "登录页点提交时报 500",
    criteria: "登录测试通过",
    project: "web",
    reason: "报错来自 web 项目",
    request: "把登录页的报错修了，测试通过才算完",
  });
  const [item] = test.store.getState().items;
  expect(item).toMatchObject({
    status: "proposed",
    goal: "登录页点提交时报 500",
    criteria: "登录测试通过",
    project: web,
    reason: "报错来自 web 项目",
    origin: "你说：把登录页的报错修了，测试通过才算完",
  });
  expect(message).toContain(item!.id);
  await settle();
  expect(test.opened).toEqual([]);
  await expect(
    test.tools.runChatTool("follow_up_start", { id: item!.id }),
  ).rejects.toThrow("未知工具");
});

it("A1b 用户说了直接开始也只整理，等人点开始；依据分成读过的会话和拿不准的事", async () => {
  const test = createHarness({
    sessions: [
      oldSession("a", { title: "修登录页" }),
      oldSession("mine", {
        title: "下一步规划",
        project: pathKey("C:/data/supervisor"),
        isSupervisor: true,
      }),
    ],
  });
  const message = await test.tools.runChatTool("follow_up_propose", {
    title: "修登录页报错",
    goal: "登录页点提交时报 500",
    criteria: "登录测试通过",
    project: "web",
    request: "把登录页的报错修了，直接开始",
    sources: [
      { sessionId: "a", said: "报错出在提交接口" },
      { sessionId: "mine", said: "你说过先修登录" },
    ],
    unsure: "后端那边的改动还没找到",
    start: true,
  });
  const [item] = test.store.getState().items;
  expect(message).toContain("等用户确认");
  await settle();
  expect(item).toMatchObject({
    status: "proposed",
    sources: [
      { title: "修登录页", said: "报错出在提交接口" },
      { title: "下一步规划", said: "你说过先修登录", isOwn: true },
    ],
    unsure: "后端那边的改动还没找到",
  });
  expect(item!.sources![0]).not.toHaveProperty("isOwn");
  expect(test.opened).toEqual([]);
  const view = await test.tools.runChatTool("follow_up_get", { id: item!.id });
  expect(view).toContain("依据（会话「修登录页」）：报错出在提交接口");
  expect(view).toContain("依据（你和用户的对话「下一步规划」）");
  expect(view).toContain("拿不准：后端那边的改动还没找到");

  // 不写依据的不收；找不到的会话不收。
  await expect(
    test.tools.runChatTool("follow_up_propose", {
      title: "整理文档",
      goal: "整理文档",
      criteria: "",
      request: "整理文档",
    }),
  ).rejects.toThrow("sources");
  await expect(
    test.tools.runChatTool("follow_up_propose", {
      title: "整理文档",
      goal: "整理文档",
      criteria: "",
      request: "整理文档",
      sources: [{ sessionId: "nope", said: "随便" }],
    }),
  ).rejects.toThrow("没有找到会话 nope");
});

it("A1c 以前写成一段文字的依据，读出来拆成会话和拿不准的事", () => {
  const saved = JSON.stringify({
    version: 1,
    items: [
      {
        id: "f1",
        title: "做完坦克大战",
        status: "proposed",
        trace: [],
        basis:
          "需求确认：单文件、4 关\n上次的会话：读完文档就停了\n拿不准：停下的原因",
      },
    ],
  });
  expect(createHarness({ saved }).item("f1")).toMatchObject({
    sources: [
      { title: "需求确认", said: "单文件、4 关" },
      { title: "上次的会话", said: "读完文档就停了" },
    ],
    unsure: "停下的原因",
  });
});

it("A2 开始后只新建一个会话，发出目标和完成标准", async () => {
  const test = createHarness();
  const id = await test.engine.create(
    {
      title: "修登录页报错",
      goal: "点提交报 500",
      criteria: "登录测试通过",
      project: web,
    },
    "user",
  );
  await test.engine.start(id);
  await settle();
  expect(test.opened).toHaveLength(1);
  expect(test.sent).toHaveLength(1);
  expect(test.sent[0]!.text).toContain("点提交报 500");
  expect(test.sent[0]!.text).toContain("完成标准：登录测试通过");
  expect(test.item(id)).toMatchObject({
    status: "running",
    approved: { goal: "点提交报 500", criteria: "登录测试通过" },
    session: { sessionId: "s-1" },
  });
  // 程序发的第一条消息不算人介入。
  expect(test.item(id).trace.some((entry) => entry.isIntervention)).toBe(false);
});

it("A3 会话在对话里回复，停下后待你查看，不自动完成", async () => {
  const test = createHarness();
  const id = await test.begin("修登录页报错");
  // 派发的内容不再要求用工具汇报，也不说用户不看会话。
  const [first] = test.sent;
  expect(JSON.stringify(first)).not.toMatch(/follow_up_report|用户不看会话/);
  test.setItems("s-1", [
    { kind: "user", text: "修登录页报错" },
    { kind: "assistant", text: "已修复，12 个登录测试通过。" },
  ]);
  expect(test.item(id).status).toBe("running");
  test.emit("s-1", ended("completed"));
  await settle();
  expect(test.item(id)).toMatchObject({
    status: "review",
    result: { text: "已修复，12 个登录测试通过。", isReported: false },
  });
  expect(statusText(test.item(id))).toBe("待你查看");
  expect(test.needsUser).toEqual([id]);
});

it("A4 完成后进入已结束，过程从建议到结束都在", async () => {
  const test = createHarness();
  const id = await test.begin("修登录页报错");
  test.emit("s-1", ended("completed"));
  await settle();
  await test.engine.complete(id);
  const item = test.item(id);
  expect(item).toMatchObject({ status: "done", outcome: "completed" });
  const text = traceOf(item);
  for (const step of ["新建跟进项", "确认开始", "新建会话", "停下", "完成"])
    expect(text).toContain(step);
});

it("A5 没选项目时不能开始，选好后可以", async () => {
  const test = createHarness();
  const message = await test.tools.runChatTool("follow_up_propose", {
    unsure: "没找到相关会话",
    title: "整理文档",
    goal: "整理文档",
    criteria: "",
    reason: "",
    request: "整理文档",
  });
  expect(message).toContain("还没有项目");
  const { id } = test.store.getState().items[0]!;
  await test.engine.start(id);
  await settle();
  expect(test.item(id).status).toBe("proposed");
  expect(test.opened).toEqual([]);
  await test.engine.edit(id, { project: api }, "user");
  await test.engine.start(id);
  await settle();
  expect(test.opened[0]!.workspacePath).toBe(api);
});

// ---- 人的操作 ----

it("B1 手动新建的和 Supervisor 建的一样能开始", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  expect(test.item(id).status).toBe("running");
  expect(test.sent).toHaveLength(1);
});

it("B2 会话收到的是修改后的内容；确认后 Supervisor 不能再改", async () => {
  const test = createHarness();
  const id = await test.engine.create(
    { title: "升级依赖", goal: "旧目标", criteria: "旧标准", project: web },
    "supervisor",
  );
  await test.engine.edit(id, { goal: "新目标", criteria: "新标准" }, "user");
  await test.engine.start(id);
  await settle();
  expect(test.sent[0]!.text).toContain("新目标");
  expect(test.sent[0]!.text).toContain("新标准");
  expect(test.sent[0]!.text).not.toContain("旧");
  await expect(
    test.tools.runChatTool("follow_up_update", { id, goal: "别的" }),
  ).rejects.toThrow("只有用户能修改");
});

it("B3 暂停停下会话，继续时用原会话，两次操作都有记录", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  await test.engine.pause(id);
  await settle();
  expect(test.cancelled).toEqual(["s-1"]);
  expect(test.item(id).status).toBe("paused");
  await test.engine.resume(id);
  await settle();
  expect(test.item(id).status).toBe("running");
  expect(test.opened.at(-1)!.resumeSessionId).toBe("s-1");
  expect(test.sent.map(({ sessionId }) => sessionId)).toEqual(["s-1", "s-1"]);
  expect(test.sent[1]!.text).toContain("继续完成刚才的工作");
  expect(traceOf(test.item(id))).toContain("暂停");
  expect(traceOf(test.item(id))).toContain("继续执行");
});

it("会话还没建好就暂停再继续，不会建出第二个会话", async () => {
  const test = createHarness();
  const id = await test.engine.create(
    { title: "升级依赖", project: web },
    "user",
  );
  await test.engine.start(id);
  await test.engine.pause(id);
  await test.engine.resume(id);
  await settle();
  expect(test.opened.filter((item) => !item.resumeSessionId)).toHaveLength(1);
  expect(test.sent).toHaveLength(1);
  expect(test.item(id).status).toBe("running");
});

it("B4 停下后在会话里追加消息：回到运行中，记一次介入", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  test.emit("s-1", ended("completed"));
  await settle();
  test.setItems("s-1", [{ kind: "user", text: "顺便改下版本号" }]);
  test.emit("s-1", { type: "started" });
  await settle();
  expect(test.item(id).status).toBe("running");
  const interventions = test
    .item(id)
    .trace.filter((entry) => entry.isIntervention);
  expect(interventions).toHaveLength(1);
  expect(interventions[0]!.text).toContain("顺便改下版本号");
});

it("在会话里点停止：变为已暂停并记一次介入；引导接着跑的不算", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  test.emit("s-1", ended("cancelled"));
  test.emit("s-1", { type: "started" });
  await settle();
  expect(test.item(id).status).toBe("running");
  test.emit("s-1", ended("cancelled"));
  await settle();
  expect(test.item(id).status).toBe("paused");
  expect(test.item(id).trace.at(-1)).toMatchObject({ isIntervention: true });
});

it("B5 放弃运行中的：会话停止，标明放弃，会话关联保留", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  await test.engine.drop(id);
  await settle();
  expect(test.cancelled).toEqual(["s-1"]);
  expect(test.item(id)).toMatchObject({
    status: "done",
    outcome: "dropped",
    session: { sessionId: "s-1" },
  });
});

// ---- 会话异常 ----

it("C1 会话等授权时归到需要我，处理完回到运行中", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  test.setActivity("s-1", "waiting");
  await settle();
  expect(test.item(id)).toMatchObject({
    status: "attention",
    attention: "waiting",
  });
  expect(groupOf(test.item(id))).toBe("need");
  test.setActivity("s-1", "running");
  await settle();
  expect(test.item(id).status).toBe("running");
});

it("C2 会话出错时能看到原因，重试用同一个会话", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  test.emit("s-1", ended("failed", "网络断开"));
  await settle();
  expect(test.item(id)).toMatchObject({
    status: "attention",
    attention: "failed",
    note: "网络断开",
  });
  await test.engine.retry(id);
  await settle();
  expect(test.opened.at(-1)!.resumeSessionId).toBe("s-1");
  expect(test.item(id).status).toBe("running");
});

it("C3 消息没发出去时保留会话，重新发送的是完整内容", async () => {
  const test = createHarness();
  test.flags.canSend = false;
  const id = await test.begin("升级依赖");
  expect(test.item(id)).toMatchObject({
    status: "attention",
    attention: "unsent",
    session: { sessionId: "s-1" },
  });
  expect(test.item(id).note).not.toBe("");
  test.flags.canSend = true;
  await test.engine.retry(id);
  await settle();
  expect(test.opened.filter((item) => !item.resumeSessionId)).toHaveLength(1);
  expect(test.sent).toHaveLength(1);
  expect(test.sent[0]!.text).toContain("升级依赖");
});

it("C4 连续点两次开始只派发一次", async () => {
  const test = createHarness();
  const id = await test.engine.create(
    { title: "升级依赖", project: web },
    "user",
  );
  await Promise.all([test.engine.start(id), test.engine.start(id)]);
  await settle();
  expect(test.opened).toHaveLength(1);
  expect(test.sent).toHaveLength(1);
});

it("C5 什么都没说就停下时，显示已停下", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  test.emit("s-1", ended("completed"));
  await settle();
  expect(test.item(id)).toMatchObject({ status: "review" });
  expect(statusText(test.item(id))).toBe("已停下");
});

// ---- 排队 ----

it("D1 同项目的排队，前一条结束后按先后自动开始", async () => {
  const test = createHarness();
  const first = await test.begin("第一件");
  const second = await test.begin("第二件");
  const third = await test.begin("第三件");
  expect(test.item(second).status).toBe("queued");
  expect(test.engine.blockerOf(test.item(second))?.title).toBe("第一件");
  test.emit("s-1", ended("completed"));
  await settle();
  // 待验收仍占着项目。
  expect(test.item(second).status).toBe("queued");
  await test.engine.complete(first);
  await settle();
  expect(test.item(second).status).toBe("running");
  expect(test.item(third).status).toBe("queued");
  expect(test.opened).toHaveLength(2);
});

it("D1 项目里别的会话在运行时也排队；Supervisor 自己的对话不算", async () => {
  const test = createHarness();
  test.setActivity("chat", "running", web, { isEphemeral: true });
  test.setActivity("manual", "running");
  const id = await test.begin("第一件");
  expect(test.item(id).status).toBe("queued");
  expect(test.engine.blockerOf(test.item(id))?.title).toBe("手动开的会话");
  test.setActivity("manual", "completed");
  await settle();
  expect(test.item(id).status).toBe("running");
});

it("D2 立即开始不等前面的", async () => {
  const test = createHarness();
  await test.begin("第一件");
  const second = await test.begin("第二件");
  await test.engine.start(second, true);
  await settle();
  expect(test.item(second).status).toBe("running");
  expect(test.opened).toHaveLength(2);
});

it("D3 不同项目互不等待", async () => {
  const test = createHarness();
  const first = await test.begin("第一件");
  const second = await test.begin("第二件", api);
  expect([first, second].map((id) => test.item(id).status)).toEqual([
    "running",
    "running",
  ]);
});

// ---- 保存与恢复 ----

it("E1b 设置里关掉又打开：还在跑的接着跟，停下了的标成中断", async () => {
  const before = createHarness();
  const live = await before.begin("还在跑");
  const gone = await before.begin("已停下", api);
  before.engine.dispose();

  const after = createHarness({
    saved: before.saved(),
    reloaded: { isLive: (item) => item.id === live },
  });
  await settle();
  expect(after.item(live).status).toBe("running");
  expect(after.item(gone)).toMatchObject({
    status: "paused",
    isInterrupted: true,
  });
  expect(traceOf(after.item(gone))).toContain("Supervisor 关闭期间");
  // 接着跟：这一轮结束就转成待验收。
  after.emit("s-1", ended("completed"));
  await settle();
  expect(after.item(live).status).toBe("review");
});

it("E1 运行中退出再打开：已中断，不自动派发，排队的也不开始", async () => {
  const before = createHarness();
  const first = await before.begin("第一件");
  const second = await before.begin("第二件");
  before.flags.isExiting = true;
  before.emit("s-1", ended("cancelled"));
  await settle();
  before.engine.dispose();

  const after = createHarness({ saved: before.saved() });
  await after.engine.pump();
  await settle();
  expect(after.item(first)).toMatchObject({
    status: "paused",
    isInterrupted: true,
    session: { sessionId: "s-1" },
  });
  expect(traceOf(after.item(first))).toContain("确认开始");
  expect(traceOf(after.item(first))).toContain("应用退出");
  expect(after.item(second).status).toBe("queued");
  expect(after.opened).toEqual([]);

  await after.engine.drop(first);
  await settle();
  expect(after.item(second).status).toBe("running");
});

it("E4 保存失败：撤回这次改动，不派发，并说明原因", async () => {
  let isBroken = false;
  const test = createHarness({
    write: () =>
      isBroken ? Promise.reject(new Error("磁盘已满")) : Promise.resolve(),
  });
  const id = await test.engine.create(
    { title: "升级依赖", project: web },
    "user",
  );
  isBroken = true;
  await expect(test.engine.start(id)).rejects.toThrow("磁盘已满");
  await settle();
  expect(test.item(id).status).toBe("proposed");
  expect(test.opened).toEqual([]);
  expect(test.store.getState().error).toContain("磁盘已满");
});

it("E4 记录损坏：只读，不覆盖原记录", async () => {
  const saved = '{"version":1,"items":[{"id":"a"}]}';
  const test = createHarness({ saved });
  expect(test.store.getState().loadError).toContain("第 1 条记录");
  await expect(
    test.engine.create({ title: "升级依赖" }, "user"),
  ).rejects.toThrow("只能查看");
  expect(test.saved()).toBe(saved);
});

it("Supervisor 查到的状态和跟进项一致", async () => {
  const test = createHarness();
  const id = await test.begin("第一件");
  await test.begin("第二件");
  const list = await test.tools.runChatTool("follow_up_list", {});
  expect(list).toContain("共 2 条");
  expect(list).toContain("第一件（运行中 · web · 最近变化");
  expect(list).toContain("等待「第一件」");
  expect(await test.tools.runChatTool("follow_up_get", { id })).toContain(
    "确认开始",
  );
});

it("用会话最后说的一句当进展，停下后保留", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  // 内容已经发出，「正在启动会话」就不再成立。
  expect(test.engine.progressOf(test.item(id))).toBe("");
  test.setItems("s-1", [
    { kind: "user", text: "升级依赖" },
    { kind: "assistant", text: "先看一下现有版本。" },
  ]);
  expect(test.engine.progressOf(test.item(id))).toBe("先看一下现有版本。");
  expect(await test.tools.runChatTool("follow_up_list", {})).toContain(
    "进展：先看一下现有版本。",
  );
  test.emit("s-1", ended("cancelled"));
  await settle();
  expect(test.item(id)).toMatchObject({
    status: "paused",
    note: "先看一下现有版本。",
  });
  // 自己停下的不催，出错的才算要你动手。
  expect(needsYou(test.item(id))).toBe(false);
  await test.engine.resume(id);
  await settle();
  test.emit("s-1", ended("failed", "网络断开"));
  await settle();
  expect(needsYou(test.item(id))).toBe(true);
});

it("没有进展可说时显示正在做的一步；验收后会话不再标未读", async () => {
  const test = createHarness();
  const id = await test.begin("升级依赖");
  expect(test.engine.doingOf(test.item(id))).toBe("");
  test.setItems("s-1", [
    { kind: "user", text: "升级依赖" },
    { kind: "tool", toolKind: "execute", title: "npm outdated" },
  ]);
  expect(test.engine.doingOf(test.item(id))).toBe("正在运行 npm outdated");
  test.emit("s-1", ended("completed"));
  await settle();
  expect(test.readSessions).toEqual([]);
  await test.engine.complete(id);
  expect(test.readSessions).toEqual(["s-1"]);
});

it("会话提问后停下：问题就是它最后说的，回复后继续", async () => {
  const test = createHarness();
  const id = await test.begin("加铂金会员");
  test.setItems("s-1", [
    { kind: "user", text: "加铂金会员" },
    { kind: "assistant", text: "铂金打几折：85 折还是 88 折？" },
  ]);
  test.emit("s-1", ended("completed"));
  await settle();
  expect(test.item(id)).toMatchObject({
    status: "review",
    result: { text: "铂金打几折：85 折还是 88 折？" },
  });
  expect(test.needsUser).toEqual([id]);
  await test.engine.reply(id, "85 折");
  await settle();
  expect(test.item(id).status).toBe("running");
  expect(test.item(id).trace.at(-1)).toMatchObject({
    kind: "user",
    text: "回复：85 折",
  });
  expect(test.item(id).trace.at(-1)!.isIntervention).toBeUndefined();
});

it("以前记成等你回答的，读出来按停下处理", async () => {
  const test = createHarness();
  const id = await test.begin("加铂金会员");
  const saved = JSON.parse(test.saved() ?? "null") as {
    items: Record<string, unknown>[];
  };
  saved.items = saved.items.map((item) =>
    item.id === id
      ? {
          ...item,
          status: "attention",
          attention: "waiting",
          isAsking: true,
          note: "打几折？",
          pendingLook: "asking",
        }
      : item,
  );
  const reopened = createHarness({ saved: JSON.stringify(saved) });
  expect(reopened.item(id)).toMatchObject({
    status: "review",
    result: { text: "打几折？", isReported: false },
    pendingLook: "stopped",
  });
});
