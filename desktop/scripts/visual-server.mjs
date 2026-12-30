import { readdirSync } from "node:fs";
import { build, createServer } from "vite";

// 每个用例仍使用独立浏览器上下文，只合并测试页的模块请求。
// 不打包根入口，启动恢复用例需要逐个拦截原始 bootstrap 模块。
process.env.NODE_ENV = "development";
const outDir = "node_modules/.cache/aaw-visual-pages";
const input = readdirSync("tests/visual")
  .filter((name) => name.endsWith(".html"))
  .map((name) => "tests/visual/" + name);

await build({
  mode: "development",
  logLevel: "warn",
  build: {
    outDir,
    minify: false,
    assetsInlineLimit: 0,
    reportCompressedSize: false,
    rolldownOptions: {
      input,
      output: {
        // 动画验收需要按原文件名拦截并核对蒙版。
        assetFileNames: ({ originalFileNames }) =>
          originalFileNames.find(
            (name) => name.endsWith(".webp") && name.includes("/motion/"),
          ) ?? "assets/[hash]/[name][extname]",
      },
    },
  },
});
const server = await createServer({
  publicDir: outDir,
  server: { host: "127.0.0.1", port: 4178, strictPort: true },
});
await server.listen();
