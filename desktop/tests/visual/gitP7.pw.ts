import { test, expect } from "@playwright/test";
for (const glass of [false, true])
  for (const theme of ["暖白", "暗夜"])
    test("窄屏分支操作与名称同行 " + theme + glass, async ({ page }) => {
      await page.setViewportSize({ width: 640, height: 720 });
      await page.goto(
        "/tests/visual/uiScaleFixture.html?git-navigation&git-cache",
      );
      await page.getByRole("button", { name: theme, exact: true }).click();
      if (glass) {
        await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
        await expect(page.getByRole("switch",{name:"玻璃效果"})).toBeChecked();
        const scale = page.getByRole("spinbutton", { name: "界面字号" });
        await scale.fill("18");
        await scale.press("Enter");
        await expect(scale).toHaveValue("18");
      }
      await page.getByText("缓存仓库", { exact: true }).press("ArrowDown");
      const trigger = page.getByRole("button", { name: "分支操作 main" });
      await expect(trigger).toBeVisible();
      const title = page.getByText("main", { exact: true }).first();
      expect(
        Math.abs(
          (await title.boundingBox())!.y - (await trigger.boundingBox())!.y,
        ),
      ).toBeLessThan(14);
      await trigger.click();
      await expect(
        page.getByRole("button", { name: "切换", exact: true }),
      ).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    });
