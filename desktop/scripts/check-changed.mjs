// 改动后的快速检查：类型、lint、受改动影响的测试同时跑，提交前或 CI 再跑全量。
//   npm run check                 未提交的改动
//   npm run check -- origin/main  相对某个提交的全部改动
import { spawn } from "node:child_process";
import { globSync, readFileSync } from "node:fs";

const base = process.argv[2];

// 这些测试直接读源码文件，不出现在 import 关系里，vitest --changed 找不到，所以每次都跑。
const readsSource = (file) => {
  const code = readFileSync(file, "utf8").replace(
    /\bfrom\s+["'][^"']+["']|\bimport\(\s*["'][^"']+["']\s*\)/g,
    "",
  );
  return (
    /\b(readFile|readFileSync|readdirSync|globSync)\b/.test(code) &&
    /["'`](\.{1,2}\/)*(src|src-tauri|docs|scripts)["'`/]/.test(code)
  );
};
const sourceTests = globSync("tests/**/*.test.{ts,tsx}")
  .map((file) => file.replaceAll("\\", "/"))
  .filter(
    (file) => file.startsWith("tests/architecture/") || readsSource(file),
  );

// 直接用 node 启动，不经 shell：参数不用转义，Windows 上也不留下孤儿进程。
const vitest = ["node_modules/vitest/vitest.mjs", "run"];
const tasks = {
  类型: ["node_modules/typescript/bin/tsc", "--noEmit"],
  "类型（node 配置）": [
    "node_modules/typescript/bin/tsc",
    "--noEmit",
    "-p",
    "tsconfig.node.json",
  ],
  // 缓存按文件内容判断；改了类型而使用处没改时可能漏报，由全量 lint 兜底。
  lint: [
    "node_modules/eslint/bin/eslint.js",
    ".",
    "--quiet",
    "--cache",
    "--cache-location",
    "node_modules/.cache/eslint/",
    "--cache-strategy",
    "content",
  ],
  受影响的测试: [
    ...vitest,
    base ? `--changed=${base}` : "--changed",
    "--passWithNoTests",
    "--maxWorkers=5",
    ...sourceTests.map((file) => `--exclude=${file}`),
  ],
  读源码的测试: [...vitest, "--maxWorkers=4", ...sourceTests],
};

const startedAt = Date.now();
const seconds = () => `${((Date.now() - startedAt) / 1000).toFixed(0)} 秒`;
const results = await Promise.all(
  Object.entries(tasks).map(
    ([name, args]) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, args, {
          stdio: ["ignore", "pipe", "pipe"],
        });
        const output = [];
        child.stdout.on("data", (chunk) => output.push(chunk));
        child.stderr.on("data", (chunk) => output.push(chunk));
        child.on("error", (error) => {
          output.push(Buffer.from(String(error)));
          resolve(false);
        });
        child.on("close", (code) => {
          const isPassed = code === 0;
          console.log(`${isPassed ? "通过" : "失败"}  ${name}  ${seconds()}`);
          if (!isPassed) console.log(Buffer.concat(output).toString("utf8"));
          resolve(isPassed);
        });
      }),
  ),
);
process.exitCode = results.every(Boolean) ? 0 : 1;
