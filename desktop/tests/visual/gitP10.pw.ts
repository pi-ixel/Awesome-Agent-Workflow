import { test, expect } from "@playwright/test";
for (const theme of ["暖白", "暗夜"])
  test("窄屏分支删除确认可核对完整影响和取消 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto(
      "/tests/visual/uiScaleFixture.html?git-navigation&git-impact",
    );
    await page.getByRole("button", { name: theme, exact: true }).click();
    if (theme === "暗夜") {
      await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
      const scale = page.getByRole("spinbutton", { name: "界面字号" });
      await scale.fill("18");
      await scale.press("Enter");
    }
    await page.getByText("分支管理", { exact: true }).click();
    await page.getByLabel("目标分支").fill("topic");
    await page.getByText("删除", { exact: true }).click();
    const panel = page.getByRole("dialog");
    await expect(panel.getByText(/独有提交与文件/)).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "确认执行", exact: true }),
    ).toBeInViewport();
    expect(
      await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await panel.getByText("返回", { exact: true }).click();
    await expect(panel.getByLabel("目标分支")).toHaveValue("topic");
  });
