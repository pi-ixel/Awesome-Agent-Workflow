import { expect, test } from "@playwright/test";
import { blend, color, ratio } from "./contrast.ts";

test("Markdown 的行内代码在正文与表格使用较浅的专用底色", async ({
  page,
}) => {
  await page.goto("/tests/visual/markdownRenderingFixture.html");
  const inlineCode = page.locator(".markdown-inline-code");
  const samples = [
    inlineCode.filter({ hasText: /^project-configuration$/ }),
    inlineCode.filter({ hasText: /^sr-design$/ }),
  ];
  for (const warm of [true, false]) {
    for (const glass of [false, true]) {
      await page.locator("html").evaluate(
        (html, settings) => {
          html.classList.toggle("theme-warm", settings.warm);
          html.classList.toggle("theme-glass", settings.glass);
        },
        { warm, glass },
      );
      for (const sample of samples) {
        await expect(sample).toBeVisible();
        const fill = await color(sample, "background-color");
        const themeFill = await color(sample, "--color-inline-code");
        expect(themeFill).toEqual(warm ? [241, 241, 243, 1] : [54, 54, 54, 1]);
        expect(fill).toEqual(
          glass ? await color(sample, "--glass-inline-code-fill") : themeFill,
        );
        expect(fill[3]).toBeCloseTo(glass ? 0.88 : 1);
        const background = blend(fill, await color(sample, "--color-base"));
        await expect
          .poll(async () => ratio(await color(sample, "color"), background))
          .toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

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
  const outlineToggle = page.getByRole("button", { name: "大纲", exact: true });
  await outlineToggle.click();
  const outline = page.getByRole("navigation", { name: "文件大纲" });
  await expect(outline).toBeVisible();
  await expect(page.getByRole("separator", { name: "调整大纲宽度" })).toBeVisible();
  expect((await outline.boundingBox())!.x).toBeLessThan((await preview.boundingBox())!.x);
  await outlineToggle.click();
  await expect(outline).toBeHidden();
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
  const tableScroll = preview.getByRole("region", { name: "表格横向滚动" });
  const tableHeading = tableScroll.getByRole("columnheader", {
    name: "说明与交付物",
  });
  await expect(tableScroll.locator("..")).toHaveCSS("border-top-width", "1px");
  await expect(tableHeading).toHaveCSS("white-space", "normal");
  await expect(tableHeading).toHaveCSS("font-weight", "400");
  await expect(tableScroll.getByRole("cell", { name: "sr-design" })).toHaveCSS(
    "font-weight",
    "400",
  );
  const duration = tableScroll.getByRole("cell", { name: "1.25" });
  await expect(duration).toHaveCSS("text-align", "right");
  await expect(duration).toHaveCSS("font-variant-numeric", "normal");
  await preview.getByRole("button", { name: "复制 Markdown" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "| `sr-design` | 整理需求、关联 [项目约定](docs/conventions.md) 并确认验收边界 | 1.25 |",
  );
  await preview.getByRole("button", { name: "复制 CSV" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "module-design-gate,汇总 检查证据，发现缺口时回到设计阶段,12.80",
  );
  const code = preview.locator('[data-language="ts"]');
  await expect(code.getByText("title=delivery.ts")).toBeVisible();
  await expect(code.getByText("3 行", { exact: true })).toBeVisible();
  await expect(code.locator('pre[aria-hidden="true"]')).toHaveCount(0);
  await code.getByRole("button", { name: "显示行号" }).click();
  await expect(code.locator('pre[aria-hidden="true"]')).toHaveText("1\n2\n3");
  const keyword = code.locator("pre code span").getByText("const", { exact: true }).first();
  const comment = code.locator("pre code span").getByText("// 将新结果写入独立的输出目录", { exact: true });
  await expect(keyword).toBeVisible();
  const color = async () => keyword.evaluate((el) => getComputedStyle(el).color);
  expect(await color()).not.toBe(await comment.evaluate((el) => getComputedStyle(el).color));
  const warm = await color();
  await page.evaluate(() => document.documentElement.classList.remove("theme-warm"));
  await expect.poll(color).not.toBe(warm);
  await code.getByRole("button", { name: "复制代码" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    'const output: string = "delivery.json";',
  );
});

test("Mermaid 代码块只露出顶栏也会绘制，远离视口时延迟绘制", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 390 });
  await page.goto("/tests/visual/markdownRenderingFixture.html");
  const preview = page.getByRole("region", { name: "Markdown 正文" });
  const block = preview.locator('[data-language="mermaid"]');
  const exportButton = block.getByRole("button", { name: "导出 SVG" });
  await expect(exportButton).toBeDisabled();
  const title = block.getByText("mermaid", { exact: true });
  await expect(title).not.toBeInViewport();
  await title.evaluate((el) => {
    const scroller = el.closest<HTMLElement>('[aria-label="Markdown 正文"]')!;
    scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().bottom + 22;
  });
  await expect(title).toBeInViewport();
  await expect(exportButton).toBeEnabled();
  await expect(block.locator("svg[data-flowchart]")).toContainText("质量门禁");
  await expect(block.locator("[data-diagram-viewport]")).not.toBeInViewport();
});

test("独立 .mmd 文件首次打开即绘制", async ({ page }) => {
  await page.goto("/tests/visual/markdownRenderingFixture.html?standalone");
  const graphic = page.getByLabel("Mermaid 行内画布").locator("svg[data-flowchart]");
  await expect(graphic).toContainText("交付");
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
