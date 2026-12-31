import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
if (args.includes("--release"))
  throw new Error("CodeHub 模拟仅适用于调试构建。");
const options = [];
if (args[0] === "--review-only") {
  args.shift();
  const base = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const config = {
    identifier: "com.aaw.codehub-demo",
    build: {
      devUrl: "http://127.0.0.1:4189",
      beforeDevCommand:
        "npm run dev -- --host 127.0.0.1 --port 4189 --strictPort",
    },
    app: {
      windows: [
        {
          ...base.app.windows[0],
          title: "CodeHub 模拟审查",
          url: "tests/visual/codehubReviewFixture.html",
          decorations: true,
        },
      ],
    },
  };
  options.push("--config", JSON.stringify(config));
}
// 同一开发进程内的模拟 CLI 共享数据，退出后清理本次创建的目录。
const temp = realpathSync(tmpdir());
const dir = mkdtempSync(join(temp, "aaw-codehub-"));
process.once("exit", () => {
  if (dirname(dir) === temp && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const child = spawn(
  process.execPath,
  ["node_modules/@tauri-apps/cli/tauri.js", "dev", ...options, ...args],
  {
    stdio: "inherit",
    env: {
      CARGO_PROFILE_DEV_DEBUG: "0",
      ...process.env,
      // 原生模拟入口由 debug_assertions 控制，禁止本机配置让模拟提交误走真实 CLI。
      CARGO_PROFILE_DEV_DEBUG_ASSERTIONS: "true",
      AAW_CODEHUB_MOCK_DIR: dir,
    },
  },
);
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
