import { expect, it } from "vitest";
import { placeByTime } from "../../src/shared/timeline.ts";

it("排在当时最后一项后面；比哪项都早的在最前，不知道时间的不拿来比", () => {
  expect(placeByTime([10, 20, 30], 25)).toBe(1);
  expect(placeByTime([10, 20, 30], 20)).toBe(1);
  expect(placeByTime([10, 20, 30], 99)).toBe(2);
  expect(placeByTime([10, 20], 5)).toBe(-1);
  expect(placeByTime([0, 20, 0, 40], 30)).toBe(1);
  expect(placeByTime([0, 0], 30)).toBe(1);
  expect(placeByTime([], 30)).toBe(-1);
});
