/** 不打开会话，也说得清它这一轮做到哪一步。 */
import { expect, it } from "vitest";
import { describeDoing } from "../../../../src/plugins/project/conversation/sessionDoing.ts";
import type { SessionItem } from "../../../../src/plugins/project/conversation/types.ts";

const user = { kind: "user", createdAt: "2026-12-24T08:00:00.000Z" };
const says = (text: string) => ({ kind: "assistant", text });
const tool = (extra: object) => ({
  kind: "tool",
  title: "",
  toolKind: null,
  rawInput: {},
  resultSummary: "",
  ...extra,
});
const read = (...items: readonly object[]) =>
  describeDoing(items as unknown as readonly SessionItem[]);

it("写最近说的一句和说完之后在做的那一步，从这一轮开始算时间", () => {
  const run = tool({
    toolKind: "execute",
    rawInput: { command: ["bash", "-lc", 'cd "D:/web" && npm test'] },
  });
  expect(
    read(user, says("上一轮说的"), user, says("先看代码。\n再跑测试。"), run),
  ).toEqual({
    said: "再跑测试。",
    step: "跑测试",
    since: Date.parse(user.createdAt),
  });
  // 说完没有别的动作，就不写更早的那一步。
  expect(read(user, run, says("测试过了"))).toMatchObject({
    said: "测试过了",
    step: "",
  });
  expect(read(user, says("上一轮说的"), user)).toMatchObject({
    said: "",
    step: "",
  });
});

it("应用自己的工具写中文名，改文件写文件名", () => {
  const step = (extra: object) => read(user, tool(extra)).step;
  expect(step({ toolName: "mcp__aaw-supervisor__work_evidence" })).toBe(
    "核对会话做的结果",
  );
  expect(
    step({ toolKind: "edit", rawInput: { file_path: "D:\\web\\a.ts" } }),
  ).toBe("修改 a.ts");
});

it("运行命令只说在看代码还是跑测试，不写命令原文", () => {
  const step = (command: unknown, toolKind: string | null = "execute") =>
    read(user, tool({ toolKind, rawInput: { command } })).step;
  expect(step("npx vitest run src")).toBe("跑测试");
  expect(step("Get-Content src/coupon.test.js")).toBe("看代码");
  expect(step('cd "D:/web" && git diff')).toBe("看代码");
  expect(step("npm install")).toBe("运行命令");
  expect(step(undefined, "read")).toBe("看代码");
});
