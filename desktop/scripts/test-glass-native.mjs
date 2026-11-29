import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chromium } from "@playwright/test";

// 运行前在 4186 启动当前工作树 Vite。使用独立原生实例验证完整工作台，不执行 Agent 任务。
const reuse = process.argv.find((arg) => arg.startsWith("--reuse="))?.slice(8);
const identifier = reuse ?? `com.aaw.cordis-smoke.${randomUUID()}`;
assert.match(identifier, /^com\.aaw\.cordis-smoke\.[a-f0-9-]+$/);
const data = path.join(process.env.LOCALAPPDATA, identifier);
const url =
  "http://127.0.0.1:4186/tests/visual/optimization.html?native&workbench";
const base = JSON.parse(await fs.readFile("src-tauri/tauri.conf.json", "utf8"));
const config = {
  identifier,
  productName: "AAW 玻璃效果验证",
  build: { devUrl: url },
  app: {
    windows: [
      { ...base.app.windows[0], title: "AAW 玻璃效果验证", visible: true },
    ],
  },
};
if (!reuse)
  await new Promise((resolve, reject) => {
    const child = spawn(
      "cargo",
      [
        "rustc",
        "--offline",
        "--example",
        "cordis_native_smoke",
        "-j",
        "2",
        "--",
        "-C",
        "link-arg=/MANIFEST:EMBED",
        "-C",
        "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'",
      ],
      {
        cwd: "src-tauri",
        windowsHide: true,
        stdio: "inherit",
        env: {
          ...process.env,
          CARGO_PROFILE_DEV_DEBUG: "0",
          CARGO_INCREMENTAL: "0",
          TAURI_CONFIG: JSON.stringify(config),
        },
      },
    );
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`原生验证程序编译失败：${code}`)),
    );
  });
const child = spawn(
  path.resolve("src-tauri/target/debug/examples/cordis_native_smoke.exe"),
  [],
  {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      AAW_CORDIS_SMOKE_IDENTIFIER: identifier,
      WEBVIEW2_USER_DATA_FOLDER: path.join(data, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-address=127.0.0.1 --remote-debugging-port=9338",
    },
  },
);
let browser;
try {
  for (let i = 0; i < 60; i++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:9338");
      break;
    } catch {
      if (child.exitCode !== null) throw new Error("原生验证进程提前退出");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  assert.ok(browser, "原生窗口未就绪");
  const page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => globalThis.__TAURI__?.app);
  assert.equal(
    await page.evaluate(() => globalThis.__TAURI__.app.getIdentifier()),
    identifier,
  );
  // 仅为隔离测试身份；不写入用户窗口或账号配置。
  await page.addInitScript(() =>
    localStorage.setItem(
      "aaw-desktop.auth.v1",
      JSON.stringify({
        version: 1,
        user: {
          id: "glass-test",
          name: "玻璃验证",
          employeeId: "test",
          email: null,
          department: null,
          source: "dev",
          loggedInAt: new Date().toISOString(),
        },
      }),
    ),
  );
  await page.goto(url);
  await page.waitForFunction(() => globalThis.optimizationFixture, null, {
    timeout: 60000,
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const glass = page.getByRole("switch", { name: "玻璃效果", exact: true });
  await glass.waitFor();
  assert.equal(await glass.isChecked(), false);
  await glass.press("Space");
  for (const theme of ["暖白", "暗夜"]) {
    await page.getByRole("button", { name: theme, exact: true }).click();
    await page.waitForFunction(() =>
      globalThis.document.documentElement.classList.contains("theme-glass"),
    );
    await page.waitForFunction(
      () =>
        !globalThis.document.documentElement.classList.contains(
          "theme-transitioning",
        ),
    );
    const material = await page
      .getByRole("dialog", { name: "设置", exact: true })
      .evaluate((node) => globalThis.getComputedStyle(node).backdropFilter);
    assert.ok(material.includes("blur("));
    await page.screenshot({
      path: path.join(data, theme === "暖白" ? "warm.png" : "dark.png"),
    });
  }
  await page.reload();
  await page.waitForFunction(() => globalThis.optimizationFixture);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  assert.equal(
    await page
      .getByRole("switch", { name: "玻璃效果", exact: true })
      .isChecked(),
    true,
  );
  await page
    .getByRole("switch", { name: "玻璃效果", exact: true })
    .press("Space");
  await page.waitForFunction(
    () =>
      !globalThis.document.documentElement.classList.contains("theme-glass"),
  );
  console.log(
    "GLASS_NATIVE_OK",
    JSON.stringify({ data, url, persisted: true, themes: 2 }),
  );
} finally {
  try {
    await browser
      ?.contexts()[0]
      .pages()[0]
      ?.evaluate(() => globalThis.optimizationShutdown?.());
  } catch {
    /* 异常时仍清理本实例。 */
  }
  await browser?.close();
  child.kill();
}
