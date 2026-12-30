import { workbenchChecks } from "./workbench-groups.mjs";
import { textHitTiming, requireTextHits } from "./workbench-text-results.mjs";
import { searchTiming, searchSamples } from "./workbench-search-timing.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const target = "src-tauri/target";
assert(process.env.RUNNER_TEMP);
const gate = join(process.env.RUNNER_TEMP, "workbench-gate");
const ui = join(gate, "ui-dist");
const checks = workbenchChecks(process.env.WORKBENCH_GROUP).sort();

async function hashFile(path) {
  assert((await lstat(path)).isFile(), "Expected a regular file");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function hashBundle() {
  const files = [];
  async function visit(prefix) {
    const dir = join(ui, prefix);
    assert((await lstat(dir)).isDirectory(), "Unexpected bundle link");
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) await visit(name + "/");
      else files.push(name);
    }
  }
  await visit("");
  assert(files.includes("index.html"), "Missing workbench entry");
  const rows = [];
  for (const name of files.sort()) {
    rows.push(name + " " + (await hashFile(join(ui, name))));
  }
  return createHash("sha256").update(rows.join("\n"), "utf8").digest("hex");
}

const { CANDIDATE, GITHUB_SHA, RUNNER_TEMP, WORKBENCH_EXE_SHA } = process.env;
assert.match(CANDIDATE, /^[0-9a-f]{40}$/);
assert.equal(GITHUB_SHA, CANDIDATE);
assert(RUNNER_TEMP);
assert((await lstat(gate)).isDirectory());
const receipt = join(gate, "receipt.json");
assert((await lstat(receipt)).isFile());
const data = JSON.parse(await readFile(receipt, "utf8"));
assert.equal(data.commit, CANDIDATE);
assert(Array.isArray(data.checks));
assert.deepEqual(data.checks.map((entry) => entry.name).sort(), checks);
assert(data.checks.every((entry) => entry.status === "passed"));
for (const entry of data.checks) assert.match(entry.logSha256, /^[0-9a-f]{64}$/);
const runs = new Map();
for (const dir of await readdir(gate)) {
  if (!/^run-[a-f0-9]{32}$/.test(dir)) continue;
  const folder = join(gate, dir);
  assert.ok((await lstat(folder)).isDirectory());
  const run = JSON.parse(await readFile(join(folder, "run.json"), "utf8"));
  assert.equal(dir, "run-" + run.id);
  assert.ok(!runs.has(run.mode));
  const logPath = join(folder, "native.log");
  assert.ok((await lstat(logPath)).isFile());
  const log = await readFile(logPath, "utf8");
  assert.equal(createHash("sha256").update(log).digest("hex"),
    data.checks.find(entry => entry.name === run.mode)?.logSha256);
  runs.set(run.mode, log);
}
assert.deepEqual([...runs.keys()].sort(), checks);
let textHits, projectSearch, globalSearch;
if (runs.has("editor-on")) {
  const log = runs.get("editor-on");
  textHits = textHitTiming(log);
  assert.deepEqual(data.textHits, textHits);
  requireTextHits(textHits);
  projectSearch = searchTiming(searchSamples(log, "project"), "Ctrl+Shift+F");
  globalSearch = searchTiming(searchSamples(log, "global"), "double Shift");
  assert.deepEqual(data.globalSearch, globalSearch);
  assert.deepEqual(data.projectSearch, projectSearch);
}
const exeSha256 = await hashFile(join(target, "ci-tests/desktop-ci-tests.exe"));
assert.equal(exeSha256, WORKBENCH_EXE_SHA);
assert.equal(data.exeSha256, exeSha256);
const bundleSha256 = await hashBundle();
assert.equal(data.bundleSha256, bundleSha256);
if (process.env.WORKBENCH_GROUP) {
  await writeFile(process.env.GITHUB_OUTPUT, `bundle=${bundleSha256}\n`, { flag: "a" });
}

// Upload only recomputed identifiers, never a raw receipt, executable or UI.
await writeFile(
  join(RUNNER_TEMP, "workbench-summary.json"),
  JSON.stringify({
    commit: CANDIDATE,
    exeSha256,
    bundleSha256,
    textHits,
    projectSearch,
    globalSearch,
    checks: data.checks.map(({ name, logSha256 }) => ({
      name,
      status: "passed",
      logSha256,
    })),
  }),
  { flag: "wx" },
);
