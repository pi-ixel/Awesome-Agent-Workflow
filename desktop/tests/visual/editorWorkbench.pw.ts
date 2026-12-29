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
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  const search = page.getByRole("dialog", { name: "全局搜索" });
  await expect(search.locator('input[aria-label="全局搜索"]')).toBeFocused();
  const toolbar = search.getByRole("toolbar", { name: "搜索分类" });
  await expect(toolbar).toBeVisible();
  await expect(search).toHaveCSS("width", "560px");
  const searchBox = await search.evaluate((panel) => ({
    width: (panel as HTMLElement).offsetWidth,
    height: panel.getBoundingClientRect().height,
    background: getComputedStyle(panel.parentElement!).backgroundColor,
  }));
  expect(searchBox.width).toBeCloseTo(560, 0);
  expect(searchBox.height).toBeLessThan(480);
  expect(searchBox.background).toBe("rgba(0, 0, 0, 0)");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect(page.locator(".cm-content:visible").first()).toBeFocused();
  await page.keyboard.type("Z");
  await expect(target).toContainText("Z");
  await expect(lines.first()).toHaveText("package example;");
  await button("设置").click();
  await expect(button("关闭设置")).toBeVisible();
  await button("关闭设置").click();
  await text("Other.java").first().click();
  await expect(lines.first()).toHaveText("class Other {}");
  const param = page.locator(".cm-content:visible .aaw-javadoc .aaw-doc-param");
  await expect(param).toHaveText("user");
  const source = await param.evaluate((node) => ({
    color: getComputedStyle(node).color,
    prose: getComputedStyle(node.parentElement!).color,
  }));
  expect(source.color).not.toBe(source.prose);
  await button("进入完整视图").click();
  await expect(button("退出全屏视图")).toBeVisible();
  await button("渲染文档注释").click();
  const card = page.locator(".cm-content:visible .aaw-doc-card");
  await expect(card).toContainText("用户列表");
  await expect(card.locator(".aaw-doc-param")).toHaveText("user");
  const row = page.locator('.cm-content:visible .cm-line[data-file-line="3"]');
  expect(Math.abs((await card.boundingBox())!.y - (await row.boundingBox())!.y)).toBeLessThan(3);
  const geometry = await card.evaluate((el) => {
    const rect = (text: string) => {
      const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (nodes.nextNode()) {
        const offset = nodes.currentNode.textContent!.indexOf(text);
        if (offset < 0) continue;
        const range = document.createRange();
        range.setStart(nodes.currentNode, offset);
        range.setEnd(nodes.currentNode, offset + text.length);
        // The description may wrap. Compare only the start of its first line.
        const { left, right, top } = range.getClientRects()[0]!;
        return { left, right, top };
      }
      throw Error(text);
    };
    return { label: rect("参数"), name: rect("user"), desc: rect("用户信息"), result: rect("用户列表") };
  });
  expect(geometry.name.left - geometry.label.right).toBeGreaterThan(10);
  expect(geometry.desc.left - geometry.name.right).toBeGreaterThan(8);
  expect(Math.abs(geometry.name.left - geometry.result.left)).toBeLessThan(1);
  expect(Math.abs(geometry.name.top - geometry.desc.top)).toBeLessThan(4);
  await button("显示注释源码").click();
  await expect(param).toHaveText("user");
  await button("退出全屏视图").click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await button("渲染文档注释").click();
  await expect(card.locator(".aaw-doc-param")).toHaveText("user");
  await expect.poll(() => row.evaluate((el) => el.clientWidth)).toBeLessThan(180);
  expect(Math.abs((await card.boundingBox())!.y - (await row.boundingBox())!.y)).toBeLessThan(3);
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await button("显示注释源码").click();
  await expect(param).toHaveText("user");
  await page.setViewportSize({ width: 1600, height: 900 });
  await text("SysUserMapper.java").first().click();
  await expect(target).toContainText("Z");
});
