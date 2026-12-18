/** 主动跟进（迭代 3 第四步）：会话停下时 Supervisor 先看一眼，再决定要不要叫人。 */
import { describe, expect, it } from "vitest";
import {
  checklistOf,
  groupOf,
  needsYou,
  statusText,
} from "../../../src/plugins/supervisor/followUps/state.ts";
import {
  lookNote,
  parseOversight,
  usedToday,
} from "../../../src/plugins/supervisor/oversight/overseer.ts";
import {
  api,
  createHarness,
  ended,
  environment,
  settle,
  web,
} from "./harness.ts";

const on = (extra: object = {}) =>
  JSON.stringify({ isOn: true, dailyLimit: 30, day: "", used: 0, ...extra });

async function stopped(options: Parameters<typeof createHarness>[0] = {}) {
  const test = createHarness({ oversight: on(), ...options });
  const id = await test.begin("加折扣");
  test.emit("s-1", ended("completed"));
  await settle();
  return { test, id };
}

describe("什么时候看", () => {
  it("停下时先看不提醒；没开时照旧直接提醒", async () => {
    const { test, id } = await stopped();
    expect(test.looks).toHaveLength(1);
    expect(test.needsUser).toEqual([]);
    const item = test.item(id);
    expect(item).toMatchObject({
      status: "review",
      pendingLook: "stopped",
      look: { sessionId: "look-1" },
    });
    expect(statusText(item)).toBe("Supervisor 在看");
    expect(groupOf(item)).toBe("active");
    expect(needsYou(item)).toBe(false);

    const off = await stopped({ oversight: undefined });
    expect(off.test.looks).toEqual([]);
    expect(off.test.needsUser).toEqual([off.id]);
  });

  it("等授权、人停下的和工作流都不看", async () => {
    const test = createHarness({ oversight: on(), hasWorkflows: true });
    const id = await test.begin("加折扣");
    test.setActivity("s-1", "waiting");
    await settle();
    expect(test.item(id).attention).toBe("waiting");
    test.setActivity("s-1", "running");
    await settle();
    test.emit("s-1", ended("cancelled"));
    await settle();
    expect(test.item(id).status).toBe("paused");
    const flow = await test.engine.create(
      {
        title: "导出",
        project: api,
        workflow: { id: "dev", entry: "full", name: "轻量开发" },
      },
      "user",
    );
    await test.engine.start(flow);
    await settle();
    test.workflow.setRun("run-1", "completed");
    await settle();
    expect(test.item(flow).status).toBe("review");
    expect(test.looks).toEqual([]);
  });

  it("出错和提问也先看，说明里带上目标、标准和原因", async () => {
    const test = createHarness({ oversight: on() });
    const id = await test.engine.create(
      {
        title: "加折扣",
        goal: "铂金 85 折",
        criteria: "测试通过",
        project: web,
      },
      "user",
    );
    await test.engine.start(id);
    await settle();
    test.emit("s-1", ended("failed", "网络断开"));
    await settle();
    const { note } = test.looks[0]!.request;
    for (const part of ["铂金 85 折", "测试通过", "网络断开", "出错", id])
      expect(note).toContain(part);
    const judgment = {
      environment,
      stance: "ask",
      allowed: [],
      asks: [],
      setbacks: [],
    } as const;
    expect(
      lookNote({ ...test.item(id), rounds: 2 }, "failed", judgment),
    ).not.toContain("- continue");
    expect(lookNote(test.item(id), "stalled", judgment)).toContain("- wait");
  });

  it("很久没动静时看一眼；说还在等的，下次等更久", async () => {
    let clock = 1_000_000;
    const minutes = (count: number) => (clock += count * 60_000);
    const test = createHarness({ oversight: on(), now: () => clock });
    const id = await test.begin("加折扣");
    minutes(19);
    test.engine.checkStalled();
    await settle();
    expect(test.looks).toHaveLength(0);
    minutes(1);
    test.engine.checkStalled();
    await settle();
    expect(test.item(id)).toMatchObject({
      status: "running",
      pendingLook: "stalled",
    });
    await expect(test.decide("continue", "快点")).rejects.toThrow("不能插话");
    await test.decide("wait", "在跑构建");
    test.looks[0]!.finish("好");
    await settle();
    expect(test.item(id).pendingLook).toBeUndefined();
    expect(test.needsUser).toEqual([]);
    minutes(15);
    test.engine.checkStalled();
    await settle();
    expect(test.looks).toHaveLength(1);
    minutes(10);
    test.engine.checkStalled();
    await settle();
    expect(test.looks).toHaveLength(2);
    await test.decide("ask_user", "端口被占着");
    expect(test.item(id)).toMatchObject({
      status: "attention",
      attention: "stalled",
      advice: "端口被占着",
    });
    expect(test.needsUser).toEqual([id]);
    // 又动起来就回到运行中，停下时照常处理。
    test.pulse("s-1");
    await settle();
    expect(test.item(id)).toMatchObject({ status: "running" });
    expect(test.item(id).advice).toBeUndefined();
  });

  it("看的途中会话自己动起来：不用看了", async () => {
    let clock = 1_000_000;
    const test = createHarness({ oversight: on(), now: () => clock });
    const id = await test.begin("加折扣");
    clock += 20 * 60_000;
    test.engine.checkStalled();
    await settle();
    test.pulse("s-1");
    await settle();
    expect(test.item(id).pendingLook).toBeUndefined();
    expect(test.lookCancelled).toEqual(["look-1"]);
    expect(test.needsUser).toEqual([]);
  });
});

describe("在跟进项上回会话", () => {
  it("回复：发到原会话，之后照常由 Supervisor 跟进", async () => {
    const { test, id } = await stopped();
    await test.decide("ask_user", "可以验收");
    test.looks[0]!.finish("好");
    await settle();
    await test.engine.reply(id, "  卸载也要测 ");
    await settle();
    expect(test.sent.at(-1)).toMatchObject({ sessionId: "s-1" });
    expect(test.sent.at(-1)!.text).toContain("卸载也要测");
    const item = test.item(id);
    expect(item).toMatchObject({ status: "running" });
    expect(item.advice).toBeUndefined();
    expect(item.isTakenOver).toBeUndefined();
    expect(item.rounds).toBeUndefined();
    expect(item.trace.at(-1)).toMatchObject({
      kind: "user",
      text: "回复：卸载也要测",
    });
    await expect(test.engine.reply(id, "再改")).rejects.toThrow("没有发出");
    test.emit("s-1", ended("completed"));
    await settle();
    expect(test.looks).toHaveLength(2);
  });

  it("回复不算介入；拟好的回答留到人回复后清掉", async () => {
    const test = createHarness({ oversight: on() });
    const id = await test.begin("加折扣");
    test.setItems("s-1", [{ kind: "assistant", text: "打几折？" }]);
    test.emit("s-1", ended("completed"));
    await settle();
    await test.decide("ask_user", "建议 85 折", "打 85 折");
    expect(test.item(id)).toMatchObject({ suggestedReply: "打 85 折" });
    expect(createHarness({ saved: test.saved() }).item(id)).toMatchObject({
      suggestedReply: "打 85 折",
    });
    await test.engine.reply(id, "打 88 折");
    await settle();
    const item = test.item(id);
    expect(item.suggestedReply).toBeUndefined();
    expect(item.trace.at(-1)).toMatchObject({ text: "回复：打 88 折" });
    expect(item.trace.at(-1)!.isIntervention).toBeUndefined();
  });
});

describe("看完做什么", () => {
  it("让会话接着做：在原会话里发，不算人插手，最多连续两次", async () => {
    const { test, id } = await stopped();
    await test.decide("continue", "还没跑测试，补上");
    test.looks[0]!.finish("已让它补测试");
    await settle();
    expect(test.opened.at(-1)).toMatchObject({ resumeSessionId: "s-1" });
    expect(test.sent.at(-1)).toMatchObject({ sessionId: "s-1" });
    expect(test.sent.at(-1)!.text).toContain("还没跑测试，补上");
    expect(test.item(id)).toMatchObject({ status: "running", rounds: 1 });
    expect(test.item(id).isTakenOver).toBeUndefined();
    expect(test.needsUser).toEqual([]);

    test.emit("s-1", ended("completed"));
    await settle();
    await test.decide("continue", "再补一个用例");
    test.looks[1]!.finish("好");
    await settle();
    test.emit("s-1", ended("completed"));
    await settle();
    await expect(test.decide("continue", "再来")).rejects.toThrow("ask_user");
    await test.decide("ask_user", "补了两次仍有一个用例没过");
    expect(test.item(id)).toMatchObject({
      status: "review",
      advice: "补了两次仍有一个用例没过",
    });
    expect(test.needsUser).toEqual([id]);
    expect(test.sent).toHaveLength(3);
  });

  it("只认正在看的那段对话，且只能决定一次", async () => {
    const { test, id } = await stopped();
    const args = { id, decision: "continue", text: "接着做" };
    const chat = { workspacePath: web, agentKey: "agent", sessionId: "main" };
    await expect(test.overseer.decide(args, chat)).rejects.toThrow(
      "不用你决定",
    );
    await test.decide("ask_user", "可以验收");
    await expect(test.decide("continue", "接着做")).rejects.toThrow("已经决定");
    expect(test.needsUser).toEqual([id]);
  });

  it("没交出决定时把它说的话给人；没看成时说明原因", async () => {
    const first = await stopped();
    first.test.looks[0]!.finish("看起来做完了");
    await settle();
    expect(first.test.item(first.id)).toMatchObject({ advice: "看起来做完了" });
    expect(first.test.needsUser).toEqual([first.id]);
    const second = await stopped();
    second.test.looks[0]!.fail("网络断开");
    await settle();
    const item = second.test.item(second.id);
    expect(item.pendingLook).toBeUndefined();
    expect(item.trace.at(-1)!.text).toContain("网络断开");
    expect(second.test.needsUser).toEqual([second.id]);
  });

  it("发不进会话时叫人，重新发送仍是这句话", async () => {
    const { test, id } = await stopped();
    test.flags.canSend = false;
    await test.decide("continue", "补上测试");
    await settle();
    expect(test.item(id)).toMatchObject({ attention: "unsent" });
    expect(test.needsUser).toEqual([id]);
    test.flags.canSend = true;
    await test.engine.retry(id);
    await settle();
    expect(test.sent.at(-1)!.text).toContain("补上测试");
  });
});

describe("不吵、不乱花", () => {
  it("到时间没看完就停下并叫人，只叫一次", async () => {
    const { test, id } = await stopped({ lookTimeoutMs: 40 });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(test.needsUser).toEqual([id]);
    expect(test.lookCancelled).toEqual(["look-1"]);
    await expect(test.decide("continue", "晚了")).rejects.toThrow("不用你决定");
  });

  it("排着队的从开始看算时限，不会还没看完就被交出去", async () => {
    const test = createHarness({ oversight: on(), lookTimeoutMs: 200 });
    const first = await test.begin("甲");
    const second = await test.begin("乙", api);
    test.emit("s-1", ended("completed"));
    test.emit("s-2", ended("completed"));
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 150));
    test.looks[0]!.finish("甲可以验收");
    await settle();
    expect(test.looks).toHaveLength(2);
    // 乙从排队起已过了 200ms，看乙的这一次仍在。
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(test.needsUser).not.toContain(second);
    expect(test.lookCancelled).not.toContain("look-2");
    expect(test.item(second).pendingLook).toBe("stopped");
    expect(test.item(first).status).toBe("review");
  });

  it("一次只看一条，其余排队", async () => {
    const test = createHarness({ oversight: on() });
    await test.begin("甲");
    await test.begin("乙", api);
    test.emit("s-1", ended("completed"));
    test.emit("s-2", ended("completed"));
    await settle();
    expect(test.looks).toHaveLength(1);
    test.looks[0]!.finish("甲可以验收");
    await settle();
    expect(test.looks.map(({ request }) => request.origin.title)).toEqual([
      "甲",
      "乙",
    ]);
  });

  it("当天次数用完后直接提醒，第二天重新算", async () => {
    const today = new Date().toDateString();
    const full = await stopped({
      oversight: on({ day: today, used: 30 }),
    });
    expect(full.test.looks).toEqual([]);
    expect(full.test.needsUser).toEqual([full.id]);
    const next = await stopped({
      oversight: on({ day: "Mon Jan 01 2024", used: 30 }),
    });
    expect(next.test.looks).toHaveLength(1);
    expect(usedToday(parseOversight(next.test.savedOversight()))).toBe(1);
  });

  it("人在会话里说话就让开，交还后马上看", async () => {
    const { test, id } = await stopped();
    test.emit("s-1", { type: "started" });
    await settle();
    expect(test.lookCancelled).toEqual(["look-1"]);
    expect(test.item(id)).toMatchObject({
      status: "running",
      isTakenOver: true,
    });
    test.emit("s-1", ended("completed"));
    await settle();
    expect(test.looks).toHaveLength(1);
    expect(test.needsUser).toEqual([id]);
    await test.engine.handBack(id);
    await settle();
    expect(test.looks).toHaveLength(2);
    expect(test.item(id).isTakenOver).toBeUndefined();
  });

  it("看的途中人直接验收，或关掉开关：停下，不重复处理", async () => {
    const done = await stopped();
    await done.test.engine.complete(done.id);
    await settle();
    expect(done.test.lookCancelled).toEqual(["look-1"]);
    expect(done.test.item(done.id).status).toBe("done");
    expect(done.test.needsUser).toEqual([]);

    const off = await stopped();
    off.test.overseer.setOn(false);
    await settle();
    expect(off.test.lookCancelled).toEqual(["look-1"]);
    expect(off.test.needsUser).toEqual([off.id]);
    expect(off.test.looks).toHaveLength(1);
  });

  it("重启后没看完的接着看，看过的不再看", async () => {
    const { test, id } = await stopped();
    test.flags.isExiting = true;
    test.looks[0]!.fail("应用退出");
    await settle();
    const again = createHarness({ saved: test.saved(), oversight: on() });
    again.overseer.sync();
    await settle();
    expect(again.looks).toHaveLength(1);
    await again.decide("ask_user", "可以验收");
    again.looks[0]!.finish("好");
    await settle();
    const third = createHarness({ saved: again.saved(), oversight: on() });
    third.overseer.sync();
    await settle();
    expect(third.looks).toEqual([]);
    expect(third.item(id)).toMatchObject({ advice: "可以验收" });
  });
});

describe("逐条核对完成标准", () => {
  async function stoppedWithCriteria(stance?: "routine") {
    const test = createHarness({
      oversight: on(),
      ...(stance ? { stance } : {}),
    });
    const id = await test.engine.create(
      {
        title: "加折扣",
        criteria: "- 三个用例通过\n- 全部测试通过",
        project: web,
      },
      "user",
    );
    await test.engine.start(id);
    await settle();
    test.emit("s-1", ended("completed"));
    await settle();
    return { test, id };
  }

  it("看的时候按编号列出标准；核对记在跟进项上，卡片按条显示", async () => {
    const { test, id } = await stoppedWithCriteria();
    const { note } = test.looks[0]!.request;
    expect(note).toContain("1. 三个用例通过\n2. 全部测试通过");
    expect(note).toContain("checks 逐条核对");
    await test.decide("continue", "还没跑全部测试，补上", undefined, {
      checks: [{ criterion: 1, met: true, evidence: "三个用例都过了" }],
    });
    await settle();
    expect(checklistOf(test.item(id))).toEqual([
      {
        criterion: "三个用例通过",
        check: {
          criterion: "三个用例通过",
          isMet: true,
          evidence: "三个用例都过了",
        },
      },
      { criterion: "全部测试通过" },
    ]);
    expect(test.item(id).trace.some(({ text }) => text.includes("1/1"))).toBe(
      true,
    );
    // 换个实例读回来，核对还在。
    expect(createHarness({ saved: test.saved() }).item(id).checks).toEqual(
      test.item(id).checks,
    );
  });

  it("编号不对、没写证据的不收；结束要每条都做到", async () => {
    const { test, id } = await stoppedWithCriteria("routine");
    await expect(
      test.decide("continue", "补", undefined, {
        checks: [{ criterion: 3, met: true, evidence: "看过" }],
      }),
    ).rejects.toThrow("1～2");
    await expect(
      test.decide("continue", "补", undefined, {
        checks: [{ criterion: 1, met: true, evidence: "" }],
      }),
    ).rejects.toThrow("evidence");
    await expect(
      test.decide("complete", "做完了", undefined, {
        checks: [{ criterion: 1, met: true, evidence: "用例过了" }],
      }),
    ).rejects.toThrow("逐条核对");
    await test.decide("complete", "做完了", undefined, {
      checks: [
        { criterion: 1, met: true, evidence: "用例过了" },
        { criterion: 2, met: true, evidence: "npm test 全过" },
      ],
    });
    await settle();
    expect(test.item(id)).toMatchObject({
      status: "done",
      checks: [{ isMet: true }, { isMet: true }],
    });
  });

  it("改了完成标准，原来的核对对不上就不算", async () => {
    const test = createHarness();
    const id = await test.engine.create(
      { title: "加折扣", criteria: "用例通过", project: web },
      "user",
    );
    await test.engine.check(id, [
      { criterion: "用例通过", isMet: true, evidence: "看过" },
    ]);
    await test.engine.edit(id, { criteria: "全部测试通过" }, "user");
    expect(checklistOf(test.item(id))).toEqual([{ criterion: "全部测试通过" }]);
  });

  it("这次没核对的那条留着上次的，同一条以新的为准", async () => {
    const test = createHarness();
    const id = await test.engine.create(
      { title: "加折扣", criteria: "用例通过\n全部测试通过", project: web },
      "user",
    );
    await test.engine.check(id, [
      { criterion: "用例通过", isMet: true, evidence: "看过" },
      { criterion: "全部测试通过", isMet: false, evidence: "还有两个失败" },
    ]);
    await test.engine.check(id, [
      { criterion: "全部测试通过", isMet: true, evidence: "npm test 全过" },
    ]);
    expect(
      checklistOf(test.item(id)).map(({ check }) => check?.evidence),
    ).toEqual(["看过", "npm test 全过"]);
  });
});

describe("替你定（迭代 4）", () => {
  it("都问我：做完交人验收，不能自己结束；决定要写依据和类别", async () => {
    const { test } = await stopped();
    const { note } = test.looks[0]!.request;
    expect(note).toContain("「都问我」");
    expect(note).not.toContain("- complete");
    await expect(test.decide("complete", "做完了")).rejects.toThrow("都问我");
    await expect(
      test.decide("continue", "补测试", undefined, { basis: "" }),
    ).rejects.toThrow("basis");
  });

  it("常规的自己定：有证据时结束、不叫人；人撤回后回到待验收，同类事下次先问", async () => {
    const { test, id } = await stopped({
      stance: "routine",
    });
    expect(test.looks[0]!.request.note).toContain("- complete");
    await test.decide("complete", "折扣做完了：测试全过", undefined, {
      category: "测试全过即可验收",
    });
    test.looks[0]!.finish("好");
    await settle();
    expect(test.item(id)).toMatchObject({
      status: "done",
      outcome: "completed",
      decisions: [
        {
          kind: "complete",
          text: "折扣做完了：测试全过",
          basis: "完成标准",
          category: "测试全过即可验收",
        },
      ],
    });
    expect(test.item(id).trace.at(-1)!.text).toContain("依据：完成标准");
    expect(test.needsUser).toEqual([]);
    // 换个实例读回来，决定还在。
    expect(createHarness({ saved: test.saved() }).item(id).decisions).toEqual(
      test.item(id).decisions,
    );

    const [decision] = test.item(id).decisions!;
    await test.engine.withdraw(id, decision!.id);
    expect(test.item(id)).toMatchObject({
      status: "review",
      decisions: [{ outcome: "withdrawn" }],
    });
    expect(test.item(id).outcome).toBeUndefined();
    expect(test.item(id).trace.at(-1)).toMatchObject({
      kind: "user",
      text: "撤回 Supervisor 的结束",
      isIntervention: true,
    });
    await expect(test.engine.withdraw(id, decision!.id)).rejects.toThrow(
      "不能撤回",
    );

    await test.engine.reply(id, "还差 README");
    await settle();
    test.emit("s-1", ended("completed"));
    await settle();
    const { note } = test.looks.at(-1)!.request;
    expect(note).toContain("同类事这次交给用户：测试全过即可验收");
    // 撤回过的事，换个类别也不能再自己结束。
    expect(note).toContain("用户撤回过你对这件事的结束");
    expect(note).not.toContain("- complete");
    await expect(
      test.decide("complete", "README 也补了", undefined, {
        category: "已按用户要求改完",
      }),
    ).rejects.toThrow("撤回过");
    expect(test.item(id).status).not.toBe("done");
  });

  it("替人回答记成决定；人纠正时会话在做，就等这一轮停下再发", async () => {
    const test = createHarness({ oversight: on(), stance: "routine" });
    const id = await test.begin("加折扣");
    test.setItems("s-1", [{ kind: "assistant", text: "变量叫什么？" }]);
    test.emit("s-1", ended("completed"));
    await settle();
    await test.decide("continue", "叫 discountRate", undefined, {
      basis: "默认处理",
      category: "变量命名",
    });
    test.looks[0]!.finish("好");
    await settle();
    expect(test.item(id)).toMatchObject({
      status: "running",
      decisions: [{ kind: "answer", text: "叫 discountRate" }],
    });
    expect(test.item(id).trace.at(-1)!.text).toBe(
      "Supervisor 替你回答：叫 discountRate（依据：默认处理）",
    );

    const [decision] = test.item(id).decisions!;
    const sent = test.sent.length;
    await test.engine.correct(id, decision!.id, "叫 rate");
    expect(test.sent).toHaveLength(sent);
    expect(test.item(id)).toMatchObject({
      status: "running",
      pendingReply: "叫 rate",
      decisions: [{ outcome: "corrected" }],
    });
    await expect(test.engine.correct(id, decision!.id, "再改")).rejects.toThrow(
      "处理过",
    );

    test.emit("s-1", ended("completed"));
    await settle();
    expect(test.sent.at(-1)!.text).toContain("叫 rate");
    expect(test.item(id).status).toBe("running");
    expect(test.item(id).pendingReply).toBeUndefined();
    expect(test.looks).toHaveLength(1);
    expect(test.needsUser).toEqual([]);
  });

  it("纠正时会话停着就马上发", async () => {
    const test = createHarness({ oversight: on(), stance: "routine" });
    const id = await test.begin("加折扣");
    test.setItems("s-1", [{ kind: "assistant", text: "变量叫什么？" }]);
    test.emit("s-1", ended("completed"));
    await settle();
    await test.decide("continue", "叫 discountRate", undefined, {
      category: "变量命名",
    });
    test.looks[0]!.finish("好");
    await settle();
    test.emit("s-1", ended("completed"));
    await settle();
    await test.decide("ask_user", "可以验收");
    test.looks[1]!.finish("好");
    await settle();
    const [decision] = test.item(id).decisions!;
    await test.engine.correct(id, decision!.id, "叫 rate");
    await settle();
    expect(test.sent.at(-1)!.text).toContain("叫 rate");
    expect(test.item(id).trace.at(-1)).toMatchObject({
      text: "纠正 Supervisor 的回答：叫 rate",
      isIntervention: true,
    });
  });

  it("做完了又纠正回答：接着做，待办跟着回到进行中", async () => {
    const test = createHarness({ oversight: on(), stance: "routine" });
    const id = await test.begin("加折扣");
    test.setItems("s-1", [{ kind: "assistant", text: "变量叫什么？" }]);
    test.emit("s-1", ended("completed"));
    await settle();
    await test.decide("continue", "叫 discountRate", undefined, {
      category: "变量命名",
    });
    test.looks[0]!.finish("好");
    await settle();
    test.emit("s-1", ended("completed"));
    await settle();
    await test.decide("ask_user", "可以验收");
    test.looks[1]!.finish("好");
    await settle();
    await test.engine.complete(id);
    await settle();
    expect(test.item(id).status).toBe("done");
    const [decision] = test.item(id).decisions!;
    await test.engine.correct(id, decision!.id, "叫 rate");
    await settle();
    expect(test.item(id).status).toBe("running");
    expect(test.reopened).toEqual([id]);
  });
});

describe("授权（迭代 4）", () => {
  const rule = (id: string, action: string, isAsk = false) => ({
    id,
    action,
    scope: "decision" as const,
    ...(isAsk ? { isAsk: true as const } : {}),
    project: null,
    reason: "",
    status: "allowed" as const,
    askedAt: 0,
  });

  it("都问我时，属于人授权的那类才能自己结束，要写许可 ID", async () => {
    const { test, id } = await stopped({
      permissions: [rule("p-ok", "测试全过即可验收的改动")],
    });
    const { note } = test.looks[0]!.request;
    expect(note).toContain("「Agent · M1」");
    expect(note).toContain("[p-ok] 测试全过即可验收的改动");
    expect(note).toContain("- complete");
    await expect(test.decide("complete", "做完了")).rejects.toThrow("都问我");
    await expect(
      test.decide("complete", "做完了", undefined, { permissionId: "nope" }),
    ).rejects.toThrow("没有这条授权");
    // 换个说法套用授权不行。
    await expect(
      test.decide("complete", "做完了", undefined, {
        permissionId: "p-ok",
        category: "测试全过即可验收的功能",
      }),
    ).rejects.toThrow("照抄");
    await test.decide("complete", "做完了：测试全过", undefined, {
      permissionId: "p-ok",
      basis: "许可：测试全过即可验收的改动",
      category: "测试全过即可验收的改动",
    });
    expect(test.item(id)).toMatchObject({
      status: "done",
      outcome: "completed",
    });
  });

  it("要问我的那类，档位再高也交给人；交给人时记下类别，状态一变就作废", async () => {
    const { test, id } = await stopped({
      stance: "free",
      permissions: [rule("p-ask", "改动数据库结构", true)],
    });
    expect(test.looks[0]!.request.note).toContain(
      "一律交给用户：\n- [p-ask] 改动数据库结构",
    );
    await expect(
      test.decide("continue", "加一列", undefined, {
        category: "改动数据库结构。",
      }),
    ).rejects.toThrow("用户要你问他这类事");
    await expect(
      test.decide("ask_user", "建议加一列", undefined, { category: "" }),
    ).rejects.toThrow("category");
    await test.decide("ask_user", "建议加一列", undefined, {
      category: "改动数据库结构",
    });
    test.looks[0]!.finish("好");
    await settle();
    expect(test.item(id)).toMatchObject({
      advice: "建议加一列",
      adviceCategory: "改动数据库结构",
    });
    await test.engine.reply(id, "加吧");
    expect(test.item(id).adviceCategory).toBeUndefined();
  });

  it("换了执行环境就按那个环境的默认处理，没设过的是都问我", async () => {
    const { test } = await stopped({
      permissions: [
        {
          id: "p-other",
          action: "free",
          scope: "stance",
          environment: { key: "other/m2", label: "Other · M2" },
          stance: "free",
          project: null,
          reason: "",
          status: "allowed",
          askedAt: 0,
        },
      ],
    });
    expect(test.looks[0]!.request.note).toContain("默认处理是「都问我」");
    expect(test.looks[0]!.request.note).not.toContain("- complete");
    expect(test.ledger.store.getState().environments).toContainEqual(
      environment,
    );
  });
});

describe("复盘的数据（迭代 4）", () => {
  it("人处理交来的事后记下：直接通过、照建议回、另有安排", async () => {
    const { test, id } = await stopped();
    await test.decide("ask_user", "可以验收", undefined, {
      category: "测试全过即可验收的改动",
    });
    test.looks[0]!.finish("好");
    await settle();
    const record = test.item(id).adviceRecord;
    expect(record).toBeTruthy();
    await test.engine.complete(id);
    expect(test.handled).toEqual([[record, "accepted"]]);
    expect(test.item(id).adviceRecord).toBeUndefined();

    const asking = createHarness({ oversight: on() });
    const other = await asking.begin("加折扣");
    asking.setItems("s-1", [{ kind: "assistant", text: "打几折？" }]);
    asking.emit("s-1", ended("completed"));
    await settle();
    await asking.decide("ask_user", "建议 85 折", "打 85 折", {
      category: "折扣比例",
    });
    asking.looks[0]!.finish("好");
    await settle();
    await asking.engine.reply(other, "打 85 折");
    expect(asking.handled.map(([, outcome]) => outcome)).toEqual(["followed"]);
    // 自己定的不算交来的事。
    await asking.engine.drop(other);
    expect(asking.handled).toHaveLength(1);
  });
});
