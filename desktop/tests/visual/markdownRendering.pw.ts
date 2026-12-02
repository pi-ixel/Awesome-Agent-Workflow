import { expect, test } from "@playwright/test";

test("Markdown 文件预览中的大纲、路径、复选框和表格", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/tests/visual/markdownRenderingFixture.html");
  const preview = page.getByRole("region", { name: "Markdown 正文" });
  const heading = preview.getByRole("heading", {
    level: 1,
    name: "交付计划 · Delivery plan",
  });
  await expect(heading).toHaveCSS("font-size", "26px");
  await expect(heading).toHaveCSS("border-bottom-width", "1px");
  await expect(preview.locator("[data-markdown-callout=note]")).toContainText(
    "备注",
  );
  const width = (await preview.boundingBox())!.width;
  const outlineToggle = page.getByRole("button", { name: "大纲", exact: true });
  await outlineToggle.click();
  const outline = page.getByRole("navigation", { name: "文件大纲" });
  await expect(outline).toContainText("5 个标题");
  expect((await preview.boundingBox())!.width).toBe(width);
  await outline.getByRole("button", { name: "关闭大纲" }).press("Escape");
  await expect(outlineToggle).toBeFocused();
  await heading.hover();
  await heading.getByRole("button", { name: /复制章节锚点/ }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "#交付计划-delivery-plan",
  );
  await preview.getByRole("button", { name: "外部参考" }).click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-opened-url",
    "https://example.com/docs",
  );
  await preview.getByRole("button", { name: "项目约定" }).first().click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-opened-file",
    "D:/markdown-rendering/docs/conventions.md",
  );

  const task = preview.getByRole("checkbox", { name: "勾选任务", exact: true });
  await expect(task).toBeEnabled();
  await task.press("Space");
  await expect(
    preview.getByRole("checkbox", { name: "取消勾选任务" }),
  ).toHaveCount(2);

  await expect(preview.getByText("3 行 · 3 列")).toBeVisible();
  await preview.getByRole("button", { name: "复制 Markdown" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "| `sr-design` | 整理需求、关联 [项目约定](docs/conventions.md) 并确认验收边界 | 1.25 |",
  );
  await preview.getByRole("button", { name: "复制 CSV" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "module-design-gate,汇总 检查证据，发现缺口时回到设计阶段,12.80",
  );
  await preview.getByRole("button", { name: "显示行号" }).click();
  await expect(
    preview.getByRole("button", { name: "隐藏行号" }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("窄栏和暗色下的 Mermaid 画布支持缩放、平移和导出", async ({ page }) => {
  await page.setViewportSize({ width: 510, height: 900 });
  await page.goto("/tests/visual/markdownRenderingFixture.html?dark");
  const preview = page.getByRole("region", { name: "Markdown 正文" });
  await preview
    .getByRole("heading", { name: "工作流" })
    .scrollIntoViewIfNeeded();
  const canvas = preview.getByLabel("Mermaid 行内画布");
  const graphic = canvas.locator("svg[data-flowchart]");
  await expect(graphic).toContainText("质量门禁");
  await expect(graphic).toContainText("Pass");
  const scale = canvas.getByRole("button", { name: "重置为 100% 缩放" });
  await expect(scale).toHaveText("78%");
  await canvas.getByRole("button", { name: "放大" }).click();
  await expect(scale).not.toHaveText("78%");
  await scale.click();
  await expect(scale).toHaveText("100%");
  const viewport = canvas.locator("[data-diagram-viewport]");
  await viewport.scrollIntoViewIfNeeded();
  const bounds = (await viewport.boundingBox())!;
  await page.mouse.move(bounds.x + 25, bounds.y + 40);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 100, bounds.y + 80, { steps: 5 });
  await page.mouse.up();
  await canvas.getByRole("button", { name: "居中视图" }).click();
  await expect(canvas.getByRole("button", { name: "居中视图" })).toBeHidden();
  const download = page.waitForEvent("download");
  await preview.getByRole("button", { name: "导出 SVG" }).click();
  expect((await download).suggestedFilename()).toBe("diagram.svg");
  await preview.getByRole("button", { name: "放大预览图表" }).click();
  const dialog = page.getByRole("dialog", { name: "Mermaid 图表" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(
    preview.getByText("验收结果截图", { exact: true }),
  ).toBeVisible();
});
