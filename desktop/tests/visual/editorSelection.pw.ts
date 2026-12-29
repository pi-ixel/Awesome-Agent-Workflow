import { expect, test, type Page } from "@playwright/test";

type Box = { x: number; y: number; width: number; height: number };

// Sample the pixels actually painted underneath the tokens. The most frequent
// colour excludes glyphs, antialiasing and the edges of the selection.
async function backgrounds(page: Page, boxes: Box[]) {
  const png = await page.screenshot({ scale: "css" });
  return page.evaluate(async ({ image, boxes }) => {
    const bytes = Uint8Array.from(atob(image), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const backgrounds = boxes.map(({ x, y, width, height }) => {
      const { data } = context.getImageData(x + 2, y + 1, width - 4, height - 2);
      const counts = new Map<number, number>();
      let best = 0, max = 0;
      for (let i = 0; i < data.length; i += 4) {
        const key = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!;
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        if (count > max) { best = key; max = count; }
      }
      return [best >> 16, (best >> 8) & 255, best & 255];
    });
    const { x, y, width, height } = boxes[2]!;
    const token = document.elementFromPoint(x + width / 2, y + height / 2)!;
    context.fillStyle = getComputedStyle(token).color;
    context.fillRect(0, 0, 1, 1);
    const ink = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    return { backgrounds, ink };
  }, { image: png.toString("base64"), boxes });
}

const distance = (a: number[], b: number[]) =>
  Math.hypot(...a.map((channel, i) => channel - b[i]!));

function luminance(rgb: number[]) {
  return rgb.reduce((sum, c, i) => {
    const s = c / 255;
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][i]!;
  }, 0);
}

for (const [mode, scale] of [["edit", 1], ["read", 1.25]] as const) {
  test.describe(mode, () => {
    test.use({ deviceScaleFactor: scale, viewport: { width: 1360, height: 880 } });
    for (const light of [true, false]) {
      test("第 21 行参数类型的选区清晰区别于同名匹配和行底色 " + (light ? "浅色" : "深色"), async ({ page }) => {
        await page.goto("/tests/visual/fileWrapFixture.html?selection=" + mode);
        await page.evaluate(warm => document.documentElement.classList.toggle("theme-warm", warm), light);
        const view = page.locator("[data-source-editor] .cm-editor").first();
        const line = view.locator('.cm-line[data-file-line="21"]');
        await expect(line).toContainText("selectUserList(SysUser sysUser)");
        expect(await view.locator(".cm-content").evaluate(el => (el as HTMLElement).isContentEditable)).toBe(mode === "edit");
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await line.scrollIntoViewIfNeeded();
        const readBoxes = () => line.evaluate(el => {
          const words = [];
          const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          while (nodes.nextNode()) {
            const text = nodes.currentNode;
            for (const match of text.textContent!.matchAll(/public|SysUser/g)) {
              const range = document.createRange();
              range.setStart(text, match.index);
              range.setEnd(text, match.index + match[0].length);
              const { x, y, width, height } = range.getBoundingClientRect();
              words.push({ x, y, width, height });
            }
          }
          return words;
        });
        const boxes = await readBoxes();
        expect(boxes).toHaveLength(3);
        const { x, y, width, height } = boxes[2]!;
        const mid = y + height / 2;
        const selected = () => page.evaluate(() => window.getSelection()?.toString());
        const check = async () => {
          const { backgrounds: colors, ink } = await backgrounds(page, boxes);
          const [row, match, active] = colors;
          const fg = luminance(ink), bg = luminance(active!);
          const contrast = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
          const description = JSON.stringify({ row, match, active, ink, contrast });
          console.log("Editor selection", mode, scale, light ? "light" : "dark", description);
          expect(contrast, description).toBeGreaterThan(3);
          expect(distance(active!, row!), description).toBeGreaterThan(50);
          expect(distance(active!, row!), description).toBeGreaterThan(distance(match!, row!) + 14);
          expect(distance(active!, match!), description).toBeGreaterThan(35);
        };
        await page.mouse.move(x + 1, mid);
        await page.mouse.down();
        await page.mouse.move(x + width - 1, mid, { steps: 10 });
        await expect.poll(selected).toBe("SysUser");
        await page.mouse.up();
        const comment = page.getByRole("menuitem", { name: "添加批注", exact: true });
        await expect(page.getByRole("button", { name: "批注", exact: true })).toBeVisible();
        await expect(view.locator(".cm-selectionMatch").first()).toBeVisible();
        await check();
        await page.getByRole("button", { name: "搜索文件", exact: true }).first().focus();
        await expect(view.locator(".cm-content")).not.toBeFocused();
        await check();
        await page.getByRole("button", { name: "搜索文件", exact: true }).first().click();
        const query = page.getByPlaceholder("搜索当前文件");
        await expect(query).toHaveValue("SysUser");
        await expect(line.locator(".cm-searchMatch-selected")).toHaveText("SysUser");
        const bar = page.getByRole("dialog", { name: "文件查找" });
        const dock = (await bar.boundingBox())!;
        const editorRect = (await view.boundingBox())!;
        expect(Math.abs(dock.width - editorRect.width)).toBeLessThanOrEqual(2);
        expect(dock.y + dock.height).toBeLessThanOrEqual(editorRect.y + 1);
        const findMenu = bar.getByLabel("更多查找选项");
        await expect(findMenu.locator("svg:visible circle")).toHaveCount(1);
        const controls = [findMenu, query, bar.getByLabel("在选区中搜索"), bar.getByLabel("关闭查找")];
        let previousRight = dock.x;
        for (const control of controls) {
          const rect = (await control.boundingBox())!;
          expect(rect.x).toBeGreaterThanOrEqual(previousRight);
          previousRight = rect.x + rect.width;
          expect(Math.abs(rect.y + rect.height / 2 - (dock.y + dock.height / 2))).toBeLessThan(2);
        }
        const searchBoxes = await readBoxes();
        expect(searchBoxes).toHaveLength(3);
        const { backgrounds: search } = await backgrounds(page, searchBoxes);
        expect(distance(search[2]!, search[0]!)).toBeGreaterThan(50);
        await query.press("Escape");
        await expect(query).toBeHidden();
        await page.mouse.click(boxes[0]!.x + 3, mid);
        await page.mouse.dblclick(x + width / 2, mid);
        await expect.poll(selected).toBe("SysUser");
        await expect(page.getByRole("button", { name: "批注", exact: true })).toBeVisible();
        await check();
        await page.mouse.click(x + width / 2, mid, {button:"right"});
        const menu = page.getByRole("menu", { name: "选区操作" });
        await expect(menu).toBeVisible();
        await expect.poll(() => menu.evaluate(el => el.getAnimations().length)).toBe(0);
        const items = menu.getByRole("menuitem");
        const commands = await items.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-menu-item")));
        expect(commands).toEqual(["cut", "copy", "paste", "all", "annotation"]);
        await expect(items.first()).toBeEnabled({ enabled: mode !== "read" });
        await expect(items.nth(2)).toBeEnabled({ enabled: mode !== "read" });
        await expect(menu.getByRole("separator")).toHaveCount(1);
        expect(Math.abs((await menu.boundingBox())!.width - 256)).toBeLessThan(2);
        await expect(items.first()).toContainText("Ctrl+X");
        expect((await items.first().boundingBox())!.height).toBeGreaterThanOrEqual(32);
        await comment.click();
        await expect(page.getByRole("dialog", { name: "文档批注" }).locator("blockquote")).toHaveText("SysUser");
      });
    }
  });
}

test("文件查找宽栏按定稿排列，窄栏收纳时保留查找范围和所有命令", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto("/tests/visual/fileWrapFixture.html?selection=edit");
  const panel = page.getByLabel("日志预览");
  await panel.evaluate(el => el.style.width = "778px");
  await panel.getByRole("button", { name: "搜索文件", exact: true }).click();
  const bar = panel.getByRole("dialog", { name: "文件查找" });
  const button = (name: string) => bar.getByRole("button", { name, exact: true });
  const query = bar.getByPlaceholder("搜索当前文件");
  await query.fill("SysUser");
  const menu = button("更多查找选项");
  const scope = button("在选区中搜索");
  await expect(menu.locator("svg:visible circle")).toHaveCount(1);
  await expect(button("全词匹配").locator("u")).toHaveText("W");
  await expect(button("区分大小写")).toHaveText("Aa");
  await expect(button("正则表达式")).toHaveText(".*");
  await expect(scope).toBeDisabled();
  const bounds = (await bar.boundingBox())!;
  expect(Math.abs(bounds.height - 38)).toBeLessThanOrEqual(1);
  const controls = [button("替换"), menu, query, button("区分大小写"), button("全词匹配"),
    button("正则表达式"), scope, bar.locator("[aria-live]"), button("上一个结果"),
    button("下一个结果"), button("关闭查找")];
  let right = bounds.x;
  for (const control of controls) {
    const rect = (await control.boundingBox())!;
    expect(rect.x).toBeGreaterThanOrEqual(right);
    expect(Math.abs(rect.y + rect.height / 2 - bounds.y - bounds.height / 2)).toBeLessThan(2);
    if (control !== query && control !== controls[7]) {
      expect(Math.abs(rect.width - 27)).toBeLessThanOrEqual(1);
      expect(Math.abs(rect.height - 28)).toBeLessThanOrEqual(1);
    }
    expect(rect.x - right).toBeLessThanOrEqual(9);
    right = rect.x + rect.width;
  }
  expect(Math.abs(bounds.x + bounds.width - right - 8)).toBeLessThanOrEqual(1);
  await menu.click();
  await expect(page.getByRole("menuitem", { name: "选中全部匹配" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await panel.evaluate(el => el.style.width = "300px");
  await expect(menu.locator("svg:visible circle")).toHaveCount(3);
  await expect(button("全词匹配")).toBeHidden();
  await expect(scope).toBeVisible();
  await expect(query).toHaveValue("SysUser");
  await expect(button("关闭查找")).toBeInViewport();
  expect((await bar.boundingBox())!.height).toBe(bounds.height);
  await menu.click();
  for (const name of ["全词匹配", "区分大小写", "正则表达式"])
    await expect(page.getByRole("menuitemcheckbox", { name })).toBeVisible();
  await page.getByRole("menuitemcheckbox", { name: "区分大小写" }).click();
  await panel.evaluate(el => el.style.width = "778px");
  await expect(button("区分大小写")).toHaveAttribute("aria-pressed", "true");
});

for (const scale of [1, 1.25]) {
  test.describe("替换栏缩放 " + scale, () => {
    test.use({ deviceScaleFactor: scale });
    test("极窄替换保留输入宽度与两个操作，替换后可撤销", async ({ page }) => {
      await page.goto("/tests/visual/fileWrapFixture.html?selection=edit");
      const panel = page.getByLabel("日志预览");
      await panel.getByRole("button", { name: "搜索文件", exact: true }).click();
      const bar = panel.getByRole("dialog", { name: "文件查找" });
      const button = (name: string) => bar.getByRole("button", { name, exact: true });
      const query = bar.getByPlaceholder("搜索当前文件");
      await query.fill("SysUser");
      await button("替换").click();
      const replacement = bar.getByPlaceholder("替换为");
      const current = button("替换当前");
      const all = button("全部替换");
      for (const width of [778, 158]) {
        await panel.evaluate((el, w) => el.style.width = w + "px", width);
        const bounds = (await bar.boundingBox())!;
        const field = (await replacement.boundingBox())!;
        expect(field.width).toBeGreaterThan(width === 158 ? 128 : 500);
        for (const control of [current, all]) {
          const rect = (await control.boundingBox())!;
          expect(rect.x).toBeGreaterThanOrEqual(bounds.x);
          expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.x + bounds.width);
          if (width === 158) expect(rect.y).toBeGreaterThanOrEqual(field.y + field.height);
          else expect(Math.abs(rect.y + rect.height / 2 - field.y - field.height / 2)).toBeLessThan(2);
          await control.click({ trial: true });
        }
      }
      await replacement.fill("Member");
      await query.press("ArrowDown");
      const count = bar.locator("[aria-live]");
      await expect(count).toHaveText(/\/4$/);
      await current.click();
      await expect(count).toHaveText(/\/3$/);
      await all.click();
      await expect(count).toHaveText("0/0");
      await panel.locator(".cm-content").click();
      await page.keyboard.press("Control+z");
      await expect(count).toHaveText(/\/3$/);
      await page.keyboard.press("Control+z");
      await expect(count).toHaveText(/\/4$/);
    });
  });
}

test("查找期间在视口内部拖选不会触发边缘自动滚动", async ({ page }) => {
  await page.goto("/tests/visual/fileWrapFixture.html?selection=drag");
  const editor = page.locator("[data-source-editor] .cm-editor").first();
  const scroll = editor.locator(".cm-scroller");
  const row = (n: number) => editor.locator('.cm-line[data-file-line="' + n + '"]');
  await expect(row(10)).toBeVisible();
  await page.getByRole("button", { name: "搜索文件", exact: true }).first().click();
  await expect(page.getByPlaceholder("搜索当前文件")).toBeFocused();
  const viewport = (await scroll.boundingBox())!;
  const panel = await editor.locator(".cm-panels-bottom").evaluate(el => el.getBoundingClientRect().top);
  expect(Math.abs(panel - viewport.y - viewport.height)).toBeLessThanOrEqual(1);
  const start = (await row(10).boundingBox())!, end = (await row(13).boundingBox())!;
  const before = await scroll.evaluate(el => el.scrollTop);
  expect(await scroll.evaluate(el => el.scrollHeight)).toBeGreaterThan(viewport.height);
  await page.mouse.move(start.x + 12, start.y + start.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(end.x + 32, end.y + end.height / 2, { steps: 8 });
    await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toContain("\n");
    // Hold through multiple CM drag auto-scroll ticks even on a fast runner.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 350)));
    expect(await scroll.evaluate(el => el.scrollTop)).toBe(before);
  } finally {
    await page.mouse.up();
  }
});

test("窄窗口右键菜单留在视口内，末项批注可达", async ({ page }) => {
  await page.setViewportSize({ width: 252, height: 192 });
  await page.goto("/tests/visual/fileWrapFixture.html?selection=edit");
  const line = page.locator('[data-source-editor] .cm-line[data-file-line="1"]').first();
  await expect(line).toContainText("interface SysUserMapper");
  const point = { x: 20, y: 10 };
  await line.dblclick({ position: point });
  await line.click({ position: point, button: "right" });
  const menu = page.getByRole("menu", { name: "选区操作" });
  await expect(menu).toBeVisible();
  await expect.poll(() => menu.evaluate(el => el.getAnimations().length)).toBe(0);
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(244);
  expect(box.y).toBeGreaterThanOrEqual(8);
  expect(box.y + box.height).toBeLessThanOrEqual(184);
  expect(await menu.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await menu.getByRole("menuitem", { name: "添加批注" }).click();
  await expect(page.getByRole("dialog", { name: "文档批注" }).locator("blockquote")).toHaveText("interface");
});
