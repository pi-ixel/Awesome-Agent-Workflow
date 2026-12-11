import { createStore } from "zustand";
import type { HostStorage } from "../../host/types.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { projectSidebarExpansionKey, projectSidebarViewKey } from "../config.ts";

export const SESSION_LIST_PAGE_SIZE = 5;
type TreeViewMode = "projects" | "sessions";

export interface ProjectSidebarState {
  readonly treeViewMode: TreeViewMode;
  readonly expandedOverrides: Readonly<Record<string, boolean>>;
  readonly revealedPath: string | null;
  readonly revealProject: (path: string) => void;
  readonly sessionListLimits: Readonly<Record<string, number>>;
  readonly isAddPanelOpen: boolean;
  readonly setTreeViewMode: (mode: TreeViewMode) => void;
  readonly toggleExpanded: (path: string, isExpandedNow?: boolean) => void;
  readonly expandSessionList: (path: string) => void;
  readonly collapseSessionList: (path: string) => void;
  readonly toggleAddPanel: () => void;
  readonly closeAddPanel: () => void;
}

const noop = () => {};
export const emptyProjectSidebar: ProjectSidebarState = {
  treeViewMode: "projects",
  expandedOverrides: {},
  revealedPath: null,
  revealProject: noop,
  sessionListLimits: {},
  isAddPanelOpen: false,
  setTreeViewMode: noop,
  toggleExpanded: noop,
  expandSessionList: noop,
  collapseSessionList: noop,
  toggleAddPanel: noop,
  closeAddPanel: noop,
};

function restoreMode(storage: HostStorage): TreeViewMode {
  try {
    return storage.getItem(projectSidebarViewKey) === "sessions"
      ? "sessions"
      : "projects";
  } catch {
    return "projects";
  }
}

function restoreExpansion(storage: HostStorage): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(storage.getItem(projectSidebarExpansionKey) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).flatMap(([path, expanded]) =>
      typeof expanded === "boolean" && path ? [[pathKey(path), expanded]] : [],
    ));
  } catch {
    return {};
  }
}

export function createProjectSidebarState(storage: HostStorage) {
  let active = true;
  const store = createStore<ProjectSidebarState>((set, get) => ({
    ...emptyProjectSidebar,
    treeViewMode: restoreMode(storage),
    expandedOverrides: restoreExpansion(storage),
    revealProject(path) {
      if (active) set({ revealedPath: pathKey(path) });
    },
    setTreeViewMode(mode) {
      if (!active) return;
      try {
        storage.setItem(projectSidebarViewKey, mode);
      } catch {
        // The current UI can still switch views if preference storage fails.
      }
      set({ treeViewMode: mode });
    },
    toggleExpanded(path, isExpandedNow) {
      if (!active) return;
      const key = pathKey(path);
      const { expandedOverrides, revealedPath } = get();
      const next = {
        ...expandedOverrides,
        [key]: !(isExpandedNow ?? (revealedPath === key || expandedOverrides[key] === true)),
      };
      try {
        storage.setItem(projectSidebarExpansionKey, JSON.stringify(next));
      } catch {
        // 保存失败时依然可以在当前窗口调整侧栏。
      }
      set({ expandedOverrides: next, revealedPath: revealedPath === key ? null : revealedPath });
    },
    expandSessionList(path) {
      if (!active) return;
      const limits = get().sessionListLimits;
      set({
        sessionListLimits: {
          ...limits,
          [path]:
            (limits[path] ?? SESSION_LIST_PAGE_SIZE) + SESSION_LIST_PAGE_SIZE,
        },
      });
    },
    collapseSessionList(path) {
      if (!active) return;
      set({ sessionListLimits: { ...get().sessionListLimits, [path]: SESSION_LIST_PAGE_SIZE } });
    },
    toggleAddPanel() {
      if (!active) return;
      if (get().treeViewMode !== "projects") get().setTreeViewMode("projects");
      set({ isAddPanelOpen: !get().isAddPanelOpen });
    },
    closeAddPanel() {
      if (active && get().isAddPanelOpen) set({ isAddPanelOpen: false });
    },
  }));
  const view = createSnapshotView(store, (state) => state);
  return {
    store,
    snapshot: view.snapshot,
    dispose() {
      active = false;
      view.dispose();
      store.setState(emptyProjectSidebar, true);
    },
  };
}
