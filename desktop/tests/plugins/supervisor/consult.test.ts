/** 向旧会话提问，把回答作为参考带给执行的会话（迭代 2 验收用例 D 组和 A11）。 */
import { describe, expect, it } from "vitest";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import type { SessionRecordTurn } from "../../../src/plugins/host/types.ts";
import { answerFromRecord } from "../../../src/plugins/supervisor/sessions/consult.ts";
import { api, createHarness, oldSession, settle, web } from "./harness.ts";

type Harness = ReturnType<typeof createHarness>;

const turn = (
  number: number,
  user: string,
  assistant: string,
): SessionRecordTurn => ({
  turn: number,
  user,
  assistant,
  toolCount: 0,
  failedTools: 0,
});

const ask = async (harness: Harness, args: Record<string, unknown> = {}) => {
  const output = await harness.tools.runChatTool("session_ask", {
    sessionId: "a",
    question: "重试接口为什么要去重？",
    ...args,
  });
  return output.split("提问 ID：")[1]!;
};
const result = (harness: Harness, id: string) =>
  harness.tools.runChatTool("session_ask_result", { id });

const arranged = {
  workspacePath: web,
  agentId: "agent",
  sessionId: "a",
  title: "旧会话 a",
};

describe("咨询", () => {
  it("D1 得到回答并记在过程里，带着出处发给新会话；不打开原会话", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const asked = await ask(harness);
    expect(await result(harness, asked)).toContain("因为网关会重试");
    await harness.tools.runChatTool("follow_up_propose", {
      unsure: "没找到相关会话",
      title: "给退款接口去重",
      goal: "重复提交只退一次",
      project: "web",
      references: [asked],
    });
    const { id } = harness.store.getState().items[0]!;
    expect(harness.item(id).trace.map(({ text }) => text)).toContain(
      "向「旧会话 a」提问：重试接口为什么要去重？\n回答：因为网关会重试",
    );
    expect(harness.opened).toEqual([]);

    const restarted = createHarness({ saved: harness.saved() });
    expect(restarted.item(id).references).toMatchObject([
      { id: asked, answer: "因为网关会重试", source: "copy" },
    ]);

    await harness.engine.start(id);
    await settle();
    const [message] = harness.sent;
    expect(message!.sessionId).not.toBe("a");
    expect(message!.text).toContain("动手前先核对");
    expect(message!.text).toContain("来自会话「旧会话 a」");
    expect(message!.text).toContain("答：因为网关会重试");
  });

  it.each([
    "副本想要改动或运行命令，已停止",
    "当前会话无法分支",
    "原会话正在运行",
  ])("D2 D3 没能问到时改为查阅记录，写明原因：%s", async (reason) => {
    const harness = createHarness({
      sessions: [oldSession("a")],
      answer: () => Promise.reject(new Error(reason)),
      turns: [
        turn(1, "看看登录页", "登录页没有问题"),
        turn(2, "重试会重复扣款", "重试接口按订单号去重"),
      ],
    });
    const asked = await ask(harness);
    const output = await result(harness, asked);
    expect(output).toContain(`没能直接问到（${reason}），以下来自会话记录`);
    expect(output).toContain("第 2 轮：重试会重复扣款\n重试接口按订单号去重");
    expect(output).not.toContain("第 1 轮");
  });

  it("记录里也没有时如实说明，不能当参考", async () => {
    const harness = createHarness({
      sessions: [oldSession("a")],
      answer: () => Promise.reject(new Error("当前会话无法分支")),
      turns: [turn(1, "看看登录页", "登录页没有问题")],
    });
    const asked = await ask(harness);
    expect(await result(harness, asked)).toContain("没有得到回答");
    await expect(
      harness.tools.runChatTool("follow_up_propose", {
        unsure: "没找到相关会话",
        title: "去重",
        references: [asked],
      }),
    ).rejects.toThrow("没有可用的回答");
    expect(harness.store.getState().items).toEqual([]);
  });

  it("D4 太久没答完就关掉副本，改为查阅记录", async () => {
    const harness = createHarness({
      sessions: [oldSession("a")],
      askTimeoutMs: 10,
      answer: ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new Error("已停止提问")),
          ),
        ),
      turns: [turn(1, "重试接口", "按订单号去重")],
    });
    const asked = await ask(harness);
    expect(await result(harness, asked)).toContain("没有答完");
    expect(harness.asked[0]!.signal.aborted).toBe(true);
  });

  it("D4 同一件事最多问 3 次，整理成跟进项后接着算；人问不限", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    await ask(harness);
    await ask(harness);
    await settle();
    await harness.tools.runChatTool("follow_up_propose", {
      unsure: "没找到相关会话",
      title: "去重",
      project: "web",
    });
    const { id } = harness.store.getState().items[0]!;
    await ask(harness, { followUpId: id });
    await expect(ask(harness, { followUpId: id })).rejects.toThrow("问满了");
    expect(harness.asked).toHaveLength(3);
    // 另一件事重新算。
    await ask(harness);
    for (let count = 0; count < 4; count++)
      harness.consultant.ask({
        session: arranged,
        question: "还有呢",
        by: "user",
        followUpId: id,
      });
    expect(harness.asked).toHaveLength(8);
  });

  it("D5 人问到的回答加为参考，和 Supervisor 的一样发出；开始前能去掉", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const id = await harness.engine.create(
      { title: "去重", project: web },
      "user",
    );
    const asked = harness.consultant.ask({
      session: arranged,
      question: "为什么去重",
      by: "user",
      followUpId: id,
    });
    const done = (await harness.consultant.wait(asked, 1000))!;
    await settle();
    expect(harness.item(id).trace.at(-1)).toMatchObject({
      kind: "user",
      text: "向「旧会话 a」提问：为什么去重\n回答：因为网关会重试",
    });
    const reference = {
      id: done.id,
      session: done.session,
      question: done.question,
      answer: done.answer,
      source: done.source,
      at: done.at,
    };
    await harness.engine.edit(id, { references: [reference] }, "user");
    await harness.engine.edit(id, { references: [] }, "user");
    expect(harness.item(id).references).toBeUndefined();
    expect(
      harness
        .item(id)
        .trace.slice(-2)
        .map(({ text }) => text),
    ).toEqual(["添加参考", "删除参考"]);
    await harness.engine.edit(id, { references: [reference] }, "user");
    await harness.engine.start(id);
    await settle();
    expect(harness.sent[0]!.text).toContain("答：因为网关会重试");
  });

  it("D6 退出时停止提问，重启后不再提问", async () => {
    const harness = createHarness({
      sessions: [oldSession("a")],
      answer: ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("停止"))),
        ),
    });
    const id = await harness.engine.create(
      { title: "去重", project: web },
      "user",
    );
    await ask(harness, { followUpId: id });
    harness.consultant.dispose();
    await settle();
    expect(harness.asked[0]!.signal.aborted).toBe(true);
    const restarted = createHarness({ saved: harness.saved() });
    await settle();
    expect(restarted.item(id)).toMatchObject({
      title: "去重",
      status: "proposed",
    });
    expect(restarted.asked).toEqual([]);
  });

  it("A11 别的项目的会话可以问并带上结论，不能接着用或分出", async () => {
    const harness = createHarness({
      sessions: [oldSession("a", { project: pathKey(api) })],
    });
    const asked = await ask(harness);
    await result(harness, asked);
    const propose = (extra: Record<string, unknown>) =>
      harness.tools.runChatTool("follow_up_propose", {
        unsure: "没找到相关会话",
        title: "去重",
        project: "web",
        references: [asked],
        ...extra,
      });
    await expect(propose({ sessionId: "a" })).rejects.toThrow(
      "不能用来做别的项目的事",
    );
    await propose({});
    expect(harness.store.getState().items[0]).toMatchObject({
      project: web,
      references: [{ session: { sessionId: "a", workspacePath: api } }],
    });
  });

  it("再加参考时保留原有的", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const first = await ask(harness);
    await result(harness, first);
    await harness.tools.runChatTool("follow_up_propose", {
      unsure: "没找到相关会话",
      title: "去重",
      references: [first],
    });
    const { id } = harness.store.getState().items[0]!;
    const second = await ask(harness, { followUpId: id, question: "还有吗" });
    await result(harness, second);
    await harness.tools.runChatTool("follow_up_update", {
      id,
      references: [second, first],
    });
    expect(harness.item(id).references?.map((entry) => entry.id)).toEqual([
      second,
      first,
    ]);
    expect(await harness.tools.runChatTool("follow_up_get", { id })).toContain(
      "参考（来自「旧会话 a」）",
    );
  });
});

it("从记录里挑最相关的两轮，按先后列出；只沾一点边的不算", () => {
  const turns = [
    turn(1, "订单去重怎么做", "按订单号去重，重试时返回上次结果"),
    turn(2, "改个标题", "改好了"),
    turn(3, "重试次数", "重试 3 次"),
    turn(4, "去重的键", "订单号加商户号去重，重试也一样"),
  ];
  const answer = answerFromRecord("重试时订单怎么去重", turns);
  expect(answer).toMatch(/^第 1 轮：[^]*\n\n第 4 轮：/);
  expect(answerFromRecord("数据库索引怎么建", turns)).toBe("");
});
