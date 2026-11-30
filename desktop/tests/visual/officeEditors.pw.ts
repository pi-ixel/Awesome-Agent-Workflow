import type * as SlidesModule from "../../src/plugins/office/editors/slides.ts";
import { expect, test } from "@playwright/test";
import type { OfficeEditor } from "../../src/plugins/office/editors/editor.ts";

declare global {
  interface Window {
    officeTestEditor: OfficeEditor;
  }
}
test("PPTist 将回复绑定到选中的页和形状，撤销回到同一页，清空选区后不会误改第一个框", async ({
  page,
}) => {
  await page.route("**/office-test-host", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><title>Office 编辑器测试</title><link rel="stylesheet" href="/src/plugins/office/ui/office.css">',
    }),
  );
  await page.goto("/office-test-host");
  await page.evaluate(async () => {
    const path = "/src/plugins/office/editors/slides.ts";
    const { openEditor } = (await import(
      /* @vite-ignore */ path
    )) as typeof SlidesModule;
    const root = document.createElement("div");
    root.style.cssText =
      "position:fixed;inset:0;background:white;z-index:10000";
    document.body.append(root);
    const snapshot = {
      pptist: 1,
      width: 1000,
      ratio: 0.5625,
      theme: {},
      slides: ["first", "second"].map((id) => ({
        id,
        elements: [3, 4].map((n, i) => ({
          id: "shape-" + n,
          type: "text",
          left: 60,
          top: 100 + i * 120,
          width: 800,
          height: 80,
          fixedHeight: true,
          rotate: 0,
          defaultFontName: "Arial",
          defaultColor: "#333333",
          content: "<p>相同正文</p>",
        })),
      })),
    };
    window.officeTestEditor = await openEditor({
      container: root,
      snapshot,
      isDark: false,
      isReadOnly: false,
      onChange() {},
    });
  });
  const frame = page.frameLocator('iframe[title="PPTist 幻灯片编辑器"]');
  for (const width of [840, 640, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    const last = frame.locator(
      width > 720 ? ".layout-content-right" : ".layout-content-center",
    );
    await expect
      .poll(() =>
        last.evaluate((el) =>
          Math.abs(
            el.getBoundingClientRect().right -
              el.ownerDocument.documentElement.clientWidth,
          ),
        ),
      )
      .toBeLessThanOrEqual(1);
  }
  await frame.locator(".thumbnail-item").nth(1).click();
  await frame.locator("#editable-element-shape-4 .element-content").click();
  await expect
    .poll(() => page.evaluate(() => window.officeTestEditor.quote()))
    .toContain("幻灯片 2");
  await page.evaluate(async () => {
    const target = window.officeTestEditor.target?.();
    if (!target) throw Error("没有单选目标");
    await target.apply("交付已验证");
  });
  await expect(frame.locator("#editable-element-shape-4")).toHaveText(
    "交付已验证",
  );
  await expect(frame.locator("#editable-element-shape-3")).toHaveText(
    "相同正文",
  );
  await page.evaluate(() => window.officeTestEditor.undo());
  await expect(frame.locator(".thumbnail-item").nth(1)).toHaveClass(/active/);
  await expect(frame.locator("#editable-element-shape-4")).toHaveText(
    "相同正文",
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.officeTestEditor.target?.() === undefined),
    )
    .toBe(true);
  const secondText = frame.locator("#editable-element-shape-4");
  await secondText.locator(".element-content").dblclick();
  const input = secondText.locator('[contenteditable="true"]');
  await input.press("End");
  await input.press("X");
  await page.evaluate(() => window.officeTestEditor.flush());
  expect(
    await page.evaluate(() =>
      JSON.stringify(window.officeTestEditor.snapshot()),
    ),
  ).toContain("相同正文X");
  const lastText = await page.evaluate(async () => {
    document.querySelector("iframe")!.remove();
    await window.officeTestEditor.flush();
    const snapshot = window.officeTestEditor.snapshot();
    window.officeTestEditor.dispose();
    return JSON.stringify(snapshot);
  });
  expect(lastText).toContain("相同正文X");
});
