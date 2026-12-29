import assert from "node:assert/strict";

// Only the twenty warm gestures are subject to the 500 ms limit.
export function textHitTiming(log) {
  const marker = "I1 stage=ux-text-hit";
  const lines = log.split(/\r?\n/).filter(line => line.includes(marker));
  assert.equal(lines.length, 21, "missing text result measurements");
  const samplesUs = lines.map((line, index) => {
    const match = /^ (\d+) (\S+) (\d+) status=None$/.exec(line.slice(line.indexOf(marker) + marker.length));
    assert.ok(match, "invalid text result measurement");
    assert.equal(Number(match[1]), index);
    assert.equal(match[2], index ? "Paging.java:" + (220 + index) + ":4" : "SysUserMapper.java:3:10");
    const us = Number(match[3]);
    assert.ok(Number.isSafeInteger(us) && us > 0);
    return us;
  });
  const [firstUs, ...warm] = samplesUs;
  warm.sort((a, b) => a - b);
  const warmP95Us = warm[Math.ceil(warm.length * 0.95) - 1];
  return { firstUs, warmP95Us, samplesUs };
}
export function requireTextHits(timing) {
  assert.ok(timing.warmP95Us <= 500_000, "warm project text results exceeded 500 ms P95");
}
