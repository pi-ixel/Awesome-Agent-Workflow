import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import process from "node:process";

import { aawDevBridgePlugin } from "./scripts/devBridgePlugin.ts";
import { woff2Only } from "./scripts/woff2Only.ts";

const host = process.env.TAURI_DEV_HOST;
const testCache = process.env.AAW_VITE_TEST_CACHE;

const disableDevClient: Plugin = {
  name: "aaw-disable-dev-client",
  configureServer(server: {
    middlewares: {
      use: (
        handler: (
          request: { url?: string },
          response: {
            setHeader: (name: string, value: string) => void;
            end: (body: string) => void;
          },
          next: () => void,
        ) => void,
      ) => void;
    };
  }) {
    server.middlewares.use((request, response, next) => {
      if (request.url === "/@vite/client") {
        response.setHeader("Cache-Control", "no-store");
        const end = response.end.bind(response);
        response.end = (body: string) => {
          response.setHeader("Cache-Control", "no-store");
          end(body.replaceAll("location.reload()", "void 0"));
        };
      }
      next();
    });
  },
};

// mock 隔离敏感（vi.mock 模块状态在 vmThreads 下不可靠）的用例，留在默认
// forks 池全隔离执行；其余文件进 vmThreads 复用 jsdom 环境（全量 110s→约30s）。
const isolatedPoolTests = [
  "tests/plugins/project/conversation/SessionFactory.compaction.test.ts",
  "tests/plugins/project/conversation/historyCompaction.test.ts",
  "tests/plugins/agents/SettingsPage.test.tsx",
  "tests/integration/SettingsPage.test.tsx",
  "tests/architecture/settingsInsets.test.ts",
  "tests/plugins/project/sessions/viteConfig.test.ts",
  "tests/architecture/cordisArchitecture.test.ts",
];

// https://vite.dev/config/
export default defineConfig({
  // 测试启动的 Vite 与常驻开发预览各自优化依赖，避免覆盖对方的模块版本。
  cacheDir:
    testCache === "playwright" || testCache === "config-test"
      ? `node_modules/.cache/aaw-vite-${testCache}`
      : undefined,
  plugins: [
    react(),
    tailwindcss(),
    woff2Only(),
    aawDevBridgePlugin(),
    ...(host || process.env.AAW_DEV_BRIDGE ? [] : [disableDevClient]),
  ],

  // Vitest：jsdom 环境，测试集中在 tests/ 目录，setup 统一挂 jest-dom 匹配器
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["tests/setup.ts"],
    maxWorkers: 4,
    // 扫描全部源码的用例在 CPU 忙时会超过默认 5 秒，那不是失败。
    testTimeout: 15_000,
    projects: [
      {
        test: {
          name: "isolated",
          include: isolatedPoolTests,
        },
      },
      {
        test: {
          name: "fast",
          include: ["tests/**/*.test.{ts,tsx}"],
          exclude: isolatedPoolTests,
          pool: "vmThreads",
        },
      },
    ],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    // 3. 界面测试不需要热更新；开发时不监听 Rust 代码与编译产物（几万个文件，
    //    逐个挂监听会让首个页面慢十几秒，并持续占用 CPU）。
    watch:
      testCache === "playwright"
        ? null
        : {
            ignored: [
              "**/src-tauri/**",
              "**/services/workflow-engine/**",
              "**/services/**",
              "**/docs/**",
            ],
          },
  },
});
