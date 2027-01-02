import { expect, test, type Locator } from "@playwright/test";

function position(log: Locator) {
  return log.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const message = Array.from(
      element.querySelectorAll<HTMLElement>("[data-item-id]"),
    ).find((item) => item.getBoundingClientRect().bottom > top);
    return {
      id: message?.dataset.itemId,
      offset: Math.round((message?.getBoundingClientRect().top ?? 0) - top),
      gap: Math.round(
        element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    };
  });
}

test("私有会话借用和归还前台，保留阅读位置、两份草稿和贴底状态", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1220, height: 840 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?borrow-session",
  );
  const log = page.getByRole("log", { name: "消息流" });
  const input = page.getByRole("textbox", { name: "消息输入框" });
  const enter = page.getByRole("button", { name: "借用会话" });
  const leave = page.getByRole("button", { name: "返回项目" });
  const history = log.locator('[data-item-kind="assistant"]');
  await expect(history).toHaveCount(12);
  await input.fill("项目草稿，尚未发送");
  await log.hover();
  await page.mouse.wheel(0, -1111);
  await expect.poll(async () => (await position(log)).gap).toBeGreaterThan(900);
  const before = await position(log);
  expect(before.id).toBeTruthy();
  await enter.click();
  await expect(page.locator("[data-session-messages]")).toHaveCount(1);
  await expect(history).toHaveCount(1);
  await expect(input).toHaveValue("");
  await input.fill("独立草稿");
  await leave.click();
  await expect(input).toHaveValue("项目草稿，尚未发送");
  await expect(history).toHaveCount(12);
  await expect.poll(() => position(log)).toEqual(before);
  await page.getByRole("button", { name: "回到底部" }).click();
  await expect.poll(async () => (await position(log)).gap).toBe(0);
  await enter.click();
  await expect(input).toHaveValue("独立草稿");
  await leave.click();
  await expect(history).toHaveCount(12);
  await expect(input).toHaveValue("项目草稿，尚未发送");
  await expect.poll(async () => (await position(log)).gap).toBe(0);
  await expect(page.getByRole("button", { name: "回到底部" })).toHaveCount(0);
});

test("补载早于最近 150 条的消息后借出前台，返回时仍能读到原文", async ({
  page,
}) => {
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?borrow-session&long-navigation",
  );
  const log = page.getByRole("log", { name: "消息流" });
  const history = log.locator('[data-item-kind="assistant"]');
  await expect(history).toHaveCount(75);
  await log.hover();
  await page.mouse.wheel(0, -50000);
  await expect(history).toHaveCount(90);
  await log.hover();
  await page.mouse.wheel(0, -50000);
  await expect.poll(() => log.evaluate((node) => node.scrollTop)).toBe(0);
  await page.mouse.wheel(0, 720);
  await expect
    .poll(() => log.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(500);
  const before = await position(log);
  await page.getByRole("button", { name: "借用会话" }).click();
  await expect(history).toHaveCount(1);
  await page.getByRole("button", { name: "返回项目" }).click();
  await expect(history).toHaveCount(90);
  await expect.poll(() => position(log)).toEqual(before);
});
