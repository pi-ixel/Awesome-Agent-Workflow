import { expect, test } from "@playwright/test";

const fixture =
  "/tests/visual/sessionStatusOverlayFixture.html?send-morph&composer-selection";

test("主输入卡四角和底栏两端间距在宽窄窗口一致", async ({ page }) => {
  await page.goto(fixture);
  const card = page.locator(".composer-card");
  const left = card.getByRole("button", { name: "审批默认模式" });
  const send = card.getByRole("button", { name: "发送", exact: true });
  for (const width of [960, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(card).toBeVisible();
    await expect(left).toBeVisible();
    await expect(send).toBeVisible();
    const geometry = await left.or(send).evaluateAll(([approval, submit]) => {
      if (!approval || !submit) throw new Error("底栏缺少审批或发送按钮");
      const c = approval.closest(".composer-card")!.getBoundingClientRect();
      const a = approval.getBoundingClientRect();
      const b = submit.getBoundingClientRect();
      return [a.left - c.left, c.right - b.right, c.bottom - b.bottom, b.width];
    });
    expect(geometry).toEqual([9, 9, 9, 28]);
    await expect(card).toHaveCSS("border-radius", "22px");
  }
});

test("暖白和暗夜使用紫色发送按钮，空草稿弱化显示", async ({ page }) => {
  await page.goto(fixture);
  const input = page.getByRole("textbox", { name: "消息输入框" });
  const send = page.getByRole("button", { name: "发送", exact: true });
  for (const warm of [true, false]) {
    await page.evaluate(
      (value) => document.documentElement.classList.toggle("theme-warm", value),
      warm,
    );
    await input.fill("");
    await expect(send).toBeDisabled();
    await expect(send).toHaveCSS(
      "background-color",
      warm ? "rgb(233, 223, 249)" : "rgba(151, 115, 218, 0.32)",
      { timeout: 1500 },
    );
    await input.fill("测试");
    await expect(send).toBeEnabled();
    await expect(send).toHaveCSS("background-color", "rgb(135, 92, 219)");
    await expect(send).toHaveCSS("color", "rgb(255, 255, 255)");
  }
});

test("玻璃效果跟随偏好并保留输入焦点和草稿", async ({ page }) => {
  await page.goto(fixture);
  const card = page.locator(".composer-card");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await input.fill("保留这一行");
  for (const warm of [false, true]) {
    await page.evaluate(
      (value) => document.documentElement.classList.toggle("theme-warm", value),
      warm,
    );
    for (const glass of [true, false]) {
      await page.evaluate(
        (value) =>
          document.documentElement.classList.toggle("theme-glass", value),
        glass,
      );
      await expect(card).toHaveCSS("backdrop-filter", glass ? /blur/ : /none/, {
        timeout: 1500,
      });
      await expect(input).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("保留这一行");
    }
  }
});
