import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type {
  BrowserSpace,
  BrowserTab,
} from "../../../contracts/browser/types.ts";
import type { HostService } from "../../host/service.ts";
import { createBrowserRestorePlan } from "../domain/model.ts";

type RestoreSnapshot = Awaited<
  ReturnType<HostService["browser"]["readRestore"]>
>;
type RestoredTab = {
  readonly id: string;
  readonly url: string;
  readonly tabId?: string;
  readonly committed?: boolean;
};
type VisibleTab = {
  readonly id: string;
  readonly url: string | null;
  readonly native?: BrowserTab;
};
type RestorePlan = Pick<RestoreSnapshot, "urls" | "activeIndex">;
const restorePrefix = "saved-tab:";

export function isUnloadedBrowserTab(id: string | null): boolean {
  return id?.startsWith(restorePrefix) === true;
}

/** 恢复标签顺序，只有可见并被选中的标签才分配原生 WebView。 */
export function useBrowserRestore({
  host,
  workspaceId,
  sessionId,
  agentKey,
  space,
  activeTabId,
  setActiveTabId,
  createTab,
  canLoad,
}: {
  readonly host: HostService["browser"];
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly agentKey?: string;
  readonly space: BrowserSpace | null;
  readonly activeTabId: string | null;
  readonly setActiveTabId: Dispatch<SetStateAction<string | null>>;
  readonly createTab: (url: string) => Promise<BrowserTab | undefined>;
  readonly canLoad: boolean;
}) {
  const scope = useMemo(
    () => ({ workspaceId, sessionId, ...(agentKey ? { agentKey } : {}) }),
    [workspaceId, sessionId, agentKey],
  );
  const [snapshot, setSnapshot] = useState<RestoreSnapshot>();
  const currentSnapshot = useRef<RestoreSnapshot>(undefined);
  const [initialized, setInitialized] = useState(false);
  const [restored, setRestored] = useState<readonly RestoredTab[]>([]);
  const [error, setError] = useState<string>();
  const [isSaving, setIsSaving] = useState(false);
  const [loadRetry, setLoadRetry] = useState(0);
  const loading = useRef(new Set<string>());
  const liveSpace = useRef(space);
  const writing = useRef(Promise.resolve());
  const savedPlan = useRef("");
  const pending = useRef<RestorePlan>(undefined);
  const current = useRef<RestorePlan>({ urls: [] });
  const alive = useRef(false);
  const hasSpace = space !== null;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    liveSpace.current = space;
  }, [space]);

  useEffect(() => {
    if (!hasSpace) return;
    // 只检查读取开始前的标签，读取期间新建的标签会追加在恢复列表后。
    const spaceAtStart = liveSpace.current;
    const live =
      spaceAtStart?.tabs.filter((tab) => tab.lifecycle !== "closed") ?? [];
    let active = true;
    void host
      .readRestore(scope)
      .then((saved) => {
        if (!active) return;
        currentSnapshot.current = saved;
        setSnapshot(saved);
        if (saved.revision !== null) {
          const slots: RestoredTab[] = saved.urls.map((url, index) => ({
            id: restorePrefix + index,
            url,
          }));
          // 重新挂载时宿主只持有已加载的网页。先匹配当前页，再逐个匹配
          // 同 URL 的其他标签，未加载的位置继续按需加载。
          const selectedId = spaceAtStart?.activeTabId;
          const selectedIndex = saved.activeIndex ?? 0;
          for (const tab of live.sort(
            (a, b) =>
              Number(b.tabId === selectedId) - Number(a.tabId === selectedId),
          )) {
            const index =
              tab.tabId === selectedId &&
              slots[selectedIndex]?.url === tab.committedUrl
                ? selectedIndex
                : slots.findIndex(
                    (slot) => !slot.tabId && slot.url === tab.committedUrl,
                  );
            // 宿主已导航至其他内容时以实际打开的标签为准。
            if (index < 0) return;
            slots[index] = {
              ...slots[index]!,
              tabId: tab.tabId,
              committed: true,
            };
          }
          const selected = slots[saved.activeIndex ?? 0] ?? slots[0];
          setRestored(slots);
          if (selected && !live.length)
            setActiveTabId((id) => id ?? selected.id);
          savedPlan.current = JSON.stringify({
            urls: saved.urls,
            activeIndex: selected ? slots.indexOf(selected) : null,
          });
        }
      })
      .catch(() => {
        if (active) setError("无法读取浏览器标签恢复数据。当前浏览仍可使用。");
      })
      .finally(() => {
        if (active) setInitialized(true);
      });
    return () => {
      active = false;
    };
  }, [hasSpace, host, scope, setActiveTabId]);

  useEffect(() => {
    if (!canLoad) return;
    const tab = restored.find(({ id, tabId }) => id === activeTabId && !tabId);
    if (!tab || loading.current.has(tab.id)) return;
    loading.current.add(tab.id);
    void createTab(tab.url)
      .then((opened) => {
        if (!alive.current) return;
        if (!opened) {
          setError("此标签加载失败，可点击标签重试。");
          return;
        }
        setRestored((tabs) =>
          tabs.map((item) =>
            item.id === tab.id ? { ...item, tabId: opened.tabId } : item,
          ),
        );
        setActiveTabId((id) => (id === tab.id ? opened.tabId : id));
        setError(undefined);
      })
      .finally(() => loading.current.delete(tab.id));
  }, [activeTabId, canLoad, createTab, loadRetry, restored, setActiveTabId]);

  const tabs = useMemo(() => {
    const live = new Map(
      space?.tabs
        .filter((tab) => tab.lifecycle !== "closed")
        .map((tab) => [tab.tabId, tab]),
    );
    const ordered: VisibleTab[] = [];
    for (const tab of restored) {
      if (!tab.tabId) {
        ordered.push({ id: tab.id, url: tab.url });
        continue;
      }
      const native = live.get(tab.tabId);
      if (!native) continue;
      live.delete(tab.tabId);
      const committedUrl = native.committedUrl;
      const url =
        committedUrl === "about:blank" && !tab.committed
          ? tab.url
          : (committedUrl ?? tab.url);
      ordered.push({
        id: native.tabId,
        url,
        native,
      });
    }
    for (const native of live.values())
      ordered.push({ id: native.tabId, url: native.committedUrl, native });
    return ordered;
  }, [space?.tabs, restored]);
  const newlyCommitted = tabs.filter(
    ({ native }) =>
      native?.committedUrl &&
      native.committedUrl !== "about:blank" &&
      restored.some((tab) => tab.tabId === native.tabId && !tab.committed),
  );
  if (newlyCommitted.length)
    setRestored(
      restored.map((tab) =>
        newlyCommitted.some(({ id }) => id === tab.tabId)
          ? { ...tab, committed: true }
          : tab,
      ),
    );
  const plan = useMemo(
    () => createBrowserRestorePlan(tabs, activeTabId),
    [tabs, activeTabId],
  );
  const enabled = snapshot?.revision != null;

  const save = useCallback(
    (nextEnabled: boolean | undefined, requested: RestorePlan) => {
      const task = writing.current
        .catch(() => {})
        .then(async () => {
          try {
            const base =
              currentSnapshot.current ?? (await host.readRestore(scope));
            const value = JSON.stringify(requested);
            if (
              nextEnabled === undefined &&
              (base.revision === null || value === savedPlan.current)
            )
              return;
            if (alive.current) setIsSaving(true);
            const next = await host.saveRestore(scope, {
              ...base,
              ...requested,
              enabled: nextEnabled ?? true,
            });
            currentSnapshot.current = next;
            savedPlan.current = value;
            if (alive.current) {
              setSnapshot(next);
              setError(undefined);
            }
          } catch (cause) {
            if (String(cause).includes("BROWSER_RESTORE_CHANGED")) {
              const latest = await host
                .readRestore(scope)
                .catch(() => undefined);
              if (latest) {
                currentSnapshot.current = latest;
                if (alive.current) setSnapshot(latest);
                // 清理先于本次写入生效，保留清理结果。
                savedPlan.current = JSON.stringify(requested);
                if (
                  nextEnabled === undefined ||
                  nextEnabled === (latest.revision !== null)
                )
                  return;
              }
            }
            if (alive.current)
              setError("无法保存浏览器标签恢复数据。当前浏览仍可使用。");
            throw cause;
          } finally {
            if (alive.current) setIsSaving(false);
          }
        });
      writing.current = task;
      return task;
    },
    [host, scope],
  );
  const flush = useCallback(() => {
    const value = pending.current;
    pending.current = undefined;
    return value ? save(undefined, value) : writing.current;
  }, [save]);
  useEffect(() => {
    current.current = plan;
    pending.current = undefined;
    if (!initialized || !enabled || JSON.stringify(plan) === savedPlan.current)
      return;
    pending.current = plan;
    const timer = setTimeout(() => {
      void flush().catch(() => {});
    }, 300);
    return () => clearTimeout(timer);
  }, [enabled, flush, initialized, plan]);
  useEffect(() => {
    const onHide = () => {
      void flush().catch(() => {});
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      onHide();
    };
  }, [flush]);
  const toggle = useCallback(
    (next: boolean) => save(next, current.current).catch(() => {}),
    [save],
  );

  return {
    enabled,
    initialized,
    isSaving,
    error,
    tabs,
    toggle,
    flush,
    activate(id: string) {
      setActiveTabId(id);
      if (id === activeTabId && isUnloadedBrowserTab(id))
        setLoadRetry((value) => value + 1);
    },
    closeUnloaded(id: string) {
      if (loading.current.has(id)) return;
      setRestored((items) => items.filter((item) => item.id !== id));
      setActiveTabId((selected) =>
        selected === id
          ? (tabs.find((tab) => tab.id !== id)?.id ?? null)
          : selected,
      );
    },
  };
}
