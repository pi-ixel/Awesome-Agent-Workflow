import assert from "node:assert/strict";
import { validateEditorRun } from "./editor-acceptance.mjs";

// In-memory boundary checks only. This fixture is never saved as CI evidence.
const identity = { commit:"c", exeSha256:"e", bundleSha256:"b", run:"r", attempt:"a" };
const row = { actionUs:1, visibleUs:16001, trusted:true, outcome:"correct-visible", selectable:true, remainingVerified:true };
const sample = Array.from({length:100}, (_,ordinal) => ({...row, ordinal}));
const cases = (keys, item) => Object.fromEntries(keys.split(" ").map(k=>[k, item]));
const samples = {};
for (const key of "input switchFile globalPopup projectPopup globalFiles globalSymbols projectText definition implementations references completion signature hover diagnostics inlineInput inlineCancel".split(" "))
  for (const state of ["cold","warm"]) samples[key+"."+state] = sample;
const counts = { files:0, lines:0, bytes:0 };
const scale = files => ({
  java: {files, lines:files, bytes:files*32}, xml:counts, configuration:counts, uniqueAnalyzed:files,
  modules:1, dependencies:0, tail:true, cancel:true, resume:true, incremental:true, complete:true,
  reopen:true, coldIndexUs:20000000, peakBytes:100000000,
});
const pairs = Array.from({length:3},()=>({ languages:"java+web+rust", completeLifetimes:true, samples:[[1,5000001]] }));
const data = {
  ...identity, platform:"windows-webview2", status:"completed", samples,
  planned:Object.fromEntries(Object.keys(samples).map(k=>[k,100])),
  journeys:cases("open search navigation edit assistance agent recovery intelligence",{outcome:"passed",traceSha256:"a".repeat(64)}),
  languages:cases("java web rust",[{expected:"a",actual:"a"}]),
  java:{10000:scale(10000),30000:{...scale(30000),coldIndexUs:80000000}},
  processTree:cases("peak typical unused firstFile twentyFiles",pairs),
};
const validate = v => validateEditorRun(v,identity);
assert.equal(validate(data)["input.warm"].p95Us,16000);
for (const change of [
  v => { v.attempt="other"; }, v => { v.bundleSha256="other"; },
  v => { delete v.samples["signature.warm"]; }, v => v.samples["hover.cold"].pop(),
  v => { v.samples["input.warm"][0].trusted=false; },
  v => { v.samples["input.warm"][0].outcome="timeout"; },
  v => { v.samples["globalFiles.warm"][0].remainingVerified=false; },
  v => { v.java[10000].coldIndexUs++; }, v => { v.java[30000].tail=false; },
  v => { v.java[30000].xml={...counts,files:1}; },
  v => { v.processTree.unused[2].samples[0][1]++; },
  v => { v.processTree.peak[0].completeLifetimes=false; },
  v => { delete v.journeys.agent; }, v => { delete v.languages.web; },
  v => { for(const s of v.samples["input.warm"].slice(-6)) s.visibleUs++; },
]) {
  const bad = JSON.parse(JSON.stringify(data));
  change(bad);
  assert.throws(()=>validate(bad));
}
