import { expect, test } from "@playwright/test";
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
