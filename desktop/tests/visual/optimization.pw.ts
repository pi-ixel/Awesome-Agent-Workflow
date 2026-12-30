import { expect, test } from "@playwright/test";

test("能力优化的任务、配置和结果在双主题与三档字号保持布局", async ({
  page,
}) => {
  await page.goto("/tests/visual/optimization.html");
  await expect(
    page.getByRole("heading", { name: "能力优化", exact: true }),
  ).toBeVisible();
  for (const theme of ["theme-warm", ""])
    for (const size of [12, 14, 20]) {
      await page.evaluate(
        ({ theme, size }) => {
          document.documentElement.className = theme;
          document.documentElement.style.setProperty(
            "--ui-font-size",
            `${size}px`,
          );
        },
        { theme, size },
      );
      await page.getByRole("button", { name: "新建优化", exact: true }).click();
      await expect(
        page.getByRole("dialog", { name: "新建能力优化" }),
      ).toBeVisible();
      await expect(
        page.getByRole("spinbutton", { name: "最多轮次" }),
      ).toHaveValue("3");
      await expect(
        page.getByRole("spinbutton", { name: "时长上限" }),
      ).toHaveValue("");
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await page.getByRole("button", { name: /test-design/ }).click();
      await expect(
        page.getByRole("button", { name: "应用此版本" }),
      ).toBeEnabled();
      await page.getByRole("button", { name: "双栏对比", exact: true }).click();
      const before = page.getByLabel("修改前，独立横向滚动");
      const after = page.getByLabel("修改后，独立横向滚动");
      await expect(before).toBeVisible();
      await before.evaluate((node) => {
        node.scrollLeft = 100;
      });
      expect(await before.evaluate((node) => node.scrollLeft)).toBeGreaterThan(
        0,
      );
      expect(await after.evaluate((node) => node.scrollLeft)).toBe(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.getByRole("button", { name: "← 优化任务" }).click();
    }
});
