import { describeUnknownError } from "../../../../shared/errors.ts";
import {
  PanelLocationContext,
  type PanelLocation,
} from "../../../../shared/ui/panelLocation.ts";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { useRightPanelValue, readRightPanel, readWorkbenchUi, useWorkbenchLayout } from "../bindings/layoutView.ts";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { emptyPanel } from "../../layout/rightPanelStore.ts";
import { pathKey } from "../../../../shared/panelPaths.ts";
import { ScopedErrorBoundary } from "../../../../shared/ui/ErrorBoundary.tsx";
import { useWorkbenchPathOpener, useWorkbenchEntries } from "../bindings/react.ts";
import { NewTabPane } from "./NewTabPane.tsx";
import { PanelTabStrip } from "./PanelTabStrip.tsx";
import {
  RightPanelWidthHoldContext,
  createRightPanelWidthHold,
  RightPanelSlotContext,
  useRightPanelSlotSetter,
  type RightPanelSlotValue,
} from "./fullViewContext.ts";
import {
  CHAT_MIN_PX,
  DEFAULT_PANEL_RATIO,
  PANEL_MIN_PX,
  resolvePanelLayout,
} from "../panelLayout.ts";
import "./RightPanel.css";
import { useLayoutMotion } from "../../../../shared/ui/controls/useLayoutMotion.ts";
import { holdCodeWidth } from "./holdCodeWidth.ts";
import { ColumnResizer } from "../../../../shared/ui/controls/ColumnResizer.tsx";
import { EdgeDrawer } from "../../../../shared/ui/controls/EdgeDrawer.tsx";
import { ColumnResizeContext } from "../columnResizeContext.ts";

/** 内容区的子节点位置保持固定，右栏开关仅改变布局，不重挂聊天输入框。 */
export function PanelWorkspace({
  children,
  project,
  enabled,
  Lead,
}: {
  children: ReactNode;
  project: string | null;
  enabled: boolean;
  /** 标签上面的一行。 */
  Lead?: ComponentType;
}) {
  const workbenchLayout = useWorkbenchLayout();
  const resizingLeft = useContext(ColumnResizeContext);
  const ref = useRef<HTMLDivElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const scrimRef = useRef<HTMLButtonElement>(null);
  const focusBeforeScrim = useRef<HTMLElement | null>(null);
  const previewWidth = (next: number) => {
    const workspace = ref.current;
    if (workspace?.dataset.rightDragging === "true") {
      workspace.style.gridTemplateColumns = `minmax(0, 1fr) ${next}px`;
    }
  };
  // 左栏借用的空间只影响当前上限，窗口真正变宽或变窄时才重新按比例分配。
  const [{ available, basis }, setSize] = useState({ available: 1200, basis: 1200, viewport: 0 });
  const [drag, setDrag] = useState<{
    project: string;
    width: number;
  } | null>(null);
  const [widthHold] = useState(createRightPanelWidthHold);
  useLayoutEffect(() => {
    if (drag) return holdCodeWidth(asideRef.current);
    ref.current?.style.removeProperty("grid-template-columns");
  }, [drag]);
  // 完整视图 slot：右栏内容区根 div（tab 条下方）的 ref state（fullViewContext）。
  // setSlot 恒稳定，Provider 值只需随 slot 变化；ref 镜像会在渲染期读写
  // ref，被 react-hooks/refs 禁止。
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const slotValue = useMemo<RightPanelSlotValue>(
    () => ({ slot, setSlot }),
    [slot],
  );
  const panel = useRightPanelValue((state) =>
    project ? (state.projects[pathKey(project)] ?? emptyPanel) : emptyPanel,
  );
  const panelScope = useRightPanelValue((state) =>
    project ? state.scopes[pathKey(project)]?.visit : undefined,
  );
  // 模型 a 完整视图：surface=side-pane 时会话列隐藏、右栏 flex-1 占满
  // 内容区（对话收成浮窗输入条，由 ContentArea 外层渲染）——不用 fixed，
  // 侧栏与顶栏保持可见（ZCode 完整视图同款布局语义）
  const sidePaneFullScreen =
    panel.open && panel.fullView?.surface === "side-pane";
  const layout = resolvePanelLayout(available, panel.sizeRatio);
  const saveRatio = (target: string, ratio: number) => {
    setSize((size) => ({ ...size, basis: size.available }));
    readRightPanel(workbenchLayout).resize(target, ratio);
  };
  const preferred = resolvePanelLayout(basis, panel.sizeRatio).width;
  const fitted = layout.overlay ? layout.width : Math.min(preferred, layout.maximum);
  const width = drag?.project === project ? drag.width : fitted;
  // 后台窗口首次测量前也遵循 resolvePanelLayout 的宽度下限，避免窄窗把面板压到零宽。
  const dockLimit = `max(${PANEL_MIN_PX}px, 100% - ${CHAT_MIN_PX}px)`;
  const maxWidth = layout.maximum;
  // 拖动结束后再切布局，避免中途卸载捕获指针的分隔条而丢失宽度。
  const overlay = drag?.project === project ? false : layout.overlay;
  const open = enabled && project !== null && panel.open;
  const canSlide = enabled && !!project && !overlay && !drag && !sidePaneFullScreen;
  const [slide, setSlide] = useState({
    project,
    open,
    canSlide,
    animated: false,
    heldOpen: null as boolean | null,
  });
  if (slide.project !== project || slide.open !== open || slide.canSlide !== canSlide) {
    const holdWidth = slide.project === project && slide.canSlide && canSlide && slide.open !== open;
    const animated = holdWidth &&
      window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches === true;
    setSlide({
      project, open, canSlide, animated,
      heldOpen: holdWidth ? (slide.heldOpen ?? slide.open) : null,
    });
  }
  const sliding = slide.heldOpen !== null;
  useLayoutEffect(() => widthHold.publish(sliding), [sliding, widthHold]);
  const slideMotion = sliding && slide.animated;
  const finishSlide = useCallback(() => {
    setSlide((current) => current.heldOpen === null ? current : { ...current, heldOpen: null });
  }, []);
  // Allow the conversation to capture its anchor even when motion is disabled.
  // The width then commits within the same paint.
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Commit after the child measures the old layout, before paint.
    if (sliding && !slide.animated) finishSlide();
  }, [sliding, slide.animated, finishSlide]);
  useEffect(() => {
    if (!slideMotion) return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const timer = window.setTimeout(finishSlide, 260);
    motion?.addEventListener("change", finishSlide);
    return () => {
      window.clearTimeout(timer);
      motion?.removeEventListener("change", finishSlide);
    };
  }, [slideMotion, open, finishSlide]);
  const moving = useLayoutMotion(`${open}:${sidePaneFullScreen}`, {
    enabled: enabled && !!project && !drag,
    scope: project,
    duration: 400,
  });
  const reservesWidth = (slide.heldOpen ?? open) && !overlay;
  const reservedWidth = sidePaneFullScreen ? "100%" : reservesWidth ? `${preferred}px` : 0;
  const widthMotion = moving && !slide.animated;
  const visible = open || sliding || widthMotion;
  const scrim = open && overlay && !sidePaneFullScreen;
  const panelWidth = Math.min(width, Math.max(280, available - (overlay ? 12 : 0)));
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (scrim && active instanceof HTMLElement && active !== scrimRef.current) {
      focusBeforeScrim.current = active;
    }
    if (!scrim) focusBeforeScrim.current = null;
  }, [scrim]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (resizingLeft || !element || typeof ResizeObserver === "undefined") return;
    const apply = (width: number, height: number) => {
      if (document.hidden || width <= 0 || height <= 0) return;
      const viewport = window.innerWidth;
      setSize((prev) => prev.available === width && prev.viewport === viewport ? prev : {
        available: width,
        viewport,
        basis: prev.viewport === viewport ? prev.basis : width,
      });
    };
    const restore = () => {
      const { width, height } = element.getBoundingClientRect();
      apply(width, height);
    };
    const observer = new ResizeObserver(([entry]) => {
      if (entry) apply(entry.contentRect.width, entry.contentRect.height);
    });
    restore();
    observer.observe(element);
    document.addEventListener("visibilitychange", restore);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", restore);
    };
  }, [resizingLeft]);
  useEffect(() => {
    if (!open || !project) return;
    const close = (event: KeyboardEvent): void => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        readWorkbenchUi(workbenchLayout).overlay !== "settings"
      ) {
        const restore = document.activeElement === scrimRef.current ? focusBeforeScrim.current : null;
        readRightPanel(workbenchLayout).collapse(project);
        restore?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open, project, workbenchLayout]);
  return (
    <div
      ref={ref}
      data-layout-moving={moving || undefined}
      data-panel-slide={slideMotion ? (open ? "opening" : "closing") : undefined}
      data-panel-width-motion={widthMotion || undefined}
      data-panel-dragging={resizingLeft || !!drag}
      data-right-dragging={!!drag || undefined}
      data-panel-docked={(open && !overlay && !sidePaneFullScreen) || undefined}
      data-panel-full={sidePaneFullScreen || undefined}
      data-panel-frame={visible && !sidePaneFullScreen ? (overlay ? "overlay" : "docked") : undefined}
      className="relative flex h-full min-h-0 min-w-0"
    >
      <RightPanelSlotContext.Provider value={slotValue}>
        <div data-workbench-conversation className={`min-h-0 min-w-0 flex-1 ${sidePaneFullScreen ? "pointer-events-none" : ""}`}>
          <ColumnResizeContext.Provider value={resizingLeft || !!drag}>
            <RightPanelWidthHoldContext.Provider value={widthHold.subscribe}>
              {children}
            </RightPanelWidthHoldContext.Provider>
          </ColumnResizeContext.Provider>
        </div>
        <div
          aria-hidden="true"
          className="workbench-right-reservation shrink-0"
          style={{ width: reservedWidth, maxWidth: reservesWidth && !sidePaneFullScreen ? dockLimit : undefined }}
        />
        {project && (scrim || (moving && overlay)) && (
          <ActionButton
            ref={scrimRef}
            tone="ghost"
            aria-label="关闭右栏遮罩"
            inert={!scrim}
            className={`absolute inset-0 z-20 rounded-flat! bg-scrim! active:transform-none! ${scrim ? "opacity-100" : "pointer-events-none opacity-0"} ${moving ? "motion-safe:transition-opacity duration-200 ease-out starting:opacity-0" : ""}`}
            onClick={() => {
              const restore = focusBeforeScrim.current;
              readRightPanel(workbenchLayout).collapse(project);
              restore?.focus({ preventScroll: true });
            }}
          />
        )}
        {project && (
          <EdgeDrawer
            side="right"
            data-glass-layer="chrome"
            drawerRef={asideRef}
            open={open}
            visible={visible}
            sliding={slideMotion || (overlay && widthMotion)}
            aria-label="项目右侧工具栏"
            onSlideEnd={sliding ? finishSlide : undefined}
            className={`min-w-0 bg-base ${slideMotion ? "z-30" : overlay ? "z-30 shadow-floating" : ""}${
              widthMotion && !overlay ? " motion-safe:transition-[width] duration-200 ease-out" : ""
            }${widthMotion && !overlay && open ? " starting:w-0!" : ""}`}
            style={{
              width: sidePaneFullScreen ? "100%" : overlay ? `${panelWidth}px` : open || sliding ? `${preferred}px` : 0,
              maxWidth: overlay || sidePaneFullScreen ? undefined : dockLimit,
            }}
          >
            {open && !overlay && !sidePaneFullScreen && !sliding && (
              <ColumnResizer
                key={project}
                label="调整右栏宽度"
                placement="overlay"
                growDirection="start"
                minPx={PANEL_MIN_PX}
                maxPx={maxWidth}
                defaultWidthPx={resolvePanelLayout(available).width}
                paneRef={asideRef}
                readWidth={() => asideRef.current?.clientWidth || width}
                onPreviewWidth={previewWidth}
                onCommitWidth={(next) => saveRatio(project, next / available)}
                onReset={() => saveRatio(project, DEFAULT_PANEL_RATIO)}
                cancelBehavior="revert"
                onDraggingChange={(dragging) => {
                  if (dragging && ref.current)
                    ref.current.style.gridTemplateColumns = `minmax(0, 1fr) ${width}px`;
                  setDrag(dragging ? { project, width } : null);
                }}
              />
            )}
            <div className="workspace-panel-body flex min-h-0 w-full justify-end overflow-hidden border-l border-line">
              <div
                className="flex h-full min-w-0 shrink-0 flex-col"
                style={{ width: widthMotion && !open && !overlay ? panelWidth : "100%" }}
              >
                {Lead && <Lead />}
                <ScopedErrorBoundary scope="项目工具栏" resetKey={project}>
                  <ProjectPanel key={panelScope || pathKey(project)} project={project} visible={visible} />
                </ScopedErrorBoundary>
              </div>
            </div>
          </EdgeDrawer>
        )}
      </RightPanelSlotContext.Provider>
    </div>
  );
}

function TabLocation({
  project,
  id,
  children,
}: {
  project: string;
  id?: string;
  children: ReactNode;
}) {
  const layout = useWorkbenchLayout();
  const key = pathKey(project);
  const location = useMemo<PanelLocation | undefined>(() => {
    if (!id || !layout) return undefined;
    const scope = layout.panels.getState().scopes[key];
    const slot = (name: string, tab: string) =>
      "tab/" + JSON.stringify([tab, name]);
    return {
      read: (name, tab = id) =>
        layout.panels.getState().projects[key]?.toolViews?.[slot(name, tab)],
      save(name, value, tab = id) {
        const current = layout.panels.getState();
        current.setToolView(project, slot(name, tab), value, {
          scope: scope?.key ?? "",
          visit: scope?.visit,
          tab,
        });
      },
    };
  }, [layout, key, project, id]);
  return (
    <PanelLocationContext.Provider value={location}>
      {children}
    </PanelLocationContext.Provider>
  );
}

function ProjectPanel({
  project,
  visible,
}: {
  project: string;
  visible: boolean;
}) {
  const panel = useRightPanelValue(
    (state) => state.projects[pathKey(project)] ?? emptyPanel,
  );
  const setSlot = useRightPanelSlotSetter();
  const layout = useWorkbenchLayout();
  const openWorkbenchPath = useWorkbenchPathOpener();
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );
  const openPath = useCallback(
    (path: string, line?: number, anchor?: HTMLElement): void => {
      if (!openWorkbenchPath) return;
      const generation = ++request.current;
      const isCurrent = () => generation === request.current;
      void openWorkbenchPath(project, path, line, isCurrent, { anchor })
        .then((opened) => {
          if (opened && isCurrent()) setError(null);
        })
        .catch((cause: unknown) => {
          if (isCurrent()) setError(describeUnknownError(cause));
        });
    },
    [openWorkbenchPath, project],
  );
  const panels = useWorkbenchEntries("panels");
  const activeTab = panel.tabs.find((tab) => tab.id === panel.active);
  const panelState = panel;
  // 恢复历史布局时只加载前台页签，访问后才保留，关闭即释放。
  const [visited, setVisited] = useState<readonly string[]>([]);
  const retainedIds = visited.filter(id => panel.tabs.some(item => item.kind===id))
  if (
    visible &&
    panel.fullView?.surface !== "conversation" &&
    activeTab &&
    !retainedIds.includes(activeTab.kind)
  )
    retainedIds.push(activeTab.kind);
  if(retainedIds.length!==visited.length||retainedIds.some((id,i)=>id!==visited[i]))setVisited(retainedIds)
  const activeView = panels.find(({ id }) => id === activeTab?.kind);
  // 完整视图对话面：中央 SessionView 由 FullViewHost fixed 铺满 slot，
  // 右栏各 pane 一并失活（ZCode contentActiveTabId="" 失活语义的 desktop 等价）。
  const conversationFill =
    panel.open && panel.fullView?.surface === "conversation";
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PanelTabStrip project={project} visible={visible} />
      {error && (
        <p role="alert" className="break-words p-2 text-xs text-danger-ink">
          {error}
        </p>
      )}
      <div
        ref={setSlot}
        data-side-pane-content-slot=""
        data-pane-kind={activeView?.id ?? "start"}
        className="relative min-h-0 flex-1 overflow-hidden"
      >
        {!conversationFill && !activeView && (
          activeTab && activeTab.kind !== "new-tab" ? (
            <div className="flex flex-wrap items-center gap-2 p-3 text-ui-sm text-ink-soft">
              <span role="status">工具暂时不可用，已保留原标签。</span>
              <ActionButton
                tone="secondary"
                size="compact"
                onClick={() => readRightPanel(layout).activate(project, activeTab.id)}
              >
                重试
              </ActionButton>
              <ActionButton
                tone="ghost"
                size="compact"
                onClick={() => readRightPanel(layout).closeTab(project, activeTab.id)}
              >
                关闭
              </ActionButton>
            </div>
          ) : <NewTabPane project={project} />
        )}
        {panels.map((panel) => {
          const active =
            visible && !conversationFill && activeView === panel;
          // 页签存在期间保留视图，关闭时释放，不让后台插件误读其他页签的数据。
          const tab = active
            ? activeTab
            : panelState.tabs.find((item) => item.kind === panel.id);
          if (
            !active &&
            (!panel.keepMounted || !tab || !retainedIds.includes(panel.id))
          )
            return null;
          const key =
            panel.key?.({ project, tab }) ??
            (panel.keepMounted ? "" : (activeTab?.id ?? ""));
          return (
            <div
              key={`${panel.id}:${key}`}
              hidden={!active}
              className="absolute inset-0"
            >
              <TabLocation project={project} id={tab?.id}>
                <panel.View
                  project={project}
                  tab={tab}
                  visible={active}
                  openPath={openPath}
                />
              </TabLocation>
            </div>
          );
        })}
      </div>
    </div>
  );
}
