import { test, expect } from "@playwright/test";
test("左树筛选保持整场统计，点击轮次返回上次查看的子代理步骤", async ({
  page,
}) => {
  await page.goto("/tests/visual/traceFixture.html?contract");
  await expect(
    page.getByRole("button", { name: "主模型", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Token 分析" }).click();
  const table = page.getByRole("table");
  const before = await table.innerText();
  await page.getByRole("searchbox").fill("无匹配的记录");
  await expect(page.getByText("没有匹配的步骤。")).toBeVisible();
  expect(await table.innerText()).toBe(before);
  await page.getByRole("searchbox").fill("");
  await page.getByRole("button", { name: "子代理", exact: true }).click();
  await expect(page.getByRole("button", { name: "1 · Read" })).toHaveCount(0);
  await table.getByRole("button", { name: /第 1 轮/ }).click();
  await expect(page.getByRole("heading", { name: "已核对索引" })).toBeVisible();
  await page.getByRole("button", { name: "上一步", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Read", exact: true }),
  ).toBeVisible();
});
test("时间条定位后切回长时间线保留滚动位置", async ({ page }) => {
  await page.goto("/tests/visual/traceFixture.html?rounds=long");
  await page.getByRole("tab", { name: "轮次时间线" }).click();
  const entry = page
    .locator("[data-trace-round]")
    .first()
    .getByRole("button")
    .first();
  await entry.click();
  await expect(
    page.getByRole("heading", { name: "Read", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "轮次时间线" }).click();
  const viewport = page.locator("[data-trace-round]").first().locator("../..");
  await viewport.evaluate((el) => (el.scrollTop = 700));
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(700);
  await page.getByRole("tab", { name: "步骤详情" }).click();
  await page.getByRole("tab", { name: "轮次时间线" }).click();
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(700);
});
test("Chrys 三视图按原始轮号定位，工具状态有语义色，旧快照按轮显示提示", async ({
  page,
}) => {
  await page.goto("/tests/visual/traceFixture.html?chrys");
  await expect(
    page.getByRole("button", { name: "第 5 轮 · 检查项目文件" }),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.locator("summary .text-danger-ink").filter({ hasText: "失败" }),
  ).toHaveClass(/text-danger-ink/);
  await page.getByRole("button", { name: "按文件查看", exact: true }).click();
  await expect(page.getByText("已变更 1")).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "changes.ts" }),
  ).toContainText("失败");
  await page.getByRole("tab", { name: "轮次时间线" }).click();
  await page.getByRole("button", { name: "子代理泳道与上下文" }).click();
  await page.getByRole("button", { name: "探索代理", exact: true }).click();
  await expect(page.getByText("未找到子代理步骤")).toBeVisible();
  await page.getByRole("tab", { name: "步骤详情", exact: true }).click();
  await page
    .getByRole("button", { name: "第 2 轮 · 你好", exact: true })
    .click();
  await expect(
    page.getByText("这轮只保存了对话，没有执行步骤记录。"),
  ).toBeVisible();
  await expect(page.getByText("你好！", { exact: true })).toBeVisible();
});
test("宽窄面板均按 1 到 5 排列，文件和子代理步骤仍能定位首轮", async ({
  page,
}) => {
  await page.goto("/tests/visual/traceFixture.html?rounds");
  const titles = [
    "第 1 轮 · 检查搜索",
    ...[2, 3, 4, 5].map((i) => "第 " + i + " 轮 · 请求 " + i),
  ];
  await expect(
    page.getByRole("button", { name: /^(第 \d+ 轮|未归属) · / }),
  ).toHaveCount(titles.length + 1);
  await expect(
    page
      .getByRole("complementary")
      .locator("button[aria-description^=轮次耗时] [data-hint]"),
  ).toHaveText([...titles, "未归属 · 未归属"]);
  await expect(
    page.getByRole("button", { name: titles[4], exact: true }),
  ).not.toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "按文件查看", exact: true }).click();
  await page.getByRole("button", { name: "第 1 轮 · 步骤 1" }).click();
  await expect(page.getByText("输入 7 / 输出 2")).toBeVisible();
  await expect(page.getByText("未找到文件", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "轮次时间线" }).click();
  await page.getByRole("button", { name: "子代理泳道与上下文" }).click();
  await page.getByRole("button", { name: "Explore", exact: true }).click();
  await page.getByRole("button", { name: "步骤 1 · 已核对索引" }).click();
  await expect(
    page.getByRole("button", { name: titles[0], exact: true }),
  ).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 390, height: 720 });
  await page.getByRole("button", { name: "选择轮次和步骤" }).click();
  await expect(
    page.getByRole("button", { name: /^(第 \d+ 轮|未归属) · / }),
  ).toHaveCount(titles.length + 1);
  await expect(
    page
      .getByRole("complementary")
      .locator("button[aria-description^=轮次耗时] [data-hint]"),
  ).toHaveText([...titles, "未归属 · 未归属"]);
});

test("长会话从第 1 轮开始，加载更多后保留正序和当前轮次", async ({ page }) => {
  await page.goto("/tests/visual/traceFixture.html?rounds=long");
  const rows = page.getByRole("button", { name: /^第 \d+ 轮 · / });
  await expect(rows.first()).toHaveAccessibleName("第 1 轮 · 检查搜索");
  await expect(rows.last()).not.toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "显示更多轮次" }).click();
  await expect(rows).toHaveCount(105);
  expect(
    (await rows.allTextContents()).map((text) =>
      Number(text.match(/第 (\d+) 轮/)?.[1]),
    ),
  ).toEqual(Array.from({ length: 105 }, (_, i) => i + 1));
});
test("未归属分组在宽窄布局都能往返查看主代理与子代理", async ({ page }) => {
  await page.goto("/tests/visual/traceFixture.html?orphan");
  const heading = (name: string) =>
    page.getByRole("heading", { name, exact: true });
  await expect(heading("已核对索引")).toBeVisible();
  await page
    .getByRole("button", { name: "未归属 · 未归属", exact: true })
    .click();
  await page.getByRole("button", { name: "1 · Read" }).click();
  await expect(heading("Read")).toBeVisible();
  await page.getByRole("button", { name: "2 · 已核对索引" }).click();
  await expect(heading("已核对索引")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 720 });
  const drawer = page.getByRole("button", { name: "选择轮次和步骤" });
  await drawer.click();
  await page.getByRole("button", { name: "1 · Read" }).click();
  await expect(heading("Read")).toBeVisible();
  await drawer.click();
  await page.getByRole("button", { name: "2 · 已核对索引" }).click();
  await expect(heading("已核对索引")).toBeVisible();
});
test("文件操作定位同一工具并展开详情，窄面板可以查看子代理步骤", async ({
  page,
}) => {
  await page.goto("/tests/visual/traceFixture.html?contract");
  await page.getByRole("button", { name: "按文件查看", exact: true }).click();
  await expect(page.getByRole("cell", { name: /读取.*失败/ })).toBeVisible();
  await page.getByRole("button", { name: "第 1 轮 · 步骤 1" }).click();
  await expect(page.getByText("未找到文件", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 720 });
  await expect(
    page.getByRole("button", { name: "选择轮次和步骤" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "轮次时间线" }).click();
  await page.getByRole("button", { name: "子代理泳道与上下文" }).click();
  await page.getByRole("button", { name: "Explore", exact: true }).click();
  await page.getByRole("button", { name: "步骤 1 · 已核对索引" }).click();
  await expect(
    page.getByText("已核对索引", { exact: true }).last(),
  ).toBeVisible();
  await expect(page.getByText("请核对索引", { exact: true })).toBeVisible();
});

test("手动刷新能恢复已展开的失败详情，未改动的轨迹无需切换步骤", async ({
  page,
}) => {
  await page.goto("/tests/visual/traceFixture.html?retryDetail");
  await expect(page.getByText("详情不可用，请刷新轨迹。")).toBeVisible();
  await page.getByRole("button", { name: "刷新轨迹" }).click();
  await expect(
    page.locator("pre").filter({ hasText: "检查搜索" }),
  ).toBeVisible();
  await expect(page.getByText("详情不可用，请刷新轨迹。")).toHaveCount(0);
});

test("详情持续无法读取时手动刷新显示失败", async ({ page }) => {
  await page.goto("/tests/visual/traceFixture.html?retryDetail=always");
  await expect(page.getByText("详情不可用，请刷新轨迹。")).toBeVisible();
  const refresh = page.getByRole("button", { name: "刷新轨迹" });
  await refresh.click();
  await expect(refresh).toHaveAttribute("data-hint", /刷新失败/);
});

for (const theme of ["warm", "dark"]) {
  test(`设计稿结构在 ${theme} 下保持导航、提问和时间线对齐`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 780 });
    await page.goto("/tests/visual/traceFixture.html?design&theme=" + theme);
    const tree = page.getByRole("complementary", { name: "轨迹轮次树" });
    await expect(tree.locator('[aria-expanded="false"]')).toHaveCount(6);
    await expect(tree.locator(".trace-leaf")).toHaveCount(0);
    const round = tree.getByRole("button", {
      name: "第 5 轮 · 检查缺失的文件",
      exact: true,
    });
    await expect(round).toContainText("4.33 s");
    await round.click();
    for (const [state, time, token] of [
      ["失败", "2.34 s", "--color-danger-bg"],
      ["成功", "1.92 s", "--color-ok-bg"],
    ] as const) {
      const leaf = tree.locator(".trace-leaf").filter({ hasText: time });
      await expect(leaf).toHaveAccessibleDescription(state);
      await expect(leaf).not.toContainText(/[✓×]/);
      const color = await leaf.evaluate((node, variable) => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(" + variable + ")";
        node.append(probe);
        const result = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return result;
      }, token);
      await leaf.click();
      await expect(leaf).toHaveCSS("background-color", color);
    }
    await round.click();
    await tree.getByRole("button", { name: /第 6 轮/ }).click();
    await tree.getByRole("button", { name: /整理仓库定位与入口/ }).click();
    const header = page.locator(".trace-toolbar");
    const tab = page.getByRole("tab", { name: "步骤详情" });
    await expect(tab).toHaveCSS("border-bottom-width", "2px");
    const tabs = await header.getByRole("tablist").boundingBox();
    const refresh = await header
      .getByRole("button", { name: "刷新轨迹" })
      .boundingBox();
    expect(Math.abs(tabs!.x + tabs!.width / 2 - 660)).toBeLessThan(2);
    expect(refresh!.x).toBeGreaterThan(1250);
    const prompt = page.locator(".trace-query");
    await expect(prompt).toContainText("用三句话总结仓库定位");
    const bounds = await prompt.boundingBox();
    expect(bounds!.width).toBeCloseTo(840, 0);
    expect(bounds!.height).toBeLessThan(52);
    const copy = await prompt
      .getByRole("button", { name: "复制" })
      .boundingBox();
    expect(copy!.x).toBeGreaterThan(bounds!.x + bounds!.width - 60);
    await expect(page.getByText("桌面工作台", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "轮次时间线" }).click();
    const times = await page
      .locator("[data-trace-round]")
      .first()
      .locator(".trace-lane > :nth-child(2)")
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().x));
    expect(times.length).toBe(3);
    expect(new Set(times).size).toBe(1);
    await page.getByRole("tab", { name: "Token 分析" }).click();
    await expect(page.getByRole("row")).toHaveCount(7);
    await page.setViewportSize({ width: 390, height: 720 });
    await page.getByRole("button", { name: "选择轮次和步骤" }).click();
    await expect(page.getByRole("searchbox")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
  });
}

test("轮次分支复用文件树动效，支持反向切换和减少动态效果", async ({ page }) => {
  await page.goto("/tests/visual/traceFixture.html?design");
  const round = page.getByRole("button", {
    name: "第 1 轮 · 启动一个子代理",
    exact: true,
  });
  const branch = round.locator("..").locator(".tree-branch");
  await expect(branch).toHaveAttribute("data-open", "false");
  await round.click();
  await expect(branch).toHaveCSS("transition-duration", /0.18s/);
  await round.dispatchEvent("click");
  await expect(branch).toHaveAttribute("inert", "");
  await round.dispatchEvent("click");
  await expect(branch.getByRole("button").first()).toBeVisible();
  await expect(round.locator(".tree-chevron")).toHaveClass(/rotate-90/);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await round.click();
  await expect(branch).toHaveCSS("transition-duration", "0s");
  await expect(round.locator(".tree-chevron")).toHaveCSS(
    "transition-duration",
    "0s",
  );
});
