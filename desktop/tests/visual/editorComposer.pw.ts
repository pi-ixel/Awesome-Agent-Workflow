import { expect, test, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block", viewport: { width: 1600, height: 900 } });

async function openConversation(page: Page, baseURL: string | undefined, mode = "") {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.fallback() : route.abort(),
  );
  await page.goto("/tests/visual/editorComposer.html" + mode);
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
  await button("新建会话").last().click();
  await button("P0-workspace").first().hover();
  await button("浏览项目文件").first().click();
  await page.getByText("SysUserMapper.java", { exact: true }).first().click();

  const input = page.getByLabel("消息输入框");
  const reference = button("移除本次编辑器引用");
  const select = async (line: number) => {
    await page.locator(".cm-content:visible .cm-line").nth(line - 1).click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await expect(page.getByText("SysUserMapper.java · 选区 L" + line + "–" + line, { exact: true })).toBeVisible();
  };
  const send = async (message: string, reply: string) => {
    await input.fill(message);
    await button("发送").click();
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
    await expect(reference).toHaveCount(0);
    await expect(input).toHaveValue("");
  };
  return { select, send, reference, input, button };
}

test("引用只随本次消息发送，重新选择代码后可再次发送", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { select, send } = await openConversation(page, baseURL);
  await select(3);
  await send("解释这个方法", "FIRST");
  await send("继续", "PLAIN");
  await select(4);
  await send("解释另一个方法", "NEXT");
});

test("引用被排除规则拒绝后保留输入和选区，移除引用可按原消息发送", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const { input, reference, select, button } = await openConversation(page, baseURL, "?reject");
  await select(3);
  await input.fill("保留我的问题");
  await button("发送").click();
  await expect(page.getByText("当前代码引用已不可用，移除或重新选择后再发送")).toBeVisible();
  await expect(input).toHaveValue("保留我的问题");
  await expect(reference).toBeVisible();
  await reference.click();
  await button("发送").click();
  await expect(page.getByText("PLAIN", { exact: true })).toBeVisible();
  await expect(page.getByText("FIRST", { exact: true })).toHaveCount(0);
  await expect(input).toHaveValue("");
});
