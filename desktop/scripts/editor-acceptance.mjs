import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

// Only consume the current run's isolated Windows output. Do not accept a
// percentile, an aggregate "passed" flag or a list of successful samples.
const uxMs = {
  input: 16, switchFile: 100, globalPopup: 100, projectPopup: 100,
  globalFiles: 300, globalSymbols: 500, projectText: 500,
  definition: 500, implementations: 500, references: 500,
  completion: 500, signature: 500, hover: 500, diagnostics: 500,
  inlineInput: 50, inlineCancel: 50,
};
const warmOnly = new Set(["globalFiles", "globalSymbols", "projectText", "completion", "signature"]);
const languages = ["java", "web", "rust"];

function positive(value) {
  assert.ok(Number.isSafeInteger(value) && value > 0, "missing or invalid measurement");
}

const journeys = ["open", "search", "navigation", "edit", "assistance", "agent", "recovery", "intelligence"];
const limits = { peak: 100, typical: 60, unused: 5, firstFile: 15, twentyFiles: 50 };
// apache/hadoop checkout from hyper-java-lsp run 52137667895. The upstream
// digest is of sorted UTF-8 relative paths with LF, not a semantic file count.
const hadoop = {
  repository: "apache/hadoop",
  revision: "4d7825309348956336b8f06a08322b78422849b1",
  tree: "c5534819ca8205f2ff0b36a8000c254b0dfd297d",
};
const censusSha256 = "4286d307e210d42d21bfa620687a3774db101e3378a2079cc7109eff1720820a";
const workloads = ["java10000", "hadoop"];
export const traceNames = ["actions", "cases", ...workloads, "memory"];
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
  const percentile = values => values.sort((a,b) => a - b)[Math.ceil(values.length * 0.95) - 1];
  const p95Us = percentile([...times]);
  if (kind === "warm" || !warmOnly.has(key)) assert.ok(p95Us <= uxMs[key] * 1000, key + " latency");
  const result = { count: times.length, p95Us };
  if (key === "globalSymbols" && kind === "warm") {
    const groups = { repeat: [], changed: [] };
    for (const [i, test] of tests.entries()) {
      const row = rows[i];
      assert.equal(row.indexPhase, "ready");
      for (const field of ["query", "previousQuery"]) {
        assert.ok(typeof test[field] === "string" && test[field].trim() === test[field] && test[field]);
        assert.equal(row[field], test[field]);
      }
      const group = test.query === test.previousQuery ? "repeat" : "changed";
      assert.equal(test.cohort, group);
      assert.equal(row.cohort, group);
      groups[group].push(times[i]);
    }
    result.cohorts = {};
    for (const [group, values] of Object.entries(groups)) {
      assert.ok(values.length >= 100, "globalSymbols " + group + " distribution");
      const groupUs = percentile(values);
      assert.ok(groupUs <= uxMs[key] * 1000, "globalSymbols " + group + " latency");
      result.cohorts[group] = { count: values.length, p95Us: groupUs };
    }
  }
  return result;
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
  for (const project of ["ruoyi", "mall"]) {
    assert.ok(tests.some(t => t.language === "java" && t.project === project), project);
  }
  for (const [i, test] of tests.entries()) {
    compare(rows[i], test);
    assert.equal(rows[i].journey, test.journey);
    assert.equal(rows[i].language, test.language);
    assert.equal(rows[i].project, test.project);
    hash(test.projectSha256);
    assert.equal(rows[i].projectSha256, test.projectSha256);
  }
}

// Only analyzed files count. A file event carries a stable relative-path digest,
// source digest and measured dimensions; the complete set must match the plan.
function sourceCensus(measured) {
  const names = [];
  const selected = { java: 0, pom: 0, xml: 0, config: 0 };
  for (const row of [...measured.files, ...measured.excluded]) {
    const name = row.relative;
    assert.ok(typeof name === "string" && !/[\\\r\n\0]/.test(name));
    assert.ok(name.split("/").every(s => s && s !== "." && s !== ".."));
    assert.equal(row.pathSha256, digest(name));
    const file = name.split("/").at(-1);
    const type = file.endsWith(".java") ? "java" : file === "pom.xml" ? "pom"
      : file.endsWith(".xml") ? "xml" : /^application(?:-.*)?\.(?:properties|ya?ml)$/.test(file) ? "config" : undefined;
    assert.ok(type, "unexpected Hadoop input");
    assert.equal(row.kind, type === "pom" || type === "config" ? "configuration" : type);
    selected[type]++;
    names.push(name);
  }
  unique(names);
  assert.equal(digest(names.sort().join("\n") + "\n"), censusSha256, "Hadoop source census mismatch");
  return { selected, censusSha256, revision: hadoop.revision };
}

function scale(measured, plan, key) {
  assert.ok(Array.isArray(measured.files));
  if (key === "java10000") assert.equal(measured.files.length, 10000);
  if (key === "hadoop") {
    exact(plan.source, hadoop);
    exact(measured.source, plan.source);
  }
  const counts = { java: 0, xml: 0, configuration: 0 };
  const lines = { ...counts }, bytes = { ...counts };
  const entries = measured.files.map(file => {
    hash(file.pathSha256);
    hash(file.sourceSha256);
    assert.ok(Object.hasOwn(counts, file.kind));
    assert.equal(file.outcome, "analyzed");
    positive(file.lines);
    positive(file.bytes);
    counts[file.kind]++;
    lines[file.kind] += file.lines;
    bytes[file.kind] += file.bytes;
    return [file.pathSha256, file.kind, file.sourceSha256, file.lines, file.bytes];
  });
  unique(entries.map(e => e[0]));
  positive(counts.java);
  entries.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  if (key === "hadoop") {
    // Exclusions belong to the independently frozen source census. They never
    // count as analyzed and cannot be substituted for a missing analysis row.
    assert.ok(Array.isArray(measured.excluded));
    const excluded = measured.excluded.map(file => {
      hash(file.pathSha256);
      hash(file.sourceSha256);
      assert.ok(typeof file.reason === "string" && file.reason.trim());
      return [file.pathSha256, file.sourceSha256, file.reason];
    });
    unique([...entries, ...excluded].map(e => e[0]));
    excluded.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
    exact(counts, plan.counts);
    assert.equal(digest(JSON.stringify(excluded)), plan.excludedSha256);
  }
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
  if (key === "java10000") assert.ok(coldIndexUs <= 20_000_000);
  return { counts, lines, bytes, coldIndexUs, analyzed: entries.length, excluded: measured.excluded?.length,
    modules: measured.modules.length, dependencies: measured.dependencies.length, manifestSha256: plan.manifestSha256 };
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
  const keys = [...Object.keys(limits), ...workloads];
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
  sameKeys(plan.java, workloads);
  const hadoopRows = read("hadoop");
  summary.java10000 = scale(read("java10000"), plan.java.java10000, "java10000");
  summary.hadoop = scale(hadoopRows, plan.java.hadoop, "hadoop");
  summary.memory = memory(read("memory"), plan.memory);
  summary.hadoop.source = sourceCensus(hadoopRows);
  return summary;
}
