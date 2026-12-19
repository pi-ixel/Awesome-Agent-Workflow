import { test, expect } from "@playwright/test";
for (const warm of [true, false])
  for (const glass of [true, false]) {
    test(`Git 工作区 · ${warm ? "暖白" : "暗夜"} · 玻璃${glass ? "开启" : "关闭"}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(
        "/tests/visual/uiScaleFixture.html?git-navigation&workspace",
      );
      const panel = page.getByLabel("工作区示例");
      await expect(panel.getByLabel("变更与提交")).toBeVisible();
      await page.evaluate(
        ({ warm, glass }) => {
          const root = document.documentElement;
          root.classList.toggle("theme-warm", warm);
          root.classList.toggle("theme-glass", glass);
          root.style.setProperty("--ui-font-size", glass ? "18px" : "14px");
        },
        { warm, glass },
      );
      const size = async (w: number) =>
        panel.evaluate((p, w) => {
          p.style.width = w + "px";
          p.style.maxWidth = "none";
        }, w);
      await size(694);
      await expect(panel.getByLabel("Git 统一差异")).toBeVisible();
      await expect(panel.getByText("提交并推送")).toBeDisabled();
      await panel.getByLabel("变更与提交").locator("label").first().click();
      await panel.getByLabel("提交信息").fill("保留草稿");
      await panel.getByText("放大", { exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "放大提交工作区" });
      await expect(dialog.getByLabel("提交信息")).toHaveValue("保留草稿");
      await dialog.getByText("还原", { exact: true }).click();
      await expect(dialog).toBeHidden();
      await size(430);
      await expect(panel.getByLabel("变更与提交")).toBeHidden();
      await panel.getByRole("button", { name: /文件与提交/ }).click();
      await expect(panel.getByLabel("提交信息")).toHaveValue("保留草稿");
      await expect(
        panel.getByLabel("变更与提交").getByRole("checkbox").first(),
      ).toBeChecked();
      await panel.getByText("返回差异").click();
      await expect(panel.getByLabel("Git 统一差异")).toBeVisible();
      await size(1114);
      await expect(panel.getByLabel("Git 左右差异")).toBeVisible();
      await panel.getByText("分支", { exact: true }).click();
      const last = panel.getByLabel("分支操作 topic");
      await expect(last).toBeVisible();
      const before = await last.boundingBox();
      const trigger = panel.getByLabel("分支操作 develop");
      await trigger.click();
      const menu = panel.getByRole("group", { name: "develop 的分支操作" });
      await expect(menu).toBeVisible();
      expect((await last.boundingBox())?.y).toBe(before?.y);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  }
