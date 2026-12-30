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
      contentOpacity: getComputedStyle(log.firstElementChild!).getPropertyValue("--conversation-thumb-opacity"),
      sliding: !!panel.closest("[data-panel-slide]"),
    });
    const before = frame();
    if (!(button instanceof HTMLElement)) throw new Error("Expected a button");
    const transition = (node: HTMLElement, property: string) =>
      node
        .getAnimations()
        .find(
          (motion) =>
            motion instanceof CSSTransition &&
            motion.transitionProperty === property,
        );
    const thumbMotion = () => transition(log, "--conversation-thumb-opacity");
    // 繁忙的 CI 可能跳过全部中间帧，先按过渡进度取样，再从头观察自然播放。
    const samples: ReturnType<typeof frame>[] = [];
    const observer = new MutationObserver(() => {
      const slide = transition(panel, "translate");
      if (!slide?.effect) return;
      observer.disconnect();
      const thumb = thumbMotion();
      const duration = Number(slide.effect.getTiming().duration);
      for (const fraction of [0, 0.25, 0.5, 0.75]) {
        slide.currentTime = fraction * duration;
        if (thumb) thumb.currentTime = fraction * duration;
        samples.push(frame());
      }
      slide.currentTime = 0;
      if (thumb) thumb.currentTime = 0;
    });
    observer.observe(panel, { attributes: true, attributeFilter: ["data-edge-drawer-sliding"] });
    button.click();
    // 高刷新率下 32 帧可能早于布局切换，切换后滚动条还会启动新的恢复过渡。
    const frames: ReturnType<typeof frame>[] = [];
    while (frames.length < 32 || frames.at(-1)?.sliding || thumbMotion()) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      frames.push(frame());
    }
    observer.disconnect();
    return { before, samples, frames: [...samples, ...frames], after: frame() };
  });
}

test("file panel slides at fixed width and chat stays pinned to its latest message", async ({ page }) => {
  await page.setViewportSize({ width: 1560, height: 800 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel");
  const toggle = page.getByTestId("side-pane-toggle");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await input.fill("保留草稿");
  for (const trigger of [toggle, page.getByRole("button", { name: "关闭右栏", exact: true })]) {
    const { before, samples: moving, frames, after } = await sampleSlide(trigger);
    expect(moving.every((frame) => frame.sliding)).toBe(true);
    expect(new Set(moving.map((frame) => frame.panelLeft)).size).toBeGreaterThan(2);
    const closing = before.panelWidth > 0;
    if (closing) {
      expect(moving.at(-1)!.panelLeft).toBeGreaterThan(moving[0]!.panelLeft);
      expect(moving.at(-1)!.panelRight).toBeGreaterThan(before.panelRight);
    } else {
      expect(moving[0]!.panelLeft).toBeGreaterThan(moving.at(-1)!.panelLeft);
      expect(moving[0]!.panelRight).toBeGreaterThan(after.panelRight);
    }
    const sliding = frames.filter((frame) => frame.sliding);
    expect(new Set(sliding.map((frame) => frame.panelWidth)).size).toBe(1);
    expect(sliding.every((frame) => frame.chatWidth === before.chatWidth)).toBe(true);
    expect(new Set(frames.map((frame) => frame.chatWidth)).size).toBe(2);
    expect(Math.abs(after.chatWidth - before.chatWidth)).toBeGreaterThan(500);
    expect(frames.every((frame) => Math.abs(frame.bottomGap) <= 2 && frame.gutter === before.gutter)).toBe(true);
    if (before.panelWidth > 0) {
      expect(sliding.some((frame) => frame.thumb !== before.thumb)).toBe(true);
      expect(sliding.every((frame) => frame.contentOpacity === before.contentOpacity)).toBe(true);
      expect(after.thumb).toBe(before.thumb);
    }
  }
  await expect(input).toHaveValue("保留草稿");
});

test("上翻阅读时写长稿不跳回底部，小窗口仍能看见消息和发送按钮", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  const log = page.getByRole("log", { name: "消息流" });
  await log.hover();
  await page.mouse.wheel(0, -900);
  const back = page.getByRole("button", { name: "回到底部" });
  await expect(back).toBeVisible();
  const position = () => log.evaluate(el => el.scrollTop);
  await input.click();
  const reading = await position();
  await page.keyboard.insertText("继续阅读\n".repeat(50));
  await expect(input).toHaveValue("继续阅读\n".repeat(50));
  await expect(back).toBeVisible();
  expect(await position()).toBeCloseTo(reading, 0);
  await page.setViewportSize({ width: 1100, height: 360 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => (await log.boundingBox())!.height).toBeGreaterThan(40);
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

for (const [side, presentation] of [["右", "&presentation"], ["右", ""], ["左", ""]] as const) {
  test(`拖动${presentation ? "PPTX" : "工作区"}${side}栏时实时换行，底部和阅读位置保持稳定`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1840, height: 800 });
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
          expect(current.width).toBe(original.width + (side === "左" ? -delta : delta));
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

test("拖左栏先取聊天空间，再压右栏，松手不跳且拉回时恢复右栏宽度", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1140, height: 800 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench");
  await page.getByTestId("side-pane-toggle").click();
  const left = page.getByRole("separator", { name: "调整左栏宽度" });
  const right = page.getByRole("separator", { name: "调整右栏宽度" });
  await expect(right).toBeVisible();
  await right.press("ArrowLeft");
  const widths = () => page.evaluate(() => ({
    chat: document.querySelector("[data-workbench-conversation]")!.clientWidth,
    panel: document.querySelector('[data-edge-drawer="right"]')!.clientWidth,
  }));
  const before = await widths();
  const box = (await left.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y);
  await expect.poll(widths).toEqual({ chat: before.chat - 40, panel: before.panel });
  await page.mouse.move(x + 360, y);
  await expect.poll(widths).toEqual({ chat: 320, panel: 300 });
  await page.mouse.up();
  await expect(right).toBeVisible();
  expect(await widths()).toEqual({ chat: 320, panel: 300 });
  await left.press("Home");
  await expect.poll(widths).toEqual(before);
});

test("长回复中途阅读时左右拉动保持同一行，后续内容不会把视口带回底部", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1500, height: 800 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench&long-reply&stream-playback");
  await page.getByTestId("side-pane-toggle").click();
  const log = page.getByRole("log", { name: "消息流" });
  const divider = page.getByRole("separator", { name: "调整右栏宽度" });
  await expect(divider).toBeVisible();
  await log.hover();
  await page.mouse.wheel(0, -1000);
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
  const anchor = await log.evaluateHandle((scroll) => {
    const item = scroll.querySelector('[data-item-id="assistant-11"]')!;
    const line = document.caretRangeFromPoint(item.getBoundingClientRect().left + 12, scroll.getBoundingClientRect().top + 12)!;
    return { line, y: line.getBoundingClientRect().top };
  });
  const drift = () => anchor.evaluate(({ line, y }) => Math.abs(line.getBoundingClientRect().top - y));
  const oldReply = log.locator('[data-item-id="assistant-0"]');
  const history = log.locator('[data-item-id="assistant-11"]');
  const box = (await divider.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(oldReply).toHaveCSS("content-visibility", "auto");
  await expect(log.locator('[data-item-id="assistant-1"]')).toHaveCSS("content-visibility", "visible");
  await expect(history).toHaveCSS("content-visibility", "visible");
  for (const delta of [-100, -160, 50]) {
    await page.mouse.move(x + delta, y, { steps: 4 });
    await page.evaluate((n) => dispatchEvent(new CustomEvent("fixture-stream-chunk", {
      detail: "\n\n后续消息" + n,
    })), delta);
    await expect(log).not.toContainText("后续消息" + delta);
    await expect.poll(drift).toBeLessThanOrEqual(2);
  }
  await page.mouse.up();
  await expect(oldReply).toHaveCSS("content-visibility", "visible");
  await expect.poll(drift).toBeLessThanOrEqual(2);
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
  await page.getByRole("button", { name: "回到底部" }).click();
  await expect(log).toContainText("后续消息50");
  // 回看拖动期间离屏的内容，标题和列表应按最终栏宽完整显示。
  const heading = history.getByRole("heading", { name: "检查历史段落" }).first();
  await log.hover();
  const delta = await heading.evaluate((node) => {
    const view = node.closest('[role="log"]')!.getBoundingClientRect();
    return node.getBoundingClientRect().top - view.top - view.height / 2;
  });
  await page.mouse.wheel(0, delta);
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
  await expect(heading).toBeInViewport();
  await expect(history.getByText("检查标题和短列表").first()).toBeInViewport();
  await expect(heading).toBeInViewport();
});

for (const scale of [1, 1.25]) {
  test.describe(`右栏拖动，显示缩放 ${scale * 100}%`, () => {
    test.use({ deviceScaleFactor: scale, reducedMotion: "reduce" });

    test("上方历史换行时，底部短句坐标和实际像素保持不变", async ({ page }) => {
      await page.setViewportSize({ width: 1390, height: 1000 });
      await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench&short-lines");
      await page.getByTestId("side-pane-toggle").click();
      const divider = page.getByRole("separator", { name: "调整右栏宽度" });
      const line = page.getByText("正在生成第 115 段验收记录。", { exact: true });
      await expect(line).toBeInViewport();
      await page.evaluate(() => document.fonts.ready);
      const tracked = await line.evaluateHandle((node) => {
        const log = node.closest<HTMLElement>("[data-session-messages]")!;
        const range = document.createRange();
        range.selectNodeContents(node);
        const positions = new Set<string>();
        const widths = new Set<number>();
        const sample = () => {
          const { x, y, width, height } = range.getBoundingClientRect();
          widths.add(log.clientWidth);
          positions.add(`${x},${y}`);
          return { x, y, width, height, total: log.scrollHeight, gap: log.scrollHeight - log.scrollTop - log.clientHeight };
        };
        const observer = new ResizeObserver(sample);
        observer.observe(log);
        return { sample, observer, positions, widths };
      });
      const measure = () => tracked.evaluate(async ({ sample }) => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        return sample();
      });
      const first = await measure();
      const clip = {
        x: Math.floor(first.x) - 1, y: Math.floor(first.y) - 2,
        width: Math.ceil(first.width) + 3, height: Math.ceil(first.height) + 5,
      };
      const pixels = await page.screenshot({ clip });
      const totals = new Set<number>();
      const box = (await divider.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      const check = async () => {
        const current = await measure();
        totals.add(current.total);
        expect(current.gap).toBe(0);
        expect(current.y).toBe(first.y);
        expect(current.x).toBe(first.x);
        expect((await page.screenshot({ clip })).equals(pixels)).toBe(true);
      };
      try {
        for (const delta of [-60, -120, -150, -180, -90, 0]) {
          await page.mouse.move(x + delta, y, { steps: 5 });
          await check();
        }
      } finally {
        await page.mouse.up();
      }
      await check();
      const frames = await tracked.evaluate(({ observer, positions, widths }) => {
        observer.disconnect();
        return { positions: [...positions], widths: widths.size };
      });
      await tracked.dispose();
      expect(frames.widths).toBeGreaterThan(10);
      expect(frames.positions).toEqual([`${first.x},${first.y}`]);
      expect(totals.size).toBeGreaterThan(2);
    });
  });
}
