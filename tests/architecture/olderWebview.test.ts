import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule, type Node } from "postcss";
import { expect, it } from "vitest";

/** 外面有没有一层 `@supports`，确认内核认得 round()。 */
const isGuarded = (node: Node): boolean => {
  for (let parent = node.parent; parent; parent = parent.parent)
    if (
      parent.type === "atrule" &&
      (parent as AtRule).name === "supports" &&
      (parent as AtRule).params.includes("round(")
    )
      return true;
  return false;
};

// 用户机器上的 WebView2 可能比 Chromium 125 旧，不认得 round()。带 var() 的值要到计算时才判无效，
// 前面写的后备值不起作用：开关的宽度曾经因此变成 0，整个应用的开关都看不见。
it("带 var() 的 round() 都放在 @supports 里，旧内核退回普通尺寸", () => {
  const violations: string[] = [];
  for (const file of readdirSync("src", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!file.endsWith(".css")) continue;
    postcss
      .parse(readFileSync(join("src", file), "utf8"))
      .walkDecls((declaration) => {
        const { prop, value } = declaration;
        if (!/(?<![\w-])round\(/.test(value) || !value.includes("var(")) return;
        if (!isGuarded(declaration))
          violations.push(
            `${file.replaceAll("\\", "/")}:${declaration.source?.start?.line} ${prop}`,
          );
      });
  }
  expect(violations).toEqual([]);
});
