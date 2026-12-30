import { openGitPage } from "./gitOpenPage.ts";
import { test, expect } from "@playwright/test";
for (const warm of [true, false])
  for (const glass of [true, false]) {
    test(`Git 工作区 · ${warm ? "暖白" : "暗夜"} · 玻璃${glass ? "开启" : "关闭"}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(
        "/tests/visual/uiScaleFixture.html?git-navigation&workspace",
      );
      const panel = page.getByLabel("工作区示例");
      await expect(panel.getByLabel("变更与提交")).toBeVisible();
      await page.evaluate(
        ({ warm, glass }) => {
          const root = document.documentElement;
          root.classList.toggle("theme-warm", warm);
          root.classList.toggle("theme-glass", glass);
          root.style.setProperty("--ui-font-size", glass ? "18px" : "14px");
        },
        { warm, glass },
      );
      const size = async (w: number) =>
        panel.evaluate((p, w) => {
          p.style.width = w + "px";
          p.style.maxWidth = "none";
        }, w);
      await size(694);
      const fileButton = panel.getByRole("button", {
        name: "展开 docs/features/git.md",
      });
      await expect(fileButton).toBeVisible();
      await expect(panel.getByLabel("Git 统一差异")).toHaveCount(0);
      await expect(
        panel.getByRole("button", { name: "提交", exact: true }),
      ).toBeDisabled();
      await expect(panel.getByText("审查", { exact: true })).toHaveCount(0);
      const dir = panel.getByRole("button", { name: /^目录 / });
      const branch = panel.getByRole("button", { name: /^选择分支 / });
      const more = panel.getByRole("button", { name: "更多", exact: true });
      const top = (await dir.boundingBox())!.y;
      for (const button of [branch, more])
        expect(Math.abs((await button.boundingBox())!.y - top)).toBeLessThan(4);
      await more.click();
      await expect(
        page.getByRole("menuitem", { name: "获取远程更新" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await branch.click();
      const list = page.getByRole("listbox", { name: "切换分支" });
      await expect(list.getByText("origin/feature")).toBeVisible();
      await expect(list.getByText("main", { exact: true })).toHaveCount(0);
      await expect(page.getByText("当前分支", { exact: true })).toBeVisible();
      await page.getByRole("combobox", { name: "搜索分支" }).fill("dev");
      await expect(page.getByText("develop", { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      const tree = panel.getByLabel("变更与提交");
      const group = tree.locator("label").first();
      const box = group.locator("svg rect");
      await expect(box).toHaveAttribute("rx", "3");
      const edge = await box.boundingBox();
      expect(edge!.width).toBeCloseTo(edge!.height, 1);
      expect(edge!.width).toBeGreaterThan(11);
      const arrow = tree
        .getByRole("button", { name: "Changes" })
        .locator("svg")
        .first();
      const arrowRect = await arrow.boundingBox();
      const label = await tree
        .getByText("Changes", { exact: true })
        .boundingBox();
      expect(arrowRect!.x + arrowRect!.width).toBeLessThan(edge!.x);
      expect(edge!.x + edge!.width).toBeLessThan(label!.x);
      const file = tree.locator("label").filter({
        has: page.getByRole("checkbox", {
          name: "选择 docs/features/git.md",
          exact: true,
        }),
      });
      await file.click();
      await expect(group.getByRole("checkbox")).toBeChecked({
        indeterminate: true,
      });
      await expect(group.locator("svg path")).toHaveAttribute("d", "M2.5 6h7");
      await group.click();
      await expect(group.getByRole("checkbox")).toBeChecked();
      await expect(fileButton).toBeVisible();
      await fileButton.click();
      const diff = panel.getByLabel("Git 统一差异");
      await expect(diff.locator("label svg rect").first()).toHaveAttribute(
        "rx",
        "3",
      );
      const header = panel.locator("[data-review-index]").first();
      const pick = await header.locator("label").first().boundingBox();
      const title = await header
        .getByText("git.md", { exact: true })
        .first()
        .boundingBox();
      expect(pick!.x + pick!.width).toBeLessThanOrEqual(title!.x);
      await panel.getByLabel("提交信息").fill("保留草稿");
      const toggle = panel.getByRole("button", { name: "文件与提交" });
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const commitBox = (await panel
        .getByRole("button", { name: "提交", exact: true })
        .boundingBox())!;
      const optionsBox = (await panel
        .getByRole("button", { name: "提交选项" })
        .boundingBox())!;
      expect(optionsBox.y).toBeCloseTo(commitBox.y, 1);
      expect(optionsBox.height).toBeCloseTo(commitBox.height, 1);
      expect(optionsBox.x).toBeCloseTo(commitBox.x + commitBox.width, 1);
      await toggle.click();
      await expect(tree).toBeHidden();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(panel.getByLabel("调整差异视图与工作区更改栏")).toHaveCount(
        0,
      );
      await toggle.click();
      await expect(panel.getByLabel("提交信息")).toHaveValue("保留草稿");
      await expect(group.getByRole("checkbox")).toBeChecked();
      await panel.getByRole("button", { name: "放大变更" }).click();
      const dialog = page.getByRole("dialog", { name: "放大提交工作区" });
      await expect(dialog.getByLabel("提交信息")).toHaveValue("保留草稿");
      await dialog.getByText("还原", { exact: true }).click();
      await expect(dialog).toBeHidden();
      await size(430);
      await expect(panel.getByLabel("变更与提交")).toBeHidden();
      await panel.getByRole("button", { name: /文件与提交/ }).click();
      await expect(panel.getByLabel("提交信息")).toHaveValue("保留草稿");
      await expect(
        panel.getByLabel("变更与提交").getByRole("checkbox").first(),
      ).toBeChecked();
      await panel.getByRole("button", { name: "关闭文件树" }).click();
      const reopen = panel.getByRole("button", {
        name: "展开 docs/features/git.md",
      });
      await reopen.click();
      await expect(panel.getByLabel("Git 统一差异")).toBeVisible();
      await size(1114);
      await expect(panel.getByLabel("Git 左右差异")).toBeVisible();
      await openGitPage(panel, "分支");
      const last = panel.getByLabel("分支操作 topic");
      await expect(last).toBeVisible();
      const before = await last.boundingBox();
      const trigger = panel.getByLabel("分支操作 develop");
      await trigger.click();
      const menu = page.getByRole("menu", { name: "分支操作 develop" });
      await expect(menu).toBeVisible();
      expect((await last.boundingBox())?.y).toBe(before?.y);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  }

test("Git 页签共用一条随宽度滑动的墨色选中条，快速切换不中断位置", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&workspace");
  const panel = page.getByLabel("工作区示例");
  const tabs = panel.getByRole("group", { name: "Git 工作区" });
  const marker = tabs.locator("[data-selection-marker]");
  await expect(marker).toBeVisible();
  const positionError = () =>
    marker.evaluate((line) => {
      const selected = line.parentElement!.querySelector(
        '[aria-pressed="true"]',
      )!;
      const a = selected.getBoundingClientRect();
      const b = line.getBoundingClientRect();
      return Math.max(
        Math.abs(a.left - b.left),
        Math.abs(a.width - b.width),
        Math.abs(a.bottom - b.bottom),
      );
    });
  await expect.poll(positionError).toBeLessThan(1);
  const motion = await marker.evaluate(async (line) => {
    const group = line.parentElement!;
    const buttons = group.querySelectorAll("button");
    const initial = line.getBoundingClientRect();
    const target = buttons[1]!;
    target.click();
    await Promise.resolve();
    const animation = line.getAnimations()[0]!;
    animation.pause();
    animation.currentTime = 70;
    const mid = line.getBoundingClientRect();
    const end = target.getBoundingClientRect();
    buttons[0]!.click();
    await Promise.resolve();
    const next = line.getAnimations()[0]!;
    next.pause();
    next.currentTime = 0;
    const restart = line.getBoundingClientRect();
    next.finish();
    return {
      duration: animation.effect!.getTiming().duration,
      moved: initial.left < mid.left && mid.left < end.left,
      stretched: initial.width < mid.width && mid.width < end.width,
      jump: Math.max(
        Math.abs(restart.left - mid.left),
        Math.abs(restart.width - mid.width),
      ),
    };
  });
  expect(motion.duration).toBe(140);
  expect(motion.moved && motion.stretched).toBe(true);
  expect(motion.jump).toBeLessThan(1);
  await expect.poll(positionError).toBeLessThan(1);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await panel.evaluate((el) => {
    el.style.width = "320px";
  });
  for (const warm of [true, false]) {
    await page.evaluate((warm) => {
      document.documentElement.classList.toggle("theme-warm", warm);
      document.documentElement.style.setProperty(
        "--ui-font-size",
        warm ? "14px" : "18px",
      );
    }, warm);
    await expect.poll(positionError).toBeLessThan(1);
    await expect(marker).toHaveCSS(
      "border-bottom-color",
      warm ? "rgb(38, 38, 38)" : "rgb(212, 212, 212)",
    );
    for (const name of ["变更", "提交历史"]) {
      const tab = tabs.getByRole("button", { name, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-pressed", "true");
      expect(await marker.evaluate((el) => el.getAnimations().length)).toBe(0);
      expect(await positionError()).toBeLessThan(1);
    }
  }
});

test("Git 六个页面的操作日志固定在底栏，长内容独立滚动", async ({ page }) => {
  await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&workspace");
  const panel = page.getByLabel("工作区示例");
  const log = panel.getByText("操作日志", { exact: true });
  for (const tab of [
    "分支",
    "提交历史",
    "临时保存",
    "工作树",
    "远程仓库",
    "变更",
  ]) {
    await openGitPage(panel, tab);
    if (tab === "分支") {
      await expect(panel.getByLabel("分支操作 develop")).toBeVisible();
      await panel.evaluate((el) => {
        el.style.height = "270px";
      });
      const last = panel.getByLabel("分支操作 origin/feature");
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
    }
    await expect(log).toBeVisible();
    const distance = async () => {
      const bounds = (await panel.boundingBox())!,
        b = (await log.boundingBox())!;
      return Math.abs(bounds.y + bounds.height - b.y - b.height);
    };
    await expect.poll(distance).toBeLessThan(8);
    if (tab === "分支")
      await panel.evaluate((el) => {
        el.style.height = "650px";
      });
  }
  await log.click();
  await expect(panel.getByText(/git remote · 成功/)).toBeVisible();
  await openGitPage(panel, "分支");
  await expect(panel.getByText(/git remote · 成功/)).toBeVisible();
});

test("Git 后台刷新时双栏行号、勾选列和正文保持原位，增删行只有一条标记", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    "/tests/visual/uiScaleFixture.html?git-navigation&workspace&pause-diff",
  );
  const panel = page.getByLabel("工作区示例");
  await panel.evaluate((el) => {
    el.style.width = "1040px";
    el.style.maxWidth = "none";
  });
  await panel
    .getByRole("button", { name: "展开 docs/features/git.md" })
    .click();
  const diff = panel.getByLabel("Git 左右差异");
  const check = diff.getByRole("checkbox", { name: "选择新增行 1" });
  await expect(check).toBeEnabled();
  const measure = () =>
    diff.locator("code").evaluateAll((nodes) =>
      nodes.map((node) => {
        const cells = Array.from(node.parentElement!.children);
        return {
          positions: cells.map((cell) => {
            const { x, y, width, height } = cell.getBoundingClientRect();
            return { x, y, width, height };
          }),
          stripes: cells.filter((cell) =>
            getComputedStyle(cell).boxShadow.includes("inset"),
          ).length,
        };
      }),
    );
  const before = await measure();
  expect(before.map((row) => row.stripes)).toEqual([1, 1]);
  await panel.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(check).toBeDisabled();
  expect(await measure()).toEqual(before);
  await page.evaluate(() => window.dispatchEvent(new Event("resume-diff")));
  await expect(check).toBeEnabled();
  expect(await measure()).toEqual(before);
});

test("Git 分支预览能直接搜索完整列表，固定操作区和当前分支，键盘可达", async ({
  page,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&workspace");
  const panel = page.getByLabel("工作区示例");
  await page.getByRole("button", { name: "暖白", exact: true }).click();
  await openGitPage(panel, "分支");
  await panel.getByRole("button", { name: /^目录 / }).click();
  const reference = page.getByText("查看全部工作树", { exact: true });
  await expect(reference).toBeVisible();
  const metrics = (el: Element) => {
    const {fontSize, fontWeight, lineHeight} = getComputedStyle(el);
    return [fontSize, fontWeight, lineHeight];
  };
  const standard = await reference.evaluate(metrics);
  const ink = await reference.evaluate((el) => getComputedStyle(el).color);
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: /^选择分支 / }).click();
  const search = page.getByRole("combobox", { name: "搜索分支" });
  await expect(search).toHaveAttribute("placeholder","搜索分支…");
  await expect(search.locator("..").locator("svg")).toBeVisible();
  await expect(search).toHaveCSS("height","28px");
  const list = page.getByRole("listbox", { name: "切换分支" });
  await expect(list.getByText("origin/feature")).toBeVisible();
  await search.evaluate(async (el) => {
    await Promise.all(
      el
        .closest('[role="dialog"]')!
        .getAnimations()
        .map((animation) => animation.finished),
    );
  });
  const top = (await search.boundingBox())!.y;
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect((await search.boundingBox())!.y).toBe(top);
  await search.fill("origin/feature");
  await expect(list.getByRole("option")).toHaveCount(1);
  await search.clear();
  await expect(list.getByText("develop")).toBeVisible();
  const menu = page.getByRole("dialog", { name: "切换分支" });
  const createRow = menu.getByRole("button", { name: "新建分支" });
  const allRow = menu.getByRole("button", { name: "查看全部分支" });
  const actual = await Promise.all([
    createRow.locator("span").first().evaluate(metrics),
    allRow.locator("span").first().evaluate(metrics),
    menu.getByText("main", {exact:true}).evaluate(metrics),
    list.getByText("develop",{exact:true}).evaluate(metrics),
  ]);
  for(const value of actual) expect(value).toEqual(standard);
  for (const row of [createRow, allRow]) {
    await expect(row.locator("span").first()).toHaveCSS("color", ink);
    await expect(row.locator("svg")).toHaveCSS("color", ink);
  }
  const a = (await createRow.boundingBox())!,
    b = (await allRow.boundingBox())!;
  expect(b.y).toBeGreaterThanOrEqual(a.y + a.height - 1);
  expect(Math.abs(a.x - b.x)).toBeLessThan(1);
  await menu.screenshot({ path: "out/git-agent-nav/branch-menu.png" });
  await search.press("Tab");
  const create = page
    .getByRole("button", { name: "新建分支", exact: true })
    .last();
  await expect(create).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "查看全部分支", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(panel.getByLabel("分支操作 develop")).toBeVisible();
});

test("Git 预览未返回时已选统计立即显示，刷新及切换页签不闪空", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    "/tests/visual/uiScaleFixture.html?git-navigation&workspace&pause-preview",
  );
  const panel = page.getByLabel("工作区示例");
  const checkbox = panel.getByLabel("变更与提交").getByRole("checkbox", {
    name: "选择 docs/features/git.md",
    exact: true,
  });
  await checkbox.locator("..").click();
  const summary = panel.getByText("已选 1 个文件").locator("..");
  await expect(summary).toContainText("+1−1");
  await panel.getByLabel("提交信息").fill("test");
  await expect(
    panel.getByRole("button", { name: "提交", exact: true }),
  ).toBeDisabled();
  await summary.evaluate((node) => {
    const obs = new MutationObserver(() => {
      if (!node.isConnected || !node.textContent?.includes("+1−1"))
        document.body.dataset.lostStats = "yes";
    });
    obs.observe(node, { childList: true, subtree: true, characterData: true });
  });
  await panel.getByRole("button", { name: "刷新", exact: true }).click();
  await panel
    .getByRole("button", { name: "展开 docs/features/git.md" })
    .click();
  await expect(
    panel.getByRole("checkbox", { name: "选择新增行 1" }),
  ).toBeEnabled();
  await expect(summary).toContainText("+1−1");
  expect(await page.locator("body").getAttribute("data-lost-stats")).toBeNull();
  await openGitPage(panel, "分支");
  await panel.getByText("变更", { exact: true }).click();
  await expect(summary).toContainText("+1−1");
  await expect(checkbox).toBeChecked();
});

for (const theme of ["暖白", "暗夜"]) {
  test(
    "远程与工作树 · 表格、弹窗和窄栏 " + theme,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1320, height: 910 });
      await page.goto(
        "/tests/visual/uiScaleFixture.html?git-navigation&workspace",
      );
      await page.getByRole("button", { name: theme, exact: true }).click();
      const panel = page.getByLabel("工作区示例");
      for (const name of ["远程仓库", "工作树"]) {
        await openGitPage(panel, name);
        await expect(
          panel.getByText(name === "远程仓库" ? "当前跟踪" : "当前", {
            exact: true,
          }),
        ).toBeVisible();
        for (const width of [914, 688, 456, 340]) {
          await panel.evaluate((el, w) => {
            el.style.width = w + "px";
          }, width);
          const first = panel
            .getByText(name === "远程仓库" ? "origin" : "main", { exact: true })
            .last();
          await expect(first).toBeVisible();
          if (name === "远程仓库")
            expect(
              await first.evaluate((el) => el.scrollWidth - el.clientWidth),
            ).toBeLessThanOrEqual(1);
          const action = panel.getByLabel(
            name === "远程仓库" ? "origin 更多操作" : "main 更多操作",
          );
          await expect(action).toBeVisible();
          expect(
            await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBeLessThanOrEqual(1);
          const box = (await panel.boundingBox())!,
            end = (await action.boundingBox())!;
          expect(end.x + end.width).toBeLessThanOrEqual(box.x + box.width + 1);
          const tabs = panel.getByLabel("Git 工作区", { exact: true });
          const marker = tabs.locator("[data-selection-marker]");
          await expect
            .poll(async () => {
              const rect = (await marker.boundingBox())!;
              const target = (await tabs
                .getByRole("button", { name: "变更", exact: true })
                .boundingBox())!;
              return (
                Math.abs(rect.x - target.x) +
                Math.abs(rect.width - target.width)
              );
            })
            .toBeLessThan(2);
          await panel.screenshot({
            path: testInfo.outputPath(name + "-" + width + ".png"),
          });
          const col = name === "远程仓库" ? "名称" : "分支";
          const filter = panel.getByLabel("筛选" + col, { exact: true });
          const create = panel.getByLabel(
            name === "远程仓库" ? "新增远程" : "创建工作树",
            { exact: true },
          );
          const refresh = panel.getByRole("button", {
            name: "刷新",
            exact: true,
          });
          const branch = panel.getByRole("button", { name: /^选择分支 / });
          const top = (await branch.boundingBox())!;
          for (const button of [create, refresh]) {
            const rect = (await button.boundingBox())!;
            expect(
              Math.abs(rect.y + rect.height / 2 - top.y - top.height / 2),
            ).toBeLessThan(2);
            expect(rect.x).toBeGreaterThanOrEqual(top.x + top.width);
          }
          const before = (await filter.boundingBox())!;
          const firstTop = (await first.boundingBox())!.y;
          for (const column of [
            name === "远程仓库" ? "仓库地址" : "目录",
            col,
          ]) {
            const trigger = panel.getByLabel("筛选" + column, { exact: true });
            await trigger.click();
            const popover = panel.getByRole("search", {
              name: column + "筛选",
            });
            const options = popover.locator('[data-action-align="start"]');
            await expect(options.first()).toBeVisible();
            const offsets = await options.evaluateAll((buttons) =>
              buttons.map((button) => {
                const css = getComputedStyle(button);
                const label = button.querySelector(".action-button-label")!;
                return Math.abs(
                  label.getBoundingClientRect().left -
                    button.getBoundingClientRect().left -
                    parseFloat(css.borderLeftWidth) -
                    parseFloat(css.paddingLeft),
                );
              }),
            );
            expect
              .soft(Math.max(...offsets), column + "候选文字起点")
              .toBeLessThan(1);
            await expect(
              popover.getByRole("button", { name: "完成" }),
            ).toHaveCSS("justify-content", "center");
            if (width === 688)
              await panel.screenshot({
                path: testInfo.outputPath(name + "-" + column + "-filter.png"),
              });
            const bounds = (await popover.boundingBox())!;
            const anchor = (await trigger.boundingBox())!;
            expect.soft(bounds.x).toBeGreaterThanOrEqual(box.x - 1);
            expect
              .soft(bounds.x + bounds.width)
              .toBeLessThanOrEqual(box.x + box.width + 1);
            // 浮框跟随列末漏斗，左侧空间不足时贴齐表头边缘。
            const headerLeft = await trigger.evaluate(
              (button) =>
                button.parentElement!.parentElement!.getBoundingClientRect()
                  .left,
            );
            const expectedLeft = Math.max(
              headerLeft,
              anchor.x + anchor.width - bounds.width,
            );
            expect
              .soft(Math.abs(bounds.x - expectedLeft), column + "浮框位置")
              .toBeLessThan(1);
            await page.keyboard.press("Escape");
          }
          await filter.click();
          const input = panel.getByLabel("按" + col + "筛选");
          await expect(input).toBeFocused();
          await input.fill(name === "远程仓库" ? "orig" : "main");
          await input.press("Escape");
          await expect(filter).toBeFocused();
          const after = (await filter.boundingBox())!;
          expect(
            Math.abs(after.x - before.x) + Math.abs(after.y - before.y),
          ).toBeLessThan(1);
          expect((await first.boundingBox())!.y).toBe(firstTop);
          await panel.getByLabel("清除" + col + "筛选").click();
        }
        if (name === "远程仓库") {
          await expect(panel.getByText("部分克隆配置")).toBeVisible();
          await panel.getByLabel("编辑 origin").click();
          await expect(
            page.getByLabel("仓库地址", { exact: true }),
          ).toHaveValue(
            "https://github.com/pi-ixel/Awesome-Agent-Workflow.git",
          );
          await page.keyboard.press("Escape");
        } else {
          await panel.getByLabel("筛选分支").click();
          await panel.getByLabel("按分支筛选").fill("codex");
          await page.keyboard.press("Escape");
          await expect(
            panel.getByText("feature/search", { exact: true }),
          ).toHaveCount(0);
          await expect(
            panel.getByText("codex/git-worktree-read", { exact: true }),
          ).toBeVisible();
        }
      }
    },
  );
}

test("Git 双主导航同排，二级页返回来源并保留提交草稿", async ({ page }) => {
  await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&workspace");
  const panel = page.getByLabel("工作区示例");
  const tabs = panel.getByLabel("Git 工作区", { exact: true });
  await expect(tabs.getByRole("button")).toHaveCount(2);
  await page.getByRole("button", { name: "暖白", exact: true }).click();
  for (const width of [320, 540, 960]) {
    await panel.evaluate((el, w) => {
      el.style.maxWidth = "none";
      el.style.width = w + "px";
    }, width);
    await expect
      .poll(async () => {
        const a = (await tabs.boundingBox())!,
          b = (await panel
            .getByRole("button", { name: "更多", exact: true })
            .boundingBox())!,
          c = (await panel.boundingBox())!;
        return (
          Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 2 &&
          b.x + b.width <= c.x + c.width + 1
        );
      })
      .toBe(true);
    await panel.screenshot({
      path: "out/git-agent-nav/changes-" + width + ".png",
    });
  }
  await panel.getByLabel("提交信息").fill("保留草稿");
  await openGitPage(panel, "工作树");
  await panel.getByRole("button", { name: "返回变更", exact: true }).click();
  await expect(panel.getByLabel("提交信息")).toHaveValue("保留草稿");
  await openGitPage(panel, "提交历史");
  for (const name of ["分支", "临时保存", "远程仓库"]) {
    await openGitPage(panel, name);
    const back = panel.getByRole("button", { name: "返回提交历史页" });
    await expect(back).toBeVisible();
    await panel.screenshot({ path: "out/git-agent-nav/" + name + ".png" });
    await back.click();
    await expect(
      tabs.getByRole("button", { name: "提交历史" }),
    ).toHaveAttribute("aria-pressed", "true");
  }
});
