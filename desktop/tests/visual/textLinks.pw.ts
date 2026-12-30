import { expect, test } from "@playwright/test";

test("信息流原始网址可右键复制和键盘打开，悬停地址与原文一致", async ({ page }) => {
  const url = "https://example.org/report?a[]=1&amp;b=A+B&range=$5-$10&sig=abc_";
  await page.goto("/tests/visual/uiScaleFixture.html?links&signed-link");
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: (text: string) => {
        document.documentElement.dataset.copiedText = text;
        return Promise.resolve();
      },
    });
  });
  const link = page.getByRole("button", { name: url, exact: true });
  await link.hover();
  await expect(link).toHaveAttribute("data-hint", url);
  await link.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制链接" }).click();
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-copied-text", url);
  await expect(html).not.toHaveAttribute("data-opened-url");
  await link.press("Enter");
  await expect(html).toHaveAttribute("data-opened-url", url);
});

test("独立页面明确标注系统浏览器，鼠标和键盘都能打开网页", async ({ page }) => {
  await page.goto("/tests/visual/uiScaleFixture.html?links&system-browser");
  const link = page.getByRole("button", { name: "工作流文档" });
  await expect(link.getByText("系统浏览器")).toBeVisible();
  await expect(link).toHaveAccessibleDescription("用系统浏览器打开");
  await link.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-opened-url",
    "https://example.org/guide",
  );
  const url = "http://localhost:5173/demo";
  const plain = page.getByRole("button", { name: url });
  await expect(plain.getByText("系统浏览器")).toBeVisible();
  await plain.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-opened-url", url);
});

test("消息正文的文件引用与外链共用键盘焦点和悬停样式，并打开各自的目标", async ({
  page,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html?links");
  await page.getByText("项目说明", { exact: true }).scrollIntoViewIfNeeded();
  const file = page.getByRole("button", { name: "项目说明" });
  const absolute = page.getByRole("button", {
    name: "sample.html",
    exact: true,
  });
  const link = page.getByRole("button", { name: "外部文档" });
  await expect(absolute.locator("svg")).toBeVisible();
  await expect(absolute).toHaveAttribute("data-hint", "D:/outside/sample.html");
  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    for (const button of [file, link]) {
      await button.hover();
      await expect(button).toHaveCSS("text-decoration-line", "underline");
      await button.press("Enter");
      await expect(button).toBeFocused();
      await expect(button).not.toHaveCSS("box-shadow", "none");
    }
    await expect(page.locator("html")).toHaveAttribute(
      "data-opened-file",
      "/project/README.md",
    );
    await expect(page.locator("html")).toHaveAttribute(
      "data-opened-url",
      "https://example.org/guide",
    );
    const linkColor = await file.evaluate(
      (node) => getComputedStyle(node).color,
    );
    await expect(absolute.locator("code")).toHaveCSS("color", linkColor);
    await absolute.hover();
    await expect(absolute).toHaveCSS("text-decoration-line", "underline");
    await absolute.press("Enter");
    await expect(absolute).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute(
      "data-opened-file",
      "D:/outside/sample.html",
    );
  }
});

test("text 块保留缩进和复制原文，路径能用键盘打开到指定行", async ({
  page,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html?links");
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: (text: string) => {
        document.documentElement.dataset.copiedText = text;
        return Promise.resolve();
      },
    });
  });
  const block = page.locator('[data-language="text"]');
  await block.scrollIntoViewIfNeeded();
  const path = block.getByRole("button", { name: "README.md:12" });
  const original = "  README.md:12  \n说明文字";
  expect(await block.locator("pre code").textContent()).toBe(original);
  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await path.hover();
    await expect(path).toHaveCSS("text-decoration-line", "underline");
    await path.press("Enter");
    await expect(path).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute(
      "data-opened-file",
      "/project/README.md",
    );
    await expect(page.locator("html")).toHaveAttribute(
      "data-opened-line",
      "12",
    );
  }
  await block.getByRole("button", { name: "复制代码" }).press("Enter");
  await expect(page.locator("html")).toHaveAttribute(
    "data-copied-text",
    original + "\n",
  );
});

test("只检查进入视口的路径，重复引用共享验证结果", async ({ page }) => {
  await page.goto("/tests/visual/uiScaleFixture.html?reply-paths");
  const body = page.locator('[aria-label="可滚动的路径示例"]');
  await body.scrollIntoViewIfNeeded();
  const first = body.getByRole("button", { name: "src/main.ts:8" });
  await expect(first).toBeVisible();
  await expect(
    body.getByRole("button", { name: "src/main.ts:13" }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute(
    "data-reply-file-checks",
    "/project/src/main.ts",
  );
  await expect(
    body.getByRole("button", { name: "/", exact: true }),
  ).toHaveCount(0);
  await body.getByText("远程路径", { exact: true }).scrollIntoViewIfNeeded();
  const remote = body.getByRole("button", { name: "远程路径" });
  await expect(remote).toBeVisible();
  await remote.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-opened-file",
    "/home/user/demo.md",
  );
  await expect(page.locator("html")).toHaveAttribute("data-opened-line", "5");
});

test("文件图标与文件名共用底色，缩放和窄栏下仍对齐正文，扩展名可见", async ({ page }) => {
  await page.goto("/tests/visual/uiScaleFixture.html?links&file-chips");
  const region = page.getByLabel("正文文件引用");
  await region.scrollIntoViewIfNeeded();
  const files = region.getByRole("button");
  await expect(files).toHaveCount(5);
  const short = region.getByRole("button", { name: "演示文稿-1750a198.pptx", exact: true });
  const long = region.getByRole("button", { name: /超级单兵.*补充\.pptx$/ });
  await expect(short).toBeVisible();
  await expect(region.locator(".markdown-inline-code")).toHaveText("/pptx");
  await page.evaluate(() => document.fonts.ready);
  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    for (const width of [630, 320]) {
      for (const size of [13, 16, 18]) {
        await region.evaluate((el, dims) => {
          el.style.width = dims.width + "px";
          document.documentElement.style.setProperty("--ui-font-size", dims.size + "px");
        }, { width, size });
        const metrics = await short.evaluate((button) => {
          const center = (el: Element) => {
            const rect = el.getBoundingClientRect();
            return rect.y + rect.height / 2;
          };
          const code = button.querySelector("code")!;
          const range = document.createRange();
          range.setStart(button.parentElement!.nextSibling!, 1);
          range.setEnd(button.parentElement!.nextSibling!, 2);
          const body = range.getBoundingClientRect();
          return {
            icon: center(button.querySelector("svg")!) - center(code),
            text: center(code) - (body.y + body.height / 2),
            fill: getComputedStyle(button).backgroundColor,
            inner: getComputedStyle(code).backgroundColor,
          };
        });
        expect(Math.abs(metrics.icon)).toBeLessThanOrEqual(1);
        expect(Math.abs(metrics.text)).toBeLessThanOrEqual(1);
        expect(metrics.fill).not.toBe("rgba(0, 0, 0, 0)");
        expect(metrics.inner).toBe("rgba(0, 0, 0, 0)");
        await expect(long.getByText(".pptx", { exact: true })).toBeVisible();
        expect(await long.evaluate((el) => {
          const name = el.querySelector(".truncate .truncate")!;
          const ext = name.nextElementSibling!;
          return name.scrollWidth > name.clientWidth && ext.getBoundingClientRect().right <= el.getBoundingClientRect().right;
        })).toBe(true);
        expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
    }
  }
  await short.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-opened-file", "/project/演示文稿-1750a198.pptx");
});
