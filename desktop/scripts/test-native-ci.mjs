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

// These tests use their own process table or temporary directories. Run them
// alongside the remaining suite while preserving serial execution in both groups.
const isolatedTests = [
  "acp_process::tests::page_reload_reclaims_only_its_old_processes",
  "codeagent_delete::tests::refuses_reparse_directories_and_a_live_external_session",
  "session_snapshots::deletion_tests::migration_streams_a_100_mib_history_and_preserves_other_sessions",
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

const results = await Promise.all([
  runTests(["--exact", ...isolatedTests]),
  runTests(isolatedTests.flatMap((test) => ["--skip", test])),
]);
if (results.includes(false)) process.exitCode = 1;
