// 只缓存编译产物。测试和性能样本均由本次作业重新执行和生成。
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const cwd = fileURLToPath(
  new URL("../prototypes/presentation/", import.meta.url),
);
const dir = join(cwd, "target", "ci-tests");
const test = join(dir, "slides-tests.exe");
if (process.env.AAW_SLIDES_TEST_CACHE_HIT !== "true") {
  const messages = execFileSync(
    "cargo",
    [
      "test",
      "--locked",
      "--no-run",
      "--message-format=json-render-diagnostics",
    ],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const tests = messages
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((msg) => msg.profile?.test && msg.executable);
  if (tests.length !== 1 || tests[0].target.name !== "aaw-slides")
    throw new Error("演示文稿测试目标有变化，请更新缓存和测试入口");
  mkdirSync(dir, { recursive: true });
  copyFileSync(tests[0].executable, test);
  execFileSync("cargo", ["build", "--locked"], { cwd, stdio: "inherit" });
  copyFileSync(
    join(cwd, "target", "debug", "aaw-slides.exe"),
    join(dir, "aaw-slides.exe"),
  );
}
execFileSync(test, [], { cwd, stdio: "inherit" });
