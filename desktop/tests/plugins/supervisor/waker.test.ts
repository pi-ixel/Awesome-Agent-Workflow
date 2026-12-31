import { createStore } from "zustand/vanilla";
import { afterEach, expect, test } from "vitest";
import type {
  EndedTurn,
  ThreadsState,
  TurnLimit,
} from "../../../src/plugins/supervisor/threads/threads.ts";
import { askRules } from "../../../src/plugins/supervisor/ledger/ledger.ts";
import type { WorkEvent } from "../../../src/plugins/supervisor/works/runner.ts";
import {
  createWaker,
  type WakeUsage,
} from "../../../src/plugins/supervisor/works/wake.ts";
import { createHarness, ended, settle, type Harness } from "./harness.ts";

const closing: (() => void)[] = [];
afterEach(() => closing.splice(0).forEach((close) => close()));

/** 事项已经开始、会话停下了，Supervisor 该来看。 */
async function setup(
  settings: ReturnType<Parameters<typeof createWaker>[0]["settings"]> = {
    isAuto: true,
    dailyLimit: 40,
  },
  startsDirectly = false,
) {
  const sv: Harness = await createHarness();
  await sv.begin();
  sv.reply("s-1", "做完了");
  await settle();
  const store = createStore<ThreadsState>(() => ({
    threads: {},
    isLoaded: true,
    opening: [],
    errors: {},
    running: [],
    asking: [],
  }));
  const asked: {
    readonly id: string;
    readonly visible: string;
    readonly folded: string;
  }[] = [];
  const limits: (TurnLimit | undefined)[] = [];
  const needs: string[] = [];
  const control = {
    usage: null as WakeUsage | null,
    answer: (): Promise<unknown> => Promise.resolve(),
  };
  const waker = createWaker({
    matters: sv.matters,
    actions: sv.actions,
    threads: {
      store,
      isRunning: (id) => store.getState().running.includes(id),
      ensure: (id, title) =>
        Promise.resolve({ id, title, segments: [], updatedAt: 0 }),
      ask: async (id, { visible, folded }, limit) => {
        asked.push({ id, visible, folded });
        limits.push(limit);
        await control.answer();
        return {} as EndedTurn;
      },
    },
    settings: () => settings,
    startsDirectly: () => startsDirectly,
    asks: () => askRules([]),
    readUsage: () => control.usage,
    writeUsage: (usage) => (control.usage = usage),
    onNeedsUser: ({ id }) => needs.push(id),
  });
  closing.push(() => {
    waker.dispose();
    sv.dispose();
  });
  const { id, works } = sv.matter();
  const event = (extra: Partial<WorkEvent> = {}): WorkEvent => ({
    workId: works[0]!.id,
    kind: "stopped",
    userSaid: [],
    ...extra,
  });
  const turn = (extra: Partial<EndedTurn> = {}): EndedTurn => ({
    threadId: id,
    target: { workspacePath: "", agentKey: "", sessionId: "" },
    trigger: { kind: "work", text: "" },
    startedAt: 0,
    endedAt: 0,
    outcome: "completed",
    error: "",
    reply: "看过了，接口还差一条",
    ...extra,
  });
  return { sv, store, asked, limits, needs, control, waker, id, event, turn };
}

test("会话停下就去看，带上它最后说的、事项的记录和哪类事先问用户", async () => {
  const { asked, waker, id, event, control } = await setup();
  waker.wake(id, event());
  await settle();
  expect(asked).toHaveLength(1);
  expect(asked[0]!.visible).toBe("「写满减」停下了，来核对");
  for (const part of [
    "做完了",
    "折后满 300 减 50",
    "先问用户的事：删除、推送、对外发送、花钱",
  ])
    expect(asked[0]!.folded).toContain(part);
  expect(control.usage?.used).toBe(1);
});

test("真跑一次就收不回来的事，叫它核对时提醒不拿真的试；别的事不提", async () => {
  const { sv, asked, waker, id, event } = await setup();
  const lookedAt = async (risk?: "money" | "data") => {
    await sv.matters.change(id, (current) => ({ ...current, risk }));
    waker.wake(id, event());
    await settle();
    return asked.at(-1)!.folded;
  };
  expect(await lookedAt("data")).toContain("会删改数据，不拿真的试");
  expect(await lookedAt("money")).not.toContain("不拿真的试");
  expect(await lookedAt()).not.toContain("不拿真的试");
  expect(asked).toHaveLength(3);
});

test("正在看别的时，同一件事的变化合成一次看，用户说过的话都留着", async () => {
  const { asked, waker, id, event, control } = await setup();
  let release = () => {};
  control.answer = () => new Promise<void>((resolve) => (release = resolve));
  waker.wake(id, event());
  await settle();
  waker.wake(id, event({ userSaid: ["只给会员"] }));
  waker.wake(id, event({ userSaid: ["再加个用例"] }));
  control.answer = () => Promise.resolve();
  release();
  await settle();
  expect(asked).toHaveLength(2);
  expect(asked[1]!.visible).toContain("你在里面说过话");
  expect(asked[1]!.folded).toContain("> 只给会员\n> 再加个用例");
});

test("主对话里记下一件事却没问要不要开始，让它当场说清楚；问过的、已经开始的不管", async () => {
  const { sv, asked, waker, turn } = await setup();
  const user = { kind: "user", text: "加个贺卡留言" } as const;
  const said = (reply: string, extra: Partial<EndedTurn> = {}) =>
    waker.settle(
      turn({ threadId: "main", trigger: user, startedAt: 1, reply, ...extra }),
    );
  // 手上的那件早就开始了。
  await said("安排好了，直接开工了。");
  expect(asked).toEqual([]);

  await sv.plan({ title: "贺卡留言" });
  await said("安排好了：开发先做，文案写公告。可以就开始。");
  await said("要开始吗？");
  await said("看过了。", { trigger: { kind: "work", text: "" } });
  expect(asked).toEqual([]);

  await said("安排好了：开发先做，文案写公告。按你原话直接开工了。");
  expect(asked).toMatchObject([
    { id: "main", visible: "「贺卡留言」还没有开始" },
  ]);
  expect(asked[0]!.folded).toContain("要不要开始");
});

test("设了直接开始：它记下却忘了开始的，替它开始，不再问", async () => {
  const { sv, asked, waker, turn } = await setup(undefined, true);
  await sv.plan({ title: "贺卡留言" });
  await waker.settle(
    turn({
      threadId: "main",
      trigger: { kind: "user", text: "加个贺卡留言" },
      startedAt: 1,
      reply: "安排好了，开发先做。",
    }),
  );
  expect(asked).toEqual([]);
  const card = sv.matters.store
    .getState()
    .items.find(({ title }) => title === "贺卡留言")!;
  expect(card.approved?.basis).toContain("按你的设置直接开始");
});

test("多久没动静、一次最多多久就停，按设置的分钟数", async () => {
  const { limits, waker, id, event } = await setup({
    isAuto: true,
    dailyLimit: 40,
    quietMinutes: 5,
    totalMinutes: 30,
  });
  waker.wake(id, event());
  await settle();
  expect(limits).toEqual([{ quietMs: 300_000, totalMs: 1_800_000 }]);
});

test("停在等用户允许的地方的不占位置：别的照常看，自己手上另外几件也是", async () => {
  const { sv, store, asked, waker, id, event, control } = await setup();
  control.answer = () => new Promise(() => {});
  waker.wake(id, event());
  await settle();
  await sv.plan({
    title: "贺卡留言",
    works: [{ title: "写留言", task: "写留言", project: "api" }],
  });
  const { id: next } = sv.matters.store
    .getState()
    .items.find(({ title }) => title === "贺卡留言")!;
  sv.say("贺卡留言可以开始");
  await sv.tool("matter_start", { id: next, userSaid: "贺卡留言可以开始" });
  await settle();
  sv.reply("s-2", "做完了");
  await settle();
  waker.wake(next, event());
  await settle();
  expect(asked.map((one) => one.id)).toEqual([id]);
  store.setState({ asking: [id] });
  await settle();
  expect(asked.map((one) => one.id)).toEqual([id, next]);
});

test("他说没问题、那件事却还停在等验收：让它当场收尾；在问的、要改的不管", async () => {
  const { sv, asked, waker, turn, id } = await setup();
  await sv.actions.wait(id, {
    kind: "review",
    text: "满减做好了，行吗？",
    result: "满减做好了",
  });
  const startedAt = sv.matters.now() + 1;
  const answer = (text: string, extra: Partial<EndedTurn> = {}) =>
    waker.settle(
      turn({
        trigger: { kind: "user", text },
        startedAt,
        reply: "好，收尾了。",
        ...extra,
      }),
    );
  await answer("没问题，不过折扣怎么算的？");
  await answer("可以，标题再改一下");
  // 主对话里说的是别的事。
  await answer("可以，开始吧", { threadId: "main", reply: "开工了。" });
  expect(asked).toEqual([]);

  await answer("看过了，没问题，可以收尾了");
  expect(asked).toMatchObject([{ id, visible: "「满减」还没有收尾" }]);
  expect(asked[0]!.folded).toContain("> 看过了，没问题，可以收尾了");
  expect(asked[0]!.folded).toContain("matter_end");
  await answer("满减没问题，收尾吧", { threadId: "main" });
  expect(asked).toHaveLength(2);
  expect(asked[1]!.id).toBe("main");

  await sv.actions.finish(id, "completed", "满减做好了", "user");
  await answer("好的，没问题");
  expect(asked).toHaveLength(2);
});

test("用户正在事项对话里说话时等他这一轮结束", async () => {
  const { asked, waker, id, event, store } = await setup();
  store.setState({ running: [id] });
  waker.wake(id, event());
  await settle();
  expect(asked).toEqual([]);
  store.setState({ running: [] });
  await settle();
  expect(asked).toHaveLength(1);
});

test("轮到看时会话又在做了，或事项结束了，就不看", async () => {
  const { sv, asked, waker, id, event } = await setup();
  sv.emit("s-1", { type: "started" });
  await settle();
  waker.wake(id, event());
  await settle();
  sv.emit("s-1", ended("completed"));
  await settle();
  await sv.actions.finish(id, "completed", "好了", "user");
  waker.wake(id, event());
  await settle();
  expect(asked).toEqual([]);
});

test.each([
  [{ isAuto: false, dailyLimit: 0 }, "没有开自动推进"],
  [{ isAuto: true, dailyLimit: 1 }, "次数用完了"],
])("不能自己看的时候交给用户，不悄悄停住：%o", async (settings, reason) => {
  const { sv, asked, needs, waker, id, event, control } = await setup(settings);
  const now = new Date(sv.matters.now());
  control.usage = {
    day: `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`,
    used: 1,
  };
  waker.wake(id, event());
  await settle();
  expect(asked).toEqual([]);
  expect(sv.matter().waiting).toMatchObject({ kind: "limit" });
  expect(sv.matter().waiting!.text).toContain(reason);
  expect(needs).toEqual([id]);
});

test("没能看成时写明原因，请用户处理", async () => {
  const { sv, needs, waker, id, event, control } = await setup();
  control.answer = () => Promise.reject(new Error("Agent 连不上"));
  waker.wake(id, event());
  await settle();
  expect(sv.matter().waiting).toMatchObject({
    kind: "failed",
    text: "「Supervisor」没有做完：Agent 连不上",
  });
  expect(needs).toEqual([id]);
});

test("看完没有落到任何一处的，转成等用户；让会话接着做了的不用", async () => {
  const { sv, needs, waker, id, turn } = await setup();
  await sv.tool("work_say", { matterId: id, text: "补一条" });
  await waker.settle(turn());
  expect(sv.matter().waiting).toBeUndefined();
  sv.reply("s-1", "补了");
  await settle();
  await waker.settle(turn());
  expect(sv.matter().waiting).toMatchObject({
    kind: "question",
    text: "看过了，接口还差一条",
  });
  expect(needs).toEqual([id]);
});

test("问题没定下来就一直挂着：反问、说别的都不顶掉它，也不再催；照着办了才放下", async () => {
  const { sv, waker, id, turn } = await setup();
  await sv.runTool(
    "matter_ask",
    { id, kind: "question", text: "打算用 npm，行吗？" },
    sv.callerIn(id),
    "r1",
  );
  const { waiting } = sv.matter();
  expect(sv.matter().isUnseen).toBe(true);
  for (const said of ["pnpm 有什么不好？", "先跑一下 git log"]) {
    await sv.actions.answered(id, said);
    await waker.settle({ ...turn(), trigger: { kind: "user", text: said } });
    expect(sv.matter().waiting).toEqual({ ...waiting, isHeard: true, said });
    expect(sv.matter().isUnseen).toBeUndefined();
  }
  sv.say("写 pnpm", id);
  await sv.actions.answered(id, "写 pnpm");
  await sv.tool("work_say", { matterId: id, text: "用户定了写 pnpm" }, id);
  sv.reply("s-1", "写好了");
  await settle();
  await waker.settle(turn());
  expect(sv.matter().waiting).toMatchObject({ text: "看过了，接口还差一条" });
  expect(sv.matter().waiting?.recordId).toBeUndefined();
});

test("用户改了要求、同项目还有会话在改时，说给它听", async () => {
  const { sv, asked, waker, id, event } = await setup();
  await sv.matters.change(id, (matter) => ({
    ...matter,
    works: [
      ...matter.works,
      { ...matter.works[0]!, id: "w9", title: "改退款", status: "running" },
    ],
  }));
  waker.wake(id, event({ userSaid: ["改一下"], isReviewWithdrawn: true }));
  await settle();
  for (const part of ["也要跟着核对", "验收先撤下了", "「改退款」也在改"])
    expect(asked[0]!.folded).toContain(part);
});

test("应用重新打开后接着看：说清没返回结果的那一步不算做过", async () => {
  const { asked, waker, id } = await setup();
  waker.wake(id);
  await settle();
  expect(asked[0]!.visible).toContain("应用重新打开了");
  expect(asked[0]!.folded).toContain("不算做过");
});
