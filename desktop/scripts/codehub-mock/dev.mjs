import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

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
const child = spawn(
  process.execPath,
  ["node_modules/@tauri-apps/cli/tauri.js", "dev", ...options, ...args],
  {
    stdio: "inherit",
    env: {
      CARGO_PROFILE_DEV_DEBUG: "0",
      ...process.env,
      AAW_CODEHUB_MOCK_DIR: "readonly",
    },
  },
);
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
