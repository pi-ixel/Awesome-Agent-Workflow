/** 工作方法里只动用户说的那一步，其余原样。 */
import { expect, test } from "vitest";
import {
  editSteps,
  stepsOf,
  stepsText,
} from "../../../src/plugins/supervisor/bots/method.ts";

const text = "先通读一遍。\n\n1. 列出变更\n2. 写正文\n3. 检查链接\n";

test("改写、补上、去掉、挪位置：编号接着排，别的行不变", () => {
  const edit = (change: Parameters<typeof editSteps>[1]) =>
    editSteps(text, change);
  expect(edit({ from: "写正文", to: "先写结论再写正文" })).toBe(
    text.replace("写正文", "先写结论再写正文"),
  );
  expect(edit({ to: "核对数字", after: "写正文" })).toBe(
    "先通读一遍。\n\n1. 列出变更\n2. 写正文\n3. 核对数字\n4. 检查链接\n",
  );
  expect(edit({ to: "发给我看" })).toContain("3. 检查链接\n4. 发给我看\n");
  expect(edit({ from: "列出变更" })).toBe(
    "先通读一遍。\n\n1. 写正文\n2. 检查链接\n",
  );
  expect(edit({ from: "列出变更", to: "列出变更", after: "写正文" })).toBe(
    "先通读一遍。\n\n1. 写正文\n2. 列出变更\n3. 检查链接\n",
  );
});

test("分了几段各自编号的，互不影响；短横和没编号的照原样", () => {
  const parts = "## 写\n1. 甲\n2. 乙\n## 查\n1. 丙\n2. 丁\n- 戊";
  expect(editSteps(parts, { to: "新", after: "甲" })).toBe(
    "## 写\n1. 甲\n2. 新\n3. 乙\n## 查\n1. 丙\n2. 丁\n- 戊",
  );
  expect(editSteps(parts, { to: "新" })).toBe(`${parts}\n- 新`);
  expect(stepsOf(parts)).toContain("戊");
});

test("给人看的一句写明差在哪", () => {
  const said = (change: Parameters<typeof editSteps>[1]) =>
    stepsText(text, editSteps(text, change));
  expect(said({ from: "写正文", to: "先写结论" })).toBe(
    "“写正文”改成“先写结论”",
  );
  expect(said({ to: "核对数字" })).toBe("加上“核对数字”");
  expect(said({ from: "写正文" })).toBe("去掉“写正文”");
  expect(said({ from: "列出变更", to: "列出变更", after: "写正文" })).toBe(
    "调整了先后",
  );
});
