import { readWorkbenchUi, useWorkbenchLayout, useWorkbenchUiValue } from "./bindings/layoutView.ts";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useWorkbenchEntries, WorkbenchContext } from "./bindings/react.ts";
import { useLayoutMotion } from "../../../shared/ui/controls/useLayoutMotion.ts";
import { usePointerFocusReturn } from "../../../shared/ui/controls/usePointerFocusReturn.ts";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { EdgeDrawer } from "../../../shared/ui/controls/EdgeDrawer.tsx";
import { SidebarToggle } from "./SidebarToggle.tsx";
import { SidebarFooter } from "./SidebarFooter.tsx";
import { HeaderIndicators } from "./HeaderIndicators.tsx";
import { ActivityRail } from "./ActivityRail.tsx";
import { sidebarDragMaximum } from "./panelLayout.ts";
import { ColumnResizeContext } from "./columnResizeContext.ts";
import {
  LEFT_WIDTH_VAR,
  LEFT_DEFAULT_PX,
  LEFT_MIN_PX,
} from "./columnWidths.ts";

// 展开时项目树的左留白与导航共用 12px，保留原有树列宽度和拖拽位置。
const sidebarInset = "2.75rem";
// 树列宽度不含左侧 44px 留白。折叠后两列合计 56px。
const collapsedWidth = 56 - 44;
const pullThreshold = 64;
const fullBrandName = "Awesome Agent Workspace";
const fullWordmarkClass = "pe-px font-brand text-sm font-normal italic [-webkit-text-stroke-width:0.018em]";

function SidebarWordmark() {
  const slot = useRef<HTMLSpanElement>(null);
  const measurement = useRef<HTMLSpanElement>(null);
  const [hasRoom, setHasRoom] = useState(false);

  useLayoutEffect(() => {
    const container = slot.current;
    const text = measurement.current;
    if (!container || !text) return;
    const measure = () => {
      setHasRoom(
        text.getBoundingClientRect().width <=
          container.getBoundingClientRect().width,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(text);
    return () => observer.disconnect();
  }, []);

  return (
    <span
      ref={slot}
      data-tauri-drag-region=""
      className="relative flex min-w-0 flex-1 items-center overflow-hidden whitespace-nowrap"
    >
      <span
        ref={measurement}
        aria-hidden="true"
        className={`pointer-events-none invisible absolute w-max ${fullWordmarkClass}`}
      >
        {fullBrandName}
      </span>
      <span
        data-testid="workbench-wordmark"
        data-tauri-drag-region=""
        data-hint={hasRoom ? undefined : fullBrandName}
        className={hasRoom ? fullWordmarkClass : "text-sm font-semibold"}
      >
        {hasRoom ? fullBrandName : "AAW"}
      </span>
    </span>
  );
}

/**
 * 主体：项目树列（可整体隐藏）+ 内容区。
 * 设置以模态覆盖工作区，其余功能页继续使用全屏覆盖语义。
 */
export function WorkbenchShell({ children }: { readonly children: ReactNode }) {
  usePointerFocusReturn();
  const layout = useWorkbenchLayout();
  const drawer = useRef<HTMLElement>(null);
  const sidebars = [...useWorkbenchEntries("sidebar")].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0),
  );
  const sidebarId = useWorkbenchUiValue((state) => state.sidebarId);
  const project = useWorkbenchUiValue((state) => state.contextPath);
  const sidebar = sidebars.find((entry) => entry.id === sidebarId)
    ?? sidebars.find((entry) => entry.default)
    ?? sidebars[0];
  const Footer = useWorkbenchEntries("sidebarFooters")[0]?.View;
  const railActions = useWorkbenchEntries("activityRailActions");
  const overlays = useWorkbenchEntries("overlays");
  const usage = useWorkbenchEntries("settings").find((tab) => tab.id === "usage-statistics");
  const openSettingsTab = useWorkbenchUiValue((state) => state.openSettingsTab);
  const openUsage = usage ? () => openSettingsTab(usage.id) : undefined;
  const saveWidth = useContext(WorkbenchContext)?.saveSidebarWidth;
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    const resize = () => {
      // 最小化时的中间尺寸不应压缩已经展开的侧栏。
      if (!document.hidden && window.innerWidth > 0 && window.innerHeight > 0)
        setViewportWidth(window.innerWidth);
    };
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", resize);
    return () => {
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", resize);
    };
  }, []);
  const sidebarMaximum = Math.max(LEFT_MIN_PX, viewportWidth * 0.5);
  const shell = useRef<HTMLDivElement>(null);
  const dragMaximum = useRef<number | null>(null);
  const sidebarCollapsed = useWorkbenchUiValue((state) => state.sidebarCollapsed);
  const readSidebarWidth = () => {
    if (sidebarCollapsed) return collapsedWidth;
    const tracks = shell.current && getComputedStyle(shell.current).gridTemplateColumns;
    return Number.parseFloat(tracks?.split(" ")[1] ?? "") || LEFT_DEFAULT_PX;
  };
  const readBounds = () => {
    if (dragMaximum.current !== null) return { min: LEFT_MIN_PX, max: dragMaximum.current };
    const dock = shell.current?.querySelector<HTMLElement>("[data-panel-docked]");
    const max = dock
      ? sidebarDragMaximum(sidebarMaximum, readSidebarWidth(), dock.getBoundingClientRect().width)
      : sidebarMaximum;
    return { min: LEFT_MIN_PX, max };
  };
  const settling = useLayoutMotion(resizing, { duration: 400 }) && !resizing;
  const overlay = useWorkbenchUiValue((state) => state.overlay);

  const hideSidebar =
    sidebarCollapsed || (overlay !== null && overlay !== "settings");
  const moving = useLayoutMotion(sidebarCollapsed, {
    enabled: overlay === null || overlay === "settings",
    // Keep the marker while dependent status-card transitions finish.
    duration: 400,
  });
  const sidebarWidth = `min(var(${LEFT_WIDTH_VAR}, ${LEFT_DEFAULT_PX}px), ${sidebarMaximum}px)`;
  return (
    <div
      ref={shell}
      data-workbench-shell=""
      data-layout-moving={(moving || settling) && !resizing || undefined}
      className="grid h-full min-h-0 data-[layout-moving=true]:motion-safe:transition-[grid-template-columns] data-[layout-moving=true]:duration-200 data-[layout-moving=true]:ease-out"
      style={{
        // 收起时保留可向右拖出的分隔线，热区不额外占用网格宽度。
        gridTemplateColumns: hideSidebar
          ? `${sidebarInset} ${collapsedWidth}px 0px minmax(0, 1fr)`
          : `${sidebarInset} ${sidebarWidth} 4px minmax(0, 1fr)`,
      }}
    >
      <div data-glass-layer="chrome" className="workspace-sidebar relative col-span-2 col-start-1 row-start-1 grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] overflow-hidden bg-sidebar">
        <ActivityRail
          entries={sidebars}
          selected={sidebar?.id}
          expanded={!hideSidebar}
          actions={[...railActions]
            .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
            .map(({ id, View, providesUsage }) => (
              <View key={id} openUsage={providesUsage ? openUsage : undefined} />
            ))}
          openUsage={railActions.some((action) => action.providesUsage) ? undefined : openUsage}
          notices={overlays.map(({ id, scope, View }) =>
            scope === "sidebar" && <View key={id} collapsed={hideSidebar} />,
          )}
          account={Footer ? <Footer Footer={SidebarFooter} /> : <SidebarFooter />}
        />
        {/* 裁掉滑动中的树，防止文字从常驻图标下方穿过。 */}
        <div id="workbench-sidebar" className="relative col-start-1 row-start-1 h-full overflow-hidden" style={{ marginInlineStart: sidebarInset }}>
          <EdgeDrawer
            side="left"
            drawerRef={drawer}
            open={!hideSidebar}
            visible={!hideSidebar || moving || resizing || settling}
            sliding={moving && !resizing && !settling}
            aria-label={sidebar?.panelLabel ?? sidebar?.label ?? "侧边栏"}
            style={{
              width: hideSidebar || moving ? sidebarWidth : "100%",
              minWidth: LEFT_MIN_PX - 1, // 预留侧栏的 1px 右边框。
              opacity: hideSidebar && (resizing || settling) ? 0 : 1,
            }}
            className={`h-full min-h-0 flex-col overflow-hidden ${settling ? "motion-safe:transition-[opacity,filter] duration-200" : ""}`}
          >
            <div
              className="@container/sidebar-header flex h-13 shrink-0 items-center gap-1 pl-2 pr-4"
              data-tauri-drag-region=""
            >
              <SidebarWordmark />
              <SidebarToggle collapsed={false} />
              <div className="order-1 ml-auto flex shrink-0 items-center">
                <HeaderIndicators />
              </div>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              {sidebars.map(({ id, View, keepMounted }) => {
                const selected = id === sidebar?.id;
                return selected || keepMounted ? (
                  <div key={id} hidden={!selected} className={selected ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                    <View project={project} />
                  </div>
                ) : null;
              })}
              {!sidebar && <div className="flex-1" />}
            </div>
          </EdgeDrawer>
        </div>
      </div>
      <div hidden={overlay !== null && overlay !== "settings"} className="relative z-10 col-start-3 row-start-1 h-full">
        <ColumnResizer
          pointerMinPx={collapsedWidth}
          readWidth={readSidebarWidth}
          readBounds={readBounds}
          onPreviewWidth={(width) => {
            // 逐帧只修改这一行网格，避免根节点的主题订阅和继承变量全树失效。
            if (!shell.current || dragMaximum.current === null) return;
            shell.current.style.gridTemplateColumns = `${sidebarInset} ${width}px ${sidebarCollapsed ? 0 : 4}px minmax(0, 1fr)`;
            const distance = sidebarCollapsed ? width - collapsedWidth : LEFT_MIN_PX - width;
            const progress = Math.min(1, Math.max(0, distance / 112));
            const opacity = sidebarCollapsed ? progress : 1 - progress;
            if (drawer.current) {
              drawer.current.style.opacity = String(opacity);
              drawer.current.style.filter = opacity === 1 ? "" : `blur(${(1 - opacity) * 3}px)`;
            }
          }}
          onCommitWidth={(width) => {
            if (sidebarCollapsed || width <= LEFT_MIN_PX - pullThreshold) {
              if (!sidebarCollapsed || width >= collapsedWidth + pullThreshold)
                readWorkbenchUi(layout).toggleSidebarCollapsed();
              return;
            }
            width = Math.max(LEFT_MIN_PX, width);
            document.documentElement.style.setProperty(LEFT_WIDTH_VAR, `${width}px`);
            saveWidth?.(width);
          }}
          onDraggingChange={(active) => {
            dragMaximum.current = active ? readBounds().max : null;
            if (!active && shell.current) {
              if (window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches)
                shell.current.dataset.layoutMoving = "true";
              const closed = readWorkbenchUi(layout).sidebarCollapsed;
              if (drawer.current) {
                drawer.current.style.filter = "";
                drawer.current.style.opacity = closed ? "0" : "1";
              }
              shell.current.style.gridTemplateColumns = closed
                ? `${sidebarInset} ${collapsedWidth}px 0px minmax(0, 1fr)`
                : `${sidebarInset} ${sidebarWidth} 4px minmax(0, 1fr)`;
            }
            setResizing(active);
          }}
          cancelBehavior="revert"
          defaultWidthPx={LEFT_DEFAULT_PX}
          minPx={LEFT_MIN_PX}
          maxPx={sidebarMaximum}
          growDirection="end"
          label="调整左栏宽度"
        />
      </div>
      <main
        style={{ gridColumn: 4, gridRow: 1 }}
        className="flex min-h-0 min-w-0 flex-col [contain:inline-size]"
      >
        <ColumnResizeContext.Provider value={resizing}>{children}</ColumnResizeContext.Provider>
      </main>
    </div>
  );
}
