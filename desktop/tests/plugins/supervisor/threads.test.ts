import { afterEach, expect, test, vi } from "vitest";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import {
  createMemoryDocs,
  type DocStore,
} from "../../../src/plugins/supervisor/storage/docs.ts";
import {
  createThreads,
  mainThread,
  type EndedTurn,
} from "../../../src/plugins/supervisor/threads/threads.ts";
import {
  ended,
  fakeProject,
  home,
  replied,
  said,
  settle,
  type FakeProject,
} from "./harness.ts";

const closing: (() => void)[] = [];
afterEach(() => closing.splice(0).forEach((close) => close()));

type Setup = Awaited<ReturnType<typeof setup>>;
async function setup(
  options: {
    readonly docs?: DocStore;
    readonly fake?: FakeProject;
    readonly restMs?: number;
  } = {},
) {
  const docs = options.docs ?? createMemoryDocs();
  const fake = options.fake ?? fakeProject();
  const control = {
    agent: "codex",
    percent: 10,
    now: 1000,
    shown: "",
    watched: "",
    rules: "v1",
  };
  const turns: EndedTurn[] = [];
  const news: (readonly [string, number | undefined])[] = [];
  const threads = createThreads({
    docs,
    project: fake.service,
    records: {
      read: () =>
        Promise.resolve([
          {
            turns: [
              {
                turn: 1,
                user: "满减怎么算",
                assistant: "满 300 减 50",
                toolCount: 0,
                failedTools: 0,
              },
            ],
          },
        ] as never),
    },
    directory: (id) => Promise.resolve(id ? `${home}/threads/${id}` : home),
    agentId: () => control.agent,
    agentKeyOf: (id) => id,
    agentName: (id) => id,
    contextPercent: () => Promise.resolve(control.percent),
    preamble: (threadId, handover) => `说明 ${threadId}\n${handover}`,
    reminder: (threadId) => `提醒 ${threadId}`,
    rulesVersion: () => control.rules,
    news: (threadId, since) => {
      news.push([threadId, since]);
      return `变化 ${since ?? "全部"}`;
    },
    scopeOf: ({ sessionId }) => sessionId,
    isShown: (threadId) => control.shown === threadId,
    isWatched: (threadId) => control.watched === threadId,
    ...(options.restMs ? { restMs: options.restMs } : {}),
    onTurnEnded: (turn) => turns.push(turn),
    now: () => ++control.now,
  });
  await threads.load();
  await threads.ensure(mainThread, "主对话");
  closing.push(() => threads.dispose());
  /** 用户在对话里说一句，它回一句。 */
  const talk = async (text: string, id: string = mainThread) => {
    const { sessionId } = await threads.open(id);
    fake.add(sessionId, said(text));
    fake.emit(sessionId, { type: "started" });
    fake.add(sessionId, replied(`答：${text}`));
    fake.emit(sessionId, ended("completed"));
    await settle(0);
    return sessionId;
  };
  return { docs, fake, control, threads, turns, news, talk };
}

test("每个对话有自己的目录；重启后接着原来那段", async () => {
  const first = await setup();
  await first.threads.ensure("m-1", "满减");
  await first.talk("你好");
  await first.threads.open("m-1");
  expect(first.fake.opened.map(({ cwd }) => cwd)).toEqual([
    `${home}/threads/main`,
    `${home}/threads/m-1`,
  ]);
  first.fake.shutDown();
  const again = await setup({ docs: first.docs, fake: first.fake });
  const target = await again.threads.open(mainThread);
  expect(target.sessionId).toBe("s-1");
  expect(again.fake.opened.at(-1)?.resumeSessionId).toBe("s-1");
  expect(again.threads.get(mainThread)!.segments).toHaveLength(1);
});

test.each([
  [
    "换了 Agent",
    "agent",
    ({ control }: Setup): void => {
      control.agent = "claude";
    },
  ],
  [
    "上下文快放不下",
    "context",
    ({ control }: Setup): void => {
      control.percent = 90;
    },
  ],
  [
    "原来那段打不开",
    "lost",
    ({ fake }: Setup): void => {
      fake.flags.resumeError = "找不到会话";
      fake.shutDown();
    },
  ],
] as const)(
  "%s时换一段接着聊，带上最近说过的话，前面的留着",
  async (_name, reason, change) => {
    const sv = await setup();
    await sv.talk("满减怎么算");
    change(sv);
    const target = await sv.threads.open(mainThread);
    expect(sv.threads.get(mainThread)!.segments).toMatchObject([
      { sessionId: "s-1" },
      { sessionId: target.sessionId, reason },
    ]);
    const { folded } = sv.threads.preamble(target, true)!;
    expect(folded).toContain("用户：满减怎么算\n你：满 300 减 50");
  },
);

test("Agent 连不上时不换段，留着原来的，写明原因", async () => {
  const { threads, talk, fake } = await setup();
  await talk("你好");
  fake.shutDown();
  fake.flags.openError = "Agent 连不上";
  await expect(threads.open(mainThread)).rejects.toThrow("Agent 连不上");
  expect(threads.get(mainThread)!.segments).toHaveLength(1);
  expect(threads.store.getState().errors[mainThread]).toContain("Agent 连不上");
  fake.flags.openError = "";
  expect((await threads.open(mainThread)).sessionId).toBe("s-1");
});

test("Agent 的程序路径查到之后标识变了，对话照样打得开，回复也收得到", async () => {
  const first = await setup({ restMs: 30 });
  await first.talk("你好");
  first.fake.shutDown();
  first.fake.flags.agentKey = "codex 在 C:/bin";
  const { threads, fake, talk, turns } = await setup({
    docs: first.docs,
    fake: first.fake,
    restMs: 30,
  });
  expect(await threads.open(mainThread)).toMatchObject({
    sessionId: "s-1",
    agentKey: "codex 在 C:/bin",
  });
  expect(threads.targetOf(mainThread)!.agentKey).toBe("codex 在 C:/bin");
  await talk("还在吗");
  expect(turns.at(-1)).toMatchObject({ reply: "答：还在吗" });

  // 放着时关掉、再打开之间变了，也一样。
  await threads.ensure("m-1", "满减");
  const session = await talk("做到哪了", "m-1");
  await vi.waitFor(() => expect(fake.closed).toContain(session), 5_000);
  fake.flags.agentKey = "codex 在 D:/bin";
  expect(await talk("改好没", "m-1")).toBe(session);
  expect(turns.at(-1)).toMatchObject({ reply: "答：改好没" });
});

test("模型和推理强度跟着对话走：换一段接着用选好的，新开的事项和主对话一样", async () => {
  const { threads, fake, control, talk, docs } = await setup();
  const choiceOf = ({ sessionId }: { readonly sessionId: string }) => [
    fake.models.get(sessionId),
    fake.levels.get(sessionId),
  ];
  const chosen = ["强一点的", "high"];
  const first = await talk("你好");
  fake.models.set(first, "强一点的");
  fake.levels.set(first, "high");
  await threads.renew(mainThread);
  const second = await threads.open(mainThread);
  expect(second.sessionId).not.toBe(first);
  expect(choiceOf(second)).toEqual(chosen);
  await threads.ensure("m-1", "满减");
  expect(choiceOf(await threads.open("m-1"))).toEqual(chosen);

  // 别的 Agent 没有这个模型；换回来还是原来选的。
  control.agent = "claude";
  expect(choiceOf(await threads.open(mainThread))).toEqual([
    undefined,
    undefined,
  ]);
  await talk("换你来");
  control.agent = "codex";
  expect(choiceOf(await threads.open(mainThread))).toEqual(chosen);

  // 新的一段还没说话就重启，不管这一段还打不打得开，都不丢。
  for (const error of ["", "找不到会话"]) {
    fake.shutDown();
    fake.flags.resumeError = error;
    const again = await setup({ docs, fake });
    expect(choiceOf(await again.threads.open(mainThread))).toEqual(chosen);
  }
});

test("选了模型还没说话，对话放着被关掉，再打开还是选好的", async () => {
  const { threads, fake, talk } = await setup({ restMs: 30 });
  await threads.ensure("m-1", "满减");
  const session = await talk("做到哪了", "m-1");
  fake.models.set(session, "强一点的");
  await vi.waitFor(() => expect(fake.closed).toEqual([session]), 5_000);
  expect((await threads.open("m-1")).sessionId).toBe(session);
  expect(fake.models.get(session)).toBe("强一点的");
});

test("接着的对话随时可用；放着被关掉、换了 Agent 就要重新接", async () => {
  const { threads, control, fake, talk } = await setup({ restMs: 30 });
  expect(threads.ready(mainThread)).toBeUndefined();
  await talk("你好");
  expect(threads.ready(mainThread)).toMatchObject({ sessionId: "s-1" });
  control.agent = "claude";
  expect(threads.ready(mainThread)).toBeUndefined();
  control.agent = "agent";
  await threads.ensure("m-1", "满减");
  const session = await talk("做到哪了", "m-1");
  expect(threads.ready("m-1")).toMatchObject({ sessionId: session });
  await vi.waitFor(() => expect(fake.closed).toContain(session), 5_000);
  expect(threads.ready("m-1")).toBeUndefined();
});

test("还没说过话的一段打不开时直接换掉，用户看不到换段", async () => {
  const { threads, fake } = await setup();
  await threads.open(mainThread);
  await settle(0);
  fake.shutDown();
  fake.flags.resumeError = "找不到会话";
  await threads.open(mainThread);
  expect(threads.get(mainThread)!.segments).toMatchObject([
    { sessionId: "s-2", reason: "" },
  ]);
});

test("第一句话带工作说明，之后每句带上这期间的变化；变化只说给它听，不给用户看", async () => {
  const { threads, talk, news } = await setup();
  const target = await threads.open(mainThread);
  expect(threads.preamble(target, true)).toMatchObject({
    foldLabel: "Supervisor 工作说明",
  });
  expect(news.at(-1)).toEqual([mainThread, undefined]);
  await talk("你好");
  const told = threads.get(mainThread)!.toldAt;
  expect(threads.preamble(target, false)).toMatchObject({
    foldLabel: "",
    folded: `变化 ${told}\n\n提醒 main`,
  });
  // 别的会话不归它管。
  expect(
    threads.preamble({ ...target, workspacePath: "D:/work/web" }, true),
  ).toBeUndefined();
});

test("工作说明换了一版，已有的对话下一句话重新带上，说过一次就不再带", async () => {
  const { threads, control, talk } = await setup();
  const target = await threads.open(mainThread);
  await talk("你好");
  expect(threads.preamble(target, false)?.foldLabel).toBe("");
  control.rules = "v2";
  expect(threads.preamble(target, false)).toMatchObject({
    foldLabel: "Supervisor 工作说明",
  });
  await talk("在吗");
  expect(threads.preamble(target, false)?.foldLabel).toBe("");
});

test("回完了用户没在看就标成未读，看到了去掉；后台来核对的不算", async () => {
  const { threads, fake, control, talk } = await setup();
  await threads.ensure("m-1", "满减");
  control.watched = mainThread;
  await talk("在忙什么");
  expect(threads.get(mainThread)!.isUnread).toBeUndefined();
  control.watched = "";
  await talk("还有别的吗");
  await talk("这件事呢", "m-1");
  expect(threads.get(mainThread)!.isUnread).toBe(true);
  expect(threads.get("m-1")!.isUnread).toBe(true);
  threads.markRead(mainThread);
  threads.markRead("m-1");
  await settle(0);
  expect(threads.get(mainThread)!.isUnread).toBeUndefined();

  const { sessionId } = await threads.say("m-1", {
    visible: "停下了，来核对",
    folded: "记录",
    trigger: { kind: "work", text: "停下了" },
  });
  fake.add(sessionId, replied("看过了"));
  fake.emit(sessionId, ended("completed"));
  await settle(0);
  expect(threads.get("m-1")!.isUnread).toBeUndefined();
});

test("回复到一半在等用户允许时标出来，处理完去掉", async () => {
  const { threads, fake } = await setup();
  const { sessionId } = await threads.open(mainThread);
  fake.setActivity(sessionId, "waiting");
  expect(threads.store.getState().asking).toEqual([mainThread]);
  fake.setActivity(sessionId, "running");
  expect(threads.store.getState().asking).toEqual([]);
});

test("程序叫它来看的显示成提示，这一轮的起因也记成程序", async () => {
  const { threads, fake, turns } = await setup();
  await threads.ensure("m-1", "满减", {
    from: "主对话",
    at: 0,
    turns: [{ user: "做个满减", assistant: "满 300 减 50？" }],
  });
  const target = await threads.say("m-1", {
    visible: "「写满减」停下了",
    folded: "现在的记录",
    trigger: { kind: "work", text: "「写满减」停下了" },
  });
  const [message] = fake.sent;
  expect(message!.display).toMatchObject({ isNotice: true });
  expect(message!.text).toContain(
    "在主对话里谈的，当时说过：\n用户：做个满减\n你：满 300 减 50？",
  );
  fake.reply(target.sessionId, "看过了");
  expect(turns).toMatchObject([
    { threadId: "m-1", trigger: { kind: "work" }, reply: "看过了" },
  ]);
});

test("问一句等它答完；停住了、做得太久就让它停下", async () => {
  const { threads, fake } = await setup();
  const ask = (quietMs: number, totalMs: number) =>
    threads.ask(
      mainThread,
      {
        visible: "看一下",
        folded: "",
        trigger: { kind: "program", text: "看一下" },
      },
      { quietMs, totalMs },
    );
  await expect(ask(30, 5000)).rejects.toThrow("没有动静");
  await expect(ask(5000, 30)).rejects.toThrow("还没有做完");
  expect(fake.cancelled).toEqual(["s-1", "s-1"]);
});

test("一直有动静的、停在等用户允许的地方的，不当成停住了", async () => {
  const { threads, fake } = await setup();
  let report = () => {};
  vi.spyOn(fake.service.sessions, "watchEvents").mockImplementation(
    (_, listener) => {
      report = () => listener({} as SessionEvent);
      return () => {};
    },
  );
  const outcome = threads
    .ask(
      mainThread,
      {
        visible: "跑一遍回归",
        folded: "",
        trigger: { kind: "work", text: "跑一遍回归" },
      },
      { quietMs: 120, totalMs: 5000 },
    )
    .catch((cause: Error) => cause.message);
  for (let step = 0; step < 6; step += 1) {
    await settle(40);
    report();
  }
  expect(fake.cancelled).toEqual([]);

  fake.setActivity("s-1", "waiting", home);
  await settle(300);
  expect(fake.cancelled).toEqual([]);
  fake.setActivity("s-1", "running", home);
  expect(await outcome).toContain("没有动静");
  expect(fake.cancelled).toEqual(["s-1"]);
});

test("用户要开新的一段时，它在回复就先不开", async () => {
  const { threads, talk, fake } = await setup();
  await talk("你好");
  fake.emit("s-1", { type: "started" });
  await expect(threads.renew(mainThread)).rejects.toThrow("还在回复");
  fake.emit("s-1", ended("completed"));
  await threads.renew(mainThread);
  expect(threads.get(mainThread)!.segments.at(-1)).toMatchObject({
    sessionId: "s-2",
    reason: "user",
  });
});

test("放着不用的事项对话关掉，用到再接着原来那段；主对话和正看着的不关", async () => {
  const { threads, fake, control, talk } = await setup({ restMs: 30 });
  await threads.ensure("m-1", "满减");
  await threads.ensure("m-2", "首页");
  control.shown = "m-2";
  await talk("你好");
  const session = await talk("做到哪了", "m-1");
  await talk("改好没", "m-2");
  await vi.waitFor(() => expect(fake.closed).toEqual([session]), 5_000);
  await settle(80);
  expect(fake.closed).toEqual([session]);
  expect((await threads.open("m-1")).sessionId).toBe(session);
  expect(fake.opened.at(-1)?.resumeSessionId).toBe(session);
  // 正在回复的等它说完。
  fake.emit(session, { type: "started" });
  await settle(80);
  expect(fake.closed).toHaveLength(1);
  control.shown = "";
  await vi.waitFor(() => expect(fake.closed).toHaveLength(2), 5_000);
});

test("对话被 Agent 压缩过，下一句话重新带上人设和底线，说过一次就不再带", async () => {
  const { threads, control, talk } = await setup();
  const session = await talk("你好");
  const target = threads.targetOf(mainThread)!;
  const label = () => threads.preamble(target, false)?.foldLabel;
  const usual = label();
  control.percent = 80;
  await talk("再说一句");
  await settle(1_700);
  expect(label()).toBe(usual);
  control.percent = 30;
  await talk("说到很长");
  await vi.waitFor(() => expect(label()).not.toBe(usual), 5_000);
  expect(threads.preamble(target, false)?.folded).toContain("说明 main");
  expect(await talk("接着说")).toBe(session);
  expect(label()).toBe(usual);
});

test("用户点出来的一句话：它还在回复时排着，不用等它停下才能点", async () => {
  const { threads, fake, talk } = await setup();
  const sessionId = await talk("你好");
  await threads.tell(mainThread, "打 85 折");
  expect(fake.sent.at(-1)).toMatchObject({ sessionId, text: "打 85 折" });
  // 上一句引起的这一轮还没结束。
  await threads.tell(mainThread, "接着做");
  expect(fake.sent).toHaveLength(1);
  expect(fake.queued).toEqual([{ sessionId, text: "接着做" }]);
});

test("约束的提醒每轮都附在最末尾：用户说的、程序叫它的都有", async () => {
  const { fake, threads, talk } = await setup();
  await talk("你好");
  const target = await threads.open(mainThread);
  for (const isFirst of [true, false])
    expect(threads.preamble(target, isFirst)!.folded).toMatch(/提醒 main$/);
  await threads.say(mainThread, {
    visible: "会话停下了",
    folded: "记录",
    trigger: { kind: "work" } as never,
  });
  expect(fake.sent.at(-1)!.text.trimEnd()).toMatch(/提醒 main\S*$/);
});
