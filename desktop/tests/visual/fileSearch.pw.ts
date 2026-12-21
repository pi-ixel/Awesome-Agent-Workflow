import { expect, test } from "@playwright/test";

test("文件搜索滚动到末端继续分页，换词后可定位最后一项", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 780 });
  await page.goto(
    "/tests/visual/layoutMotionFixture.html?virtual-tree&search-pages",
  );
  await page.getByRole("button", { name: "打开文件栏" }).click();
  const input = page.getByRole("searchbox", { name: "搜索文件" });
  await input.fill("发布检查项");
  const tree = page.getByRole("tree", { name: "layout-motion" });
  const scroll = tree.locator("..");
  await expect(tree.getByText(/发布检查项-001/).first()).toBeVisible();
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollHeight))
    .toBeGreaterThan(6000);
  for (const expected of [12000, 15500]) {
    await scroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollHeight))
      .toBeGreaterThan(expected);
  }
  await scroll.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(tree.getByText(/发布检查项-600/).first()).toBeVisible();
  await input.fill("600.md");
  await expect(tree.getByRole("treeitem")).toHaveCount(1);
  await expect(tree.getByText(/发布检查项-600/).first()).toBeVisible();
});
