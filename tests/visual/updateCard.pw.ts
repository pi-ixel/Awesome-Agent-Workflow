import { test, expect } from "@playwright/test";

const fixture =
  "/tests/visual/uiScaleFixture.html?update-button&secondary&transfer=101";

test("就绪卡片在四套主题及窄窗口内居中，展开时操作始终可达", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2026, 11, 30, 12));
  await page.setViewportSize({ width: 390, height: 660 });
  await page.goto(fixture);
  const card = page.getByRole("region", { name: "Desktop 更新" });
  await expect(card).toBeVisible();
  await card.getByText("查看更新详情").click();
  for (const theme of [
    "theme-warm",
    "theme-warm theme-glass",
    "",
    "theme-glass",
  ]) {
    await page.evaluate(
      (value) => (document.documentElement.className = value),
      theme,
    );
    await expect(card.getByText("立即重启")).toBeInViewport({ ratio: 1 });
    const box = (await card.boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThan(2);
    expect(box.width).toBeLessThanOrEqual(366);
    expect(box.height).toBeLessThanOrEqual(297);
    await expect(card.getByRole("heading", { name: "工作流" })).toBeVisible();
  }
});

test("后台窗口不抢提示，激活后同一版本不重复弹出，仍可手动打开", async ({
  page,
  context,
}) => {
  const second = await context.newPage();
  for (const win of [page, second]) {
    await win.clock.setFixedTime(new Date(2026, 11, 30, 12));
    await win.addInitScript(() => {
      document.hasFocus = () =>
        document.documentElement.dataset.active === "yes";
    });
    await win.goto(fixture);
    await expect(win.getByText("就绪", { exact: true })).toBeVisible();
    await expect(win.getByText("稍后更新")).toHaveCount(0);
  }
  const activate = () => {
    document.documentElement.dataset.active = "yes";
    window.dispatchEvent(new Event("focus"));
  };
  await page.evaluate(activate);
  await expect(page.getByText("稍后更新")).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.active = "no";
    window.dispatchEvent(new Event("blur"));
  });
  await second.evaluate(activate);
  await expect(page.getByText("稍后更新")).not.toBeVisible();
  await expect(second.getByText("稍后更新")).toHaveCount(0);
  await second.getByRole("button", { name: "更新 Desktop" }).first().click();
  await expect(second.getByText("立即重启")).toBeVisible();
});

test("卡片跟随会话列，详情平滑展开，稍后更新向上淡出", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 30, 12));
  await page.goto(fixture);
  const card = page.getByRole("region", { name: "Desktop 更新" });
  await expect(card).toBeVisible();
  await card.evaluate((el) => {
    const area = document.createElement("div");
    area.dataset.workbenchConversation = "";
    area.style.cssText =
      "position:fixed;left:244px;top:48px;width:500px;height:600px;pointer-events:none";
    el.before(area);
  });
  await expect
    .poll(async () => Math.round((await card.boundingBox())!.x))
    .toBe(256);
  await expect(card).toHaveCSS("top", "56px");
  const animations = await card.evaluate(async (el) => {
    const durations: number[] = [];
    const buttons = el.querySelectorAll("button");
    for (const button of [buttons[0], buttons[1]]) {
      button!.click();
      await new Promise(requestAnimationFrame);
      durations.push(
        ...el
          .getAnimations()
          .map((a) => Number(a.effect?.getTiming().duration)),
      );
      await Promise.allSettled(el.getAnimations().map((a) => a.finished));
    }
    return durations;
  });
  expect(animations).toEqual(expect.arrayContaining([200, 140]));
  await expect(card).toHaveCount(0);
});
