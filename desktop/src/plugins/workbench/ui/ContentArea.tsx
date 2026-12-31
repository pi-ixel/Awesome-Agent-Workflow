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
import { TitleBarSlot } from "../../../shared/ui/TitleBar.tsx";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { useRef, useState } from "react";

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
  const frame = useRegisteredSnapshot(WorkArea && sidebar?.frame, (state) => state);
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null);
  const basePath = useWorkbenchUiValue((state) => (state.borrowed ?? state).contextPath);
  const systemBrowser = useOpenExternal();
  const docks = useWorkbenchEntries("docks");
  const Page = basePage?.View;
  const Overlay = pages.find((entry) => entry.id === overlay)?.View;
  const workspaceVisible = overlay === null || overlay === "settings";
  const isFramed = WorkArea !== undefined && frame !== undefined;
  const pageVisible = workspaceVisible && WorkArea === undefined;
  const panelsVisible = workspaceVisible && (WorkArea === undefined || isFramed);
  const page = Page ? <Page project={basePath} /> : null;
  const workArea = sidebar && WorkArea && workspaceVisible && (
    <div
      role="region"
      aria-label={`${sidebar.label}工作区`}
      // 对话和会话页同一个底，其余页面用独立页的底。
      className={`min-h-0 overflow-auto ${isFramed ? "h-full" : "flex-1"} ${frame?.isConversation ? "" : "workspace-page"}`}
    >
      <TitleBarSlot.Provider value={isFramed ? titleSlot : undefined}>
        <MarkdownSystemBrowser.Provider value={systemBrowser}>
          <WorkArea project={contextPath} />
        </MarkdownSystemBrowser.Provider>
      </TitleBarSlot.Provider>
    </div>
  );

  return (
    <div ref={contentRef} className="workspace-content relative flex h-full min-h-0 flex-col bg-base">
      <ContextBar frame={frame} titleRef={setTitleSlot} />
      <div
        hidden={!panelsVisible}
        className="min-h-0 flex-1 overflow-hidden"
      >
        <PanelWorkspace
          project={contextPath}
          enabled={panelsVisible}
          Lead={isFramed ? sidebar?.PanelLead : undefined}
        >
          {/* 原来的页面一直挂着，借用面板的页面盖在它的位置上。 */}
          <div hidden={!pageVisible} className="h-full">
            <PageVisibility.Provider value={pageVisible}>
              {basePage?.fullView ? (
                <FullViewHost project={basePath}>{page}</FullViewHost>
              ) : (
                page
              )}
            </PageVisibility.Provider>
          </div>
          {isFramed && (
            <PageVisibility.Provider value={workspaceVisible}>
              <FullViewHost project={frame.isConversation ? contextPath : null}>
                {workArea}
              </FullViewHost>
            </PageVisibility.Provider>
          )}
        </PanelWorkspace>
      </div>
      {!isFramed && workArea}
      {/* 底部面板常驻挂载，插件根据 visible 控制展示。 */}
      {docks.map(({ id, View }) => (
        <View
          key={id}
          project={contextPath}
          visible={panelsVisible && openDock === id}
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
