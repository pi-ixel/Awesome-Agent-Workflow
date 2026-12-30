import { expect, test, type Locator } from "@playwright/test";
import { blend, color, ratio } from "./contrast.ts";
import { expectSoftFocus } from "./softFocus.ts";

test("V22/V25 SDK 输入框显示完整模型标识，增量与快照只渲染一份回复", async ({ page }) => {
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?appearance&sdk-740");
  const model = page.getByRole("button", { name: "模型选择" });
  await expect(model).toContainText("DeepSeek");
  await expect(model).toHaveAttribute("data-hint", /w3\/deepseek-v4\.1-flash-1017/);
  await expect(page.getByText("中文回复", { exact: true })).toHaveCount(1);
  await expect(page.getByText(/中文回复中文回复/)).toHaveCount(0);
  await model.click();
  await expect(page.getByRole("option", { name: /DeepSeek-V4.1-Flash-1017/ })).toBeVisible();
});

test("窄窗中的模型名称单行截断，图标和选中勾各自保留空间", async ({ page }) => {
  await page.setViewportSize({ width: 330, height: 660 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?model-brand-icons");
  const trigger = page.getByRole("button", { name: "模型选择" });
  const name = "hw-DeEpSeEk-v4.1-flash-long-context-full-name";
  await expect(trigger.locator("img")).toHaveAttribute("src", /deepseek-color\.svg$/);
  await expect(trigger.getByText(name)).toHaveCSS("text-overflow", "ellipsis");
  expect(await trigger.getByText(name).evaluate((node) =>
    node.clientWidth > 0 && node.scrollWidth > node.clientWidth,
  )).toBe(true);
  await trigger.click();

  const menu = page.getByRole("dialog", { name: "模型选择" });
  for (const [name, icon] of [
    ["Claude-opus-5", "claude-color.svg"],
    ["GLM-5.3-flash", "zcode.png"],
    ["Gemini Neon", "gemini-color.svg"],
  ]) {
    const image = menu.getByRole("option", { name }).locator("img");
    await expect(image).toHaveAttribute("src", `/model-icons/${icon}`);
    await expect.poll(() => image.evaluate((node) =>
      node instanceof HTMLImageElement ? node.naturalWidth : 0,
    )).toBeGreaterThan(0);
  }
  // 单色的 OpenAI 图标按文字颜色着色，深色主题下也看得见。
  const gpt = menu.getByRole("option", { name: "GPT-6.3-Astra" }).locator("[data-model-icon]");
  await expect(gpt).toHaveAttribute("data-model-icon", "/model-icons/openai.svg");
  const tint = await gpt.evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(tint).not.toBe("rgba(0, 0, 0, 0)");
  expect(tint).not.toBe("rgb(0, 0, 0)");
  const profile = menu.getByRole("option", { name: "Profile 1" });
  await expect(profile.locator("img")).toHaveCount(0);
  await expect(profile.locator("svg")).toBeVisible();

  const option = menu.getByRole("option", { name, selected: true });
  const label = option.getByText(name);
  await expect(option.locator("img")).toHaveAttribute("src", /deepseek-color\.svg$/);
  const layout = await label.evaluate((node) => ({
    whiteSpace: getComputedStyle(node).whiteSpace,
    textOverflow: getComputedStyle(node).textOverflow,
    isOverflowing: node.scrollWidth > node.clientWidth,
    right: node.getBoundingClientRect().right,
  }));
  expect(layout).toMatchObject({ whiteSpace: "nowrap", textOverflow: "ellipsis", isOverflowing: true });
  const check = (await option.locator("svg").boundingBox())!;
  expect(layout.right).toBeLessThan(check.x);
  await label.hover();
  await expect(page.getByRole("tooltip", { name })).toBeVisible();

  await menu.getByRole("combobox", { name: "搜索模型" }).fill("full-name");
  await expect(menu.getByRole("option")).toHaveCount(1);
  await expect(option).toBeVisible();
  const search = menu.getByRole("combobox", { name: "搜索模型" });
  const fullName = menu.locator("p[aria-hidden=true]");
  await expect(fullName).toHaveCount(0);
  await search.press("ArrowDown");
  await expect(search).toBeFocused();
  await expect(fullName).toHaveText(name);
  await expect(fullName).toBeVisible();
  await menu.getByRole("combobox", { name: "搜索模型" }).fill("glm");
  await expect(fullName).toHaveCount(0);
  await search.press("ArrowDown");
  await expect(fullName).toHaveCount(0);
  await menu.getByRole("option", { name: "GLM-5.3-flash" }).click();
  await expect(trigger.locator("img")).toHaveAttribute("src", "/model-icons/zcode.png");
});

test("Agent 提供推理强度时，模型菜单顶部可以选，档位名统一成中文", async ({ page }) => {
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?model-brand-icons&thought-level");
  const trigger = page.getByRole("button", { name: "模型选择" });
  await expect(trigger).toHaveAttribute("data-hint", /推理强度：高/);
  await trigger.click();
  const menu = page.getByRole("dialog", { name: "模型选择" });
  const group = menu.getByRole("group", { name: "推理强度" });
  await expect(group).toBeVisible();
  for (const name of ["低", "中", "高", "极高"])
    await expect(group.getByRole("button", { name, exact: true })).toBeVisible();
  await expect(group.getByRole("button", { name: "高", exact: true })).toHaveAttribute("aria-pressed", "true");
});

for (const width of [900, 330]) {
  test(`档位多到 7 个时名字完整不断开（窗口宽 ${width}）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 440 });
    await page.goto("/tests/visual/sessionStatusOverlayFixture.html?model-brand-icons&thought-level&many-thought-levels");
    await page.getByRole("button", { name: "模型选择" }).click();
    const group = page.getByRole("dialog", { name: "模型选择" }).getByRole("group", { name: "推理强度" });
    for (const name of ["低", "中", "高", "极高", "最高", "超高", "持续"])
      await expect(group.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    const boxes = await group.getByRole("button").evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return { height: rect.height };
      }),
    );
    // 排不下时整档换行：每档只有一行字高，名字不断开。
    expect(Math.max(...boxes.map(({ height }) => height))).toBeLessThan(30);
    if (process.env.AAW_SHOT) await page.screenshot({ path: process.env.AAW_SHOT.replace(".png", `-${width}.png`) });
  });
}

test("审批弹窗完整列出参数，多行差异原样显示，没有工具名时写工具类型的中文名", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 640 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?approval");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("修改文件", { exact: true })).toBeVisible();
  const input = dialog.locator("pre");
  await expect(input).toContainText("path: D:\\dev\\demo\\src\\a.ts");
  await expect(input).toContainText("+const name = 1;");
  await expect(dialog.getByText("edit", { exact: true })).toHaveCount(0);
  if (process.env.AAW_SHOT) await page.screenshot({ path: process.env.AAW_SHOT.replace(".png", "-approval.png") });
});

test("Agent 不提供推理强度时不显示这一行", async ({ page }) => {
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?model-brand-icons");
  await page.getByRole("button", { name: "模型选择" }).click();
  await expect(page.getByRole("group", { name: "推理强度" })).toHaveCount(0);
});

test("超长模型全名可用键盘滚动，菜单保留高亮选项", async ({ page }) => {
  await page.setViewportSize({ width: 330, height: 440 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?model-brand-icons&long-model-name");
  await page.getByRole("button", { name: "模型选择" }).click();
  const menu = page.getByRole("dialog", { name: "模型选择" });
  const search = menu.getByRole("combobox", { name: "搜索模型" });
  await search.fill("model-end");
  await search.press("ArrowDown");
  const option = menu.getByRole("option", { name: /model-end$/ });
  const list = menu.getByRole("listbox");
  const name = menu.locator("p[aria-hidden=true]");
  await expect(name).toHaveText(/model-end$/);
  await expect(option).toBeInViewport({ ratio: 1 });
  await expect(list).toBeInViewport({ ratio: 1 });
  await expect(name).toBeInViewport({ ratio: 1 });
  await expect.poll(() => name.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
  await search.press("PageDown");
  await expect.poll(() => name.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await search.press("PageUp");
  await expect.poll(() => name.evaluate((node) => node.scrollTop)).toBe(0);
  await expect(search).toBeFocused();
});

test("运行中模型可刷新，滚动列表时操作固定，换肤与字号保留焦点", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const session = await context.newPage();
  await session.setViewportSize({ width: 330, height: 660 });
  await session.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?appearance&model-refresh",
  );
  const model = session.getByRole("button", { name: "模型选择" });
  const menu = session.getByRole("dialog", { name: "模型选择" });
  const search = menu.getByRole("combobox", { name: "搜索模型" });
  const refresh = menu.getByRole("button", { name: "刷新模型" });
  const firstModel = menu.getByRole("option", {
    name: "模型 1",
    exact: true,
  });
  const list = menu.getByRole("listbox", { name: "模型选择" });
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  await model.press("Enter");
  await expect(search).toBeFocused();
  await search.fill("最新");
  await expect(menu.getByText("未找到匹配的模型")).toBeVisible();
  await search.press("Tab");
  await expect(refresh).toBeFocused();
  await refresh.press("Enter");
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("option", { name: "最新模型" }),
  ).toBeAttached();
  await expect(search).toHaveValue("最新");
  await search.fill("");
  await expect(firstModel).toHaveAttribute("aria-selected", "true");
  await list.hover();
  await session.mouse.wheel(0, 70);
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await menu.evaluate((element) => element.scrollTop)).toBe(0);
  const refreshBox = (await refresh.boundingBox())!;
  const listBox = (await list.boundingBox())!;
  expect(listBox.y).toBeGreaterThanOrEqual(refreshBox.y + refreshBox.height);
  await search.press("Tab");
  for (const [theme, px] of [
    ["暖白", 12],
    ["暗夜", 20],
    ["暖白", 14],
  ] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(refresh).toBeFocused();
    await expect
      .poll(() =>
        refresh
          .locator("svg")
          .evaluate((svg) => parseFloat(getComputedStyle(svg).inlineSize)),
      )
      .toBeCloseTo((px * 16) / 14, 1);
  }
  await refresh.press("Escape");
  await expect(menu).toBeHidden();
  await expect(model).toBeFocused();
});

test("双主题下鼠标打开模型菜单无粗框，方向键和 Tab 有焦点标记", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const session = await context.newPage();
  await session.goto("/tests/visual/sessionStatusOverlayFixture.html?appearance&model-refresh");
  const model = session.getByRole("button", { name: "模型选择" });
  const menu = session.getByRole("dialog", { name: "模型选择" });
  const search = menu.getByRole("combobox", { name: "搜索模型" });
  const refresh = menu.getByRole("button", { name: "刷新模型" });

  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await model.click();
    await expect(search).toBeFocused();
    await expect(search).toHaveCSS("box-shadow", "none");
    await expect(search).toHaveCSS("outline-style", "none");
    await expect(refresh).toHaveCSS("box-shadow", "none");

    await session.keyboard.type("模型 2");
    await search.press("ArrowDown");
    const option = menu.getByRole("option", { name: "模型 2", exact: true });
    await expect(option).toHaveAttribute("data-search-active", "true");
    await expectSoftFocus(option);
    await expect(option).toHaveCSS("outline-style", "none");
    await search.press("Tab");
    await expect(refresh).toBeFocused();
    await expectSoftFocus(refresh);
    await expect(refresh).toHaveCSS("outline-style", "none");
    await refresh.press("Escape");
    await expect(menu).toBeHidden();
    await expect(model).toBeFocused();
  }
});

test("窄窗归档提示居中或整组换行，换肤时保留操作焦点", async ({ page, context }) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const session = await context.newPage();
  await session.setViewportSize({ width: 320, height: 660 });
  await session.goto("/tests/visual/sessionStatusOverlayFixture.html?appearance&right-panel&conversation-header&connection-error&archive-notice");
  const error = session.getByRole("alert").filter({ hasText: "连接失败" });
  const archive = session.getByRole("status", { name: "归档提示" });
  const settings = error.getByRole("button", { name: "打开设置" });
  const trigger = session.getByRole("button", { name: "演示归档" });
  await trigger.press("Enter");
  const undo = archive.getByRole("button", { name: "撤销" });
  const view = archive.getByRole("button", { name: "查看" });
  const dismiss = archive.getByRole("button", { name: "关闭归档提示" });
  const heading = archive.getByText("已归档的聊天", { exact: true });
  await undo.focus();
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  const centerY = ({ y, height }: { y: number; height: number }) => y + height / 2;
  const textTop = (locator: Locator) =>
    locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element.querySelector(":scope > .action-button-label") ?? element);
      return range.getBoundingClientRect().top;
    });
  for (const [theme, px] of [["暖白", 12], ["暗夜", 20], ["暖白", 14]] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(archive).toHaveCSS("font-size", `${px - 2}px`);
    await expect(undo).toBeFocused();
    await expect(error).toContainText("检查项目的可执行文件路径");
    for (const notice of [archive, error]) {
      expect(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    const title = (await heading.boundingBox())!;
    const lineHeight = await heading.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    const icon = (await archive.locator("svg").first().boundingBox())!;
    const close = (await dismiss.boundingBox())!;
    const viewBox = (await view.boundingBox())!;
    const undoBox = (await undo.boundingBox())!;
    expect(title.height).toBeCloseTo(lineHeight, 1);
    expect(Math.abs(centerY(icon) - centerY(title))).toBeLessThan(1);
    expect(Math.abs(centerY(close) - centerY(title))).toBeLessThan(1);
    expect(undoBox.height).toBeCloseTo(viewBox.height, 1);
    expect(Math.abs(centerY(undoBox) - centerY(viewBox))).toBeLessThan(1);
    expect(undoBox.x).toBeGreaterThan(viewBox.x + viewBox.width);
    expect(Math.abs((await textTop(view)) - (await textTop(undo)))).toBeLessThan(0.25);
    if (px === 20) {
      expect(viewBox.y).toBeGreaterThan(title.y + title.height);
      await session.setViewportSize({ width: 720, height: 660 });
    } else {
      expect(Math.abs(centerY(viewBox) - centerY(title))).toBeLessThan(1);
    }
    const titleTextTop = await textTop(heading);
    expect(Math.abs((await textTop(view)) - titleTextTop)).toBeLessThan(0.25);
    expect(Math.abs((await textTop(undo)) - titleTextTop)).toBeLessThan(0.25);
    if (px === 20) await session.setViewportSize({ width: 320, height: 660 });
    expect(ratio(await color(archive, "color"), await color(archive, "background-color"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(
      await color(error, "color"),
      blend(await color(error, "background-color"), await color(error, "--color-base")),
    )).toBeGreaterThanOrEqual(4.5);
  }
  await undo.press("Enter");
  await expect(archive).toBeHidden();
  await trigger.press("Enter");
  await view.press("Enter");
  await expect(archive).toBeHidden();
  await expect(session.locator("html")).toHaveAttribute("data-opened-archive-settings", "true");
  await trigger.press("Enter");
  await dismiss.press("Enter");
  await expect(archive).toBeHidden();
  await settings.press("Enter");
  await expect(session.locator("html")).toHaveAttribute("data-opened-agent-settings", "true");

  await expect(error).toBeHidden();
});

test("状态卡显示菜单换肤保留活动项，Esc 和选择各自归还焦点", async ({ page, context }) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const session = await context.newPage();
  await session.setViewportSize({ width: 360, height: 660 });
  await session.goto("/tests/visual/sessionStatusOverlayFixture.html?appearance");
  const capsule = session.getByRole("button", { name: /^展开会话状态/ });
  await capsule.press("Enter");
  const trigger = session.getByRole("button", { name: "状态卡显示选项" });
  const menu = session.getByRole("menu", { name: "状态卡显示选项" });
  const automatic = menu.getByRole("menuitem", { name: "恢复自动展开" });
  await trigger.press("Enter");
  await menu.press("ArrowDown");
  await expect(automatic).toBeFocused();
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [["暖白", 12], ["暗夜", 20], ["暖白", 14]] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(automatic).toHaveCSS("font-size", `${px}px`);
    await expect(automatic).toBeFocused();
    expect(await color(menu, "background-color")).toEqual(await color(menu, "--color-menu"));
    expect(ratio(await color(automatic, "color"), await color(automatic, "background-color"))).toBeGreaterThanOrEqual(4.5);
  }
  await automatic.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press("Space");
  await menu.press("Home");
  await automatic.press("Enter");
  await expect(menu).toBeHidden();
  await expect(capsule).toBeFocused();
});

test("信息流模型搜索与审批菜单支持键盘选择，外观往返保留焦点与消息草稿", async ({ page, context }) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const session = await context.newPage();
  await session.setViewportSize({ width: 330, height: 660 });
  await session.goto("/tests/visual/sessionStatusOverlayFixture.html?appearance&composer-selection");
  const composer = session.getByRole("textbox", { name: "消息输入框" });
  const model = session.getByRole("button", { name: "模型选择" });
  const modelMenu = session.getByRole("dialog", { name: "模型选择" });
  const search = modelMenu.getByRole("combobox", { name: "搜索模型" });
  const review = modelMenu.getByRole("option", { name: "审核模型" });
  await composer.fill("整理发布记录");
  await model.press("Enter");
  await expect(search).toBeFocused();
  await search.press("ArrowUp");
  await expect(review).toHaveAttribute("data-search-active", "true");
  await expect(search).toHaveAttribute("aria-activedescendant", (await review.getAttribute("id"))!);

  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [["暖白", 12], ["暗夜", 20], ["暖白", 14]] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(search).toBeFocused();
    await expect(review).toHaveCSS("font-size", `${px}px`);
    await expect(review).not.toHaveCSS("box-shadow", "none");
    await expect(modelMenu.getByRole("option", { name: "快速模型" })).toHaveAttribute("aria-selected", "true");
    const base = await color(modelMenu, "background-color");
    const hover = blend(await color(review, "background-color"), base);
    expect(ratio(await color(review, "color"), hover)).toBeGreaterThanOrEqual(4.5);
    await expect(composer).toHaveValue("整理发布记录");
    await expect(composer).toHaveCSS("outline-style", "none");
    const menuBox = (await modelMenu.boundingBox())!;
    expect(menuBox.x).toBeGreaterThanOrEqual(7);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(323);
  }

  await search.press("Enter");
  await expect(modelMenu).toBeHidden();
  await expect(model).toBeFocused();
  await expect(model).toHaveText("审核模型");
  const approval = session.getByRole("button", { name: "审批默认模式" });
  const approvalMenu = session.getByRole("menu", { name: "审批默认模式" });
  await approval.press("Enter");
  await approvalMenu.press("ArrowDown");
  await expect(approvalMenu.getByRole("menuitemradio", { name: "每次询问" })).toBeFocused();
  await session.keyboard.press("Escape");
  await expect(approvalMenu).toBeHidden();
  await expect(approval).toBeFocused();
  await expect(composer).toHaveValue("整理发布记录");
  const policyIcons = approval.locator(":scope > svg");
  const policyLabel = approval.locator(":scope > .action-button-label");
  for (const mode of ["每次询问", "自动放行"]) {
    await approval.press("Enter");
    await approvalMenu.getByRole("menuitemradio", { name: mode }).click();
    await expect(policyLabel).toHaveText(mode);
    await expect(policyIcons).toHaveCount(2);
    const icon = (await policyIcons.first().boundingBox())!;
    const label = (await policyLabel.boundingBox())!;
    const chevron = (await policyIcons.last().boundingBox())!;
    expect(icon.x + icon.width).toBeLessThan(label.x);
    expect(label.x + label.width).toBeLessThan(chevron.x);
    const labelCenter = label.y + label.height / 2;
    expect(Math.abs(icon.y + icon.height / 2 - labelCenter)).toBeLessThanOrEqual(0.75);
    expect(Math.abs(chevron.y + chevron.height / 2 - labelCenter)).toBeLessThanOrEqual(0.75);
  }
});

test("提问轨道支持键盘跨越虚拟窗口，换肤时保留当前提问和焦点", async ({ page, context }) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const session = await context.newPage();
  await session.setViewportSize({ width: 1180, height: 720 });
  await session.goto("/tests/visual/sessionStatusOverlayFixture.html?appearance&long-navigation");
  const rail = session.getByRole("navigation", { name: "提问导航" });
  const first = rail.getByRole("button", { name: "跳到第 1 条提问", exact: true });
  const last = rail.getByRole("button", { name: "跳到第 90 条提问", exact: true });
  await rail.getByRole("button").last().press("Home");
  await expect(first).toBeFocused();
  await first.press("End");
  await expect(last).toBeFocused();
  const previous = rail.getByRole("button", { name: "跳到第 89 条提问", exact: true });
  await last.press("ArrowUp");
  await expect(previous).toBeFocused();
  await previous.press("Enter");
  await expect(previous).toHaveAttribute("aria-current", "location");
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [["暖白", 12], ["暗夜", 20], ["暖白", 14]] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect.poll(() => previous.locator("span").evaluate(el => parseFloat(getComputedStyle(el).width))).toBeCloseTo(12 * px / 14, 1);
    await expect(previous).toHaveAttribute("aria-current", "location");
    await expect(previous).toBeFocused();
    await expect(previous).not.toHaveCSS("box-shadow", "none");
    await expect(session.locator('[data-query-id="user-88"]')).toBeInViewport();
    const idleTick = last.locator("span");
    await expect(idleTick).toHaveCSS(
      "background-color",
      theme === "暖白" ? "rgb(199, 199, 199)" : "rgb(108, 108, 108)",
    );
    await expect(idleTick).toHaveCSS("opacity", "1");
    await expect(previous.locator("span")).not.toHaveCSS(
      "background-color",
      theme === "暖白" ? "rgb(199, 199, 199)" : "rgb(108, 108, 108)",
    );
    const label = previous.locator("span");
    const marker = await label.boundingBox();
    const row = await previous.boundingBox();
    expect(marker!.x + marker!.width).toBeLessThanOrEqual(row!.x + row!.width + 1);
  }
  await session.bringToFront();
  // 先结束虚拟列表滚动，避免滚动事件关闭新打开的悬停预览。
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await session.mouse.move(0, 0);
  await last.hover({ position: { x: 8, y: 5 } });
  await expect(last.locator("span")).toHaveCSS("background-color", "rgb(38, 38, 38)");
  await expect.poll(async () => (await last.locator("span").boundingBox())?.width ?? 0)
    .toBeGreaterThan(12);
  await session.locator("[data-session-messages]").hover();
  await session.mouse.wheel(0, -1000);
  await expect(rail.locator('[aria-current="location"]')).not.toHaveAttribute("data-query-row", "88");
});

test("空消息输入框聚焦时给原生光标留出间距，并校正占位文字位置", async ({ page }) => {
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await input.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(input).toHaveCSS("text-indent", "0px");
  expect(
    await input.evaluate((element) => {
      const placeholder = getComputedStyle(element, "::placeholder");
      return [placeholder.insetInlineStart, placeholder.insetBlockStart];
    }),
  ).toEqual(["3px", "2px"]);
  await input.pressSequentially("AAW");
  await expect(input).toHaveValue("AAW");
  await expect(input).toBeFocused();
});

test("真实消息编辑器换肤和调字号时保持草稿、选区和插入光标", async ({ page, context }) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const session = await context.newPage();
  await session.setViewportSize({ width: 390, height: 740 });
  await session.goto("/tests/visual/sessionStatusOverlayFixture.html?appearance");
  const input = session.getByRole("textbox", { name: "消息输入框" });
  const card = session.locator(".composer-card");
  const draft = "保持选区的草稿\n第二行\n第三行";
  await input.fill(draft);
  await input.press("Control+Home");
  await input.press("Home");
  await input.press("Shift+ArrowRight");
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [["暖白", 12], ["暗夜", 20], ["暖白", 14]] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(input).toHaveCSS("font-size", px + "px");
    const lineHeight = Math.max(20, px * 1.35);
    await expect(input).toHaveCSS("line-height", `${lineHeight}px`);
    await expect(input).toHaveCSS("height", `${3 * lineHeight}px`);
    await expect(input).toHaveCSS("overflow-y", "auto");
    await expect.poll(() => input.evaluate((el) => el.scrollHeight)).toBeGreaterThanOrEqual(3 * lineHeight);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(draft);
    expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 1]);
    expect(ratio(await color(input, "caret-color"), await color(card, "background-color"))).toBeGreaterThanOrEqual(4.5);
    expect(await card.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(390);
  }
});

test("浅色消息编辑区有稳定的白底细边，聚焦时不出现额外描边", async ({ page }) => {
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  const card = page.locator(".composer-card");
  async function checkSurface(warm: boolean) {
    for (const element of [input, card]) {
      for (const side of ["top", "right", "bottom", "left"])
        await expect(element).toHaveCSS("border-" + side + "-width", "0px");
      await expect(element).toHaveCSS("outline-style", "none");
    }
    await expect(input).toHaveCSS("box-shadow", "none");
    if (warm) {
      await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
      const edge = await color(card, "--color-line");
      expect(ratio(edge, await color(card, "background-color"))).toBeGreaterThan(1.2);
      expect(await card.evaluate((el) => getComputedStyle(el).boxShadow))
        .toContain(`rgb(${edge.slice(0, 3).join(", ")}) 0px 0px 0px 1px inset`);
    } else {
      await expect(card).toHaveCSS("box-shadow", /inset/);
      expect(ratio(await color(card, "background-color"), await color(card, "--color-base"))).toBeGreaterThan(1.06);
    }
  }
  for (const warm of [true, false]) {
    await page.evaluate(value => document.documentElement.classList.toggle("theme-warm", value), warm);
    await input.evaluate((el: HTMLTextAreaElement) => el.blur());
    await page.mouse.move(0, 0);
    await checkSurface(warm);
    await input.hover();
    await checkSurface(warm);
    await input.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(input).toBeFocused();
    await input.fill("消息草稿");
    await checkSurface(warm);
    await expect(input).toHaveValue("消息草稿");
  }
});

test("拖动右栏实时重排，保留长会话的阅读点和贴底状态", async ({ page }) => {
  await page.setViewportSize({ width: 1740, height: 920 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&long-navigation");
  await page.getByTestId("side-pane-toggle").click();
  const messages = page.getByRole("log", { name: "消息流" });
  const divider = page.getByRole("separator", { name: "调整右栏宽度" });
  const panel = page.getByRole("complementary", { name: "项目右侧工具栏" });
  const backToBottom = page.getByRole("button", { name: "回到底部" });
  await expect(messages.locator("[data-item-id]")).toHaveCount(150);
  await messages.hover({ position: { x: 120, y: 150 } });
  await page.mouse.wheel(0, -1200);
  await expect(backToBottom).toBeVisible();

  const layout = () => messages.evaluate((viewport) => {
    const top = viewport.getBoundingClientRect().top;
    const item = Array.from(viewport.querySelectorAll<HTMLElement>("[data-item-id]"))
      .find((entry) => entry.getBoundingClientRect().bottom > top);
    return {
      width: viewport.clientWidth,
      id: item?.dataset.itemId,
      offset: top - (item?.getBoundingClientRect().top ?? top),
    };
  });
  const original = await layout();
  expect(original.id).toBeTruthy();
  const paneWidth = await panel.evaluate((pane) => pane.clientWidth);
  const start = (await divider.boundingBox())!;
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 160, y, { steps: 8 });
  await expect.poll(() => panel.evaluate((pane) => pane.clientWidth)).toBe(paneWidth + 160);
  const held = await layout();
  expect(held.width).toBe(original.width - 160);
  expect(held.id).toBe(original.id);
  await page.mouse.up();
  await expect.poll(layout).toEqual(held);
  await expect.poll(() => panel.evaluate((pane) => pane.clientWidth)).toBe(paneWidth + 160);
  await expect.poll(async () => (await layout()).id).toBe(original.id);
  expect(Math.abs((await layout()).offset - original.offset)).toBeLessThan(2);
  await expect(backToBottom).toBeVisible();

  await backToBottom.click();
  await expect(backToBottom).toBeHidden();
  const next = (await divider.boundingBox())!;
  const nextX = next.x + next.width / 2;
  await page.mouse.move(nextX, y);
  await page.mouse.down();
  await page.mouse.move(nextX + 80, y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => panel.evaluate((pane) => pane.clientWidth)).toBe(paneWidth + 80);
  await expect.poll(() => messages.evaluate((viewport) =>
    viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
  )).toBeLessThan(2);
  await expect(backToBottom).toBeHidden();
});

for (const width of [1550, 950]) {
  test(`session status overlays the full-width chat without moving it at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto("/tests/visual/sessionStatusOverlayFixture.html");
    const messages = page.getByRole("log", { name: "消息流" });
    const input = page.getByRole("textbox", { name: "消息输入框" });
    await expect(input).toBeVisible();
    await input.fill("输入区草稿");
    await messages.hover({ position: { x: 120, y: 150 } });
    // The return button can appear before the compositor applies the wheel delta.
    const scrollTop = () => messages.evaluate((el) => el.scrollTop);
    const beforeWheel = await scrollTop();
    await page.mouse.wheel(0, -550);
    await expect.poll(scrollTop).toBeCloseTo(beforeWheel - 550, 0);
    await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();

    const layout = () => page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>("[data-session-messages]")!;
      const message = scroll.querySelector<HTMLElement>('[data-item-kind="assistant"]')!;
      const composer = document.querySelector<HTMLElement>(".composer-card")!;
      const box = (element: HTMLElement) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      return { message: box(message), composer: box(composer), scrollTop: scroll.scrollTop, scrollHeight: scroll.scrollHeight };
    });
    const original = await layout();
    const capsule = page.getByRole("button", { name: /^展开会话状态/ });
    const collapse = page.getByRole("button", { name: "收起会话状态" });
    const panel = page.locator(".session-status-panel");
    const surface = page.getByRole("region", { name: "会话状态", exact: true });

    await expect(capsule).toHaveCSS("border-radius", "12px");
    await capsule.click();
    expect(await layout()).toEqual(original);
    await expect(panel).toHaveCSS("opacity", "1");
    await expect(surface).toHaveCSS("border-radius", "12px");
    expect(await layout()).toEqual(original);
    await input.click();
    await expect(input).toHaveValue("输入区草稿");
    await expect(panel).toBeVisible();
    expect(await layout()).toEqual(original);

    await collapse.click();
    expect(await layout()).toEqual(original);
    await expect(panel).toBeHidden();
    await expect(capsule).toHaveCSS("border-radius", "12px");
    expect(await layout()).toEqual(original);

    await capsule.click();
    await page.getByRole("button", { name: "状态卡显示选项" }).click();
    await page.getByRole("menuitem", { name: "恢复自动展开" }).click();
    if (width >= 1280) await expect(panel).toHaveCSS("opacity", "1");
    else await expect(panel).toBeHidden();
    expect(await layout()).toEqual(original);
  });
}

test("session status sections animate through the shared tree branch", async ({ page }) => {
  await page.setViewportSize({ width: 950, height: 760 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?task-progress");
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  const card = page.getByRole("region", { name: "会话状态", exact: true });
  const toggle = card.getByRole("button", { name: /^任务进度/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect
    .poll(() =>
      card
        .locator("[data-task-progress]")
        .evaluate(
          (n) =>
            n
              .getAnimations({ subtree: true })
              .filter(
                (a) =>
                  a instanceof Animation &&
                  a.effect?.getTiming().iterations === 1 &&
                  a.playState === "running",
              ).length,
        ),
    )
    .toBe(0);
  const heights = await toggle.evaluate(async (button) => {
    const branch = document.getElementById(button.getAttribute("aria-controls")!)!;
    const height = () => branch.getBoundingClientRect().height;
    const openHeight = height();
    (button as HTMLButtonElement).click();
    const samples = [];
    for (let frame = 0; frame < 80; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      samples.push(height());
      if (!height()) break;
    }
    return { openHeight, samples };
  });
  expect(heights.samples.some((height) => height > 0 && height < heights.openHeight)).toBe(true);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(heights.samples.at(-1)).toBe(0);
  await toggle.focus();
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByText("核对变更范围")).toBeVisible();
});

for (const scenario of ["changed", "clean"] as const) {
  test(`会话状态的分支入口直接打开审查（${scenario}）`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 760 });
    await page.goto(
      `/tests/visual/sessionStatusOverlayFixture.html?right-panel&git=${scenario}`,
    );
    await page.getByRole("button", { name: /^展开会话状态/ }).click();
    const card = page.getByRole("region", { name: "会话状态", exact: true });
    const branch = scenario === "changed"
      ? "codex/session-status-and-repository-review"
      : "main";
    const gitLabel = `Awesome-Agent-Workflow: ${branch}`;
    const entry = card.getByRole("button", {
      name: new RegExp(`^变更 ${gitLabel}`),
    });
    await expect(entry.getByText(gitLabel)).toBeVisible();
    await expect(entry).toHaveAttribute("aria-expanded", "false");
    if (scenario === "changed") {
      await expect(entry).toContainText("+23");
      await expect(entry).toContainText("−8");
      await entry.click();
    } else {
      await expect(entry).toHaveAccessibleName(`变更 ${gitLabel}`);
      await entry.getByText(gitLabel).click();
    }
    await page.getByRole("button", { name: "文件树", exact: true }).click();
    const review = page.getByLabel("Git 文件导航");
    await expect(
      review.getByRole("button", { name: "Changes", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    if (scenario === "changed") {
      await expect(review.getByText("README.md", { exact: true })).toBeVisible();
    } else {
      await expect(page.getByLabel("Git 变更文件列表")).toContainText(
        "暂无已打开的差异",
      );
    }
  });
}

test("仓库与分支标签溢出时悬停滚动，移开后复位", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?right-panel&git=changed",
  );
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  const entry = page.getByRole("button", { name: /^变更 Awesome-Agent-Workflow:/ });
  const label = entry.getByText(/^Awesome-Agent-Workflow:/);
  await page.mouse.move(0, 0);
  await expect(label).toHaveCSS("text-overflow", "ellipsis");
  expect(await label.evaluate((element) => element.scrollWidth)).toBeGreaterThan(
    await label.evaluate((element) => element.clientWidth),
  );
  await entry.hover();
  await expect.poll(() => label.evaluate((element) => {
    const viewport = element.parentElement!.getBoundingClientRect();
    const text = element.getBoundingClientRect();
    return text.left < viewport.left && text.right <= viewport.right + 1;
  })).toBe(true);
  await expect(entry.getByText("+23")).toBeInViewport();
  await page.mouse.move(0, 0);
  await expect(label).toHaveCSS("transform", "none");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await entry.hover();
  await expect(label).toHaveCSS("animation-name", "none");
  await expect(label).toHaveCSS("transform", "none");
});

test("原生任务胶囊保留计数，任务行无浮层且完成项可展开", async ({ page }) => {
  await page.setViewportSize({ width: 950, height: 760 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?native-tasks",
  );
  const mini = page.getByRole("button", {
    name: /展开会话状态：验证任务快照.*1\/20/,
  });
  await expect(mini.getByText("· 1/20")).toBeVisible();
  await expect(page.locator(".session-status-panel ol")).toHaveCount(0);
  const messages = page.locator("[data-session-messages]");
  await messages.evaluate((element) => element.scrollTo({ top: 0 }));
  const first = page.getByText("检查第 1 项", { exact: true }).first();
  await expect(first).toBeInViewport();
  const badge = (await mini.boundingBox())!;
  expect((await first.boundingBox())!.y).toBeGreaterThan(
    badge.y + badge.height,
  );
  await mini.click();
  const card = page.getByRole("region", { name: "会话状态", exact: true });
  await expect(
    card.getByRole("progressbar", { name: "任务完成进度" }),
  ).toHaveAttribute("aria-valuenow", "1");
  await card.getByRole("button", { name: /任务进度/ }).click();
  const task = card.getByText(/^验证任务快照/);
  await expect(task).toBeVisible();
  await expect(card).toHaveCSS("opacity", "1");
  await task.hover();
  await expect(card.locator("ol [data-hint], ol [title]")).toHaveCount(0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(card.getByText("检查历史回放")).toHaveCount(0);
  await expect(card.getByText("梳理范围", { exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: /任务进度/ }).focus();
  await page.keyboard.press("Tab");
  const done = card.getByRole("button", { name: "已完成 1 项" });
  await expect(done).toBeFocused();
  const arrow = done.locator("svg.tree-chevron");
  await expect(arrow).toBeVisible();
  await expect(arrow).not.toHaveClass(/rotate-90/);
  await page.keyboard.press("Enter");
  await expect(arrow).toHaveClass(/rotate-90/);
  await expect(card.getByText("梳理范围", { exact: true })).toBeVisible();
});

test("悬浮玻璃会话状态和 Git 菜单透出背景，悬停不变成实色条", async ({ page, context }) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  await page.getByRole("switch", { name: "玻璃效果", exact: true }).press("Space");
  const session = await context.newPage();
  await session.setViewportSize({ width: 1200, height: 760 });
  await session.goto("/tests/visual/sessionStatusOverlayFixture.html?appearance&right-panel&git=clean");
  await session.getByRole("button", { name: /^展开会话状态/ }).click();
  const card = session.getByRole("region", { name: "会话状态", exact: true });
  const entry = card.getByRole("button", { name: /^变更 Awesome-Agent-Workflow:/ });
  const menu = session.getByRole("region", { name: "Git 操作" });
  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await expect(session.locator("html")).toHaveClass(theme === "暖白" ? /theme-warm/ : /^(?!.*theme-warm)/);
    await entry.hover();
    await expect(menu).toBeInViewport();
    for (const surface of [card, menu]) {
      await expect(surface).toHaveCSS("backdrop-filter", /blur/);
      const fill = await color(surface, "background-color");
      expect(fill[3]).toBeGreaterThan(0.25);
      expect(fill[3]).toBeLessThan(0.7);
      // 轮廓和底色分别验收。暖白背景上的半透明白边即使存在也几乎不可见。
      const face = blend(fill, await color(surface, "--color-glass-canvas"));
      for (const side of ["left", "bottom"]) {
        await expect(surface).toHaveCSS(`border-${side}-width`, "1px");
        const edge = blend(await color(surface, `border-${side}-color`), face);
        expect(ratio(edge, face)).toBeGreaterThan(1.4);
      }
      expect(ratio(await color(surface, "color"), blend(fill, await color(surface, "--color-base")))).toBeGreaterThanOrEqual(4.5);
    }
    expect((await color(entry, "background-color"))[3]).toBeLessThan(0.5);
    await session.keyboard.press("Escape");
    await expect(entry).toBeFocused();
    await session.mouse.move(1, 1);
  }
});

test("Git 悬停仅显示查看全部分支，Esc 返回仓库行，分支在右栏筛选", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&git=clean");
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  const entry = page.getByRole("button", { name: /^变更 Awesome-Agent-Workflow:/ });
  await entry.hover();
  const menu = page.getByRole("region", { name: "Git 操作" });
  await expect(menu).toBeInViewport();
  const card=page.getByRole("region",{name:"会话状态",exact:true})
  const bounds=(await menu.boundingBox())!
  expect(Math.abs((await card.boundingBox())!.x-bounds.x-bounds.width-8)).toBeLessThan(1)
  await menu.hover();
  await expect(menu.getByRole("searchbox")).toHaveCount(0);
  await expect(menu.getByText("origin/demo")).toHaveCount(0);
  await expect(menu.getByRole("button", { name: "查看全部分支" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(entry).toBeFocused();
  await entry.press("ArrowDown");
  await menu.getByRole("button", { name: "查看全部分支" }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByText("main", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "筛选分支", exact: true }).click();
  const branchFilter = page.getByLabel("按分支筛选");
  await branchFilter.fill("demo");
  await branchFilter.press("Enter");
  await expect(page.getByText("main", { exact: true })).toHaveCount(0);
  await expect(page.getByText("origin/demo", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "变更", exact: true }).click();
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  await expect(page.getByLabel("Git 文件导航")).toBeVisible();
});

for(const operation of ["获取远程更新","推送"]) {
test("Git 远程操作布局 "+operation, async ({page})=>{
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&git=changed&git-actions");
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  await page.getByRole("button", { name: /^变更 Awesome-Agent-Workflow:/ }).hover();
  const menu = page.getByRole("region", { name: "Git 操作" });
  await menu.getByRole("button",{name:operation,exact:true}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.getByText("origin",{exact:true})).toBeVisible();
  if(operation==="推送"){
    await expect(dialog.getByRole("button",{name:"目标分支"})).toBeVisible();
  } else {
    await expect(dialog.getByText("清理远程已删除分支的本地跟踪记录")).toBeVisible();
    await expect(dialog.getByRole("checkbox")).not.toBeChecked();
  }
  const primary=dialog.getByRole("button",{name:operation==="推送"?"预览推送":operation});
  const cancel=dialog.getByRole("button",{name:"取消"});
  await expect(primary).toBeEnabled();
  expect((await primary.boundingBox())!.y).toBe((await cancel.boundingBox())!.y);
  await dialog.screenshot({path:operation==="推送"?"out/operation-push.png":"out/operation-fetch.png"});
  await cancel.click();
  await expect(dialog).toBeHidden();
});
}

test("Git 首次打开拉取弹窗直接显示远程仓库", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&git=changed&git-actions");
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  await page.getByRole("button", { name: /^变更 Awesome-Agent-Workflow:/ }).hover();
  const menu = page.getByRole("region", { name: "Git 操作" });
  await menu.getByRole("button", { name: "拉取", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("origin", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/信任此项目|未配置远程仓库/)).toHaveCount(0);
  // 当前分支没有上游，也没有同名远程分支，必须显式选择拉取来源。
  const pull = dialog.getByRole("button", { name: "拉取更新" });
  await expect(pull).toBeDisabled();
  await dialog.getByRole("button", { name: "拉取分支" }).click();
  await page.getByRole("option", { name: "demo", exact: true }).click();
  const target=dialog.getByText("当前分支").locator("..");
  const icon=target.locator("svg");
  const gap=await icon.evaluate(el=>el.nextElementSibling!.getBoundingClientRect().left-el.getBoundingClientRect().right);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(10);
  const advanced=dialog.locator("summary").filter({hasText:"高级选项"});
  await expect(advanced.locator("svg")).toBeVisible();
  await advanced.click();
  const strategy=dialog.getByLabel("拉取策略");
  await expect(strategy).toBeVisible();
  const sourceSize=await dialog.getByRole("button",{name:"拉取分支"}).evaluate(el=>getComputedStyle(el).fontSize);
  await expect(strategy).toHaveCSS("font-size",sourceSize);
  await expect(dialog.getByLabel("远程仓库",{exact:true})).toHaveCSS("font-size",sourceSize);
  const box=await strategy.boundingBox();
  const source=await dialog.getByRole("button",{name:"拉取分支"}).boundingBox();
  expect(Math.abs(box!.x-source!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(box!.height-source!.height)).toBeLessThanOrEqual(1);
  await dialog.screenshot({path:"out/operation-pull.png"});
  await advanced.click();
  await expect(strategy).toBeHidden();
  await expect(pull).toBeEnabled();
});

test("Git 提交从悬浮菜单进入并按行预览", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&git=changed&git-actions");
  await page.getByRole("button", { name: /^展开会话状态/ }).click();
  await page.getByRole("button", { name: /^变更 Awesome-Agent-Workflow:/ }).hover();
  const menu = page.getByRole("region", { name: "Git 操作" });
  await menu.getByRole("button", { name: "提交", exact: true }).click();
  const input=page.getByLabel("提交信息")
  await expect(input).toBeFocused()
  await input.fill("更新文档")
  const drawer=page.getByRole("button",{name:"文件与提交"})
  if(await drawer.isVisible())await page.getByRole("button",{name:"关闭文件树"}).click()
  await page.getByRole("button", { name: /^展开 .*README\.md$/ }).first().click();
  const line=page.getByRole("checkbox",{name:"选择新增行 1",exact:true})
  await line.press("Space")
  if(await drawer.isVisible())await drawer.click()
  await expect(page.getByLabel("变更与提交").getByRole("checkbox",{name:/README.md/})).toHaveJSProperty("indeterminate",true)
  await expect(page.getByRole("button",{name:"提交",exact:true})).toBeEnabled()
  await page.getByRole("button",{name:"提交选项"}).click()
  await expect(page.getByRole("menuitem",{name:"提交并推送"})).toBeEnabled()
});

test("Git 历史从悬浮菜单打开，绘制合并节点并滚动至第 201 条",async({page})=>{
 await page.setViewportSize({width:1500,height:760});
 await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&git=clean&history");
 await page.getByRole("button",{name:/^展开会话状态/}).click();
 await page.getByRole("button",{name:/^变更 Awesome-Agent-Workflow:/}).hover();
 await page.getByRole("region",{name:"Git 操作"}).getByText("历史").click({timeout:2500});
 const list=page.getByLabel("提交记录列表");
 await expect(list.getByLabel("合并提交")).toBeVisible();
 await list.getByText("提交记录 201",{exact:true}).click();
 await expect(page.getByLabel("提交详情", { exact: true })).toContainText("README.md");
 expect(await list.getByRole("button").count()).toBeLessThan(100);
 await list.evaluate(el=>el.scrollTop=el.scrollHeight);
 await expect(list.getByText("提交记录 1",{exact:true})).toBeAttached();
});

test("Git 历史分支筛选使用浮层且保留详情，保留窄屏与右键菜单",async({page})=>{
 await page.setViewportSize({width:1260,height:720});
 await page.goto("/tests/visual/sessionStatusOverlayFixture.html?git=clean&history&history-wide");
 const rail=page.getByLabel("历史分支导航");
 await expect(rail).toBeHidden();
 await page.getByLabel("筛选分支").click();
 const popup=page.getByRole("listbox",{name:"历史分支筛选"});
 await expect(popup).toBeVisible();
 await expect(rail).toHaveCount(0);
 await expect(page.getByLabel("调整历史分支栏")).toHaveCount(0);
 await page.keyboard.press("Escape");
 await expect(popup).toBeHidden();
 await page.getByLabel("提交记录列表").getByText("提交记录 201",{exact:true}).click({button:"right"});
 await expect(page.getByText("复制 Hash")).toBeVisible();
 await page.keyboard.press("Escape");
 await page.getByLabel("更多提交操作").first().click({timeout:2000});
 await expect(page.getByText("复制 Hash")).toBeVisible();
 await page.keyboard.press("Escape");
 const list=page.getByLabel("提交记录列表");
 const detail=page.getByLabel("提交详情", { exact: true });
 for(const dark of [false,true])for(const glass of [false,true]){
 await page.evaluate(({dark,glass})=>{
 document.documentElement.classList.toggle("theme-warm",!dark);
 document.documentElement.classList.toggle("theme-glass",glass);
 },{dark,glass});
 await expect(rail).toBeHidden();
 await expect(detail).toBeVisible();
 expect((await detail.boundingBox())!.x).toBeGreaterThan((await list.boundingBox())!.x);
 await expect(page.getByLabel("调整历史详情栏")).toBeAttached();
 await page.setViewportSize({width:420,height:700});
 await expect(rail).toBeHidden();
 await expect(page.getByLabel("调整历史分支栏")).toHaveCount(0);
 await expect(page.getByLabel("调整历史详情栏")).toHaveCount(0);
 await expect(detail).toBeVisible();
 await expect(list).toBeVisible();
 expect(await page.evaluate(()=>document.body.scrollWidth)).toBeLessThanOrEqual(420);
 await page.setViewportSize({width:1260,height:720});
 }
});

test("Git 历史筛选排除的父提交不能让图形无限增宽",async({page})=>{
 await page.goto("/tests/visual/sessionStatusOverlayFixture.html?git=clean&history&history-wide");
 const cdp=await page.context().newCDPSession(page);
 await cdp.send("Performance.enable");
 const metrics=async()=>Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m=>[m.name,m.value]));
 await page.getByLabel("筛选提交",{exact:true}).click();
 await page.getByLabel("按提交筛选").fill("记录");
 const before=await metrics();
 const start=performance.now();
 await page.getByText("应用",{exact:true}).click();
 const list=page.getByLabel("提交记录列表");
 await expect(list.getByLabel("提交节点").first()).toBeVisible();
 await list.evaluate(el=>el.scrollTop=el.scrollHeight);
 const last=list.getByText("提交记录 1",{exact:true});
 await expect(last).toBeAttached();
 const after=await metrics();
 console.log("history filter + scroll",performance.now()-start,"ms, task ms",1000*(after.TaskDuration!-before.TaskDuration!),"heap delta bytes",after.JSHeapUsedSize!-before.JSHeapUsedSize!);
 await cdp.detach();
 expect(await list.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
 await page.getByLabel("筛选提交",{exact:true}).click();
 await page.getByLabel("按提交筛选").fill("none");
 await page.getByText("应用",{exact:true}).click();
 await expect(page.getByText("没有匹配的提交")).toBeVisible();
});

test("Git 冲突恢复入口和大列表按需展示",async({page})=>{
 await page.setViewportSize({width:1260,height:760});
 await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&git=merge");
 await page.getByRole("button",{name:/^展开会话状态/}).click();
 const card=page.getByRole("region",{name:"会话状态",exact:true});
 await card.getByText("合并中").click({timeout:3000});
 const start=performance.now();
 await page.getByRole("button",{name:"更多",exact:true}).last().click()
 await page.getByRole("menuitem",{name:"解决冲突",exact:true}).click();
 await expect(page.getByText("手动合并",{exact:true}).first()).toBeVisible()
 expect(await page.getByText("手动合并",{exact:true}).count()).toBeLessThan(100)
 await page.getByText("手动合并",{exact:true}).first().click()
 const result=page.getByLabel("合并结果");
 await expect(result).toHaveValue("const x = 1;\nold\n");
 console.log("500 conflicts editor ms",performance.now()-start);
 await expect(page.locator('[data-merge-link]')).toHaveCount(2,{timeout:1500})
 const verifyPair = async (side:string,rows:number)=>{
   const take=page.getByLabel("接受"+side+"侧第 1 处")
   const skip=page.getByLabel("忽略"+side+"侧第 1 处")
   const a=(await take.boundingBox())!, b=(await skip.boundingBox())!
   const code=page.locator("[data-merge-code]").nth(side==="左"?0:1)
   const line=await code.evaluate(el=>parseFloat(getComputedStyle(el).lineHeight))
   const center=(await code.boundingBox())!.y+(1+rows/2)*line
   for(const box of [a,b])expect(Math.abs(box.y+box.height/2-center)).toBeLessThan(1)
   expect(a.x>b.x).toBe(side==="左")
   const arrow=take.locator("svg")
   await expect(arrow.locator("path")).toHaveCount(2)
   expect(await arrow.evaluate(el=>Math.sign((el as SVGSVGElement).getScreenCTM()!.b))).toBe(side==="左"?-1:1)
   expect(Math.abs(a.x-b.x)).toBeGreaterThanOrEqual(a.width-0.5)
   for(const control of [take,skip]){
     expect(await control.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)")
   }
   expect(await take.locator("svg").evaluate(el=>getComputedStyle(el).color)).not.toBe(await skip.locator("svg").evaluate(el=>getComputedStyle(el).color))
 }
 await page.mouse.move(1,1)
 await verifyPair("左",1)
 await verifyPair("右",2)
 const initial=await result.boundingBox()
 const acceptLeft=page.getByLabel("接受左侧第 1 处")
 const rest=await acceptLeft.boundingBox()
 await acceptLeft.hover()
 await expect(acceptLeft).not.toHaveCSS("background-color","rgba(0, 0, 0, 0)")
 expect(await acceptLeft.boundingBox()).toEqual(rest)
 await page.getByLabel("接受左侧第 1 处").click()
 await expect(page.getByLabel("忽略左侧第 1 处")).toHaveCount(0)
 expect(await result.boundingBox()).toEqual(initial)
 await page.getByLabel("接受右侧第 1 处").first().click()
 await expect(result).toHaveValue("const x = 1;\nlocal\nother\nextra\n")
 await page.getByText("撤销",{exact:true}).click()
 await expect(result).toHaveValue("const x = 1;\nlocal\n")
 expect((await result.boundingBox())!.height).toBeGreaterThan(350)
 await expect(page.locator("[data-merge-code] span[style]").first()).toBeVisible({timeout:3500})
 for(const warm of [true,false])for(const glass of [true,false]){
 await page.evaluate(({warm,glass})=>{document.documentElement.classList.toggle("theme-warm",warm);document.documentElement.classList.toggle("theme-glass",glass)},{warm,glass});
 await page.mouse.move(1,1)
 await page.setViewportSize({width:1260,height:760});
 await verifyPair("右",2)
 await page.setViewportSize({width:620,height:680});
 await verifyPair("右",2)
 await expect(result).toBeInViewport();
 expect((await result.boundingBox())!.width).toBeGreaterThan(240);
 }
});

test("连接报错置于会话标题下，展开原文不改变工作台位置",async({page})=>{
 await page.setViewportSize({width:1080,height:700});
 await page.goto("/tests/visual/sessionStatusOverlayFixture.html?right-panel&conversation-header&connection-error&workbench");
 const host=page.locator("[data-toast-host]");
 await expect(host).toBeVisible();
 await host.hover();
 const bounds=(await host.boundingBox())!;
 expect(bounds.x).toBe(300);
 await page.mouse.move(10,350);
 await page.screenshot({path:"out/acp-compact.png",animations:"disabled"});
 await host.getByText("查看详情").click();
 await page.mouse.move(10,350);
 await expect(host.getByText(/Agent 暂时无法连接/)).toBeVisible();
 await page.screenshot({path:"out/acp-session.png",animations:"disabled"});
 await host.getByRole("button",{name:"关闭错误提示"}).click();
 await expect(host).toBeHidden();
});
