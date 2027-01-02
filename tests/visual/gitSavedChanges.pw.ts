import {openGitPage} from "./gitOpenPage.ts";
import { test, expect } from "@playwright/test";

for (const theme of ["暖白", "暗夜"]) {
  test(
    "临时保存 · 列头筛选、文件差异和操作确认 " + theme,
    async ({ page }, info) => {
      await page.setViewportSize({ width: 1320, height: 910 });
      await page.goto(
        "/tests/visual/uiScaleFixture.html?git-navigation&workspace",
      );
      await page.getByRole("button", { name: theme, exact: true }).click();
      const panel = page.getByLabel("工作区示例");
      const button = (name: string) =>
        panel.getByRole("button", { name, exact: true });
      await openGitPage(panel,"临时保存");
      const first = button("远程仓库筛选与对齐");
      const firstFile = panel.getByText("GitList.tsx", { exact: true });
      await expect(firstFile).toBeVisible();
      for (const width of [728, 320]) {
        await panel.evaluate((el, w) => {
          el.style.width = w + "px";
          el.style.height = "551px";
        }, width);
        await panel.scrollIntoViewIfNeeded();
        await expect(button("提交历史")).toBeVisible();
        await expect(first).toHaveAttribute("aria-expanded", "true");
        await page.mouse.move(0, 0);
        const save = button("保存当前修改");
        await expect(save).toBeVisible();
        const refresh = button("刷新");
        const rect = (await refresh.boundingBox())!;
        await expect
          .poll(async () => Math.abs((await save.boundingBox())!.y - rect.y))
          .toBeLessThan(5);
        const row = first.locator("..");
        const height = (await row.boundingBox())!.height;
        expect(height).toBeGreaterThanOrEqual(36);
        expect(height).toBeLessThanOrEqual(40);
        const rowTwo = (await button("恢复会话时保留工作区").boundingBox())!;
        const rowThree = (await button("工具栏间距调整").boundingBox())!;
        expect(rowThree.y - rowTwo.y).toBeLessThanOrEqual(40);
        const tabBounds = (await button("提交历史").boundingBox())!;
        const bounds = (await panel.boundingBox())!;
        expect(tabBounds.x + tabBounds.width).toBeLessThanOrEqual(
          bounds.x + bounds.width,
        );
        expect(
          await row.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
        expect(
          await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
        await expect(button("按时间从旧到新")).toBeVisible({
          visible: width > 510,
        });
        await panel.screenshot({
          path: info.outputPath("list-" + width + ".png"),
          animations: "disabled",
        });
        await firstFile.click();
        await expect(panel).toContainText("align: 'start',");
        await expect(panel).not.toContainText(/diff --git|@@ -|\+ {2}align:/);
        await panel.screenshot({
          path: info.outputPath("diff-" + width + ".png"),
          animations: "disabled",
        });
        await button("下一个文件").click();
        await expect(
          panel.getByText("desktop/src/plugins/git/ui/RemotePanel.tsx", {
            exact: true,
          }),
        ).toBeVisible();
        await button("返回").click();
        await expect(firstFile).toBeVisible();
        await save.click();
        const dialog = page.getByRole("dialog", { name: "保存当前修改" });
        await expect(dialog.getByLabel("临时保存备注")).toBeVisible();
        await dialog.screenshot({
          path: info.outputPath("save-" + width + ".png"),
          animations: "disabled",
        });
        await dialog.getByText("取消", { exact: true }).click();
        await row
          .getByRole("button", { name: "恢复并保留", exact: true })
          .click();
        await expect(
          page.getByRole("dialog", { name: "恢复并保留" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
      }
      for (const [label, value] of [
        ["来源分支", "feature/git-panel"],
        ["备注", "筛选"],
      ] as const) {
        await button("筛选" + label).click();
        const input = page.getByLabel("按" + label + "筛选", { exact: true });
        await input.fill(value);
        await input.press("Enter");
      }
      await expect(button("窄栏下的分支选择器")).toHaveCount(0);
      await button("清除备注筛选").click();
      await expect(button("窄栏下的分支选择器")).toBeVisible();
      await expect(button("工具栏间距调整")).toHaveCount(0);
      await button("清除来源分支筛选").click();
      await expect(button("工具栏间距调整")).toBeVisible();
    },
  );
}
