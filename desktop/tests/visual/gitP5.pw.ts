import { test, expect } from "@playwright/test";
for (const theme of ["暖白", "暗夜"])
  test("批量操作 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&batch");
    await page.getByRole("button", { name: theme, exact: true }).click();
    const start = Date.now();
    await page
      .getByText("批量操作", { exact: true })
      .first()
      .click({ timeout: 6000 });
    const dialog = page.getByRole("dialog", { name: "批量 Git 操作" });
    await expect(dialog.getByRole("checkbox")).toHaveCount(100);
    console.log("100 repos ms", Date.now() - start);
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    const checkbox = dialog.getByRole("checkbox").first();
    await dialog
      .locator("label")
      .filter({ has: page.getByRole("checkbox") })
      .first()
      .click();
    await expect(checkbox).toBeChecked();
    await dialog.getByText("执行 Fetch").click();
    await expect(dialog.getByText("成功")).toBeVisible();
  });

for (const theme of ["暖白", "暗夜"])
  test("SSH 审查 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&ssh");
    await page.getByRole("button", { name: theme, exact: true }).click();
    const panel = page.getByLabel("Git 文件导航示例");
    await expect(
      panel.getByRole("button", { name: /文件与提交/ }),
    ).toBeVisible();
    await panel.getByRole("button", { name: /^选择分支 / }).click();
    await expect(panel.getByText("提交历史", { exact: true })).toBeVisible();
    await expect(panel.getByText("搁置", { exact: true })).toBeVisible();
    await page.getByText("feature/ssh", { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "分支管理" });
    await expect(dialog.getByText("切换 · feature/ssh")).toBeVisible();
    await dialog.getByText("切换", { exact: true }).click();
    await expect(
      dialog.getByText("切换远程工作区至 feature/ssh"),
    ).toBeVisible();
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await dialog.getByRole("button", { name: "确认执行" }).click();
    await expect(dialog).toBeHidden();
    await panel.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: "获取远程更新" }).click();
    const toggle = page.getByRole("checkbox", { name: /每 10 分钟自动获取/ });
    await expect(toggle).toBeChecked();
    await toggle.press("Space");
    await expect(toggle).not.toBeChecked();
  });

for (const theme of ["暖白", "暗夜"])
  test("新建工作树和取消克隆 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&trees");
    await page.getByRole("button", { name: theme, exact: true }).click();
    const panel = page.getByLabel("项目 Git 操作");
    await panel.getByText("工作树", { exact: true }).click({ timeout: 4000 });
    await panel.getByText("统计大小").click();
    await expect(panel.getByText(/21 B/)).toBeVisible();
    await panel.getByLabel("新分支").fill("topic");
    await panel.getByText("创建并打开").click();
    await expect(panel.getByText("授权执行一次")).toBeVisible();
    await panel.getByText("从 Git 克隆").click();
    await panel.getByLabel("仓库地址").fill("https://example.org/repo.git");
    await panel.getByText("选择父目录").click();
    await panel.getByText("克隆", { exact: true }).click();
    await expect(panel.getByText("接收对象 42%")).toBeVisible();
    await panel.getByText("取消克隆").click();
    await expect(panel.getByText("已取消克隆")).toBeVisible();
    expect(
      await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  });
