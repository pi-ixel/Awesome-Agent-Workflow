import { afterEach, expect, test } from "vitest";
import {
  statusText,
  workDoingText,
} from "../../../src/plugins/supervisor/matters/model.ts";
import { isLooking } from "../../../src/plugins/supervisor/works/lookOnly.ts";
import {
  createHarness,
  ran,
  settle,
  type Harness,
  type HarnessOptions,
} from "./harness.ts";

const opened: Harness[] = [];
afterEach(() => opened.splice(0).forEach((sv) => sv.dispose()));

const passed = "3 passed (3)";

/** 做完、每条都有证据，只差交出去。 */
async function proven(
  extra: object = {},
  needsAcceptance = false,
  pace: HarnessOptions["pace"] = {},
) {
  const sv = await createHarness({ needsAcceptance, pace });
  opened.push(sv);
  const { id } = await sv.begin(extra as Record<string, unknown>);
  sv.reply("s-1", "做完了", ran("npm test", passed));
  await settle();
  await sv.tool("matter_check", {
    id,
    checks: ["c1", "c2"].map((criterion) => ({
      criterion,
      met: true,
      note: "做到了",
      evidence: { kind: "command", quote: passed },
    })),
  });
  const end = (more: object = {}) =>
    sv.tool("matter_end", { id, result: "满减上线", ...more });
  return { sv, id, end };
}

test("平时的活做完直接交：不用填什么，也不另外挑错", async () => {
  const { sv, end } = await proven({ risk: "none" });
  await end({ risk: "none" });
  expect(sv.matter()).toMatchObject({ outcome: "completed" });
  expect(sv.matter().works).toHaveLength(1);
});

test("出了错很难收回的：先另找会话挑错，不给它看标准，也让用户知道；处理完才交，不挑第二遍", async () => {
  const { sv, id, end } = await proven({ risk: "money" });
  // 交的时候又说不难收回，以前面说过的为准。
  const wait = await end({ risk: "none" });
  for (const part of ["告诉用户", "为什么这件要审查", "直接交"])
    expect(wait).toContain(part);
  await settle();
  const critique = sv.matter().works[1]!;
  expect(critique).toMatchObject({ isCritique: true, isReadOnly: true });
  expect(statusText(sv.matter())).toBe("交付前审查中");
  // 它忘了说，界面上也写着在等什么、怎么跳过。
  expect(workDoingText(critique).reason).toMatch(/难以挽回.*几分钟.*直接交/);
  const sent = sv.fake.sent.at(-1)!.text;
  expect(sent).toContain("最怕：钱算错");
  expect(sent).toContain("做个满减");
  expect(sent).not.toContain("折后满 300 减 50");
  await expect(end()).rejects.toThrow("没停下");

  sv.reply(critique.session!.sessionId, "最怕全退时多退：读退款怎么算");
  await settle();
  await expect(end({ handled: "没问题" })).rejects.toThrow("先审它");
  await sv.tool("work_say", {
    matterId: id,
    workId: "w2",
    text: "可以，照着查",
    plan: "look",
  });
  await settle();
  sv.reply(critique.session!.sessionId, "全退 300 元的单退了 300，多退 50");
  await settle();
  await expect(end()).rejects.toThrow("多退 50");
  await end({ handled: "多退的改好了，全退正好 250" });
  expect(sv.matter(id).outcome).toBe("completed");
  expect(sv.matter(id).works).toHaveLength(2);
});

test("先想后查：没审过设计不让查；审的时候定能不能跑命令；做的人怎么说、完成标准都不告诉它", async () => {
  const { sv, id, end } = await proven({ risk: "data" });
  await end({ result: "清理好了，只删过期的日报" });
  await settle();
  const critic = sv.matter().works[1]!.session!.sessionId;
  const last = () => sv.fake.sent.at(-1)!;
  const say = (text: string, plan?: string) =>
    sv.tool("work_say", { matterId: id, workId: "w2", text, plan });
  expect(last().text).toContain("审视设计");
  expect(last().text).not.toContain("只删过期的日报");
  expect(sv.fake.readOnly.has(critic)).toBe(true);
  expect(workDoingText(sv.matter().works[1]!).title).toContain("制定审查方案");
  await expect(say("查吧", "look")).rejects.toThrow("还在忙");

  sv.reply(critic, "最怕把月报也删了：读匹配文件名的规则");
  await settle();
  await expect(say("查吧")).rejects.toThrow("审视设计");
  await say("日期算错会多删一天，也要查", "redo");
  await settle();
  expect(last().text).toContain("还是只想不查");
  expect(sv.fake.readOnly.has(critic)).toBe(true);

  sv.reply(critic, "加上了：自己造日期单独试那一段");
  await settle();
  expect(await say("可以，照着查", "try")).toContain("准备重点查哪几件事");
  await settle();
  expect(last().text).toContain("只跑设计里写了的");
  expect(last().text).not.toContain("折后满 300 减 50");
  expect(sv.fake.readOnly.has(critic)).toBe(false);
  expect(workDoingText(sv.matter().works[1]!).title).toContain("逐项审查");
});

test("想的时候只能看：要动手的拒绝；不问就动手的停下它、提醒，总这样就不挑了，如实说", async () => {
  const { sv, end } = await proven({ risk: "data" }, true);
  await end();
  await settle();
  const critic = sv.matter().works[1]!.session!;
  const refuses = (call: object, session = critic) =>
    sv.runner.refuses(session, [call as Record<string, unknown>]);
  const run = (command: string) => ({ kind: "execute", rawInput: { command } });
  expect(refuses(run("node src/clean.js"))).toBe(true);
  expect(refuses({ kind: "edit" })).toBe(true);
  expect(refuses(run("git diff && ls out"))).toBe(false);
  expect(refuses({ kind: "read" })).toBe(false);
  // 做的会话不归这里管。
  expect(refuses(run("npm test"), sv.matter().works[0]!.session)).toBe(false);

  const { sessionId } = critic;
  sv.fake.act(sessionId, { toolCallId: "1", ...run("git status") });
  expect(sv.fake.cancelled).not.toContain(sessionId);
  for (const id of ["2", "3"]) {
    sv.fake.act(sessionId, { toolCallId: id, ...run("node src/clean.js") });
    await settle(40);
    expect(sv.fake.sent.at(-1)!.text).toContain("已经被停下了");
    expect(sv.matter().works[1]!.status).toBe("running");
  }
  sv.fake.act(sessionId, { toolCallId: "4", ...run("node src/clean.js") });
  await settle(40);
  expect(sv.matter().works[1]).toMatchObject({ status: "failed" });
  await end({ ask: "行吗？" });
  expect(sv.matter().waiting?.checked).toContain("未能完成");
});

test("只看的命令认得出来，认不出的都当成会动手", () => {
  for (const command of [
    "git status --short && git diff",
    "git -C D:/web log --oneline -5",
    'grep -rn "clean|unlink" src | head -20',
    "ls -la out 2>/dev/null; cat package.json",
    'powershell -NoProfile -Command "Get-Content src/a.js"',
    "bash -lc 'git show HEAD'",
    "git branch -a && git stash list",
    "git -C D:/web remote -v; git tag -l",
    "sed -n '10,40p' src/a.js",
    "cat a.csv | cut -d, -f1 | sort -r | uniq -c",
    "ls out || true",
    'ls out; git check-ignore -v out || echo "没有忽略"',
  ])
    expect(isLooking(command), command).toBe(true);
  for (const command of [
    "npm test",
    "git branch -D old",
    "git branch new",
    "git stash",
    "git stash drop",
    "git remote add o x",
    "git tag v1",
    "sed -i 's/a/b/' a.js",
    "sed -n 'w b' a.js",
    "sort a -o a",
    "sort -oa a",
    "uniq a b",
    "node src/clean.js --dry-run",
    "ls; rm -rf out",
    "cat a > b",
    'echo "$(rm a)"',
    "find . -name x -delete",
    "find . -exec rm {} ;",
    "git diff --output=a.txt",
    "git checkout .",
    "ls & del a",
    'ls "D:\\a\\" ; rm b ; ls "c"',
    "bash -c 'ls; rm a'",
    "",
  ])
    expect(isLooking(command), command).toBe(false);
});

test("开始时没写、交的时候才说碰到数据的，也挑", async () => {
  const { sv, end } = await proven();
  expect(await end({ risk: "data" })).toContain("还没有交");
  await settle();
  expect(sv.matter()).toMatchObject({ risk: "data" });
  expect(sv.matter().works).toHaveLength(2);
});

test("审查范围按设置：选全部的平时的活也审，用的是他改过的要求；选不审查的高风险也直接交", async () => {
  const all = await proven({ risk: "none" }, false, { reviewMode: "all" });
  await all.end();
  await settle();
  expect(all.sv.matter().works[1]).toMatchObject({ isCritique: true });
  expect(all.sv.fake.sent.at(-1)!.text).toContain("最坏会出什么事");

  const none = await proven({ risk: "money" }, true, { reviewMode: "none" });
  await none.end({ ask: "行吗？" });
  expect(none.sv.matter().works).toHaveLength(1);
  expect(none.sv.matter().waiting).toMatchObject({
    kind: "review",
    checked: "按你的设置，未进行交付前审查。",
  });
});

test("正在挑时用户说直接交：停下来马上交；没说过不行，说这句也不等于通过", async () => {
  const { sv, id, end } = await proven({ risk: "money" }, true);
  await end();
  await settle();
  await expect(end({ skipSaid: "直接交吧" })).rejects.toThrow("没有说过");
  sv.say("不等了，直接交吧", id);
  await sv.tool(
    "matter_end",
    { id, result: "满减上线", userSaid: "不等了，直接交吧", ask: "行吗？" },
    id,
  );
  await settle();
  expect(sv.matter(id)).toMatchObject({
    isDirect: true,
    waiting: { kind: "review", checked: "你要求直接交付，未进行交付前审查。" },
  });
  expect(sv.matter(id).outcome).toBeUndefined();
  expect(["running", "queued"]).not.toContain(sv.matter(id).works[1]!.status);
});

test("打回写清差在哪，用户看得到是第几次；同一项再打回要说换了什么做法", async () => {
  const { sv, id } = await proven({ risk: "money" });
  const back = (rework: object) =>
    sv.tool("work_say", {
      matterId: id,
      workId: "w1",
      text: "退款也要按实付算",
      rework,
    });
  await back({ why: "全退会多退 50 元" });
  await settle();
  expect(statusText(sv.matter())).toBe("第 1 次返工中");
  expect(workDoingText(sv.matter().works[0]!)).toEqual({
    title: "写满减，第 1 次返工",
    reason: "全退会多退 50 元",
  });
  sv.reply("s-1", "改了");
  await settle();
  await expect(back({ why: "还是多退" })).rejects.toThrow("换了什么做法");
  await back({ why: "还是多退", different: "先写一条全退的用例再改" });
  await settle();
  expect(sv.fake.sent.at(-1)!.text).toContain("先写一条全退的用例再改");
  expect(sv.matter().works[0]!.rework?.count).toBe(2);
});

test("用户说先给他看：没查完也马上给，写明哪些没查；他没说过不行", async () => {
  const { sv, id } = await proven({ risk: "money" });
  const show = {
    id,
    kind: "review",
    text: "先给你看，行吗？",
    result: "满减能用了",
    unchecked: "退款还没试",
  };
  await expect(sv.tool("matter_ask", show)).rejects.toThrow("userSaid");
  sv.say("先给我看看", id);
  await sv.tool("matter_ask", { ...show, userSaid: "先给我看看" }, id);
  expect(sv.matter().waiting).toMatchObject({
    kind: "review",
    checked: "先给你看的，这些还没查：退款还没试",
  });
});

test("它自己写成、没开过会话的，用户说可以就结束", async () => {
  const sv = await createHarness();
  opened.push(sv);
  const { id } = await sv.plan({ works: undefined });
  sv.say("可以，就用这版");
  await sv.tool("matter_end", {
    id,
    result: "公告写好了",
    userSaid: "可以，就用这版",
  });
  expect(sv.matter(id).outcome).toBe("completed");
});
