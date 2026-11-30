import { test, expect } from "@playwright/test";
test("Chrys 三视图按原始轮号定位，工具状态有语义色，旧快照按轮显示提示", async ({
  page,
}) => {
  await page.goto("/tests/visual/traceFixture.html?chrys");
  await expect(
    page.getByRole("button", { name: "第 5 轮 · 检查项目文件" }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.locator("summary .text-danger-ink").filter({ hasText: "失败" }),
  ).toHaveClass(/text-danger-ink/);
  await page.getByRole("tab", { name: "File", exact: true }).click();
  await expect(page.getByText("已变更 1")).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "changes.ts" }),
  ).toContainText("失败");
  await page.getByRole("tab", { name: "Subagent" }).click();
  await page.getByRole("button", { name: "探索代理", exact: true }).click();
  await expect(page.getByText("未找到子代理步骤")).toBeVisible();
  await page.getByRole("tab", { name: "Trace", exact: true }).click();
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
  ).toHaveText([...titles, "未归属 · 未归属"]);
  await expect(
    page.getByRole("button", { name: titles[4], exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("tab", { name: "File", exact: true }).click();
  await page.getByRole("button", { name: "第 1 轮 · 步骤 1" }).click();
  await expect(page.getByText(/主代理本轮 Token 7 入 \/ 2 出/)).toBeVisible();
  await expect(page.getByText("未找到文件", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "子代理 · Explore" }).click();
  await page.getByRole("button", { name: "步骤 1 · 已核对索引" }).click();
  await expect(
    page.getByRole("button", { name: titles[0], exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await page.setViewportSize({ width: 390, height: 720 });
  await page.getByRole("combobox", { name: "选择轮次" }).click();
  await expect(page.getByRole("option")).toHaveText([
    ...titles,
    "未归属 · 未归属",
  ]);
});

test("长会话从第 1 轮开始，加载更多后保留正序和当前轮次", async ({ page }) => {
  await page.goto("/tests/visual/traceFixture.html?rounds=long");
  const rows = page.getByRole("button", { name: /^第 \d+ 轮 · / });
  await expect(rows.first()).toHaveText("第 1 轮 · 检查搜索");
  await expect(rows.last()).toHaveAttribute("aria-expanded", "true");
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
  await page.getByRole("button", { name: "1 · Read" }).click();
  await expect(heading("Read")).toBeVisible();
  await page.getByRole("button", { name: "2 · 已核对索引" }).click();
  await expect(heading("已核对索引")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 720 });
  const steps = page.getByRole("combobox", { name: "选择步骤" });
  await steps.click();
  await page.getByRole("option", { name: "步骤 1 · Read" }).click();
  await expect(heading("Read")).toBeVisible();
  await steps.click();
  await page.getByRole("option", { name: "步骤 2 · 已核对索引" }).click();
  await expect(heading("已核对索引")).toBeVisible();
});
test("文件操作定位同一工具并展开详情，窄面板可以查看子代理步骤", async ({
  page,
}) => {
  await page.goto("/tests/visual/traceFixture.html");
  await page.getByRole("tab", { name: "File", exact: true }).click();
  await expect(page.getByRole("cell", { name: /读取.*失败/ })).toBeVisible();
  await page.getByRole("button", { name: "第 1 轮 · 步骤 1" }).click();
  await expect(page.getByText("未找到文件", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 720 });
  await expect(page.getByRole("combobox", { name: "选择轮次" })).toBeVisible();
  await page.getByRole("tab", { name: "Subagent" }).click();
  await page.getByRole("button", { name: "Explore", exact: true }).click();
  await page.getByRole("button", { name: "步骤 1 · 已核对索引" }).click();
  await expect(
    page.locator("pre").filter({ hasText: "已核对索引" }),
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
