import assert from "node:assert/strict";

// The first opening and subsequent openings are distinct populations.
// Keep all observations, including the worst one, in chronological order.
export function searchTiming(samplesUs, name) {
  assert.ok(Array.isArray(samplesUs) && samplesUs.length === 21, "missing search timings");
  for (const v of samplesUs) assert.ok(Number.isSafeInteger(v) && v > 0);
  const [firstUs, ...warm] = samplesUs;
  warm.sort((a, b) => a - b);
  const warmP95Us = warm[Math.ceil(0.95 * warm.length) - 1];
  assert.ok(firstUs <= 100_000, "first " + name + " opening exceeded 100 ms");
  assert.ok(warmP95Us <= 100_000, "warm " + name + " P95 exceeded 100 ms");
  return { samplesUs, firstUs, warmP95Us };
}

// The log also contains unrelated steps. Every timing record must be valid.
export function searchSamples(log, kind) {
  assert.ok(kind === "project" || kind === "global");
  const marker = "I1 stage=ux-" + kind + "-search";
  const lines = log.split(/\r?\n/).filter(line => line.includes(marker));
  return lines.map((line, i) => {
    const match = /^ (\d+) (\d+) status=None$/.exec(line.slice(line.indexOf(marker) + marker.length));
    assert.ok(match, "invalid search measurement");
    assert.equal(Number(match[1]), i);
    return Number(match[2]);
  });
}
