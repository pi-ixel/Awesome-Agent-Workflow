import { dirname } from "node:path";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const cwd = new URL("../src-tauri/", import.meta.url);

const cached = fileURLToPath(
  new URL("target/ci-tests/desktop-ci-tests.exe", cwd),
);
function buildTests() {
  const build = spawnSync(
    "cargo",
    [
      "test",
      "--locked",
      "--lib",
      "--target",
      "x86_64-pc-windows-msvc",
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
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);

  const executable = build.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find(
      (message) =>
        message.reason === "compiler-artifact" &&
        message.profile.test &&
        message.executable,
    )?.executable;
  if (!executable)
    throw new Error("Cargo did not report the native test executable");

  // Cargo 的产物目录由工具链决定。首次和后续运行都从同一个独立目录执行。
  if (process.env.GITHUB_ACTIONS !== "true") return executable;
  mkdirSync(dirname(cached), { recursive: true });
  copyFileSync(executable, cached);
  return cached;
}
export function nativeTests() {
  return process.env.AAW_NATIVE_TEST_CACHE_HIT === "true"
    ? cached
    : buildTests();
}

if (import.meta.main) buildTests();
