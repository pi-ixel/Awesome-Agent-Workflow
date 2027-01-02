import { expect, test } from "@playwright/test";
import { color } from "./contrast.ts";

for (const theme of ["暖白", "暗夜"]) {
  test(
    theme + "：全局消息居中、合并，展开与窄屏不挤动标题栏",
    async ({ page, context }) => {
      await page.goto("/tests/visual/uiScaleFixture.html");
      await page.getByRole("button", { name: theme, exact: true }).click();
      const view = await context.newPage();
      await view.setViewportSize({ width: 940, height: 720 });
      await view.goto(
        "/tests/visual/uiScaleFixture.html?status-controls&secondary&notices",
      );
      const header = view
        .locator("header")
        .filter({ hasText: "Awesome-Agent-Workflow" });
      await expect(header).toBeVisible();
      const before = await header.boundingBox();
      await view.getByText("模拟连接超时").click();
      const host = view.locator("[data-toast-host]");
      await expect(host).toBeVisible();
      await host.hover();
      await expect(host).toHaveCSS("top", "60px");
      const rect = (await host.boundingBox())!;
      expect(rect.width).toBe(480);
      expect(rect.x).toBe(230);
      await view.getByText("连续通知").click();
      await expect(host.locator("[data-feedback-tone]")).toHaveCount(3);
      await expect(host).toContainText("× 3");
      await host.hover();
      // 入场动画会改变纵坐标，等通知就位后再记录展开前的基准位置。
      await host.evaluate(async (node) => {
        await Promise.all(
          node
            .getAnimations({ subtree: true })
            .filter(
              (a) =>
                a instanceof CSSAnimation && a.animationName === "toast-in",
            )
            .map((a) => a.finished),
        );
      });
      const shot = async (name: string) => {
        await view.screenshot({
          path: "out/feedback-" + theme + "-" + name + ".png",
          clip: {
            x: 0,
            y: 0,
            width: view.viewportSize()!.width,
            height: name === "stack" ? 330 : 450,
          },
        });
      };
      const action = host.getByRole("button", { name: "打开设置" });
      const disclosure = host.locator("summary");
      const baseline = (await action.boundingBox())!;
      const toggle = (await disclosure.boundingBox())!;
      expect(
        Math.abs(
          baseline.y + baseline.height / 2 - toggle.y - toggle.height / 2,
        ),
      ).toBeLessThan(1);
      await shot("stack");
      await host.getByText("查看详情").click();
      await expect(
        host.getByRole("button", { name: "复制详情" }),
      ).toBeVisible();
      expect(await header.boundingBox()).toEqual(before);
      await expect
        .poll(async () => Math.abs((await disclosure.boundingBox())!.y - toggle.y))
        .toBeLessThan(0.5);
      await shot("detail");
      const glass = page.getByRole("switch", { name: "玻璃效果", exact: true });
      const alert = host.getByRole("alert").first();
      await glass.press("Space");
      await expect(alert).toHaveCSS("backdrop-filter", /blur/);
      expect((await color(alert, "background-color"))[3]).toBeLessThan(0.7);
      await expect(host.getByText("查看详情")).toBeVisible();
      await glass.press("Space");
      await expect(alert).toHaveCSS("backdrop-filter", "none");
      await view.setViewportSize({ width: 380, height: 620 });
      await expect(host).toHaveCSS("width", "348px");
      expect(await host.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(
        true,
      );
      await host.getByText("打开设置").click();
      await expect(view.getByText("已打开设置")).toBeVisible();
      await expect(host.getByRole("alert")).toHaveCount(0);
    },
  );
}

test("项目索引卡片按已持久化进度展示，移入可操作，键盘可退出且不挤动工具栏", async ({ page }) => {
  await page.goto("/tests/visual/uiScaleFixture.html?status-controls&index-progress");
  const icon = page.getByRole("button", {name:"管理当前项目索引"});
  const card = page.getByRole("group", {name:"项目索引进度"});
  const bar = card.getByRole("progressbar", {name:"已持久化文件"});
  await expect(icon).toBeVisible();
  for (const width of [960, 320]) {
    await page.setViewportSize({ width, height: 480 });
    const start = await icon.boundingBox();
    await icon.hover();
    await expect(card).toBeVisible();
    await expect(card).toContainText("RuoYi-Vue");
    await expect(card).toContainText("183 / 286");
    await expect(bar).toHaveAttribute("aria-valuenow", "183");
    await expect(bar).toHaveAttribute("aria-valuemax", "286");
    const rect = (await card.boundingBox())!;
    expect(rect.y).toBeGreaterThanOrEqual(start!.y + start!.height);
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    const link = card.getByRole("button", {name:"管理索引"});
    await link.hover();
    expect((await bar.boundingBox())!.y).toBeLessThan((await link.boundingBox())!.y);
    expect(await icon.boundingBox()).toEqual(start);
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await page.getByRole("button", {name:"文件", exact:true}).click();
    await page.keyboard.press("Tab");
    await expect(icon).toBeFocused();
    await expect(card).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(icon).toBeFocused();
    await page.mouse.click(1, 1);
    await expect(icon).not.toBeFocused();
  }
});
