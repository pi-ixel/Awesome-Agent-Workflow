import { expect, test } from "@playwright/test";

test("文件树内点击正文和行号后在目标行输入，首行保持原文直到主动点选", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin
      ? route.fallback()
      : route.abort(),
  );
  await page.goto("/tests/visual/editorWorkbench.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const manual = button("手动输入身份登录");
  const first = page.locator("input:visible").first();
  await expect(first.or(manual).first()).toBeVisible({ timeout: 60_000 });
  if (await manual.isVisible()) await manual.click();
  await first.fill("离线测试");
  await page.locator("input:visible").nth(1).fill("100001");
  await button("登录").click();
  await button("添加项目").click();
  await button("添加文件夹").click();
  await button("创建项目").click();
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await page.getByText("SysUserMapper.java", { exact: true }).first().click();

  const view = page.locator(".cm-editor:visible");
  const row = (n: number) => view.locator(`.cm-line[data-file-line="${n}"]`);
  const number = (n: number) => view.locator(`.cm-lineNumbers [data-annotation-line="${n}"]`);
  await expect(row(12)).toContainText("find9()");
  await row(12).click({ position: { x: 55, y: 8 } });
  await page.keyboard.type("Z");
  await expect(row(12)).toContainText("Z");
  await expect(row(1)).toHaveText("package example;");

  await number(7).click();
  await expect(view.locator(".cm-content")).toBeFocused();
  await page.keyboard.type("M");
  await expect(row(7)).toHaveText("M    String find4(); // 用户4");
  await expect(row(12)).toContainText("Z");
  await expect(row(1)).toHaveText("package example;");

  await number(1).click();
  await page.keyboard.type("F");
  await expect(row(1)).toHaveText("Fpackage example;");
  await expect(row(7)).toHaveText("M    String find4(); // 用户4");
});

test("批注开启时，点击换行后的行号可放置光标，正文拖选仍可批注", async ({ page }) => {
  await page.goto("/tests/visual/fileWrapFixture.html");
  const log = page.getByRole("region", { name: "日志预览" });
  const target = log.locator('[data-file-line="2"] code');
  await expect(target).toHaveText("next log entry");
  await log.locator('.cm-lineNumbers [data-annotation-line="2"]').click();
  await expect(log.locator(".cm-content")).toBeFocused();
  await expect(page.getByRole("group", { name: "选区操作" })).toBeHidden();
  const { left, right, y } = await target.evaluate((element) => {
    const range = document.createRange();
    range.setStart(element.firstChild!, 0);
    range.setEnd(element.firstChild!, 4);
    const rect = range.getBoundingClientRect();
    return { left: rect.left + 1, right: rect.right - 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(left, y);
  await page.mouse.down();
  await page.mouse.move(right, y, { steps: 8 });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("next");
  await page.mouse.up();
  await expect(page.getByRole("group", {name:"选区操作"})).toBeHidden();
  await page.mouse.click(left+1, y, {button:"right"});
  await page.getByRole("menuitem", { name: "添加批注", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "文档批注" });
  await expect(editor.getByText("第 2 行")).toBeVisible();
  await expect(editor.locator("blockquote")).toHaveText("next");
});

test("从行号拖到另一行正文仍能按整行添加批注", async ({ page }) => {
  await page.goto("/tests/visual/fileWrapFixture.html");
  const log = page.getByRole("region", { name: "日志预览" });
  const number = log.locator('.cm-lineNumbers [data-annotation-line="2"]');
  const first = log.locator('[data-file-line="1"] code');
  await expect(number).toBeVisible();
  await number.hover();
  const box = await first.boundingBox();
  await page.mouse.down();
  await page.mouse.move(box!.x + 40, box!.y + 10, { steps: 8 });
  await page.mouse.up();
  const popup = page.getByRole("group", { name: "选区操作" });
  await expect(popup).toBeHidden();
  await page.mouse.click(box!.x + 40, box!.y + 10, {button:"right"});
  await page.getByRole("menuitem", { name: "添加批注", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "文档批注" });
  await expect(editor.getByText("第 1–2 行")).toBeVisible();
  await expect(editor.locator("blockquote")).toHaveText(
    "0123456789".repeat(24) + "\nnext log entry",
  );
});
