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

test("新建会话向上增高，文件栏改变宽度时按草稿折行并保留输入位置", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { input, button } = await openConversation(page, baseURL);
  const bottom = () => input.evaluate(el => el.getBoundingClientRect().bottom);
  const height = () => input.evaluate(el => el.getBoundingClientRect().height);
  await input.click();
  await expect(input).toHaveCSS("height", "40px");
  const baseline = await bottom();
  const text = "检查项目里的文件，保留当前会话。".repeat(12);
  await page.keyboard.insertText(text);
  await expect.poll(height).toBeGreaterThan(40);
  const narrow = await height();
  await expect.poll(bottom).toBeCloseTo(baseline, 0);
  await button("关闭右栏").click();
  await expect.poll(height).toBeLessThan(narrow);
  await expect(input).toHaveValue(text);
  await input.click();
  await input.press("Control+a");
  await input.press("Backspace");
  await expect(input).toHaveCSS("height", "40px");
});

test("工作台长稿保持底边，发送后恢复两行并跟随最新回复", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { input, button } = await openConversation(page, baseURL);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const bottom = () => input.evaluate(el => el.getBoundingClientRect().bottom);
  await input.click();
  const initial = await bottom();
  await page.keyboard.insertText("列出项目目录\n".repeat(50));
  await expect.poll(bottom).toBeCloseTo(initial, 0);
  await button("发送").click();
  await expect(page.getByText("PLAIN", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(input).toHaveCSS("height", "40px");
  const log = page.getByRole("log", { name: "消息流" });
  await input.click();
  await page.keyboard.insertText("下一段\n".repeat(12));
  await expect.poll(() => log.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  expect(errors).toEqual([]);
});

test("长草稿加入图片后保留完整缩略图、可编辑正文和发送操作", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { input, button } = await openConversation(page, baseURL);
  await input.click();
  await page.keyboard.insertText("请检查附件里的内容\n".repeat(50));
  const card = page.locator(".composer-card");
  const bottom = () => card.evaluate(el => el.getBoundingClientRect().bottom);
  await expect(card).toHaveCSS("height", "340px");
  const baseline = await bottom();
  await input.drop({ files: "src-tauri/icons/128x128.png" });
  const preview = button("预览 128x128.png");
  await expect(preview).toHaveCSS("height", "120px");
  await expect(preview).toBeInViewport({ ratio: 1 });
  await expect(card).toHaveCSS("height", "340px");
  await expect.poll(bottom).toBeCloseTo(baseline, 0);
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(button("发送")).toBeInViewport({ ratio: 1 });
  await input.drop({ files: "src-tauri/icons/32x32.png" });
  await expect(preview).toHaveCSS("height", "80px");
  await button("预览 32x32.png").hover();
  await button("移除 32x32.png").click();
  await expect(preview).toHaveCSS("height", "120px");
});

test("全屏浮窗收起仍展示草稿图片，展开和外点收起都保留输入位置", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { input, button } = await openConversation(page, baseURL);
  await input.drop({ files: "src-tauri/icons/128x128.png" });
  const preview = button("预览 128x128.png");
  await expect(preview).toBeVisible();
  await button("进入完整视图").click();
  const host = page.getByTestId("full-view-host");
  await expect(host).toHaveAttribute("data-floating", "collapsed");
  await expect(preview).toBeInViewport({ ratio: 1 });
  const bottom = () => input.evaluate(el => el.getBoundingClientRect().bottom);
  const baseline = await bottom();
  await input.click();
  await expect(host).toHaveAttribute("data-floating", "expanded");
  await page.keyboard.insertText("请查看图片");
  await expect(preview).toBeInViewport({ ratio: 1 });
  await page.locator(".cm-content:visible .cm-line").first().click();
  await expect(host).toHaveAttribute("data-floating", "collapsed");
  await expect(preview).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue("请查看图片");
  await expect.poll(bottom).toBeCloseTo(baseline, 0);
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

test("同项目切回原会话精确恢复文件树内的阅读位置", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90000);
  const { button, send } = await openConversation(page, baseURL);
  await send("修改登录页", "PLAIN");
  const divider = page.getByRole("separator", { name: "调整右栏宽度" });
  const position = async () => Math.round((await divider.boundingBox())!.x);
  const before = await position();
  await divider.hover();
  const bounds = (await divider.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(bounds.x + 72, bounds.y + 80, { steps: 8 });
  await page.mouse.up();
  await expect.poll(position).toBeGreaterThan(before + 40);
  const saved = await position();
  const editor = page.getByLabel("预览区").locator(".cm-editor").first();
  await expect(editor).toBeVisible();
  await button("P0-workspace").first().hover();
  await editor.locator(".cm-line").nth(3).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await button("P0-workspace").first().hover();
  await button("新建会话").last().click();
  await expect(page.locator('[data-edge-drawer="right"]')).not.toBeVisible();
  await send("修改首页", "PLAIN");
  const project = button("P0-workspace").first();
  if ((await project.getAttribute("aria-expanded")) === "false")
    await project.click();
  await page
    .locator('.workspace-sidebar [data-selection-key*="fixture-1"]')
    .click({ timeout: 7000 });
  await expect(editor.locator(".cm-activeLine")).toContainText("findNext");
  await expect
    .poll(async () => Math.abs((await position()) - saved))
    .toBeLessThan(3);
  await expect(button("移除本次编辑器引用")).toHaveCount(0);
});
