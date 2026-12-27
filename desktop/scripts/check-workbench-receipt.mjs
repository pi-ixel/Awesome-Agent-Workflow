import { execFileSync } from "node:child_process";
import { validateEditorRun, digest, traceNames } from "./editor-acceptance.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const target = "src-tauri/target";
assert(process.env.RUNNER_TEMP);
const gate = join(process.env.RUNNER_TEMP, "workbench-gate");
const ui = join(gate, "ui-dist");
const checks = ["composer", "editor-off", "editor-on", "preflight", "reopen-off", "reopen-on"];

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
const exeSha256 = await hashFile(join(target, "ci-tests/desktop-ci-tests.exe"));
assert.equal(exeSha256, WORKBENCH_EXE_SHA);
assert.equal(data.exeSha256, exeSha256);
const bundleSha256 = await hashBundle();
assert.equal(data.bundleSha256, bundleSha256);

const mode = process.env.EDITOR_FULL_GATE;
assert.ok(mode === "true" || mode === "false", "unknown acceptance scope");
let editor;
if (mode === "true") {
  const input = join(gate, "editor-acceptance.json");
  assert.ok((await lstat(input)).isFile(), "missing complete editor acceptance");
  const raw = await readFile(input);
  const evidence = JSON.parse(raw);
  // Freeze the project manifest, expected targets and sample plan in the
  // candidate tree. A producer may not supply or rewrite its own answer key.
  const object = CANDIDATE + ":desktop/scripts/editor-acceptance-plan.json";
  const size = Number(execFileSync("git", ["cat-file", "-s", object]));
  assert.ok(Number.isSafeInteger(size) && size > 0);
  const plan = execFileSync("git", ["cat-file", "blob", object], { maxBuffer: size });
  const traces = {};
  for (const name of traceNames) {
    const file = join(gate, "editor-" + name + ".json");
    assert.ok((await lstat(file)).isFile(), "missing " + name + " trace");
    traces[name] = await readFile(file);
  }
  const identity = {
    planSha256: digest(plan),
    commit: CANDIDATE, exeSha256, bundleSha256,
    run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
  };
  const summary = validateEditorRun(evidence, identity, plan, traces);
  editor = { ...identity, summary, traces: evidence.traces, sha256: digest(raw) };
}

// Only upload derived statistics and hashes.
await writeFile(
  join(RUNNER_TEMP, "workbench-summary.json"),
  JSON.stringify({
    commit: CANDIDATE,
    exeSha256,
    bundleSha256,
    editor,
    checks: data.checks.map(({ name, logSha256 }) => ({
      name,
      status: "passed",
      logSha256,
    })),
  }),
  { flag: "wx" },
);
