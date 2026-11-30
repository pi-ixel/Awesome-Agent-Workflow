import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BrandOrb } from "../../src/shared/ui/BrandOrb.tsx";

/** 每个点的落点与明暗，按 "x,y,opacity" 记录，便于整帧比较。 */
function frame() {
  return [...document.querySelectorAll("circle")].map((circle) =>
    ["cx", "cy", "opacity"].map((name) => circle.getAttribute(name)).join(","),
  );
}
const visible = () => frame().filter((dot) => Number(dot.split(",")[2]) > 0);
const useFrameClock = () =>
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
function stubMotion(matches: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("105 个点逐帧旋转，球体阶段每三个点显示一个", async () => {
  useFrameClock();
  render(<BrandOrb className="ui-icon-20" />);
  expect(document.querySelectorAll("circle")).toHaveLength(105);
  const first = frame();
  expect(visible()).toHaveLength(35);
  await act(() => vi.advanceTimersByTime(320));
  expect(frame()).not.toEqual(first);
  expect(visible()).toHaveLength(35);
});

it("paused 时停在当前帧，恢复后从原相位继续", async () => {
  useFrameClock();
  const view = render(<BrandOrb className="ui-icon-20" paused />);
  const still = frame();
  expect(visible()).toHaveLength(35);
  await act(() => vi.advanceTimersByTime(1000));
  expect(frame()).toEqual(still);
  view.rerender(<BrandOrb className="ui-icon-20" />);
  await act(() => vi.advanceTimersByTime(320));
  expect(frame()).not.toEqual(still);
});

it("减少动态效果时静止为品牌标记点阵", async () => {
  stubMotion(true);
  useFrameClock();
  render(<BrandOrb className="ui-icon-20" />);
  const mark = frame();
  expect(visible()).toHaveLength(65);
  expect(visible().every((dot) => dot.endsWith(",1.00"))).toBe(true);
  await act(() => vi.advanceTimersByTime(3200));
  expect(frame()).toEqual(mark);
});

it("离开视口时停帧，回到视口后继续", async () => {
  let intersecting:
    ((entries: { isIntersecting: boolean }[]) => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersecting = callback;
      }
    },
  );
  useFrameClock();
  render(<BrandOrb className="ui-icon-20" />);
  expect(intersecting).toBeTypeOf("function");
  act(() => intersecting?.([{ isIntersecting: false }]));
  const still = frame();
  await act(() => vi.advanceTimersByTime(1000));
  expect(frame()).toEqual(still);
  act(() => intersecting?.([{ isIntersecting: true }]));
  await act(() => vi.advanceTimersByTime(320));
  expect(frame()).not.toEqual(still);
});
