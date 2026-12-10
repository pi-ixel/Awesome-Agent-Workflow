import { expect, test, type Locator } from "@playwright/test";

async function sampleSlide(trigger: Locator) {
  return trigger.evaluate(async (button) => {
    const log = document.querySelector<HTMLElement>("[data-session-messages]")!;
    const panel = document.querySelector<HTMLElement>('aside[aria-label="项目右侧工具栏"]')!;
    const frame = () => ({
      chatWidth: log.clientWidth,
      panelWidth: panel.offsetWidth,
      panelLeft: Math.round(panel.getBoundingClientRect().left),
      panelRight: Math.round(panel.getBoundingClientRect().right),
      bottomGap: log.scrollHeight - log.clientHeight - log.scrollTop,
      gutter: log.offsetWidth - log.clientWidth,
      thumb: getComputedStyle(log, "::-webkit-scrollbar-thumb").backgroundColor,
      sliding: !!panel.closest("[data-panel-slide]"),
    });
    const before = frame();
    if (!(button instanceof HTMLElement)) throw new Error("Expected a button");
    button.click();
    const frames = [];
    for (let i = 0; i < 32; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      frames.push(frame());
    }
    return { before, frames, after: frame() };
  });
}

test("file panel slides at fixed width and chat stays pinned to its latest message", async ({ page }) => {
  await page.setViewportSize({ width: 1560, height: 800 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel");
  const toggle = page.getByTestId("side-pane-toggle");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await input.fill("保留草稿");
  for (const trigger of [toggle, page.getByRole("button", { name: "关闭右栏", exact: true })]) {
    const { before, frames, after } = await sampleSlide(trigger);
    const moving = frames.filter((frame) => frame.sliding);
    expect(new Set(moving.map((frame) => frame.panelLeft)).size).toBeGreaterThan(2);
    const closing = before.panelWidth > 0;
    if (closing) {
      expect(moving.at(-1)!.panelLeft).toBeGreaterThan(moving[0]!.panelLeft);
      expect(moving.at(-1)!.panelRight).toBeGreaterThan(before.panelRight);
    } else {
      expect(moving[0]!.panelLeft).toBeGreaterThan(moving.at(-1)!.panelLeft);
      expect(moving[0]!.panelRight).toBeGreaterThan(after.panelRight);
    }
    expect(new Set(moving.map((frame) => frame.panelWidth)).size).toBe(1);
    expect(moving.every((frame) => frame.chatWidth === before.chatWidth)).toBe(true);
    expect(new Set(frames.map((frame) => frame.chatWidth)).size).toBe(2);
    expect(Math.abs(after.chatWidth - before.chatWidth)).toBeGreaterThan(500);
    expect(frames.every((frame) => Math.abs(frame.bottomGap) <= 2 && frame.gutter === before.gutter)).toBe(true);
    if (before.panelWidth > 0) {
      expect(moving.some((frame) => frame.thumb !== before.thumb)).toBe(true);
      expect(after.thumb).toBe(before.thumb);
    }
  }
  await expect(input).toHaveValue("保留草稿");
});

for (const motion of ["no-preference", "reduce"] as const) {
  test(`right panel keeps the visible message when reading history (${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await page.setViewportSize({ width: 1560, height: 800 });
    await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel");
    const toggle = page.getByTestId("side-pane-toggle");
    await toggle.click();
    await expect(page.locator("[data-panel-slide]")).toHaveCount(0);
    const log = page.getByRole("log", { name: "消息流" });
    await log.hover({ position: { x: 100, y: 150 } });
    await page.mouse.wheel(0, -600);
    await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
    const previous = await log.evaluate((node) => {
      const top = node.getBoundingClientRect().top;
      const items = Array.from(node.querySelectorAll<HTMLElement>('[data-item-kind="user"]'));
      const item = items.find((entry) => entry.getBoundingClientRect().top > top + 10)!;
      node.scrollTop += item.getBoundingClientRect().top - top + 8;
      return { id: item.dataset.itemId, y: item.getBoundingClientRect().top };
    });
    await page.keyboard.press("Escape");
    await expect(page.locator('aside[aria-label="项目右侧工具栏"]')).toBeHidden();
    await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
    const item = log.locator(`[data-item-id="${previous.id}"]`);
    expect(Math.abs((await item.boundingBox())!.y - previous.y)).toBeLessThan(2);
  });
}

for (const side of ["右", "左"] as const) {
  test(`拖动${side}栏时实时换行，底部和阅读位置保持稳定`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1840, height: 800 });
    const presentation = side === "右" ? "&presentation" : "";
    await page.goto(`/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench${presentation}`);
    await page.getByTestId("side-pane-toggle").click();
    const log = page.getByRole("log", { name: "消息流" });
    const divider = page.getByRole("separator", { name: `调整${side}栏宽度` });
    const sample = (anchorId: string | undefined) => log.evaluate(async (node, id) => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const item = id && node.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`);
      return {
        width: node.clientWidth,
        inset: Number.parseFloat(getComputedStyle(node.firstElementChild!).paddingLeft),
        gap: node.scrollHeight - node.clientHeight - node.scrollTop,
        y: item ? item.getBoundingClientRect().top - node.getBoundingClientRect().top : null,
      };
    }, anchorId);
    for (const reading of [false, true]) {
      let anchor: string | undefined;
      if (reading) {
        await log.hover({ position: { x: 120, y: 150 } });
        await page.mouse.wheel(0, -640);
        await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
        anchor = await log.evaluate((node) => {
          const top = node.getBoundingClientRect().top;
          const item = [...node.querySelectorAll<HTMLElement>("[data-item-id]")]
            .find((entry) => entry.getBoundingClientRect().top > top + 10)!;
          node.scrollTop += Math.round(item.getBoundingClientRect().top - top + 6);
          return item.dataset.itemId;
        });
        expect(anchor).toBeTruthy();
      }
      const { x, y, width, height } = (await divider.boundingBox())!;
      const center = { x: x + width / 2, y: y + height / 2 };
      let previous = await sample(anchor);
      const original = previous;
      const widths = new Set([original.width]);
      await page.mouse.move(center.x, center.y);
      await page.mouse.down();
      try {
        for (const delta of [8, 16, 24, 32, 40, 48, 56, 64, 48, 32, 16, 0]) {
          await page.mouse.move(center.x + delta, center.y);
          const current = await sample(anchor);
          widths.add(current.width);
          expect(Math.abs(current.inset - previous.inset)).toBeLessThanOrEqual(
            Math.abs(current.width - previous.width) + 1,
          );
          if (reading) expect(Math.abs(current.y! - original.y!)).toBeLessThanOrEqual(2);
          else expect(Math.abs(current.gap)).toBeLessThanOrEqual(2);
          previous = current;
        }
      } finally {
        await page.mouse.up();
      }
      expect(widths.size).toBeGreaterThan(6);
    }
  });
}
