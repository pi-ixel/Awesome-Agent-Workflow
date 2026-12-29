import assert from "node:assert/strict";
import { requireTextHits, textHitTiming } from "./workbench-text-results.mjs";
import { digest, validateEditorRun } from "./editor-acceptance.mjs";

// Boundary tests only. No output files or measurements used by release jobs.
const plan = { actions: {}, cases: [], java: {}, memory: {} };
const actions = {};
let serial = 0;
const outcome = test => ({ id: test.id, actual: test.expected, outcome: "correct-visible", trusted: true });
for (const key of "input switchFile globalPopup projectPopup globalFiles globalSymbols projectText definition implementations references completion signature hover diagnostics inlineInput inlineCancel".split(" ")) {
  for (const state of ["cold", "warm"]) {
    const name = key + "." + state;
    const tests = Array.from({ length: name === "globalSymbols.warm" ? 2000 : 100 }, (_, i) => ({
      id: name + i, expected: "target" + i, pages: [[i]],
    }));
    if (name === "globalSymbols.warm") {
      for (const [i, test] of tests.entries()) {
        test.previousQuery = "User";
        test.query = i % 100 < 95 ? "User" : "Mapper";
        test.cohort = i % 100 < 95 ? "repeat" : "changed";
      }
    }
    plan.actions[name] = tests;
    actions[name] = tests.map((test, ordinal) => ({
      ...(test.cohort && {
        query: test.query, previousQuery: test.previousQuery, cohort: test.cohort, indexPhase: "ready",
      }),
      ...outcome(test), ordinal, actionUs: 1, visibleUs: 16001, process: "proc" + serial++,
      selectable: true, pages: test.pages, nextCursor: null,
    }));
  }
}
// The exact warm P95 boundary must pass. Six of 100 samples just over it must fail.
const warmMs = {
  input: 16, switchFile: 100, globalPopup: 100, projectPopup: 100, globalFiles: 300,
  globalSymbols: 500, projectText: 500, definition: 500, implementations: 500,
  references: 500, completion: 500, signature: 500, hover: 500, diagnostics: 500,
  inlineInput: 50, inlineCancel: 50,
};
for (const [key, ms] of Object.entries(warmMs)) {
  for (const row of actions[key + ".warm"]) row.visibleUs = row.actionUs + ms * 1000;
}
const rows = { actions };
for (const [i, journey] of "open search navigation edit assistance agent recovery intelligence".split(" ").entries()) {
  plan.cases.push({
    id: journey, journey, project: i === 0 ? "ruoyi" : i === 3 ? "mall" : "fixture", language: ["java", "web", "rust"][i % 3], negative: i >= 3,
    expected: i >= 3 ? null : { line: 42, version: 2 }, projectSha256: digest(journey),
  });
}
rows.cases = plan.cases.map(test => ({
  ...outcome(test), project: test.project, journey: test.journey, language: test.language, projectSha256: test.projectSha256,
}));
// Miniature classification example deliberately cannot pass the public census.
for (const key of ["java10000", "hadoop"]) {
  const size = key === "java10000" ? 10000 : 3;
  const steps = {};
  for (const id of ["tail", "cancel", "resume", "incremental", "complete", "reopen"])
    steps[id] = { id, expected: id + size };
  const files = Array.from({ length: size }, (_, i) => ({
    ...(key === "hadoop" ? { relative: ["pom.xml", "a.xml", "Item.java"][i],
      pathSha256: digest(["pom.xml", "a.xml", "Item.java"][i]) } :
      { pathSha256: i.toString(16).padStart(64, "0") }),
    sourceSha256: digest("source" + i),
    kind: i === 0 ? "configuration" : i === 1 ? "xml" : "java",
    outcome: "analyzed", lines: 1, bytes: 32,
  }));
  const manifest = files.map(f => [f.pathSha256, f.kind, f.sourceSha256, f.lines, f.bytes]);
  manifest.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  plan.java[key] = { steps, manifestSha256: digest(JSON.stringify([manifest, ["mod"], []])) };
  rows[key] = {
    files, modules: ["mod"], dependencies: [], startedUs: 1,
    readyUs: key === "java10000" ? 20000001 : 80000001,
    steps: Object.fromEntries(Object.entries(steps).map(([k,v]) => [k, outcome(v)])),
  };
}
plan.java.hadoop.source = rows.hadoop.source = {
  repository: "apache/hadoop",
  revision: "4d7825309348956336b8f06a08322b78422849b1",
  tree: "c5534819ca8205f2ff0b36a8000c254b0dfd297d",
};
plan.java.hadoop.counts = { java: 1, xml: 1, configuration: 1 };
rows.hadoop.excluded = [{ relative: "extra.xml", pathSha256: digest("extra.xml"),
  sourceSha256: digest("excluded"), reason: "not-admitted", kind: "xml" }];
plan.java.hadoop.excludedSha256 = digest(JSON.stringify([
  [digest("extra.xml"), digest("excluded"), "not-admitted"],
]));
rows.memory = {};
for (const key of ["peak", "typical", "unused", "firstFile", "twentyFiles", "java10000", "hadoop"]) {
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
// All other boundaries (including the 20s formal limit and the slower
// pressure sample) are valid. No synthetic record can pass the final check.
assert.throws(() => validate(), /Hadoop source census mismatch/);
function rejectHeader(...args) {
  assert.throws(() => validate(...args), error => !/Hadoop source census mismatch/.test(error.message));
}
rejectHeader({ ...report, attempt: "1" });
rejectHeader(report, raw, "{}");
rejectHeader(report, { ...raw, cases: raw.actions });
rejectHeader({ ...report, planned: {}, samples: actions }, {});
rejectHeader(report, { ...raw, memory: undefined });

// Rehash changed traces to ensure a plausible digest cannot hide bad data.
function reject(name, mutate, pattern) {
  const trace = JSON.parse(raw[name]);
  mutate(trace.rows, trace);
  const data = JSON.stringify(trace);
  const altered = { ...report, traces: { ...traces, [name]: digest(data) } };
  assert.throws(() => validate(altered, { ...raw, [name]: data }), error =>
    !/Hadoop source census mismatch/.test(error.message) && (!pattern || pattern.test(error.message)));
}
for (const key of Object.keys(warmMs)) {
  reject("actions", a => {
    for (const row of a[key + ".warm"].slice(0, key === "globalSymbols" ? 101 : 6)) row.visibleUs++;
  }, new RegExp(key + " latency"));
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
reject("hadoop", a => { a.steps.tail.actual = null; }, /wrong target/);
reject("memory", a => { a.peak[1] = a.peak[0]; }, /duplicate/);
reject("memory", a => { a.unused[0].measured.samples.pop(); });
reject("memory", a => { a.unused[0].measured.samples[0].members[0].privateBytes++; }, /unused/);
reject("memory", a => { a.typical[0].measured.lifetimes.push({ id: "1@2", pid: 1, birth: "2", parent: a.typical[0].measured.root, startUs: 1, endUs: 5 }); }, /unobserved/);
rejectHeader({ ...report, bundleSha256: digest("other") });
reject("cases", a => a.pop());
reject("actions", a => { delete a["signature.warm"]; });
reject("actions", a => { a["hover.cold"].pop(); });
reject("memory", a => { a.peak[1].measured.lifetimes[0].parent = "orphan"; });
reject("memory", a => { a.peak[1].measured.samples[1].offsetUs++; });
reject("memory", a => { a.peak[1].measured = { ...a.peak[0].measured, id: "renamed" }; }, /duplicate/);
reject("cases", a => { a[0].project = "mall"; });
reject("hadoop", a => { a.source.revision = "a".repeat(40); });
reject("hadoop", a => { a.source.repository = "other/hadoop"; });
reject("hadoop", a => { a.files[0].outcome = "enumerated"; });
reject("hadoop", a => { a.files[0].kind = "xml"; });
reject("hadoop", a => { a.files[1].sourceSha256 = digest("different"); });
reject("hadoop", a => { a.files.pop(); });
reject("hadoop", a => { a.excluded[0].pathSha256 = a.files[1].pathSha256; }, /duplicate/);
reject("hadoop", a => { a.excluded = []; });
reject("hadoop", a => { a.files[1].relative = "other.xml"; });
reject("hadoop", a => { a.steps.cancel.outcome = "timeout"; });
reject("memory", a => { delete a.hadoop; });

// The native workbench receipt excludes the first gesture and verifies all twenty warm targets.
function workbenchText(warmUs) {
  const log = Array.from({ length: 21 }, (_, i) => {
    const target = i ? "Paging.java:" + (220 + i) + ":4" : "SysUserMapper.java:3:10";
    return "I1 stage=ux-text-hit " + i + " " + target + " " + (i ? warmUs : 900000) + " status=None";
  });
  return requireTextHits(textHitTiming(log.join("\n")));
}
workbenchText(500_000);
assert.throws(() => workbenchText(501_000), /warm project text results/);

// Twenty 95/5 sets have a combined P95 of 46 ms but a changed-query P95 of 3 s.
reject("actions", a => {
  for (const row of a["globalSymbols.warm"])
    row.visibleUs = row.actionUs + (row.cohort === "repeat" ? 46_000 : 3_000_000);
}, /globalSymbols changed latency/);
reject("actions", a => { a["globalSymbols.warm"][99].cohort = "repeat"; });
reject("actions", a => { a["globalSymbols.warm"][99].previousQuery = "Mapper"; });
reject("actions", a => { a["globalSymbols.warm"][0].indexPhase = "indexing"; });
reject("actions", a => { a["globalSymbols.warm"][99].nextCursor = "unfinished"; });
reject("actions", a => { a["globalSymbols.warm"][99].pages = []; });
