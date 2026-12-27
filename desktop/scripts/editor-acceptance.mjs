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

export function validateEditorRun(report, identity) {
  assert.equal(report.status, "completed");
  for (const key of ["commit", "exeSha256", "bundleSha256", "run", "attempt"]) {
    assert.ok(identity[key]);
    assert.equal(report[key], identity[key], key);
  }
  assert.equal(report.platform, "windows-webview2");
  const summary = {};
  for (const [key, limit] of Object.entries(uxMs)) {
    for (const kind of ["cold", "warm"]) {
      const name = key + "." + kind;
      const rows = report.samples[name];
      assert.ok(Array.isArray(rows) && rows.length, name);
      assert.equal(rows.length, report.planned[name], name);
      const times = rows.map((row, i) => {
        assert.equal(row.ordinal, i);
        assert.equal(row.trusted, true, name);
        assert.equal(row.outcome, "correct-visible", name);
        positive(row.actionUs);
        positive(row.visibleUs);
        positive(row.visibleUs - row.actionUs);
        if (["globalFiles", "globalSymbols", "projectText", "definition", "implementations", "references"].includes(key)) {
          assert.equal(row.selectable, true);
          assert.equal(row.remainingVerified, true);
        }
        return row.visibleUs - row.actionUs;
      });
      const p95 = times.sort((a,b) => a - b)[Math.ceil(times.length * 0.95) - 1];
      summary[name] = { count: times.length, p95Us: p95 };
      if (kind === "warm" || !warmOnly.has(key))
        assert.ok(p95 <= limit * 1000, name + " p95 " + p95 + " us");
    }
  }
  for (const name of ["open", "search", "navigation", "edit", "assistance", "agent", "recovery", "intelligence"]) {
    assert.equal(report.journeys[name]?.outcome, "passed", name);
    assert.match(report.journeys[name].traceSha256, /^[a-f0-9]{64}$/);
  }
  for (const lang of languages) {
    const tests = report.languages[lang];
    assert.ok(Array.isArray(tests));
    assert.ok(tests?.length, lang);
    for (const test of tests) {
      assert.equal(test.actual, test.expected, lang);
      assert.ok(test.expected);
    }
  }
  for (const size of [10000, 30000]) {
    const measured = report.java[size];
    let total = 0;
    for (const kind of ["java", "xml", "configuration"]) {
      const item = measured[kind];
      for (const k of ["files", "lines", "bytes"])
        assert.ok(Number.isSafeInteger(item[k]) && item[k] >= 0);
      total += item.files;
    }
    assert.equal(total, size);
    positive(measured.java.files);
    assert.equal(measured.uniqueAnalyzed, size);
    positive(measured.modules);
    assert.ok(Number.isSafeInteger(measured.dependencies) && measured.dependencies >= 0);
    for (const test of ["tail", "cancel", "resume", "incremental", "complete", "reopen"])
      assert.equal(measured[test], true, test);
    positive(measured.coldIndexUs);
    positive(measured.peakBytes);
    if (size === 10000) assert.ok(measured.peakBytes <= 100000000);
    if (size === 10000) assert.ok(measured.coldIndexUs <= 20000000);
  }
  for (const [key, limit] of Object.entries({ peak: 100, typical: 60, unused: 5, firstFile: 15, twentyFiles: 50 })) {
    const pairs = report.processTree[key];
    assert.ok(Array.isArray(pairs) && pairs.length >= 3, key);
    for (const pair of pairs) {
      assert.equal(pair.languages, "java+web+rust");
      assert.ok(pair.samples?.length && pair.completeLifetimes === true);
      const deltas = pair.samples.map(([baseline, measured]) => {
        positive(baseline);
        positive(measured);
        return measured - baseline;
      });
      const bytes = key === "typical"
        ? deltas.sort((a,b) => a - b)[Math.floor(deltas.length / 2)]
        : deltas.reduce((a,b) => Math.max(a,b));
      assert.ok(bytes <= limit * 1000000, key + " " + bytes + " B");
    }
  }
  return summary;
}
