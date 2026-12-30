import { test, expect } from "@playwright/test";
test("新建面板连续切换时选中底色不断帧，页签位置固定", async ({ page }) => {
  await page.setViewportSize({ width: 940, height: 720 });
  await page.goto("/tests/visual/treeMotionFixture.html?sessions&empty&clone");
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const tabs = page.getByRole("tablist", { name: "面板视图" });
  await expect(tabs.getByRole("tab")).toHaveCount(3);
  const result = await tabs.evaluate(async (bar) => {
    const buttons = bar.querySelectorAll("button");
    const top = bar.getBoundingClientRect().top;
    let jump = 0;
    let gaps = 0;
    for (const [index, duration] of [
      [1, 450],
      [2, 60],
      [1, 60],
      [0, 450],
    ] as const) {
      buttons[index]!.click();
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        jump = Math.max(jump, Math.abs(bar.getBoundingClientRect().top - top));
        const marker = bar.querySelector<HTMLElement>(":scope > span");
        if (
          !marker &&
          getComputedStyle(buttons[index]!).backgroundColor ===
            "rgba(0, 0, 0, 0)"
        )
          gaps++;
      } while (performance.now() - start < duration);
    }
    return { jump, gaps };
  });
  expect(result).toEqual({ jump: 0, gaps: 0 });
});

for (const theme of ["暖白", "暗夜"])
  test("批量操作 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&batch");
    await page.getByRole("button", { name: theme, exact: true }).click();
    const start = Date.now();
    await page
      .getByText("批量操作", { exact: true })
      .first()
      .click({ timeout: 6000 });
    const dialog = page.getByRole("dialog", { name: "批量 Git 操作" });
    await expect(dialog.getByRole("checkbox")).toHaveCount(102);
    await expect(dialog.getByText("long-name-0",{exact:true})).toBeVisible();
    await expect(dialog.getByText("清理远程已删除分支的本地跟踪记录")).toBeVisible();
    console.log("100 repos ms", Date.now() - start);
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    const checkbox = dialog.getByRole("checkbox").nth(1);
    await dialog
      .locator("label")
      .filter({ has: page.getByRole("checkbox") })
      .nth(1)
      .click();
    await expect(checkbox).toBeChecked();
    await dialog.getByText("批量获取").click();
    await expect(dialog.getByText("成功")).toBeVisible();
  });

for (const theme of ["暖白", "暗夜"])
  test("SSH 审查 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&ssh");
    await page.getByRole("button", { name: theme, exact: true }).click();
    const panel = page.getByLabel("Git 文件导航示例");
    await expect(
      panel.getByRole("button", { name: /文件与提交/ }),
    ).toBeVisible();
    await panel.getByRole("button", { name: /^选择分支 / }).click();
    await expect(panel.getByText("提交历史", { exact: true })).toBeVisible();
    await expect(panel.getByText("临时保存", { exact: true })).toHaveCount(0);
    await page.getByText("feature/ssh", { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /^(切换|确认切换分支)$/ });
    await expect(dialog.getByText("feature/ssh",{exact:true})).toBeVisible();
    await dialog.getByRole("button",{name:"切换",exact:true}).click();
    await expect(
      dialog.getByText("切换远程工作区至 feature/ssh"),
    ).toBeVisible();
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await dialog.getByRole("button", { name: "确认执行" }).click();
    await expect(dialog).toBeHidden();
    await panel.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: "获取远程更新" }).click();
    await expect(page.getByText(/每 10 分钟自动获取/)).toHaveCount(0);
  });

for (const theme of ["暖白", "暗夜"])
  test("新建工作树和取消克隆 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&trees");
    await page.getByRole("button", { name: theme, exact: true }).click();
    const panel = page.getByLabel("项目 Git 操作");
    await panel
      .getByRole("button", { name: "工作树", exact: true })
      .click({ timeout: 4000 });
    await panel.getByLabel("main 更多操作").click();
    await page.getByRole("menuitem",{name:"查看详情"}).click();
    await panel.getByText("统计大小").click();
    await expect(panel.getByText(/21 B/)).toBeVisible();
    await panel.getByText("创建工作树").click();
    await page.getByLabel("新分支").fill("topic");
    const treeDialog=page.getByRole("dialog",{name:"创建工作树"});
    await expect(treeDialog.getByRole("heading",{name:"创建工作树"})).toBeVisible();
    await expect(treeDialog.getByText("D:/topic",{exact:true})).toBeVisible();
    await treeDialog.screenshot({path:"out/git-dialogs/创建工作树-"+theme+".png",animations:"disabled"});
    await page.getByText("创建并打开").click();
    await expect(page.getByText("授权执行一次")).toBeVisible();
    await treeDialog.screenshot({path:"out/git-dialogs/脚本授权-"+theme+".png",animations:"disabled"});
    await page.keyboard.press("Escape");

    await panel.getByLabel("仓库地址").fill("https://example.org/repo.git");
    await panel.getByText("选择父目录").click();
    const selector = panel.getByRole("button", { name: "克隆分支" });
    await selector.click();
    await page.getByText("feature/example", { exact: true }).click();
    await expect(selector).toContainText("feature/example");
    await panel.getByText("克隆并打开", { exact: true }).click();
    await expect(panel.getByText("接收对象 42%")).toBeVisible();
    await panel.getByText("取消克隆").click();
    await expect(panel.getByText("已取消克隆")).toBeVisible();
    expect(
      await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  });

test("克隆在本机和 SSH 间切换时，选择器与输入框保持等高同圆角", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&trees&ssh");
  const panel = page.getByLabel("项目 Git 操作");
  const location = panel.getByRole("combobox", { name: "克隆位置" });
  const url = panel.getByLabel("仓库地址");
  await url.fill("https://example.org/repo.git");
  const frame = (node: Element) => {
    const style = getComputedStyle(node);
    const { width, height } = node.getBoundingClientRect();
    return [width, height, style.borderRadius, style.fontSize];
  };
  const target = await url.evaluate(frame);
  expect(await location.evaluate(frame)).toEqual(target);
  expect(
    await panel.getByRole("button", { name: "选择父目录" }).evaluate(frame),
  ).toEqual(target);
  await location.click();
  await page.getByRole("option", { name: "SSH · fixture" }).click();
  const parent = panel.getByRole("combobox", { name: "SSH 父目录" });
  await expect(parent).toHaveText("/repo");
  expect(await parent.evaluate(frame)).toEqual(target);
  await expect(url).toHaveValue("https://example.org/repo.git");
});

for (const theme of ["暖白", "暗夜"])
  test(
    "从新建会话进入克隆，控件与分支菜单对齐 " + theme,
    async ({ page, context }) => {
      await page.goto("/tests/visual/uiScaleFixture.html");
      await page.getByRole("button", { name: theme, exact: true }).click();
      const scene = await context.newPage();
      await scene.setViewportSize({ width: 940, height: 720 });
      await scene.goto(
        "/tests/visual/treeMotionFixture.html?sessions&empty&clone",
      );
      await scene
        .getByRole("button", { name: "新建会话", exact: true })
        .click();
      const panel = scene.getByRole("dialog", { name: "新建会话面板" });
      await panel.getByRole("tab", { name: "从 Git 克隆" }).click();
      const url = panel.getByLabel("仓库地址");
      await url.fill("https://github.com/pi-ixel/Awesome-Agent-Workflow.git");
      const parent = panel.getByRole("button", { name: "选择父目录" });
      const branch = panel.getByRole("button", { name: "克隆分支" });
      const name = panel.getByLabel("目录名");
      const submit = panel.getByRole("button", { name: "克隆并打开" });
      const cancel = panel.getByRole("button", { name: "取消", exact: true });
      await expect(parent).toContainText("D:\\program");
      await expect(submit).toBeEnabled();
      await expect(
        panel.getByText("D:\\program\\Awesome-Agent-Workflow"),
      ).toBeVisible();
      await branch.click();
      const option = scene.getByRole("option", { name: "远程默认分支" });
      // 首个图标是远程云，末尾仍须保留选中标记。
      await expect(option).toHaveAttribute("aria-selected", "true");
      await expect(option.locator("svg")).toHaveCount(2);
      await expect(option.locator("svg").first()).toBeVisible();
      await expect(option.locator("svg").last()).toBeVisible();
      const menu = scene.getByRole("dialog", { name: "克隆分支" });
      await expect(menu).toBeVisible();
      await expect
        .poll(async () => {
          const m = await menu.boundingBox();
          const b = await branch.boundingBox();
          return m && b
            ? Math.abs(m.x - b.x) +
                Math.abs(m.width - b.width) +
                Math.abs(m.y + m.height + 4 - b.y)
            : Infinity;
        })
        .toBeLessThan(3);
      const rect = async (locator: typeof url) =>
        (await locator.boundingBox())!;
      const [u, p, n, b, ok, back] = await Promise.all([
        rect(url),
        rect(parent),
        rect(name),
        rect(branch),
        rect(submit),
        rect(cancel),
      ]);
      expect(u.width).toEqual(p.width);
      expect(n.width).toEqual(b.width);
      expect(n.y).toEqual(b.y);
      expect(new Set([u.height, p.height, n.height, b.height]).size).toBe(1);
      expect(b.height).toBeGreaterThanOrEqual(34);
      expect(ok.height).toEqual(back.height);
      expect(ok.height).toBeGreaterThanOrEqual(30);
      expect(ok.width).toBeGreaterThanOrEqual(92);
      await scene.getByRole("option", { name: "develop" }).click();
      await expect(branch).toHaveText("develop");
      await scene.setViewportSize({ width: 360, height: 500 });
      await branch.click();
      await expect(menu).toBeVisible();
      for (const locator of [panel, menu]) {
        await expect
          .poll(() => locator.evaluate((el) => el.scrollWidth - el.clientWidth))
          .toBeLessThanOrEqual(1);
      }
    },
  );
