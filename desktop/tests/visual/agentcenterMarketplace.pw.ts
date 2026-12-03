import { expect, test } from "@playwright/test";

for (const kind of ["skill", "mcp"] as const) {
  test(`企业市场 ${kind} 以页签打开，窄窗口可查看和确认`, async ({ page }) => {
    await page.setViewportSize({ width: 1080, height: 760 });
    await page.goto(
      `/tests/visual/agentcenter-marketplace.html?kind=${kind}&theme=${kind === "skill" ? "warm" : "dark"}`,
    );
    const localTab = page.getByRole("tab", {
      name: kind === "skill" ? "本地技能" : "本地 MCP",
    });
    await expect(localTab).toHaveAttribute("aria-selected", "true");
    await localTab.focus();
    await page.keyboard.press("ArrowRight");
    const marketTab = page.getByRole("tab", { name: "企业市场" });
    await expect(marketTab).toBeFocused();
    await expect(marketTab).toHaveAttribute("aria-selected", "true");
    const market = page.getByRole("tabpanel", { name: "企业市场" });
    const firstCard = market.getByRole("article", { name: "示例条目" });
    const secondCard = market.getByRole("article", { name: "会议纪要" });
    await expect(firstCard).toContainText("示例发布商 · 1.0.0");
    await expect(firstCard).toContainText("查找和整理说明文档。");
    await expect(firstCard).toContainText("知识管理");
    await expect(firstCard).toContainText("下载 1,284");
    await expect(firstCard).toContainText("评分 4.8");
    await expect(async () => {
      const first = (await firstCard.boundingBox())!;
      const second = (await secondCard.boundingBox())!;
      expect(second.x).toBeGreaterThan(first.x);
      expect(second.y).toBeCloseTo(first.y);
    }).toPass();
    await market.getByRole("button", { name: "第 2 页", exact: true }).click();
    await expect(firstCard).toBeHidden();
    await expect(
      market.getByRole("article", { name: "项目交接" }),
    ).toBeVisible();
    await market.getByRole("button", { name: "上一页", exact: true }).click();
    await expect(firstCard).toBeVisible();
    const openDetail = market.getByRole("button", { name: /示例条目/ });
    const drawer = market.getByRole("complementary", { name: "市场详情" });
    await openDetail.click();
    await expect(
      drawer.getByRole("heading", { name: "示例条目" }),
    ).toBeFocused();
    await expect(async () => {
      const row = (await firstCard.boundingBox())!;
      const details = (await drawer.boundingBox())!;
      expect(row.x + row.width).toBeLessThanOrEqual(details.x);
    }).toPass();
    await page.setViewportSize({ width: 520, height: 520 });
    const details = drawer.getByRole("region", { name: "市场条目正文" });
    await expect(
      details.getByRole("heading", { name: "使用说明" }),
    ).toBeVisible();
    await expect(details.getByRole("listitem")).toHaveCount(2);
    await expect(details.getByRole("table")).toContainText("文档名称");
    await expect(details.getByText("检索示意图")).toBeVisible();
    await expect(details.locator("img")).toHaveCount(0);
    await details.getByRole("button", { name: "参考文档" }).click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-opened-url",
      "https://example.invalid/docs",
    );
    await expect(async () => {
      const first = (await firstCard.boundingBox())!;
      const second = (await secondCard.boundingBox())!;
      expect(second.x).toBeCloseTo(first.x);
      expect(second.y).toBeGreaterThan(first.y);
    }).toPass();
    await expect(async () => {
      const row = (await firstCard.boundingBox())!;
      const details = (await drawer.boundingBox())!;
      expect(row.x + row.width).toBeGreaterThan(details.x);
    }).toPass();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(openDetail).toBeFocused();
    await openDetail.click();
    await market.getByRole("button", { name: /到 CodeAgent/ }).click();
    const confirm = market.getByRole("button", {
      name: kind === "skill" ? "确认安装" : "确认导入",
    });
    await expect(confirm).toBeVisible();
    const box = await drawer.boundingBox();
    expect(box?.width).toBeLessThanOrEqual(520);
    expect(box?.height).toBeLessThanOrEqual(520);
    if (kind === "skill") {
      await market.getByText("查看文件清单（2 项）").click();
      await expect(market.getByText("SKILL.md", { exact: true })).toBeVisible();
    } else {
      await expect(market.getByText("https://example.com/mcp")).toBeVisible();
      await expect(market.getByText(/导入后禁用/)).toBeVisible();
    }
    await confirm.click();
    await expect(
      market.getByRole("button", { name: "查看本地条目" }),
    ).toBeVisible();
    await market.getByRole("button", { name: "查看本地条目" }).click();
    await expect(market).toBeHidden();
    await expect(localTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toContainText("market-example");
  });
}

test("10 条市场结果使用多列，窄窗口滚动时搜索和分页留在原位", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto(
    "/tests/visual/agentcenter-marketplace.html?kind=skill&theme=warm",
  );
  await page.getByRole("tab", { name: "企业市场" }).click();
  const list = page.getByRole("list", { name: "市场条目" });
  const rows = list.getByRole("article");
  const results = page.getByRole("region", { name: "市场结果" });
  const search = page.getByRole("searchbox", { name: "搜索企业市场" });
  const pagination = page.getByRole("navigation", { name: "市场分页" });
  await expect(rows).toHaveCount(10);
  await expect(page.getByText("1–10 / 21 条", { exact: true })).toBeVisible();
  await expect(async () => {
    const first = (await rows.first().boundingBox())!;
    const second = (await rows.nth(1).boundingBox())!;
    const last = (await rows.last().boundingBox())!;
    const viewport = (await results.boundingBox())!;
    expect(second.y).toBeCloseTo(first.y);
    expect(second.x).toBeGreaterThan(first.x);
    expect(last.y + last.height).toBeLessThanOrEqual(
      viewport.y + viewport.height,
    );
  }).toPass();

  await page.setViewportSize({ width: 470, height: 540 });
  const initialSearch = await search.boundingBox();
  const initialPagination = await pagination.boundingBox();
  await results.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect
    .poll(() => results.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await search.boundingBox()).toEqual(initialSearch);
  expect(await pagination.boundingBox()).toEqual(initialPagination);
  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByText("11–20 / 21 条", { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(10);
  await expect
    .poll(() => results.evaluate((element) => element.scrollTop))
    .toBe(0);
});
