import { expect, test, type Page } from "@playwright/test";

type Side = "left" | "right" | "top" | "bottom";

async function openLauncher(
  page: Page,
  surface: "center" | "edge",
  side: Side = "right",
  extra = 0,
  theme: "dark" | "warm" = "dark",
) {
  await page.setViewportSize(
    surface === "center"
      ? { width: 800, height: 416 }
      : side === "top" || side === "bottom"
        ? { width: 572, height: 128 }
        : { width: 248, height: 572 },
  );
  await page.addInitScript(
    ({ initialSurface, initialSide, extraEntries, theme }) => {
      let edge: {
        enabled: boolean;
        delayMs: number;
        side: Side;
        position?: number;
        triggerSpan?: number;
        followCursor?: boolean;
        appearance?: "auto" | "light" | "warm" | "dark";
        opacity?: number;
        cue?: boolean;
      } = {
        enabled: initialSurface === "edge",
        delayMs: 350,
        side: initialSide,
        appearance: "auto",
        opacity: 88,
        cue: true,
      };
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        value: {
          invoke(
            command: string,
            args?: {
              id?: string;
              edge?: typeof edge;
              dockDrag?: boolean;
              openSettings?: boolean;
              edgeExit?: number;
            },
          ) {
            if (command === "launcher_entries") {
              return Promise.resolve({
                entries: [
                  {
                    id: "personal:json",
                    name: "JSON 格式化",
                    description: "个人工具",
                    keywords: ["JSON"],
                    pinned: true,
                    pinOrder: 0,
                    recent: 0,
                    icon: "tool",
                  },
                  {
                    id: "builtin:aaw",
                    name: "AAW 工作流",
                    description: "打开工作流",
                    keywords: ["workflow"],
                    pinned: true,
                    pinOrder: 1,
                    recent: 0,
                    icon: "workflow",
                  },
                  ...Array.from({ length: extraEntries }, (_, index) => ({
                    id: `personal:tool-${index}`,
                    name: `个人工具 ${index + 1}`,
                    keywords: [],
                    pinned: false,
                    recent: 0,
                    icon: "tool",
                  })),
                ],
                surface: initialSurface,
                edge,
                edgeSupported: true,
                theme,
                shortcut: "Alt+Space",
                shortcutReady: true,
              });
            }
            if (command === "launcher_shortcut" && args?.edge) {
              if (document.documentElement.dataset.rejectEdgeSave === "true")
                return Promise.reject(new Error("保存启动方式失败。"));
              edge = args.edge;
              document.documentElement.dataset.edgeSaved = JSON.stringify(edge);
              return Promise.resolve({
                edge,
                shortcut: "Alt+Space",
                shortcutReady: !edge.enabled,
              });
            }
            if (command === "launcher_hide") {
              const flags = document.documentElement.dataset;
              if (args?.edgeExit !== undefined) {
                flags.finishedExit = String(args.edgeExit);
              } else {
                flags.hideCount = String(Number(flags.hideCount ?? 0) + 1);
              }
              return Promise.resolve();
            }
            if (command === "launcher_shortcut" && args?.dockDrag) {
              document.documentElement.dataset.startedDrag = "true";
              return Promise.resolve();
            }
            if (command === "launcher_open") {
              document.documentElement.dataset.lastEntry = args?.id;
              return Promise.resolve();
            }
            if (command === "launcher_show") {
              document.documentElement.dataset.showCenter = args?.openSettings
                ? "settings"
                : "search";
              return Promise.resolve();
            }
            return Promise.reject(new Error(`意外的宿主调用 ${command}`));
          },
        },
      });
    },
    { initialSurface: surface, initialSide: side, extraEntries: extra, theme },
  );
  await page.goto("/launcher/index.html");
  await expect(page.locator("html")).toHaveAttribute("data-surface", surface);
}

test("首页和设置页共用字号层级，窄窗底栏仍完整", async ({ page }) => {
  await openLauncher(page, "center");
  await page.setViewportSize({ width: 340, height: 416 });
  const headingSize = await page
    .locator("#caption")
    .evaluate((element) => getComputedStyle(element).fontSize);
  const labelSize = await page
    .locator("#pinned .item-label")
    .first()
    .evaluate((element) => getComputedStyle(element).fontSize);
  const footer = page.locator("footer");
  await expect(page.locator("#query")).toHaveCSS("font-size", labelSize);
  await expect(footer).toHaveCSS("font-size", "12px");
  await expect(footer.locator("kbd")).toHaveCount(3);
  await expect(footer.locator("kbd").first()).toHaveCSS("font-size", "12px");
  const geometry = await footer.evaluate((element) => ({
    width: element.clientWidth,
    contentWidth: element.scrollWidth,
    bottom: element.getBoundingClientRect().bottom,
    viewport: window.innerHeight,
  }));
  expect(geometry.contentWidth).toBeLessThanOrEqual(geometry.width);
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport);

  await page.getByRole("button", { name: "启动器设置" }).click();
  await expect(page.locator("#surface-form legend")).toHaveCSS(
    "font-size",
    headingSize,
  );
  const option = page.locator(".surface-option").first();
  await expect(option.locator("strong")).toHaveCSS("font-size", labelSize);
  await expect(option.locator("small")).toHaveCSS("font-size", "12px");
});

test("贴边栏在重复刷新和尺寸变化时只入场一次", async ({ page }) => {
  await page.addInitScript(() => {
    const animate = Reflect.get<typeof Element.prototype, "animate">(
      Element.prototype,
      "animate",
    );
    Element.prototype.animate = function (frames, options) {
      if (this.id === "dock-items") {
        const root = document.documentElement;
        root.dataset.dockEnters = String(
          Number(root.dataset.dockEnters ?? 0) + 1,
        );
      }
      return animate.call(this, frames, options);
    };
  });
  await openLauncher(page, "edge");
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-dock-enters", "1");
  const button = page.getByRole("button", { name: "JSON 格式化", exact: true });
  await button.evaluate((item) => item.setAttribute("data-retained", "true"));
  await page.setViewportSize({ width: 248, height: 550 });
  await page.evaluate(() => {
    const refresh = Reflect.get(window, "__launcherRefresh") as () => void;
    refresh();
    refresh();
  });
  await expect(button).toHaveAttribute("data-retained", "true");
  await expect(root).toHaveAttribute("data-dock-enters", "1");
  await page.evaluate(() => {
    const park = Reflect.get(window, "__launcherParkEdge") as () => void;
    const refresh = Reflect.get(window, "__launcherRefresh") as () => void;
    park();
    refresh();
  });
  await expect(root).toHaveAttribute("data-dock-enters", "2");
  await expect(button).toHaveAttribute("data-retained", "true");
  await page.locator("#dock-items").click({ button: "right" });
  await expect(root).toHaveAttribute("data-show-center", "settings");
});

for (const side of ["left", "right", "top", "bottom"] as const) {
  test(`贴边栏从 ${side} 展开后轻微回弹，长工具栏的两端完整`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const animate = Reflect.get<typeof Element.prototype, "animate">(
        Element.prototype,
        "animate",
      );
      Element.prototype.animate = function (frames, options) {
        const animation = animate.call(this, frames, options);
        if (this.id === "dock-items") animation.pause();
        return animation;
      };
    });
    await openLauncher(page, "edge", side, 14);
    const items = page.locator("#dock-items");
    await expect
      .poll(() => items.evaluate((element) => element.getAnimations().length))
      .toBe(1);

    const vertical = side === "left" || side === "right";
    const { start, peak, rest, viewport } = await items.evaluate(
      (element, vertical) => {
        const animation = element.getAnimations()[0]!;
        const duration = animation.effect?.getComputedTiming().activeDuration;
        if (typeof duration !== "number")
          throw new Error("入场动画缺少毫秒时长");
        const sample = (fraction: number) => {
          animation.currentTime = duration * fraction;
          const rect = element.getBoundingClientRect();
          return {
            center: vertical
              ? rect.x + rect.width / 2
              : rect.y + rect.height / 2,
            length: vertical ? rect.height : rect.width,
            from: vertical ? rect.top : rect.left,
            to: vertical ? rect.bottom : rect.right,
            opacity: Number(getComputedStyle(element).opacity),
          };
        };
        return {
          start: sample(0),
          peak: sample(0.64),
          rest: sample(1),
          viewport: vertical ? innerHeight : innerWidth,
        };
      },
      vertical,
    );
    const direction = side === "left" || side === "top" ? -1 : 1;
    expect((start.center - rest.center) * direction).toBeGreaterThan(0);
    expect(start.length / rest.length).toBeCloseTo(0.38);
    expect(start.opacity).toBe(0);
    expect(peak.length).toBeGreaterThan(rest.length);
    expect(peak.from).toBeGreaterThanOrEqual(0);
    expect(peak.to).toBeLessThanOrEqual(viewport);
    expect(rest.opacity).toBe(1);
  });
}

test("贴边栏连续折返沿用当前画面，只回报完整退出", async ({ page }) => {
  await openLauncher(page, "edge");
  const items = page.locator("#dock-items");
  await expect
    .poll(() => items.evaluate((element) => element.getAnimations().length))
    .toBe(0);

  const samples = await items.evaluate((element) => {
    const motion = Reflect.get(window, "__launcherEdgeMotion") as (
      visible: boolean,
      sequence?: number,
      duration?: number,
    ) => void;
    const sample = () => {
      const { opacity, transform } = getComputedStyle(element);
      const matrix = new DOMMatrixReadOnly(transform);
      return { opacity: Number(opacity), scale: matrix.a, position: matrix.e };
    };
    const seek = (fraction: number) => {
      const animation = element.getAnimations()[0];
      const duration = animation?.effect?.getComputedTiming().activeDuration;
      if (!animation || typeof duration !== "number")
        throw new Error("贴边栏动画未开始");
      animation.pause();
      animation.currentTime = duration * fraction;
      return animation;
    };
    return [0.1, 0.48, 0.9].map((fraction, index) => {
      const beforeExit = sample();
      motion(false, index + 1, 190);
      seek(0);
      const atExit = sample();
      seek(fraction);
      const beforeResume = sample();
      motion(true);
      seek(0);
      const atResume = sample();
      seek(0.64);
      const peak = sample();
      seek(0.12);
      return { beforeExit, atExit, beforeResume, atResume, peak };
    });
  });
  for (const sample of samples) {
    for (const property of ["opacity", "scale", "position"] as const) {
      expect(sample.atExit[property]).toBeCloseTo(
        sample.beforeExit[property],
        5,
      );
      expect(sample.atResume[property]).toBeCloseTo(
        sample.beforeResume[property],
        5,
      );
    }
    expect(sample.beforeResume.scale).toBeLessThan(sample.atExit.scale);
    expect(sample.peak.scale).toBeGreaterThan(1);
  }
  expect(samples[2]!.beforeResume.opacity).toBeLessThan(1);
  expect(samples[2]!.peak.scale).toBeGreaterThan(samples[0]!.peak.scale);
  await items.evaluate((element) => element.getAnimations()[0]?.finish());
  await expect(items).toHaveCSS("opacity", "1");
  await expect(page.locator("html")).not.toHaveAttribute("data-finished-exit");

  await page.evaluate(() => {
    const motion = Reflect.get(window, "__launcherEdgeMotion") as (
      visible: boolean,
      sequence: number,
      duration: number,
    ) => void;
    motion(false, 4, 190);
  });
  await expect(page.locator("html")).toHaveAttribute("data-finished-exit", "4");
  await expect(items).toHaveCSS("opacity", "0");
  const closedScale = await items.evaluate(
    (element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).a,
  );
  expect(closedScale).toBeCloseTo(0.38);
});

test("刚唤出尚未走完入场动画时鼠标立刻移开，直接从半途帧丝滑收起且无停顿", async ({
  page,
}) => {
  await openLauncher(page, "edge");
  const items = page.locator("#dock-items");
  const tool = page.getByRole("button", { name: "JSON 格式化", exact: true });
  await tool.hover();
  await expect(page.locator("#dock-caption")).toHaveAttribute(
    "data-open",
    "true",
  );

  // 模拟刚弹出到 35% 进度时鼠标立即离开感应区触发退场。
  const transition = await items.evaluate(async (element) => {
    const park = Reflect.get(window, "__launcherParkEdge") as () => void;
    const refresh = Reflect.get(window, "__launcherRefresh") as () => void;
    const motion = Reflect.get(window, "__launcherEdgeMotion") as (
      visible: boolean,
      sequence?: number,
      duration?: number,
    ) => void;
    park();
    refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const enterAnim = element.getAnimations()[0]!;
    const enterDur = enterAnim.effect!.getComputedTiming()
      .activeDuration as number;
    enterAnim.pause();
    enterAnim.currentTime = enterDur * 0.35;
    const midEnterScale = new DOMMatrixReadOnly(
      getComputedStyle(element).transform,
    ).a;

    motion(false, 9, 180);
    const exitAnim = element.getAnimations()[0]!;
    exitAnim.pause();
    exitAnim.currentTime = 0;
    const exitStartScale = new DOMMatrixReadOnly(
      getComputedStyle(element).transform,
    ).a;
    // 验证前 15% 帧即明显启动收缩，无前段静止停滞。
    exitAnim.currentTime = 180 * 0.15;
    const earlyRetractScale = new DOMMatrixReadOnly(
      getComputedStyle(element).transform,
    ).a;
    exitAnim.play();
    return { midEnterScale, exitStartScale, earlyRetractScale };
  });

  expect(transition.exitStartScale).toBeCloseTo(transition.midEnterScale, 4);
  expect(transition.earlyRetractScale).toBeLessThan(
    transition.exitStartScale - 0.08,
  );
  await expect(page.locator("#dock-caption")).not.toHaveAttribute("data-open");
  await expect(page.locator("html")).toHaveAttribute("data-finished-exit", "9");
});

test("居中小窗保留键盘操作，贴边设置即改即存且不强行关闭窗口", async ({
  page,
}) => {
  await openLauncher(page, "center");
  const search = page.getByRole("textbox", { name: "搜索功能" });
  await expect(search).toBeFocused();
  await search.fill("JSON");
  await search.press("Enter");
  await expect(page.locator("html")).toHaveAttribute(
    "data-last-entry",
    "personal:json",
  );

  await page.getByRole("button", { name: "启动器设置" }).click();
  const delaySlider = page.getByRole("slider", { name: "停留时间" });
  const opacitySlider = page.getByRole("slider", { name: "不透明度" });
  await expect(delaySlider).toBeHidden();

  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  await expect(page.getByLabel("全局唤起快捷键")).toBeHidden();
  await expect(delaySlider).toBeVisible();
  await expect(page.locator("#dock-delay-value")).toHaveText("0.35s");

  // 停留时间与不透明度两条滑杆及右侧数值读数严格对齐。
  const delayBox = await delaySlider.boundingBox();
  const opacityBox = await opacitySlider.boundingBox();
  expect(delayBox).not.toBeNull();
  expect(opacityBox).not.toBeNull();
  expect(Math.abs(delayBox!.x - opacityBox!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(delayBox!.width - opacityBox!.width)).toBeLessThanOrEqual(1);

  await page
    .getByRole("radiogroup", { name: "贴边方向" })
    .getByRole("radio", { name: "下侧" })
    .check();
  await page
    .getByRole("radiogroup", { name: "外观配色" })
    .getByRole("radio", { name: "浅色纯粹" })
    .check();

  // 支持 0~1s 拖动调节并实时显示秒数（含 0.00s 与任意 0.01s 档位）。
  await delaySlider.fill("0");
  await expect(page.locator("#dock-delay-value")).toHaveText("0.00s");
  await expect(page.locator("html")).toHaveAttribute(
    "data-edge-saved",
    JSON.stringify({
      enabled: true,
      delayMs: 0,
      side: "bottom",
      position: 50,
      triggerSpan: 20,
      followCursor: false,
      appearance: "light",
      opacity: 88,
      cue: true,
    }),
  );

  await delaySlider.fill("480");
  await expect(page.locator("#dock-delay-value")).toHaveText("0.48s");

  await expect(page.locator("#dock-preview-screen")).toHaveAttribute(
    "data-side",
    "bottom",
  );
  await expect(page.locator("#dock-preview-screen")).toHaveAttribute(
    "data-dock-theme",
    "light",
  );
  await expect(page.locator("html")).toHaveAttribute(
    "data-edge-saved",
    JSON.stringify({
      enabled: true,
      delayMs: 480,
      side: "bottom",
      position: 50,
      triggerSpan: 20,
      followCursor: false,
      appearance: "light",
      opacity: 88,
      cue: true,
    }),
  );
  // 修改选项时不自动关窗，用户可连续切换对比。
  expect(await page.locator("html").getAttribute("data-hide-count")).toBeNull();

  // 切回快捷键小窗时，立即展开快捷键输入框。
  await page.getByRole("radio", { name: /快捷键小窗/ }).check();
  await expect(page.getByLabel("全局唤起快捷键")).toBeVisible();

  // 再次切回贴边模式并点击“收起窗口去边缘试试”主动收起。
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  await page.getByRole("button", { name: "收起窗口去边缘试试" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-hide-count", "1");
});

test("局部感应随停靠位置平移，整边模式可在光标处展开且预览不改写设置", async ({
  page,
}) => {
  await openLauncher(page, "center", "right", 300);
  await page.getByRole("button", { name: "启动器设置" }).click();
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  const position = page.getByRole("slider", { name: "停靠位置" });
  const span = page.getByRole("slider", { name: "感应范围" });
  await expect(span).toHaveValue("20");
  await span.fill("30");
  const screen = page.locator("#dock-preview-screen");
  const bar = page.locator("#dock-preview-bar");
  const zone = page.locator(".dock-preview-zone");
  for (const [side, horizontal] of [
    ["上侧", true],
    ["下侧", true],
    ["左侧", false],
    ["右侧", false],
  ] as const) {
    await page.getByRole("radio", { name: side, exact: true }).check();
    const axis = horizontal ? "x" : "y";
    const size = horizontal ? "width" : "height";
    const bounds = (await screen.boundingBox())!;
    await position.fill("0");
    const start = (await zone.boundingBox())!;
    const initialBar = (await bar.boundingBox())!;
    expect(start[axis] - bounds[axis]).toBeCloseTo(1);
    expect(start[size]).toBeCloseTo((bounds[size] - 2) * 0.3, 1);
    await position.fill("100");
    const end = (await zone.boundingBox())!;
    const finalBar = (await bar.boundingBox())!;
    expect(end[axis] + end[size]).toBeCloseTo(
      bounds[axis] + bounds[size] - 1,
      1,
    );
    expect(finalBar[axis]).toBeGreaterThan(initialBar[axis]);
    expect(finalBar[axis] + finalBar[size]).toBeLessThan(
      bounds[axis] + bounds[size],
    );
  }
  await page.getByRole("button", { name: "居中", exact: true }).click();
  await expect(position).toHaveValue("50");
  await page.getByRole("button", { name: "整边", exact: true }).click();
  await expect(span).toHaveValue("100");
  await page.getByRole("checkbox", { name: "在光标处展开" }).check();
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-edge-saved", /"followCursor":true/);
  const saved = await root.getAttribute("data-edge-saved");
  const edge = (await zone.boundingBox())!;
  await page.mouse.move(edge.x + 2, edge.y + 12);
  const top = (await bar.boundingBox())!;
  await page.mouse.move(edge.x + 2, edge.y + edge.height - 12);
  expect((await bar.boundingBox())!.y).toBeGreaterThan(top.y);
  expect(await root.getAttribute("data-edge-saved")).toBe(saved);
  const cue = page.getByRole("checkbox", { name: "隐身边缘提示条" });
  await cue.uncheck();
  await expect(page.locator("#dock-position")).toBeDisabled();
  await page.getByRole("button", { name: "整边", exact: true }).click();
  await expect(span).toHaveValue("30");
  await expect(page.locator("#dock-position")).toBeEnabled();
  await cue.check();
  await span.fill("5");
  await page.getByRole("button", { name: "隐身态" }).click();
  const marker = page.locator("#dock-preview-cue");
  await expect(marker).toHaveCSS("opacity", "0.78");
  expect((await marker.boundingBox())!.height).toBeLessThanOrEqual(
    (await zone.boundingBox())!.height,
  );
});

test("贴边模式保存失败时原地提示并无损回滚，恢复后可直接重试", async ({
  page,
}) => {
  await openLauncher(page, "center");
  const root = page.locator("html");
  await root.evaluate((html) => (html.dataset.rejectEdgeSave = "true"));
  await page.getByRole("button", { name: "启动器设置" }).click();
  await page.getByRole("radio", { name: /贴边工具栏/ }).click();
  await expect(page.getByText("保存启动方式失败。")).toBeVisible();
  expect(await root.getAttribute("data-hide-count")).toBeNull();
  // 失败后自动回滚回原本生效的快捷键小窗选中态。
  await expect(page.getByRole("radio", { name: /快捷键小窗/ })).toBeChecked();

  await root.evaluate((html) => delete html.dataset.rejectEdgeSave);
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  await expect(page.locator("#surface-status")).toContainText("已实时生效");
  expect(await root.getAttribute("data-hide-count")).toBeNull();
});

test("窄窗口浅色设置页保留键盘焦点且无横向溢出", async ({ page }) => {
  await openLauncher(page, "center", "right", 0, "warm");
  await page.setViewportSize({ width: 360, height: 416 });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "warm");
  await page.getByRole("button", { name: "启动器设置" }).click();
  await expect(page.getByRole("button", { name: "返回" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio", { name: /快捷键小窗/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: /贴边工具栏/ })).toBeChecked();
  await expect(
    page.getByRole("radiogroup", { name: "贴边方向" }),
  ).toBeVisible();
  const settings = page.getByRole("region", { name: "启动器设置" });
  expect(
    await settings.evaluate((view) => view.scrollWidth - view.clientWidth),
  ).toBe(0);
  await expect(page.locator("#surface-status")).toContainText("已实时生效");
  await page.getByRole("button", { name: "返回" }).click();
  await expect(page.getByRole("textbox", { name: "搜索功能" })).toBeFocused();
});

for (const side of ["left", "right", "top", "bottom"] as const) {
  test(`贴边工具栏在 ${side} 排列图标，悬停放大并复用打开命令`, async ({
    page,
  }) => {
    await openLauncher(page, "edge", side);
    const search = page.getByRole("textbox", { name: "搜索功能" });
    await expect(search).toBeHidden();
    const dock = page.getByRole("region", { name: "贴边工具栏" });
    await expect(dock).toHaveAttribute("data-side", side);
    const tool = page.getByRole("button", { name: "JSON 格式化", exact: true });
    const workflow = page.getByRole("button", {
      name: "AAW 工作流",
      exact: true,
    });
    const items = dock.getByRole("navigation", { name: "快捷工具" });
    await expect
      .poll(() => items.evaluate((list) => list.getAnimations().length))
      .toBe(0);
    const first = await tool.boundingBox();
    const second = await workflow.boundingBox();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (side === "left" || side === "right") {
      expect(second!.y).toBeGreaterThan(first!.y);
      expect(second!.x).toBe(first!.x);
    } else {
      expect(second!.x).toBeGreaterThan(first!.x);
      expect(second!.y).toBe(first!.y);
    }
    await tool.hover();
    await expect(page.locator("#dock-caption")).toHaveText("JSON 格式化");
    const weight = (locator: typeof tool) =>
      locator.evaluate((button) =>
        Number(button.style.getPropertyValue("--dock-weight")),
      );
    await expect.poll(() => weight(workflow)).toBeGreaterThan(0);
    expect(await weight(tool)).toBeGreaterThan(await weight(workflow));
    const scale = (locator: typeof tool) =>
      locator.locator(".item-mark").evaluate((icon) => {
        const transform = getComputedStyle(icon).transform;
        return transform === "none" ? 1 : new DOMMatrixReadOnly(transform).a;
      });
    await expect.poll(() => scale(tool)).toBeGreaterThan(1.28);
    expect(await scale(workflow)).toBeGreaterThan(1);
    await page.mouse.move(1, 1);
    await expect.poll(() => scale(tool)).toBe(1);
    await workflow.click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-last-entry",
      "builtin:aaw",
    );
    await page.getByRole("button", { name: "搜索全部功能" }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-show-center",
      "search",
    );
  });
}

for (const side of ["right", "bottom"] as const) {
  test(`在 ${side} 可用滚轮找到并打开远处的未固定工具`, async ({ page }) => {
    await openLauncher(page, "edge", side, 24);
    const items = page.locator("#dock-scroll");
    await items.hover({ position: { x: 25, y: 25 } });
    const position = () =>
      items.evaluate(
        (list, vertical) => (vertical ? list.scrollTop : list.scrollLeft),
        side === "right",
      );
    expect(await position()).toBe(0);
    await page.mouse.wheel(0, 2000);
    await expect.poll(position).toBeGreaterThan(500);
    await page
      .getByRole("button", { name: "个人工具 24", exact: true })
      .click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-last-entry",
      "personal:tool-23",
    );
  });
}

test("按住真实工具栏请求拖动，松手时避免误打开工具", async ({ page }) => {
  await openLauncher(page, "edge", "right");
  await page.getByRole("button", { name: "JSON 格式化" }).hover();
  await page.mouse.down();
  await expect(page.locator("html")).toHaveAttribute(
    "data-started-drag",
    "true",
  );
  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-last-entry",
    /.+/,
  );
});

test("减少动态效果时保留标签和点击，关闭入场和磁吸", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "right");
  const items = page.getByRole("navigation", { name: "快捷工具" });
  expect(await items.evaluate((list) => list.getAnimations().length)).toBe(0);
  const tool = page.getByRole("button", { name: "JSON 格式化", exact: true });
  await tool.hover();
  await expect(page.locator("#dock-caption")).toHaveText("JSON 格式化");
  expect(
    await tool
      .locator(".item-mark")
      .evaluate((icon) => getComputedStyle(icon).transform),
  ).toBe("none");
  await tool.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-last-entry",
    "personal:json",
  );
});

for (const side of ["left", "top"] as const) {
  test(`在 ${side} 浏览数百个工具时可翻页和跳到末尾，搜索入口始终可用`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openLauncher(page, "edge", side, 300);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const first = button("JSON 格式化");
    const last = button("个人工具 300");
    const search = button("搜索全部功能");
    const prev = button("上一页工具");
    const next = button("下一页工具");
    await expect(first).toBeInViewport({ ratio: 1 });
    // 572px 放得下两项固定工具和六项个人工具，下一项不应露出半个图标。
    await expect(button("个人工具 6")).toBeInViewport({ ratio: 1 });
    await expect(button("个人工具 7")).not.toBeInViewport();
    await expect(last).not.toBeInViewport();
    await expect(search).toBeInViewport({ ratio: 1 });
    await expect(prev).toBeDisabled();
    const anchor = await search.boundingBox();

    // 换轴滚动时合并触控板的小增量，54 次 1px 应恰好滚动一格。
    const movement = await page
      .locator("#dock-scroll")
      .evaluate((list, vertical) => {
        const offset = () => (vertical ? list.scrollTop : list.scrollLeft);
        const wheel = () =>
          list.dispatchEvent(
            new WheelEvent("wheel", {
              bubbles: true,
              cancelable: true,
              [vertical ? "deltaX" : "deltaY"]: 1,
            }),
          );
        wheel();
        const firstStep = offset();
        for (let i = 1; i < 54; i++) wheel();
        return [firstStep, offset()];
      }, side === "left");
    expect(movement).toEqual([0, 54]);
    await prev.click();
    await next.click();
    await expect(first).not.toBeInViewport();
    await expect(button("个人工具 7")).toBeInViewport({ ratio: 1 });
    await expect(prev).toBeEnabled();
    expect(await search.boundingBox()).toEqual(anchor);
    await prev.click();
    await expect(first).toBeInViewport({ ratio: 1 });
    await first.press("End");
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(next).toBeDisabled();
    await last.press(side === "top" ? "ArrowLeft" : "ArrowUp");
    await expect(button("个人工具 299")).toBeFocused();
    expect(await search.boundingBox()).toEqual(anchor);
    await search.click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-show-center",
      "search",
    );
  });
}

test("工具刚好放得下时隐藏翻页按钮，缩放窗口可重新计算", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "right", 6);
  const next = page.getByRole("button", { name: "下一页工具" });
  const height = 22 + 9 * 54;
  await page.setViewportSize({ width: 248, height });
  await expect(next).toBeHidden();
  await page.setViewportSize({ width: 248, height: height - 10 });
  await expect(next).toBeVisible();
  await page.setViewportSize({ width: 248, height });
  await expect(next).toBeHidden();
  await expect(
    page.getByRole("button", { name: "个人工具 6", exact: true }),
  ).toBeInViewport({ ratio: 1 });
});
