import { expect, test } from "@playwright/test";

test("Offline Desktop search screenshots", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 850 });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin
      ? route.continue()
      : route.abort(),
  );
  page.on("pageerror", e=>console.log("ERROR",e.message,e.stack));
  page.on("console", msg=>{if(msg.type()==="error")console.log("CONSOLE",msg.text().slice(0,250))});
  page.setDefaultTimeout(12000);
  await page.goto("/tests/visual/editorWorkbench.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const text = (value: string) => page.getByText(value, { exact: true });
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
  await text("SysUserMapper.java").first().click();
  const lines = page.locator(".cm-content:visible .cm-line");
  page.on("pageerror", e=>console.log("PAGEERROR", e.message));
  const shot=async(name:string)=>{await page.waitForTimeout(500);await page.screenshot({path:"capture/"+name+".png"})};
  await page.waitForTimeout(1200);
  console.log("Editor", (await page.locator("body").innerText()).slice(-700));
  const full = page.getByTestId("full-view-toggle").first();
  if (await full.isVisible() && await full.getAttribute("aria-pressed") !== "true") await full.click();
  await page.waitForTimeout(500);
  const target = lines.filter({hasText:"selectUserById"}).first();
  await target.click({position:{x:155,y:8}});
  await page.keyboard.press("Alt+F7");
  await expect(page.locator(".candidate-popup")).toBeVisible();
  await shot("03-navigation");
  await page.locator(".candidate-popup button[aria-label]").first().evaluate(el=>console.log(el.outerHTML));
  await page.locator(".candidate-popup button[aria-pressed]").click();
  await shot("04-navigation-preview");
  await expect(page.locator(".candidate-body")).toContainText("userMapper");
});
