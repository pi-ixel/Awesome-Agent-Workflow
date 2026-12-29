import { expect, test, type Page } from "@playwright/test";

const emptySession = "/tests/visual/sessionStatusOverlayFixture.html?send-morph";
const withMessages = "/tests/visual/sessionStatusOverlayFixture.html";

const toggle = (page: Page) =>
  page.getByRole("button", { name: /^(放大|还原)输入框$/ });
const input = (page: Page) =>
  page.getByRole("textbox", { name: "消息输入框" });
const heightOf = (page: Page) =>
  input(page).evaluate((el) => Math.round(el.getBoundingClientRect().height));
const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `第 ${index + 1} 行`).join("\n");

/** 输入框卡片必须完整落在视口内，发送按钮可见。 */
async function expectCardInViewport(page: Page) {
  const card = page.locator(".composer-card");
  const box = (await card.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  await expect(
    card.getByRole("button", { name: /^(发送|停止|加入队列)$/ }),
  ).toBeInViewport();
}

test("输入框随内容长高到 160px 封顶，放大后直接撑到窗口高度的 40%，Esc 先还原", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  await page.goto(emptySession);
  await expect(input(page)).toBeVisible();
  expect(await heightOf(page)).toBe(40);
  // 空输入也要立刻变大：放大态与内容多少无关
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-label", "还原输入框");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => heightOf(page)).toBe(Math.round(720 * 0.4));
  await input(page).press("Escape");
  await expect(toggle(page)).toHaveAttribute("aria-label", "放大输入框");
  await expect.poll(() => heightOf(page)).toBe(40);

  await input(page).fill(lines(4));
  const grown = await heightOf(page);
  expect(grown).toBeGreaterThan(40);
  expect(grown).toBeLessThanOrEqual(160);
  await input(page).fill(lines(30));
  await expect.poll(() => heightOf(page)).toBe(160);
  // 窗口变窄后换行增多，高度随之重算
  const long = "长".repeat(60);
  await input(page).fill(`${long}\n${long}`);
  const wide = await heightOf(page);
  await page.setViewportSize({ width: 420, height: 720 });
  await expect.poll(() => heightOf(page)).toBeGreaterThan(wide);

  await page.setViewportSize({ width: 960, height: 720 });
  await input(page).fill(lines(30));
  await toggle(page).click();
  await expect.poll(() => heightOf(page)).toBe(Math.round(720 * 0.4));
  await expect(input(page)).toHaveValue(lines(30));
  await input(page).press("Escape");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => heightOf(page)).toBe(160);
  await expect(input(page)).toHaveValue(lines(30));
});

test("空会话：放大时欢迎页让出空间，卡片与发送按钮始终在视口内", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 922 });
  await page.goto(emptySession);
  await expect(toggle(page)).toHaveAttribute("aria-label", "放大输入框");
  const card = page.locator(".composer-card");
  const log = page.getByRole("log", { name: "消息流" });
  const before = {
    card: (await card.boundingBox())!,
    log: (await log.boundingBox())!,
  };
  await toggle(page).click();
  await expect.poll(() => heightOf(page)).toBe(Math.round(922 * 0.4));
  await expectCardInViewport(page);
  const after = { card: (await card.boundingBox())!, log: (await log.boundingBox())! };
  // 居中布局改为常规布局：卡片落到会话区底部并向上长高，消息区相应收缩
  expect(after.card.y).toBeLessThan(before.card.y);
  expect(after.log.height).toBeLessThan(before.log.height);
  await input(page).press("Escape");
  await expect(toggle(page)).toHaveAttribute("aria-label", "放大输入框");
  await expect.poll(() => heightOf(page)).toBeLessThanOrEqual(160);
  const restored = { card: (await card.boundingBox())!, log: (await log.boundingBox())! };
  expect(restored.card.height).toBe(before.card.height);
  expect(restored.log.height).toBe(before.log.height);
});

test("有消息的会话：放大后消息区收缩且仍在视口内，还原后恢复", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 922 });
  await page.goto(withMessages);
  await expect(toggle(page)).toHaveAttribute("aria-label", "放大输入框");
  const log = page.getByRole("log", { name: "消息流" });
  const before = (await log.boundingBox())!;
  await toggle(page).click();
  await expect.poll(() => heightOf(page)).toBe(Math.round(922 * 0.4));
  await expectCardInViewport(page);
  const after = (await log.boundingBox())!;
  expect(after.height).toBeLessThan(before.height - 100);
  await input(page).press("Escape");
  await expect.poll(() => heightOf(page)).toBeLessThanOrEqual(160);
  await expect.poll(async () => Math.round((await log.boundingBox())!.height)).toBe(Math.round(before.height));
});

test("窗口很矮时放大不超过窗口高度减 360px；放大态下窗口缩放会重算；两套主题下高度一致", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 520 });
  await page.goto(emptySession);
  await toggle(page).click();
  await expect.poll(() => heightOf(page)).toBe(160);
  await expectCardInViewport(page);

  await page.setViewportSize({ width: 1200, height: 922 });
  await expect.poll(() => heightOf(page)).toBe(Math.round(922 * 0.4));
  await expectCardInViewport(page);
  await page.setViewportSize({ width: 1200, height: 600 });
  await expect.poll(() => heightOf(page)).toBe(240);
  await expectCardInViewport(page);

  for (const warm of [true, false]) {
    await page.evaluate((value) =>
      document.documentElement.classList.toggle("theme-warm", value),
    warm,
    );
    await page.waitForTimeout(100);
    expect(await heightOf(page)).toBe(240);
  }
});
