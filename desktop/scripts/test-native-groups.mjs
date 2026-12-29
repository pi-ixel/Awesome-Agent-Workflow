import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import child from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { workbenchChecks } from "./workbench-groups.mjs";

test("每个原生交互场景恰好一次，重开依赖同一台机器的持久化配置", () => {
  const editing = workbenchChecks("editing");
  assert.deepEqual(editing, ["editor-off", "reopen-on", "reopen-off"]);
  const all = [
    ...editing,
    ...workbenchChecks("navigation"),
    ...workbenchChecks("composer"),
  ];
  assert.deepEqual(all.sort(), [
    "composer",
    "editor-off",
    "editor-on",
    "preflight",
    "reopen-off",
    "reopen-on",
  ]);
  assert.deepEqual(workbenchChecks().sort(), all);
  assert.throws(() => workbenchChecks("unknown"));
});

test("首次暂存和缓存命中都先独立运行限时探测，再并行执行其余七组", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "aaw-ci-tests-"));
  const saved = { ...process.env };
  const file = join(root, "scripts/test-native-ci.mjs");
  const binary = join(root, "custom build", "desktop_lib-123.exe");
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "custom build"));
  copyFileSync(new URL("./test-native-ci.mjs", import.meta.url), file);
  copyFileSync(
    new URL("./build-native-tests.mjs", import.meta.url),
    join(root, "scripts/build-native-tests.mjs"),
  );
  writeFileSync(binary, "test program");
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    for (const key of [
      "GITHUB_ACTIONS",
      "AAW_NATIVE_TEST_CACHE_HIT",
      "NATIVE_HISTORY_TESTS",
    ]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(root, { recursive: true, force: true });
  });
  process.env.GITHUB_ACTIONS = "true";
  const cargo = t.mock.method(child, "spawnSync", () => ({
    status: 0,
    stdout: JSON.stringify({
      reason: "compiler-artifact",
      profile: { test: true },
      executable: binary,
    }),
  }));
  const groups = [];
  let probeFinished = false;
  let failProbe = false;
  const probe = "mcp_management::stdio_probe::tests::";
  t.mock.method(child, "spawn", (exe, args) => {
    assert.equal(readFileSync(exe, "utf8"), "test program");
    const proc = new EventEmitter();
    groups.push(args);
    const isProbe = args[3] === probe;
    if (!isProbe) assert.ok(probeFinished);
    queueMicrotask(() => {
      if (isProbe) probeFinished = true;
      proc.emit("close", isProbe && failProbe ? 1 : 0);
    });
    return proc;
  });
  syncBuiltinESMExports();
  for (const hit of ["false", "true"]) {
    probeFinished = false;
    process.env.AAW_NATIVE_TEST_CACHE_HIT = hit;
    await import(pathToFileURL(file).href + "?hit=" + hit);
  }
  assert.equal(cargo.mock.callCount(), 1);
  const count = 8;
  assert.deepEqual(groups[0].slice(3), [probe]);
  assert.equal(groups.length, count * 2);
  assert.deepEqual(groups.slice(0, count), groups.slice(count));
  const filters = [];
  for (const [i, args] of groups.slice(0, count).entries()) {
    const positive = args.slice(
      3,
      args.indexOf("--skip", 3) === -1 ? undefined : args.indexOf("--skip", 3),
    );
    assert.deepEqual(args, [
      "--test-threads=1",
      "--skip",
      "terminal_pty",
      ...positive,
      ...filters.flatMap((x) => ["--skip", x]),
    ]);
    assert.equal(positive.length === 0, i === count - 1);
    filters.push(...positive);
  }
  assert.ok(filters.includes("panel_git::actions::"));
  assert.ok(filters.includes("codeagent_sdk::"));
  // 用实际 libtest 子串规则验证细分组、父模块和兜底组没有重跑或漏跑。
  const owner = (name) => {
    const owners = groups.slice(0, count).flatMap((args, i) => {
      const split = args.indexOf("--skip", 3);
      const include = args.slice(3, split < 0 ? undefined : split);
      const skip = args.filter((_, j) => args[j - 1] === "--skip");
      return (!include.length || include.some((s) => name.includes(s))) &&
        !skip.some((s) => name.includes(s))
        ? [i]
        : [];
    });
    assert.equal(owners.length, 1, name);
    return owners[0];
  };
  for (const [moved, original] of [
    [
      "panel_git::actions::tests::history_find_merge",
      "panel_git::actions::tests::other",
    ],
    [
      "live_navigation::persistence_test::prepared::one",
      "live_navigation::persistence_test::navigation_native_restart",
    ],
    ["panel_files::tests::directory_pages", "new_module::tests::new_case"],
    [
      "codeagent_sdk::tests::workspace::legacy_multi_root_projects_are_committed_only_after_history_replay",
      "codeagent_sdk::serve_tests::other",
    ],
  ]) {
    assert.notEqual(owner(moved), owner(original));
  }
  for (const prefix of [
    "panel_git::history::",
    "task_triggers::",
    "live_navigation::",
  ]) {
    assert.equal(filters.filter((filter) => filter === prefix).length, 1);
  }
  // 探测失败不能跳过其他用例，也不能被后续成功结果覆盖。
  const savedExit = process.exitCode;
  try {
    probeFinished = false;
    failProbe = true;
    process.exitCode = 0;
    await import(pathToFileURL(file).href + "?probe=failure");
    assert.equal(process.exitCode, 1);
    assert.deepEqual(groups.slice(count * 2), groups.slice(0, count));
  } finally {
    process.exitCode = savedExit;
  }
  // 只有四机分工模式才分出两个限时用例，独立运行仍需覆盖全部用例。
  const workflow = readFileSync(
    new URL("../../.github/workflows/desktop.yml", import.meta.url),
    "utf8",
  );
  const names = [
    ...workflow.matchAll(/^ +((?:codeagent_sdk::)[\w:]+)\r?$/gm),
  ].map((m) => m[1]);
  assert.equal(names.length, 2);
  assert.match(
    workflow,
    /run: node scripts\/test-native-ci.mjs --split-history/,
  );
  assert.match(
    workflow,
    /Check CodeAgent history recovery\s+if: matrix.group == 'composer'/,
  );
  assert.ok(workflow.includes("$lines = & $exe --test-threads=1 @cases"));
  assert.ok(workflow.includes('$lines -cnotcontains "test $case ... ok"'));
  for (const name of names) owner(name);
  failProbe = false;
  process.argv.push("--split-history");
  try {
    process.env.NATIVE_HISTORY_TESTS = names.join("\n");
    await import(pathToFileURL(file).href + "?split=history");
    const split = groups.slice(count * 3);
    assert.equal(split.length, count);
    assert.deepEqual(split[0], groups[0]);
    for (const args of split.slice(1)) {
      for (const name of names)
        assert.equal(args[args.indexOf(name) - 1], "--skip");
    }
    process.env.NATIVE_HISTORY_TESTS = names[0];
    await assert.rejects(
      import(pathToFileURL(file).href + "?split=missing"),
      /清单不完整/,
    );
  } finally {
    process.argv.pop();
  }
});
