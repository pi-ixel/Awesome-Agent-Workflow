import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

// Only consume the current run's isolated Windows output. Do not accept a
// percentile, an aggregate "passed" flag or a list of successful samples.
const uxMs = {
  input: 16, switchFile: 100, globalPopup: 100, projectPopup: 100,
  globalFiles: 300, globalSymbols: 300, projectText: 300,
  definition: 150, implementations: 150, references: 150,
  completion: 100, signature: 100, hover: 150, diagnostics: 500,
  inlineInput: 50, inlineCancel: 50,
};
const warmOnly = new Set(["globalFiles", "globalSymbols", "projectText", "completion", "signature"]);
const languages = ["java", "web", "rust"];

function positive(value) {
  assert.ok(Number.isSafeInteger(value) && value > 0, "missing or invalid measurement");
}

const journeys = ["open", "search", "navigation", "edit", "assistance", "agent", "recovery", "intelligence"];
const limits = { peak: 100, typical: 60, unused: 5, firstFile: 15, twentyFiles: 50 };
const sizes = [10000, 30000];
export const traceNames = ["actions", "cases", "java10000", "java30000", "memory"];
export const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function hash(value) {
  assert.match(value, /^[0-9a-f]{64}$/);
}
function sameKeys(actual, expected) {
  assert.deepEqual(Object.keys(actual).sort(), [...expected].sort());
}
function unique(ids) {
  assert.ok(Array.isArray(ids) && ids.every(id => typeof id === "string" && id.length));
  assert.equal(new Set(ids).size, ids.length, "duplicate evidence");
}
function exact(actual, expected) {
  assert.notEqual(expected, undefined);
  assert.ok(isDeepStrictEqual(actual, expected), "wrong target, range or document version");
}

// The plan and its expected outcomes come from the checked-out commit, never
// the producer. Each ordered row is a user action, including failed attempts.
function compare(row, test) {
  assert.equal(row.id, test.id);
  assert.equal(row.outcome, "correct-visible");
  assert.equal(row.trusted, true);
  assert.ok(Object.hasOwn(row, "actual"));
  exact(row.actual, test.expected);
}
function latency(rows, tests, key, kind, seen) {
  assert.ok(Array.isArray(tests) && tests.length > 1, "missing distribution");
  unique(tests.map(t => t.id));
  assert.ok(Array.isArray(rows) && rows.length === tests.length, key);
  const times = rows.map((row, i) => {
    const test = tests[i];
    compare(row, test);
    assert.equal(row.ordinal, i);
    positive(row.actionUs);
    positive(row.visibleUs);
    positive(row.visibleUs - row.actionUs);
    assert.ok(typeof row.process === "string" && row.process.length);
    const event = JSON.stringify([row.process, row.actionUs]);
    assert.ok(!seen.has(event), "replayed input");
    seen.add(event);
    if (["globalFiles", "globalSymbols", "projectText", "definition", "implementations", "references"].includes(key)) {
      assert.equal(row.selectable, true);
      assert.ok(Array.isArray(test.pages) && test.pages.length);
      exact(row.pages, test.pages);
      assert.equal(row.nextCursor, null);
    }
    return row.visibleUs - row.actionUs;
  });
  const p95Us = times.sort((a,b) => a - b)[Math.ceil(times.length * 0.95) - 1];
  if (kind === "warm" || !warmOnly.has(key)) assert.ok(p95Us <= uxMs[key] * 1000, key + " latency");
  return { count: times.length, p95Us };
}

function scenarios(rows, tests) {
  assert.ok(Array.isArray(tests) && Array.isArray(rows));
  unique(tests.map(t => t.id));
  assert.equal(rows.length, tests.length);
  for (const name of journeys) assert.ok(tests.some(t => t.journey === name), name);
  for (const lang of languages) {
    for (const negative of [false, true]) {
      assert.ok(tests.some(t => t.language === lang && t.negative === negative), lang);
    }
  }
  for (const [i, test] of tests.entries()) {
    compare(rows[i], test);
    assert.equal(rows[i].journey, test.journey);
    assert.equal(rows[i].language, test.language);
    hash(test.projectSha256);
    assert.equal(rows[i].projectSha256, test.projectSha256);
  }
}

// Only analyzed files count. A file event carries a stable relative-path digest,
// source digest and measured dimensions; the complete set must match the plan.
function scale(measured, plan, size) {
  assert.equal(measured.size, size);
  assert.ok(Array.isArray(measured.files) && measured.files.length === size);
  const counts = { java: 0, xml: 0, configuration: 0 };
  const entries = measured.files.map(file => {
    hash(file.pathSha256);
    hash(file.sourceSha256);
    assert.ok(Object.hasOwn(counts, file.kind));
    assert.equal(file.outcome, "analyzed");
    positive(file.lines);
    positive(file.bytes);
    counts[file.kind]++;
    return [file.pathSha256, file.kind, file.sourceSha256, file.lines, file.bytes];
  });
  unique(entries.map(e => e[0]));
  positive(counts.java);
  entries.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  unique(measured.modules);
  unique(measured.dependencies);
  positive(measured.modules.length);
  const manifest = [entries, [...measured.modules].sort(), [...measured.dependencies].sort()];
  assert.equal(digest(JSON.stringify(manifest)), plan.manifestSha256);
  const steps = ["tail", "cancel", "resume", "incremental", "complete", "reopen"];
  sameKeys(measured.steps, steps);
  for (const step of steps) compare(measured.steps[step], plan.steps[step]);
  positive(measured.startedUs);
  positive(measured.readyUs);
  const coldIndexUs = measured.readyUs - measured.startedUs;
  positive(coldIndexUs);
  if (size === 10000) assert.ok(coldIndexUs <= 20_000_000);
  return { counts, coldIndexUs };
}

// Sample offsets use the frozen measurement window, not absolute clocks.
// Account for every live member at that instant; reject unobserved lifetimes.
function tree(run, offsets, role) {
  assert.equal(run.role, role);
  assert.ok(Array.isArray(run.samples) && run.samples.length === offsets.length);
  const members = run.lifetimes;
  assert.ok(Array.isArray(members) && members.length);
  unique(members.map(p => p.id));
  const pending = new Set(members.map(p => p.id));
  const parents = new Map(members.map(p => [p.id, p]));
  assert.ok(parents.has(run.root));
  for (const p of members) {
    positive(p.pid);
    assert.match(p.birth, /^[1-9]\d*$/);
    assert.equal(p.id, p.pid + "@" + p.birth);
    if (p.id === run.root) assert.equal(p.parent, null);
    else {
      const parent = parents.get(p.parent);
      assert.ok(parent && parent.startUs <= p.startUs && (parent.endUs === null || parent.endUs > p.startUs));
      const chain = new Set([p.id]);
      for (let cursor = p; cursor.id !== run.root; cursor = parents.get(cursor.parent)) {
        assert.ok(!chain.has(cursor.parent), "cycle in process tree");
        chain.add(cursor.parent);
      }
    }
    assert.ok(Number.isSafeInteger(p.startUs));
    assert.ok(p.endUs === null || (Number.isSafeInteger(p.endUs) && p.endUs > p.startUs));
  }
  return run.samples.map((sample, i) => {
    assert.equal(sample.offsetUs, offsets[i]);
    assert.ok(Array.isArray(sample.members) && sample.members.length);
    const live = members.filter(p => p.startUs <= sample.offsetUs &&
      (p.endUs === null || p.endUs > sample.offsetUs));
    const ids = sample.members.map(p => p.id);
    unique(ids);
    exact(ids.sort(), live.map(p => p.id).sort());
    let sum = 0;
    for (const p of sample.members) {
      positive(p.privateBytes);
      sum += p.privateBytes;
      pending.delete(p.id);
    }
    positive(sum);
    if (i === offsets.length - 1) assert.equal(pending.size, 0, "unobserved process lifetime");
    return sum;
  });
}

function memory(groups, plan) {
  const keys = [...Object.keys(limits), "java10000", "java30000"];
  sameKeys(groups, keys);
  const totals = {};
  for (const key of keys) {
    const pairs = groups[key];
    const { offsetsUs, repetitions, scenarioSha256 } = plan[key];
    hash(scenarioSha256);
    positive(repetitions);
    assert.ok(repetitions >= 3 && Array.isArray(pairs) && pairs.length === repetitions, key);
    assert.ok(Array.isArray(offsetsUs) && offsetsUs.length > 1);
    offsetsUs.forEach((v, i) => assert.ok(Number.isSafeInteger(v) && v >= 0 && (!i || v > offsetsUs[i-1])));
    unique(pairs.flatMap(pair => [pair.baseline.id, pair.measured.id]));
    const roots = [];
    totals[key] = pairs.map(pair => {
      assert.equal(pair.languages, "java+web+rust");
      assert.equal(pair.scenarioSha256, scenarioSha256);
      const baseline = tree(pair.baseline, offsetsUs, "baseline");
      const measured = tree(pair.measured, offsetsUs, "measured");
      for (const trace of [pair.baseline, pair.measured]) {
        const root = trace.lifetimes.find(p => p.id === trace.root);
        assert.ok(root && root.startUs <= offsetsUs[0] &&
          (root.endUs === null || root.endUs > offsetsUs.at(-1)));
        roots.push(root.id);
      }
      const deltas = measured.map((v,i) => v - baseline[i]);
      const bytes = key === "typical"
        ? deltas.sort((a,b) => a - b)[Math.floor(deltas.length / 2)]
        : deltas.reduce((a,b) => Math.max(a,b));
      const limit = key === "java10000" ? limits.peak : limits[key];
      if (limit !== undefined) assert.ok(bytes <= limit * 1000000, key + " " + bytes + " B");
      return bytes;
    });
    unique(roots);
  }
  return totals;
}

export function validateEditorRun(report, identity, planBytes, raw) {
  assert.equal(digest(planBytes), identity.planSha256, "plan mismatch");
  const plan = JSON.parse(planBytes);
  sameKeys(report, [...Object.keys(identity), "status", "platform", "traces"]);
  assert.equal(report.status, "completed");
  assert.equal(report.platform, "windows-webview2");
  const keys = ["commit", "exeSha256", "bundleSha256", "run", "attempt", "planSha256"];
  assert.match(identity.commit, /^[a-f0-9]{40}$/);
  for (const name of ["exeSha256", "bundleSha256", "planSha256"]) hash(identity[name]);
  for (const name of ["run", "attempt"]) assert.match(identity[name], /^[1-9]\d*$/);
  const check = data => {
    for (const key of keys) assert.equal(data[key], identity[key], key);
  };
  check(report);
  sameKeys(report.traces, traceNames);
  sameKeys(raw, traceNames);
  const read = name => {
    assert.equal(digest(raw[name]), report.traces[name], name);
    const data = JSON.parse(raw[name]);
    check(data);
    assert.equal(data.name, name);
    return data.rows;
  };
  const summary = {};
  const seen = new Set();
  const actions = read("actions");
  for (const key of Object.keys(uxMs)) {
    for (const kind of ["cold", "warm"]) {
      const name = key + "." + kind;
      summary[name] = latency(actions[name], plan.actions[name], key, kind, seen);
    }
  }
  sameKeys(actions, Object.keys(summary));
  sameKeys(plan.actions, Object.keys(summary));
  scenarios(read("cases"), plan.cases);
  for (const size of sizes) summary["java"+size] = scale(read("java"+size), plan.java[size], size);
  summary.memory = memory(read("memory"), plan.memory);
  return summary;
}
