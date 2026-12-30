/** 向旧会话提问，把回答作为参考带给执行的会话。 */
import { expect, it } from "vitest";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import type { SessionRecordTurn } from "../../../src/plugins/host/types.ts";
import { answerFromRecord } from "../../../src/plugins/supervisor/sessions/consult.ts";
import {
  api,
  createHarness,
  oldSession,
  settle,
  web,
  type Harness,
} from "./harness.ts";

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
  const output = await harness.tool("session_ask", {
    sessionId: "a",
    question: "重试接口为什么要去重？",
    ...args,
  });
  return output.split("提问 ID：")[1]!;
};
const result = (harness: Harness, id: string) =>
  harness.tool("session_ask_result", { id });
const withReference = (id: string, extra: object = {}) => ({
  works: [
    {
      title: "退款去重",
      task: "重复提交只退一次",
      project: "web",
      references: [id],
      ...extra,
    },
  ],
});
const untilStopped = ({ signal }: { readonly signal: AbortSignal }) =>
  new Promise<string>((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error("已停止提问"))),
  );

it("得到回答后带着出处发给执行会话；不打开原会话", async () => {
  const harness = await createHarness({ sessions: [oldSession("a")] });
  const asked = await ask(harness);
  expect(await result(harness, asked)).toContain("因为网关会重试");
  expect(harness.opened).toEqual([]);
  const matter = await harness.begin(withReference(asked));
  expect(matter.works[0]!.references).toMatchObject([
    { id: asked, answer: "因为网关会重试", source: "copy" },
  ]);
  const [message] = harness.sent;
  expect(message!.sessionId).not.toBe("a");
  for (const part of ["用之前先核对", "会话「旧会话 a」", "因为网关会重试"])
    expect(message!.text).toContain(part);
});

it.each([
  "副本想要改动或运行命令，已停止",
  "当前会话无法分支",
  "原会话正在运行",
])("没能问到时改为查阅记录，写明原因：%s", async (reason) => {
  const harness = await createHarness({
    sessions: [oldSession("a")],
    turns: [
      turn(1, "看看登录页", "登录页没有问题"),
      turn(2, "重试会重复扣款", "重试接口按订单号去重"),
    ],
  });
  harness.flags.answer = () => Promise.reject(new Error(reason));
  const output = await result(harness, await ask(harness));
  expect(output).toContain(`没能直接问到（${reason}），以下来自会话记录`);
  expect(output).toContain("第 2 轮：重试会重复扣款\n重试接口按订单号去重");
  expect(output).not.toContain("第 1 轮");
});

it("记录里也没有时如实说明，不能当参考", async () => {
  const harness = await createHarness({
    sessions: [oldSession("a")],
    turns: [turn(1, "看看登录页", "登录页没有问题")],
  });
  harness.flags.answer = () => Promise.reject(new Error("当前会话无法分支"));
  const asked = await ask(harness);
  expect(await result(harness, asked)).toContain("没有得到回答");
  await expect(harness.plan(withReference(asked))).rejects.toThrow("没有答案");
  expect(harness.matters.store.getState().items).toEqual([]);
});

it("太久没答完就关掉副本，改为查阅记录", async () => {
  const harness = await createHarness({
    sessions: [oldSession("a")],
    askTimeoutMs: 10,
    turns: [turn(1, "重试接口", "按订单号去重")],
  });
  harness.flags.answer = untilStopped;
  expect(await result(harness, await ask(harness))).toContain("没有答完");
  expect(harness.asked[0]!.signal.aborted).toBe(true);
});

it("同一件事最多问 3 次，记成事项后接着算；人问不限", async () => {
  const harness = await createHarness({ sessions: [oldSession("a")] });
  await ask(harness);
  await ask(harness);
  await settle();
  const { id } = await harness.plan();
  await ask(harness, { matterId: id });
  await expect(ask(harness, { matterId: id })).rejects.toThrow("问满了");
  // 另一件事重新算。
  await ask(harness);
  for (let count = 0; count < 4; count++)
    harness.consultant.ask({
      session: {
        workspacePath: web,
        agentId: "agent",
        sessionId: "a",
        title: "旧会话 a",
      },
      question: "还有呢",
      by: "user",
      matterId: id,
    });
  expect(harness.asked).toHaveLength(8);
});

it("退出时停止提问", async () => {
  const harness = await createHarness({ sessions: [oldSession("a")] });
  harness.flags.answer = untilStopped;
  await ask(harness);
  harness.dispose();
  await settle();
  expect(harness.asked[0]!.signal.aborted).toBe(true);
});

it("别的项目的会话可以问并带上结论，不能接着用", async () => {
  const harness = await createHarness({
    sessions: [oldSession("a", { project: pathKey(api) })],
  });
  const asked = await ask(harness);
  await result(harness, asked);
  await expect(
    harness.plan(withReference(asked, { how: "continue", sessionId: "a" })),
  ).rejects.toThrow("不能用来做");
  const matter = await harness.plan(withReference(asked));
  expect(matter.works[0]).toMatchObject({
    project: web,
    references: [{ session: { sessionId: "a", workspacePath: api } }],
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
