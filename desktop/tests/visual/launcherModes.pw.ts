import { expect, test, type Page } from "@playwright/test";

type Side = "left" | "right" | "top" | "bottom";
type Grid = { columns: number; rows: number };
type EdgeGeometry = {
  side: Side;
  length: number;
  position: number;
  monitor?: string;
};

// 主屏 125%，左上方竖屏 150%。物理坐标包括任务栏，感应区按工作区的逻辑像素计算。
const primary = {
  id: "A",
  primary: true,
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
  workX: 0,
  workY: 0,
  workWidth: 1920,
  workHeight: 1020,
  scale: 1.25,
};
const portrait = {
  id: "B",
  primary: false,
  x: -1080,
  y: -240,
  width: 1080,
  height: 1920,
  workX: -1080,
  workY: -240,
  workWidth: 1080,
  workHeight: 1872,
  scale: 1.5,
};
type EdgeDisplay = typeof primary;

// 模拟宿主按实际工具数分配视口。感应区长度不参与小窗尺寸计算。
function edgeViewport(
  side: Side,
  count: number,
  showNames: boolean,
  grid?: Grid,
) {
  const horizontal = side === "top" || side === "bottom";
  const columns = Math.min(count, grid?.columns ?? (horizontal ? 4 : 3));
  const rows = Math.min(
    Math.ceil(count / columns),
    grid?.rows ?? (horizontal ? 3 : 4),
  );
  return {
    width: Math.max(200, 24 + 74 * columns),
    height: 70 + rows * (showNames ? 80 : 66),
  };
}

async function openLauncher(
  page: Page,
  surface: "center" | "edge",
  side: Side = "right",
  extra = 0,
  theme: "dark" | "warm" = "dark",
  showNames = false,
  grid?: Grid,
  edgeDisplays?: EdgeDisplay[],
) {
  await page.setViewportSize(
    surface === "center"
      ? { width: 800, height: 416 }
      : edgeViewport(side, extra + 2, showNames, grid),
  );
  await page.addInitScript(
    ({
      initialSurface,
      initialSide,
      extraEntries,
      theme,
      showNames,
      grid,
      edgeDisplays,
    }) => {
      let edge = {
        enabled: initialSurface === "edge",
        side: initialSide,
        monitor: undefined as string | undefined,
        position: 50,
        length: 320,
        opacity: 88,
        showNames,
        ...grid,
      };
      let order: string[] = [];
      let pinnedCount = 2;
      Reflect.set(
        window,
        "__mockDisplaysChanged",
        (displays: EdgeDisplay[], changes: Partial<EdgeGeometry>) => {
          edgeDisplays = displays;
          edge = { ...edge, ...changes };
          const update = Reflect.get(
            window,
            "__launcherEdgeDisplays",
          ) as (payload: {
            edgeDisplays: EdgeDisplay[];
            edge: typeof edge;
          }) => void;
          update({ edgeDisplays, edge });
        },
      );
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        value: {
          invoke(
            command: string,
            args?: {
              id?: string;
              ids?: string[];
              pinnedCount?: number;
              edge?: typeof edge | null;
              edgeGeometry?: Partial<EdgeGeometry>;
              dockDrag?: boolean;
              openSettings?: boolean;
              edgeExit?: number;
            },
          ) {
            const flags = document.documentElement.dataset;
            if (command === "launcher_entries") {
              flags.loads = String(Number(flags.loads ?? 0) + 1);
              const entries = [
                {
                  id: "personal:json",
                  name: "JSON 格式化",
                  description: "个人工具",
                  keywords: ["JSON"],
                  pinned: true,
                  pinOrder: 0,
                  recent: 0,
                  icon: "tool",
                  glyph: "J",
                  tone: 0,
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
              ];
              return Promise.resolve({
                // 保持原始目录顺序，避免宿主模拟替代前端完成重排。
                entries: entries.map((entry) => {
                  const dockOrder = order.indexOf(entry.id);
                  if (dockOrder < 0) return entry;
                  const pinned = dockOrder < pinnedCount;
                  return {
                    ...entry,
                    dockOrder,
                    pinned,
                    pinOrder: pinned ? dockOrder : -1,
                  };
                }),
                signedIn: true,
                surface: initialSurface,
                edge,
                ...(edgeDisplays
                  ? { edgeDisplays }
                  : { edgeArea: { width: 1536, height: 816 } }),
                edgeSupported: true,
                theme,
                shortcut: "Alt+Space",
                shortcutReady: true,
              });
            }
            if (
              command === "launcher_edge_preview" &&
              args?.edge !== undefined
            ) {
              flags.edgePreview = JSON.stringify(args.edge);
              return Promise.resolve();
            }
            if (command === "launcher_shortcut" && args?.edge) {
              flags.edgeSaveAttempts = String(
                Number(flags.edgeSaveAttempts ?? 0) + 1,
              );
              if (document.documentElement.dataset.rejectEdgeSave === "true")
                return Promise.reject(new Error("保存启动方式失败。"));
              flags.edgeSaved = JSON.stringify(args.edge);
              if (args.edgeGeometry)
                flags.edgeGeometry = JSON.stringify(args.edgeGeometry);
              else delete flags.edgeGeometry;
              // 拖动后宿主保留最新位置，设置页仅覆盖用户明确修改的感应区字段。
              edge = {
                ...args.edge,
                side: edge.side,
                monitor: edge.monitor,
                position: edge.position,
                length: edge.length,
                ...args.edgeGeometry,
              };
              if (edge.monitor === "auto") edge.monitor = undefined;
              return Promise.resolve({
                edge,
                edgeDisplays,
                shortcut: "Alt+Space",
                shortcutReady: !edge.enabled,
              });
            }
            if (command === "launcher_hide") {
              if (args?.edgeExit !== undefined) {
                flags.finishedExit = String(args.edgeExit);
              } else {
                flags.hideCount = String(Number(flags.hideCount ?? 0) + 1);
              }
              return Promise.resolve();
            }
            if (
              command === "launcher_shortcut" &&
              args?.dockDrag !== undefined
            ) {
              flags.sorting = String(args.dockDrag);
              return Promise.resolve();
            }
            if (
              command === "launcher_order" &&
              args?.ids &&
              args.pinnedCount !== undefined
            ) {
              flags.orderAttempts = String(
                Number(flags.orderAttempts ?? 0) + 1,
              );
              if (flags.rejectOrder === "true")
                return Promise.reject(new Error("工具排序保存失败。"));
              order = [...args.ids];
              pinnedCount = args.pinnedCount;
              flags.savedOrder = JSON.stringify({ ids: order, pinnedCount });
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
    {
      initialSurface: surface,
      initialSide: side,
      extraEntries: extra,
      theme,
      showNames,
      grid,
      edgeDisplays,
    },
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
  // 视口改变会重建网格，先从不会被替换的输入框读取字号，再匹配重建后的标签。
  const labelSize = await page
    .locator("#query")
    .evaluate((element) => getComputedStyle(element).fontSize);
  const footer = page.locator("footer");
  await expect(page.locator("#pinned .item-label").first()).toHaveCSS(
    "font-size",
    labelSize,
  );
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
  await page.setViewportSize({ width: 246, height: 460 });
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

test("预热时不展示底板，唤出直接复用已排好的图标", async ({ page }) => {
  await openLauncher(page, "edge", "top", 5);
  const warmed = await page.evaluate(async () => {
    const refresh = Reflect.get(window, "__launcherRefresh") as (
      data: object,
    ) => void;
    const park = Reflect.get(window, "__launcherParkEdge") as () => void;
    const bridge = Reflect.get(window, "launcher") as {
      entries(): Promise<object>;
    };
    const payload = await bridge.entries();
    park();
    refresh({ ...payload, parked: true });
    const panel = document.getElementById("dock-items")!;
    const icon = panel.querySelector(".item-mark")!;
    const invisible =
      getComputedStyle(panel).opacity === "0" && !panel.getAnimations().length;
    const shells = [
      document.documentElement,
      document.body,
      document.getElementById("dock")!,
    ];
    const transparent = shells.every((el) => {
      const style = getComputedStyle(el);
      return (
        style.backgroundColor === "rgba(0, 0, 0, 0)" &&
        style.backgroundImage === "none"
      );
    });
    const loads = document.documentElement.dataset.loads;
    refresh(payload);
    return {
      invisible,
      transparent,
      firstFrame: getComputedStyle(panel).opacity,
      retained: icon === panel.querySelector(".item-mark"),
      sameLoad: document.documentElement.dataset.loads === loads,
    };
  });
  expect(warmed).toEqual({
    invisible: true,
    transparent: true,
    firstFrame: "1",
    retained: true,
    sameLoad: true,
  });
});

for (const side of ["left", "right", "top", "bottom"] as const) {
  test(`贴边栏从 ${side} 中点展开、轻微回弹并原路收束，全程不裁切`, async ({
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

    const { enter, exit } = await items.evaluate((element, side) => {
      const vertical = side === "left" || side === "right";
      const icons = element.querySelectorAll("#dock-scroll .item-mark");
      // 固定动画时钟，直接测透视投影后的轮廓和首屏两端图标。
      const sample = () => {
        const rect = element.getBoundingClientRect();
        const first = icons[0]!.getBoundingClientRect();
        const last = icons[11]!.getBoundingClientRect();
        const edge = {
          left: rect.left,
          right: innerWidth - rect.right,
          top: rect.top,
          bottom: innerHeight - rect.bottom,
        }[side];
        const center = vertical
          ? (rect.top + rect.bottom - innerHeight) / 2
          : (rect.left + rect.right - innerWidth) / 2;
        return {
          edge,
          center,
          length: vertical ? rect.height : rect.width,
          depth: vertical ? rect.width : rect.height,
          margin: Math.min(
            ...[rect, first, last].flatMap((box) => [
              box.left,
              box.top,
              innerWidth - box.right,
              innerHeight - box.bottom,
            ]),
          ),
          opacity: Number(getComputedStyle(element).opacity),
        };
      };
      const sweep = () => {
        const animation = element.getAnimations()[0]!;
        const duration = animation.effect?.getComputedTiming().activeDuration;
        if (typeof duration !== "number")
          throw new Error("贴边栏动画缺少毫秒时长");
        const frames = Array.from({ length: 21 }, (_, index) => {
          animation.currentTime = (duration * index) / 20;
          return sample();
        });
        return { duration, frames };
      };
      const enter = sweep();
      const motion = Reflect.get(window, "__launcherEdgeMotion") as (
        visible: boolean,
        sequence: number,
        duration: number,
      ) => void;
      motion(false, 1, 180);
      return { enter, exit: sweep() };
    }, side);
    const start = enter.frames[0]!;
    const rest = enter.frames.at(-1)!;
    const closed = exit.frames.at(-1)!;
    for (const frame of [start, closed]) {
      expect(frame.edge).toBeLessThanOrEqual(4);
      expect(Math.abs(frame.center)).toBeLessThan(1);
      for (const dimension of ["length", "depth"] as const) {
        const scale = frame[dimension] / rest[dimension];
        expect(scale).toBeGreaterThan(0.15);
        expect(scale).toBeLessThan(0.3);
      }
    }
    const frames = [...enter.frames, ...exit.frames];
    expect(
      Math.min(...frames.map((frame) => frame.margin)),
    ).toBeGreaterThanOrEqual(0);
    expect(enter.duration).toBeGreaterThanOrEqual(300);
    expect(enter.duration).toBeLessThanOrEqual(450);
    expect(start.opacity).toBe(1);
    expect(rest.opacity).toBe(1);
    // 先展开，再轻微越过静止尺寸并回落。退出时先收束，最后才淡出。
    const scales = enter.frames.map((frame) => frame.length / rest.length);
    const peak = Math.max(...scales);
    expect(scales[4]!).toBeGreaterThan(0.45);
    expect(scales[4]!).toBeLessThan(0.9);
    expect(peak).toBeGreaterThan(1.005);
    expect(peak).toBeLessThanOrEqual(1.04);
    expect(scales.indexOf(peak) / 20).toBeCloseTo(0.6, 1);
    expect(exit.duration).toBeLessThan(enter.duration);
    const midway = exit.frames[10]!;
    expect(midway.length).toBeLessThan(rest.length * 0.8);
    expect(midway.length).toBeGreaterThan(closed.length);
    expect(midway.opacity).toBe(1);
    expect(closed.opacity).toBe(0);
  });
}

test("减少动态效果时直接展示贴边工具栏并立即回报收起", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge");
  const items = page.locator("#dock-items");
  await expect(items).toHaveCSS("opacity", "1");
  await expect(items).toHaveCSS("transform", "none");
  const animations = await items.evaluate((element) => {
    const motion = Reflect.get(window, "__launcherEdgeMotion") as (
      visible: boolean,
      sequence: number,
      duration: number,
    ) => void;
    motion(false, 7, 180);
    return element.getAnimations().length;
  });
  expect(animations).toBe(0);
  await expect(page.locator("html")).toHaveAttribute("data-finished-exit", "7");
});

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
      const { x, y, width, height } = element.getBoundingClientRect();
      return {
        x,
        y,
        width,
        height,
        opacity: Number(getComputedStyle(element).opacity),
      };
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
      motion(false, index + 1, 180);
      seek(0);
      const atExit = sample();
      seek(fraction);
      const beforeResume = sample();
      motion(true);
      seek(0);
      const atResume = sample();
      seek(0.6);
      const peak = sample();
      seek(0.12);
      return { beforeExit, atExit, beforeResume, atResume, peak };
    });
  });
  for (const sample of samples) {
    for (const property of ["x", "y", "width", "height", "opacity"] as const) {
      expect(sample.atExit[property]).toBeCloseTo(
        sample.beforeExit[property],
        2,
      );
      expect(sample.atResume[property]).toBeCloseTo(
        sample.beforeResume[property],
        2,
      );
    }
    expect(sample.beforeResume.width).toBeLessThan(sample.atExit.width);
    expect(sample.peak.width).toBeGreaterThan(samples[0]!.beforeExit.width);
  }
  expect(samples[2]!.beforeResume.opacity).toBeLessThan(1);
  expect(samples[2]!.peak.width).toBeGreaterThan(samples[0]!.peak.width);
  await items.evaluate((element) => element.getAnimations()[0]?.finish());
  await expect(items).toHaveCSS("opacity", "1");
  await expect(page.locator("html")).not.toHaveAttribute("data-finished-exit");

  await page.evaluate(() => {
    const motion = Reflect.get(window, "__launcherEdgeMotion") as (
      visible: boolean,
      sequence: number,
      duration: number,
    ) => void;
    motion(false, 4, 180);
  });
  await expect(page.locator("html")).toHaveAttribute("data-finished-exit", "4");
  await expect(items).toHaveCSS("opacity", "0");
});

test("刚唤出尚未走完入场动画时鼠标立刻移开，直接从半途帧丝滑收起且无停顿", async ({
  page,
}) => {
  await openLauncher(page, "edge");
  const items = page.locator("#dock-items");
  const tool = page.getByRole("button", { name: "JSON 格式化", exact: true });
  await tool.hover();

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
    const midEnter = element.getBoundingClientRect().width;

    motion(false, 9, 180);
    const exitAnim = element.getAnimations()[0]!;
    exitAnim.pause();
    exitAnim.currentTime = 0;
    const exitStart = element.getBoundingClientRect().width;
    // 用实际进度检查前 15% 内即开始收束，避免等入场结束后才切换方向。
    const exitDur = exitAnim.effect!.getComputedTiming()
      .activeDuration as number;
    exitAnim.currentTime = exitDur * 0.15;
    const earlyRetract = element.getBoundingClientRect().width;
    exitAnim.play();
    return { midEnter, exitStart, earlyRetract };
  });

  expect(transition.exitStart).toBeCloseTo(transition.midEnter, 2);
  expect(transition.earlyRetract).toBeLessThan(transition.exitStart * 0.95);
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
  const opacity = page.locator("#dock-opacity");
  const root = page.locator("html");
  await expect(opacity).toBeHidden();
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  await expect(page.getByLabel("全局唤起快捷键")).toBeHidden();
  await expect(page.getByRole("slider")).toHaveCount(2);
  await expect(opacity).toBeVisible();
  await expect(opacity).toHaveValue("88");
  await expect(page.locator("#dock-preview-bar")).toBeVisible();
  await opacity.fill("47");
  await expect(page.locator("#dock-opacity-value")).toHaveText("47%");
  await expect(root).toHaveAttribute("data-edge-saved", /"opacity":47/);
  expect(JSON.parse((await root.getAttribute("data-edge-saved"))!)).toEqual({
    enabled: true,
    side: "right",
    length: 320,
    position: 50,
    opacity: 47,
    showNames: false,
  });
  await expect(root).not.toHaveAttribute("data-hide-count");

  await page.getByRole("radio", { name: /快捷键小窗/ }).check();
  await expect(page.getByLabel("全局唤起快捷键")).toBeVisible();
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  await expect(opacity).toHaveValue("47");
  await page.locator("#test-edge-now").click();
  await expect(root).toHaveAttribute("data-hide-count", "1");
});

test("名称开关默认关闭，切换即保存并更新预览，保存失败时两者一起回滚", async ({
  page,
}) => {
  await openLauncher(page, "center");
  await page.getByRole("button", { name: "启动器设置" }).click();
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  const root = page.locator("html");
  const toggle = page.getByRole("switch", { name: "显示工具名称" });
  const screen = page.locator("#dock-preview-screen");
  const name = screen.locator(".preview-tool-name").first();
  await expect(toggle).not.toBeChecked();
  await expect(screen).toHaveAttribute("data-show-names", "false");
  await expect(name).toHaveText("JSON 格式化");
  await expect(name).toBeHidden();
  await toggle.press("Space");
  await expect(root).toHaveAttribute("data-edge-saved", /"showNames":true/);
  await expect(toggle).toBeChecked();
  await expect(screen).toHaveAttribute("data-show-names", "true");
  await expect(name).toBeVisible();
  await root.evaluate((html) => {
    html.dataset.rejectEdgeSave = "true";
  });
  await toggle.press("Space");
  await expect(page.locator("#surface-status")).toContainText(
    "保存启动方式失败",
  );
  await expect(toggle).toBeChecked();
  await expect(screen).toHaveAttribute("data-show-names", "true");
  await expect(name).toBeVisible();
  await expect(root).not.toHaveAttribute("data-hide-count");
});

async function refreshEdge(
  page: Page,
  changes: Partial<EdgeGeometry> & { cueColor?: string },
) {
  await page.evaluate(async (changes) => {
    const bridge = Reflect.get(window, "launcher") as {
      entries(): Promise<{ edge: object }>;
    };
    const refresh = Reflect.get(window, "__launcherRefresh") as (
      data: object,
    ) => void;
    const payload = await bridge.entries();
    refresh({ ...payload, edge: { ...payload.edge, ...changes } });
  }, changes);
}

test("忽略旧颜色，调整感应长度只改变预览条，换边时感应方向和范围同步更新", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "center", "right", 14);
  await refreshEdge(page, { cueColor: "#abc123" });
  await page.getByRole("button", { name: "启动器设置" }).click();
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  const root = page.locator("html");
  const length = page.locator("#dock-length");
  const cue = page.locator("#dock-preview-screen .dock-preview-cue");
  const bar = page.locator("#dock-preview-bar");
  const preview = () =>
    bar.locator(".item-mark").evaluateAll((icons) =>
      icons.map((icon) => {
        const { x, y, width, height } = icon.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
  await expect(page.locator("#dock-color, [data-cue-color]")).toHaveCount(0);
  await expect(root).toHaveAttribute("data-edge-saved", /"enabled":true/);
  await expect(root).not.toHaveAttribute("data-edge-saved", /cueColor/);
  await expect(root).not.toHaveAttribute("data-edge-geometry");
  await expect(length).toHaveAttribute("min", "64");
  await expect(length).toHaveAttribute("max", "816");
  await expect(length).toHaveValue("320");
  await length.fill("128");
  await expect(root).toHaveAttribute("data-edge-geometry", '{"length":128}');
  await expect(cue).toBeVisible();
  const short = (await cue.boundingBox())!;
  expect(short.height).toBeGreaterThan(short.width);
  const icons = await preview();
  expect(icons.length).toBeGreaterThan(0);
  await length.fill("640");
  await expect(root).toHaveAttribute("data-edge-geometry", '{"length":640}');
  await expect
    .poll(async () => (await cue.boundingBox())!.height)
    .toBeGreaterThan(short.height);
  expect(await preview()).toEqual(icons);

  await page.locator('#dock-side button[data-side="top"]').click();
  await expect(root).toHaveAttribute("data-edge-geometry", /"side":"top"/);
  await expect(length).toHaveAttribute("max", "1536");
  await expect(length).toHaveValue("640");
  const top = (await cue.boundingBox())!;
  expect(top.width).toBeGreaterThan(top.height);
  await expect(page.locator("#dock-columns")).toHaveValue("4");
  await expect(page.locator("#dock-rows")).toHaveValue("3");
  await expect(root).not.toHaveAttribute("data-hide-count");
});

test("预览区沿当前边拖动，方向键每次微调 1%，只保存感应位置", async ({
  page,
}) => {
  await openLauncher(page, "center", "right", 6);
  await page.getByRole("button", { name: "启动器设置" }).click();
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  const root = page.locator("html");
  const screen = page.locator("#dock-preview-screen");
  const cue = screen.locator(".dock-preview-cue");
  const geometry = () =>
    root.evaluate(
      (html) =>
        JSON.parse(html.dataset.edgeGeometry ?? "{}") as Partial<EdgeGeometry>,
    );
  for (const [side, x, y, key, target] of [
    ["right", 0.6, 0.35, "ArrowDown", 35],
    ["top", 0.65, 0.4, "ArrowRight", 65],
  ] as const) {
    if (side === "top") {
      await page.locator('#dock-side button[data-side="top"]').click();
      await expect(root).toHaveAttribute("data-edge-geometry", /"side":"top"/);
    }
    await screen.scrollIntoViewIfNeeded();
    const rect = (await screen.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + x * rect.width, rect.y + y * rect.height, {
      steps: 5,
    });
    await page.mouse.up();
    await expect.poll(geometry).toEqual({ position: expect.any(Number) });
    const position = (await geometry()).position!;
    expect(Math.abs(position - target)).toBeLessThanOrEqual(1);
    await cue.press(key);
    await expect
      .poll(geometry)
      .toEqual({ position: expect.closeTo(position + 1) });
    await expect(page.locator("#dock-length")).toHaveValue("320");
  }
});

async function openDisplaySettings(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "center", "right", 6, "dark", false, undefined, [
    primary,
    portrait,
  ]);
  await page.getByRole("button", { name: "启动器设置" }).click();
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-edge-saved", /"enabled":true/);
  const map = page.locator("#dock-display-map");
  return {
    root,
    main: map.locator('button[data-monitor="A"]'),
    secondary: map.locator('button[data-monitor="B"]'),
    summary: page.locator("#dock-range-summary"),
    length: page.locator("#dock-length"),
    notify: (displays: EdgeDisplay[], changes: Partial<EdgeGeometry> = {}) =>
      page.evaluate(
        ({ displays, changes }) => {
          const update = Reflect.get(window, "__mockDisplaysChanged") as (
            screens: EdgeDisplay[],
            geometry: Partial<EdgeGeometry>,
          ) => void;
          update(displays, changes);
        },
        { displays, changes },
      ),
    preview: () =>
      root.evaluate(
        (html) =>
          JSON.parse(html.dataset.edgePreview ?? "null") as EdgeGeometry | null,
      ),
  };
}

test("双屏按物理位置排列，选屏保留方向和位置，范围按各自缩放扣除任务栏", async ({
  page,
}) => {
  const { root, main, secondary, summary, length } =
    await openDisplaySettings(page);
  await expect(main).toHaveAttribute("aria-pressed", "true");
  await expect(secondary).toHaveAttribute("aria-pressed", "false");
  const a = (await page
    .locator('.dock-display:has([data-monitor="A"])')
    .boundingBox())!;
  const b = (await page
    .locator('.dock-display:has([data-monitor="B"])')
    .boundingBox())!;
  expect(b.x).toBeLessThan(a.x);
  expect(b.y).toBeLessThan(a.y);
  expect(b.width).toBeLessThan(b.height);
  expect(b.height / a.height).toBeCloseTo(1920 / 1080, 1);
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("主屏 · 右侧");
  await expect(summary).toContainText("距顶部 248–568 px");
  await expect(length).toHaveAttribute("max", "816");

  await secondary.click();
  await expect(root).toHaveAttribute("data-edge-geometry", '{"monitor":"B"}');
  await expect(secondary).toHaveAttribute("aria-pressed", "true");
  await expect(main).toHaveAttribute("aria-pressed", "false");
  await expect(summary).toContainText("副屏 · 右侧");
  await expect(summary).toContainText("距顶部 464–784 px");
  await expect(length).toHaveAttribute("max", "1248");
  await page.locator('#dock-side button[data-side="top"]').click();
  await expect(root).toHaveAttribute("data-edge-geometry", '{"side":"top"}');
  await expect(summary).toContainText("副屏 · 顶部");
  await expect(summary).toContainText("距左侧 200–520 px");
  await expect(length).toHaveAttribute("max", "720");

  await main.click();
  await expect(root).toHaveAttribute(
    "data-edge-geometry",
    '{"monitor":"auto"}',
  );
  await expect(summary).toContainText("主屏 · 顶部");
  await expect(summary).toContainText("距左侧 608–928 px");
  await expect(length).toHaveAttribute("max", "1536");
  await page.locator("#dock-show-names").check();
  await expect(root).toHaveAttribute("data-edge-saved", /"showNames":true/);
  await expect(root).not.toHaveAttribute("data-edge-saved", /"monitor"/);
  await expect(root).not.toHaveAttribute("data-edge-geometry");
});

test("原生拖动同步到预览，副屏断开时临时回退，重连后恢复且不回写偏好", async ({
  page,
}) => {
  await page.clock.install();
  const { root, main, secondary, summary, notify } =
    await openDisplaySettings(page);
  const attempts = (await root.getAttribute("data-edge-save-attempts"))!;
  const note = page.locator("#dock-display-note");
  await notify([primary, portrait], {
    monitor: "B",
    side: "top",
    position: 25,
    length: 180,
  });
  await expect(secondary).toHaveAttribute("aria-pressed", "true");
  await expect(summary).toContainText("副屏 · 顶部");
  await expect(summary).toContainText("距左侧 90–270 px");

  await notify([primary]);
  await expect(note).toBeVisible();
  await expect(note).toContainText("已断开");
  await expect(main).toHaveAttribute("aria-pressed", "true");
  await expect(summary).toContainText("主屏 · 顶部");
  await expect(summary).toContainText("距左侧 294–474 px");
  await page.clock.runFor(250);
  await expect(root).toHaveAttribute("data-edge-save-attempts", attempts);
  await notify([portrait, primary]);
  await expect(note).toBeHidden();
  await expect(secondary).toHaveAttribute("aria-pressed", "true");
  await expect(summary).toContainText("距左侧 90–270 px");
  await page.clock.runFor(250);
  await expect(root).toHaveAttribute("data-edge-save-attempts", attempts);
});

test("跨屏拖动时实时高亮副屏，松手保存位置，返回搜索后清除高亮", async ({
  page,
}) => {
  await page.clock.install();
  const { root, secondary, preview } = await openDisplaySettings(page);
  const attempts = Number(await root.getAttribute("data-edge-save-attempts"));
  await page.locator("#dock-display-map").scrollIntoViewIfNeeded();
  const start = (await page.locator("#dock-preview-screen").boundingBox())!;
  const end = (await page
    .locator('.dock-display:has([data-monitor="B"])')
    .boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  // 拖至副屏工作区距顶部 35% 处，按屏幕全高计算会偏近 1%。
  await page.mouse.move(
    end.x + end.width / 2,
    end.y + end.height * (1872 / 1920) * 0.35,
    { steps: 5 },
  );
  // 按住并停顿超过普通控件 120ms 的保存间隔，此时应只有临时高亮。
  await page.clock.runFor(250);
  const highlighted = await preview();
  expect(highlighted).toMatchObject({
    enabled: true,
    monitor: "B",
    side: "right",
    position: expect.closeTo(35, 0),
    length: 320,
    opacity: 88,
    showNames: false,
  });
  await expect(root).toHaveAttribute(
    "data-edge-save-attempts",
    String(attempts),
  );
  await page.mouse.up();
  await page.clock.runFor(250);
  await expect(secondary).toHaveAttribute("aria-pressed", "true");
  await expect(root).toHaveAttribute(
    "data-edge-save-attempts",
    String(attempts + 1),
  );
  expect(JSON.parse((await root.getAttribute("data-edge-geometry"))!)).toEqual({
    monitor: "B",
    position: highlighted!.position,
  });
  await page.getByRole("button", { name: "返回" }).click();
  await page.clock.runFor(250);
  await expect(root).toHaveAttribute("data-edge-preview", "null");
});

test("选屏保存失败时，目标、预览范围和真实屏幕高亮均回滚", async ({ page }) => {
  const { root, main, secondary, summary, preview, length } =
    await openDisplaySettings(page);
  await secondary.click();
  await expect.poll(preview).toMatchObject({ monitor: "B" });
  await root.evaluate((html) => {
    html.dataset.rejectEdgeSave = "true";
  });
  await main.click();
  await expect(page.locator("#surface-status")).toContainText(
    "保存启动方式失败",
  );
  await expect(secondary).toHaveAttribute("aria-pressed", "true");
  await expect(main).toHaveAttribute("aria-pressed", "false");
  await expect(summary).toContainText("副屏 · 右侧");
  await expect(summary).toContainText("距顶部 464–784 px");
  await expect(length).toHaveAttribute("max", "1248");
  await expect
    .poll(preview)
    .toMatchObject({ monitor: "B", side: "right", position: 50 });
});

test("保存自选行列，换边保持设置，恢复自动后跟随边缘方向排版", async ({
  page,
}) => {
  await openLauncher(page, "center", "right", 14);
  const root = page.locator("html");
  const settings = page.getByRole("button", { name: "启动器设置" });
  await settings.click();
  await page.getByRole("radio", { name: /贴边工具栏/ }).check();
  const columns = page.locator("#dock-columns");
  const rows = page.locator("#dock-rows");
  await expect(columns).toHaveValue("3");
  await expect(rows).toHaveValue("4");
  for (const input of [columns, rows]) {
    await expect(input).toHaveAttribute("min", "1");
    await expect(input).toHaveAttribute("max", "8");
    await input.fill("2");
    await input.press("Tab");
  }
  await expect(root).toHaveAttribute("data-edge-saved", /"columns":2/);
  await expect(root).toHaveAttribute("data-edge-saved", /"rows":2/);
  await expect(root).not.toHaveAttribute("data-edge-geometry");
  await expect(page.locator("#dock-preview-bar .item-mark")).toHaveCount(4);
  await page.locator('#dock-side button[data-side="top"]').click();
  await expect(root).toHaveAttribute("data-edge-geometry", /"side":"top"/);
  await expect(columns).toHaveValue("2");
  await expect(rows).toHaveValue("2");

  await page.getByRole("button", { name: "返回" }).click();
  await refreshEdge(page, {});
  await settings.click();
  await expect(columns).toHaveValue("2");
  await expect(rows).toHaveValue("2");
  await page.getByRole("button", { name: "增加列数" }).click();
  await expect(root).toHaveAttribute("data-edge-saved", /"columns":3/);
  await expect(root).not.toHaveAttribute("data-edge-geometry");
  await page.locator("#dock-grid-reset").click();
  await expect(root).not.toHaveAttribute("data-edge-saved", /"columns"|"rows"/);
  await expect(columns).toHaveValue("4");
  await expect(rows).toHaveValue("3");
  await page.locator('#dock-side button[data-side="left"]').click();
  await expect(columns).toHaveValue("3");
  await expect(rows).toHaveValue("4");
  await expect(root).not.toHaveAttribute("data-hide-count");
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
  await expect(page.locator("#surface-status")).toContainText("已自动保存");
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
  await expect(page.locator("#dock-opacity")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.locator("#dock-side button:focus")).toHaveCount(1);
  await page.locator("#dock-opacity").focus();
  await page.keyboard.press("Tab");
  const toggle = page.getByRole("switch", { name: "显示工具名称" });
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  await page.locator("#dock-rows").press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(page.locator("html")).toHaveAttribute(
    "data-edge-saved",
    /"rows":3/,
  );
  await expect(page.locator("#dock-grid-reset")).toBeVisible();
  const settings = page.getByRole("region", { name: "启动器设置" });
  expect(
    await settings.evaluate((view) => view.scrollWidth - view.clientWidth),
  ).toBe(0);
  await expect(page.locator("#surface-status")).toContainText("已自动保存");
  await page.getByRole("button", { name: "返回" }).click();
  await expect(page.getByRole("textbox", { name: "搜索功能" })).toBeFocused();
});

const tileSelector = "#dock-scroll .dock-tile";
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const tileIds = (page: Page) =>
  page
    .locator(tileSelector)
    .evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("data-id")!));
const pinnedIds = (page: Page) =>
  page
    .locator(tileSelector + '[data-pinned="true"]')
    .evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("data-id")));

async function expectSavedLayout(
  page: Page,
  ids: string[],
  pinnedCount: number,
) {
  const root = page.locator("html");
  await expect(root).toHaveAttribute(
    "data-saved-order",
    JSON.stringify({ ids, pinnedCount }),
  );
  // 每次重开都把原始顺序的目录交回页面，确认渲染使用已存的顺序及置顶标记。
  const loads = Number(await root.getAttribute("data-loads"));
  await page.evaluate(() => {
    (Reflect.get(window, "__launcherParkEdge") as () => void)();
    (Reflect.get(window, "__launcherRefresh") as () => void)();
  });
  await expect(root).toHaveAttribute("data-loads", String(loads + 1));
  await expect.poll(() => tileIds(page)).toEqual(ids);
  await expect.poll(() => pinnedIds(page)).toEqual(ids.slice(0, pinnedCount));
  await expect(root).not.toHaveAttribute("data-last-entry");
}

async function dragTo(page: Page, source: string, target: string) {
  await button(page, source).hover();
  const dest = await button(page, target).boundingBox();
  if (!dest) throw new Error("拖动目标不可见");
  await page.mouse.down();
  await page.mouse.move(dest.x + dest.width / 2, dest.y + dest.height / 2, {
    steps: 5,
  });
  await expect(page.locator("#dock")).toHaveAttribute("data-sorting", "true");
  await expect(page.locator("html")).toHaveAttribute("data-sorting", "true");
  await expect(page.locator("#dock-hint")).toHaveText("");
}

async function expectGrid(
  page: Page,
  columns: number,
  rows: number,
  overflowY = false,
) {
  await expect
    .poll(() =>
      page.locator("#dock-scroll").evaluate((grid) => {
        const tiles = [...grid.querySelectorAll<HTMLElement>(".dock-tile")];
        const visible = tiles.filter(
          (tile) => tile.offsetTop + tile.offsetHeight <= grid.clientHeight,
        );
        return {
          columns: new Set(tiles.map((tile) => tile.offsetLeft)).size,
          rows: new Set(visible.map((tile) => tile.offsetTop)).size,
          overflowX: grid.scrollWidth - grid.clientWidth,
          overflowY: grid.scrollHeight > grid.clientHeight,
          scrollLeft: grid.scrollLeft,
          scrollTop: grid.scrollTop,
        };
      }),
    )
    .toEqual({
      columns,
      rows,
      overflowX: 0,
      overflowY,
      scrollLeft: 0,
      scrollTop: 0,
    });
}

test("从顶部拖到右侧时同一面板复用七个工具，横向两行改为纵向三行", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "top", 5);
  const dock = page.locator("#dock");
  await expect(dock).toHaveAttribute("data-side", "top");
  await expect(page.locator(tileSelector)).toHaveCount(7);
  await expectGrid(page, 4, 2);
  const buttons = await page.evaluateHandle(() => [
    ...document.querySelectorAll("#dock-scroll .dock-button"),
  ]);

  // 宿主调整窗口尺寸后直接推送新方向，不收起面板也不重新加载页面。
  await page.setViewportSize(edgeViewport("right", 7, false));
  await refreshEdge(page, { side: "right" });
  await expect(dock).toHaveAttribute("data-side", "right");
  await expectGrid(page, 3, 3);
  expect(
    await page.evaluate((original) => {
      const current = document.querySelectorAll("#dock-scroll .dock-button");
      return (
        current.length === 7 &&
        original.every((button, index) => button === current[index])
      );
    }, buttons),
  ).toBe(true);
  await buttons.dispose();
  await expect(button(page, "个人工具 5")).toBeInViewport({ ratio: 1 });
});

for (const side of ["left", "right", "top", "bottom"] as const) {
  const vertical = side === "left" || side === "right";
  const columns = vertical ? 3 : 4;
  const rows = vertical ? 4 : 3;
  test(`贴边栏在 ${side} 默认展示 ${columns} 列 ${rows} 行，搜索、设置和打开入口可用`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openLauncher(page, "edge", side, 10);
    await expect(page.locator("#dock")).toHaveAttribute("data-side", side);
    const tiles = page.locator(tileSelector);
    await expect(tiles).toHaveCount(12);
    await expectGrid(page, columns, rows);
    await expect(tiles.last()).toBeInViewport({ ratio: 1 });
    await expect(button(page, "搜索全部功能")).toBeInViewport({ ratio: 1 });
    const root = page.locator("html");
    await button(page, "启动器设置").click();
    await expect(root).toHaveAttribute("data-show-center", "settings");
    await button(page, "搜索全部功能").click();
    await expect(root).toHaveAttribute("data-show-center", "search");
    const workflow = button(page, "AAW 工作流");
    await workflow.hover();
    await expect(workflow.locator(".item-mark")).toHaveCSS("transform", "none");
    expect(
      await page
        .locator("#dock-items")
        .evaluate((items) => items.getAnimations().length),
    ).toBe(0);
    await workflow.click();
    await expect(root).toHaveAttribute("data-last-entry", "builtin:aaw");
    await expect(root).not.toHaveAttribute("data-order-attempts");
  });
}

// 复用宿主为少量工具分配的窗口尺寸，四边都保持一行。
for (const [side, count, showNames, grid] of [
  ["left", 2, false, undefined],
  ["right", 3, true, undefined],
  ["top", 3, false, undefined],
  ["bottom", 2, true, undefined],
  ["left", 3, true, { columns: 5, rows: 2 }],
] as const) {
  test(`${side} 侧${grid ? "自选 5 列 2 行" : "自动布局"}，${count} 个工具单行居中，名称、拖动和点击可用`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openLauncher(page, "edge", side, count - 2, "dark", showNames, grid);
    await expectGrid(page, count, 1);
    const width = count === 2 ? 200 : 246;
    const icons = page.locator(tileSelector + " .item-mark");
    await expect(icons).toHaveCount(count);
    await expect(icons.last()).toBeInViewport({ ratio: 1 });
    const centers = await icons.evaluateAll((marks) =>
      marks.map((mark) => {
        const rect = mark.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }),
    );
    const first = centers[0]!;
    const last = centers[count - 1]!;
    expect(last.x).toBeGreaterThan(first.x);
    expect(Math.abs(first.x + last.x - width)).toBeLessThanOrEqual(1);
    for (const [index, center] of centers.entries()) {
      expect(Math.abs(center.y - first.y)).toBeLessThanOrEqual(1);
      const expectedX = first.x + (index * (last.x - first.x)) / (count - 1);
      expect(Math.abs(center.x - expectedX)).toBeLessThanOrEqual(1);
    }
    const json = button(page, "JSON 格式化");
    await json.hover();
    const name = showNames
      ? json.locator(".dock-name")
      : page.locator("#dock-hint");
    await expect(name).toHaveText("JSON 格式化");
    await expect(name).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        page
          .locator("#dock-items, #dock-scroll")
          .evaluateAll((nodes) =>
            nodes.every(
              (node) =>
                node.scrollWidth <= node.clientWidth &&
                node.scrollHeight <= node.clientHeight,
            ),
          ),
      )
      .toBe(true);

    await dragTo(page, "AAW 工作流", "JSON 格式化");
    await page.mouse.up();
    await expect
      .poll(async () => (await tileIds(page)).slice(0, 2))
      .toEqual(["builtin:aaw", "personal:json"]);
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-order-attempts", "1");
    await expect(root).not.toHaveAttribute("data-last-entry");
    await json.click();
    await expect(root).toHaveAttribute("data-last-entry", "personal:json");
  });
}

test("默认保留图标，悬停或键盘聚焦显示工具全名，不挤动网格", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "left", 10);
  const json = button(page, "JSON 格式化");
  const hint = page.locator("#dock-hint");
  const title = page.locator(".dock-title");
  await expect(title).toBeVisible();
  await expect(title).toContainText("工具中心");
  const titleFont = await title.evaluate((el) => getComputedStyle(el).font);
  await expect(page.locator("#dock")).toHaveAttribute(
    "data-show-names",
    "false",
  );
  await expect(json.locator(".dock-name")).toHaveText("JSON 格式化");
  await expect(json.locator(".dock-name")).toBeHidden();
  await expect(json.locator(".item-glyph")).toHaveText("J");
  await expect(json.locator(".item-glyph")).toBeVisible();
  await expect(
    button(page, "AAW 工作流").locator(".item-mark svg"),
  ).toBeVisible();
  const anchor = await json.boundingBox();
  await json.hover();
  await expect(hint).toHaveText("JSON 格式化");
  await expect(hint).toBeVisible();
  await expect(hint).toHaveCSS("font", titleFont);
  await button(page, "搜索全部功能").hover();
  await expect(hint).toHaveText("");
  await expect(title).toBeVisible();
  await json.focus();
  await expect(hint).toHaveText("JSON 格式化");
  await json.press("ArrowRight");
  await expect(button(page, "AAW 工作流")).toBeFocused();
  await expect(hint).toHaveText("AAW 工作流");
  expect(await json.boundingBox()).toEqual(anchor);
});

test("名称开启后最窄贴边网格内单行展示标签，图标和拖动仍可用", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "top", 4, "warm", true);
  await page.setViewportSize({ width: 216, height: 308 });
  await expect(page.locator("#dock")).toHaveAttribute(
    "data-show-names",
    "true",
  );
  const json = button(page, "JSON 格式化");
  const label = json.locator(".dock-name");
  await expect(label).toBeVisible();
  await expect(label).toHaveCSS("white-space", "nowrap");
  await expect(label).toBeInViewport({ ratio: 1 });
  await expect(json.locator(".item-glyph")).toBeVisible();
  expect(
    await page
      .locator("#dock-scroll")
      .evaluate((list) => list.scrollWidth - list.clientWidth),
  ).toBe(0);
  await dragTo(page, "个人工具 1", "AAW 工作流");
  await page.mouse.up();
  await expect(page.locator("html")).toHaveAttribute(
    "data-order-attempts",
    "1",
  );
  await expect(button(page, "个人工具 1").locator(".dock-name")).toBeVisible();
});

test("窄屏自动减列且无横向滚动，加宽后最多恢复到当前布局列数", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "top", 24);
  const columns = () =>
    page.locator("#dock-scroll").evaluate((list) => {
      const tiles = [...list.querySelectorAll<HTMLElement>(".dock-tile")];
      return tiles.filter((tile) => tile.offsetTop === tiles[0]?.offsetTop)
        .length;
    });
  await expect.poll(columns).toBe(4);
  for (const width of [216, 560, 320]) {
    await page.setViewportSize({ width, height: 268 });
    if (width === 216) await expect.poll(columns).toBeLessThan(4);
    else await expect.poll(columns).toBe(4);
    expect(
      await page
        .locator("#dock-scroll")
        .evaluate((list) => list.scrollWidth - list.clientWidth),
    ).toBe(0);
    await expect(button(page, "启动器设置")).toBeInViewport({ ratio: 1 });
    await expect(button(page, "个人工具 1")).toBeInViewport({ ratio: 1 });
  }
});

for (const [columns, showNames] of [
  [2, false],
  [5, true],
] as const) {
  test(`自选 ${columns} 列 2 行，换边及改变感应长度后仍按原布局纵向滚动`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openLauncher(page, "edge", "top", 100, "dark", showNames, {
      columns,
      rows: 2,
    });
    const scroll = page.locator("#dock-scroll");
    const tiles = page.locator(tileSelector);
    const search = button(page, "搜索全部功能");
    const anchor = await search.boundingBox();
    const checkLayout = async () => {
      await expectGrid(page, columns, 2, true);
      await expect(tiles.nth(columns * 2 - 1)).toBeInViewport({ ratio: 1 });
      await expect(tiles.nth(columns * 2)).not.toBeInViewport({ ratio: 0.5 });
    };
    await checkLayout();
    await refreshEdge(page, { side: "right", length: 64 });
    await expect(page.locator("#dock")).toHaveAttribute("data-side", "right");
    await checkLayout();
    await scroll.hover();
    await page.mouse.wheel(0, 10000);
    await expect(tiles.last()).toBeInViewport({ ratio: 1 });
    await expect(tiles.first()).not.toBeInViewport();
    expect(await scroll.evaluate((grid) => grid.scrollLeft)).toBe(0);
    expect(await search.boundingBox()).toEqual(anchor);
  });
}

for (const side of ["right", "bottom"] as const) {
  test(`在 ${side} 滚动浏览三百个工具，首尾定位不影响顶栏`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openLauncher(page, "edge", side, 300);
    const scroll = page.locator("#dock-scroll");
    const first = button(page, "JSON 格式化");
    const last = button(page, "个人工具 300");
    const search = button(page, "搜索全部功能");
    const anchor = await search.boundingBox();
    await expect(
      page.getByRole("button", { name: /上一页工具|下一页工具/ }),
    ).toHaveCount(0);
    await expect(first).toBeInViewport({ ratio: 1 });
    await expect(last).not.toBeInViewport();
    await scroll.hover();
    await page.mouse.wheel(0, 20000);
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(first).not.toBeInViewport();
    expect(await scroll.evaluate((list) => list.scrollLeft)).toBe(0);
    expect(await search.boundingBox()).toEqual(anchor);
    await last.press("Home");
    await expect(first).toBeFocused();
    await expect(first).toBeInViewport({ ratio: 1 });
    await first.press("End");
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await search.boundingBox()).toEqual(anchor);
    await last.click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-last-entry",
      "personal:tool-299",
    );
    await page.evaluate(() => {
      (Reflect.get(window, "__launcherParkEdge") as () => void)();
      (Reflect.get(window, "__launcherRefresh") as () => void)();
    });
    await expect(first).toBeInViewport({ ratio: 1 });
    await expect(last).not.toBeInViewport();
  });
}

test("星标可置顶和取消置顶，重开后保留工具顺序与分界", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "right", 3);
  const original = await tileIds(page);
  const tool = "个人工具 3";
  await button(page, tool).hover();
  await button(page, "置顶 " + tool).click();
  await expectSavedLayout(
    page,
    ["personal:tool-2", ...original.slice(0, -1)],
    3,
  );
  await button(page, tool).hover();
  await button(page, "取消置顶 " + tool).click();
  await expectSavedLayout(
    page,
    [
      "personal:json",
      "builtin:aaw",
      "personal:tool-2",
      "personal:tool-0",
      "personal:tool-1",
    ],
    2,
  );
});

test("拖动中相邻图标平滑让位，松手只保存一次，跨行移入与移出置顶区", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const animate = Reflect.get<typeof Element.prototype, "animate">(
      Element.prototype,
      "animate",
    );
    Element.prototype.animate = function (frames, options) {
      if (this.classList.contains("dock-tile")) {
        const flags = document.documentElement.dataset;
        flags.tileAnimations = String(Number(flags.tileAnimations ?? 0) + 1);
      }
      return animate.call(this, frames, options);
    };
  });
  await openLauncher(page, "edge", "right", 4);
  const root = page.locator("html");
  await dragTo(page, "个人工具 4", "AAW 工作流");
  await expect(root).toHaveAttribute("data-tile-animations", /^[1-9]/);
  await expect(root).not.toHaveAttribute("data-order-attempts");
  await page.mouse.up();
  await expect(root).toHaveAttribute("data-sorting", "false");
  await expect(root).toHaveAttribute("data-order-attempts", "1");
  await expectSavedLayout(
    page,
    [
      "personal:json",
      "personal:tool-3",
      "builtin:aaw",
      "personal:tool-0",
      "personal:tool-1",
      "personal:tool-2",
    ],
    3,
  );
  await dragTo(page, "个人工具 4", "个人工具 2");
  await page.mouse.up();
  await expect(root).toHaveAttribute("data-order-attempts", "2");
  await expectSavedLayout(
    page,
    [
      "personal:json",
      "builtin:aaw",
      "personal:tool-0",
      "personal:tool-1",
      "personal:tool-3",
      "personal:tool-2",
    ],
    2,
  );
});

test("点击时轻微抖动仍打开工具，不误触拖动或保存", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "left", 3);
  const rect = (await button(page, "个人工具 1").boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 2, y + 2);
  await page.mouse.up();
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-last-entry", "personal:tool-0");
  await expect(root).not.toHaveAttribute("data-order-attempts");
  await expect(root).not.toHaveAttribute("data-sorting");
});

test("Esc 取消拖动恢复顺序，不打开工具或关闭面板，随后可以键盘排序", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "bottom", 3);
  const root = page.locator("html");
  const original = await tileIds(page);
  await dragTo(page, "个人工具 3", "JSON 格式化");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(root).toHaveAttribute("data-sorting", "false");
  await expect(page.locator("#dock")).not.toHaveAttribute(
    "data-sorting",
    "true",
  );
  expect(await tileIds(page)).toEqual(original);
  await expect(root).not.toHaveAttribute("data-order-attempts");
  await expect(root).not.toHaveAttribute("data-hide-count");
  await expect(root).not.toHaveAttribute("data-last-entry");

  const first = button(page, "个人工具 1");
  await first.press("Control+ArrowRight");
  await expect(first).toBeFocused();
  await expectSavedLayout(
    page,
    [
      "personal:json",
      "builtin:aaw",
      "personal:tool-1",
      "personal:tool-0",
      "personal:tool-2",
    ],
    2,
  );
});

test("拖到网格底部自动滚动，取消后停止滚动且不保存", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "right", 100);
  const scroll = page.locator("#dock-scroll");
  const rect = (await scroll.boundingBox())!;
  await button(page, "个人工具 1").hover();
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height - 3, {
    steps: 4,
  });
  await expect
    .poll(() => scroll.evaluate((list) => list.scrollTop))
    .toBeGreaterThan(120);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator("html")).toHaveAttribute("data-sorting", "false");
  const delta = await scroll.evaluate(async (list) => {
    const initial = list.scrollTop;
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    return list.scrollTop - initial;
  });
  expect(delta).toBe(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-order-attempts");
});

test("拖动保存失败时回滚位置和置顶状态，重试可正常保存", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openLauncher(page, "edge", "right", 2);
  const root = page.locator("html");
  const original = await tileIds(page);
  const pinned = await pinnedIds(page);
  await root.evaluate((html) => {
    html.dataset.rejectOrder = "true";
  });
  await dragTo(page, "个人工具 2", "JSON 格式化");
  await page.mouse.up();
  await expect(page.locator("#dock-caption")).toContainText("工具排序保存失败");
  await expect(root).toHaveAttribute("data-sorting", "false");
  expect(await tileIds(page)).toEqual(original);
  expect(await pinnedIds(page)).toEqual(pinned);
  await expect(root).not.toHaveAttribute("data-saved-order");
  await root.evaluate((html) => delete html.dataset.rejectOrder);
  await dragTo(page, "个人工具 2", "个人工具 1");
  await page.mouse.up();
  await expectSavedLayout(
    page,
    ["personal:json", "builtin:aaw", "personal:tool-1", "personal:tool-0"],
    2,
  );
});

test("拖住预览亮条靠下的一端，按下不跳位，移动多少就跟随多少", async ({
  page,
}) => {
  const { root, preview } = await openDisplaySettings(page);
  const cue = page.locator(".dock-preview-cue");
  const original = (await cue.boundingBox())!;
  await expect.poll(preview).toMatchObject({ position: 50 });
  const x = original.x + original.width / 2;
  const y = original.y + original.height * 0.8;
  await page.mouse.move(x, y);
  await page.mouse.down();
  expect((await cue.boundingBox())!.y).toBe(original.y);
  await page.mouse.move(x, y + 10, { steps: 3 });
  expect(Math.abs((await cue.boundingBox())!.y - original.y - 10)).toBeLessThan(
    1,
  );
  await expect(root).not.toHaveAttribute("data-edge-geometry");
  await page.mouse.up();
  await expect(root).toHaveAttribute("data-edge-geometry", /"position":/);
});

test("负坐标副屏的任务栏在上方时，范围从屏幕顶端起算，预览宽高按工作区裁剪", async ({
  page,
}) => {
  const { summary, secondary, length, notify } =
    await openDisplaySettings(page);
  await notify([primary, { ...portrait, workY: portrait.y + 48 }], {
    monitor: "B",
    side: "left",
    position: 0,
    length: 160,
  });
  await expect(summary).toContainText("距顶部 32–192 px");
  await expect(length).toHaveAttribute("max", "1248");
  const frame = (await secondary.locator("..").boundingBox())!;
  const work = (await page.locator("#dock-preview-screen").boundingBox())!;
  expect((work.y - frame.y) / frame.height).toBeCloseTo(48 / 1920, 3);
  expect(work.height / frame.height).toBeCloseTo(1872 / 1920, 3);
  await length.fill("1248");
  await expect(summary).toContainText("距顶部 32–1280 px");
});
