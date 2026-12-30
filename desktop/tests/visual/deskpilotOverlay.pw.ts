import { expect, test, type Page } from "@playwright/test";

type InvokeCall = {
  command: string;
  args: { sessionId?: string };
};

async function mockTauri(page: Page, options?: { holdTakeover?: boolean }) {
  await page.addInitScript((holdTakeover) => {
    const calls: InvokeCall[] = [];
    let releaseTakeover: (() => void) | undefined;
    Object.assign(window, {
      __overlayCalls: calls,
      __releaseTakeover: () => releaseTakeover?.(),
      __TAURI__: {
        core: {
          invoke: async (command: string, args: { sessionId?: string }) => {
            calls.push({ command, args });
            if (command === "deskpilot_cursor_position") return [160, 90];
            if (
              (command === "deskpilot_takeover" ||
                command === "deskpilot_takeover_active") &&
              holdTakeover
            ) {
              await new Promise<void>((resolve) => {
                releaseTakeover = resolve;
              });
            }
            return undefined;
          },
        },
      },
    });
  }, options?.holdTakeover ?? false);
}

async function calls(page: Page) {
  return page.evaluate(
    () =>
      (
        window as typeof window & {
          __overlayCalls: InvokeCall[];
        }
      ).__overlayCalls,
  );
}

for (const width of [360, 760]) {
  test(`DP-O-07：${width}px 提示文案和按钮完整可见`, async ({ page }) => {
    await page.setViewportSize({ width, height: 64 });
    await mockTauri(page);
    await page.goto(
      "/deskpilot-overlay.html?session=session-a&paused=false&x=0&y=0&part=banner",
    );

    const layout = await page.evaluate(() => {
      const banner = document.querySelector("#banner")!;
      const message = document.querySelector("#message")!;
      const button = document.querySelector("#takeover")!;
      const bannerRect = banner.getBoundingClientRect();
      const messageRect = message.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      return {
        viewport: { width: innerWidth, height: innerHeight },
        banner: {
          top: bannerRect.top,
          right: bannerRect.right,
          bottom: bannerRect.bottom,
          left: bannerRect.left,
        },
        message: {
          top: messageRect.top,
          right: messageRect.right,
          bottom: messageRect.bottom,
          left: messageRect.left,
          clientWidth: message.clientWidth,
          clientHeight: message.clientHeight,
          scrollWidth: message.scrollWidth,
          scrollHeight: message.scrollHeight,
        },
        button: {
          top: buttonRect.top,
          right: buttonRect.right,
          bottom: buttonRect.bottom,
          left: buttonRect.left,
        },
      };
    });

    expect(layout.message.scrollWidth).toBeLessThanOrEqual(
      layout.message.clientWidth + 1,
    );
    expect(layout.message.scrollHeight).toBeLessThanOrEqual(
      layout.message.clientHeight + 1,
    );
    expect(layout.banner.left).toBeGreaterThanOrEqual(0);
    expect(layout.banner.top).toBeGreaterThanOrEqual(0);
    expect(layout.banner.right).toBeLessThanOrEqual(layout.viewport.width);
    expect(layout.banner.bottom).toBeLessThanOrEqual(layout.viewport.height);
    expect(layout.button.left).toBeGreaterThanOrEqual(0);
    expect(layout.button.right).toBeLessThanOrEqual(layout.viewport.width);
    expect(layout.button.bottom).toBeLessThanOrEqual(layout.viewport.height);
    const overlaps = !(
      layout.message.right <= layout.button.left ||
      layout.button.right <= layout.message.left ||
      layout.message.bottom <= layout.button.top ||
      layout.button.bottom <= layout.message.top
    );
    expect(overlaps).toBe(false);
  });
}

test("DP-O-08：箭头光晕以箭头尖端跟随真实坐标", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await mockTauri(page);
  await page.goto(
    "/deskpilot-overlay.html?session=session-a&paused=false&x=100&y=-50&part=frame",
  );

  const cursor = page.locator("#cursor");
  await expect
    .poll(() => cursor.evaluate((element) => element.style.left))
    .toBe("56px");
  await expect
    .poll(() => cursor.evaluate((element) => element.style.top))
    .toBe("138px");
  const arrow = cursor.locator("#cursor-main");
  await expect(arrow).toHaveCount(1);
  await expect(cursor.locator("#cursor-glow-path")).toHaveCount(1);
  await expect(cursor.locator("circle")).toHaveCount(0);
  await expect(cursor.locator("feGaussianBlur")).toHaveAttribute(
    "stdDeviation",
    "2.2",
  );
  await expect(cursor.locator("#cursor-glow-path")).toHaveAttribute(
    "opacity",
    "0.32",
  );
  await expect(arrow).toHaveCSS("filter", "none");
  await expect(cursor).toHaveCSS("filter", "none");
});

test("DP-O-09：处理中的接管按钮禁止重复提交", async ({ page }) => {
  await mockTauri(page, { holdTakeover: true });
  await page.goto(
    "/deskpilot-overlay.html?session=session-a&paused=false&x=0&y=0&part=banner",
  );

  await page.locator("#takeover").dblclick();

  const takeoverCalls = (await calls(page)).filter(
    (call) => call.command === "deskpilot_takeover",
  );
  expect.soft(takeoverCalls).toHaveLength(1);
  await expect.soft(page.locator("#takeover")).toBeDisabled();
  expect(takeoverCalls[0]?.args).toEqual({ sessionId: "session-a" });
  await page.evaluate(() =>
    (
      window as typeof window & {
        __releaseTakeover: () => void;
      }
    ).__releaseTakeover(),
  );
});

test("DP-O-09：页面 Escape 与按钮使用同一接管入口", async ({ page }) => {
  await mockTauri(page);
  await page.goto(
    "/deskpilot-overlay.html?session=session-a&paused=false&x=0&y=0&part=banner",
  );

  await page.keyboard.press("Escape");

  await expect
    .poll(
      async () =>
        (await calls(page)).filter(
          (call) => call.command === "deskpilot_takeover",
        ).length,
    )
    .toBe(1);
  const takeoverCalls = (await calls(page)).filter(
    (call) => call.command === "deskpilot_takeover",
  );
  expect(takeoverCalls).toHaveLength(1);
  expect(takeoverCalls[0]?.args).toEqual({ sessionId: "session-a" });
});

for (const mode of ["structured", "physical"] as const) {
  test(`TC-127-V01：${mode} 的蓝色渐变与替代光标模式`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await mockTauri(page);
    await page.goto(
      `/deskpilot-overlay.html?session=session-a&paused=false&x=0&y=0&part=frame&mode=${mode}`,
    );

    const frame = page.locator("#frame");
    await expect(frame).toHaveCSS("background-image", /radial-gradient/);
    const cursor = page.locator("#cursor");
    if (mode === "structured") {
      await expect(cursor).toBeHidden();
      await expect(page.locator("#cursor-main")).toHaveCount(0);
    } else {
      await expect(cursor).toBeVisible();
      await expect(page.locator("#cursor-main")).toHaveCount(1);
    }
  });
}

test("TC-127-V02：按钮双击只调用一次 active 接管", async ({ page }) => {
  await mockTauri(page, { holdTakeover: true });
  await page.goto(
    "/deskpilot-overlay.html?session=session-a&paused=false&x=0&y=0&part=banner",
  );

  await page.locator("#takeover").dblclick();

  const takeoverCalls = (await calls(page)).filter(
    (call) => call.command === "deskpilot_takeover_active",
  );
  expect(takeoverCalls).toHaveLength(1);
  expect(takeoverCalls[0]?.args).toEqual({});
  await expect(page.locator("#takeover")).toBeDisabled();
  await page.evaluate(() =>
    (
      window as typeof window & {
        __releaseTakeover: () => void;
      }
    ).__releaseTakeover(),
  );
});

test("TC-127-V02：连续 Esc 只调用一次 active 接管", async ({ page }) => {
  await mockTauri(page, { holdTakeover: true });
  await page.goto(
    "/deskpilot-overlay.html?session=session-a&paused=false&x=0&y=0&part=banner",
  );

  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  const takeoverCalls = (await calls(page)).filter(
    (call) => call.command === "deskpilot_takeover_active",
  );
  expect(takeoverCalls).toHaveLength(1);
  expect(takeoverCalls[0]?.args).toEqual({});
  await page.evaluate(() =>
    (
      window as typeof window & {
        __releaseTakeover: () => void;
      }
    ).__releaseTakeover(),
  );
});
