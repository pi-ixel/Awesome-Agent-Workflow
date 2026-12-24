/**
 * 主窗口命令守卫：内嵌浏览器会往主窗口里加子 webview，而 Tauri 的
 * `WebviewWindow` 参数只接受单网页窗口，此时会在进入命令前直接拒绝，
 * 语音输入曾因此在打开网页后整体失效。
 *
 * 供主窗口调用的命令用 `CallerWindow`。只有独立小窗自己的命令可以用
 * `WebviewWindow`，新增时在下面登记。
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../src-tauri/src");

const STANDALONE_WINDOW_COMMANDS = [
  // 诊断窗口
  "diagnostics_probe_request",
  // 安装程序窗口
  "installer_pick_directory",
  "installer_window",
  // 启动器与贴边工具栏
  "launcher_capture",
  "launcher_edge_preview",
  "launcher_entries",
  "launcher_hide",
  "launcher_open",
  "launcher_order",
  "launcher_pin",
  "launcher_shortcut",
  // 开发指导窗口
  "tools_guide_close",
  "tools_guide_dirty",
  "tools_guide_load",
  "tools_guide_open_url",
  "tools_guide_reset",
  "tools_guide_save",
  "tools_guide_set_module",
  "tools_guide_theme",
];

it("主窗口命令在内嵌浏览器打开时仍可调用", () => {
  const commands = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter(
      (path) => path.endsWith(".rs") && !path.endsWith("caller_window.rs"),
    )
    .flatMap((path) => [
      ...readFileSync(resolve(root, path), "utf8").matchAll(
        /#\[tauri::command[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)[^{]*\{/g,
      ),
    ])
    .filter(([signature]) => /\bWebviewWindow\b/.test(signature))
    .map(([, name]) => name);
  expect(commands.sort()).toEqual([...STANDALONE_WINDOW_COMMANDS].sort());
});
