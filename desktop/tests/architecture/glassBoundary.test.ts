import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import postcss from "postcss";
import {
  appearanceFields,
  defaultAppearance,
} from "../../src/plugins/workbench/config.ts";

it("玻璃是独立的默认关闭字段，模糊仅由共享窗口分区和浮层材质持有", () => {
  expect(defaultAppearance.glassEnabled).toBe(false);
  expect(appearanceFields).toContain("glassEnabled");
  const css = readFileSync("src/shared/styles/glass.css", "utf8");
  const blurOwners: string[] = [];
  postcss.parse(css).walkDecls("backdrop-filter", (decl) => {
    if (decl.value.includes("blur("))
      blurOwners.push(decl.parent?.type === "rule" ? decl.parent.selector : "");
  });
  expect(blurOwners).toHaveLength(1);
  expect(blurOwners[0]).toContain('[data-glass-layer="chrome"]');
  expect(blurOwners[0]).toContain('[data-glass-layer="floating"]');
  expect(blurOwners[0]).toContain(".hint-surface");
  expect(blurOwners[0]).not.toMatch(/message|pre|code|bg-base/);
  expect(css).toContain("prefers-reduced-transparency");
  expect(css).toContain("@supports (backdrop-filter:");
});
