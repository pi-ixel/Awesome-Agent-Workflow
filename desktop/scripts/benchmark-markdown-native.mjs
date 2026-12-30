import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";

const [executable, output, label] = process.argv.slice(2);
assert.ok(executable && output && label, "需要原生测试程序、输出目录和版本名");
const origin = process.env.AAW_MARKDOWN_BENCH_ORIGIN ?? "http://127.0.0.1:4191";
const directory = path.resolve(output);
await mkdir(directory, { recursive: true });
const profile = await mkdtemp(path.join(directory, ".profile-"));
const probe = createServer();
await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));

const desktop = spawn(path.resolve(executable), [], {
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    AAW_CORDIS_SMOKE_IDENTIFIER: "com.aaw.cordis-smoke.markdown",
    AAW_DEV_INSTANCE_DIR: path.join(profile, "instance"),
    WEBVIEW2_USER_DATA_FOLDER: path.join(profile, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
  },
});
const ps = promisify(execFile);

async function sampleTree() {
  const { stdout } = await ps(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `
    $tree = [System.Collections.Generic.HashSet[int]]::new()
    [void] $tree.Add(${desktop.pid})
    $processes = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId
    do {
      $previous = $tree.Count
      foreach ($process in $processes) {
        if ($tree.Contains($process.ParentProcessId)) { [void] $tree.Add($process.ProcessId) }
      }
    } while ($tree.Count -ne $previous)
    $live = Get-Process -Id @($tree) -ErrorAction SilentlyContinue
    @{cpuMs=($live | ForEach-Object TotalProcessorTime | ForEach-Object TotalMilliseconds | Measure-Object -Sum).Sum;
      privateBytes=($live | Measure-Object PrivateMemorySize64 -Sum).Sum;
      processCount=@($live).Count} | ConvertTo-Json -Compress
  `,
    ],
    { windowsHide: true, timeout: 10000 },
  );
  return JSON.parse(stdout);
}

async function startFrames(page, widthSelector) {
  await page.evaluate((selector) => {
    const state = { frames: [], active: true, released: null, settled: null };
    globalThis.markdownBench = state;
    const width = selector && globalThis.document.querySelector(selector);
    const startWidth = width && width.clientWidth;
    if (width)
      globalThis.addEventListener(
        "pointerup",
        () => {
          state.released = performance.now();
        },
        { capture: true, once: true },
      );
    let previous = performance.now();
    let lastWidth = null;
    let sameWidth = 0;
    let firstChange = null;
    const frame = (now) => {
      if (!state.active) return;
      now = performance.now();
      if (!state.released) state.frames.push(now - previous);
      else if (
        width &&
        width.clientWidth !== startWidth &&
        state.settled === null
      ) {
        const current = width.clientWidth;
        if (current === lastWidth) sameWidth += 1;
        else {
          sameWidth = 0;
          firstChange = now;
          lastWidth = current;
        }
        if (sameWidth >= 2)
          state.settled = Math.max(0, firstChange - state.released);
      }
      previous = now;
      globalThis.requestAnimationFrame(frame);
    };
    globalThis.requestAnimationFrame(frame);
  }, widthSelector);
}

async function stopFrames(page) {
  return page.evaluate(() => {
    const state = globalThis.markdownBench;
    state.active = false;
    return { frames: state.frames, settleMs: state.settled };
  });
}

let browser;
try {
  await expect
    .poll(
      async () =>
        (await fetch(`http://127.0.0.1:${port}/json/version`).catch(() => null))
          ?.ok,
      { timeout: 30000 },
    )
    .toBe(true);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  await expect
    .poll(() => pages().length, { timeout: 10000 })
    .toBeGreaterThan(0);
  const page =
    pages().find((entry) => entry.url().startsWith(origin)) ?? pages()[0];
  assert.ok(page, "找不到原生 WebView2 测试页");
  await expect
    .poll(() => /^https?:\/\//.test(page.url()), { timeout: 15000 })
    .toBe(true);
  await page.setViewportSize({ width: 1560, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const doc = `${origin}/tests/visual/markdownRenderingFixture.html`;
  const log = `${origin}/tests/visual/sessionStatusOverlayFixture.html?right-panel&long-navigation`;
  const screenshot = async (view) =>
    page.screenshot({
      path: path.join(directory, `${label}-${view}.png`),
      animations: "disabled",
    });
  // 预热 Vite 转换和字体缓存，再测稳定状态。
  const coldAt = performance.now();
  // Desktop 首次导航可能抢占 CDP 的第一次跳转。
  try {
    await page.goto(doc);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("ERR_ABORTED"))
      throw error;
    await page.waitForLoadState("domcontentloaded");
    await page.goto(doc);
  }
  await expect(
    page.getByRole("heading", { name: "交付计划 · Delivery plan" }),
    `原生测试页未出现交付计划，当前地址 ${page.url()}`,
  ).toBeVisible({ timeout: 15000 });
  assert.ok(
    await page.evaluate(
      () => typeof globalThis.__TAURI_INTERNALS__?.invoke === "function",
    ),
    "基准测试需要 Desktop 的原生 WebView",
  );
  await page.evaluate(() => globalThis.document.fonts.ready);
  const coldReadyMs = performance.now() - coldAt;
  await page.goto(log);
  await page.getByTestId("side-pane-toggle").click();
  await expect(
    page.getByRole("log", { name: "消息流" }).locator("[data-item-id]"),
  ).toHaveCount(150);
  const results = [];
  for (let index = 0; index < 5; index += 1) {
    const openAt = performance.now();
    await page.goto(`${doc}?long`);
    const preview = page.getByRole("region", { name: "Markdown 正文" });
    await expect(
      preview.getByRole("heading", { name: "交付计划 · Delivery plan" }),
    ).toBeVisible();
    const firstScreenMs = performance.now() - openAt;
    const fontsAt = performance.now();
    await page.evaluate(() => globalThis.document.fonts.ready);
    const fontWaitMs = performance.now() - fontsAt;
    const bounds = await preview.boundingBox();
    assert.ok(bounds, "Markdown 正文不可见");
    // 用正文边缘滚动，避免滚轮进入旧版图表自己的滚动区域。
    await page.mouse.move(bounds.x + bounds.width - 5, bounds.y + 180);
    const docBefore = await sampleTree();
    await startFrames(page, null);
    const scrollPeak = delay(330).then(sampleTree);
    for (let step = 0; step < 22; step += 1) {
      await page.mouse.wheel(0, 575);
      await delay(20);
    }
    const scroll = {
      ...(await stopFrames(page)),
      distance: await preview.evaluate((region) => region.scrollTop),
    };
    const [docMid, docAfter] = await Promise.all([scrollPeak, sampleTree()]);

    await page.goto(log);
    await page.getByTestId("side-pane-toggle").click();
    const messages = page.getByRole("log", { name: "消息流" });
    const divider = page.getByRole("separator", { name: "调整右栏宽度" });
    await expect(messages.locator("[data-item-id]")).toHaveCount(150);
    await divider.waitFor();
    const rect = await divider.boundingBox();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    const chatBefore = await sampleTree();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await startFrames(page, "[data-session-messages]");
    const dragPeak = delay(330).then(sampleTree);
    for (let step = 1; step <= 26; step += 1) {
      await page.mouse.move(x - step * 5, y);
      await delay(18);
    }
    await page.mouse.up();
    await page.waitForFunction(
      () => globalThis.markdownBench.settled !== null,
      null,
      { timeout: 4000 },
    );
    const drag = await stopFrames(page);
    const [chatMid, chatAfter] = await Promise.all([dragPeak, sampleTree()]);
    results.push({
      coldReadyMs,
      firstScreenMs,
      fontWaitMs,
      scroll,
      drag,
      docBefore,
      docMid,
      docAfter,
      chatBefore,
      chatMid,
      chatAfter,
    });
    console.log(
      `${label} ${index + 1}/5`,
      Math.round(firstScreenMs),
      scroll.frames.length,
      drag.frames.length,
      drag.settleMs,
    );
  }
  await writeFile(
    path.join(directory, `${label}.json`),
    JSON.stringify(results, null, 2),
  );

  for (const [theme, width] of [
    ["warm", 1100],
    ["dark", 1100],
    ["narrow", 510],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${doc}${theme === "dark" ? "?dark" : ""}`);
    const preview = page.getByRole("region", { name: "Markdown 正文" });
    await expect(
      preview.getByRole("heading", { name: "交付计划 · Delivery plan" }),
    ).toBeVisible();
    await page.evaluate(() => globalThis.document.fonts.ready);
    if (theme !== "narrow")
      await page.getByRole("button", { name: "大纲", exact: true }).click();
    await screenshot(theme);
    if (theme === "warm") {
      await page.getByRole("button", { name: "大纲", exact: true }).click();
      await preview
        .getByRole("heading", { name: "工作流" })
        .scrollIntoViewIfNeeded();
      const graph = preview
        .locator('svg[id^="aaw-mermaid"], svg[data-flowchart]')
        .first();
      await graph.scrollIntoViewIfNeeded({ timeout: 15000 });
      await screenshot("mermaid");
      await preview.getByRole("button", { name: "放大预览图表" }).click();
      await expect(
        page.getByRole("dialog", { name: "Mermaid 图表" }),
      ).toBeVisible();
      await screenshot("mermaid-full");
    }
  }
} finally {
  await browser?.close();
  desktop.kill();
}
