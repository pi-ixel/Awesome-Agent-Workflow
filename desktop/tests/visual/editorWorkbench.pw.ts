import { expect, test, type Locator, type Page } from "@playwright/test";
import { blend, color, ratio } from "./contrast.ts";

async function openWorkspace(page: Page, baseURL: string | undefined) {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto("/tests/visual/editorWorkbench.html");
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
}

test("玻璃项目表单的组合输入、目录列表与页签共享弹窗材质，关闭后恢复普通底色", async ({
  page,
  baseURL,
}) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const title = page.getByRole("textbox", { name: "项目名称", exact: true });
  const folders = page.getByRole("list", { name: "源文件夹" });
  const toggle = page.getByRole("switch", { name: "玻璃效果", exact: true });
  const open = async () => {
    await button("新建会话或添加项目").click();
    await tab("新建项目").click();
    await expect(title).toBeVisible();
  };
  const translucent = async (surface: Locator) => {
    const fill = await color(surface, "background-color");
    expect(fill[3]).toBeGreaterThan(0.08);
    expect(fill[3]).toBeLessThan(0.65);
    await expect(surface).toHaveCSS("backdrop-filter", "none");
  };
  for (const theme of ["暗夜", "暖白"]) {
    await button("设置").click();
    await button(theme).click();
    if (!(await toggle.isChecked())) await toggle.press("Space");
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-glass-moving",
      "",
    );
    await button("关闭设置").click();
    await open();
    await expect(page.getByRole("dialog")).toHaveCSS("backdrop-filter", /blur/);
    for (const frame of [title.locator(".."), folders.locator("..")]) {
      await translucent(frame);
      await expect(frame).toHaveCSS("background-image", /gradient/);
    }
    // 图标和名称共用一层底色，输入区不能叠加第二块底色。
    await title.locator("..").locator("svg").click();
    await expect(title).toBeFocused();
    await title.fill("项目草稿");
    await expect(title).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await button("添加文件夹").press("Space");
    await translucent(folders.getByText("主要", { exact: true }));
    await button("移除 P0-workspace").click();
    await expect(folders.getByRole("listitem")).toHaveCount(0);
    await expect(title).toHaveValue("项目草稿");
    await translucent(
      page.getByRole("tablist", { name: "面板视图" }).locator(":scope > span"),
    );
    await tab("从 Git 克隆").click();
    await translucent(page.getByRole("textbox", { name: "仓库地址" }));
    await page.keyboard.press("Escape");
  }
  await button("设置").click();
  await toggle.press("Space");
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-glass-moving",
    "",
  );
  await button("关闭设置").click();
  await open();
  await expect(page.getByRole("dialog")).toHaveCSS("backdrop-filter", "none");
  expect((await color(folders.locator(".."), "background-color"))[3]).toBe(1);
});

test("玻璃开合时工作台同步平移，设置窗口和开关不动，反向切换从当前位置继续", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await button("新增标签").press("Enter");
  await expect(page.locator("[data-panel-slide]")).toHaveCount(0);
  await button("设置").click();
  const glass = page.getByRole("switch", { name: "玻璃效果", exact: true });
  const track = page.locator('[role="switch"][aria-label="玻璃效果"] + .ink-switch-track');
  const root = page.locator("html");
  const idle = async () => {
    await expect(root).not.toHaveAttribute("data-glass-moving", "");
  };
  // 触发前就开始观察。在同一帧读取位移和材质，避免跨进程等待时动画已结束。
  const sample = (origin: number | null = null) => page.waitForFunction((from) => {
    const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const left = rect(".workspace-sidebar").left;
    if (from !== null && (
      !document.documentElement.hasAttribute("data-glass-moving") || Math.abs(left - from) <= 1
    )) return null;
    const card = rect('.modal-panel');
    const dialog = document.querySelector(".modal-panel")!;
    const knob = rect('[role="switch"][aria-label="玻璃效果"] + .ink-switch-track');
    const launcher = document.querySelector<HTMLElement>(".launcher-content")!;
    return {
      pinned: [card.x, card.y, card.width, card.height, knob.x, knob.y],
      left,
      dialogBlur: getComputedStyle(dialog).backdropFilter,
      sidebarBlur: getComputedStyle(document.querySelector(".workspace-sidebar")!).backdropFilter,
      glossOpacity: Number(getComputedStyle(dialog, "::before").opacity),
      right: rect('[data-edge-drawer="right"]').top,
      nav: rect(".settings-navigation").left,
      groupImage: getComputedStyle(document.querySelector(".settings-group")!).backgroundImage,
      title: rect(".launcher-content h2").top,
      textSize: getComputedStyle(launcher).fontSize,
      layout: document.querySelector(".workspace-content")!.clientWidth,
    };
  }, origin, { timeout: 5000 }).then(async (handle) => (await handle.jsonValue())!);
  await expect(track).toBeVisible();
  await expect(page.locator(".modal-panel")).toHaveCSS("transform", "none");
  for (const theme of ["暖白", "暗夜"]) {
    await button(theme).click();
    const before = await sample();
    const [during] = await Promise.all([sample(before.left), track.click()]);
    await expect(glass).toBeChecked();
    await idle();
    const after = await sample();
    expect(after.pinned).toEqual(before.pinned);
    expect(during.pinned).toEqual(before.pinned);
    expect(during.layout).toBe(after.layout);
    expect(during.textSize).toBe(before.textSize);
    expect(during.groupImage).toBe("none");
    expect(after.groupImage).not.toBe("none");
    for (const key of ["left", "right", "nav", "title"] as const) {
      expect(during[key]).toBeGreaterThan(Math.min(before[key], after[key]));
      expect(during[key]).toBeLessThan(Math.max(before[key], after[key]));
    }
    const [returning] = await Promise.all([sample(after.left), glass.press("Space")]);
    expect(returning.pinned).toEqual(before.pinned);
    expect(returning.left).toBeGreaterThan(before.left);
    expect(returning.left).toBeLessThan(after.left);
    // 半透明底色消退以前不能提前撤掉磨砂，否则下面的文字会闪现。
    expect(returning.dialogBlur).toContain("blur");
    expect(returning.sidebarBlur).toContain("blur");
    expect(returning.glossOpacity).toBeGreaterThan(0);
    expect(returning.glossOpacity).toBeLessThan(1);
    await glass.press("Space");
    await idle();
    await expect(glass).toBeFocused();
    expect(await sample()).toEqual(after);
    await glass.press("Space");
    await idle();
    expect(await sample()).toEqual(before);
    await expect(page.locator(".modal-panel")).toHaveCSS("backdrop-filter", "none");
  }
});

test("减少动态效果时立即切换玻璃，窄设置页在原处接收连续点击", async ({ page, baseURL }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWorkspace(page, baseURL);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const track = page.locator('[role="switch"][aria-label="玻璃效果"] + .ink-switch-track');
  const glass = page.getByRole("switch", { name: "玻璃效果" });
  for (const width of [810, 540]) {
    await page.setViewportSize({ width, height: 780 });
    await track.scrollIntoViewIfNeeded();
    const box = (await track.boundingBox())!;
    for (const checked of [true, false]) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(glass).toBeChecked({ checked });
      await expect(page.locator("html")).not.toHaveAttribute("data-glass-moving", "");
      expect(await track.boundingBox()).toEqual(box);
    }
  }
});

test("悬浮玻璃设置分组和确认弹窗随双主题切换，关闭后恢复焦点", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  const navigation = dialog.getByRole("navigation", { name: "设置分组" });
  const tab = navigation.getByRole("tab", { name: "外观", exact: true });
  const reset = button("恢复默认设置");
  const glass = dialog.getByRole("switch", { name: "玻璃效果", exact: true });
  await button("设置").click();
  const plainRadius = await navigation.evaluate((node) => getComputedStyle(node).borderRadius);
  await expect(dialog.locator(".settings-content")).toHaveCSS(
    "padding-bottom",
    "0px",
  );
  await glass.press("Space");
  for (const theme of ["暖白", "暗夜"]) {
    await button(theme).click();
    await expect(dialog.getByText("自动保存", { exact: true })).toHaveCount(0);
    await expect(dialog.locator(".settings-content")).toHaveCSS(
      "padding-bottom",
      "0px",
    );
    await expect(navigation).not.toHaveCSS("border-radius", plainRadius);
    await expect(navigation).toHaveCSS("backdrop-filter", "none");
    await expect(tab).toHaveAttribute("aria-selected", "true");
    const surface = blend(await color(tab, "background-color"), await color(dialog, "--color-glass-canvas"));
    expect(ratio(await color(tab, "color"), surface)).toBeGreaterThanOrEqual(4.5);
    await reset.click();
    const confirm = page.getByRole("alertdialog", { name: "恢复默认设置确认" });
    await expect(confirm).toHaveCSS("backdrop-filter", /blur/);
    await expect(confirm).not.toHaveCSS("background-image", "none");
    await page.keyboard.press("Escape");
    await expect(reset).toBeFocused();
  }
  await glass.press("Space");
  await expect(navigation).toHaveCSS("border-radius", plainRadius);
});

test("全选文字时侧栏的所有悬停图标仍显示原色", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
  await page.getByRole("button", { name: "关闭设置" }).click();
  await page.locator(".workspace-content").click({ position: { x: 310, y: 190 } });
  await page.keyboard.press("Control+a");
  expect(await page.evaluate(() => getSelection()?.toString().length)).toBeGreaterThan(0);
  const icons = page.locator(".workspace-rail button").filter({ has: page.locator("img") });
  expect(await icons.count()).toBeGreaterThanOrEqual(6);
  for (const button of await icons.all()) {
    await button.hover();
    const image = button.locator("img");
    await expect(image).toBeVisible();
    await expect(image).toHaveCSS("user-select", "none");
    expect(await image.evaluate((el) => getComputedStyle(el, "::selection").backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  }
});

test("悬浮玻璃侧栏悬停保留底色，独立工作区共享玻璃分区", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const create = page.locator(".workspace-sidebar").getByRole("button", { name: "新建会话", exact: true }).first();
  await button("设置").click();
  await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
  for (const theme of ["暗夜", "暖白"]) {
    await button(theme).click();
    await button("关闭设置").click();
    await create.hover();
    await expect.poll(async () => (await color(create, "background-color"))[3]).toBeGreaterThan(0.03);
    await expect.poll(async () => (await color(create, "background-color"))[3]).toBeLessThan(0.5);
    await button("设置").click();
  }
  await button("关闭设置").click();
  for (const name of ["插件管理", "工作流", "任务看板", "自动任务", "代码审查"]) {
    await button(name).first().click();
    const area = page.getByRole("region", { name: name + "工作区", exact: true });
    await expect(area).not.toHaveCSS("border-radius", "0px");
    await expect(area).not.toHaveCSS("background-image", "none");
    await expect(area).toHaveCSS("backdrop-filter", "none");
  }
});

test("悬浮玻璃新标签页居中聚合，整行高亮并支持键盘直达", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.setViewportSize({ width: 1900, height: 960 });
  await button("设置").click();
  await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
  await button("暖白").click();
  await button("关闭设置").click();
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await button("新增标签").press("Enter");
  const pane = page.locator("[data-side-pane-content-slot]");
  const items = pane.getByRole("button");
  const first = items.first();
  const last = items.last();
  await expect(first).toBeFocused();
  await expect(first).not.toHaveCSS("box-shadow", "none");
  await page.keyboard.press("Tab");
  await expect(items.nth(1)).toBeFocused();
  await first.hover();
  await expect.poll(async () => (await color(first, "background-color"))[3]).toBeGreaterThan(0.1);
  await expect(first).toHaveCSS("backdrop-filter", "none");
  const bounds = (await pane.boundingBox())!;
  const top = (await pane.getByRole("heading", { name: "新标签页" }).boundingBox())!.y;
  const end = (await last.boundingBox())!;
  expect(Math.abs(top + end.y + end.height - 2 * bounds.y - bounds.height)).toBeLessThan(10);
  await page.setViewportSize({ width: 1152, height: 500 });
  await expect(first).toBeInViewport();
  await last.press("Shift+Tab");
  await expect(items.nth(-2)).toBeInViewport();
});

test("停靠右栏与左栏共用磨砂材质，浏览器空白页从窗控到边缘保持连续", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await button("新增标签").press("Enter");
  await page.locator('[data-new-tab-item="browser"]').click();
  const panel = page.locator('[data-panel-frame="docked"] > [data-edge-drawer="right"]');
  const blank = panel.locator("[data-browser-empty]");
  await expect(blank).toBeVisible();
  const material = (selector: string) => page.locator(selector).evaluate((node) => {
    const style = getComputedStyle(node);
    return [style.backdropFilter, style.backgroundColor, style.backgroundImage, style.boxShadow];
  });
  for (const theme of ["暖白", "暗夜"]) {
    await button("设置").click();
    if (theme === "暖白") await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
    await button(theme).click();
    await button("关闭设置").click();
    await expect(page.locator("html")).not.toHaveAttribute("data-glass-moving", "");
    await expect(panel).toHaveCSS("backdrop-filter", "none");
    await expect(panel).toHaveCSS(
      "background-image",
      theme === "暖白" ? /glass-warm-frosted/ : /glass-dark-frosted/,
    );
    await expect(panel).toHaveCSS("background-attachment", /fixed/);
    expect(await material('[data-edge-drawer="right"]')).toEqual(await material(".workspace-sidebar"));
    const browser = panel.getByRole("region", { name: "内嵌浏览器" });
    expect((await browser.boundingBox())!.width).toBe((await panel.locator(".workspace-tabs").boundingBox())!.width);
    for (const layer of [".workspace-tabs", '[data-pane-kind="browser"]', ".browser-toolbar", "[data-browser-empty]"]) {
      expect(await material(layer)).toEqual(["none", "rgba(0, 0, 0, 0)", "none", "none"]);
    }
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(panel.getByRole("textbox", { name: "地址栏" })).toBeVisible();
  }
});

test("玻璃双主题下右栏与标题栏衔接，窄栏保留分隔条、就地预览和草稿", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const toggle = page.getByTestId("side-pane-toggle");
  const panel = page.locator('[data-edge-drawer="right"]');
  const sidebar = page.locator(".workspace-sidebar");
  const glass = page.getByRole("switch", { name: "玻璃效果" });
  await button("设置").click();
  await glass.press("Space");
  await button("关闭设置").click();
  await page.setViewportSize({ width: 1320, height: 850 });
  await expect(page.locator("html")).not.toHaveAttribute("data-glass-moving", "");
  const start = (await toggle.boundingBox())!;
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await expect(panel).toBeVisible();
  for (const theme of ["暖白", "暗夜"]) {
    await button("设置").click();
    await button(theme).click();
    await button("关闭设置").click();
    await expect(panel).not.toHaveCSS("border-radius", "0px");
    await expect.poll(async () => (await panel.boundingBox())!.y).toBe((await sidebar.boundingBox())!.y);
    await expect(button("关闭右栏")).toBeVisible();
    await expect(button("关闭 文件")).toHaveCSS("opacity", "1");
    await expect(button("关闭 文件")).toHaveCSS("pointer-events", "auto");
    await expect(panel.getByRole("separator", { name: "调整目录列宽度" })).toBeVisible();
    await expect(panel.getByLabel("预览区")).toHaveText("从目录中选择一个文件");
    await button("关闭右栏").click();
    await expect(panel).not.toBeVisible();
    expect(await toggle.boundingBox()).toEqual(start);
    await toggle.click();
    await expect(panel).toBeVisible();
    expect(await toggle.boundingBox()).toEqual(start);
  }
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(button("关闭右栏遮罩")).toBeVisible();
  await expect(panel).toHaveCSS("backdrop-filter", "none");
  const alpha = await panel.evaluate((element) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = getComputedStyle(element).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3];
  });
  expect(alpha).toBe(255);
  await toggle.click();
  await page.setViewportSize({ width: 1320, height: 850 });
  await toggle.click();
  await page.getByRole("treeitem", { name: "SysUserMapper.java" }).click();
  const line = panel.getByLabel("预览区").locator(".cm-line").nth(11);
  await expect(line).toContainText("find9()");
  await expect(panel.getByRole("tab", { name: /SysUserMapper/ })).toHaveCount(0);
  await line.click({ position: { x: 50, y: 8 } });
  await page.keyboard.type("Z");
  await expect(line).toContainText("Z");
  await button("进入完整视图").click();
  await expect(button("退出全屏视图")).toBeVisible();
  await expect(line).toContainText("Z");
  const editor = page.locator(".cm-editor:visible").first();
  const gutters = editor.locator(".cm-gutters");
  await expect(editor).not.toHaveCSS("background-image", "none");
  await expect(line).toHaveCSS("backdrop-filter", "none");
  expect((await color(gutters, "background-color"))[3]).toBe(1);
  expect(ratio(await color(gutters, "color"), await color(gutters, "background-color"))).toBeGreaterThanOrEqual(4.5);
  await expect.poll(() => gutters.locator(".cm-activeLineGutter").evaluateAll(
    (nodes) => nodes.filter((node) => getComputedStyle(node).boxShadow !== "none").length,
  )).toBe(1);
  // 总览文本会从收窄到零宽的会话栏穿透玻璃全屏页。
  await expect(page.locator("[data-workbench-conversation]")).toHaveCSS("overflow-x", "clip");
  await button("退出全屏视图").click();
  await button("终端").click();
  await expect(page.getByTestId("terminal-panel")).toBeVisible();
  await button("终端").click();
  await expect(page.getByTestId("terminal-panel")).not.toBeVisible();
  await button("设置").click();
  await glass.press("Space");
  await button("关闭设置").click();
  await expect(sidebar).toHaveCSS("backdrop-filter", "none");
  await expect(panel).toHaveCSS("backdrop-filter", "none");
  await expect(button("关闭右栏")).toBeVisible();
  await expect(line).toContainText("Z");
});

test("右栏拖过窄栏临界点时，切换材质不改变目录、预览和标签的宽度", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  await page.setViewportSize({ width: 1800, height: 900 });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  const panel = page.getByRole("complementary", { name: "项目右侧工具栏" });
  const outer = panel.getByRole("separator", { name: "调整右栏宽度" });
  const inner = panel.getByRole("separator", { name: "调整目录列宽度" });
  const preview = panel.getByLabel("预览区");
  const tab = panel.getByRole("tab", { selected: true });
  await expect(outer).toBeVisible();
  // 自定义目录比例，避免切换材质时重置为默认比例也能通过。
  const before = await inner.getAttribute("aria-valuenow");
  await inner.press("ArrowRight");
  await expect(inner).not.toHaveAttribute("aria-valuenow", before!);
  const drag = async () => {
    const { x, y, width, height } = (await outer.boundingBox())!;
    const start = x + width / 2;
    const initial = (await panel.boundingBox())!.width;
    await page.mouse.move(start, y + height / 2);
    await page.mouse.down();
    const sizes = [];
    for (const target of [720, 640, 480]) {
      await page.mouse.move(start + initial - target, y + height / 2, { steps: 4 });
      await expect(panel).toHaveCSS("width", target + "px");
      await expect(inner).toBeVisible();
      await expect(preview).toBeVisible();
      sizes.push({
        tree: Number(await inner.getAttribute("aria-valuenow")),
        preview: (await preview.boundingBox())!.width,
        tab: (await tab.boundingBox())!.width,
      });
    }
    await page.mouse.up();
    await expect(panel).toHaveCSS("width", "480px");
    return sizes;
  };
  const plain = await drag();
  for (const enabled of [true, false]) {
    await button("设置").click();
    const glass = page.getByRole("switch", { name: "玻璃效果" });
    await glass.press("Space");
    await expect(glass).toBeChecked({ checked: enabled });
    await button("关闭设置").click();
    await expect(page.locator("html")).not.toHaveAttribute("data-glass-moving", "");
    expect(await drag()).toEqual(plain);
  }
});

test("宽玻璃栏并排预览，收窄和降低透明度仍保留编辑内容", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  await page.setViewportSize({ width: 1900, height: 900 });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("设置").click();
  await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
  await button("关闭设置").click();
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await expect(page.getByLabel("预览区")).toBeVisible();
  await page.getByRole("treeitem", { name: "SysUserMapper.java" }).click();
  const line = page.getByLabel("预览区").locator(".cm-line").nth(11);
  await line.click({ position: { x: 48, y: 8 } });
  await page.keyboard.type("Z");
  await expect(line).toContainText("Z");
  await page.setViewportSize({ width: 1300, height: 800 });
  await expect(line).toBeVisible();
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
  });
  await expect(page.locator(".workspace-sidebar")).toHaveCSS("backdrop-filter", "none");
  await expect(page.locator('[data-edge-drawer="right"]')).toHaveCSS("backdrop-filter", "none");
  await expect(page.locator("html")).toHaveClass(/theme-glass/);
  await expect(line).toContainText("Z");
});

test("工作台保留未保存的代码并允许打开设置和切换文件", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const text = (value: string) => page.getByText(value, { exact: true });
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

test("会话右栏恢复文件树预览的光标与阅读位置", async ({ page, baseURL }) => {
  await openWorkspace(page, baseURL);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const files = async () => {
    await button("P0-workspace").first().hover();
    await button("浏览项目文件").first().click();
  };
  await files();
  await page.getByRole("treeitem", { name: "SysUserMapper.java" }).click();
  const editor = page.getByLabel("预览区").locator(".cm-editor").first();
  await editor.locator(".cm-line").nth(5).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+End");
  const scroll = () =>
    editor.locator(".cm-scroller").evaluate((el) => el.scrollTop);
  await expect.poll(scroll).toBeGreaterThan(200);
  const last = await scroll();
  await button("关闭右栏").click();
  await expect(editor).toHaveCount(0);
  await files();
  await expect(editor).toBeVisible();
  await expect.poll(scroll).toBeGreaterThan(last - 30);
  await expect(editor.locator(".cm-activeLine")).toContainText("find119");
});
