import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import postcss from "postcss";
import {
  appearanceFields,
  defaultAppearance,
} from "../../src/plugins/workbench/config.ts";

it("玻璃材质不能隐藏控件、改变命中区域或接管分栏尺寸", () => {
  const violations: string[] = [];
  const material = join("shared", "styles", "glass.css");
  for (const file of readdirSync("src", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!file.endsWith(".css")) continue;
    const css = readFileSync(join("src", file), "utf8");
    if (file !== material && !css.includes("theme-glass")) continue;
    postcss.parse(css).walkDecls((decl) => {
      // 包括嵌套选择器和容器查询。背景伪元素必须允许淡出和穿透点击。
      const selectors: string[] = [];
      for (
        let node: postcss.AnyNode | undefined = decl.parent;
        node;
        node = node.parent
      ) {
        if (node.type === "rule") selectors.push(node.selector);
      }
      const selector = selectors.reverse().join(" ");
      if (file !== material && !selector.includes("theme-glass")) return;
      if (/::(?:before|after)$/.test(selector)) return;
      const { prop, value } = decl;
      if (
        (prop === "display" && value === "none") ||
        (prop === "visibility" && value !== "visible") ||
        (prop === "opacity" && Number(value) === 0) ||
        prop === "pointer-events" ||
        /^(flex-basis|grid-template-columns|grid-template-rows|order)$/.test(
          prop,
        ) ||
        (prop === "flex" && value !== "none") ||
        (decl.important && /^(?:min-|max-)?(?:width|inline-size)$/.test(prop))
      ) {
        violations.push(`${file} ${selector} { ${decl.toString()} }`);
      }
    });
  }
  expect(violations).toEqual([]);
});

it("全局玻璃默认关闭，重复渲染的能力卡使用轻量材质", () => {
  expect(defaultAppearance.glassEnabled).toBe(false);
  expect(appearanceFields).toContain("glassEnabled");
  const css = readFileSync("src/shared/styles/glass.css", "utf8");
  const blurOwners: string[] = [];
  postcss.parse(css).walkDecls("backdrop-filter", (decl) => {
    if (decl.value.includes("blur("))
      blurOwners.push(decl.parent?.type === "rule" ? decl.parent.selector : "");
  });
  expect(blurOwners).toHaveLength(1);
  expect(
    readFileSync("src/shared/ui/CapabilityCardEdge.css", "utf8"),
  ).not.toContain("backdrop-filter");
  expect(blurOwners[0]).toContain('[data-glass-layer="chrome"]');
  expect(blurOwners[0]).toContain('[data-glass-layer="floating"]');
  expect(blurOwners[0]).toContain(".hint-surface");
  expect(blurOwners[0]).not.toMatch(/message|\bpre\b|code|bg-base/);
  // 只有吸附期间允许在拖拽标签下局部磨砂。自由移动时不能采样整张预览。
  expect(blurOwners[0]).toMatch(
    /\[data-file-drag-preview\][^,]*\[data-joined=/,
  );
  expect(css).toContain("prefers-reduced-transparency");
  expect(css).toContain("@supports (backdrop-filter:");
});

it("常驻色带复用预渲染图片，双层解码尺寸不随窗口或缩放增长", () => {
  const styles = join("src", "shared", "styles");
  const css = readFileSync(join(styles, "index.css"), "utf8");
  for (const theme of ["dark", "warm"]) {
    for (const variant of ["", "-frosted"]) {
      const file = `glass-${theme}${variant}.png`;
      expect(css).toContain(`--glass${variant}-art: url("./${file}")`);
      const png = readFileSync(join(styles, file));
      // PNG 的 IHDR 记录解码宽高，每个主题两幅 RGBA 图像合计不超过 5 MiB。
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1024, 600]);
    }
  }
});

it("背景模糊从共享样式表分配，业务控件不能绕过材质和降低透明度规则", () => {
  const outside: string[] = [];
  const material = join("src", "shared", "styles", "glass.css");
  for (const file of readdirSync("src", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!/\.(css|tsx?)$/.test(file)) continue;
    const path = join("src", file);
    if (path === material) continue;
    const source = readFileSync(path, "utf8");
    // 同时覆盖 CSS、内联样式与 Tailwind。CSS.supports 的只读能力检查不创建合成层。
    if (
      /backdrop-filter\s*:|backdropFilter\s*[:=]|\bbackdrop-(?:blur\b|\[blur\()/.test(
        source,
      )
    ) {
      outside.push(file);
    }
  }
  expect(outside).toEqual([]);
});
