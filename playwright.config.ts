import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/visual",
  testMatch: "**/*.pw.ts",
  outputDir: "./node_modules/.cache/aaw-visual-results",
  globalSetup: "./tests/visual/warmup.ts",
  // 每个用例都自己打开页面，互不依赖。
  fullyParallel: true,
  // 再多会把本机 CPU 占满：总时间不变，动画用例开始超时。
  workers: 6,
  use: {
    baseURL: "http://127.0.0.1:4178",
    channel:
      process.env.PLAYWRIGHT_BROWSER_CHANNEL ||
      (process.platform === "win32" ? "msedge" : undefined),
    screenshot: "only-on-failure",
  },
  webServer: {
    command:
      process.env.AAW_VISUAL_MODE === "bundle"
        ? "node scripts/visual-server.mjs"
        : "npm run dev -- --host 127.0.0.1 --port 4178 --strictPort",
    env: { AAW_VITE_TEST_CACHE: "playwright" },
    url: "http://127.0.0.1:4178/tests/visual/fixture.html",
    reuseExistingServer: false,
  },
});
