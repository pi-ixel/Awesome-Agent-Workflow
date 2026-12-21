import { test, expect } from "@playwright/test";
for (const theme of ["暖白", "暗夜"])
  test("批量确认显示真实切换目标与进度 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&batch");
    await page.getByRole("button", { name: theme, exact: true }).click();
    if (theme === "暗夜") {
      await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
      const scale = page.getByRole("spinbutton", { name: "界面字号" });
      await scale.fill("18");
      await scale.press("Enter");
    }
    await page.getByText("批量操作", { exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "批量 Git 操作" });
    await dialog
      .locator("label")
      .filter({ has: page.getByRole("checkbox") })
      .nth(1)
      .click();

    await dialog.getByText("切换分支", { exact: true }).click();
    await dialog.getByRole("button",{name:"目标分支"}).click();
    await page.getByRole("option",{name:"team/review"}).click();
    await dialog.getByText("预览切换").click();
    await dialog.screenshot({path:"out/batch-"+theme+".png"});
    await expect(dialog.getByText(/main → team\/review/)).toHaveCount(
      1,
      { timeout: 1200 },
    );
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await dialog.getByText("确认切换分支").click();
    await expect(dialog.getByText("已处理 1 / 1")).toBeVisible();
    await expect(dialog.getByText("成功", { exact: true })).toHaveCount(1, {
      timeout: 1000,
    });
  });
