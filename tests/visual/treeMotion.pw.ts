import { expect, test } from "@playwright/test";
import { blend, color, ratio } from "./contrast.ts";

test("V19–20 展开同名子会话并核对分支，按 ID 打开且不重复创建", async ({ page }) => {
  await page.goto("/tests/visual/treeMotionFixture.html?sessions&fork&fork-review");
  const tree = page.getByRole("main", { name: "项目与会话" });
  const review = tree.getByRole("button", { name: /分支待核对/ });
  const branch = tree.getByRole("button", { name: /打开 相同标题 branch-01/ });
  const task = tree.getByRole("button", { name: /打开 相同标题 task-02/ });
  await expect(review).toHaveAttribute("aria-expanded", "false");
  await review.click();
  await expect(branch).toBeVisible();
  await expect(task).toBeVisible();
  await task.click();
  await expect(task).toHaveAttribute("aria-current", "page");
  await expect(review).toBeVisible();
  await branch.click();
  await expect(branch).toHaveAttribute("aria-current", "page");
  await tree.getByRole("button", { name: "确认是分支" }).click();
  await expect(review).toHaveCount(0);
  await expect(branch).toHaveCount(0);
  await expect(tree.getByRole("button", { name: /子会话.*1/ })).toBeVisible();
  await expect(tree.getByText("相同标题", { exact: true })).toHaveCount(2);
  await expect(page.locator("html")).not.toHaveAttribute("data-forked-from");
});

test("回复分支在复制和用量之间，两个入口均需确认", async ({ page }) => {
  await page.goto(
    "/tests/visual/treeMotionFixture.html?sessions&fork&fork-progress",
  );
  const feed = page.getByRole("region", { name: "信息流" });
  await feed.hover();
  const replyAction = feed.getByRole("button", { name: "分支到新聊天" });
  await expect(replyAction).toBeVisible();
  const copy = await feed.getByRole("button", { name: "复制消息" }).boundingBox();
  const fork = await replyAction.boundingBox();
  const usage = await feed.getByRole("button", { name: /用量/ }).boundingBox();
  expect(copy!.x + copy!.width).toBeLessThan(fork!.x);
  expect(fork!.x + fork!.width).toBeLessThan(usage!.x);
  const html = page.locator("html");
  await replyAction.click();
  const confirm = page.getByRole("dialog", { name: "分支到新聊天" });
  await expect(confirm).toContainText("截至这条回复");
  await expect(html).not.toHaveAttribute("data-forked-from");
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await replyAction.click();
  await confirm.getByRole("button", { name: "确认分支" }).click();
  const steps = confirm.getByRole("list", { name: "分支步骤" });
  await expect(confirm.getByRole("button", { name: "取消" })).toBeDisabled();
  await expect(steps.locator('[aria-current="step"]')).toContainText(
    "创建分支",
  );
  await expect(steps.getByRole("listitem").first()).toContainText("已完成");
  await expect(steps.getByRole("listitem").last()).toContainText("待开始");
  await expect(confirm.getByText(/^总耗时 [1-9]\d*\.\d 秒$/)).toBeVisible();
  await expect(steps.getByRole("listitem").last()).toContainText("已完成");
  await expect(
    confirm.getByRole("button", { name: "打开新聊天…" }),
  ).toBeDisabled();
  await expect(html).toHaveAttribute("data-forked-from", "answer");

  await page
    .getByRole("button", { name: /整理部署手册/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "分支到新聊天" }).click();
  await expect(confirm).toContainText("全部历史");
  await expect(html).toHaveAttribute("data-forked-from", "answer");
  await confirm.getByRole("button", { name: "确认分支" }).click();
  await expect(html).toHaveAttribute("data-forked-from", "session");
});

test("tree branches animate and rapid reversal retains interaction state", async ({
  page,
}) => {
  await page.goto("/tests/visual/treeMotionFixture.html");
  const button = page.getByRole("button", { name: /目录/ });
  const branch = page.locator(".tree-branch").first();
  await expect(branch).toHaveAttribute("data-open", "false");
  await button.click();
  await expect(branch).toHaveAttribute("data-open", "true");
  await expect(branch).toHaveCSS("transition-duration", /0.18s/);
  await button.click();
  await expect(branch).toHaveAttribute("inert", "");
  await button.click();
  await expect(branch).toHaveAttribute("data-open", "true");
  await expect(page.getByText("子节点")).toBeVisible();
});
test("reduced motion removes tree animations", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/visual/treeMotionFixture.html");
  await expect(page.locator(".tree-branch").first()).toHaveCSS(
    "transition-duration",
    "0s",
  );
  await page.getByRole("button", { name: /目录/ }).click();
  const expanded = page.locator(".tree-branch").first();
  await expect(expanded).toHaveAttribute("data-open", "true");
  await expect(expanded).toHaveCSS("transition-duration", "0s");
  await expect(page.locator(".tree-chevron").first()).toHaveCSS(
    "transition-duration",
    "0s",
  );
  await expect(page.locator(".tree-row-enter").first()).toHaveCSS(
    "animation-name",
    "none",
  );
});

test("会话确认归档后原位收拢，撤销后回到原行", async ({ page }) => {
  await page.goto("/tests/visual/treeMotionFixture.html?sessions&archive-rows=4");
  const session = page.getByRole("button", { name: /整理部署手册/ });
  const row = session.locator("..");
  const next = page.getByRole("button", { name: "归档测试会话 1", exact: true });
  const before = (await next.boundingBox())!.y;
  const firstPosition = (await session.boundingBox())!.y;

  await row.getByRole("button", { name: "归档任务", exact: true }).press("Enter");
  await row.getByRole("button", { name: "确认归档" }).press("Enter");
  const exiting = page.locator('[data-session-archive-motion="archive"]');
  await expect(exiting).toHaveAttribute("inert", "");
  const notice = page.getByRole("status", { name: "归档提示" });
  await expect(notice).toBeVisible();
  await expect(exiting).toHaveCount(0);
  await expect(session).toHaveCount(0);
  expect((await next.boundingBox())!.y).toBeLessThan(before);

  await notice.getByRole("button", { name: "撤销" }).press("Enter");
  await expect(page.locator('[data-session-archive-motion="restore"]')).toBeAttached();
  await expect(page.locator("[data-session-archive-motion]")).toHaveCount(0);
  expect((await session.boundingBox())!.y).toBeCloseTo(firstPosition, 0);
  expect((await next.boundingBox())!.y).toBeCloseTo(before, 0);
});

test("减少动态效果时归档和撤销直接更新会话列表", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/visual/treeMotionFixture.html?sessions&archive-rows=4");
  const session = page.getByRole("button", { name: /整理部署手册/ });
  const row = session.locator("..");
  await row.getByRole("button", { name: "归档任务", exact: true }).press("Enter");
  await row.getByRole("button", { name: "确认归档" }).press("Enter");
  await expect(session).toHaveCount(0);
  await expect(page.locator("[data-session-archive-motion]")).toHaveCount(0);
  await page.getByRole("button", { name: "撤销", exact: true }).press("Enter");
  await expect(session).toBeVisible();
  await expect(page.locator("[data-session-archive-motion]")).toHaveCount(0);
});

test("项目更多操作打开重命名弹窗，Esc 取消，Enter 保存", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 });
  await page.goto("/tests/visual/treeMotionFixture.html?sessions");
  const tree = page.getByRole("main", { name: "项目与会话" });
  const project = tree.getByRole("button", { name: "design-workbench" });
  const actions = tree.getByRole("button", { name: "更多操作" });
  const dialog = page.getByRole("dialog", { name: "重命名项目" });
  const input = dialog.getByRole("textbox", { name: "项目名称" });
  const open = async () => {
    await actions.focus();
    await actions.press("Enter");
    await page.getByRole("menuitem", { name: "重命名项目" }).click();
    await expect(input).toBeFocused();
  };
  await open();
  await expect(input).toHaveValue("design-workbench");
  await input.dispatchEvent("contextmenu");
  await expect(page.getByRole("menu", { name: "项目菜单" })).toBeHidden();
  await input.fill("取消的名称");
  await input.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(project).toBeVisible();
  await open();
  await input.fill("新的项目名称");
  await input.press("Enter");
  await expect(dialog).toBeHidden();
  const renamed = tree.getByRole("button", { name: "新的项目名称" });
  await expect(renamed).toHaveAttribute("aria-expanded", "true");
  await renamed.hover();
  await expect(page.getByRole("group", { name: "项目详情" })).toContainText("新的项目名称");
});

test("nonvirtual file directory uses shared height and opacity motion", async ({
  page,
}) => {
  await page.goto("/tests/visual/treeMotionFixture.html");
  const tree = page.getByRole("tree", { name: "文件" });
  const folder = tree.getByRole("treeitem", { name: /docs/ });
  const branch = tree.locator(".tree-branch");
  const glyph = folder.locator("svg");
  await expect(glyph).toHaveCount(1);
  const closedDrawing = await glyph.locator("path").getAttribute("d");
  await expect(branch).toHaveAttribute("data-open", "false");
  await folder.press("ArrowRight");
  await expect(branch).toHaveAttribute("data-open", "true");
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await expect(glyph.locator("path")).not.toHaveAttribute("d", closedDrawing!);
  await expect(folder).toBeFocused();
  await expect(branch).toHaveCSS("transition-duration", /0.18s/);
  await expect(tree.getByRole("treeitem", { name: /test.ts/ })).toBeVisible();
  await folder.press("ArrowLeft");
  await expect(branch).toHaveAttribute("data-open", "false");
  await expect(glyph.locator("path")).toHaveAttribute("d", closedDrawing!);
  await expect(branch).toHaveAttribute("inert", "");
  await folder.click();
  await expect(tree.getByRole("treeitem", { name: /test.ts/ })).toBeVisible();
});

test("项目树在切换外观时保留展开、当前会话和行内操作的键盘焦点", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const sidebar = await context.newPage();
  await sidebar.emulateMedia({ reducedMotion: "reduce" });
  await sidebar.setViewportSize({ width: 288, height: 600 });
  await sidebar.goto("/tests/visual/treeMotionFixture.html?sessions");
  const tree = sidebar.getByRole("main", { name: "项目与会话" });
  const project = tree.getByRole("button", { name: "design-workbench" });
  await expect(project).toHaveAttribute("aria-current", "true");
  await project.press("Enter");
  await expect(project).toHaveAttribute("aria-expanded", "false");
  await expect(project).toBeFocused();
  const actions = tree.getByRole("button", { name: "更多操作" });
  await expect(actions).toBeVisible();
  await sidebar.keyboard.press("Tab");
  await expect(tree.getByRole("button", { name: "浏览项目文件" })).toBeFocused();
  await sidebar.keyboard.press("Tab");
  await expect(project.locator("..").getByRole("button", { name: "新建会话" })).toBeFocused();
  await sidebar.keyboard.press("Tab");
  await expect(actions).toBeFocused();
  await expect(actions).not.toHaveCSS("box-shadow", "none");
  await actions.press("Enter");
  const projectMenu = sidebar.getByRole("menu", { name: "项目菜单" });
  await expect(projectMenu).toBeFocused();
  const pin = projectMenu.getByRole("menuitem", { name: "置顶", exact: true });
  const remove = projectMenu.getByRole("menuitem", { name: "从列表移除" });
  for (const theme of ["暖白", "暗夜", "暖白"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await pin.hover();
    expect(await color(remove, "color")).toEqual(await color(pin, "color"));
    await remove.hover();
    expect(await color(remove, "color")).toEqual(await color(pin, "color"));
    expect(await color(remove, "background-color")).toEqual(
      await color(remove, "--color-menu-hover"),
    );
  }
  await projectMenu.press("End");
  await expect(remove).toBeFocused();
  expect(await color(remove, "color")).toEqual(await color(pin, "color"));
  await projectMenu.press("Escape");
  await expect(actions).toBeFocused();
  await project.press("Enter");
  const expanded = tree.getByRole("button", { name: "发布准备，2 个会话" });
  await expect(expanded).toHaveAttribute("aria-expanded", "false");
  await expanded.press("Enter");
  await expect(expanded).toHaveAttribute("aria-expanded", "true");
  const done = tree.getByRole("button", { name: "已完成的会话，1 个" });
  await done.press("Enter");
  const group = tree.getByRole("list", { name: "发布准备 的会话" });
  const session = group.getByRole("button", { name: "归档前复核" });
  await session.press("Enter");
  await expect(session).toHaveAttribute("aria-current", "true");
  await expect(project).not.toHaveAttribute("aria-current", "true");
  await expect(
    group.getByRole("button", {
      name: "归档任务（会话回合运行中，暂不可归档）",
    }),
  ).toBeDisabled();
  const row = session.locator("..");
  const star = row.getByRole("button", { name: "星标会话" });
  await session.press("Tab");
  await expect(star).toBeFocused();
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [
    ["暖白", 12],
    ["暗夜", 20],
    ["暖白", 14],
  ] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    const title = session.getByText("归档前复核");
    await expect(title).toHaveCSS("font-size", px + "px");
    await expect(star).toBeFocused();
    await expect(star).toHaveCSS("opacity", "1");
    await expect(star).not.toHaveCSS("box-shadow", "none");
    await expect(session).toHaveAttribute("aria-current", "true");
    await expect(expanded).toHaveAttribute("aria-expanded", "true");
    await expect(done).toHaveAttribute("aria-expanded", "true");
    await expect
      .poll(async () =>
        Math.abs((await star.locator("svg").boundingBox())!.width - px),
      )
      .toBeLessThan(0.1);
    const backdrop = await color(tree, "background-color");
    const selectedToken = await color(row, "--color-selected");
    await expect.poll(() => color(row, "background-color")).toEqual(selectedToken);
    const selected = blend(selectedToken, backdrop);
    expect(ratio(await color(title, "color"), selected)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      ratio(await color(star, "--color-focus-ring"), selected),
    ).toBeGreaterThanOrEqual(3);
    expect(await tree.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
      288,
    );
  }
  await star.press("Enter");
  const unstar = row.getByRole("button", { name: "取消星标会话" });
  await expect(unstar).toHaveAttribute("aria-pressed", "true");
  const mark = session.getByRole("img", { name: "已星标" }).locator("svg");
  const title = session.getByText("归档前复核");
  expect((await mark.boundingBox())!.x).toBeLessThan((await title.boundingBox())!.x);
  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await expect(sidebar.locator("html")).toHaveCSS("color-scheme", theme === "暖白" ? "light" : "dark");
    const stroke = await color(mark, "stroke");
    expect(stroke[0]).toBeGreaterThan(stroke[1]);
    expect(stroke[1]).toBeGreaterThan(stroke[2]);
    expect(await mark.evaluate((el) => Number(getComputedStyle(el).fillOpacity))).toBeLessThan(0.1);
    const background = blend(await color(row, "background-color"), await color(tree, "background-color"));
    expect(ratio(stroke, background)).toBeGreaterThanOrEqual(3);
    await expect(unstar).toBeFocused();
  }
  const archive = row.getByRole("button", { name: "归档任务" });
  await archive.press("Enter");
  const confirm = row.getByRole("button", { name: "确认归档" });
  await expect(confirm).toBeFocused();
  await confirm.press("Escape");
  await expect(archive).toBeFocused();
  await expect(session).toHaveAttribute("aria-current", "true");
});

for (const deviceScaleFactor of [1, 1.25, 1.5, 2]) {
  test.describe(`点阵球在 ${deviceScaleFactor * 100}% 显示缩放下`, () => {
    test.use({ deviceScaleFactor });
    test("连续两轮暂停和恢复后球心、点阵外径保持稳定", async ({ page }) => {
      await page.goto("/tests/visual/treeMotionFixture.html?orb");
      const canvas = page.getByRole("status", { name: "工作中" }).locator("canvas");
      for (const action of ["", "暂停", "继续", "下一轮", "暂停", "继续"]) {
        if (action) await page.getByRole("button", { name: action }).click();
        const [left, right] = await canvas.evaluate(async (node: HTMLCanvasElement) => {
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          const { width, height } = node;
          const pixels = node.getContext("2d")!.getImageData(0, 0, width, height).data;
          let min = width;
          let max = 0;
          for (let i = 0; i < pixels.length / 4; i++) {
            if (pixels[i * 4 + 3]! < 10) continue;
            min = Math.min(min, i % width);
            max = Math.max(max, i % width + 1);
          }
          return [min / width, max / width] as const;
        });
        expect(right - left).toBeGreaterThan(0.72);
        expect(Math.abs((right + left) / 2 - 0.5)).toBeLessThan(0.08);
      }
    });
    test("切换窗口宽度时保持两倍字号，画布按像素比绘制", async ({ page }) => {
      await page.goto("/tests/visual/treeMotionFixture.html?sessions&running");
      const feed = page.getByRole("status", { name: "工作中" });
      const canvas = feed.locator("canvas");
      for (const width of [820, 1920]) {
        await page.setViewportSize({ width, height: 680 });
        await expect(canvas).toBeVisible();
        await expect(canvas).toHaveCSS("width", "28px");
        await expect(canvas).toHaveCSS("height", "28px");
        await expect(canvas).toHaveAttribute(
          "width",
          String(28 * deviceScaleFactor),
        );
        await expect(canvas).toHaveAttribute(
          "height",
          String(28 * deviceScaleFactor),
        );
      }
    });
  });
}

test("侧栏右侧在运行圈与操作间切换，运行圈与信息流点阵球跟随字号", async ({ page, context }) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const view = await context.newPage();
  await view.setViewportSize({ width: 820, height: 680 });
  await view.goto("/tests/visual/treeMotionFixture.html?sessions&running");
  const tree = view.getByRole("main", { name: "项目与会话" });
  const session = tree.getByRole("button", { name: /整理部署手册/ });
  const feed = view.getByRole("status", { name: "工作中" });
  const pinned = tree.getByRole("list", { name: "置顶任务" });
  await expect(pinned.getByRole("img", { name: "运行中" })).toBeVisible();
  await expect(session).toHaveCount(1);
  const projectSession = session;
  const row = projectSession.locator("..");
  const running = row.getByRole("img", { name: "运行中" });
  const star = row.getByRole("button", { name: "星标会话" });
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [["暖白", 12], ["暗夜", 20], ["暖白", 14]] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(view.locator("html")).toHaveCSS("--ui-font-size", `${px}px`);
    await expect(running).toBeVisible();
    // 侧栏运行圈使用状态蓝，信息流用品牌点阵球；两者都跟随界面字号
    expect(await color(running.locator("span"), "border-left-color")).toEqual(
      await color(view.locator("html"), "--color-icon-blue"),
    );
    expect((await running.boundingBox())!.width).toBeCloseTo(16 * px / 14, 1);
    const label = view.getByText("工作中", { exact: true });
    await expect(label).toHaveCSS("font-size", `${px}px`);
    expect((await feed.boundingBox())!.width).toBeCloseTo(2 * px, 1);
    await expect(feed.locator("canvas")).toHaveCSS("width", `${2 * px}px`);
    const rowBox = (await row.boundingBox())!;
    const ringBox = (await running.boundingBox())!;
    const inset = rowBox.x + rowBox.width - ringBox.x - ringBox.width / 2;
    expect(inset).toBeCloseTo(16, 0);
  }

  await expect(star).toHaveCSS("opacity", "0");
  await projectSession.hover();
  await expect(running).toBeHidden();
  await expect(star).toHaveCSS("opacity", "1");
  await expect(feed).toBeVisible();
  await projectSession.click();
  await feed.hover();
  await expect(running).toBeVisible();
  await expect(star).toHaveCSS("opacity", "0");
  await view.keyboard.press("Tab");
  await expect(star).toBeFocused();
  await expect(star).toHaveCSS("opacity", "1");
  await expect(running).toBeHidden();

  await tree.getByRole("button", { name: "切换视角" }).click();
  await view.getByRole("menuitemradio", { name: "最近会话" }).click();
  await feed.hover();
  const recent = session.first().locator("..");
  const recentRunning = recent.getByRole("img", { name: "运行中" });
  await expect(recentRunning).toBeVisible();
  await session.first().hover();
  await expect(recentRunning).toBeHidden();
  await expect(recent.getByRole("button", { name: "星标会话" })).toHaveCSS("opacity", "1");
});

test("会话标题只在溢出时渐隐，随可用宽度和行尾操作恢复", async ({ page }) => {
  await page.setViewportSize({ width: 264, height: 620 });
  await page.goto("/tests/visual/treeMotionFixture.html?sessions&statuses");
  const tree = page.getByRole("main", { name: "项目与会话" });
  const session = tree.getByRole("button", { name: /整理部署手册/ });
  const title = session.getByText("整理部署手册并补充环境与迁移说明");
  const short = tree.getByText("已取消的会话", { exact: true });
  await expect(title).toHaveCSS("mask-image", /linear-gradient/);
  await expect(title).toHaveCSS("text-overflow", "clip");
  await expect(short).toHaveCSS("mask-image", "none");
  await expect(session).toHaveAccessibleDescription("待处理");
  await page.setViewportSize({ width: 350, height: 620 });
  await expect(title).toHaveCSS("mask-image", "none");
  await session.hover();
  await expect(title).toHaveCSS("mask-image", /linear-gradient/);
  await page.mouse.move(1, 1);
  await expect(title).toHaveCSS("mask-image", "none");
});

test("项目、置顶、最近和工作流分组的状态图标在右侧对齐", async ({ page }) => {
  await page.setViewportSize({ width: 264, height: 620 });
  await page.goto("/tests/visual/treeMotionFixture.html?sessions&statuses");
  const tree = page.getByRole("main", { name: "项目与会话" });
  const pinned = tree.getByRole("list", { name: "置顶任务" });
  await expect(
    pinned.getByRole("img", { name: "失败", exact: true }),
  ).toBeVisible();
  await expect(
    pinned.getByRole("img", { name: "已完成，未查看" }),
  ).toBeVisible();
  const projectStatuses = tree.locator("[data-session-row-status]:visible");
  await expect(projectStatuses).toHaveCount(5);
  await expect(projectStatuses.getByRole("img", { name: "待处理" })).toHaveCount(1);
  await expect(projectStatuses.getByRole("img", { name: "已停止" })).toHaveCount(1);
  await expect(projectStatuses.getByRole("img", { name: "等你处理" })).toHaveCount(1);
  const getStatusEdges = async () =>
    tree
      .locator("[data-session-row-status]:visible")
      .evaluateAll((slots) =>
        slots.map((slot) => {
          const icon = slot.querySelector('[role="img"]')!;
          const { x, width } = icon.getBoundingClientRect();
          return x + width / 2;
        }),
      );
  await expect
    .poll(async () => {
      const edges = await getStatusEdges();
      return Math.max(...edges) - Math.min(...edges);
    })
    .toBeLessThanOrEqual(1);

  const session = tree.getByRole("button", { name: /整理部署手册/ });
  const row = session.locator("..");
  await session.hover();
  await expect(row.getByRole("img", { name: "待处理" })).toBeHidden();
  await expect(row.getByRole("button", { name: "星标会话" })).toHaveCSS(
    "opacity",
    "1",
  );
  await page.mouse.move(1, 1);
  await expect(row.getByRole("img", { name: "待处理" })).toBeVisible();
  await expect(session).toHaveAccessibleDescription("待处理");

  // 分组展开时子会话已表达状态，收起后运行圆环与提醒点聚合回分组行。
  const group = tree.getByRole("button", { name: "发布准备，2 个会话" });
  await group.click();
  await page.mouse.move(1, 1);
  await expect(group.getByRole("img", { name: "运行中" })).toBeVisible();
  const groupRing = (await group.getByRole("img", { name: "运行中" }).boundingBox())!;
  const groupHint = (await group.locator("..").getByRole("img", { name: "等你回复" }).boundingBox())!;
  expect(groupHint.x - groupRing.x - groupRing.width).toBeGreaterThan(8);
  await group.hover();
  await expect(group.locator("..").getByRole("img", { name: "等你回复" })).toBeHidden();
  const archive = group.locator("..").getByRole("button", { name: "归档", exact: true });
  await expect(archive).toHaveCSS("opacity", "1");
  const archiveIcon = (await archive.locator("svg").boundingBox())!;
  expect(Math.abs(groupHint.x + groupHint.width / 2 - archiveIcon.x - archiveIcon.width / 2))
    .toBeLessThanOrEqual(1);

  await tree.getByRole("button", { name: "切换视角" }).click();
  await page.getByRole("menuitemradio", { name: "最近会话" }).click();
  await page.mouse.move(1, 1);
  const recent = tree.getByRole("navigation", { name: "最近活跃会话" });
  const recentHeader = tree.getByRole("button", { name: "最近会话", exact: true });
  await recentHeader.click();
  await expect(recent).toBeHidden();
  await recentHeader.click();
  await expect(recent.getByRole("img", { name: "待处理" })).toBeVisible();
  await expect(recent.getByRole("img", { name: "等你处理" })).toBeVisible();
  await expect
    .poll(async () => {
      const edges = await getStatusEdges();
      return Math.max(...edges) - Math.min(...edges);
    })
    .toBeLessThanOrEqual(1);
});

test("触屏侧栏同时显示行内操作和贴右的状态", async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 264, height: 620 },
  });
  try {
    const page = await context.newPage();
    await page.goto("/tests/visual/treeMotionFixture.html?sessions&statuses");
    const row = page
      .getByRole("button", { name: /整理部署手册/ })
      .locator("..");
    const hint = row.getByRole("img", { name: "待处理" });
    const action = row.getByRole("button", { name: "星标会话" });
    await expect(hint).toBeVisible();
    await expect(action).toHaveCSS("opacity", "1");
    const [hintBox, actionBox, rowBox] = await Promise.all([
      hint.boundingBox(),
      action.boundingBox(),
      row.boundingBox(),
    ]);
    expect(hintBox!.x).toBeGreaterThan(actionBox!.x + actionBox!.width);
    expect(rowBox!.x + rowBox!.width - hintBox!.x - hintBox!.width / 2).toBeCloseTo(
      16,
      0,
    );
  } finally {
    await context.close();
  }
});

test("最近会话列表在行内重命名期间切换外观，保留草稿、选区和焦点", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html");
  const sidebar = await context.newPage();
  await sidebar.setViewportSize({ width: 288, height: 600 });
  await sidebar.goto("/tests/visual/treeMotionFixture.html?sessions");
  await sidebar.getByRole("button", { name: "切换视角" }).press("Enter");
  await sidebar.getByRole("menuitemradio", { name: "最近会话" }).click();
  const recent = sidebar.getByRole("navigation", { name: "最近活跃会话" });
  const original = recent.getByRole("button", { name: /^整理部署手册/ });
  await original.press("Shift+F10");
  const menu = sidebar.getByRole("menu", { name: "会话菜单" });
  await expect(menu).toBeFocused();
  await menu.press("ArrowDown");
  await sidebar.keyboard.press("ArrowDown");
  await sidebar.keyboard.press("Enter");
  const field = recent.getByRole("textbox", { name: "重命名会话" });
  await field.fill("整理部署记录");
  await field.press("Home");
  await field.press("Shift+ArrowRight");
  const font = page.getByRole("spinbutton", { name: "界面字号" });
  for (const [theme, px] of [
    ["暖白", 12],
    ["暗夜", 20],
    ["暖白", 14],
  ] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await font.fill(String(px));
    await font.press("Enter");
    await expect(field).toHaveCSS("font-size", px + "px");
    await expect(field).toHaveValue("整理部署记录");
    await expect(field).toBeFocused();
    expect(
      await field.evaluate((el: HTMLInputElement) => [
        el.selectionStart,
        el.selectionEnd,
      ]),
    ).toEqual([0, 1]);
  }
  await field.press("Enter");
  await expect(field).toBeHidden();
  await expect(
    recent.getByRole("button", { name: /^整理部署记录/ }),
  ).toBeVisible();
});

test("项目悬浮卡可以跨过侧栏边缘并点击编辑", async ({ page }) => {
  await page.goto("/tests/visual/treeMotionFixture.html?sessions&folders");
  const tree = page.getByRole("main", { name: "项目与会话" });
  const row = tree.getByRole("button", {
    name: "Design Workbench",
    exact: true,
  });
  await row.hover();
  const card = page.getByRole("group", { name: "项目详情" });
  await expect(card.getByRole("listitem")).toHaveText([
    "D:/desktop/design-workbench",
    "D:/desktop/shared-library",
  ]);
  await expect(tree.getByText("shared-library")).toHaveCount(0);
  const edit = card.getByRole("button", { name: "编辑项目" });
  await edit.hover();
  await expect(edit).toBeVisible();
  await edit.click();
  await expect(page.getByText("已打开编辑项目")).toBeVisible();
  await expect(card).toHaveCount(0);
});

test("项目表单在不同材质、主题和字号下共用外框、字号和图文对齐", async ({
  page,
}) => {
  await page.goto("/tests/visual/treeMotionFixture.html?project-form");
  const name = page.getByRole("textbox", { name: "项目名称" });
  const add = page.getByRole("button", { name: "添加文件夹" });
  for (const warm of [true, false])
    for (const glass of [true, false])
      for (const size of [12, 14, 20]) {
        await page.evaluate(
          ({ warm, glass, size }) => {
            const root = document.documentElement;
            root.classList.toggle("theme-warm", warm);
            root.classList.toggle("theme-glass", glass);
            root.style.setProperty("--ui-font-size", size + "px");
          },
          { warm, glass, size },
        );
        const geometry = (control: HTMLElement | SVGElement) => {
          const frame = control.parentElement!;
          const style = getComputedStyle(frame);
          const rect = frame.getBoundingClientRect();
          const icon = frame.querySelector("svg")!.getBoundingClientRect();
          const text = control.querySelector(".action-button-label") ?? control;
          return {
            x: rect.x,
            width: rect.width,
            height: rect.height,
            radius: style.borderRadius,
            border: style.border,
            icon: icon.x + icon.width / 2,
            indent:
              text.getBoundingClientRect().x +
              parseFloat(getComputedStyle(text).paddingLeft),
          };
        };
        const input = await name.evaluate(geometry);
        expect(await add.evaluate(geometry)).toEqual(input);
        expect(input.radius).toBe("8px");
        expect(input.height).toBeGreaterThanOrEqual(42);
        const inputLayout = await name.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const icon = el
            .parentElement!.querySelector("svg")!
            .getBoundingClientRect();
          const contentOffset =
            (parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) /
            2;
          return {
            centerGap: Math.abs(
              rect.y +
                rect.height / 2 +
                contentOffset -
                icon.y -
                icon.height / 2,
            ),
            lineHeight: style.lineHeight,
            fontSize: style.fontSize,
          };
        });
        const actionLayout = await add.evaluate((el) => {
          const icon = el.querySelector("svg")!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = Array.from(range.getClientRects()).at(-1)!;
          const style = getComputedStyle(el);
          return {
            centerGap: Math.abs(
              text.y + text.height / 2 - icon.y - icon.height / 2,
            ),
            lineHeight: style.lineHeight,
            fontSize: style.fontSize,
          };
        });
        expect(inputLayout.fontSize).toBe(`${size - 2}px`);
        expect(inputLayout.fontSize).toBe(actionLayout.fontSize);
        expect(inputLayout.lineHeight).toBe(actionLayout.lineHeight);
        expect(inputLayout.centerGap).toBeLessThanOrEqual(1);
        expect(actionLayout.centerGap).toBeLessThanOrEqual(1);
      }
});
