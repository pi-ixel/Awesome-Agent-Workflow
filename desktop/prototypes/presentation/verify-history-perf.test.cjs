const assert = require("node:assert/strict");
const test = require("node:test");
const { checkPerformance } = require("./verify-history-perf.cjs");

function sample(overrides = {}) {
  return {
    count: 286,
    serviceMs: 100,
    firstPaintMs: 200,
    editorReadyMs: 300,
    homeHighlight: Array(7).fill(100),
    homeColor: Array(7).fill(100),
    menu: Array(14).fill(80),
    ...overrides,
  };
}

test("large history allows one bounded spike per paint action", () => {
  checkPerformance(sample({
    homeHighlight: [650, 400, 100, 100, 100, 100, 100],
    homeColor: [100, 100, 100, 100, 100, 400, 650],
  }));
  for (const key of ["homeHighlight", "homeColor"]) {
    const check = (values) => checkPerformance(sample({ [key]: values }));
    assert.throws(() => check([401, 100, 100, 100, 100, 100, 401]), /第二慢/);
    assert.throws(() => check([100, 100, 651, 100, 100, 100, 100]), /单次/);
    assert.throws(() => check([650, 136, 136, 136, 100, 100, 100]), /中位数/);
    assert.throws(() => check([100, 100, NaN, 100, 100, 100, 100]), /单次/);
    assert.throws(() => check(Array(6).fill(100)));
  }
});

test("small histories, palette and readiness keep their original limits", () => {
  const slow = [401, 100, 100, 100, 100, 100, 100];
  assert.throws(() => checkPerformance(sample({ count: 83, homeColor: slow })), /单次/);
  assert.throws(() => checkPerformance(sample({ menu: [401, ...Array(13).fill(80)] })), /单次/);
  assert.throws(() => checkPerformance(sample({ menu: Array(14).fill(86) })), /中位数/);
  assert.throws(() => checkPerformance(sample({ editorReadyMs: 1001 })), /点击到可编辑/);
});
