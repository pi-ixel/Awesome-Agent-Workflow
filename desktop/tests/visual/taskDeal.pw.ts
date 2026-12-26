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
      return new Promise<{ delay: number; transforms: unknown[] }[]>((resolve) =>
        requestAnimationFrame(() =>
          resolve(
            Array.from(document.querySelectorAll("[data-task-row]")).map(
              (row) => {
                const effect = row.getAnimations()[0]!.effect as KeyframeEffect;
                return {
                  delay: Number(effect.getTiming().delay),
                  transforms: effect.getKeyframes().map((frame) => frame.transform),
                };
              },
            ),
          ),
        ),
      );
    });
    expect(rows[0]!.delay).toBeGreaterThan(rows[1]!.delay);
    for (const row of rows) {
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
    await meter.click();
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
