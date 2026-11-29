import { expect, test } from "@playwright/test";

test("真实外观开关在两主题三档字号下同步先后打开的副窗，保留输入与焦点", async ({
  page,
  context,
}) => {
  const early = await context.newPage();
  await early.goto("/tests/visual/uiScaleFixture.html?secondary&fields");
  await page.goto("/tests/visual/uiScaleFixture.html?fields&syntax");
  const glass = page.getByRole("switch", { name: "玻璃效果", exact: true });
  await expect(glass).not.toBeChecked();
  const field = early.getByRole("textbox", { name: "普通文本", exact: true });
  await field.fill("副窗草稿");
  await field.focus();
  await glass.press("Space");
  await expect(early.locator("html")).toHaveClass(/theme-glass/);
  const late = await context.newPage();
  await late.goto("/tests/visual/uiScaleFixture.html?secondary");
  await expect(late.locator("html")).toHaveClass(/theme-glass/);
  for (const theme of ["暖白", "暗夜"])
    for (const size of [12, 14, 20]) {
      await page.getByRole("button", { name: theme, exact: true }).click();
      const font = page.getByRole("spinbutton", { name: "界面字号" });
      await font.fill(String(size));
      await font.press("Enter");
      for (const window of [early, late]) {
        await expect(window.locator("html")).toHaveCSS(
          "--ui-font-size",
          `${size}px`,
        );
        await expect(window.locator("html")).toHaveClass(/theme-glass/);
      }
      await expect(field).toHaveValue("副窗草稿");
      await expect(field).toBeFocused();
      await expect(page.getByLabel("代码高亮")).toBeVisible();
    }
  await glass.press("Space");
  for (const window of [early, late])
    await expect(window.locator("html")).not.toHaveClass(/theme-glass/);
});

test("切换玻璃保留终端输出与浮层中的批注草稿、选区和焦点", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html?terminal");
  const rows = page.getByRole("tabpanel").locator(".xterm-rows");
  await expect(rows).toContainText("Desktop appearance test");
  const secondary = await context.newPage();
  await secondary.goto(
    "/tests/visual/uiScaleFixture.html?annotation-summary&secondary",
  );
  await secondary.getByRole("button", { name: "1 条评论" }).press("Enter");
  const surface = secondary.getByRole("dialog", { name: "文档评论" });
  await surface
    .getByRole("button", { name: "编辑批注 发布检查.md" })
    .press("Space");
  const draft = surface.getByRole("textbox", { name: "修改批注意见" });
  await draft.fill("玻璃切换保留草稿");
  await draft.evaluate((node: HTMLTextAreaElement) =>
    node.setSelectionRange(0, 2),
  );
  const toggle = page.getByRole("switch", { name: "玻璃效果", exact: true });
  for (const theme of ["暖白", "暗夜"])
    for (const glass of [true, false]) {
      await page.getByRole("button", { name: theme, exact: true }).click();
      if ((await toggle.isChecked()) !== glass) await toggle.press("Space");
      await expect
        .poll(() =>
          secondary
            .locator("html")
            .evaluate((root) => root.classList.contains("theme-glass")),
        )
        .toBe(glass);
      await expect(draft).toBeFocused();
      await expect(draft).toHaveValue("玻璃切换保留草稿");
      expect(
        await draft.evaluate((node: HTMLTextAreaElement) => [
          node.selectionStart,
          node.selectionEnd,
        ]),
      ).toEqual([0, 2]);
      await expect(rows).toContainText("Desktop appearance test");
      if (glass) await expect(surface).not.toHaveCSS("backdrop-filter", "none");
      else await expect(surface).toHaveCSS("backdrop-filter", "none");
    }
  await page.getByRole("tabpanel").locator("textarea").press("x");
  await expect(rows).toContainText("$ x");
});

for (const theme of ["dark", "warm"])
  test(`${theme} 玻璃材质分层并保持实际合成背景下的文字对比度`, async ({
    page,
  }) => {
    await page.goto("/tests/visual/darkContrastFixture.html?" + theme);
    await page
      .locator("html")
      .evaluate((root) => root.classList.add("theme-glass"));
    const measured = await page.getByTestId("surface").evaluate((surface) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const rgb = (v: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = v;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data].map((n, i) =>
          i === 3 ? n / 255 : n,
        );
      };
      const style = getComputedStyle(surface);
      const token = (n: string) => style.getPropertyValue(n).trim();
      const mix = (fg: number[], bg: number[]) =>
        [0, 1, 2].map((i) => fg[i]! * fg[3]! + bg[i]! * (1 - fg[3]!)).concat(1);
      const lum = (v: number[]) =>
        v
          .slice(0, 3)
          .map((n) => n / 255)
          .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
          .reduce((s, n, i) => s + n * [0.2126, 0.7152, 0.0722][i]!, 0);
      const contrast = (a: number[], b: number[]) => {
        const values = [lum(a), lum(b)].sort((a, b) => a - b);
        return (values[1]! + 0.05) / (values[0]! + 0.05);
      };
      const backdrop = [
        token("--color-base"),
        `color-mix(in srgb,${token("--color-info-ink")} 22%,${token("--color-base")})`,
        `color-mix(in srgb,${token("--color-code-title")} 18%,${token("--color-base")})`,
        `color-mix(in srgb,${token("--color-code-builtin")} 12%,${token("--color-base")})`,
      ].map(rgb);
      const values: Record<string, number> = {};
      for (const fill of [
        "--glass-content-fill",
        "--glass-surface-fill",
        "--glass-sidebar-fill",
        "--glass-reading-fill",
      ])
        for (const ink of [
          "--color-ink",
          "--color-ink-soft",
          "--color-ink-mute",
          ...(fill === "--glass-reading-fill"
            ? [
                "--color-code-comment",
                "--color-code-keyword",
                "--color-code-string",
                "--color-code-builtin",
                "--color-diff-added-ink",
                "--color-diff-removed-ink",
              ]
            : []),
        ]) {
          values[fill + "/" + ink] = Math.min(
            ...backdrop.map((bg) => {
              const background = mix(rgb(token(fill)), bg);
              return contrast(mix(rgb(token(ink)), background), background);
            }),
          );
        }
      return {
        values,
        content: rgb(token("--glass-reading-fill"))[3],
        sidebar: rgb(token("--glass-sidebar-fill"))[3],
      };
    });
    expect(measured.content).toBeGreaterThan(measured.sidebar!);
    for (const [label, ratio] of Object.entries(measured.values))
      expect(ratio, label).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({
      path: `node_modules/.cache/glass-${theme}.png`,
      fullPage: true,
    });
  });
