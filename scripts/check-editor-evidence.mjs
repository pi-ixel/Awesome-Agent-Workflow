// Explicit, standalone audit from the repository root on a fresh Windows runner. Use
// instead of check-workbench-receipt.mjs, which writes its summary exclusively.
// This does not authorize publication or attest to the trace producer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digest, traceNames, validateEditorRun } from "./editor-acceptance.mjs";

const { CANDIDATE: commit, RUNNER_TEMP: temp, GITHUB_RUN_ID: run,
  GITHUB_RUN_ATTEMPT: attempt } = process.env;
assert.match(commit, /^[a-f0-9]{40}$/);
assert.match(run, /^[1-9]\d*$/);
assert.match(attempt, /^[1-9]\d*$/);
assert(temp);
const gate = join(temp, "workbench-gate");
assert((await lstat(gate)).isDirectory());
async function input(name) {
  const file = join(gate, "editor-" + name + ".json");
  assert((await lstat(file)).isFile(), name);
  return readFile(file);
}
const raw = await input("acceptance");
const plan = execFileSync("git", ["cat-file", "blob",
  commit + ":scripts/editor-acceptance-plan.json"], { maxBuffer: 64 * 1024 * 1024 });
const traces = {};
for (const name of traceNames) traces[name] = await input(name);

// Recompute EXE and bundle hashes here in the same invocation. A pre-existing
// workbench summary causes the imported checker to fail closed (wx).
await import("./check-workbench-receipt.mjs");
const { exeSha256, bundleSha256 } = JSON.parse(
  await readFile(join(temp, "workbench-summary.json"), "utf8"));
const identity = { commit, exeSha256, bundleSha256, run, attempt, planSha256: digest(plan) };
const summary = validateEditorRun(JSON.parse(raw), identity, plan, traces);
await writeFile(join(temp, "editor-audit.json"),
  JSON.stringify({ ...identity, summary, sha256: digest(raw) }), { flag: "wx" });
