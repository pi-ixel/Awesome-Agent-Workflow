import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BrowserSpace } from "../../../contracts/browser/types.ts";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  DatabaseIcon,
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
import { ActionButton, Checkbox } from "../../../shared/ui/controls.tsx";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import { InlineConfirm } from "../../../shared/ui/InlineConfirm.tsx";
import { fieldSurfaceClass, settingsInputClass } from "../../../shared/ui/inputStyles.ts";
import type { HostService } from "../../host/service.ts";
import type {
  BrowserCleanupPreview,
  BrowserCleanupResult,
  BrowserDataCatalogEntry,
  BrowserDialog,
  BrowserDownload,
  BrowserPermission,
} from "../../../contracts/browser/types.ts";
import {
  browserAddressLabel,
  browserTabLabel,
  calculateBrowserBounds,
  changeBrowserPageZoom,
  normalizeBrowserAddressInput,
} from "../domain/model.ts";
import { isNativeOccludingLayer } from "../domain/occlusion.ts";
import { useBrowserRestore } from "./useBrowserRestore.ts";

export interface BrowserPanelProps {
  host: HostService["browser"];
  sessionId: string;
  workspaceId?: string;
  agentKey?: string;
  visible: boolean;
  requestId?: unknown;
  takeTarget?: (id: unknown, sessionId: string) => BrowserOpenTarget | undefined;
}

export type BrowserOpenTarget = { kind: "url" | "html"; path: string };

type CleanupScope = "site" | "cache" | "session" | "workspace" | "all";

interface CleanupResultView {
  scope: CleanupScope;
  result: BrowserCleanupResult;
}

export function BrowserPanel(props: BrowserPanelProps) {
  return <BrowserPanelSession key={JSON.stringify([props.workspaceId, props.sessionId])} {...props} />;
}

function BrowserPanelSession({
  host,
  sessionId,
  workspaceId = sessionId,
  agentKey,
  visible,
  requestId,
  takeTarget,
}: BrowserPanelProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState<BrowserSpace | null>(null);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pageZooms, setPageZooms] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [cancelResult, setCancelResult] = useState<{
    tabId: string;
    ids: string[];
  } | null>(null);
  const [permissions, setPermissions] = useState<BrowserPermission[]>([]);
  const [dialogs, setDialogs] = useState<BrowserDialog[]>([]);
  const [downloads, setDownloads] = useState<BrowserDownload[]>([]);
  const [dialogInput, setDialogInput] = useState("");
  const [evidenceUrl, setEvidenceUrl] = useState<string | null>(null);
  const [dataOpen, setDataOpen] = useState(false);
  const [catalog, setCatalog] = useState<BrowserDataCatalogEntry[]>([]);
  const [preview, setPreview] = useState<BrowserCleanupPreview | null>(null);
  const [confirmCleanup, setConfirmCleanup] = useState<CleanupScope | null>(
    null,
  );
  const [cleanupResult, setCleanupResult] = useState<CleanupResultView | null>(
    null,
  );
  const [activeCleanupTask, setActiveCleanupTask] = useState<string | null>(
    null,
  );
  const [isCleaning, setCleaning] = useState(false);
  const cleanupInFlight = useRef(false);
  const cleanupTrigger = useRef<HTMLButtonElement>(null);
  const cleanupPrompt = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(1280);
  const [viewportHeight, setViewportHeight] = useState(720);
  const activeTab =
    space?.tabs.find(
      (tab) => tab.tabId === activeTabId && tab.lifecycle !== "closed",
    ) ?? null;
  const agentActive = space?.agentActive ?? false;
  const currentSite = activeTab?.committedUrl && /^https?:\/\//i.test(activeTab.committedUrl)
    ? new URL(activeTab.committedUrl).origin
    : null;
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
      liveTabs.some((tab) => tab.tabId === id)
        ? id
        : liveTabs[0]?.tabId ?? null,
    );
  }, [host, sessionId]);

  useEffect(() => {
    if (!dataOpen) return;
    let active = true;
    void Promise.all([host.dataCatalog(), host.cleanupPreview(sessionId)])
      .then(([entries, cleanupPreview]) => {
        if (!active) return;
        setCatalog(entries);
        setPreview(cleanupPreview);
      })
      .catch((cause) => setError(String(cause)));
    return () => {
      active = false;
    };
  }, [dataOpen, host, sessionId]);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void host
      .permissionSnapshot(sessionId)
      .then((items) => {
        if (active) setPermissions(items);
      })
      .catch((cause) => setError(String(cause)));
    void host
      .onPermission(({ sessionId: owner, permission }) => {
        if (!active || owner !== sessionId) return;
        setPermissions((current) => [
          ...current.filter(
            (item) =>
              item.origin !== permission.origin ||
              item.permissionKind !== permission.permissionKind,
          ),
          permission,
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
        setSpace(snapshot);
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

  const createTab = useCallback(
    async (path = "about:blank", kind: BrowserOpenTarget["kind"] = "url") => {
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
        setActiveTabId(tab.tabId);
        setError(null);
        return tab;
      } catch (cause) {
        setError(String(cause));
      }
    },
    [bounds, host, sessionId],
  );
  const restore = useBrowserRestore(host, workspaceId, sessionId, space, createTab, agentKey);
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
        setPageZooms((current) => ({
          ...current,
          [`${event.tabId}:${event.tabGeneration}`]: event.zoom,
        }));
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
    let active = true;
    const open = async () => {
      try {
        const created = await host.createSpace("main", workspaceId, sessionId);
        if (active && created) {
          setSpace(created);
          setActiveTabId(
            (current) =>
              current ??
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
  }, [host, refresh, sessionId, workspaceId]);

  const nativeTabId = activeTab?.tabId;
  useEffect(() => {
    if (!nativeTabId || !visible) return;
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
      if (isMoving) schedule();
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
      drawer?.removeEventListener("transitionrun", observeMotion);
      drawer?.removeEventListener("transitionend", observeMotion);
      drawer?.removeEventListener("transitioncancel", observeMotion);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
    };
  }, [host, nativeTabId, sessionId, visible]);
  const [nativeOccluded, setNativeOccluded] = useState(false);
  useEffect(() => {
    if (!nativeTabId || !visible) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame: number | null = null;
    const evaluate = () => {
      frame = null;
      const viewportRect = viewport.getBoundingClientRect();
      const candidates = document.querySelectorAll<HTMLElement>(
        '[aria-modal="true"], .fixed, .absolute, [style*="position: fixed"], [style*="position:fixed"]',
      );
      let occluded = false;
      for (const element of candidates) {
        if (
          element === viewport ||
          viewport.contains(element) ||
          element.contains(viewport)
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
          break;
        }
        const rect = element.getBoundingClientRect();
        occluded = isNativeOccludingLayer(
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
        if (occluded) break;
      }
      setNativeOccluded(occluded);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(evaluate);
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
      ],
    });
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    document.addEventListener("transitionend", schedule, true);
    document.addEventListener("animationend", schedule, true);
    schedule();
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      document.removeEventListener("transitionend", schedule, true);
      document.removeEventListener("animationend", schedule, true);
    };
  }, [nativeTabId, visible]);

  useEffect(() => {
    if (!nativeTabId) return;
    const tabId = nativeTabId;
    void host
      .setVisible(sessionId, tabId, visible && !nativeOccluded)
      .catch((cause) => setError(String(cause)));
    return () => {
      void host.setVisible(sessionId, tabId, false).catch((cause) => {
        // 关闭活动标签后的 cleanup 会晚于 WebView 销毁；隐藏已关闭标签是幂等成功。
        const message = cause instanceof Error ? cause.message : String(cause);
        if (message !== "TAB_NOT_FOUND") setError(String(cause));
      });
    };
  }, [host, nativeOccluded, nativeTabId, sessionId, visible]);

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

  const requestCleanup = (scope: CleanupScope, trigger: HTMLButtonElement) => {
    if (cleanupInFlight.current) return;
    cleanupTrigger.current = trigger;
    setConfirmCleanup(scope);
  };
  const dismissCleanup = () => {
    setConfirmCleanup(null);
    cleanupTrigger.current?.focus({ preventScroll: true });
  };
  const executeCleanup = async (
    scope: CleanupScope | null = confirmCleanup,
  ) => {
    if (!scope || cleanupInFlight.current) return;
    const taskId = crypto.randomUUID();
    cleanupInFlight.current = true;
    setCleaning(true);
    setCleanupResult(null);
    if (scope === "workspace" || scope === "all") setActiveCleanupTask(taskId);
    try {
      let result: BrowserCleanupResult;
      if (scope === "workspace")
        result = await host.clearWorkspaceData(workspaceId, taskId);
      else if (scope === "all") result = await host.clearAllData(taskId);
      else {
        let status: string;
        if (scope === "cache") status = await host.clearCache(sessionId);
        else if (scope === "session")
          status = await host.clearSessionData(sessionId);
        else {
          if (!currentSite) throw new Error("NO_ACTIVE_SITE");
          status = await host.clearSiteData(sessionId, currentSite);
        }
        result = { status, items: [{ itemId: scope, status }] };
      }
      setCleanupResult({ scope, result });
      if (cleanupPrompt.current?.contains(document.activeElement)) dismissCleanup();
      else setConfirmCleanup(null);
      setCatalog(await host.dataCatalog());
      setPreview(await host.cleanupPreview(sessionId));
      await refresh();
      setError(null);
    } catch (cause) {
      setError(String(cause));
    } finally {
      cleanupInFlight.current = false;
      setCleaning(false);
      setActiveCleanupTask(null);
    }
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
      className="@container/browser relative flex h-full min-h-0 min-w-0 flex-col bg-base text-ink"
      onKeyDown={(event) => {
        if (!event.ctrlKey) return;
        if (event.key === "0") changeZoom("reset");
        if (event.key === "+" || event.key === "=") changeZoom("in");
        if (event.key === "-") changeZoom("out");
      }}
    >
      {/* 工具条自己吞掉横向溢出。
          以前这一行只有 min-w-0：窄栏（暗夜 300 CSS px）时 7 个图标按钮的下限
          宽度超过容器，溢出一直冒到右栏那个 `overflow-hidden` 的共同祖先上；
          键盘 Tab 到「新建标签页」，浏览器为了让焦点可见把祖先的 scrollLeft
          推到 43.2，工具中心的管理内容左侧就被裁掉了（管理页自己
          `clientWidth == scrollWidth == 289`，只量它看不出来）。
          现在：缩放百分比在窄容器里先收起，剩下的极端情况由这一行自己滚，
          不再动祖先。 */}
      <div className="flex min-h-10 min-w-0 flex-nowrap items-center gap-0.5 overflow-x-auto overscroll-x-contain border-b border-line px-1">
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
            className={`${fieldSurfaceClass} peer min-h-7 w-full rounded-pill! pr-3 text-xs ${isFileAddress ? "pl-6 @min-[480px]/browser:pl-13" : "pl-3"} ${isAddressSimplified ? "[&:not(:focus)]:text-transparent" : ""}`}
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
              className={`pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs peer-focus:hidden peer-disabled:opacity-50 ${isFileAddress ? "left-6 @min-[480px]/browser:left-13" : "left-3"}`}
            >
              <span className="truncate">{addressLabel}</span>
            </span>
          )}
        </form>
        {/* 缩放百分比是纯信息，窄栏里第一个让位——它占的 32px 正好是压垮
            300 px 那行宽度的那一点。 */}
        <span className="hidden w-8 shrink-0 text-center text-2xs text-ink-muted @min-[340px]/browser:inline-block">
          {Math.round(pageZoom * 100)}%
        </span>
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
          aria-label="浏览器数据管理"
          aria-expanded={dataOpen}
          data-hint={dataOpen ? "关闭数据管理" : "浏览器数据管理"}
          className="rounded-control shrink-0 p-1 transition-colors hover:bg-hover hover:text-ink"
          onClick={() => setDataOpen((current) => !current)}
        >
          <DatabaseIcon className="ui-icon-16" />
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
      {space && space.tabs.length > 0 && (
        <div className="flex min-h-8 items-center gap-1 overflow-x-auto border-b border-line px-2">
          {space.tabs
            .filter((tab) => tab.lifecycle !== "closed")
            .map((tab) => {
              const label = browserTabLabel(tab.title, tab.committedUrl);
              const FallbackIcon = tab.committedUrl?.startsWith("file:")
                ? FileIcon
                : GlobeIcon;
              return (
                <div
                  key={tab.tabId}
                  className={`flex min-w-24 max-w-48 items-center gap-1 rounded-control pr-1 text-xs ${tab.tabId === activeTabId ? "bg-selected" : "hover:bg-hover"}`}
                >
                  <NavigationRow
                    layout="compound"
                    type="button"
                    aria-current={tab.tabId === activeTabId ? "page" : undefined}
                    data-hint={label}
                    className="min-w-0 items-center gap-1.5 px-2 py-1"
                    onClick={() => setActiveTabId(tab.tabId)}
                  >
                    {tab.favicon?.startsWith("data:image/png;base64,") ? (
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
                    aria-label={`关闭标签 ${tab.tabId}`}
                    disabled={!userCanControl}
                    className="rounded-control p-1 text-ink-mute hover:bg-hover"
                    onClick={() => {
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
        {!activeTab && (
          <div className="flex h-full items-center justify-center text-sm text-ink-muted">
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
        <div className=" right-4 top-20 z-20 max-w-[80%] rounded-popover border border-line bg-base p-2 shadow-floating">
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
      {dataOpen && (
        <HintSurface
          open
          role="dialog"
          surfaceKind="panel"
          aria-label="浏览器数据管理"
          className="inset-x-6 top-16 z-20 max-h-[70vh] overflow-y-auto p-4"
        >
          <div className="sticky top-0 z-10 flex items-start justify-between gap-3 bg-surface pb-2">
            <div>
              <h2 className="text-sm font-medium">浏览器数据管理</h2>
              <p className="mt-1 text-xs text-ink-muted">
                支持缓存、站点、会话、工作区和全部浏览器数据分层管理；清理前必须确认实际范围。
              </p>
            </div>
            <ActionButton tone="secondary" size="compact"
              type="button"
              aria-label="关闭数据管理"
              className="shrink-0"
              onClick={() => setDataOpen(false)}
            >
              关闭
            </ActionButton>
          </div>
          <div aria-label="数据分区列表" className="mt-3 space-y-1 text-xs">
            {catalog
              .filter((entry) => entry.sessionId === sessionId)
              .map((entry) => (
                <div
                  key={entry.partitionId}
                  className="flex justify-between gap-3"
                >
                  <span>
                    {entry.lifecycle} · {entry.activeTabCount} 个活动标签
                  </span>
                  <span>
                    {entry.occupancy.bytes === null
                      ? `占用未知：${entry.occupancy.reason ?? "无法读取"}`
                      : `${entry.occupancy.bytes} 字节（${entry.occupancy.status === "actual" ? "实际" : "估算"}）`}
                  </span>
                </div>
              ))}
          </div>
          {preview && (
            <p className="mt-2 text-xs text-ink-muted">
              本次会话影响：{preview.affected.join("、")}
              ；不包含会话正文、项目或工作流文件。
            </p>
          )}
          {permissions.length > 0 && (
            <div className="mt-3 space-y-1 text-xs" aria-label="站点权限列表">
              {permissions.map((permission) => (
                <div
                  key={`${permission.origin}:${permission.permissionKind}`}
                  className="flex items-center gap-2"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {permission.origin} · {permission.permissionKind} ·{" "}
                    {permission.decision === "allow" ? "已允许" : "已拒绝"}
                  </span>
                  <ActionButton tone="secondary" size="compact"
                    type="button"
                    onClick={() => {
                      const operation =
                        permission.decision === "allow"
                          ? host
                              .revokePermission(
                                sessionId,
                                permission.origin,
                                permission.permissionKind,
                              )
                              .then(() => null)
                          : host
                              .decidePermission(
                                sessionId,
                                permission.origin,
                                permission.permissionKind,
                                true,
                              )
                              .then((value) => value);
                      void operation
                        .then((updated) => {
                          setPermissions((current) =>
                            updated
                              ? current.map((item) =>
                                  item.origin === updated.origin &&
                                  item.permissionKind === updated.permissionKind
                                    ? updated
                                    : item,
                                )
                              : current.filter(
                                  (item) =>
                                    item.origin !== permission.origin ||
                                    item.permissionKind !==
                                      permission.permissionKind,
                                ),
                          );
                        })
                        .catch((cause) => setError(String(cause)));
                    }}
                  >
                    {permission.decision === "allow" ? "撤销" : "允许"}
                  </ActionButton>
                </div>
              ))}
            </div>
          )}
          <div className="mt-3 flex items-center gap-2 text-xs">
            <label>
              自由视口宽{" "}
              <input
                aria-label="自由视口宽"
                type="number"
                value={viewportWidth}
                onChange={(event) =>
                  setViewportWidth(Number(event.target.value))
                }
                className={`${fieldSurfaceClass} min-h-7 w-20 px-1 text-center tabular-nums`}
              />
            </label>
            <label>
              高{" "}
              <input
                aria-label="自由视口高"
                type="number"
                value={viewportHeight}
                onChange={(event) =>
                  setViewportHeight(Number(event.target.value))
                }
                className={`${fieldSurfaceClass} min-h-7 w-20 px-1 text-center tabular-nums`}
              />
            </label>
            <ActionButton tone="secondary" size="compact"
              type="button"
              disabled={!activeTab}
              onClick={() =>
                activeTab &&
                void host
                  .setViewport(
                    sessionId,
                    activeTab.tabId,
                    viewportWidth,
                    viewportHeight,
                  )
                  .catch((cause) => setError(String(cause)))
              }
            >
              应用
            </ActionButton>
            <ActionButton tone="secondary" size="compact"
              type="button"
              disabled={!activeTab}
              onClick={() =>
                activeTab &&
                void host
                  .clearViewport(sessionId, activeTab.tabId)
                  .catch((cause) => setError(String(cause)))
              }
            >
              跟随容器
            </ActionButton>
          </div>
          <Checkbox
            className="mt-3 flex items-center gap-2 text-xs"
            label="重启后恢复合法标签 URL"
            checked={restore.enabled}
            disabled={restore.isSaving}
            onChange={(enabled) => { void restore.toggle(enabled); }}
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <ActionButton tone="secondary" size="compact"
              type="button"
              onClick={(event) => requestCleanup("cache", event.currentTarget)}
            >
              清除当前会话缓存
            </ActionButton>
            <ActionButton tone="secondary" size="compact"
              type="button"
              disabled={!currentSite}
              onClick={(event) => requestCleanup("site", event.currentTarget)}
            >
              清除当前站点
            </ActionButton>
            <ActionButton tone="danger" size="compact"
              type="button"
              onClick={(event) => requestCleanup("session", event.currentTarget)}
            >
              清除当前会话数据
            </ActionButton>
            <ActionButton tone="danger" size="compact"
              type="button"
              onClick={(event) => requestCleanup("workspace", event.currentTarget)}
            >
              清除当前工作区
            </ActionButton>
            <ActionButton tone="danger" size="compact"
              type="button"
              onClick={(event) => requestCleanup("all", event.currentTarget)}
            >
              清除全部浏览器数据
            </ActionButton>
            {confirmCleanup && (
              <div ref={cleanupPrompt} className="w-full">
                <InlineConfirm
                  key={confirmCleanup}
                  label="确认清理浏览器数据"
                  message={
                    <span role="alert">
                      确认清理“{confirmCleanup}”范围？{preview?.affected.join("、")}
                      。已完成的子项不会因取消而回滚。
                      {(confirmCleanup === "session" || confirmCleanup === "workspace" || confirmCleanup === "all") &&
                        " 该范围内的标签恢复快照也会清理。"}
                    </span>
                  }
                  confirmLabel="确认清理"
                  busy={isCleaning}
                  onConfirm={() => void executeCleanup()}
                  onCancel={dismissCleanup}
                />
              </div>
            )}
            {activeCleanupTask && (
              <ActionButton tone="secondary" size="compact"
                type="button"
                onClick={() =>
                  void host.cancelCleanup(activeCleanupTask).catch((cause) => setError(String(cause)))
                }
              >
                取消剩余子项
              </ActionButton>
            )}
            {cleanupResult && (
              <section
                aria-label="清理结果"
                className="w-full rounded-control border border-line bg-surface p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-3">
                  <span>清理结果（{cleanupResult.scope}）</span>
                  <strong>{cleanupResult.result.status}</strong>
                </div>
                <ul className="mt-2 space-y-1">
                  {cleanupResult.result.items.map((item) => (
                    <li
                      key={item.itemId}
                      className="flex justify-between gap-3"
                    >
                      <code>{item.itemId}</code>
                      <span>{item.status}</span>
                    </li>
                  ))}
                </ul>
                {(cleanupResult.result.status !== "completed" ||
                  cleanupResult.result.items.some(
                    (item) => item.status !== "completed",
                  )) && (
                  <ActionButton tone="secondary" size="compact"
                    type="button"
                    className="mt-2"
                    disabled={isCleaning}
                    onClick={() => void executeCleanup(cleanupResult.scope)}
                  >
                    重试该范围清理
                  </ActionButton>
                )}
              </section>
            )}
            <ActionButton tone="ghost" size="compact"
              type="button"
              onClick={() => setDataOpen(false)}
            >
              关闭
            </ActionButton>
          </div>
        </HintSurface>
      )}
      {downloads.length > 0 && (
        <section
          aria-label="下载列表"
          className=" inset-x-4 top-20 z-20 rounded-popover border border-line bg-base p-3 text-xs shadow-floating"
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
