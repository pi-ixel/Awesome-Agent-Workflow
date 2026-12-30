import { expect, test } from "@playwright/test";

test("session stats replace the instant rate and fit wide and narrow input bars", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto("/tests/visual/fixture.html?performance");
  const trigger = page.getByRole("button", { name: "会话统计", exact: true });
  await expect(trigger).toContainText("95.0 tok/s");
  await expect(trigger.locator("span").first()).toBeVisible();
  await trigger.hover();
  const card = page.getByRole("dialog", { name: "会话统计详情" });
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-hint-unfold-from", "bottom");
  await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(card).toContainText("12 分 7 秒");
  await card.getByRole("button", { name: "模型用时说明" }).hover();
  await expect(page.getByRole("tooltip")).toContainText("客户端观测");
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).not.toBeVisible();
  await page.setViewportSize({ width: 500, height: 720 });
  await expect(trigger.locator("span").first()).not.toBeVisible();
  await expect(trigger).toContainText("95.0 tok/s");
  await expect(trigger).toBeVisible();
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeVisible();
  const triggerBox = (await trigger.boundingBox())!;
  const sendBox = (await page
    .getByRole("button", { name: "发送", exact: true })
    .boundingBox())!;
  expect(triggerBox.x).toBeGreaterThan(0);
  expect(triggerBox.x + triggerBox.width).toBeLessThan(sendBox.x);
  expect(sendBox.x + sendBox.width).toBeLessThan(500);
  await trigger.click();
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(492);
});

test("context capacity stays open across the gap and closes on exit", async ({ page }) => {
  await page.goto("/tests/visual/fixture.html?performance");
  const ring = page.getByRole("button", { name: /^上下文用量/ });
  const card = page.getByRole("dialog", { name: "上下文容量" });
  await ring.hover();
  await expect(card).toBeVisible();
  const box = (await ring.boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y - 1);
  await page.mouse.move(x, box.y - 24, { steps: 5 });
  await page.mouse.move(x - 100, box.y - 24, { steps: 10 });
  await expect(card).toBeVisible();
  expect(await card.evaluate((el) => el.matches(":hover"))).toBe(true);
  await page.mouse.move(1, 1);
  await expect(card).toBeHidden();
});

test("context ring has equal visible gaps to speed and model icon", async ({ page }) => {
  await page.goto("/tests/visual/fixture.html?performance");
  const speed = page.getByText("95.0 tok/s", { exact: true });
  await expect(speed).toBeVisible();
  const stats = (await speed.boundingBox())!;
  const ring = (await page.getByRole("button", { name: /^上下文用量/ }).locator("svg").boundingBox())!;
  const model = (await page.locator('img[src$="deepseek-color.svg"]').boundingBox())!;
  const left = ring.x - (stats.x + stats.width);
  const right = model.x - (ring.x + ring.width);
  expect(left).toBeGreaterThan(0);
  expect(left).toBeCloseTo(right, 0);
});
