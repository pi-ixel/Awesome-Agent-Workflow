/**
 * 内嵌浏览器展示、接管胶囊与元素引用边界守卫（Issue #1122 / #1092 / #1085）：
 *
 * 1. #1122：消息流（UserMessage）与排队栏（QueueDock）必须展示已编码的浏览器元素引用；
 * 2. #1092：原生接管胶囊（native_glass.rs）禁止使用全局置顶（WS_EX_TOPMOST / HWND_TOPMOST），
 *    且必须监听主窗最小化/隐藏并在主窗边界内严格裁剪；
 * 3. #1085：非模态浮层（如模型选择）在普通分栏模式下同样走 setOcclusion 区域裁剪，
 *    不得仅限 floating 浮窗模式；全局模态隐藏原生视口时须渲染柔和占位层避免白屏。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const desktop = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(resolve(desktop, path), "utf8");

it("#1122 消息流与排队栏必须渲染浏览器元素引用", () => {
  const userMessage = read(
    "src/plugins/project/conversation/ui/UserMessage.tsx",
  );
  expect(userMessage).toContain("BrowserElementSummary");
  expect(userMessage).toContain("annotated.browserElements");

  const queueDock = read("src/plugins/project/conversation/ui/QueueDock.tsx");
  expect(queueDock).toContain("parsed?.browserElements.length");
});

it("#1092 原生接管胶囊不得使用全局 TOPMOST 且必须跟随主窗最小化与隐藏", () => {
  const glass = read("src-tauri/src/browser/native_glass.rs");
  const code = glass.replace(/\/\/.*$/gm, "");
  expect(code).not.toContain("WS_EX_TOPMOST");
  expect(code).not.toContain("HWND_TOPMOST");
  expect(code).toContain("HWND_TOP");
  expect(code).toContain("should_show_capsule");
  expect(code).toContain("IsIconic");
  expect(code).toContain("EVENT_SYSTEM_MINIMIZESTART");
  expect(code).toContain("EVENT_OBJECT_HIDE");
});

it("#1085 非模态浮层在普通分栏模式同样走区域裁剪，模态遮挡截取当前页帧铺底避免白屏", () => {
  const panel = read("src/plugins/browser/ui/BrowserPanel.tsx");
  expect(panel).toContain("const canClip = host.setOcclusion !== undefined;");
  expect(panel).not.toMatch(
    /const canClip = host\.setOcclusion\s*&&\s*floating/,
  );
  expect(panel).toContain('data-browser-occluded="true"');
  expect(panel).toContain("host.capturePreview");
  expect(panel).toContain("occlusionSnapshot");

  const hostRs = read("src-tauri/src/browser/host.rs");
  expect(hostRs).toContain("pub async fn browser_capture_preview");
  expect(hostRs).toContain("CapturePreview");

  const libRs = read("src-tauri/src/lib.rs");
  expect(libRs).toContain("browser::host::browser_capture_preview");
});

it("#1089 重连须同步释放旧会话浏览器端点，吊销旧端点不得误伤已绑定的新会话", () => {
  const pool = read("src/plugins/acpRuntime/sessions/AcpSessionPool.ts");
  expect(pool).toMatch(
    /async\s+recover\([\s\S]*?await\s+this\.disposers\.get\(session\)\?\.\(\)/,
  );

  const connections = read("src/plugins/acpRuntime/sessions/connections.ts");
  expect(connections).toMatch(
    /async\s+recover\([\s\S]*?this\.sessions\.delete\(session\)/,
  );

  const mcp = read("src-tauri/src/browser/mcp.rs");
  expect(mcp).toMatch(
    /pub fn browser_mcp_revoke[\s\S]*?if !still_active_for_session[\s\S]*?invalidate_session/,
  );
});
