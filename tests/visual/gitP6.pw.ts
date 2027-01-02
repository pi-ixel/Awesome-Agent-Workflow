import { test, expect } from "@playwright/test";
for (const theme of ["暖白", "暗夜"])
  test("大型差异滚动 " + theme, async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 720 });
    await page.goto(
      "/tests/visual/uiScaleFixture.html?git-navigation&large-diff",
    );
    await page.getByRole("button", { name: theme, exact: true }).click();
    const right = page.getByLabel("修改后", { exact: true });
    await expect(right).toBeVisible();
    await expect(right).not.toContainText("@@ -");
    await right.evaluate((el) => {
      const p = el.parentElement!.parentElement!;
      p.scrollIntoView({ block: "center" });
      p.scrollTop = p.scrollHeight;
    });
    await expect(right.getByText("最后一行")).toBeInViewport();
    await expect(page.getByText(/大差异.*分块/)).toBeVisible();
  });

test("缓存菜单和面板支持键鼠打开，记录本地渲染时间", async ({ page }) => {
  await page.goto("/tests/visual/uiScaleFixture.html?git-navigation&git-cache");
  const entry = page.getByText("缓存仓库", { exact: true });
  await entry.scrollIntoViewIfNeeded();
  for (const kind of ["menu", "panel"]) {
    const timings = await entry.evaluate(async (el, kind) => {
      const row = el.closest("button") ?? el;
      const samples = [];
      const frame = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      for (let i = 0; i < 6; i++) {
        await frame();
        const start = performance.now();
        if (kind === "menu")
          row.dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
          );
        else (row as HTMLElement).click();
        await frame();
        const opened = document.querySelector(
          kind === "menu"
            ? '[aria-label="Git 操作"]'
            : '[aria-label^="展开 src/"]',
        );
        if (!opened) throw Error("没有打开" + kind);
        opened.getBoundingClientRect();
        samples.push(performance.now() - start);
        if (kind === "menu")
          document.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          );
        else (row as HTMLElement).click();
        await frame();
      }
      return samples;
    }, kind);
    console.log(kind, timings);
    expect(timings.slice(1).sort((a, b) => a - b)[2]).toBeLessThanOrEqual(
      kind === "menu" ? 50 : 100,
    );
  }
});
