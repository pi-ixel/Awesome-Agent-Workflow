import { expect, test } from "@playwright/test";

for (const kind of ["skill", "mcp"] as const) {
  test(`企业市场 ${kind} 卡片响应窗口宽度，窄窗口可确认并恢复焦点`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1080, height: 760 });
    await page.goto(
      `/tests/visual/agentcenter-marketplace.html?kind=${kind}&theme=${kind === "skill" ? "warm" : "dark"}`,
    );
    const opener = page.getByRole("button", {
      name: kind === "skill" ? "企业市场" : "从企业市场导入",
      exact: true,
    });
    await opener.click();
    const market = page.getByRole("dialog", { name: /企业市场/ });
    const firstCard = market.getByRole("article", { name: "示例条目" });
    const secondCard = market.getByRole("article", { name: "会议纪要" });
    await expect(firstCard).toContainText("示例发布商 · 1.0.0");
    await expect(firstCard).toContainText("查找和整理说明文档。");
    await expect(async () => {
      const first = (await firstCard.boundingBox())!;
      const second = (await secondCard.boundingBox())!;
      expect(second.x).toBeGreaterThan(first.x);
      expect(second.y).toBeCloseTo(first.y);
    }).toPass();
    await page.setViewportSize({ width: 520, height: 520 });
    await expect(async () => {
      const first = (await firstCard.boundingBox())!;
      const second = (await secondCard.boundingBox())!;
      expect(second.x).toBeCloseTo(first.x);
      expect(second.y).toBeGreaterThan(first.y);
    }).toPass();
    await market.getByRole("button", { name: /示例条目/ }).click();
    await market.getByRole("button", { name: /到 CodeAgent/ }).click();
    const confirm = market.getByRole("button", {
      name: kind === "skill" ? "确认安装" : "确认导入",
    });
    await expect(confirm).toBeVisible();
    const box = await market.boundingBox();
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
    await page.keyboard.press("Escape");
    await expect(market).toBeHidden();
    await expect(opener).toBeFocused();
  });
}
