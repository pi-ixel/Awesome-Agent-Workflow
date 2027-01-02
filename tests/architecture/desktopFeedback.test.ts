import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
const source = (name: string) => readFileSync("src/" + name, "utf8");
it("Desktop 使用单一全局通知宿主，插件不得创建阻塞式浏览器报错或独立浮动错误", () => {
  const violations: string[] = [];
  const hosts: string[] = [];
  for (const file of readdirSync("src", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!/\.tsx?$/.test(file)) continue;
    const path = file.replaceAll("\\", "/");
    const text = source(path);
    if (/(?:^|[^\w.])(?:(?:window|globalThis)\.)?alert\s*\(/m.test(text))
      violations.push(path);
    if (/<ToastHost\b/.test(text)) hosts.push(path);
    if (
      path !== "plugins/workbench/ui/ToastHost.tsx" &&
      /data-toast-host\s*=|<[^>]*role="alert"[^>]*className="[^"]*\bfixed\b|<[^>]*className="[^"]*\bfixed\b[^>]*role="alert"/.test(
        text,
      )
    )
      violations.push(path);
  }
  expect(violations).toEqual([]);
  expect(hosts).toEqual(["plugins/workbench/ui/WorkbenchWindow.tsx"]);
});
it("连接失败不撑开标题栏，页面恢复后移除对应通知", () => {
  const header = source("plugins/project/ui/projectHeaders.tsx").split(
    "function ConnectErrorBanner",
  )[1];
  expect(header).toContain("feedback.showToast(");
  expect(header).toContain("feedback.dismissToast(");
  expect(header).not.toMatch(/<Callout|role="alert"/);
  expect(source("plugins/project/workspace/launcherContext.ts")).toContain(
    "lastConnectError",
  );
});
it("会话恢复与 Git 对话框保留就地反馈，通知复用共享提示及详情控件", () => {
  expect(source("plugins/project/conversation/ui/SessionView.tsx")).toMatch(
    /details=\{turnError.message\}/,
  );
  expect(source("plugins/git/ui/GitActions.tsx")).toContain("<Callout");
  expect(source("plugins/workbench/ui/ToastHost.tsx")).toContain("<Callout");
  expect(source("shared/ui/Callout.tsx")).toContain("<Disclosure");
});
