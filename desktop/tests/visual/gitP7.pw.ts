import {openGitPage} from "./gitOpenPage.ts";
import { test, expect } from "@playwright/test";
for (const glass of [false, true])
  for (const theme of ["暖白", "暗夜"])
    test("窄屏分支操作与名称同行 " + theme + glass, async ({ page }) => {
      await page.setViewportSize({ width: 640, height: 720 });
      await page.goto(
        "/tests/visual/uiScaleFixture.html?git-navigation&workspace",
      );
      await page.getByRole("button", { name: theme, exact: true }).click();
      if (glass) {
        await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
        await expect(
          page.getByRole("switch", { name: "玻璃效果" }),
        ).toBeChecked();
        const scale = page.getByRole("spinbutton", { name: "界面字号" });
        await scale.fill("18");
        await scale.press("Enter");
        await expect(scale).toHaveValue("18");
      }
      await openGitPage(page.locator("body"), "分支");
      const trigger = page.getByRole("button", { name: "分支操作 main" });
      await expect(trigger).toBeVisible();
      const title = trigger.locator("../..").getByText("main", { exact: true });
      expect(
        Math.abs(
          (await title.boundingBox())!.y - (await trigger.boundingBox())!.y,
        ),
      ).toBeLessThan(14);
      await trigger.click();
      await expect(
        page.getByRole("menuitem", { name: /切换|合并到|变基到|比较|删除/ }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    });
