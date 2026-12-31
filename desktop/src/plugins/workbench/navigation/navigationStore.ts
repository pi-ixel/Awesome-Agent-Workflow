import type { WorkbenchUiState } from "../layout/types.ts";
import type { HostStorage } from "../../host/types.ts";
import type { WorkbenchNavigationGuard } from "../types.ts";
/** Workbench content navigation and shell layout preferences. */
import { createStore, type StoreApi } from "zustand";

import { createLogger } from "../../../shared/logging/logger.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import { FILE_TREE_POSITION_SETTING_ID } from "../config.ts";

/** 侧边栏收起态的持久化键。 */
const SIDEBAR_COLLAPSED_KEY = "aaw-desktop/layout/sidebar-collapsed";
/** 读持久化字符串（缺失 / 环境不支持返回 null）。 */
function readPref(storage: HostStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/** 写持久化字符串（失败不阻断——布局偏好丢得起）。 */
function writePref(storage: HostStorage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // 持久化失败不影响本次会话内的布局
  }
}

/** 从持久化恢复收起态（"1" 为收起；缺失 / 损坏按展开处理）。 */
function restoreSidebarCollapsed(storage: HostStorage): boolean {
  return readPref(storage, SIDEBAR_COLLAPSED_KEY) === "1";
}

const noop = () => {};
export const emptyWorkbenchUi: WorkbenchUiState = {
  viewId: null,
  contextPath: null,
  overlay: null,
  settingsInitialTab: "general",
  settingsTabRequest: 0,
  settingsFocus: null,
  sidebarCollapsed: false,
  sidebarId: null,
  openSidebar: noop,
  openDock: null,
  openSettingsTab: noop,
  openFileTreeSettings: noop,
  openView: noop,
  restoreContextView: noop,
  borrowed: null,
  borrowContext: noop,
  returnContext: noop,
  toggleDock: noop,
  closeDock: noop,
  toggleOverlay: noop,
  closeOverlay: noop,
  clearContextIf: noop,
  toggleSidebarCollapsed: noop,
};

export function createWorkbenchNavigation(
  storage: HostStorage,
  guard: WorkbenchNavigationGuard,
  logger = createLogger("ui"),
) {
  let active = true;
  const viewOpened = new Set<() => void>();
  const store = createStore<WorkbenchUiState>((update, get) => {
    const set = (
      patch:
        | Partial<WorkbenchUiState>
        | ((state: WorkbenchUiState) => Partial<WorkbenchUiState>),
    ) => {
      if (active) update(patch);
    };
    const openSettingsTab = (
      tab: string,
      isCurrent = () => true,
      focusElementId?: string,
    ) => {
      if (!active || !isCurrent()) return;
      if (get().overlay !== "settings" &&
          !guard.guard(() => openSettingsTab(tab, isCurrent, focusElementId))) return;
      set((state) => ({
        overlay: "settings",
        settingsInitialTab: tab,
        settingsTabRequest: state.settingsTabRequest + 1,
        settingsFocus: focusElementId ? { elementId: focusElementId } : null,
      }));
    };
    return {
      ...emptyWorkbenchUi,
      sidebarCollapsed: restoreSidebarCollapsed(storage),
      openSettingsTab: (tab, isCurrent) => openSettingsTab(tab, isCurrent),
      openFileTreeSettings: (isCurrent) =>
        openSettingsTab("general", isCurrent, FILE_TREE_POSITION_SETTING_ID),

      openView: (id, path, isCurrent = () => true) => {
        if (!active || !isCurrent()) return;
        if (
          pathKey(get().contextPath ?? "") !== pathKey(path ?? "") &&
          !guard.guard(() => get().openView(id, path, isCurrent))
        )
          return;
        set({
          viewId: id,
          contextPath: path,
          borrowed: null,
          overlay: null,
          settingsFocus: null,
          sidebarId: null,
        });
        logger.debug("内容区打开页面", { id, path });
        for (const listener of viewOpened) listener();
      },

      restoreContextView: (view) => {
        // 正借用着：改的是还回去之后停在哪。
        if (get().borrowed) {
          set({ borrowed: { viewId: view.viewId, contextPath: view.contextPath } });
          return;
        }
        if (
          pathKey(get().contextPath ?? "") !==
            pathKey(view.contextPath ?? "") &&
          !guard.guard(() => get().restoreContextView(view))
        )
          return;
        set({
          viewId: view.viewId,
          contextPath: view.contextPath,
        });
        logger.debug("内容区回滚到点击前的视图", {
          id: view.viewId,
          path: view.contextPath,
        });
      },

      borrowContext: (path) => {
        const { borrowed, viewId, contextPath } = get();
        if (borrowed && contextPath === path) return;
        if (
          pathKey(contextPath ?? "") !== pathKey(path ?? "") &&
          !guard.guard(() => {
            // 等确认时可能已经离开那个页面。
            if (get().borrowed === borrowed) get().borrowContext(path);
          })
        )
          return;
        // 借用期间哪个项目页面都没有显示。
        set({
          viewId: null,
          contextPath: path,
          borrowed: borrowed ?? { viewId, contextPath },
        });
      },
      returnContext: () => {
        const { borrowed } = get();
        if (borrowed) set({ ...borrowed, borrowed: null });
      },

      toggleDock: (id) => {
        const open = get().openDock !== id;
        set({ openDock: open ? id : null });
        logger.debug("底部面板切换", { id, open });
      },
      closeDock: (id) => {
        if (get().openDock === id) get().toggleDock(id);
      },

      toggleOverlay: (view) => {
        if (!guard.guard(() => get().toggleOverlay(view))) return;
        const next = get().overlay === view ? null : view;
        set(
          next === "settings"
            ? { overlay: next, settingsInitialTab: "general", settingsFocus: null }
            : { overlay: next, settingsFocus: null },
        );
        logger.debug("功能页覆盖层切换", { view, open: next !== null });
      },

      closeOverlay: () => {
        if (get().overlay === null) {
          return;
        }
        set({ overlay: null, settingsFocus: null });
        logger.debug("功能页覆盖层已关闭（返回树选中视图）");
      },

      clearContextIf: (path, isCurrent = () => true) => {
        const { borrowed } = get();
        if (
          isCurrent() &&
          borrowed?.contextPath &&
          pathKey(borrowed.contextPath) === pathKey(path)
        )
          set({ borrowed: { viewId: null, contextPath: null } });
        const current = get().contextPath;
        if (!isCurrent() || current === null || pathKey(current) !== pathKey(path)) return;
        if (!guard.guard(() => get().clearContextIf(path, isCurrent), path)) return;
        set({
          viewId: null,
          contextPath: null,
        });
        logger.debug("内容区已清除当前上下文", { path });
      },

      openSidebar: (id) => {
        set({ sidebarId: id, sidebarCollapsed: false });
        if (active) writePref(storage, SIDEBAR_COLLAPSED_KEY, "0");
      },
      toggleSidebarCollapsed: () => {
        const next = !get().sidebarCollapsed;
        set({ sidebarCollapsed: next });
        if (active) writePref(storage, SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
        logger.debug("侧边栏收起态切换", { collapsed: next });
      },

    };
  });
  const setState: StoreApi<WorkbenchUiState>["setState"] = (state, replace) => {
    if (active) store.setState(state as WorkbenchUiState, replace as true);
  };
  const view = createSnapshotView(store, (state) => state);
  return {
    store: { ...store, setState },
    snapshot: view.snapshot,
    onViewOpened(listener: () => void) {
      if (active) viewOpened.add(listener);
      return () => { viewOpened.delete(listener); };
    },
    dispose() {
      active = false;
      viewOpened.clear();
      view.dispose();
      store.setState(emptyWorkbenchUi, true);
    },
  };
}
