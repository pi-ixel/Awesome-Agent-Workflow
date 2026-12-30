import { expect, test } from "@playwright/test";
import { color, ratio } from "./contrast.ts";

test("浏览器标签显示标题、图标和回退名，地址栏随焦点显示协议", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto(
    "/tests/visual/uiScaleFixture.html?secondary&browser-appearance&browser-chrome",
  );
  const panel = page.getByRole("region", { name: "内嵌浏览器" });
  const address = panel.getByRole("textbox", { name: "地址栏" });
  const local = panel.getByRole("button", { name: "demo-aquarium.html" });
  const web = panel.getByRole("button", { name: "海底水族馆" });
  await expect(local).toHaveAttribute("aria-current", "page");
  const localPath = panel.getByText("D:\\program\\ZCode\\demo-aquarium.html", {
    exact: true,
  });
  await expect(localPath).toBeVisible();
  await expect(address).toHaveCSS("color", "rgba(0, 0, 0, 0)");
  await expect(panel.getByRole("img", { name: "本地文件" })).toBeVisible();
  await address.focus();
  await expect(address).toHaveValue(
    "file:///D:/program/ZCode/demo-aquarium.html",
  );
  await expect(address).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
  await expect(localPath).toBeHidden();
  await address.blur();
  await expect(localPath).toBeVisible();
  await web.click();
  await expect(web).toHaveAttribute("data-hint", "海底水族馆");
  await expect
    .poll(() =>
      web
        .locator("img")
        .evaluate((node: HTMLImageElement) => node.naturalWidth),
    )
    .toBe(16);
  await expect(
    panel.getByText("example.test/aquarium", { exact: true }),
  ).toBeVisible();
  await address.focus();
  await expect(address).toHaveValue("https://example.test/aquarium");
  await panel.getByRole("button", { name: "docs.example.test" }).click();
  await expect(
    panel.getByText("docs.example.test/ref", { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText("就绪", { exact: true })).toHaveCount(0);
});

test("悬浮玻璃窄栏换肤保留网址草稿，高亮标签，网页视口保持实底", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const browser = await context.newPage();
  await browser.setViewportSize({ width: 332, height: 760 });
  await browser.goto(
    "/tests/visual/uiScaleFixture.html?secondary&browser-appearance&browser-chrome",
  );
  const panel = browser.getByRole("region", { name: "内嵌浏览器" });
  const address = panel.getByRole("textbox", { name: "地址栏" });
  const tab = panel.getByRole("button", { name: "demo-aquarium.html" });
  const viewport = panel.locator("[data-browser-viewport]");
  await address.fill("https://example.test/edited");
  const glass = page.getByRole("switch", { name: "玻璃效果", exact: true });
  await glass.press("Space");
  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await expect(browser.locator("html")).toHaveClass(/theme-glass/);
    await expect(browser.locator("html")).toHaveClass(
      theme === "暖白" ? /theme-warm/ : /^(?!.*theme-warm)/,
    );
    await expect(address).toBeFocused();
    await expect(address).toHaveValue("https://example.test/edited");
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(tab.locator("..")).not.toHaveCSS("box-shadow", "none");
    await expect(panel).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(viewport).toHaveCSS("backdrop-filter", "none");
    expect((await color(viewport, "background-color"))[3]).toBe(1);
    expect(
      await panel.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    expect((await panel.boundingBox())!.width).toBeLessThanOrEqual(301);
  }
  await glass.press("Space");
  await expect(panel).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(address).toHaveValue("https://example.test/edited");
});

test("浏览器缩放变化时在地址栏内右侧显示百分比", async ({ page }) => {
  await page.goto(
    "/tests/visual/uiScaleFixture.html?secondary&browser-appearance",
  );
  const panel = page.getByRole("region", { name: "内嵌浏览器" });
  const address = panel.getByRole("textbox", { name: "地址栏" });
  const addressBar = panel.locator("form");
  await expect(
    panel.getByRole("button", { name: "example.test" }),
  ).toBeVisible();
  await expect(panel.getByText("100%", { exact: true })).toHaveCount(0);
  await address.press("Control+=");
  const zoom = addressBar.getByText("110%", { exact: true });
  await expect(zoom).toBeVisible();
  const barBox = await addressBar.boundingBox();
  const zoomBox = await zoom.boundingBox();
  expect(
    barBox && zoomBox && barBox.x + barBox.width - zoomBox.x - zoomBox.width,
  ).toBeGreaterThan(0);
  expect(barBox && zoomBox && zoomBox.x - barBox.x).toBeGreaterThan(
    (barBox?.width ?? 0) / 2,
  );
  await address.blur();
  await expect(zoom).toBeVisible();
  await address.press("Control+0");
  await expect(panel.getByText(/^\d+%$/)).toHaveCount(0);
});

test("浏览器地址、视口尺寸和页面输入使用当前主题并保留草稿", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await page.goto("/tests/visual/uiScaleFixture.html");
  const browser = await context.newPage();
  await browser.goto(
    "/tests/visual/uiScaleFixture.html?secondary&browser-appearance",
  );
  const prompt = await context.newPage();
  await prompt.goto(
    "/tests/visual/uiScaleFixture.html?secondary&browser-appearance&browser-prompt",
  );
  const settings = await context.newPage();
  await settings.goto(
    "/tests/visual/uiScaleFixture.html?secondary&browser-appearance&browser-view-settings",
  );
  const pageDialog = prompt.getByRole("dialog", { name: "页面对话框" });
  await expect(pageDialog).toHaveCSS("border-radius", "16px");
  await expect(pageDialog).toHaveAttribute("data-hint-open", "true");
  const width = settings.getByRole("spinbutton", { name: "自由视口宽" });
  const height = settings.getByRole("spinbutton", { name: "自由视口高" });
  await width.fill("1024");
  await height.press("Shift+Tab");
  const address = browser.getByRole("textbox", { name: "地址栏" });
  await address.fill("https://example.test/draft");
  const input = pageDialog.getByRole("textbox", { name: "对话框输入" });
  await input.fill("讨论记录");
  await input.press("Home");
  await input.press("Shift+ArrowRight");
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [
    ["暖白", 12],
    ["暗夜", 20],
    ["暖白", 14],
  ] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(input).toHaveCSS("font-size", `${px}px`);
    await expect(address).toHaveCSS("font-size", `${px - 2}px`);
    await expect(width).toHaveCSS("font-size", `${px}px`);
    await expect(height).toHaveCSS("font-size", `${px}px`);
    await expect(input).toBeFocused();
    await expect(address).toBeFocused();
    await expect(width).toBeFocused();
    for (const field of [address, input, width]) {
      await expect(field).toHaveCSS("box-shadow", "none");
      await expect(field).toHaveCSS("outline-style", "none");
    }
    await expect(width).toHaveValue("1024");
    await expect(input).toHaveValue("讨论记录");
    await expect(address).toHaveValue("https://example.test/draft");
    expect(await color(pageDialog, "background-color")).toEqual(
      await color(pageDialog, "--color-surface"),
    );
    expect(
      await input.evaluate((el: HTMLInputElement) => [
        el.selectionStart,
        el.selectionEnd,
      ]),
    ).toEqual([0, 1]);
    for (const field of [address, input, width, height]) {
      expect(await color(field, "background-color")).toEqual(
        await color(field, "--color-base"),
      );
      expect(
        ratio(
          await color(field, "color"),
          await color(field, "background-color"),
        ),
      ).toBeGreaterThanOrEqual(4.5);
    }
  }
  const restore = settings.getByRole("switch", { name: "重启后恢复标签" });
  await restore.press("Space");
  await expect(restore).toBeChecked();
});

test("浏览器清理确认跟随外观，Esc 归还发起按钮焦点", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const browser = await context.newPage();
  await browser.setViewportSize({ width: 360, height: 680 });
  await browser.goto(
    "/tests/visual/uiScaleFixture.html?secondary&browser-appearance&browser-data",
  );
  const trigger = browser.getByRole("button", { name: "清除全部浏览器数据" });
  await trigger.press("Enter");
  const confirm = browser.getByRole("group", { name: "确认清理浏览器数据" });
  const cancel = confirm.getByRole("button", { name: "取消", exact: true });
  const proceed = confirm.getByRole("button", {
    name: "确认清理",
    exact: true,
  });
  const message = confirm.getByRole("alert");
  await expect(cancel).toBeFocused();
  await expect(message).toContainText("已完成的子项不会因取消而回滚");
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [
    ["暖白", 12],
    ["暗夜", 20],
    ["暖白", 14],
  ] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(cancel).toBeFocused();
    await expect(message).toHaveCSS("font-size", `${px - 2}px`);
    await expect(proceed).toBeEnabled();
    expect(
      await confirm.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  await cancel.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(trigger).toBeFocused();
});

/**
 * 窄栏：浏览器工具条的横向溢出不能冒到祖先。
 *
 * 2026-11-24 实机（暗夜 300 CSS px）：7 个图标按钮 + 64 px 地址栏的下限宽度
 * 超过容器，溢出冒到右栏那个 `overflow-hidden` 的共同祖先；键盘 Tab 到
 * 「新建标签页」，浏览器为了让焦点可见把祖先的 scrollLeft 推到 43.2——同屏
 * 工具中心的管理内容左侧整块被裁掉（管理页自己 clientWidth == scrollWidth
 * == 289，只量它看不出来）。
 *
 * 这里把面板所在的框收成 300 px 并设成 overflow-hidden，就是那个共同祖先的
 * 形态：断言它既不横向溢出、聚焦也不被推着滚。
 */
test("窄栏 300px 时浏览器工具条的横向溢出不外泄到祖先", async ({ page }) => {
  await page.goto(
    "/tests/visual/uiScaleFixture.html?secondary&browser-appearance",
  );
  const panel = page.getByTestId("browser-panel");
  await expect(panel).toBeVisible();
  const frame = panel.locator("xpath=..");
  await frame.evaluate((el) => {
    const node = el as HTMLElement;
    node.style.width = "300px";
    node.style.overflow = "hidden";
  });
  const before = await frame.evaluate((el) => ({
    client: el.clientWidth,
    scroll: el.scrollWidth,
    left: el.scrollLeft,
  }));
  expect(before.client).toBeGreaterThan(200);
  // 修复前这里是 316 > 300：溢出量就是要被裁掉的那 40 多像素。
  expect(before.scroll).toBeLessThanOrEqual(before.client + 1);

  // 焦点走到工具条最右边那个按钮——真机上正是这一步把祖先滚了 43.2。
  const newTab = page.getByRole("button", { name: "新建标签页" });
  await newTab.focus();
  await expect(newTab).toBeFocused();
  expect(await frame.evaluate((el) => el.scrollLeft)).toBe(0);
});
