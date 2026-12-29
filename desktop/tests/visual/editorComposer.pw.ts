import { expect, test, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block", viewport: { width: 1600, height: 900 } });

async function quoteSelection(page: Page) {
  const point = await page.evaluate(() => {
    const run = Array.from(document.getSelection()!.getRangeAt(0).getClientRects())
      .find(rect => rect.width > 8 && rect.height > 0)!;
    return { x: run.x + run.width / 2, y: run.y + run.height / 2 };
  });
  await page.mouse.click(point.x, point.y, { button: "right" });
  await page.getByRole("menuitem", { name: "引用到聊天", exact: true }).click();
}

async function openConversation(page: Page, baseURL: string | undefined, mode = "") {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.fallback() : route.abort(),
  );
  await page.goto("/tests/visual/editorComposer.html" + mode);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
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
  await button("新建会话").last().click();
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await page.getByText("SysUserMapper.java", { exact: true }).first().click();

  const input = page.getByLabel("消息输入框");
  const reference = button("移除本次编辑器引用");
  const select = async (line: number) => {
    await page.locator(".cm-content:visible .cm-line").nth(line - 1).click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await expect(reference).toHaveCount(0);
    await quoteSelection(page);
    await expect(page.getByText("SysUserMapper.java · 选区 L" + line + "–" + line, { exact: true })).toBeVisible();
  };
  const send = async (message: string, reply: string) => {
    await input.fill(message);
    await button("发送").click();
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
    await expect(reference).toHaveCount(0);
    await expect(input).toHaveValue("");
  };
  return { select, send, reference, input, button };
}

test("窄屏查找手动选区引用后，关闭按钮可点且已添加的引用保留", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1028, height: 750 });
  const { button, reference } = await openConversation(page, baseURL);
  const line = page.locator('.cm-content:visible .cm-line[data-file-line="3"]');
  await line.click({ position: { x: 32, y: 5 } });
  await page.keyboard.press("Control+f");
  const query = page.getByPlaceholder("搜索当前文件");
  await query.fill("findFirst");
  await expect(line.locator(".cm-searchMatch-selected").first()).toBeVisible();
  await line.click({ position: { x: 32, y: 5 } });
  const box = (await line.boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height - 5, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString().trim())).toBe("void findFirst();");
  await expect(reference).toHaveCount(0);
  await quoteSelection(page);
  await expect(reference).toBeVisible();
  const close = button("关闭查找");
  const hit = await close.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return { hit: el.contains(target), x: rect.x, width: rect.width, dock: el.closest('[data-file-find]')?.getBoundingClientRect(), viewport: innerWidth };
  });
  expect(hit, JSON.stringify(hit)).toMatchObject({ hit: true });
  await close.click();
  await expect(query).toHaveCount(0);
  await expect(reference).toBeVisible();
});

test("引用只随本次消息发送，重新选择代码后可再次发送", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { select, send } = await openConversation(page, baseURL);
  await select(3);
  await send("解释这个方法", "FIRST");
  await send("继续", "PLAIN");
  await select(4);
  await send("解释另一个方法", "NEXT");
});

test("引用被排除规则拒绝后保留输入和选区，移除引用可按原消息发送", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { input, reference, select, button } = await openConversation(page, baseURL, "?reject");
  await select(3);
  await input.fill("保留我的问题");
  await button("发送").click();
  await expect(page.getByText("当前代码引用已不可用，移除或重新选择后再发送")).toBeVisible();
  await expect(input).toHaveValue("保留我的问题");
  await expect(reference).toBeVisible();
  await reference.click();
  await button("发送").click();
  await expect(page.getByText("PLAIN", { exact: true })).toBeVisible();
  await expect(page.getByText("FIRST", { exact: true })).toHaveCount(0);
  await expect(input).toHaveValue("");
});

test("双击不会引用，右键和拖放已有选区分别主动引用", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { input, reference } = await openConversation(page, baseURL);
  const line = page.locator(".cm-content:visible .cm-line").nth(2);
  const box = (await line.boundingBox())!;
  const x = box.x + 60;
  const y = box.y + 9;
  await page.mouse.dblclick(x, y);
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString().length)).toBeGreaterThan(0);
  await expect(reference).toHaveCount(0);
  await page.mouse.click(x, y, { button: "right" });
  const menu = page.getByRole("menu", { name: "选区操作" });
  const items = menu.locator("[data-menu-item], [role=separator]");
  await expect(menu).toBeVisible();
  expect(await items.evaluateAll(nodes => nodes.slice(-3).map(node => node.getAttribute("data-menu-item"))))
    .toEqual([null, "quote", "annotation"]);
  await expect(menu.getByRole("menuitem", { name: /引用到聊天/ })).not.toContainText("Ctrl+Enter");
  await page.getByRole("menuitem", { name: /引用到聊天/ }).click();
  await expect(reference).toBeVisible();
  await reference.click();
  await page.mouse.click(x, y);
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await expect(reference).toHaveCount(0);
  const to = (await input.boundingBox())!;
  await page.mouse.move(x, y);
  await page.waitForTimeout(600);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 10, { steps: 18 });
  await page.mouse.move(to.x + 22, to.y + 11);
  await page.mouse.up();
  await expect(reference).toBeVisible();
  await expect(input).toHaveValue("");
});

test("原生菜单受抑时右键可用，选区外与空行不会沿用旧选区，Ctrl+Enter 不引用", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { reference } = await openConversation(page, baseURL);
  const line = page.locator(".cm-content:visible .cm-line").nth(2);
  const menu = page.getByRole("menu", { name: "选区操作" });
  const point = await line.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const index = walker.currentNode.textContent?.indexOf("void") ?? -1;
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(walker.currentNode, index);
      range.setEnd(walker.currentNode, index + 4);
      const word = range.getBoundingClientRect();
      const row = el.getBoundingClientRect();
      return { x: word.left - row.left + word.width / 2, y: word.top - row.top + word.height / 2 };
    }
    throw Error("未找到方法返回类型");
  });
  await line.click({ button: "right", position: point });
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-menu-item="copy"]')).toBeDisabled();
  await expect(menu.locator('[data-menu-item="all"]')).toBeEnabled();
  await page.keyboard.press("Escape");
  await line.dblclick({ position: point });
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("void");
  await line.click({ button: "right", position: { x: 140, y: 8 } });
  await expect(menu.locator('[data-menu-item="quote"]')).toBeDisabled();
  await page.keyboard.press("Escape");
  await line.dblclick({ position: point });
  await page.keyboard.press("Control+Enter");
  await expect(reference).toHaveCount(0);
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  const current = page.locator(".cm-content:visible .cm-activeLine").first();
  await expect(current).toHaveText("");
  await current.click({ button: "right", position: point });
  await expect(menu.locator('[data-menu-item="paste"]')).toBeEnabled();
  await expect(menu.locator('[data-menu-item="quote"]')).toBeDisabled();
});
