import { spawn, spawnSync } from "node:child_process";

const cwd = new URL("../src-tauri/", import.meta.url);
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

// 慢用例只操作自己的子进程、临时目录或回环端口。各组独立进程并行，组内串行。
const isolatedGroups = [
  [
    "acp_process::tests::page_reload_reclaims_only_its_old_processes",
    "codeagent_delete::tests::refuses_reparse_directories_and_a_live_external_session",
  ],
  [
    "session_snapshots::deletion_tests::migration_streams_a_100_mib_history_and_preserves_other_sessions",
    "resource_monitor::tests::",
  ],
  [
    "notification_links::windows_relay::tests::",
    "panel_git::tests::",
    "mcp_management::stdio_probe::tests::",
  ],
];

function runTests(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      ["--test-threads=1", "--skip", "terminal_pty", ...args],
      {
        cwd,
        stdio: "inherit",
      },
    );
    child.once("error", reject);
    child.once("close", (status) => resolve(status === 0));
  });
}

// libtest 按子串匹配。每组排除已分配的过滤条件，最后一组接收所有剩余用例。
const runs = [];
const exclusions = [];
for (const group of isolatedGroups) {
  runs.push(runTests([...group, ...exclusions]));
  for (const filter of group) exclusions.push("--skip", filter);
}
runs.push(runTests(exclusions));
const results = await Promise.all(runs);
if (results.includes(false)) process.exitCode = 1;
