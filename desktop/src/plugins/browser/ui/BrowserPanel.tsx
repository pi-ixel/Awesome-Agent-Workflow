import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BrowserSpace } from "../../../contracts/browser/types.ts";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  FileIcon,
  GlobeIcon,
  MousePointer2Icon,
  PlusIcon,
  RefreshIcon,
  SquareIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import { fieldSurfaceClass, settingsInputClass } from "../../../shared/ui/inputStyles.ts";
import type { HostService } from "../../host/service.ts";
import type {
  BrowserDialog,
  BrowserDownload,
} from "../../../contracts/browser/types.ts";
import {
  browserAddressLabel,
  browserTabLabel,
  calculateBrowserBounds,
  changeBrowserPageZoom,
  normalizeBrowserAddressInput,
} from "../domain/model.ts";
import { isNativeOccludingLayer } from "../domain/occlusion.ts";
import { isUnloadedBrowserTab, useBrowserRestore } from "./useBrowserRestore.ts";
import type { BrowserSettingsSession } from "./settings.tsx";

export interface BrowserPanelProps {
  host: HostService["browser"];
  sessionId: string;
  workspaceId?: string;
  agentKey?: string;
  visible: boolean;
  requestId?: unknown;
  takeTarget?: (id: unknown, sessionId: string) => BrowserOpenTarget | undefined;
  onSettingsSession?: (state: BrowserSettingsSession | null) => void;
}

export type BrowserOpenTarget = { kind: "url" | "html"; path: string };

function isNativeLayerBehindViewport(
  layer: HTMLElement,
  viewport: HTMLElement,
  layerRect: DOMRect,
  viewportRect: DOMRect,
): boolean {
  if (typeof document.elementsFromPoint !== "function") return false;
  const x =
    (Math.max(layerRect.left, viewportRect.left) +
      Math.min(layerRect.right, viewportRect.right)) /
    2;
  const y =
    (Math.max(layerRect.top, viewportRect.top) +
      Math.min(layerRect.bottom, viewportRect.bottom)) /
    2;
  const stack = document.elementsFromPoint(x, y);
  const layerIndex = stack.findIndex(
    (element) => element === layer || layer.contains(element),
  );
  const viewportIndex = stack.findIndex(
    (element) => element === viewport || viewport.contains(element),
  );
  return layerIndex >= 0 && viewportIndex >= 0 && layerIndex > viewportIndex;
}

export function BrowserPanel(props: BrowserPanelProps) {
  return <BrowserPanelSession key={JSON.stringify([props.workspaceId, props.sessionId, props.agentKey])} {...props} />;
}

function BrowserPanelSession({
  host,
  sessionId,
  workspaceId = sessionId,
  agentKey,
  visible,
  requestId,
  takeTarget,
  onSettingsSession,
}: BrowserPanelProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState<BrowserSpace | null>(null);
  const [hasOpened, setHasOpened] = useState(visible);
  if (visible && !hasOpened) setHasOpened(true);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pageZooms, setPageZooms] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [cancelResult, setCancelResult] = useState<{
    tabId: string;
    ids: string[];
  } | null>(null);
  const [dialogs, setDialogs] = useState<BrowserDialog[]>([]);
  const [downloads, setDownloads] = useState<BrowserDownload[]>([]);
  const [showBlocked, setShowBlocked] = useState(false);
  const [openingPopup, setOpeningPopup] = useState(false);
  const blocked = space?.blockedPopups ?? [];
  const [dialogInput, setDialogInput] = useState("");
  const [evidenceUrl, setEvidenceUrl] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const activeTab =
    space?.tabs.find(
      (tab) => tab.tabId === activeTabId && tab.lifecycle !== "closed",
    ) ?? null;
  const agentActive = space?.agentActive ?? false;
  const userCanControl = !agentActive;
  const cancelledIds =
    cancelResult?.tabId === activeTabId ? cancelResult.ids : null;
  const pickingRef = useRef(false);
  const activeTabIdRef = useRef<string | null>(activeTabId);
  const pageKey = activeTab
    ? `${activeTab.tabId}:${activeTab.generation}`
    : null;
  const draftKey = pageKey ?? "";
  const draft = drafts[draftKey] ?? activeTab?.committedUrl ?? "";
  const addressLabel = browserAddressLabel(draft);
  const isFileAddress = /^file:\/\//i.test(draft);
  const isAddressSimplified = addressLabel !== draft;
  const isPageLoading = activeTab?.navigation?.isLoading === true && activeTab.lifecycle === "ready";
  const reloadLabel = isPageLoading ? "停止加载" : "刷新";
  const pageZoom = pageZooms[draftKey] ?? 1;
  const zoomPercent = Math.round(pageZoom * 100);
  const isZoomVisible = zoomPercent !== 100;
  const snapshotRevision = useRef(0);
  const previousPageRef = useRef({
    key: pageKey,
    tabId: activeTab?.tabId ?? null,
  });
  useEffect(() => {
    pickingRef.current = picking;
  }, [picking]);
  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);
  // Reset stale picking before the active tab can receive input.
  useLayoutEffect(() => {
    const previous = previousPageRef.current;
    const changed = previous.key !== pageKey;
    if (!changed && !agentActive) return;
    const tabId = changed ? previous.tabId : (activeTab?.tabId ?? null);
    if (pickingRef.current && tabId)
      void host.pickCancel(sessionId, tabId).catch(() => undefined);
    previousPageRef.current = { key: pageKey, tabId: activeTab?.tabId ?? null };
    pickingRef.current = false;
    setPicking(false);
  }, [activeTab?.tabId, agentActive, host, pageKey, sessionId]);
  useEffect(
    () => () => {
      const tabId = activeTabIdRef.current;
      if (pickingRef.current && tabId)
        void host.pickCancel(sessionId, tabId).catch(() => undefined);
    },
    [host, sessionId],
  );
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !pickingRef.current) return;
      const tabId = activeTabIdRef.current;
      if (!tabId) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void host
        .pickCancel(sessionId, tabId)
        .then(() => {
          pickingRef.current = false;
          setPicking(false);
        })
        .catch((cause) => setError(String(cause)));
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [host, sessionId]);

  const refresh = useCallback(async () => {
    const revision = ++snapshotRevision.current;
    const snapshot = await host.snapshot(sessionId);
    if (revision !== snapshotRevision.current) return;
    const liveTabs = snapshot.tabs.filter((tab) => tab.lifecycle !== "closed");
    setSpace(snapshot);
    setActiveTabId((id) =>
      isUnloadedBrowserTab(id) || liveTabs.some((tab) => tab.tabId === id)
        ? id
        : (liveTabs.find((tab) => tab.tabId === snapshot.activeTabId)?.tabId ??
          liveTabs[0]?.tabId ??
          null),
    );
  }, [host, sessionId]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .dialogSnapshot(sessionId)
      .then((items) => {
        if (active) setDialogs(items);
      })
      .catch((cause) => setError(String(cause)));
    void host
      .onDialog((event) => {
        if (!active) return;
        const dialog = "dialog" in event ? event.dialog : event;
        if (dialog.sessionId !== sessionId) return;
        if ("cancelApplied" in event && !event.cancelApplied)
          setError("对话框超时取消未能确认，请检查页面实际状态");
        setDialogs((current) =>
          dialog.status === "pending"
            ? [
                ...current.filter((item) => item.dialogId !== dialog.dialogId),
                dialog,
              ]
            : current.filter((item) => item.dialogId !== dialog.dialogId),
        );
        if (dialog.status === "pending")
          setDialogInput(dialog.defaultValue ?? "");
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [host, sessionId]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .downloadSnapshot(sessionId)
      .then((items) => {
        if (active) setDownloads(items);
      })
      .catch((cause) => setError(String(cause)));
    void host
      .onDownload((download) => {
        if (!active || download.sessionId !== sessionId) return;
        setDownloads((current) => [
          ...current.filter((item) => item.downloadId !== download.downloadId),
          download,
        ]);
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [host, sessionId]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .onPickCancel((event) => {
        if (!active || event.sessionId !== sessionId) return;
        pickingRef.current = false;
        setPicking(false);
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [host, sessionId]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .onActivity((snapshot) => {
        if (!active || snapshot.sessionId !== sessionId) return;
        ++snapshotRevision.current;
        setSpace((current) => ({
          ...snapshot,
          blockedPopups: snapshot.blockedPopups ?? current?.blockedPopups,
        }));
        setCancelResult(null);
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [host, sessionId]);

  const bounds = useCallback(() => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0)
      return { x: 0, y: 0, width: 640, height: 480 };
    return calculateBrowserBounds(rect, window.devicePixelRatio || 1);
  }, []);

  async function openBlocked(popupId: string) {
    if (openingPopup || !host.openBlockedPopup) return;
    setOpeningPopup(true);
    try {
      const tab = await host.openBlockedPopup(sessionId, popupId);
      setActiveTabId(tab.tabId);
      setError(null);
    } catch (cause) {
      setError(String(cause));
    } finally {
      await refresh().catch((cause) => setError(String(cause)));
      setOpeningPopup(false);
    }
  }

  const createTab = useCallback(
    async (path = "about:blank", kind: BrowserOpenTarget["kind"] = "url", activate = true) => {
      try {
        const tab =
          kind === "html"
            ? await host.openHtmlPreview(sessionId, path, bounds())
            : await host.createTab(sessionId, path, bounds());
        setSpace((current) =>
          current
            ? {
                ...current,
                tabs: current.tabs.some((item) => item.tabId === tab.tabId)
                  ? current.tabs.map((item) =>
                      item.tabId === tab.tabId ? tab : item,
                    )
                  : [...current.tabs, tab],
              }
            : current,
        );
        if (activate) setActiveTabId(tab.tabId);
        setError(null);
        return tab;
      } catch (cause) {
        setError(String(cause));
      }
    },
    [bounds, host, sessionId],
  );
  const createRestoredTab = useCallback((url: string) => createTab(url, "url", false), [createTab]);
  const restore = useBrowserRestore({
    host, workspaceId, sessionId, agentKey, space, activeTabId, setActiveTabId,
    createTab: createRestoredTab, canLoad: visible && userCanControl,
  });
  const {
    enabled: restoreEnabled,
    isSaving: isRestoreSaving,
    toggle: toggleRestore,
    flush: flushRestore,
  } = restore;
  const hasReadyTab =
    space?.tabs.some((tab) => tab.lifecycle === "ready") ?? false;
  const isSettingsScopeReady =
    space?.sessionId === sessionId && space.workspaceId === workspaceId;
  useEffect(() => {
    onSettingsSession?.(
      isSettingsScopeReady
        ? {
            activeTab,
            hasReadyTab,
            refresh,
            restore: {
              enabled: restoreEnabled,
              isSaving: isRestoreSaving,
              toggle: toggleRestore,
              flush: flushRestore,
            },
          }
        : null,
    );
  }, [
    activeTab,
    hasReadyTab,
    isRestoreSaving,
    isSettingsScopeReady,
    onSettingsSession,
    refresh,
    restoreEnabled,
    toggleRestore,
    flushRestore,
  ]);
  useEffect(() => () => onSettingsSession?.(null), [onSettingsSession]);
  useEffect(() => {
    if (!visible || !space || !requestId || !restore.initialized) return;
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      const target = takeTarget?.(requestId, sessionId);
      if (!target) return;
      if (!userCanControl) {
        setError("Agent 正在操作，接管浏览器后可重新打开链接");
        return;
      }
      void createTab(target.path, target.kind);
    });
    return () => {
      current = false;
    };
  }, [
    visible,
    space,
    requestId,
    takeTarget,
    sessionId,
    createTab,
    userCanControl,
    restore.initialized,
  ]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .onPage((event) => {
        if (!active || event.sessionId !== sessionId) return;
        if (event.event === "LocalPreviewNavigationBlocked") {
          setError("本地预览只能通过网页链接新开标签，表单提交或其他跳转未发送。");
          return;
        }
        if (
          event.event === "Started" &&
          previousPageRef.current.key === `${event.tabId}:${event.tabGeneration}`
        ) {
          pickingRef.current = false;
          setPicking(false);
        }
        void refresh().catch((cause) => setError(String(cause)));
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [host, refresh, sessionId]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .onZoom((event) => {
        if (!active || event.sessionId !== sessionId) return;
        const key = `${event.tabId}:${event.tabGeneration}`;
        setPageZooms((current) =>
          current[key] === event.zoom
            ? current
            : { ...current, [key]: event.zoom },
        );
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [host, sessionId]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .onPopup((popup) => {
        if (active && popup.sessionId === sessionId) void createTab(popup.url);
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [createTab, host, sessionId]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .onSelect(({ sessionId: owner, tabId }) => {
        if (!active || owner !== sessionId) return;
        setActiveTabId(tabId);
        void refresh().catch((cause) => setError(String(cause)));
      })
      .then((release) => {
        unsubscribe = release;
        if (!active) release();
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [host, refresh, sessionId]);

  useEffect(() => {
    if (!hasOpened) return;
    let active = true;
    const open = async () => {
      try {
        const created = await host.createSpace("main", workspaceId, sessionId);
        if (active && created) {
          setSpace(created);
          setActiveTabId(
            (current) =>
              current ??
              created.tabs.find(
                (tab) =>
                  tab.tabId === created.activeTabId &&
                  tab.lifecycle !== "closed",
              )?.tabId ??
              created.tabs.find((tab) => tab.lifecycle !== "closed")?.tabId ??
              null,
          );
        }
      } catch (cause) {
        if (!String(cause).includes("SESSION_EXISTS")) {
          if (active) setError(String(cause));
          return;
        }
        if (active) await refresh();
      }
    };
    void open();
    return () => {
      active = false;
    };
  }, [hasOpened, host, refresh, sessionId, workspaceId]);

  const nativeTabId = activeTab?.tabId;
  const [nativeOccluded, setNativeOccluded] = useState(false);
  const [occlusionFrame, setOcclusionFrame] = useState<{
    readonly tabId: string;
    readonly url: string | null;
    readonly hidden: boolean;
  } | null>(null);
  const activeOcclusionFrame =
    nativeOccluded &&
    visible &&
    nativeTabId &&
    occlusionFrame?.tabId === nativeTabId
      ? occlusionFrame
      : null;
  const canCapturePreview = typeof host.capturePreview === "function";
  const shouldHideNativeForOcclusion =
    nativeOccluded &&
    (!canCapturePreview || Boolean(activeOcclusionFrame?.hidden));
  const occlusionSnapshotUrl = activeOcclusionFrame?.url ?? null;
  useEffect(() => {
    // 被设置窗口等完全挡住时暂停原生定位，重新显示前先同步最终矩形。
    if (!nativeTabId || !visible || nativeOccluded) return;
    const element = viewportRef.current;
    if (!element) return;
    const drawer = element.closest("[data-edge-drawer]");
    let frame: number | null = null;
    let isMoving = false;
    let isSending = false;
    let isDisposed = false;
    let lastBounds: ReturnType<typeof bounds> | undefined;
    const schedule = () => {
      if (!isDisposed && frame === null)
        frame = window.requestAnimationFrame(synchronize);
    };
    const synchronize = () => {
      frame = null;
      if (isSending) return;
      if (isMoving || document.documentElement.hasAttribute("data-glass-moving")) schedule();
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const next = calculateBrowserBounds(rect, window.devicePixelRatio || 1);
      if (
        lastBounds?.x === next.x &&
        lastBounds.y === next.y &&
        lastBounds.width === next.width &&
        lastBounds.height === next.height
      ) return;
      lastBounds = next;
      isSending = true;
      void host
        .setBounds(sessionId, nativeTabId, next)
        .catch((cause) => {
          if (!isDisposed) setError(String(cause));
        })
        .finally(() => {
          isSending = false;
          schedule();
        });
    };
    const observeMotion = (event: Event) => {
      if (
        event.target !== drawer ||
        !("propertyName" in event) ||
        typeof event.propertyName !== "string" ||
        !["translate", "transform"].includes(event.propertyName)
      ) return;
      isMoving = event.type === "transitionrun";
      schedule();
    };
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(element);
    // 玻璃平移只改坐标，不触发 ResizeObserver 或抽屉的 CSS 过渡事件。
    const motion = new MutationObserver(schedule);
    motion.observe(document.documentElement, { attributeFilter: ["data-glass-moving"] });
    drawer?.addEventListener("transitionrun", observeMotion);
    drawer?.addEventListener("transitionend", observeMotion);
    drawer?.addEventListener("transitioncancel", observeMotion);
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    synchronize();
    return () => {
      isDisposed = true;
      if (frame !== null) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      motion.disconnect();
      drawer?.removeEventListener("transitionrun", observeMotion);
      drawer?.removeEventListener("transitionend", observeMotion);
      drawer?.removeEventListener("transitioncancel", observeMotion);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
    };
  }, [host, nativeTabId, sessionId, visible, nativeOccluded]);
  useEffect(() => {
    if (!nativeTabId || !visible || !host.onNativePointer) return;
    let stopped = false;
    const subscription = host.onNativePointer((event) => {
      if (!stopped && event.sessionId === sessionId && event.tabId === nativeTabId)
        document.dispatchEvent(new Event("aaw:embedded-browser-pointer"));
    });
    void subscription.catch((cause) => { if (!stopped) setError(String(cause)); });
    return () => {
      stopped = true;
      void subscription.then((unlisten) => unlisten(), () => {});
    };
  }, [host, nativeTabId, sessionId, visible]);
  useEffect(() => {
    if (!nativeTabId || !visible) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame: number | null = null;
    let disposed = false;
    let sending = false;
    let lastRegions: string | null = null;
    const evaluate = () => {
      frame = null;
      if (sending) return;
      const viewportRect = viewport.getBoundingClientRect();
      const floating = document.querySelector<HTMLElement>('[data-side-pane-full-view-host="floating"]');
      const hasFloating = Boolean(floating && floating.getBoundingClientRect().width > 0);
      // 只要宿主支持精准窗口区域裁剪（SetWindowRgn），所有非模态浮层（模型菜单、上下文菜单、浮窗等）
      // 都只挖空相交矩形，不再整块隐藏原生 WebView 造成白屏。
      const canClip = host.setOcclusion !== undefined;
      const regions: ReturnType<typeof bounds>[] = [];
      const candidates = document.querySelectorAll<HTMLElement>(
        '[aria-modal="true"], .fixed, .absolute, [style*="position: fixed"], [style*="position:fixed"]',
      );
      let occluded = false;
      for (const element of candidates) {
        if (
          element === viewport ||
          viewport.contains(element) ||
          element.contains(viewport) ||
          // 浮窗内部按整个外壳裁剪。由 portal 渲染的菜单保留独立的覆盖区。
          (hasFloating && floating !== element && floating?.contains(element))
        )
          continue;
        const style = getComputedStyle(element);
        const layerVisible =
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) > 0;
        if (!layerVisible) continue;
        if (element.getAttribute("aria-modal") === "true") {
          occluded = true;
          regions.length = 0;
          break;
        }
        const rect = element.getBoundingClientRect();
        const overlaps = isNativeOccludingLayer(
          {
            position: style.position,
            zIndex: Number.parseInt(style.zIndex, 10) || 0,
            visible: rect.width > 0 && rect.height > 0,
            withinViewport: false,
            containsViewport: false,
            rect,
          },
          viewportRect,
        );
        if (
          !overlaps ||
          isNativeLayerBehindViewport(element, viewport, rect, viewportRect)
        )
          continue;
        if (!canClip) {
          occluded = true;
          break;
        }
        const dpr = window.devicePixelRatio || 1;
        const x = Math.max(0, Math.floor((rect.left - viewportRect.left) * dpr));
        const y = Math.max(0, Math.floor((rect.top - viewportRect.top) * dpr));
        const width =
          Math.ceil((Math.min(rect.right, viewportRect.right) - viewportRect.left) * dpr) - x;
        const height =
          Math.ceil((Math.min(rect.bottom, viewportRect.bottom) - viewportRect.top) * dpr) - y;
        if (width > 0 && height > 0) {
          if (regions.length >= 32) {
            occluded = true;
            regions.length = 0;
            break;
          }
          regions.push({ x, y, width, height });
        }
      }
      setNativeOccluded(occluded);
      if (!occluded) setOcclusionFrame(null);
      const next = JSON.stringify(regions);
      if (host.setOcclusion && next !== lastRegions) {
        lastRegions = next;
        sending = true;
        void host.setOcclusion(sessionId, nativeTabId, regions).catch((cause) => {
          if (!disposed) setError(String(cause));
        }).finally(() => {
          sending = false;
          schedule();
        });
      } else if (
        hasFloating &&
        floating?.getAnimations?.().some((animation) => animation.playState === "running")
      ) {
        // 避让范围随浮窗的高度变化逐帧更新。
        schedule();
      }
    };
    const schedule = () => {
      if (!disposed && frame === null) frame = requestAnimationFrame(evaluate);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "class",
        "style",
        "hidden",
        "aria-modal",
        "aria-hidden",
        "data-side-pane-full-view-host",
      ],
    });
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    document.addEventListener("transitionend", schedule, true);
    document.addEventListener("animationend", schedule, true);
    schedule();
    return () => {
      disposed = true;
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      document.removeEventListener("transitionend", schedule, true);
      document.removeEventListener("animationend", schedule, true);
    };
  }, [host, nativeTabId, sessionId, visible]);

  useEffect(() => {
    if (!nativeOccluded || !visible || !nativeTabId || !host.capturePreview) {
      return;
    }
    let cancelled = false;
    let timeoutId: number | null = null;
    let frameId: number | null = null;
    const timeout = new Promise<null>((resolve) => {
      timeoutId = window.setTimeout(() => resolve(null), 300);
    });
    void Promise.race([
      host.capturePreview(sessionId, nativeTabId).catch(() => null),
      timeout,
    ]).then((url) => {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (cancelled) return;
      if (url) {
        setOcclusionFrame({ tabId: nativeTabId, url, hidden: false });
        // 等浏览器把截图帧提交到屏幕后再隐藏原生 WebView，避免切出瞬间闪白。
        frameId = window.requestAnimationFrame(() => {
          frameId = null;
          if (!cancelled) {
            setOcclusionFrame({ tabId: nativeTabId, url, hidden: true });
          }
        });
        return;
      }
      setOcclusionFrame({ tabId: nativeTabId, url: null, hidden: true });
    });
    return () => {
      cancelled = true;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, [host, nativeOccluded, nativeTabId, sessionId, visible]);

  useEffect(() => {
    if (!nativeTabId) return;
    const tabId = nativeTabId;
    const isGone = (cause: unknown) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      return message === "TAB_NOT_FOUND" || message === "SESSION_NOT_FOUND";
    };
    void host
      .setVisible(sessionId, tabId, visible && !shouldHideNativeForOcclusion)
      .catch((cause) => {
        if (!isGone(cause)) setError(String(cause));
      });
  }, [host, nativeTabId, sessionId, shouldHideNativeForOcclusion, visible]);

  useEffect(() => {
    if (!nativeTabId) return;
    const tabId = nativeTabId;
    const isGone = (cause: unknown) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      return message === "TAB_NOT_FOUND" || message === "SESSION_NOT_FOUND";
    };
    return () => {
      void host.setVisible(sessionId, tabId, false).catch((cause) => {
        // 关闭活动标签或会话后的 cleanup 会晚于 WebView 销毁；隐藏已关闭标签是幂等成功。
        if (!isGone(cause)) setError(String(cause));
      });
    };
  }, [host, nativeTabId, sessionId]);

  const navigate = async () => {
    if (!userCanControl) {
      setError("CONTROL_NOT_GRANTED：Agent 正在操作，可点击页面中的“我来接管”");
      return;
    }
    const localAvailable = host.isLocalHtmlAvailable();
    const target = normalizeBrowserAddressInput(draft, localAvailable);
    if (target.error || !target.url) {
      setError(
        target.error === "NAVIGATION_DENIED"
          ? "该协议不允许在 AAW 中打开"
          : localAvailable
            ? "请输入有效的网址或本机 HTML 地址"
            : "请输入有效的网址",
      );
      return;
    }
    const opensWebFromLocal =
      activeTab?.committedUrl?.startsWith("file:") && /^https?:/i.test(target.url);
    try {
      if (/^file:/i.test(target.url)) {
        if (!(await createTab(target.url, "html"))) return;
      } else if (activeTab && !opensWebFromLocal) {
        await host.navigate(sessionId, activeTab.tabId, target.url);
        await refresh();
      } else {
        if (!(await createTab(target.url))) return;
      }
      setDrafts((current) => {
        if (current[draftKey] !== draft) return current;
        const next = { ...current };
        delete next[draftKey];
        return next;
      });
      setError(null);
    } catch (cause) {
      setError(String(cause));
    }
  };

  const changeZoom = (direction: "in" | "out" | "reset") => {
    const next = changeBrowserPageZoom(pageZoom, direction);
    if (activeTab)
      void host
        .setZoom(sessionId, activeTab.tabId, next)
        .catch((cause) => setError(String(cause)));
  };

  const saveEvidence = async () => {
    if (!activeTab) return;
    try {
      const evidence = await host.screenshot(sessionId, activeTab.tabId);
      const bytes = await host.readEvidence(sessionId, evidence.artifactId);
      if (evidenceUrl) URL.revokeObjectURL(evidenceUrl);
      setEvidenceUrl(
        URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: "image/png" }),
        ),
      );
      setError(null);
    } catch (cause) {
      setError(String(cause));
    }
  };

  useEffect(
    () => () => {
      if (evidenceUrl) URL.revokeObjectURL(evidenceUrl);
    },
    [evidenceUrl],
  );

  return (
    <section
      aria-label="内嵌浏览器"
      data-testid="browser-panel"
      className="browser-panel @container/browser relative flex h-full min-h-0 min-w-0 flex-col bg-base text-ink"
      onKeyDown={(event) => {
        if (!event.ctrlKey) return;
        if (event.key === "0") changeZoom("reset");
        if (event.key === "+" || event.key === "=") changeZoom("in");
        if (event.key === "-") changeZoom("out");
      }}
    >
      {/* 窄栏的横向滚动留在工具条内，避免键盘聚焦时挤动右栏。 */}
      <div className="browser-toolbar flex min-h-10 min-w-0 flex-nowrap items-center gap-0.5 overflow-x-auto overscroll-x-contain border-b border-line px-1">
        <IconButton
          type="button"
          aria-label="后退"
          data-hint={
            userCanControl ? "后退" : "Agent 正在操作，点击“我来接管”后可操作"
          }
          disabled={!userCanControl || !activeTab?.navigation?.canGoBack}
          className="rounded-control shrink-0 p-1 hover:bg-hover disabled:opacity-40"
          onClick={() => {
            if (!userCanControl || !activeTab) return;
            void host
              .back(sessionId, activeTab.tabId)
              .then(refresh)
              .catch((cause) => setError(String(cause)));
          }}
        >
          <ArrowLeftIcon className="ui-icon-16" />
        </IconButton>
        <IconButton
          type="button"
          aria-label="前进"
          data-hint={
            userCanControl ? "前进" : "Agent 正在操作，点击“我来接管”后可操作"
          }
          disabled={!userCanControl || !activeTab?.navigation?.canGoForward}
          className="rounded-control shrink-0 p-1 hover:bg-hover disabled:opacity-40"
          onClick={() => {
            if (!userCanControl || !activeTab) return;
            void host
              .forward(sessionId, activeTab.tabId)
              .then(refresh)
              .catch((cause) => setError(String(cause)));
          }}
        >
          <ArrowRightIcon className="ui-icon-16" />
        </IconButton>
        <IconButton
          type="button"
          aria-label={reloadLabel}
          data-hint={
            userCanControl ? reloadLabel : "Agent 正在操作，点击“我来接管”后可操作"
          }
          disabled={!userCanControl || !activeTab}
          className="rounded-control shrink-0 p-1 hover:bg-hover disabled:opacity-40"
          onClick={() => {
            if (!userCanControl || !activeTab) return;
            const action = isPageLoading
              ? host.stop(sessionId, activeTab.tabId).then(refresh)
              : host.reload(sessionId, activeTab.tabId);
            void action.catch((cause) => setError(String(cause)));
          }}
        >
          {isPageLoading ? (
            <SquareIcon className="ui-icon-16" />
          ) : (
            <RefreshIcon className="ui-icon-16" />
          )}
        </IconButton>
        <form
          className="relative min-w-16 flex-1"
          onSubmit={(event) => {
            event.preventDefault();
            void navigate();
          }}
        >
          <input
            aria-label="地址栏"
            value={draft}
            disabled={!userCanControl}
            onChange={(event) => {
              const value = event.target.value;
              setDrafts((current) => ({ ...current, [draftKey]: value }));
            }}
            placeholder={userCanControl ? "输入网址" : "Agent 正在操作"}
            className={`${fieldSurfaceClass} peer min-h-7 w-full rounded-pill! text-xs ${isZoomVisible ? "pr-12" : "pr-3"} ${isFileAddress ? "pl-6 @min-[480px]/browser:pl-13" : "pl-3"} ${isAddressSimplified ? "[&:not(:focus)]:text-transparent" : ""}`}
          />
          {isFileAddress && (
            <span
              role="img"
              aria-label="本地文件"
              className="pointer-events-none absolute inset-y-0 left-2 flex items-center gap-1 text-xs text-ink-muted"
            >
              <FileIcon aria-hidden="true" className="ui-icon-12 shrink-0" />
              <span className="hidden @min-[480px]/browser:inline">文件</span>
            </span>
          )}
          {isAddressSimplified && (
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute inset-y-0 flex items-center text-xs peer-focus:hidden peer-disabled:opacity-50 ${isZoomVisible ? "right-12" : "right-3"} ${isFileAddress ? "left-6 @min-[480px]/browser:left-13" : "left-3"}`}
            >
              <span className="truncate">{addressLabel}</span>
            </span>
          )}
          {isZoomVisible && (
            <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-2xs tabular-nums text-ink-muted">
              {zoomPercent}%
            </span>
          )}
        </form>
        {blocked.length > 0 && (
          <ActionButton
            tone="secondary"
            size="compact"
            aria-expanded={showBlocked}
            aria-label={`已拦截 ${blocked.length} 个弹窗`}
            onClick={() => setShowBlocked(!showBlocked)}
          >
            已拦截 {blocked.length}
          </ActionButton>
        )}
        {space?.agentHandoff && (
          <ActionButton
            tone="secondary"
            size="compact"
            onClick={() => {
              void host
                .resumeAgent(sessionId, space.generation)
                .then(setSpace)
                .catch((cause) => setError(String(cause)));
            }}
          >
            交还给 Agent
          </ActionButton>
        )}
        <IconButton
          type="button"
          aria-label={picking ? "取消拾取" : "拾取元素"}
          aria-pressed={picking}
          data-hint={
            !userCanControl
              ? "Agent 正在操作，点击“我来接管”后可拾取"
              : picking
                ? "取消拾取（Esc 同效）"
                : "拾取元素"
          }
          disabled={!userCanControl || !activeTab}
          className={`rounded-control shrink-0 p-1 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40 ${picking ? "bg-selected text-brand" : ""}`}
          onClick={() => {
            if (!userCanControl || !activeTab) return;
            if (picking) {
              void host
                .pickCancel(sessionId, activeTab.tabId)
                .then(() => {
                  pickingRef.current = false;
                  setPicking(false);
                })
                .catch((cause) => setError(String(cause)));
            } else {
              void host
                .pickStart(sessionId, activeTab.tabId)
                .then(() => {
                  pickingRef.current = true;
                  setPicking(true);
                })
                .catch((cause) => setError(String(cause)));
            }
          }}
        >
          <MousePointer2Icon className="ui-icon-16" />
        </IconButton>
        <IconButton
          type="button"
          aria-label="保存证据"
          data-hint="保存证据"
          disabled={!activeTab}
          className="rounded-control shrink-0 p-1 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
          onClick={() => void saveEvidence()}
        >
          <CameraIcon className="ui-icon-16" />
        </IconButton>
        <IconButton
          type="button"
          aria-label="停止 Agent 浏览器操作"
          data-hint="停止 Agent 浏览器操作"
          disabled={!activeTab}
          className="rounded-control shrink-0 p-1 text-danger-ink transition-colors hover:bg-hover disabled:opacity-40"
          onClick={() =>
            void host
              .cancelRequests(sessionId)
              .then((ids) => {
                if (activeTab) setCancelResult({ tabId: activeTab.tabId, ids });
                setError(null);
              })
              .catch((cause) => setError(String(cause)))
          }
        >
          <SquareIcon className="ui-icon-16" />
        </IconButton>
        <IconButton
          type="button"
          aria-label="新建标签页"
          data-hint={
            userCanControl
              ? "新建标签页"
              : "Agent 正在操作，点击“我来接管”后可新建"
          }
          disabled={!userCanControl}
          className="rounded-control shrink-0 p-1 hover:bg-hover disabled:opacity-40"
          onClick={() => void createTab()}
        >
          <PlusIcon className="ui-icon-16" />
        </IconButton>
      </div>
      {showBlocked && blocked.length > 0 && (
        <div className="max-h-32 shrink-0 overflow-y-auto border-b border-line px-2 text-xs">
          {blocked.map((item) => (
            <div key={item.popupId} className="flex items-center gap-2 py-1">
              <div className="min-w-0 flex-1">
                <div className="truncate">{item.target}</div>
                <div className="text-ink-muted">
                  {item.sourceTabId} ·{" "}
                  {new Date(item.timestampMs).toLocaleTimeString()} ·{" "}
                  {popupReason(item.reason)}
                </div>
              </div>
              {item.canOpen && host.openBlockedPopup && (
                <ActionButton
                  size="compact"
                  tone="secondary"
                  disabled={openingPopup}
                  onClick={() => void openBlocked(item.popupId)}
                >
                  {agentActive ? "接管并打开" : "打开一次"}
                </ActionButton>
              )}
            </div>
          ))}
        </div>
      )}
      {restore.tabs.length > 0 && (
        <div className="browser-tabs flex min-h-8 items-center gap-1 overflow-x-auto border-b border-line px-2">
          {restore.tabs.map(({ id, url, native: tab }) => {
              const label = browserTabLabel(tab?.title, url);
              const FallbackIcon = url?.startsWith("file:")
                ? FileIcon
                : GlobeIcon;
              return (
                <div
                  key={id}
                  className={`flex min-w-24 max-w-48 items-center gap-1 rounded-control pr-1 text-xs ${id === activeTabId ? "bg-tab-selected" : "hover:bg-hover"}`}
                >
                  <NavigationRow
                    layout="compound"
                    type="button"
                    aria-current={id === activeTabId ? "page" : undefined}
                    data-hint={label}
                    className="min-w-0 items-center gap-1.5 px-2 py-1"
                    onClick={() => restore.activate(id)}
                  >
                    {tab?.favicon?.startsWith("data:image/png;base64,") ? (
                      <img
                        src={tab.favicon}
                        alt=""
                        className="ui-icon-14 shrink-0 object-contain"
                        draggable={false}
                      />
                    ) : (
                      <FallbackIcon
                        aria-hidden="true"
                        className="ui-icon-14 shrink-0 text-ink-muted"
                      />
                    )}
                    <span className="truncate">{label}</span>
                  </NavigationRow>
                  <IconButton
                    aria-label={`关闭标签 ${id}`}
                    disabled={!userCanControl}
                    className="rounded-control p-1 text-ink-mute hover:bg-hover"
                    onClick={() => {
                      if (!tab) {
                        restore.closeUnloaded(id);
                        return;
                      }
                      void host
                        .closeTab(sessionId, tab.tabId)
                        .then(refresh)
                        .catch((cause) => setError(String(cause)));
                    }}
                  >
                    <XIcon className="ui-icon-12" />
                  </IconButton>
                </div>
              );
            })}
        </div>
      )}
      {restore.error && <p role="status" className="px-2 py-1 text-ui-sm text-warn-ink">{restore.error}</p>}
      {error && (
        <p
          role="alert"
          className="border-b border-line px-3 py-1 text-xs text-danger-ink"
        >
          {error}
        </p>
      )}
      {cancelledIds !== null && (
        <p
          role="status"
          className="border-b border-line px-3 py-1 text-xs text-ink-muted"
        >
          {cancelledIds.length > 0
            ? `已停止 ${cancelledIds.length} 个 Agent 动作`
            : "当前没有执行中的 Agent 动作"}
        </p>
      )}
      <div
        ref={viewportRef}
        data-browser-viewport={sessionId}
        data-browser-empty={!activeTab || undefined}
        className="relative min-h-0 flex-1 bg-base"
        onWheel={(event) => {
          if (!event.ctrlKey) return;
          event.preventDefault();
          changeZoom(event.deltaY < 0 ? "in" : "out");
        }}
      >
        {activeTab?.lifecycle === "crashed" && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-base text-sm text-ink">
            <span role="alert">页面进程已退出，标签和最后地址仍保留。</span>
            <ActionButton tone="secondary" size="compact"
              type="button"
              disabled={!userCanControl}
              onClick={() => {
                if (!userCanControl) return;
                void host
                  .recoverTab(sessionId, activeTab.tabId, bounds())
                  .then(refresh)
                  .catch((cause) => setError(String(cause)));
              }}
            >
              恢复页面
            </ActionButton>
          </div>
        )}
        {activeTab && activeTab.lifecycle !== "crashed" && nativeOccluded && (
          <div
            data-browser-occluded="true"
            data-browser-occluded-snapshot={
              occlusionSnapshotUrl ? "true" : undefined
            }
            className="absolute inset-0 overflow-hidden bg-base"
          >
            {occlusionSnapshotUrl && (
              <img
                src={occlusionSnapshotUrl}
                alt=""
                draggable={false}
                className="pointer-events-none h-full w-full select-none object-fill"
              />
            )}
          </div>
        )}
        {!activeTab && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-ink-muted">
            <span className="browser-empty-icon hidden" aria-hidden="true"><GlobeIcon className="ui-icon-24" /></span>
            输入地址或新建标签页开始浏览
          </div>
        )}
      </div>
      {picking && (
        <div role="status" className="px-3 py-2 text-xs text-brand">
          正在拾取：移动鼠标框选元素，单击加入会话，Esc 取消
        </div>
      )}
      {evidenceUrl && (
        <div data-glass-layer="floating" className="right-4 top-20 z-20 max-w-[80%] rounded-popover border border-line bg-base p-2 shadow-floating">
          <div className="mb-2 flex justify-end gap-2">
            <ActionButton tone="ghost" size="compact"
              type="button"
              onClick={() => setEvidenceUrl(null)}
            >
              关闭
            </ActionButton>
          </div>
          <img
            aria-label="浏览器截图证据"
            src={evidenceUrl}
            className="max-h-96 max-w-full object-contain"
          />
        </div>
      )}
      {downloads.length > 0 && (
        <section
          aria-label="下载列表"
          data-glass-layer="floating"
          className="inset-x-4 top-20 z-20 rounded-popover border border-line bg-base p-3 text-xs shadow-floating"
        >
          <h2 className="font-medium">下载</h2>
          <div className="mt-2 max-h-40 space-y-2 overflow-auto">
            {downloads.map((download) => (
              <div
                key={download.downloadId}
                className="flex items-center gap-2"
              >
                <span className="min-w-0 flex-1 truncate">
                  {download.fileName} · {download.origin}
                </span>
                <span>
                  {download.status}
                  {download.totalBytes
                    ? ` · ${download.bytesReceived ?? 0}/${download.totalBytes}`
                    : ""}
                </span>
                {download.status === "pending" && (
                  <>
                    <ActionButton tone="secondary" size="compact"
                      type="button"
                      onClick={() =>
                        void host
                          .decideDownload(sessionId, download.downloadId, false)
                          .catch((cause) => setError(String(cause)))
                      }
                    >
                      拒绝
                    </ActionButton>
                    <ActionButton tone="secondary" size="compact"
                      type="button"
                      onClick={() =>
                        void host
                          .decideDownload(sessionId, download.downloadId, true)
                          .catch((cause) => setError(String(cause)))
                      }
                    >
                      允许
                    </ActionButton>
                  </>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      {dialogs.map((dialog) => (
        <HintSurface
          open
          key={dialog.dialogId}
          role="dialog"
          surfaceKind="panel"
          aria-label="页面对话框"
          className="inset-x-4 bottom-10 z-30 p-4"
        >
          <h2 className="text-sm font-medium">页面{dialog.dialogType}对话框</h2>
          <p className="mt-1 text-xs text-ink-muted">
            {dialog.origin} · {dialog.tabId}
          </p>
          <p className="mt-2 whitespace-pre-wrap text-xs">{dialog.message}</p>
          {dialog.dialogType === "prompt" && (
            <input
              aria-label="对话框输入"
              className={`${settingsInputClass} mt-3`}
              value={dialogInput}
              onChange={(event) => setDialogInput(event.target.value)}
            />
          )}
          <div className="mt-3 flex justify-end gap-2">
            {dialog.dialogType !== "alert" && (
              <ActionButton tone="secondary" size="compact"
                type="button"
                onClick={() => {
                  void host
                    .decideDialog(
                      sessionId,
                      dialog.tabId,
                      dialog.dialogId,
                      false,
                    )
                    .then(() =>
                      setDialogs((current) =>
                        current.filter(
                          (item) => item.dialogId !== dialog.dialogId,
                        ),
                      ),
                    )
                    .catch((cause) => setError(String(cause)));
                }}
              >
                取消
              </ActionButton>
            )}
            <ActionButton tone="primary" size="compact"
              type="button"
              onClick={() => {
                void host
                  .decideDialog(
                    sessionId,
                    dialog.tabId,
                    dialog.dialogId,
                    true,
                    dialog.dialogType === "prompt" ? dialogInput : undefined,
                  )
                  .then(() =>
                    setDialogs((current) =>
                      current.filter(
                        (item) => item.dialogId !== dialog.dialogId,
                      ),
                    ),
                  )
                  .catch((cause) => setError(String(cause)));
              }}
            >
              确定
            </ActionButton>
          </div>
        </HintSurface>
      ))}
    </section>
  );
}

function popupReason(reason: string) {
  switch (reason) {
    case "POPUP_LIMIT_EXCEEDED":
      return "每次操作最多打开一个标签页";
    case "POPUP_UNSUPPORTED":
      return "当前平台暂不支持自动打开";
    case "NAVIGATION_DENIED":
      return "目标地址不允许访问";
    case "LOCAL_PREVIEW_BLOCKED":
      return "本地预览不允许打开此目标";
    case "STALE_DOCUMENT":
      return "来源页面已失效";
    default:
      return "无法确认由本次操作触发";
  }
}
