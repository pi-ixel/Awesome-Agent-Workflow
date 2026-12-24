import { expect, it } from "vitest";
import { markdownPlainText } from "../../src/shared/ui/markdown/plainText.ts";

it("去掉标记，各段连成一行", () => {
  expect(
    markdownPlainText(
      [
        "## 结果",
        "**满减**已经上线，改了 `cart.ts` 和 [说明](README.md)。",
        "",
        "- 测试全过",
        "- [ ] 还差~~图标~~文案",
        "",
        "| 项目 | 结果 |",
        "| --- | :-: |",
        "| shop-api | 通过 |",
      ].join("\n"),
    ),
  ).toBe(
    "结果 满减已经上线，改了 cart.ts 和 说明。 测试全过 还差图标文案 项目 结果 shop-api 通过",
  );
});

it("本来就是普通文字的原样留着", () => {
  expect(markdownPlainText("等 5~8 分钟，a_b_c * 2 < 10")).toBe(
    "等 5~8 分钟，a_b_c * 2 < 10",
  );
  expect(markdownPlainText("")).toBe("");
});
