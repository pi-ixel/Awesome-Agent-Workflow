import { expect, test, type Locator } from "@playwright/test";

async function expectLabelFits(button: Locator) {
  expect(
    await button.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const label = node
        .querySelector(".action-button-label")!
        .getBoundingClientRect();
      return (
        label.left >= box.left &&
        label.right <= box.right &&
        label.top >= box.top &&
        label.bottom <= box.bottom
      );
    }),
  ).toBe(true);
}

test("工具中心的空态与已有工具操作跟随全局字号，不使用局部固定刻度", async ({
  page,
}) => {
  for (const scene of ["empty", ""]) {
    await page.goto(`/tests/visual/toolsFixture.html?${scene}`);
    const surface = page.locator(".aaw-tools");
    await expect(surface).toBeVisible();
    for (const warm of [true, false])
      for (const glass of [true, false])
        for (const size of [12, 14, 20]) {
          await page.evaluate(
            ({ warm, glass, size }) => {
              document.documentElement.classList.toggle("theme-warm", warm);
              document.documentElement.classList.toggle("theme-glass", glass);
              document.documentElement.style.setProperty(
                "--ui-font-size",
                `${size}px`,
              );
            },
            { warm, glass, size },
          );
          const labels = surface.locator(
            "[data-action-button] > .action-button-label:visible",
          );
          expect(await labels.count()).toBeGreaterThan(0);
          for (const label of await labels.all()) {
            expect(
              await label.evaluate((node) =>
                parseFloat(getComputedStyle(node).fontSize),
              ),
            ).toBeGreaterThanOrEqual(size - 2);
          }
          const localScale = await surface.evaluate((node) => {
            const local =
              getComputedStyle(node).getPropertyValue("--text-ui-sm");
            return {
              local,
              root: getComputedStyle(document.documentElement).getPropertyValue(
                "--text-ui-sm",
              ),
            };
          });
          expect(localScale.local).toBe(localScale.root);
        }
  }
});

test("诊断、目录与技能操作的文字规格和共享小字兜底随外观实时更新，保留交互", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await page.goto("/tests/visual/uiScaleFixture.html");
  const scene = await context.newPage();
  await scene.goto("/tests/visual/buttonTypographyFixture.html");
  const name = scene.getByRole("textbox", { name: "项目名称", exact: true });
  await name.fill("未提交的项目草稿");
  await name.focus();
  const small = scene.getByRole("region", { name: "小字容器" });
  const commands = [
    ...["继承小字", "紧凑规格", "错误调用兜底"].map((label) =>
      small.getByRole("button", { name: label, exact: true }),
    ),
    scene.getByRole("button", { name: "测试全部", exact: true }),
    scene.getByRole("button", { name: "测试", exact: true }),
    scene.getByRole("button", { name: "设 related 为主要目录", exact: true }),
    scene.getByRole("button", { name: "通过 Agent 重新安装", exact: true }),
  ];
  const appearances = ["暖白", "暗夜"].flatMap((theme) =>
    [false, true].flatMap((glass) =>
      [12, 14, 20].map((size) => ({ theme, glass, size })),
    ),
  );
  for (const { theme, glass, size } of appearances) {
    const toggle = page.getByRole("switch", { name: "玻璃效果", exact: true });
    if ((await toggle.isChecked()) !== glass) await toggle.press("Space");
    await page.getByRole("button", { name: theme, exact: true }).click();
    const font = page.getByRole("spinbutton", { name: "界面字号" });
    await font.fill(String(size));
    await font.press("Enter");
    for (const command of commands) {
      await expect(command.locator(".action-button-label")).toHaveCSS(
        "font-size",
        `${size - 2}px`,
      );
      await expectLabelFits(command);
    }
    await expect(
      small
        .getByRole("button", { name: "正文规格" })
        .locator(".action-button-label"),
    ).toHaveCSS("font-size", `${size}px`);
    await expect(name).toHaveValue("未提交的项目草稿");
    await expect(name).toBeFocused();
  }
  await scene.getByRole("button", { name: "测试全部", exact: true }).click();
  await scene.getByRole("button", { name: "测试", exact: true }).click();
  await expect(scene.getByLabel("测试次数")).toHaveText("2");
  await scene
    .getByRole("button", { name: "设 related 为主要目录", exact: true })
    .click();
  await expect(
    scene.getByRole("list", { name: "源文件夹" }).getByRole("listitem").first(),
  ).toContainText("related");
  await scene
    .getByRole("button", { name: "通过 Agent 重新安装", exact: true })
    .click();
  await expect(scene.getByLabel("安装反馈")).toHaveText("已重新安装");
  await expect(
    scene.getByRole("button", { name: "通过 Agent 重新安装", exact: true }),
  ).toHaveCount(0);

  await scene
    .getByRole("button", { name: "浏览远程目录", exact: true })
    .click();
  const modal = scene.getByRole("dialog", {
    name: "选择远端目录 — 字号回归",
    exact: true,
  });
  const path = modal.getByRole("textbox", {
    name: "远端目录路径",
    exact: true,
  });
  const go = modal.getByRole("button", { name: "前往", exact: true });
  await expect(go).toBeEnabled();
  await path.fill("/workspace/draft");
  for (const { theme, glass, size } of appearances) {
    const toggle = page.getByRole("switch", { name: "玻璃效果", exact: true });
    if ((await toggle.isChecked()) !== glass) await toggle.press("Space");
    await page.getByRole("button", { name: theme, exact: true }).click();
    const font = page.getByRole("spinbutton", { name: "界面字号" });
    await font.fill(String(size));
    await font.press("Enter");
    for (const command of [
      go,
      modal.getByRole("button", { name: "上级", exact: true }),
      modal.getByRole("button", { name: "/workspace/recent", exact: true }),
    ]) {
      await expect(command.locator(".action-button-label")).toHaveCSS(
        "font-size",
        `${size - 2}px`,
      );
    }
    await expect(
      modal
        .getByRole("button", { name: "/workspace/recent", exact: true })
        .locator(".action-button-label"),
    ).toHaveCSS("font-family", /monospace/);
    await expect(path).toBeFocused();
    await expect(path).toHaveValue("/workspace/draft");
  }
  await path.fill("/error");
  await go.click();
  const retry = modal.getByRole("button", { name: "重试", exact: true });
  await expect(retry.locator(".action-button-label")).toHaveCSS(
    "font-size",
    "18px",
  );
  await retry.click();
  await expect(modal.getByRole("alert")).toHaveCount(0);
  await modal
    .getByRole("button", { name: "选择此文件夹", exact: true })
    .click();
  await expect(modal).toBeHidden();
});

test("退出全屏视图的按钮与对话标签在双主题三档字号下等大", async ({ page, context }) => {
  test.setTimeout(60_000);
  await page.goto("/tests/visual/uiScaleFixture.html");
  const workspace = await context.newPage();
  await workspace.emulateMedia({ reducedMotion: "reduce" });
  await workspace.setViewportSize({ width: 1200, height: 740 });
  await workspace.goto("/tests/visual/layoutMotionFixture.html?appearance");
  await workspace.getByRole("button", { name: "打开文件栏" }).click();
  const enter = workspace.getByRole("button", { name: "进入完整视图" });
  await enter.press("Enter");
  const exit = workspace.getByRole("button", { name: "退出全屏视图" });
  const label = exit.locator(".action-button-label");
  const tab = workspace.getByTestId("full-view-conversation-tab");
  await expect(exit).toBeFocused();

  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    for (const size of [12, 14, 20]) {
      const font = page.getByRole("spinbutton", { name: "界面字号" });
      await font.fill(String(size));
      await font.press("Enter");
      await expect(label).toHaveCSS("font-size", `${size}px`);
      await expect(tab).toHaveCSS("font-size", `${size}px`);
      await expectLabelFits(exit);
    }
  }
  await exit.press("Enter");
  await expect(enter).toBeFocused();
});

test("空项目弹窗的操作文字在双主题、玻璃开关和三档字号下使用普通按钮规格", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await page.goto("/tests/visual/uiScaleFixture.html");
  const projects = await context.newPage();
  await projects.goto("/tests/visual/treeMotionFixture.html?sessions&empty");
  const opener = projects.getByRole("button", {
    name: "新建会话",
    exact: true,
  });
  await opener.press("Enter");
  const panel = projects.getByRole("dialog", { name: "新建会话面板" });
  const action = panel.getByRole("button", { name: "去新建项目", exact: true });
  await action.focus();
  for (const theme of ["暖白", "暗夜"])
    for (const glass of [false, true]) {
      const toggle = page.getByRole("switch", {
        name: "玻璃效果",
        exact: true,
      });
      if ((await toggle.isChecked()) !== glass) await toggle.press("Space");
      await page.getByRole("button", { name: theme, exact: true }).click();
      for (const size of [12, 14, 20]) {
        const font = page.getByRole("spinbutton", { name: "界面字号" });
        await font.fill(String(size));
        await font.press("Enter");
        await expect(action.locator(".action-button-label")).toHaveCSS(
          "font-size",
          `${size - 2}px`,
        );
        await expect(action).toBeFocused();
        await expectLabelFits(action);
        if (theme === "暖白" && glass && size === 14)
          await projects.screenshot({
            path: "node_modules/.cache/button-font-empty-project.png",
          });
      }
    }
  await projects.setViewportSize({ width: 320, height: 640 });
  await expect(action).toBeInViewport();
  await action.press("Enter");
  await expect(
    panel.getByRole("tab", { name: "新建项目", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    panel.getByRole("button", { name: "选择本地文件夹…", exact: true }),
  ).toBeVisible();
  await projects.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(opener).toBeFocused();
});
