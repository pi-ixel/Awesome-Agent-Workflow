import { expect, test } from "@playwright/test";

const entry = "**/src/bootstrap/appMain.tsx*";
const loaded = {
  contentType: "text/javascript",
  body: 'export const workbenchReady = Promise.resolve().then(() => { document.querySelector("#root").textContent = "工作区已启动"; });',
};

test.beforeEach(async ({ page }) => {
  await page.route("**/src/bootstrap/migrateSessionFiles.tsx*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "export function migrateSessionFiles() {}",
    }),
  );
});

test("启动模块首次失效后自动恢复，下次启动仍可恢复", async ({ page }) => {
  let attempts = 0;
  await page.route(entry, (route) =>
    ++attempts % 2 ? route.abort() : route.fulfill(loaded),
  );
  await page.goto("/");
  await expect(page.locator("#root")).toHaveText("工作区已启动");
  await page.reload();
  await expect(page.locator("#root")).toHaveText("工作区已启动");
  expect(attempts).toBe(4);
});

test("插件持续加载失败时可以手动重试或从原生壳退出", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI__: {
        core: {
          invoke: (command: string) => {
            document.title = command;
          },
        },
      },
    });
  });
  let attempts = 0;
  await page.route(entry, (route) => {
    attempts++;
    return route.fulfill(
      attempts > 2
        ? loaded
        : {
            contentType: "text/javascript",
            body: 'export const workbenchReady = import("/startup-test-plugin.js")',
          },
    );
  });
  await page.route("**/startup-test-plugin.js", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(attempts).toBe(2);
  await page.getByRole("button", { name: "退出应用" }).click();
  await expect(page).toHaveTitle("force_close");
  await page.getByRole("button", { name: "重新加载" }).click();
  await expect(page.locator("#root")).toHaveText("工作区已启动");
});

test("普通启动错误直接显示重试，浏览器中隐藏原生退出操作", async ({ page }) => {
  let attempts = 0;
  await page.route("**/src/bootstrap/mainRuntime.ts*", (route) => {
    attempts++;
    return route.fulfill({
      contentType: "text/javascript",
      body: `export function readDesktopProjectService() {}
             export function startDesktopRuntime(_snapshot, install) {
               return { ready: install() };
             }`,
    });
  });
  await page.route("**/src/bootstrap/installDesktopWorkbench.ts*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'export async function installDesktopWorkbench() { throw new Error("启动失败"); }',
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("button", { name: "重新加载" })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByRole("button", { name: "退出应用" })).toHaveCount(0);
  expect(attempts).toBe(1);
});
