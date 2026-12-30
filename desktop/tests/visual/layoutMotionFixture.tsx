import { BrowserAppearanceFixture } from "./browserAppearanceFixture.tsx";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { createGitWorkbench } from "../helpers/gitWorkbench.tsx";
import { WorkbenchShell } from "../../src/plugins/workbench/ui/WorkbenchShell.tsx";
import { PanelWorkspace } from "../../src/plugins/workbench/ui/right-panel/RightPanel.tsx";
import { FullViewHost } from "../../src/plugins/workbench/ui/right-panel/FullViewHost.tsx";
import { SessionStatusOverlay } from "../../src/plugins/project/conversation/ui/SessionStatusOverlay.tsx";
import { documentTab } from "../../src/plugins/documents/ui/documentTabs.tsx";
import { panelService } from "../../src/plugins/host/filesystem/panelService.ts";
import SettingsPage from "../../src/plugins/workbench/ui/SettingsPage.tsx";
import { workbenchSettings } from "../../src/plugins/workbench/ui/settingsContributions.tsx";
import { bindSecondaryWindowAppearance } from "../../src/plugins/workbench/appearance/windowAppearance.ts";
import { bindWorkbenchAppearance } from "../../src/plugins/workbench/appearance/appearance.ts";
import { useWorkbenchUiValue } from "../../src/plugins/workbench/ui/bindings/layoutView.ts";
import { useFullViewConversation } from "../../src/plugins/workbench/service.ts";
import { useLayoutEffect, useState } from "react";
import type { GitSnapshot } from "../../src/plugins/host/types.ts";
import "../../src/shared/styles/index.css";

const project = "D:/layout-motion";
const directory = `${project}/docs`;
const markdown = "# 文件视图示例\n\nAlpha alpha alpha\n\n## 第一节\n\n### 小节\n\n## 第二节";
const { Wrapper, workbench } = createGitWorkbench();
workbench.navigation.getState().openView("session", project);
const params = new URLSearchParams(location.search);
if (params.has("panel-visibility")) {
  workbench.register("panels", {
    id: "browser",
    keepMounted: true,
    View: ({ visible }) => <BrowserAppearanceFixture visible={visible} />,
    present: () => ({ title: "浏览器" }),
  });
  const panels = workbench.panels.getState();
  panels.tool(project, "files");
  panels.tool(project, "git");
  panels.openTab(project, { id: "browser", kind: "browser" });
}
if (params.has("native-browser")) {
  const { BrowserPanel } = await import("../../src/plugins/browser/ui/BrowserPanel.tsx");
  const { createBrowserHost } = await import("../../src/plugins/host/browser/tauri.ts");
  const host = createBrowserHost();
  workbench.register("panels", {
    id: "browser",
    keepMounted: true,
    View: ({ visible }) => <BrowserPanel host={host} sessionId="full-view-smoke" workspaceId={project} visible={visible} />,
    present: () => ({ title: "浏览器" }),
  });
  workbench.panels.getState().openTab(project, { id: "browser", kind: "browser" });
}
if (params.has("tree-position-motion") || params.has("glass-motion"))
  bindWorkbenchAppearance(document.documentElement, workbench.appearance);
else if (params.has("appearance"))
  bindSecondaryWindowAppearance(document.documentElement);
if (params.has("draggable-tabs")) {
  for (const file of ["第一份.md", "第二份.md", "第三份.md"])
    workbench.panels.getState().openTab(project, documentTab(`${directory}/${file}`, false));
}
if (params.has("new-tab"))
  workbench.panels.getState().openNewTab(project);
if (params.has("overflow-tabs")) {
  for (let index = 1; index <= 12; index++) {
    const label = String(index).padStart(2, "0");
    workbench.panels.getState().openTab(
      project,
      documentTab(`${directory}/交接记录-${label}-桌面发布说明.md`, false),
    );
  }
}
for (const settings of workbenchSettings) workbench.register("settings", settings);
const deepPath = ["docs", "平台治理与升级说明", "客户端开发交接", "双主题外观验证", "其他演练记录"];
panelService.directory = (path) => {
  if (params.has("virtual-tree")) {
    if (path === project) {
      return Promise.resolve({
        entries: [{ path: directory, name: "docs", directory: true, symlink: false }],
        truncated: false,
      });
    }
    if (path === directory) {
      return Promise.resolve({
        entries: [
          { path: `${directory}/发布检查`, name: "发布检查", directory: true, symlink: false },
          { path: `${directory}/README.md`, name: "README.md", directory: false, symlink: false },
        ],
        truncated: false,
      });
    }
    return Promise.resolve({
      entries: Array.from({ length: params.has("search-pages") ? 600 : 150 }, (_, index) => {
        const name = `发布检查项-${String(index + 1).padStart(3, "0")}.md`;
        return { path: `${path}/${name}`, name, directory: false, symlink: false };
      }),
      truncated: false,
    });
  }
  const depth = path === project ? 0 : path.slice(project.length + 1).split("/").length;
  const name = params.has("deep-path") ? deepPath[depth] : undefined;
  const sourceName = params.has("code-content") ? "release.ts" : "README.md";
  return Promise.resolve({
    entries: name ? [
      { path: `${path}/${name}`, name, directory: true, symlink: false },
      { path: `${path}/记录.txt`, name: "记录.txt", directory: false, symlink: false },
    ] : [{ path: `${path}/${sourceName}`, name: sourceName, directory: false, symlink: false }],
    truncated: false,
  });
};
panelService.stat = async (path) => {
  if (path === project) return { path, name: "layout-motion", directory: true, symlink: false };
  const parent = path.slice(0, path.lastIndexOf("/"));
  const entry = (await panelService.directory(parent)).entries.find((item) => item.path === path);
  if (!entry) throw new Error("文件已不存在");
  return entry;
};
panelService.preview = (path) => {
  const content = path.endsWith(".ts")
    ? 'const target = "release";\nconst fallback = "release";\nconst retry = 3;'
    : params.has("markdown-statistics")
      ? ["# 文件视图示例", ...Array.from({ length: 48 }, () => "段落")].join("\n\n")
    : markdown;
  return Promise.resolve({
    kind: "text",
    content,
    bytes: new TextEncoder().encode(content).length,
    mime: "text/plain",
  });
};
panelService.watch = () => Promise.resolve(() => {});
const gitSnapshot: GitSnapshot = {
  repoRoot: project,
  branch: "main",
  watchPaths: [],
  branchChanges: [],
  changes: [
    { path: "README.md", oldPath: null, source: "unstaged", status: "修改", added: 2, removed: 1 },
  ],
};
const gitState = { data: gitSnapshot, loading: false };
const queryGit = () => ({
  getSnapshot: () => gitState,
  subscribe: () => () => {},
  refresh: () => Promise.resolve(),
  invalidate: () => {},
});

export function SettingsOverlay() {
  const overlay = useWorkbenchUiValue((state) => state.overlay);
  return overlay === "settings" ? <SettingsPage /> : null;
}

function ChatFixture({ session }: { readonly session: string }) {
  const fullView = useFullViewConversation();
  const register = fullView?.setConversation;
  const [menuOpen, setMenuOpen] = useState(false);
  useLayoutEffect(() => register?.({ key: session, title: session, running: params.has("floating-chat") || params.has("native-browser") }), [register, session]);
  return (
    <div className="flex h-full flex-col">
      <SessionStatusOverlay project={project} queryGit={queryGit} enabled={!fullView?.isFullView}>
        <p>对话消息</p>
      </SessionStatusOverlay>
      <div data-composer-dock="">
        <textarea aria-label="草稿" data-composer="" defaultValue="保留草稿" />
        {params.has("floating-chat") && <button onClick={() => setMenuOpen(true)}>聊天菜单</button>}
        {menuOpen && createPortal(
          <button className="fixed right-6 top-32 z-50" onClick={() => setMenuOpen(false)}>使用菜单选项</button>,
          document.body,
        )}
      </div>
    </div>
  );
}

function ChatWorkbenchFixture() {
  const [session, setSession] = useState("验收会话");
  return (
    <div className="h-screen">
      <WorkbenchShell>
        <div className="flex gap-2">
          <button onClick={() => workbench.navigation.getState().toggleSidebarCollapsed()}>切换项目栏</button>
          <button onClick={() => workbench.panels.getState().tool(project, "files")}>打开文件栏</button>
          <button onClick={() => workbench.panels.getState().openTab(project, documentTab(directory, true))}>打开目录标签</button>
          {params.has("floating-chat") && <button onClick={() => setSession("第二个会话")}>切换会话</button>}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <PanelWorkspace project={project} enabled>
            <FullViewHost project={project}><ChatFixture session={session} /></FullViewHost>
          </PanelWorkspace>
        </div>
      </WorkbenchShell>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <Wrapper>
    <ChatWorkbenchFixture />
    <SettingsOverlay />
  </Wrapper>,
);
