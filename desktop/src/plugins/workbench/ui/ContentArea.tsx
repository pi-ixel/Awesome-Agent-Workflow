import { useWorkbenchUiValue } from "./bindings/layoutView.ts";
/**
 * 内容区根据页面注册渲染标题、基底视图和覆盖层。
 * 基底视图留在 PanelWorkspace 中，开合右栏时保留视图节点。
 */
import { ContextBar } from "./ContextBar.tsx";
import { PanelWorkspace } from "./right-panel/RightPanel.tsx";
import { FullViewHost } from "./right-panel/FullViewHost.tsx";

import { MarkdownSystemBrowser } from "../../../shared/ui/markdown/systemBrowser.ts";
import { useOpenExternal, useWorkbenchEntries } from "./bindings/react.ts";
import { useWorkbenchBasePage } from "./bindings/pages.ts";
import { PageVisibility } from "../../../shared/ui/PageVisibility.ts";
import { useRef } from "react";

/** 内容区视图分支（无 tab UI，纯状态驱动）。 */
function ContentArea() {
  const basePage = useWorkbenchBasePage();
  const overlay = useWorkbenchUiValue((state) => state.overlay);
  const contextPath = useWorkbenchUiValue((state) => state.contextPath);
  const openDock = useWorkbenchUiValue((state) => state.openDock);
  const closeDock = useWorkbenchUiValue((state) => state.closeDock);
  const contentRef = useRef<HTMLDivElement>(null);
  const pages = useWorkbenchEntries("pages");
  const sidebarId = useWorkbenchUiValue((state) => state.sidebarId);
  const sidebar = useWorkbenchEntries("sidebar").find((entry) => entry.id === sidebarId);
  const WorkArea = sidebar?.WorkArea;
  const systemBrowser = useOpenExternal();
  const docks = useWorkbenchEntries("docks");
  const Page = basePage?.View;
  const Overlay = pages.find((entry) => entry.id === overlay)?.View;
  const workspaceVisible = overlay === null || overlay === "settings";
  const panelWorkspaceVisible = workspaceVisible && WorkArea === undefined;
  const page = Page ? <Page project={contextPath} /> : null;

  return (
    <div ref={contentRef} className="workspace-content relative flex h-full min-h-0 flex-col bg-base">
      <ContextBar />
      <div
        hidden={!panelWorkspaceVisible}
        className="min-h-0 flex-1 overflow-hidden"
      >
        <PageVisibility.Provider value={panelWorkspaceVisible}>
          <PanelWorkspace project={contextPath} enabled={panelWorkspaceVisible}>
            {basePage?.fullView ? (
              <FullViewHost project={contextPath}>{page}</FullViewHost>
            ) : (
              page
            )}
          </PanelWorkspace>
        </PageVisibility.Provider>
      </div>
      {sidebar && WorkArea && workspaceVisible && (
        <div role="region" aria-label={`${sidebar.label}工作区`} className="workspace-page min-h-0 flex-1 overflow-auto">
          <MarkdownSystemBrowser.Provider value={systemBrowser}>
            <WorkArea project={contextPath} />
          </MarkdownSystemBrowser.Provider>
        </div>
      )}
      {/* 底部面板常驻挂载，插件根据 visible 控制展示。 */}
      {docks.map(({ id, View }) => (
        <View
          key={id}
          project={contextPath}
          visible={workspaceVisible && WorkArea === undefined && openDock === id}
          close={() => closeDock(id)}
          restoreLauncherFocus={() =>
            contentRef.current
              ?.querySelector<HTMLElement>(`[data-dock-toggle="${CSS.escape(id)}"]`)
              ?.focus()
          }
        />
      ))}
      {Overlay &&
        (overlay === "settings" ? (
          <Overlay project={contextPath} />
        ) : (
          <div className="workspace-page min-h-0 flex-1 overflow-hidden">
            <Overlay project={contextPath} />
          </div>
        ))}
    </div>
  );
}

export default ContentArea;
