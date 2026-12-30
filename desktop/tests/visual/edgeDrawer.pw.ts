import { expect, test, type Locator } from "@playwright/test";
import { color } from "./contrast.ts";
import { expectSoftFocus } from "./softFocus.ts";

const fixture =
  "/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench";
const leftToggleName = "展开/收起侧边栏";

test("入口未读徽标保留完整的无障碍计数，进入侧栏时保持未读", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 650 });
  await page.goto(`${fixture}&activity-rail&unread`);
  const rail = page.getByRole("navigation", { name: "工作台导航" });
  const conversations = rail.getByRole("button", { name: "会话" });
  await expect(conversations).toHaveAccessibleDescription("101 项未读");
  await expect(conversations.getByText("99+")).toBeVisible();
  if (await conversations.getAttribute("aria-expanded") !== "true") await conversations.click();
  await expect(conversations).toHaveAccessibleDescription("101 项未读");
  await page.getByRole("button", { name: "查看会话" }).click();
  await expect(conversations.getByText("99+")).toHaveCount(0);
  await expect(conversations).not.toHaveAttribute("aria-description");
});

test("侧栏底部在两套主题下保留提醒和账号菜单，并在键盘开合时接续焦点", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const workspace = await context.newPage();
  await workspace.setViewportSize({ width: 500, height: 600 });
  await workspace.goto(`${fixture}&activity-rail&appearance&storage-notice=long`);
  const footer = workspace.getByRole("complementary", { name: "存储提醒" });
  const notice = footer.locator("[data-sidebar-footer-row]");
  const sizeLabel = notice.getByText("1234567.0/100 MiB", { exact: true });
  const rail = workspace.getByRole("navigation", { name: "工作台导航" });
  const account = rail.getByRole("button", { name: "打开账号菜单" });
  await expect(sizeLabel).toBeVisible();
  await account.press("Enter");
  const menu = workspace.getByRole("menu", { name: "账号菜单" });
  const settings = menu.getByRole("menuitem", { name: "设置" });
  await menu.press("ArrowDown");
  await expect(settings).toBeFocused();

  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [
    ["暖白", 12],
    ["暗夜", 20],
    ["暖白", 14],
  ] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(workspace.locator("html")).toHaveCSS(
      "--ui-font-size",
      `${px}px`,
    );
    await expect(settings).toBeFocused();
    await expect(sizeLabel).toBeVisible();
    expect(
      await notice.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  await settings.press("Escape");
  await expect(menu).toBeHidden();
  await expect(account).toBeFocused();
  await expect(account).not.toHaveCSS("box-shadow", "none");

  const collapse = workspace.getByRole("button", {
    name: leftToggleName,
    expanded: true,
  });
  const expand = workspace.getByRole("button", {
    name: leftToggleName,
    expanded: false,
  });
  await collapse.press("Enter");
  await expect(expand).toBeFocused();
  await expect(expand).not.toHaveCSS("box-shadow", "none");
  const compactNotice = rail.getByRole("button", { name: "诊断日志超限" });
  await expect(compactNotice).toBeVisible();
  await compactNotice.click();
  await expect(sizeLabel).toBeVisible();
  await workspace.keyboard.press("Escape");
  await workspace.mouse.move(400, 300);
  await expect(sizeLabel).toBeHidden();
  await expect(compactNotice).toBeFocused();
  await expect(compactNotice).toHaveCSS("box-shadow", "none");
  await expect(compactNotice.locator(".icon-hover-glyph")).toHaveCSS("scale", "1");
  await workspace.keyboard.press("Tab");
  await workspace.keyboard.press("Shift+Tab");
  await expect(compactNotice).toBeFocused();
  await expectSoftFocus(compactNotice);
  await compactNotice.press("Enter");
  await expect(sizeLabel).toBeVisible();
  await workspace.keyboard.press("Escape");
  await expect(sizeLabel).toBeHidden();
  await expectSoftFocus(compactNotice);
  await expand.press("Enter");
  await expect(collapse).toBeFocused();
  await expect(sizeLabel).toBeVisible();
  await notice.getByRole("button", { name: "管理" }).press("Enter");
  await expect(workspace.locator("html")).toHaveAttribute(
    "data-opened-storage",
    "true",
  );
  await expect(notice).toBeHidden();
});

test("保存失败先于容量提醒，收起侧栏仍可处理，关闭后不留空位", async ({ page }) => {
  await page.goto(`${fixture}&activity-rail&usage&storage-notice=failure`);
  const rail = page.getByRole("navigation", { name: "工作台导航" });
  const notice = rail.getByRole("complementary", { name: "存储提醒" });
  await expect(notice.getByText("项目历史保存失败")).toBeVisible();
  await expect(notice.getByText("诊断日志超限")).toBeHidden();
  await page.getByRole("button", { name: leftToggleName, expanded: true }).click();
  await notice.getByRole("button", { name: "项目历史保存失败" }).click();
  await expect(notice.getByRole("button", { name: "查看存储" })).toBeVisible();
  await notice.getByRole("button", { name: "关闭", exact: true }).click();
  await notice.getByRole("button", { name: "诊断日志超限" }).click();
  await expect(notice.getByRole("group", { name: "诊断日志超限" })).toHaveCSS("opacity", "1");
  await expect(notice.getByText("101.0/100 MiB")).toBeVisible();
  await notice.getByRole("button", { name: "关闭提醒" }).click();
  await expect(notice).toHaveCount(0);
  await page.getByRole("button", { name: leftToggleName, expanded: false }).click();
  await expect(rail.getByRole("button", { name: "使用统计" })).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("用量入口保留原图标，展开和收起后的底部按钮按视觉顺序聚焦", async ({ page }) => {
  await page.goto(`${fixture}&activity-rail&activity-rail-icons&usage&storage-notice`);
  const rail = page.getByRole("navigation", { name: "工作台导航" });
  const account = rail.getByRole("button", { name: "打开账号菜单" });
  const usage = rail.getByRole("button", { name: "使用统计" });
  const theme = rail.getByRole("button", { name: /切换至暖白|切换至暗夜/ });
  const settings = rail.getByRole("button", { name: "设置" });
  await expect(usage.locator("svg circle").first()).toHaveCSS("opacity", "0.2");
  await expect(usage.locator("svg circle").last()).toHaveAttribute("stroke-dasharray", "58 100");
  await expect(usage.locator("svg rect")).toHaveCSS("opacity", "0.42");
  await expect(usage.locator("[data-credit-ring]")).toHaveCount(0);
  await account.focus();
  for (const next of [usage, theme, settings]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  await page.getByRole("button", { name: leftToggleName, expanded: true }).click();
  await rail.getByRole("button", { name: "诊断日志超限" }).focus();
  for (const next of [usage, theme, settings, account]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  await usage.click();
  await expect(page.getByRole("tab", { name: "使用统计" })).toHaveAttribute("aria-selected", "true");
});

test("活动栏在两种主题和三档字号下保持键盘焦点与当前入口", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const workspace = await context.newPage();
  await workspace.setViewportSize({ width: 720, height: 650 });
  await workspace.goto(`${fixture}&activity-rail&appearance`);
  const rail = workspace.getByRole("navigation", { name: "工作台导航" });
  const mark = rail.getByTestId("workbench-mark");
  const wordmark = workspace.getByTestId("workbench-wordmark");
  const resizer = workspace.getByRole("separator", { name: "调整左栏宽度" });
  await expect(mark).toHaveAttribute(
    "src",
    /(?:^data:image\/svg\+xml,|aaw-logo-rail\.svg)/,
  );
  await expect
    .poll(() => mark.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  const workflow = rail.getByRole("button", { name: "工作流" });
  await workflow.press("Enter");
  await expect(workflow).toHaveAttribute("aria-current", "location");
  await expect(workflow).toHaveAttribute("aria-expanded", "true");
  await expect(workspace.getByText("当前项目的工作流")).toBeVisible();
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [
    ["暖白", 12],
    ["暗夜", 20],
    ["暖白", 14],
  ] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(workspace.locator("html")).toHaveCSS(
      "--ui-font-size",
      `${px}px`,
    );
    await expect(workflow).toBeFocused();
    await expect(workflow).toHaveAttribute("aria-current", "location");
    await expect(workflow).toHaveAttribute("aria-expanded", "true");
    await expectSoftFocus(workflow);
    await expect
      .poll(() => color(workflow, "background-color"))
      .toEqual(await color(workflow, "--color-selected"));
    await expect
      .poll(() =>
        workflow
          .locator("svg")
          .evaluate((icon) => parseFloat(getComputedStyle(icon).width)),
      )
      .toBeCloseTo((18 * px) / 14, 1);
    expect((await workflow.boundingBox())!.width).toBe(36);
    const markBounds = (await mark.boundingBox())!;
    expect(markBounds.width).toBeCloseTo((24 * px) / 14, 1);
    expect(markBounds.height).toBeCloseTo(markBounds.width, 1);
    await expect(wordmark).toHaveText(px === 20 ? "AAW" : "Awesome Agent Workspace");
    await expect(wordmark).toHaveCSS("font-style", px === 20 ? "normal" : "italic");
    if (px === 20) {
      await expect(wordmark).toHaveCSS("font-weight", "600");
      await resizer.press("End");
      await expect(wordmark).toHaveText("Awesome Agent Workspace");
      await expect(wordmark).toHaveCSS("font-style", "italic");
      await resizer.press("Home");
      await expect(wordmark).toHaveText("AAW");
      await workflow.focus();
    }
  }
  await workflow.press("Space");
  await expect(workflow).toHaveAttribute("aria-expanded", "false");
  await expect(workflow).toHaveAttribute("aria-current", "location");
  await expect(workflow).toBeFocused();
});

test("选中的活动栏入口保留各自的单色线形图标，打开设置时同时点亮齿轮", async ({
  page,
}) => {
  await page.goto(`${fixture}&activity-rail&activity-rail-icons`);
  const rail = page.getByRole("navigation", { name: "工作台导航" });
  const names = ["会话", "工作流", "任务看板", "自动任务", "插件管理", "代码审查"];
  const glyphs = new Set<string>();

  for (const name of names) {
    const entry = rail.getByRole("button", { name, exact: true });
    if ((await entry.getAttribute("aria-current")) !== "location") {
      await entry.click();
      await page.mouse.move(600, 520);
    }
    await expect(entry).toHaveAttribute("aria-current", "location");
    const icon = entry.locator("svg");
    await expect(icon).toBeVisible();
    await expect(entry.locator("img")).toBeHidden();
    glyphs.add(await icon.innerHTML());
    for (const other of names.filter((label) => label !== name)) {
      const inactive = rail.getByRole("button", { name: other, exact: true });
      await expect(inactive.locator("svg")).toBeVisible();
      await expect(inactive.locator("img")).toBeHidden();
    }
  }
  expect(glyphs.size).toBe(names.length);

  const scheduled = rail.getByRole("button", { name: "自动任务" });
  await scheduled.click();
  await expect(scheduled.getByText("15", { exact: true })).toBeVisible();
  await expect(scheduled).toHaveAccessibleDescription("15 项未读");
  const settings = rail.getByTestId("task-settings-button");
  await expect(settings.locator("svg")).toBeVisible();
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toBeVisible();
  await expect(settings).toHaveAttribute("aria-expanded", "true");
  await expect(settings).toHaveAttribute("data-active", "true");
  await expect(settings.locator("svg")).toBeVisible();
  await expect(scheduled.locator("svg")).toBeVisible();
  await dialog.getByRole("button", { name: "关闭设置" }).click();
  await expect(dialog).toBeHidden();
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  await expect(settings.locator("svg")).toBeVisible();
  await expect(scheduled.locator("svg")).toBeVisible();
});

test("活动栏仅在悬停时切换彩色图标，离开后恢复线稿和选中底色", async ({ page }) => {
  await page.goto(`${fixture}&activity-rail&activity-rail-icons`);
  const rail = page.getByRole("navigation", { name: "工作台导航" });
  for (const name of ["会话", "工作流", "任务看板", "自动任务", "插件管理", "代码审查"]) {
    const entry = rail.getByRole("button", { name, exact: true });
    const outline = entry.locator("svg");
    await expect(outline).toBeVisible();
    const clickArea = await entry.boundingBox();
    const glyph = await outline.innerHTML();
    const selected = await entry.getAttribute("aria-current");
    const image = entry.locator("img");
    await entry.hover();
    expect(await entry.getAttribute("aria-current")).toBe(selected);
    await expect
      .poll(() =>
        entry
          .locator(".icon-hover-glyph")
          .evaluate((el) => parseFloat(getComputedStyle(el).scale)),
      )
      .toBeGreaterThan(1);
    expect(await entry.boundingBox()).toEqual(clickArea);
    await expect(outline).toBeHidden();
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    if (name === "自动任务") await expect(entry.getByText("15")).toBeVisible();
    if (!selected) await entry.click();
    await page.mouse.move(600, 520);
    await expect(entry).toHaveAttribute("data-active", "true");
    await expect(image).toBeHidden();
    expect(await entry.boundingBox()).toEqual(clickArea);
    await expect(outline).toBeVisible();
    expect(await outline.innerHTML()).toBe(glyph);
  }
});

test("侧栏开合全程保持导航和头像位置，收起后在 56px 内居中", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1480, height: 800 });
  await page.goto(`${fixture}&activity-rail&usage`);
  const rail = page.getByRole("navigation", { name: "工作台导航" });
  const drawer = page.locator('[data-edge-drawer="left"]');
  const sidebar = page.locator(".workspace-sidebar");
  const entries = rail.getByTestId("activity-rail-entries");
  const conversations = entries.getByRole("button", { name: "会话" });
  const workflows = entries.getByRole("button", { name: "工作流" });
  const settings = rail.getByRole("button", { name: "设置" });
  const account = rail.getByRole("button", { name: "打开账号菜单" });
  const logo = entries.getByTestId("workbench-mark");
  const avatar = account.locator(".sidebar-account-avatar");
  const header = drawer.getByRole("button", { name: leftToggleName });
  const wordmark = drawer.getByTestId("workbench-wordmark");
  await expect(drawer).toHaveCSS("border-radius", "0px");
  await expect(sidebar).toHaveCSS("border-inline-end-width", "1px");
  await expect(sidebar).not.toHaveCSS("background-image", "none");
  await expect(rail.getByTestId("workbench-sidebar-divider")).toHaveCount(0);
  await expect(page.getByTestId("sidebar-header-seam")).toHaveCount(0);
  await expect(wordmark).toHaveText("Awesome Agent Workspace");
  await expect(header.locator("svg path")).toHaveCount(2);
  const centerX = async (el: Locator) => {
    const box = (await el.boundingBox())!;
    return box.x + box.width / 2;
  };
  const centerY = async (el: Locator) => {
    const box = (await el.boundingBox())!;
    return box.y + box.height / 2;
  };
  const origin = await centerX(conversations);
  await expect(sidebar).toHaveCSS("width", "308px");
  expect(origin).toBeCloseTo(28, 0);
  expect(await centerX(logo)).toBeCloseTo(origin, 0);
  expect(await centerX(workflows)).toBeCloseTo(origin, 0);
  expect(await centerY(logo)).toBeCloseTo(await centerY(wordmark), 0);
  expect(await centerY(header)).toBeCloseTo(await centerY(wordmark), 0);
  expect(await centerY(settings)).toBeCloseTo(await centerY(account), 0);
  // 头部位于 1px 分隔线内，底部沿整个侧栏布局。
  expect(Math.abs(await centerX(settings) - await centerX(header))).toBeLessThanOrEqual(1);
  const warningBox = (await rail.getByRole("status").boundingBox())!;
  expect(warningBox.y + warningBox.height).toBeLessThanOrEqual((await account.boundingBox())!.y);
  // 折叠时工具切换为竖排，展开时账号行会被挤窄，首尾对齐也可能在中途跳动。
  const track = await rail.evaluateHandle((nav) => {
    const positions = new Set<string>();
    let frame = 0;
    const sample = () => {
      const items = nav.querySelectorAll("[data-rail-entries] button, [data-testid=workbench-mark], .sidebar-account-avatar");
      positions.add(JSON.stringify(Array.from(items, (item) => item.getBoundingClientRect())));
      frame = requestAnimationFrame(sample);
    };
    sample();
    return () => {
      cancelAnimationFrame(frame);
      return [...positions];
    };
  });
  await conversations.click();
  await expect(drawer).toBeHidden();
  await expect(conversations).toHaveAttribute("aria-expanded", "false");
  await expect(rail).toHaveCSS("width", "56px");
  for (const item of [logo, conversations, workflows, settings, account, avatar]) {
    expect(await centerX(item)).toBeCloseTo(origin, 0);
  }
  expect(await centerY(settings)).toBeLessThan(await centerY(account));
  await expect(page.getByTestId("workbench-mark")).toHaveCount(1);
  await account.click();
  await expect(page.getByRole("menu", { name: "账号菜单" })).toBeVisible();
  await page.keyboard.press("Escape");
  await workflows.click();
  await expect(drawer.getByText("当前项目的工作流")).toBeVisible();
  await expect(workflows).toHaveAttribute("aria-expanded", "true");
  await expect(settings).toBeVisible();
  await expect.poll(() => centerX(workflows)).toBeCloseTo(origin, 0);
  await expect(sidebar).toHaveCSS("width", "308px");
  expect(await centerX(avatar)).toBeCloseTo(origin, 0);
  expect(await track.evaluate((stop) => stop())).toHaveLength(1);
});

test("左栏越过最小宽度渐隐，双向拖动松手才切换并恢复原宽度", async ({ page }) => {
  await page.goto(`${fixture}&activity-rail&usage`);
  const grip = page.getByRole("separator", { name: "调整左栏宽度" });
  const sidebar = page.locator(".workspace-sidebar");
  const drawer = page.locator('[data-edge-drawer="left"]');
  const drag = async (dx: number) => {
    const box = (await grip.boundingBox())!;
    const x = box.x + box.width / 2;
    await page.mouse.move(x, 320);
    await page.mouse.down();
    await page.mouse.move(x + dx, 320, { steps: 5 });
  };
  const seam = (await grip.boundingBox())!;
  const indicator = grip.locator("[aria-hidden]");
  for (const offset of [-5, 5]) {
    await page.mouse.move(seam.x + offset, 320);
    await expect.poll(() => grip.evaluate(el => el.matches(":hover"))).toBe(true);
  }
  await drag(80);
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "388px");
  await drag(-144);
  await expect(indicator).toHaveCSS("opacity", "1");
  await expect(sidebar).toHaveCSS("width", "244px");
  await expect(drawer).toHaveCSS("filter", /blur/);
  await expect(drawer).toHaveCSS("opacity", /^0\./);
  await expect(drawer).toHaveAttribute("data-edge-drawer-open", "true");
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "56px");
  await expect(drawer).toBeHidden();
  await expect(grip).not.toBeFocused();
  await expect(indicator).toHaveCSS("opacity", "0");
  await drag(63);
  await expect(sidebar).toHaveCSS("width", "119px");
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "56px");
  await drag(64);
  await expect(sidebar).toHaveCSS("width", "120px");
  await expect(drawer).toHaveCSS("opacity", /^0\./);
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "388px");
  await expect(drawer).toHaveCSS("opacity", "1");
  await expect(grip).not.toBeFocused();
  await expect(indicator).toHaveCSS("opacity", "0");
  await drag(-160);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "388px");
  await drag(-143);
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "308px");
  await drag(-252);
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "56px");
  await expect(indicator).toHaveCSS("opacity", "0");
  await page.mouse.move(110, 320);
  await grip.hover();
  await expect(indicator).toHaveCSS("opacity", "1");
});

async function sampleTrajectory(trigger: Locator, side: "left" | "right") {
  return trigger.evaluate(async (button, side) => {
    const drawer = document.querySelector<HTMLElement>(
      `[data-edge-drawer="${side}"]`,
    )!;
    const parent = drawer.parentElement!;
    // 过渡只有 200ms，机器忙时一帧就可能超过它；在滑动状态写入的当下取样，不等下一帧。
    const transition = await new Promise<Animation | undefined>((resolve) => {
      const observer = new MutationObserver(() => {
        // Force style calculation before inspecting the generated CSS transition.
        drawer.getBoundingClientRect();
        const found = drawer
          .getAnimations()
          .find(
            (animation) =>
              animation instanceof CSSTransition &&
              animation.transitionProperty === "translate",
          );
        if (!found) return;
        found.pause();
        observer.disconnect();
        resolve(found);
      });
      observer.observe(drawer, { attributes: true });
      setTimeout(() => {
        observer.disconnect();
        resolve(undefined);
      }, 5_000);
      (button as HTMLButtonElement).click();
    });
    if (!transition?.effect)
      throw new Error("Expected the shared drawer transition");
    transition.pause();
    const duration = transition.effect.getComputedTiming().activeDuration;
    if (typeof duration !== "number")
      throw new Error("Expected a time-based drawer transition");
    const measurement = (fraction: number) => {
      transition.currentTime = duration * fraction;
      const { left, right } = drawer.getBoundingClientRect();
      const owner = parent.getBoundingClientRect();
      return Math.round(
        side === "left" ? right - owner.left : owner.right - left,
      );
    };
    const samples = [measurement(0), measurement(0.4), measurement(0.99)];
    transition.play();
    return samples;
  }, side);
}

for (const [side, width] of [
  ["left", 1480],
  ["right", 1480],
  ["right", 595],
] as const) {
  test(`${side} drawer at ${width}px moves in and out through its own edge`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(fixture);
    const drawer = page.locator(`[data-edge-drawer="${side}"]`);
    const toggle =
      side === "left"
        ? page.getByRole("button", { name: leftToggleName })
        : page.getByTestId("side-pane-toggle");
    if (side === "left") await toggle.click();
    await expect(drawer).toBeHidden();

    const [entry, entering, open] = await sampleTrajectory(toggle, side);
    expect(Math.abs(entry!)).toBeLessThanOrEqual(2);
    expect(entering!).toBeGreaterThan(20);
    expect(open!).toBeGreaterThan(entering!);
    await expect(drawer).toBeVisible();
    await expect(drawer).not.toHaveAttribute("data-edge-drawer-sliding");
    const [departure, leaving, exit] = await sampleTrajectory(toggle, side);
    expect(departure!).toBeGreaterThan(leaving!);
    expect(leaving!).toBeGreaterThan(0);
    expect(Math.abs(exit!)).toBeLessThanOrEqual(2);
    await expect(drawer).toBeHidden();
  });
}

test("reversing the right drawer before it settles preserves its open content", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1480, height: 800 });
  await page.goto(fixture);
  const toggle = page.getByTestId("side-pane-toggle");
  await toggle.evaluate(async (button) => {
    const click = () => (button as HTMLButtonElement).click();
    const nextFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    click();
    await nextFrame();
    await nextFrame();
    click();
    await nextFrame();
    await nextFrame();
    click();
  });
  const drawer = page.locator('[data-edge-drawer="right"]');
  await expect(drawer).toBeVisible();
  await expect(drawer).not.toHaveAttribute("inert");
  await expect(drawer).not.toHaveAttribute("data-edge-drawer-sliding");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(drawer.getByLabel("搜索文件")).toBeVisible();
});

test("the right drawer stays on its edge when the left sidebar moves the workspace across the overlay breakpoint", async ({
  page,
}) => {
  await page.setViewportSize({ width: 850, height: 800 });
  await page.goto(fixture);
  const offsets = await page
    .getByTestId("side-pane-toggle")
    .evaluate(async (button, leftToggleName) => {
      const left = document.querySelector<HTMLButtonElement>(
        `[data-edge-drawer="left"] button[aria-label="${leftToggleName}"]`,
      )!;
      const right = document.querySelector<HTMLElement>(
        '[data-edge-drawer="right"]',
      )!;
      left.click();
      (button as HTMLButtonElement).click();
      const offsets = [];
      for (let frame = 0; frame < 24; frame++) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        offsets.push(
          right.getBoundingClientRect().right -
            right.parentElement!.getBoundingClientRect().right,
        );
      }
      return offsets;
    }, leftToggleName);
  expect(offsets.some((offset) => offset > 10)).toBe(true);
  expect(offsets.every((offset) => offset >= -1)).toBe(true);
  await expect(page.locator('[data-edge-drawer="right"]')).not.toHaveAttribute(
    "data-edge-drawer-sliding",
  );
});

test("both drawer surfaces settle immediately with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1480, height: 800 });
  await page.goto(fixture);
  for (const side of ["left", "right"] as const) {
    const drawer = page.locator(`[data-edge-drawer="${side}"]`);
    const toggle =
      side === "left"
        ? page.getByRole("button", { name: leftToggleName })
        : page.getByTestId("side-pane-toggle");
    await toggle.click();
    if (side === "left") await expect(drawer).toBeHidden();
    else await expect(drawer).toBeVisible();
    await expect(drawer).not.toHaveAttribute("data-edge-drawer-sliding");
    expect(await drawer.evaluate((el) => el.getAnimations().length)).toBe(0);
  }
});
