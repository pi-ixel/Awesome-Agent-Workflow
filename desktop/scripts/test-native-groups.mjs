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

test("Cargo 自定义目录首次暂存和缓存命中都执行相同的六组测试", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "aaw-ci-tests-"));
  const saved = { ...process.env };
  const file = join(root, "scripts/test-native-ci.mjs");
  const binary = join(root, "custom build", "desktop_lib-123.exe");
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "custom build"));
  copyFileSync(new URL("./test-native-ci.mjs", import.meta.url), file);
  writeFileSync(binary, "test program");
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    for (const key of ["GITHUB_ACTIONS", "AAW_NATIVE_TEST_CACHE_HIT"]) {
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
  t.mock.method(child, "spawn", (exe, args) => {
    assert.equal(readFileSync(exe, "utf8"), "test program");
    const proc = new EventEmitter();
    groups.push(args);
    queueMicrotask(() => proc.emit("close", 0));
    return proc;
  });
  syncBuiltinESMExports();
  for (const hit of ["false", "true"]) {
    process.env.AAW_NATIVE_TEST_CACHE_HIT = hit;
    await import(pathToFileURL(file).href + "?hit=" + hit);
  }
  assert.equal(cargo.mock.callCount(), 1);
  const count = 6;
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
});
