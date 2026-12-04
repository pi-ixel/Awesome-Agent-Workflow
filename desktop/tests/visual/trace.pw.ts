import { test, expect, type Page } from "@playwright/test";

const trace = "/tests/visual/traceFixture.html?";
const roundList = (page: Page) =>
  page.getByRole("complementary", { name: "会话轮次" });
const chooseRound = (page: Page, name: string | RegExp) =>
  roundList(page).getByRole("button", { name });
const execution = (page: Page) =>
  page.getByRole("region", { name: "执行过程" });
const step = (page: Page, name: string) =>
  execution(page).getByRole("button", { name, exact: true });
const fold = (page: Page, label: string) =>
  page.locator("summary").filter({ hasText: new RegExp("^" + label + "$") });
const openSessionScope = async (page: Page, label: string, group: string) => {
  await fold(page, label).click();
  await page
    .getByRole("group", { name: group })
    .getByRole("button", { name: "整个会话" })
    .click();
};

test("筛选轮次只影响导航，整场用量可返回读过的子代理步骤", async ({ page }) => {
  await page.goto(trace + "contract");
  await step(page, "已核对索引").click();
  await expect(
    page.getByRole("article", { name: "已核对索引详情" }),
  ).toBeVisible();
  await openSessionScope(page, "用量详情", "用量范围");
  const table = page.getByRole("table");
  const before = await table.innerText();
  await page.getByRole("button", { name: "搜索轨迹" }).click();
  await page.getByRole("searchbox").fill("无匹配的记录");
  await expect(page.getByText("没有匹配的步骤。")).toBeVisible();
  expect(await table.innerText()).toBe(before);
  await page.getByRole("searchbox").fill("");
  await roundList(page)
    .getByRole("button", { name: "子代理", exact: true })
    .click();
  await expect(
    roundList(page).getByRole("button", { name: "Read", exact: true }),
  ).toHaveCount(0);
  await table.getByRole("button", { name: /第 1 轮/ }).click();
  await expect(step(page, "已核对索引")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("按时间查看只展开本轮，保留并行起点和选中的步骤", async ({ page }) => {
  await page.goto(trace + "design");
  await chooseRound(page, /第 1 轮/).click();
  await page.getByRole("button", { name: "按时间查看" }).click();
  const timeline = page.locator("[data-trace-round]");
  await expect(timeline).toHaveCount(1);
  const bars = timeline.locator("button .absolute");
  await expect(bars).toHaveCount(3);
  const positions = await bars.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { start: rect.left, end: rect.right };
    }),
  );
  expect(positions[1]!.end).toBeGreaterThan(positions[2]!.start);
  await timeline.getByRole("button", { name: /仓库结构勘察/ }).click();
  await expect(
    page.getByRole("article", { name: "仓库结构勘察详情" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "按步骤查看" }).click();
  await expect(step(page, "仓库结构勘察")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await page.getByRole("button", { name: "按时间查看" }).click();
  await expect(
    timeline.getByRole("button", { name: /仓库结构勘察/ }),
  ).toHaveAttribute("aria-current", "true");
});

test("Chrys 保留原始轮号、已确认文件变更和仅对话的旧轮次", async ({ page }) => {
  await page.goto(trace + "chrys");
  await expect(chooseRound(page, "第 5 轮 · 检查项目文件")).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(
    page
      .locator("summary .text-danger-ink")
      .filter({ hasText: "失败" })
      .first(),
  ).toBeVisible();
  await fold(page, "文件与子代理").click();
  await expect(page.getByText("已变更 1")).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "文件操作" })
      .getByRole("button", { name: /changes.ts.*失败/ }),
  ).toBeVisible();
  await fold(page, "子代理泳道与上下文").click();
  await page.getByRole("button", { name: "探索代理", exact: true }).click();
  await expect(page.getByText("未找到子代理步骤")).toBeVisible();
  await chooseRound(page, "第 2 轮 · 你好").click();
  await expect(
    page.getByText("这轮只保存了对话，没有执行步骤记录。"),
  ).toBeVisible();
  await expect(page.getByText("你好！", { exact: true })).toBeVisible();
});

test("文件和子代理按轮浏览，全场入口可跳到具体失败调用和原始输入", async ({
  page,
}) => {
  await page.goto(trace + "rounds");
  await expect(chooseRound(page, /第 5 轮/)).toHaveAttribute(
    "aria-current",
    "true",
  );
  await fold(page, "文件与子代理").click();
  await expect(page.getByText("暂无文件操作记录。")).toBeVisible();
  await page
    .getByRole("group", { name: "文件与子代理范围" })
    .getByRole("button", { name: "整个会话" })
    .click();
  await page
    .getByRole("region", { name: "文件操作" })
    .getByRole("button", { name: /读取.*失败/ })
    .click();
  await expect(chooseRound(page, /第 1 轮/)).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.getByText("未找到文件", { exact: true })).toBeVisible();
  await expect(fold(page, "参数").first()).toBeVisible();
  await fold(page, "文件与子代理").click();
  await page.getByRole("button", { name: /Explore · 已核对索引/ }).click();
  await expect(step(page, "已核对索引")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await fold(page, "子代理输入").click();
  await expect(page.getByText("请核对索引", { exact: true })).toBeVisible();
});

test("长会话按原轮号分页，初次打开仍定位最新轮", async ({ page }) => {
  await page.goto(trace + "rounds=long");
  const rows = chooseRound(page, /^第 \d+ 轮 · /);
  await expect(rows.first()).toHaveAccessibleName("第 1 轮 · 检查搜索");
  await expect(rows.last()).toHaveAccessibleName("第 105 轮 · 请求 105");
  await expect(rows.last()).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "显示更多轮次" }).click();
  await expect(rows).toHaveCount(105);
  expect(
    (
      await rows.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("aria-label")),
      )
    ).map((label) => Number(label?.match(/第 (\d+) 轮/)?.[1])),
  ).toEqual(Array.from({ length: 105 }, (_, index) => index + 1));
});

test("未归属保留主代理和子代理步骤，窄面板可用键盘回到轮次选择", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto(trace + "orphan");
  await expect(page.getByRole("heading", { name: "未归属" })).toBeVisible();
  await step(page, "已核对索引").click();
  await expect(step(page, "已核对索引")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await fold(page, "文件与子代理").click();
  await page
    .getByRole("group", { name: "文件与子代理范围" })
    .getByRole("button", { name: "整个会话" })
    .click();
  await page
    .locator("summary")
    .filter({ hasText: /^未归属$/ })
    .click();
  await expect(
    page.getByRole("button", { name: /Explore · 已核对索引/ }),
  ).toBeVisible();
  const drawer = page.getByRole("button", { name: "选择轮次", exact: true });
  await drawer.press("Enter");
  await expect(chooseRound(page, "未归属")).toBeVisible();
  await chooseRound(page, "未归属").press("Escape");
  await expect(drawer).toBeFocused();
});

test("刷新新增轮次时保留打开的详情与滚动，点击后才切到新轮", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 480 });
  await page.goto(trace + "design&refresh");
  await step(page, "整理仓库定位与入口").click();
  await expect(page.getByText("桌面工作台", { exact: true })).toBeVisible();
  const viewport = page.locator(".trace-canvas");
  await viewport.evaluate((element) => {
    element.scrollTop = 110;
  });
  const before = await viewport.evaluate((element) => element.scrollTop);
  expect(before).toBeGreaterThan(0);
  await page.getByRole("button", { name: "刷新轨迹" }).click();
  const latest = page.getByRole("button", { name: "查看最新轮" });
  await expect(latest).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "用三句话总结仓库定位" }),
  ).toBeAttached();
  await expect(step(page, "整理仓库定位与入口")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(before);
  await latest.click();
  await expect(
    page.getByRole("heading", { name: "核对工作台启动方式" }),
  ).toBeFocused();
  await expect(latest).toHaveCount(0);
});

for (const retryMode of ["once", "always"]) {
  test("刷新轨迹处理仍展开的读取错误 · " + retryMode, async ({ page }) => {
    await page.goto(trace + "retryDetail=" + retryMode);
    await fold(page, "查看完整提问").click();
    await expect(page.getByText("详情不可用，请刷新轨迹。")).toBeVisible();
    const refresh = page.getByRole("button", { name: "刷新轨迹" });
    await refresh.click();
    if (retryMode === "always") {
      await expect(refresh).toHaveAttribute("data-hint", /刷新失败/);
    } else {
      await expect(
        page.locator("pre").filter({ hasText: "检查搜索" }),
      ).toBeVisible();
      await expect(page.getByText("详情不可用，请刷新轨迹。")).toHaveCount(0);
    }
  });
}

for (const theme of ["warm", "dark"]) {
  test("宽窄面板复用语义色与同一阅读顺序 · " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 1320, height: 780 });
    await page.goto(trace + "design&theme=" + theme);
    await expect(chooseRound(page, /第 6 轮/)).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(execution(page).locator("[aria-expanded=true]")).toHaveCount(
      0,
    );
    await expect(page.getByRole("tab", { name: "Token 分析" })).toHaveCount(0);
    await chooseRound(page, /第 5 轮/).click();
    const failure = step(page, "读取架构索引");
    await expect(failure).toHaveAttribute("aria-expanded", "true");
    await expect(step(page, "查找替代入口")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(page.getByText("未找到文件", { exact: true })).toBeVisible();
    await expect(failure.locator(".trace-step-mark")).toHaveClass(
      /bg-danger-bg/,
    );
    await chooseRound(page, /第 3 轮/).click();
    await fold(page, "用量详情").click();
    await expect(
      page.getByText("此分组没有可确认的 Token 用量。"),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 720 });
    const drawer = page.getByRole("button", { name: "选择轮次", exact: true });
    await drawer.click();
    await chooseRound(page, /第 6 轮/).click();
    await expect(drawer).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.getByRole("heading", { name: "用三句话总结仓库定位" }),
    ).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
  });
}

test("工作台由新标签选择轨迹，切换前台会话会重新定位最新轮", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto(trace + "design&workbench");
  await page.getByRole("button", { name: /轨迹/ }).click();
  await expect(
    page.getByRole("heading", { name: "用三句话总结仓库定位" }),
  ).toBeVisible();
  await step(page, "整理仓库定位与入口").click();
  await page.getByRole("button", { name: "切换示例会话" }).click();
  await expect(
    page.getByRole("heading", { name: "检查项目文件" }),
  ).toBeVisible();
  await expect(step(page, "整理仓库定位与入口")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "查看最新轮" })).toHaveCount(0);
});
