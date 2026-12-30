import { spawn } from "node:child_process";
import { nativeTests } from "./build-native-tests.mjs";

const cwd = new URL("../src-tauri/", import.meta.url);
const executable = nativeTests();

// 限时的 stdio 握手单独执行，避免同时启动其他 PowerShell、Git 和 Agent 进程。
const probe = "mcp_management::stdio_probe::tests::";
const probePassed = await runTests([probe]);

// 其余各组独立进程并行，组内串行。
const isolatedGroups = [
  [
    "task_triggers::",
    "acp_process::tests::page_reload_reclaims_only_its_old_processes",
    "codeagent_delete::tests::refuses_reparse_directories_and_a_live_external_session",
    "live_navigation::persistence_test::prepared::",
    "live_navigation::text::",
  ],
  [
    "session_snapshots::deletion_tests::migration_streams_a_100_mib_history_and_preserves_other_sessions",
    "resource_monitor::tests::",
    // 让限时的工作区恢复先执行，无需等待 SDK 服务用例。后面的父分组自动排除这些前缀。
    "codeagent_sdk::tests::workspace::",
    "panel_git::actions::tests::history_",
    "panel_git::actions::tests::remote_",
  ],
  [
    "notification_links::windows_relay::tests::",
    "panel_git::tests::",
    "panel_git::history::",
    "panel_files::",
    "panel_git_runtime::",
  ],
  // 两组分别使用临时 Git 仓库与独立的 Agent 进程，不与剩余用例争用同一测试进程。
  ["panel_git::actions::"],
  ["codeagent_sdk::"],
  // 大型导航项目使用独立临时工作区，避免阻塞其余串行用例。
  ["live_navigation::"],
];

function runTests(args) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const label = args[0] === "--skip" ? "remaining" : args[0];
    const child = spawn(
      executable,
      ["--test-threads=1", "--skip", "terminal_pty", ...args],
      {
        cwd,
        stdio: "inherit",
      },
    );
    child.once("error", reject);
    child.once("close", (status) => {
      console.log("Native group", label, Date.now() - start, "ms", status);
      resolve(status === 0);
    });
  });
}

// libtest 按子串匹配。每组排除已分配的过滤条件，最后一组接收所有剩余用例。
const runs = [];
const exclusions = ["--skip", probe];
if (process.argv.includes("--split-history")) {
  const cases = process.env.NATIVE_HISTORY_TESTS?.trim().split(/\s+/) ?? [];
  if (
    new Set(cases).size !== 2 ||
    cases.length !== 2 ||
    cases.some((name) => !/^codeagent_sdk::[\w:]+$/.test(name))
  ) {
    throw new Error("工作台历史恢复测试清单不完整");
  }
  for (const name of cases) exclusions.push("--skip", name);
}
for (const group of isolatedGroups) {
  runs.push(runTests([...group, ...exclusions]));
  for (const filter of group) exclusions.push("--skip", filter);
}
runs.push(runTests(exclusions));
const results = await Promise.all(runs);
if (!probePassed || results.includes(false)) process.exitCode = 1;
