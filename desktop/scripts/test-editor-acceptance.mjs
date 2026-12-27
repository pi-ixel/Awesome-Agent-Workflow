import assert from "node:assert/strict";
import { digest, validateEditorRun } from "./editor-acceptance.mjs";

// Boundary tests only. No output files or measurements used by release jobs.
const plan = { actions: {}, cases: [], java: {}, memory: {} };
const actions = {};
let serial = 0;
const outcome = test => ({ id: test.id, actual: test.expected, outcome: "correct-visible", trusted: true });
for (const key of "input switchFile globalPopup projectPopup globalFiles globalSymbols projectText definition implementations references completion signature hover diagnostics inlineInput inlineCancel".split(" ")) {
  for (const state of ["cold", "warm"]) {
    const name = key + "." + state;
    const tests = Array.from({ length: 100 }, (_, i) => ({
      id: name + i, expected: "target" + i, pages: [[i]],
    }));
    plan.actions[name] = tests;
    actions[name] = tests.map((test, ordinal) => ({
      ...outcome(test), ordinal, actionUs: 1, visibleUs: 16001, process: "proc" + serial++,
      selectable: true, pages: test.pages, nextCursor: null,
    }));
  }
}
const rows = { actions };
for (const [i, journey] of "open search navigation edit assistance agent recovery intelligence".split(" ").entries()) {
  plan.cases.push({
    id: journey, journey, language: ["java", "web", "rust"][i % 3], negative: i >= 3,
    expected: i >= 3 ? null : { line: 42, version: 2 }, projectSha256: digest(journey),
  });
}
rows.cases = plan.cases.map(test => ({
  ...outcome(test), journey: test.journey, language: test.language, projectSha256: test.projectSha256,
}));
for (const size of [10000, 30000]) {
  const steps = {};
  for (const id of ["tail", "cancel", "resume", "incremental", "complete", "reopen"])
    steps[id] = { id, expected: id + size };
  const files = Array.from({ length: size }, (_, i) => ({
    pathSha256: i.toString(16).padStart(64, "0"), sourceSha256: digest("source" + i),
    kind: i === 0 ? "configuration" : i === 1 ? "xml" : "java",
    outcome: "analyzed", lines: 1, bytes: 32,
  }));
  const manifest = files.map(f => [f.pathSha256, f.kind, f.sourceSha256, f.lines, f.bytes]);
  plan.java[size] = { steps, manifestSha256: digest(JSON.stringify([manifest, ["mod"], []])) };
  rows["java"+size] = {
    size, files, modules: ["mod"], dependencies: [], startedUs: 1,
    readyUs: size === 10000 ? 20000001 : 80000001,
    steps: Object.fromEntries(Object.entries(steps).map(([k,v]) => [k, outcome(v)])),
  };
}
rows.memory = {};
for (const key of ["peak", "typical", "unused", "firstFile", "twentyFiles", "java10000", "java30000"]) {
  const scenarioSha256 = digest(key);
  const offsetsUs = [0, 50000];
  plan.memory[key] = { scenarioSha256, offsetsUs, repetitions: 3 };
  const trace = (role, name, privateBytes) => {
    const pid = ++serial, birth = String(serial);
    const id = pid + "@" + birth;
    return {
    id: name, role, root: id, lifetimes: [{ id, pid, birth, parent: null, startUs: 0, endUs: null }],
    samples: offsetsUs.map(offsetUs => ({ offsetUs, members: [{ id, privateBytes }] })),
    };
  };
  rows.memory[key] = [0,1,2].map(i => ({
    scenarioSha256, languages: "java+web+rust",
    baseline: trace("baseline", key + "b" + i, 1000000),
    measured: trace("measured", key + "m" + i, 6000000),
  }));
}
const planBytes = JSON.stringify(plan);
const identity = {
  commit: "a".repeat(40), exeSha256: digest("exe"), bundleSha256: digest("ui"),
  run: "1", attempt: "2", planSha256: digest(planBytes),
};
const raw = Object.fromEntries(Object.entries(rows).map(([name, data]) =>
  [name, JSON.stringify({ ...identity, name, rows: data })]));
const traces = Object.fromEntries(Object.entries(raw).map(([name, data]) => [name, digest(data)]));
const report = { ...identity, status: "completed", platform: "windows-webview2", traces };
const validate = (header = report, data = raw, expected = planBytes) =>
  validateEditorRun(header, identity, expected, data);
assert.equal(validate()["input.warm"].p95Us, 16000);
assert.throws(() => validate({ ...report, attempt: "1" }));
assert.throws(() => validate(report, raw, "{}"));
assert.throws(() => validate(report, { ...raw, cases: raw.actions }));
assert.throws(() => validate({ ...report, planned: {}, samples: actions }, {}));
assert.throws(() => validate(report, { ...raw, memory: undefined }));

// Rehash changed traces to ensure a plausible digest cannot hide bad data.
function reject(name, mutate, pattern) {
  const trace = JSON.parse(raw[name]);
  mutate(trace.rows, trace);
  const data = JSON.stringify(trace);
  const altered = { ...report, traces: { ...traces, [name]: digest(data) } };
  assert.throws(() => validate(altered, { ...raw, [name]: data }), pattern);
}
reject("actions", a => { a["input.warm"].length = 1; }, /input/);
reject("actions", a => { a["input.warm"][0].trusted = false; });
reject("actions", a => { for (const r of a["input.cold"].slice(0,6)) r.visibleUs++; }, /input latency/);
reject("actions", a => { a["definition.warm"][0].pages = []; }, /wrong target/);
reject("actions", a => { a["diagnostics.cold"][0].outcome = "timeout"; });
reject("cases", (a, t) => { t.attempt = "1"; }, /attempt/);
reject("cases", a => { a[0].expected = a[0].actual = "invented"; }, /wrong target/);
reject("cases", a => { a[3].actual = "wrong positive"; }, /wrong target/);
reject("java10000", a => { a.files[1] = a.files[0]; }, /duplicate/);
reject("java10000", a => { a.files[0].bytes = 0; }, /invalid measurement/);
reject("java10000", a => { a.readyUs++; });
reject("java30000", a => { a.steps.tail.actual = null; }, /wrong target/);
reject("memory", a => { a.peak[1] = a.peak[0]; }, /duplicate/);
reject("memory", a => { a.unused[0].measured.samples.pop(); });
reject("memory", a => { a.unused[0].measured.samples[0].members[0].privateBytes++; }, /unused/);
reject("memory", a => { a.typical[0].measured.lifetimes.push({ id: "1@2", pid: 1, birth: "2", parent: a.typical[0].measured.root, startUs: 1, endUs: 5 }); }, /unobserved/);
assert.throws(() => validate({ ...report, bundleSha256: digest("other") }));
reject("cases", a => a.pop());
reject("actions", a => { delete a["signature.warm"]; });
reject("actions", a => { a["hover.cold"].pop(); });
reject("memory", a => { a.peak[1].measured.lifetimes[0].parent = "orphan"; });
reject("memory", a => { a.peak[1].measured.samples[1].offsetUs++; });
reject("memory", a => { a.peak[1].measured = { ...a.peak[0].measured, id: "renamed" }; }, /duplicate/);
