import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BrandOrb } from "../../src/shared/ui/BrandOrb.tsx";

type Dot = { x: number; y: number; opacity: number };
type Picture = { dots: Dot[]; blitted: HTMLCanvasElement[] };
type Fake = { fillStyle: string; globalAlpha: number; pictures: Picture[] };

/** 模拟 2D 上下文：记下每次落笔的点；每次清空开始一张新画面，并记下贴上来的画面。 */
function fakeContext() {
  const fake: Fake = { fillStyle: "", globalAlpha: 1, pictures: [] };
  let picture: Picture = { dots: [], blitted: [] };
  const start = () => {
    picture = { dots: [], blitted: [] };
    fake.pictures.push(picture);
  };
  start();
  return Object.assign(fake, {
    beginPath() {},
    arc(x: number, y: number) {
      picture.dots.push({ x, y, opacity: fake.globalAlpha });
    },
    fill() {},
    clearRect: start,
    drawImage(page: HTMLCanvasElement) {
      picture.blitted.push(page);
    },
  });
}

/** 挂载组件，并把每个画布（主画布和预渲染的画面）对应的模拟上下文收集起来。 */
function mount(element: ReactElement = <BrandOrb className="ui-icon-20" />) {
  const contexts = new Map<HTMLCanvasElement, Fake>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      // 与浏览器一致：同一个画布每次拿到同一个上下文
      let context = contexts.get(this);
      if (!context) {
        context = fakeContext();
        contexts.set(this, context);
      }
      return context as unknown as CanvasRenderingContext2D;
    },
  );
  let cssWidth = 20;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ width: cssWidth, height: cssWidth }) as DOMRect,
  );
  const view = render(element);
  const canvas = view.container.querySelector("canvas")!;
  const main = contexts.get(canvas)!;
  return {
    view,
    canvas,
    main,
    /** 主画布上依次出现过的画面，用来比较“画面有没有变” */
    pictures: main.pictures,
    /** 主画布上贴过图的画面数 */
    blits: () =>
      main.pictures.filter((picture) => picture.blitted.length > 0).length,
    /** 当前画面上贴的那一帧里画了哪些点 */
    shownDots: () => {
      const page = main.pictures.at(-1)?.blitted.at(-1);
      return page ? (contexts.get(page)!.pictures[0]!.dots ?? []) : [];
    },
    /** 已生成的预渲染画面数（不含主画布） */
    pages: () => contexts.size - 1,
    pageStyle: (page: HTMLCanvasElement) => contexts.get(page)!.fillStyle,
    resize: (width: number) => {
      cssWidth = width;
    },
  };
}

const useFrameClock = () =>
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
/** 逐帧回调每 16ms 一次 */
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("style");
});

it("球体阶段每帧贴一张预渲染画面，画面里只有 35 个可见的点", async () => {
  useFrameClock();
  const orb = mount();
  expect(orb.blits()).toBe(1);
  const dots = orb.shownDots();
  expect(dots).toHaveLength(35);
  expect(dots.every((dot) => dot.opacity > 0 && dot.opacity < 1)).toBe(true);
  expect(
    dots.every((dot) => dot.x >= 0 && dot.x <= 20 && dot.y >= 0 && dot.y <= 20),
  ).toBe(true);
  // 还在这一帧里：不重复贴图
  await advance(16);
  expect(orb.blits()).toBe(1);
  // 每 40ms 一帧，走到下一帧才换画面
  await advance(32);
  expect(orb.blits()).toBe(2);
  expect(orb.shownDots()).not.toEqual(dots);
});

it("预渲染画面按帧号缓存，下一个周期直接复用", async () => {
  useFrameClock();
  const orb = mount();
  await advance(9000);
  expect(orb.pages()).toBe(199);
  const before = orb.blits();
  await advance(9000);
  expect(orb.pages()).toBe(199);
  expect(orb.blits()).toBeGreaterThan(before);
});

it("收拢成标记：停留期间的画面是 65 个不透明的点", async () => {
  useFrameClock();
  const orb = mount();
  await advance(6600);
  const dots = orb.shownDots();
  expect(dots).toHaveLength(65);
  expect(dots.every((dot) => dot.opacity === 1)).toBe(true);
});

it("paused 时停在当前画面，恢复后从原相位继续", async () => {
  useFrameClock();
  const orb = mount(<BrandOrb className="ui-icon-20" paused />);
  const shown = orb.pictures.at(-1);
  await advance(1000);
  expect(orb.pictures.at(-1)).toBe(shown);
  orb.view.rerender(<BrandOrb className="ui-icon-20" />);
  await advance(48);
  expect(orb.pictures.at(-1)).not.toBe(shown);
});

it("减少动态效果时直接画静态标记，不逐帧贴图", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  useFrameClock();
  const orb = mount();
  const dots = () => orb.main.pictures.at(-1)!.dots;
  expect(dots()).toHaveLength(65);
  expect(dots().every((dot) => dot.opacity === 1)).toBe(true);
  await advance(3200);
  expect(orb.pages()).toBe(0);
  expect(dots()).toHaveLength(65);
});

it("从静态标记切回动态时回到球体", async () => {
  const media = {
    matches: true,
    addEventListener: vi.fn<(type: string, listener: () => void) => void>(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("matchMedia", () => media);
  useFrameClock();
  const orb = mount();
  expect(orb.shownDots()).toHaveLength(0);
  media.matches = false;
  act(() => media.addEventListener.mock.calls[0]![1]());
  await advance(16);
  expect(orb.shownDots()).toHaveLength(35);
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
  const orb = mount();
  expect(intersecting).toBeTypeOf("function");
  act(() => intersecting?.([{ isIntersecting: false }]));
  const shown = orb.pictures.at(-1);
  await advance(1000);
  expect(orb.pictures.at(-1)).toBe(shown);
  act(() => intersecting?.([{ isIntersecting: true }]));
  await advance(48);
  expect(orb.pictures.at(-1)).not.toBe(shown);
});

it("主题变化后重新取色，缓存的画面作废重生成", async () => {
  let color = "rgb(255, 255, 255)";
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    () => ({ color }) as CSSStyleDeclaration,
  );
  useFrameClock();
  const orb = mount();
  await advance(48);
  const pages = orb.pages();
  const before = orb.shownDots();
  color = "rgb(0, 0, 0)";
  await act(async () => {
    document.documentElement.classList.add("theme-warm");
    await Promise.resolve();
  });
  expect(orb.pages()).toBe(pages + 1);
  expect(orb.pageStyle(orb.pictures.at(-1)!.blitted.at(-1)!)).toBe(
    "rgb(0, 0, 0)",
  );
  expect(orb.shownDots()).toEqual(before);
});

it("界面字号变化后画布分辨率跟着变，缓存的画面作废", async () => {
  useFrameClock();
  const orb = mount();
  expect(orb.canvas.width).toBe(20);
  orb.resize(28.57);
  await act(async () => {
    document.documentElement.style.setProperty("--ui-font-size", "20px");
    await Promise.resolve();
  });
  expect(orb.canvas.width).toBe(29);
  expect(orb.pages()).toBe(2);
  expect(orb.shownDots()).toHaveLength(35);
});
