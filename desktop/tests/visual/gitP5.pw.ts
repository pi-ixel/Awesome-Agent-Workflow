import { test, expect } from "@playwright/test";
for (const theme of ["暖白", "暗夜"])
  test("批量操作 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto(
      "/tests/visual/uiScaleFixture.html?git-navigation&batch",
    );
    await page.getByRole("button", { name: theme, exact: true }).click();
    const start = Date.now();
    await page
      .getByText("批量操作", { exact: true })
      .first()
      .click({ timeout: 6000 });
    const dialog = page.getByRole("dialog", { name: "批量 Git 操作" });
    await expect(dialog.getByRole("checkbox")).toHaveCount(100);
    console.log("100 repos ms", Date.now() - start);
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    const checkbox = dialog.getByRole("checkbox").first();
    await dialog.locator("label").filter({has:page.getByRole("checkbox")}).first().click();
    await expect(checkbox).toBeChecked();
    await dialog.getByText("执行 Fetch").click();
    await expect(dialog.getByText("成功")).toBeVisible();
  });
