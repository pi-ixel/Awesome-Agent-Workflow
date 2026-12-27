import { expect, test } from "@playwright/test";

test("工作台保留未保存的代码并允许打开设置和切换文件", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto("/tests/visual/editorWorkbench.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const text = (value: string) => page.getByText(value, { exact: true });
  const manual = button("手动输入身份登录");
  const first = page.locator("input:visible").first();
  await expect(first.or(manual).first()).toBeVisible({ timeout: 60_000 });
  if (await manual.isVisible()) await manual.click();
  await first.fill("离线测试");
  await page.locator("input:visible").nth(1).fill("100001");
  await button("登录").click();
  await button("添加项目").click();
  await button("添加文件夹").click();
  await button("创建项目").click();
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await text("SysUserMapper.java").first().click();
  const lines = page.locator(".cm-content:visible .cm-line");
  const target = lines.nth(11);
  await expect(target).toContainText("find9()");
  await target.click({ position: { x: 55, y: 8 } });
  await page.keyboard.type("Z");
  await expect(target).toContainText("Z");
  await expect(lines.first()).toHaveText("package example;");
  await button("设置").click();
  await expect(button("关闭设置")).toBeVisible();
  await button("关闭设置").click();
  await text("Other.java").first().click();
  await expect(lines.first()).toHaveText("class Other {}");
  await text("SysUserMapper.java").first().click();
  await expect(target).toContainText("Z");
});
