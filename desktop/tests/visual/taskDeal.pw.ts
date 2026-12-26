import { expect, test } from "@playwright/test";

for (const source of ["native", "plan"]) {
  test(source + " 共用常驻进度条，逐行展开和逆向收起", async ({ page }) => {
    await page.setViewportSize({ width: 1040, height: 720 });
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?git=changed&task-source=" +
        source,
    );
    await page.getByRole("button", { name: /^展开会话状态/ }).click();
    const card = page.getByRole("region", { name: "会话状态", exact: true });
    const toggle = card.getByRole("button", { name: /任务进度/ });
    const meter = card.getByRole("progressbar", { name: "任务完成进度" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(meter).toHaveAttribute("aria-valuenow", "1");
    await expect(card.locator("ol")).toHaveCount(0);
    await page.mouse.move(5, 5);
    await card.screenshot({
      path: "out/" + source + "-closed.png",
      animations: "disabled",
    });
    const top = (await meter.boundingBox())!.y;
    const rows = await toggle.evaluate((button) => {
      (button as HTMLButtonElement).click();
      return new Promise<
        { duration: number; start: number; transforms: unknown[] }[]
      >((resolve) =>
        requestAnimationFrame(() =>
          resolve(
            Array.from(document.querySelectorAll("[data-task-row]")).map(
              (row) => {
                const effect = row.getAnimations()[0]!.effect as KeyframeEffect;
                return {
                  duration: Number(effect.getTiming().duration),
                  start: effect
                    .getKeyframes()
                    .findIndex((key) => Number(key.opacity) > 0),
                  transforms: effect
                    .getKeyframes()
                    .map((frame) => frame.transform),
                };
              },
            ),
          ),
        ),
      );
    });
    expect(rows[0]!.start).toBeGreaterThan(rows[1]!.start);
    for (const row of rows) {
      expect(row.duration).toBe(380);
      expect(row.transforms[0]).toContain("scale");
      expect(row.transforms[0]).toContain("translateY");
      expect(row.transforms.slice(-2)).toEqual(["none", "none"]);
    }
    await expect
      .poll(() =>
        card
          .locator("[data-task-row]")
          .first()
          .evaluate((el) => el.getAnimations().length),
      )
      .toBe(0);
    expect((await meter.boundingBox())!.y).toBeCloseTo(top, 0);
    await expect(card.getByText("查看 desktop 未提交改动概况")).toBeVisible();
    await expect(
      card.getByRole("button", { name: "已完成 1 项" }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(card.getByText("统计仓库语言与文件类型分布")).toBeVisible();
    await page.mouse.move(5, 5);
    await card.screenshot({
      path: "out/" + source + "-open.png",
      animations: "disabled",
    });
    const closing = await meter.evaluate(async (bar) => {
      bar.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise(requestAnimationFrame);
      return document
        .querySelector("[data-task-row]")
        ?.getAnimations()[0]
        ?.effect?.getTiming().duration;
    });
    expect(closing).toBe(380);
    await expect(card.locator("ol")).toHaveCount(0);
    await expect(meter).toBeVisible();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await toggle.press("Enter");
    expect(
      await card
        .locator("[data-task-row]")
        .first()
        .evaluate((row) => row.getAnimations().length),
    ).toBe(0);
  });
}
test("长清单展开开销与快速反向", async ({ page }) => {
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?task-source=native&count=500",
  );
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  const toggle = page.getByRole("button", { name: /^任务进度/ });
  const sample = await toggle.evaluate(async (button) => {
    const panel = document.getElementById(
      button.getAttribute("aria-controls")!,
    )!;
    const frame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const start = performance.now();
    (button as HTMLButtonElement).click();
    await frame();
    const ms = performance.now() - start;
    const count = panel.querySelectorAll("[data-task-row]").length;
    const animations = panel
      .getAnimations({ subtree: true })
      .filter((a) => a.effect?.getTiming().iterations === 1).length;
    await frame();
    (button as HTMLButtonElement).click();
    return { ms, count, animations };
  });
  console.log("500 tasks", sample);
  expect(sample.animations).toBeLessThan(32);
  expect(sample.count).toBeLessThanOrEqual(32);
  await expect(page.locator("[data-task-row]")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});

test("长列表按需追加直至末项，全部完成后保持总数", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?task-source=plan&count=500&finished",
  );
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  const toggle = page.getByRole("button", { name: /^任务进度/ });
  await expect(toggle).toContainText("500/500");
  await toggle.click();
  const scroll = page.locator("[data-task-scroll]");
  await expect
    .poll(
      () =>
        scroll.evaluate((n) => {
          n.scrollTop = n.scrollHeight;
          return n.querySelectorAll("li").length;
        }),
      { timeout: 10000, intervals: [80] },
    )
    .toBe(500);
  await expect(scroll.getByText("任务 500", { exact: true })).toBeInViewport();
});

// Seek the real animations instead of relying on CI to deliver a specific frame rate.
test("三项已完成时边距稳定，文字与删除线落定不跳，收起不闪回", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1040, height: 720 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?git=changed&task-source=native&finished",
  );
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  await page.mouse.move(5, 5);
  const toggle = page.getByRole("button", { name: /^任务进度/ });
  await expect(page.locator(".session-status-panel")).toHaveCSS("scale", "1");
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const panel = page.locator("[data-task-scroll]").locator("..");
  const play = async () =>
    toggle.evaluate(async (button) => {
      const box = document.getElementById(
        button.getAttribute("aria-controls")!,
      )!;
      (button as HTMLElement).click();
      await new Promise(requestAnimationFrame);
      const animations = box.getAnimations({ subtree: true });
      for (const a of animations) a.pause();
      return animations.map((a) => a.effect!.getTiming().duration);
    });
  const seek = (ms: number) =>
    panel.evaluate((box, time) => {
      for (const a of box.getAnimations({ subtree: true }))
        a.currentTime = time;
      const rows = Array.from(box.querySelectorAll("[data-task-row]"));
      return {
        height: box.getBoundingClientRect().height,
        opacity: rows.map((row) => Number(getComputedStyle(row).opacity)),
        scale: rows.map(
          (row) => new DOMMatrix(getComputedStyle(row).transform).a,
        ),
      };
    }, ms);
  const finish = () =>
    panel.evaluate((box) => {
      for (const a of box.getAnimations({ subtree: true })) a.finish();
    });
  for (const opening of [true, false]) {
    expect(await play()).toEqual([380, 380, 380, 380]);
    const sample = (time: number) => seek(opening ? time : 380 - time);
    const start = await sample(0);
    const early = await sample(95);
    const mid = await sample(190);
    const late = await sample(285);
    const end = await sample(380);
    expect(start.height).toBe(0);
    expect(early.height).toBeGreaterThan(0);
    expect(early.height).toBeLessThan(end.height * 0.15);
    expect(mid.height).toBeCloseTo(end.height / 2, 0);
    expect(late.height).toBeGreaterThan(end.height * 0.85);
    expect(late.height).toBeLessThan(end.height);
    expect(early.opacity[0]).toBe(0);
    expect(early.opacity[2]).toBeGreaterThan(0);
    expect(mid.scale[0]!).toBeLessThan(mid.scale[1]!);
    expect(mid.scale[1]!).toBeLessThan(mid.scale[2]!);
    if (opening) {
      await seek(379);
      await panel.evaluate(async (el) => {
        await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.ready));
        await new Promise(requestAnimationFrame);
      });
      const clip = (await panel.boundingBox())!;
      const lastFrame = await page.screenshot({ clip });
      await finish();
      await expect
        .poll(() =>
          panel.evaluate((el) => el.getAnimations({ subtree: true }).length),
        )
        .toBe(0);
      expect(lastFrame.equals(await page.screenshot({ clip }))).toBe(true);
      const gaps = await panel.evaluate((el) => {
        const card = el
          .closest(".session-status-panel")!
          .getBoundingClientRect();
        const host = el.closest("[data-status-mode]")!.getBoundingClientRect();
        const meter = el
          .closest("[data-task-progress]")!
          .querySelector('[role="progressbar"]')!
          .getBoundingClientRect();
        return [
          card.top - host.top,
          host.right - card.right,
          meter.left - card.left,
          card.right - meter.right,
          card.bottom - el.getBoundingClientRect().bottom,
        ];
      });
      // Inner distances include the one-pixel border.
      expect(gaps).toEqual([12, 12, 17, 17, 9]);
    } else {
      await seek(380);
      const heights = await panel.evaluate(async (el) => {
        for (const a of el.getAnimations({ subtree: true })) a.finish();
        const values = [];
        for (let i = 0; i < 5; i++) {
          await new Promise(requestAnimationFrame);
          values.push(el.getBoundingClientRect().height);
        }
        return values;
      });
      expect(Math.max(...heights)).toBe(0);
      await expect(panel).toHaveCount(0);
    }
  }
});

test("展开中途反向，外框先沿原方向卸力再收起", async ({ page }) => {
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?task-source=native&finished",
  );
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  await expect(page.locator(".session-status-panel")).toHaveCSS("scale", "1");
  const samples = await page
    .getByRole("button", { name: /^任务进度/ })
    .evaluate(async (button) => {
      const box = document.getElementById(
        button.getAttribute("aria-controls")!,
      )!;
      const toggle = async () => {
        (button as HTMLElement).click();
        await new Promise(requestAnimationFrame);
        const a = box.getAnimations()[0]!;
        a.pause();
        return a;
      };
      const height = (a: Animation, ms: number) => {
        a.currentTime = ms;
        return box.getBoundingClientRect().height;
      };
      const before = height(await toggle(), 190);
      const closing = await toggle();
      const values = [before, ...[0, 16, 180].map((t) => height(closing, t))];
      closing.play();
      return values;
    });
  expect(samples[1]!).toBeCloseTo(samples[0]!, 0);
  expect(samples[2]!).toBeGreaterThan(samples[1]!);
  expect(samples[3]!).toBeLessThan(samples[1]!);
  await expect(page.locator("[data-task-row]")).toHaveCount(0);
});

test("卡片统一管理单区块、多区块和后续新增内容的边距与分隔线", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1040, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?git=changed&task-source=native&finished",
  );
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  const sections = page.locator(".session-status-sections");
  await expect(sections.locator(":scope > *")).toHaveCount(2);
  const layouts = await sections.evaluate((body) => {
    const measure = () => {
      const card = body
        .closest(".session-status-panel")!
        .getBoundingClientRect();
      return Array.from(body.children, (el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return [
          rect.left - card.left,
          card.right - rect.right,
          style.paddingTop,
          style.paddingBottom,
          style.borderBottomWidth,
        ];
      });
    };
    const original = measure();
    const extra = document.createElement("div");
    extra.innerHTML = "<div>新增内容</div>";
    body.append(extra);
    const extended = measure();
    const content = extra.firstElementChild!.getBoundingClientRect();
    const card = body.closest(".session-status-panel")!.getBoundingClientRect();
    const inset = [
      content.left - card.left,
      card.right - content.right,
      card.bottom - content.bottom,
    ];
    extra.remove();
    body.lastElementChild!.remove();
    return { original, extended, inset, single: measure() };
  });
  const middle = [9, 9, "8px", "8px", "1px"];
  const last = [9, 9, "8px", "0px", "0px"];
  expect(layouts).toEqual({
    original: [middle, last],
    extended: [middle, middle, last],
    inset: [17, 17, 9],
    single: [last],
  });
});
