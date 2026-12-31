import type {
  ClosingTab,
  PanelTab,
  ProjectPanel,
  RightPanelState,
} from "./types.ts";
import type { HostStorage } from "../../host/types.ts";
import type { PanelLayoutCompatibility, WorkbenchNavigationGuard } from "../types.ts";
import { createStore, type StoreApi } from "zustand";
import { pathKey } from "../../../shared/panelPaths.ts";
import { loadPanels, persistPanels, restorePanels } from "./panelStorage.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";

/** 最近关闭栈容量（新→旧）。 */
const RECENTLY_CLOSED_CAP = 10;
export const emptyPanel: ProjectPanel = {
  open: false,
  active: "",
  tabs: [],
};
const noop = () => {};
export const emptyRightPanelState: RightPanelState = {
  scopes: {},
  selectScope: noop,
  promoteDraft: noop,
  setArchived: noop,
  closingSession: (project) => ({ project, tabs: [], remaining: [] }),
  projects: {},
  tool: noop,
  open: noop,
  collapse: noop,
  resize: noop,
  activate: noop,
  openNewTab: noop,
  openTab: noop,
  closeTab: noop,
  closeOthers: noop,
  closeAll: noop,
  moveTab: noop,
  reopenClosed: noop,
  fullViewOpen: noop,
  fullViewPatch: noop,
  fullViewExit: noop,
  setToolView: noop,
};
/** 右栏只持有标签、查看位置和展示偏好。正文和运行状态仍由各工具持有。 */
export function createRightPanelStore(
  storage: HostStorage,
  guard: WorkbenchNavigationGuard,
  compatibility: readonly PanelLayoutCompatibility[] = [],
) {
  let active = true;
  // 旧布局始终属于项目页。projects 向插件提供各项目当前选中的那一套布局。
  const overviews = loadPanels(storage, compatibility);
  const sessions = new Map<string, ProjectPanel>();
  const archived = new Set<string>();
  // 允许刚卸载的编辑器保存最后的坐标。重新进入或归档后，旧回调不再有效。
  const visits = new Map<string, number>();
  let visitSequence = 0;
  const prefix = "aaw-desktop/layout/session-panel-v1/";
  const sessionKey = (key: string, agent: string, session: string | null) =>
    prefix + JSON.stringify([key, agent, session]);
  function read(key: string, scope: string) {
    if (!scope) return overviews[key] ?? emptyPanel;
    if (archived.has(scope)) return emptyPanel;
    const cached = sessions.get(scope);
    if (cached) return cached;
    try {
      return (
        restorePanels(storage.getItem(scope), compatibility)[key] ?? emptyPanel
      );
    } catch {
      return emptyPanel;
    }
  }
  const store = createStore<RightPanelState>((set, get) => {
    function views(panel: ProjectPanel, tabs = panel.tabs): ClosingTab[] {
      const locations = new Map<string, Record<string, string>>();
      for (const [slot, value] of Object.entries(panel.toolViews ?? {})) {
        if (!slot.startsWith("tab/") || value === undefined) continue;
        try {
          const [id, name] = JSON.parse(slot.slice(4)) as unknown[];
          if (typeof id !== "string" || typeof name !== "string") continue;
          const entries =
            locations.get(id) ??
            (Object.create(null) as Record<string, string>);
          entries[name] = value;
          locations.set(id, entries);
        } catch {
          /* 忽略已损坏的标签位置记录。 */
        }
      }
      return tabs.map((tab) => ({ ...tab, locations: locations.get(tab.id) }));
    }
    function remainingTabs(
      key: string,
      scope: string,
      remaining: readonly ClosingTab[],
    ) {
      const tabs = [...remaining];
      for (const [path, panel] of Object.entries(overviews))
        if (path !== key || scope) tabs.push(...views(panel));
      for (const [id, panel] of sessions)
        if (id !== scope) tabs.push(...views(panel));
      // 仅在关闭未保存文件时读取其他会话的引用。重启后尚未访问的会话
      // 也可能保有这个文件，无需为此加载对应工具。
      for (const id of storage.configurationKeys?.() ?? Object.keys(storage)) {
        if (
          !id.startsWith(prefix) ||
          id === scope ||
          sessions.has(id) ||
          archived.has(id)
        )
          continue;
        const saved = restorePanels(storage.getItem(id), compatibility);
        for (const panel of Object.values(saved)) tabs.push(...views(panel));
      }
      return tabs;
    }
    const update = (
      project: string,
      fn: (panel: ProjectPanel) => ProjectPanel,
      isCurrent: () => boolean = () => true,
      onOpened?: () => void,
    ): void => {
      if (!active || !isCurrent()) return;
      const ownerKey = pathKey(project);
      const scopeKey = get().scopes[ownerKey]?.key ?? "";
      const current = get().projects[ownerKey] ?? emptyPanel;
      let next = fn(current);
      const removed =
        current.tabs === next.tabs
          ? []
          : current.tabs.filter(
              (tab) => !next.tabs.some((item) => item.id === tab.id),
            );
      if (removed.length && next.toolViews) {
        const prefixes = removed.map(
          (tab) => "tab/[" + JSON.stringify(tab.id) + ",",
        );
        const toolViews = Object.fromEntries(
          Object.entries(next.toolViews).filter(
            ([slot]) => !prefixes.some((prefix) => slot.startsWith(prefix)),
          ),
        );
        next = { ...next, toolViews };
      }
      const leaving =
        next.active !== current.active ||
        (current.open && !next.open) ||
        removed.length > 0;
      if (
        leaving &&
        !guard.guard(
          () => {
            if ((get().scopes[ownerKey]?.key ?? "") === scopeKey)
              update(project, fn, isCurrent, onOpened);
          },
          undefined,
          removed.length
            ? {
                project,
                tabs: views(current, removed),
                get remaining() {
                  return remainingTabs(ownerKey, scopeKey, views(next));
                },
              }
            : undefined,
        )
      )
        return;
      set((state) => {
        const key = pathKey(project);
        const projects = {
          ...state.projects,
          [key]: next,
        };
        const scope = state.scopes[key]?.key;
        if (scope && !archived.has(scope)) {
          sessions.set(scope, next);
          persistPanels(storage, { [key]: next }, compatibility, scope);
        } else if (!scope) {
          for (const [path, layout] of Object.entries(projects))
            if (!state.scopes[path]?.key) overviews[path] = layout;
          persistPanels(storage, overviews, compatibility);
        }
        return { projects };
      });
      if (active && isCurrent()) onOpened?.();
    };
    /**
     * 通用开 tab：目标已存在→原位更新载荷并激活（占位保留）；
     * 目标不存在且激活 tab 是 new-tab 占位→原位替换（「+号打开占位、提交
     * 路径原位替换」）；否则追加到末尾。openedAt 记首次打开时间。
     */
    const openTab: RightPanelState["openTab"] = (project, tab, isCurrent, onOpened) =>
      update(project, (panel) => {
        const stamped: PanelTab = { ...tab, openedAt: Date.now() };
        if (panel.tabs.some((item) => item.id === tab.id)) {
          return {
            ...panel,
            open: true,
            active: tab.id,
            tabs: panel.tabs.map((item) =>
              item.id === tab.id
                ? { ...stamped, ...(tab.temporary && item.temporary !== tab.temporary ? {temporary: undefined} : {}), openedAt: item.openedAt ?? stamped.openedAt }
                : item,
            ),
          };
        }
        if (tab.temporary) {
          const at = panel.tabs.findIndex(item => item.temporary === tab.temporary);
          if (at >= 0) {
            const tabs = [...panel.tabs];
            tabs[at] = stamped;
            return {...panel, open:true, active:tab.id, tabs};
          }
        }
        if (panel.active === "new-tab") {
          const index = panel.tabs.findIndex((item) => item.kind === "new-tab");
          if (index >= 0) {
            const tabs = [...panel.tabs];
            tabs.splice(index, 1, stamped);
            return { ...panel, open: true, active: tab.id, tabs };
          }
        }
        return {
          ...panel,
          open: true,
          active: tab.id,
          tabs: [...panel.tabs, stamped],
        };
      }, isCurrent, onOpened);
    /** 关闭入栈（新→旧，cap 10）；new-tab 占位不入栈。 */
    const pushClosed = (
      panel: ProjectPanel,
      tabs: readonly PanelTab[],
    ): ProjectPanel["recentlyClosed"] => {
      const closed = tabs.filter((tab) => tab.kind !== "new-tab");
      if (closed.length === 0) return panel.recentlyClosed;
      const now = Date.now();
      return [
        ...closed.map((tab) => ({ tab:tab.temporary?{...tab,temporary:undefined}:tab, closedAt: now })),
        ...(panel.recentlyClosed ?? []),
      ].slice(0, RECENTLY_CLOSED_CAP);
    };
    return {
      projects: { ...overviews },
      scopes: {},
      selectScope(project, scope) {
        if (!active) return;
        const key = pathKey(project);
        const id = scope
          ? sessionKey(key, scope.agent, scope.owner ?? scope.session)
          : "";
        const selected = get().scopes[key];
        if ((selected?.key ?? "") === id) {
          // 同一份布局，背后换了一个会话：标签留着。
          if (scope && selected && selected.session !== scope.session)
            set((state) => ({
              scopes: { ...state.scopes, [key]: { ...selected, ...scope } },
            }));
          return;
        }
        if (!get().scopes[key]?.key)
          overviews[key] = get().projects[key] ?? emptyPanel;
        const panel = read(key, id);
        if (id && !archived.has(id)) sessions.set(id, panel);
        const visit = ++visitSequence;
        if (id) visits.set(id, visit);
        set((state) => ({
          scopes: {
            ...state.scopes,
            [key]: scope && { ...scope, key: id, archived: archived.has(id), visit },
          },
          projects: { ...state.projects, [key]: panel },
        }));
      },
      closingSession(project, scope) {
        const key = pathKey(project);
        const id = sessionKey(key, scope.agent, scope.session);
        return {
          project,
          tabs: views(read(key, id)),
          get remaining() {
            return remainingTabs(key, id, []);
          },
        };
      },
      setArchived(project, scope, value) {
        if (!active) return;
        const key = pathKey(project);
        const id = sessionKey(key, scope.agent, scope.session);
        if (value) archived.add(id);
        else archived.delete(id);
        sessions.delete(id);
        visits.delete(id);
        try {
          if (storage.getItem(id) !== null) storage.removeItem?.(id);
        } catch {
          /* 存储暂时不可用时仍要清空内存中的归档记录。 */
        }
        if (get().scopes[key]?.key === id) {
          const visit = ++visitSequence;
          visits.set(id, visit);
          set((state) => ({
            scopes: {
              ...state.scopes,
              [key]: { ...scope, key: id, archived: value, visit },
            },
            projects: { ...state.projects, [key]: emptyPanel },
          }));
        }
      },
      promoteDraft(project, agent, session) {
        if (!active) return;
        const key = pathKey(project);
        const draft = sessionKey(key, agent, null);
        const id = sessionKey(key, agent, session);
        const panel = read(key, draft);
        if (panel !== emptyPanel) {
          sessions.set(id, panel);
          persistPanels(storage, { [key]: panel }, compatibility, id);
          sessions.delete(draft);
          visits.delete(draft);
          try {
            storage.removeItem?.(draft);
          } catch {
            /* 保留已转正的内存布局。 */
          }
        }
        if (get().scopes[key]?.key === draft)
          get().selectScope(project, { agent, session });
      },
      resize: (project, ratio) =>
        update(project, (panel) => ({
          ...panel,
          sizeRatio: Math.min(0.9, Math.max(0.1, ratio)),
        })),
      setToolView: (project, tool, view, owner) => {
        if (!active) return;
        if (owner?.scope && visits.get(owner.scope) !== owner.visit) return;
        const key = pathKey(project);
        // React 会在目标会话已选中后卸载旧编辑器，最后的视图坐标仍归原标签。
        if (owner && (get().scopes[key]?.key ?? "") !== owner.scope) {
          const panel = owner.scope
            ? sessions.get(owner.scope)
            : overviews[key];
          if (
            !panel?.tabs.some((tab) => tab.id === owner.tab) ||
            panel.toolViews?.[tool] === view
          )
            return;
          const next = {
            ...panel,
            toolViews: { ...panel.toolViews, [tool]: view },
          };
          if (owner.scope) {
            sessions.set(owner.scope, next);
            persistPanels(storage, { [key]: next }, compatibility, owner.scope);
          } else {
            overviews[key] = next;
            persistPanels(storage, overviews, compatibility);
          }
          return;
        }
        if (
          owner &&
          !get().projects[key]?.tabs.some((tab) => tab.id === owner.tab)
        )
          return;
        if (get().projects[key]?.toolViews?.[tool] === view) return;
        update(project, (panel) => ({
          ...panel,
          toolViews: { ...panel.toolViews, [tool]: view },
        }));
      },
      tool: (project, id) => openTab(project, { id, kind: id }),
      open: (project) => update(project, (panel) => ({ ...panel, open: true })),
      collapse: (project) =>
        // 面板关闭自动退出完整视图的唯一出口：Esc / 遮罩 / ContextBar 开关全汇经此处。
        update(project, (panel) =>
          panel.fullView === undefined && !panel.open
            ? panel
            : { ...panel, open: false, fullView: undefined },
        ),
      activate: (project, id, isCurrent) =>
        update(project, (panel) => ({ ...panel, active: id, open: true }), isCurrent),
      openNewTab: (project) =>
        update(project, (panel) => ({
          ...panel,
          open: true,
          active: "new-tab",
          tabs: panel.tabs.some((tab) => tab.kind === "new-tab")
            ? panel.tabs
            : [
                ...panel.tabs,
                { id: "new-tab", kind: "new-tab", openedAt: Date.now() },
              ],
        })),
      openTab,
      pinTab: (project,id) => {
        if (!get().projects[pathKey(project)]?.tabs.some(t=>t.id===id && t.temporary)) return;
        update(project, panel=>({...panel,tabs:panel.tabs.map(t=>t.id===id?{...t,temporary:undefined}:t)}));
      },
      closeTab: (project, id) =>
        update(project, (panel) => {
          const index = panel.tabs.findIndex((tab) => tab.id === id);
          if (index < 0) return panel;
          const closed = panel.tabs[index]!;
          const tabs = panel.tabs.filter((_, at) => at !== index);
          return {
            ...panel,
            tabs,
            recentlyClosed: pushClosed(panel, [closed]),
            // 被关的是激活 tab → 优先激活右邻，末位才左落，无则起始页
            // （ZCode：Math.min(closingIndex, nextTabs.length - 1) 同款右落优先）。
            active:
              panel.active === id
                ? (tabs[index]?.id ?? tabs[index - 1]?.id ?? "")
                : panel.active,
          };
        }),
      closeOthers: (project, id) =>
        update(project, (panel) => {
          const keep = panel.tabs.find((tab) => tab.id === id);
          if (!keep) return panel;
          return {
            ...panel,
            tabs: [keep],
            active: id,
            recentlyClosed: pushClosed(
              panel,
              panel.tabs.filter((tab) => tab.id !== id),
            ),
          };
        }),
      closeAll: (project) =>
        update(project, (panel) => ({
          ...panel,
          tabs: [],
          active: "",
          recentlyClosed: pushClosed(panel, panel.tabs),
        })),
      moveTab: (project, id, toIndex) =>
        update(project, (panel) => {
          const from = panel.tabs.findIndex((tab) => tab.id === id);
          if (from < 0) return panel;
          const index = Math.max(0, Math.min(toIndex, panel.tabs.length - 1));
          if (index === from) return panel;
          const tabs = [...panel.tabs];
          const [moved] = tabs.splice(from, 1);
          tabs.splice(index, 0, moved!);
          return { ...panel, tabs };
        }),
      reopenClosed: (project, id) =>
        update(project, (panel) => {
          const entry = panel.recentlyClosed?.find(
            (item) => item.tab.id === id,
          );
          if (!entry) return panel;
          return {
            ...panel,
            open: true,
            active: entry.tab.id,
            // 恢复原标签引用，载荷由注册面板解释。
            tabs: panel.tabs.some((tab) => tab.id === entry.tab.id)
              ? panel.tabs
              : [...panel.tabs, entry.tab],
            recentlyClosed: panel.recentlyClosed?.filter(
              (item) => item.tab.id !== id,
            ),
          };
        }),
      fullViewOpen: (project, surface) =>
        update(project, (panel) => ({
          ...panel,
          fullView: {
            surface,
            floating: "collapsed",
          },
        })),
      fullViewPatch: (project, partial) =>
        update(project, (panel) =>
          panel.fullView
            ? { ...panel, fullView: { ...panel.fullView, ...partial } }
            : panel,
        ),
      fullViewExit: (project) =>
        update(project, (panel) =>
          panel.fullView ? { ...panel, fullView: undefined } : panel,
        ),
    };
  });
  const setState: StoreApi<RightPanelState>["setState"] = (state, replace) => {
    if (active) store.setState(state as RightPanelState, replace as true);
  };
  const view = createSnapshotView(store, (state) => state);
  return {
    store: { ...store, setState },
    snapshot: view.snapshot,
    dispose() {
      active = false;
      view.dispose();
      store.setState(emptyRightPanelState, true);
    },
  };
}
