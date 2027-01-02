import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { keepWoff2 } from "../../scripts/woff2Only.ts";

const faces = (css: string) => css.match(/@font-face\s*\{[^}]*\}/g) ?? [];

// 安装包有体积上限。公式字体的 woff、ttf 后备 WebView2 用不到，打进去白占约 0.6 MB。
it("公式字体只打包 woff2，一种字体也不少", () => {
  const css = readFileSync("node_modules/katex/dist/katex.min.css", "utf8");
  const kept = faces(keepWoff2(css));
  expect(kept).toHaveLength(faces(css).length);
  expect(kept.length).toBeGreaterThan(0);
  for (const face of kept) {
    expect(face).toMatch(/src:url\([^)]+\.woff2\) format\("woff2"\)/);
    expect(face).not.toMatch(/\.(?:woff|ttf)\)/);
  }
});

it("没有 woff2 的字体和别的地址不动", () => {
  const css =
    '@font-face{font-family:A;src:url(a.woff) format("woff"),url(a.ttf) format("truetype")}.b{background:url(b.webp)}';
  expect(keepWoff2(css)).toBe(css);
});
