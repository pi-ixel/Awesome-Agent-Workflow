import { build } from "vite";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
// 在无同源权限的 iframe 内启动。所有脚本、样式与字体本地打包，文稿不能访问宿主 IPC。
const result = await build({
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    write: false,
    lib: { entry: "src/main.ts", name: "OfficeSlides", formats: ["iife"] },
    rollupOptions: { output: { inlineDynamicImports: true } },
    minify: "esbuild",
    reportCompressedSize: false,
  },
});
const assets = result[0].output;
const js = assets
  .find((x) => x.type === "chunk")
  .code.replaceAll("</script", "<\\/script");
const css = assets.find(
  (x) => x.type === "asset" && x.fileName.endsWith(".css"),
).source;
const sig = createHash("sha256").update(js).digest("base64");
writeFileSync(
  join(process.argv[2], "editor.html"),
  '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'sha256-' +
    sig +
    "'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'" +
    '"><style>' +
    css +
    '</style><div id="app"></div><script>' +
    js +
    "</script>",
);
