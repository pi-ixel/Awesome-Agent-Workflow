/**
 * 字体只打包 woff2。数学公式的样式（KaTeX）给老浏览器另备了 woff 和 ttf，
 * WebView2 用不到，却会占掉安装包约 0.6 MB。
 */
import type { Plugin } from "vite";

const legacySource =
  /,\s*url\([^)]*\.(?:woff|ttf)(?:\?[^)]*)?["']?\)\s*format\(["']?(?:woff|truetype)["']?\)/g;

/** 去掉排在 woff2 后面的 woff、ttf 后备；没有 woff2 的字体不动。 */
export const keepWoff2 = (css: string) =>
  css.replace(/src:[^;}]*/g, (src) =>
    /format\(["']?woff2["']?\)/.test(src) ? src.replace(legacySource, "") : src,
  );

/** 放在 tailwindcss() 后面：那时 @import 的样式已经并进来，字体地址还没处理。 */
export function woff2Only(): Plugin {
  return {
    name: "aaw-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (!/\.css(?:\?|$)/.test(id) || !code.includes("@font-face")) return;
      return { code: keepWoff2(code), map: null };
    },
  };
}
