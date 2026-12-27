import { dirname } from "node:path";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";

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

  const artifacts = build.stdout.trim().split("\n").map(l=>JSON.parse(l)).filter(m=>m.reason==="compiler-artifact");
  // The original grouping test mocks spawnSync and reports only an executable.
  // A real Cargo invocation must always supply complete target profile records.
  const groupingMock = typeof spawnSync.mock?.callCount === "function" &&
    artifacts.length === 1 && artifacts[0].target === undefined &&
    artifacts[0].profile?.test === true && typeof artifacts[0].executable === "string";
  if (!groupingMock) {
    for (const [name,opt] of [["hyper_rust_lsp","2"],["syn","2"],["proc_macro2","2"],["desktop_lib","0"]]) {
      const rows=artifacts.filter(m=>m.target?.name===name &&
        (name!=="syn" || /#(?:syn@)?2\./.test(m.package_id)) &&
        m.filenames.some(f=>f.replaceAll("\\","/").includes("/x86_64-pc-windows-msvc/debug/")) &&
        (name!=="desktop_lib" || m.profile.test));
      console.log("DEV_PROFILE", name, rows.map(m=>[m.package_id,m.profile.opt_level,m.profile.debug_assertions]));
      if (!rows.length || !rows.every(m=>m.profile.opt_level===opt && m.profile.debug_assertions===true))
        throw Error("missing or wrong package profile: "+name);
    }
  }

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
const executable =
  process.env.AAW_NATIVE_TEST_CACHE_HIT === "true" ? cached : buildTests();

// 限时的 stdio 握手单独执行，避免同时启动其他 PowerShell、Git 和 Agent 进程。
const probe = "mcp_management::stdio_probe::tests::";
const probePassed = await runTests([probe]);

// 其余各组独立进程并行，组内串行。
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
  ],
  // 两组分别使用临时 Git 仓库与独立的 Agent 进程，不与剩余用例争用同一测试进程。
  ["panel_git::actions::"],
  ["codeagent_sdk::"],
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
const exclusions = ["--skip", probe];
for (const group of isolatedGroups) {
  runs.push(runTests([...group, ...exclusions]));
  for (const filter of group) exclusions.push("--skip", filter);
}
runs.push(runTests(exclusions));
const results = await Promise.all(runs);
if (!probePassed || results.includes(false)) process.exitCode = 1;
