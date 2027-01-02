/**
 * 终端页签 store（zustand）：页签数组 + 激活 id + 每页签的 spawn 错误。
 * 每个 Terminal 实例持有一组跨项目共享的页签。
 * 数据底座（纯函数）见 terminalTabState.ts，本模块只做薄封装。
 *
 * attachHandle 是 handle 的唯一写入口：TerminalSessionView spawn 成功后
 * 写入，页签壳层关闭页签时从被关页签读 handle 由 Terminal 服务释放 PTY。
 * closeShellTab 返回被关页签（而非在 store 内触 Tauri）——保持 store 纯 UI，
 * 收尾动作留在调用侧。
 */
import { createStore } from "zustand";
import type { TerminalTab, TerminalTabsSnapshot } from "../types.ts";
import type { HostStorage } from "../../host/types.ts";
import { asRecord } from "../../../shared/valueGuards.ts";

import {
  attachShellName as attachShellNamePure,
  closeShellTab as closeShellTabPure,
  createTerminalTabs,
  markExited as markExitedPure,
  openShellTab as openShellTabPure,
} from "./terminalTabState.ts";

interface TerminalTabState extends TerminalTabsSnapshot {
  openShellTab(this: void, project: string | null): void;
  closeShellTab(tabId: string): TerminalTab | null;
  setActiveTab(this: void, tabId: string): void;
  attachHandle(this: void, tabId: string, handle: number | null): void;
  attachShellName(this: void, tabId: string, shellName: string): void;
  markExited(this: void, tabId: string, exitCode: number | null): void;
  setConnectionError(this: void, tabId: string, message: string | null): void;
}

const storageKey = "aaw-desktop/layout/terminal-tabs.v1";

function restoreTabs(storage?: HostStorage) {
  const state = createTerminalTabs();
  try {
    const saved = asRecord(JSON.parse(storage?.getItem(storageKey) ?? "null"));
    if (!Array.isArray(saved?.projects)) return state;
    const projects: unknown[] = saved.projects;
    for (const [index, project] of projects.slice(0, 100).entries()) {
      if (
        project !== null &&
        (typeof project !== "string" || !project || project.length > 4096)
      )
        continue;
      const { tab } = openShellTabPure(
        state.tabs,
        project,
        `shell-${index + 1}`,
      );
      state.tabs.push({ ...tab, deferred: true });
    }
    const activeTabId =
      typeof saved.active === "number"
        ? (state.tabs[saved.active]?.id ?? null)
        : null;
    return {
      tabs: state.tabs,
      activeTabId: activeTabId ?? state.tabs[0]?.id ?? null,
    };
  } catch {
    // 损坏的布局快照回到空面板。
  }
  return state;
}

export function createTerminalTabStore(
  storage?: HostStorage,
  isExiting = () => false,
) {
  const initial = restoreTabs(storage);
  let active = true;
  let sequence = initial.tabs.reduce(
    (max, tab) => Math.max(max, Number(tab.id.slice(6))),
    0,
  );
  const store = createStore<TerminalTabState>((update, get) => {
    const set: typeof update = (patch) => {
      if (active) update(patch);
    };
    return {
      tabs: initial.tabs,
      activeTabId: initial.activeTabId,
      connectionErrors: {},

      openShellTab: (project) => {
        if (!active) return;
        const result = openShellTabPure(
          get().tabs,
          project,
          `shell-${++sequence}`,
        );
        set({ tabs: result.tabs, activeTabId: result.tab.id });
      },

      closeShellTab: (tabId) => {
        if (!active) return null;
        const result = closeShellTabPure(get().tabs, get().activeTabId, tabId);
        if (result.closed === null) {
          return null;
        }
        set((state) => {
          const connectionErrors = { ...state.connectionErrors };
          delete connectionErrors[tabId];
          return {
            tabs: result.tabs,
            activeTabId: result.activeTabId,
            connectionErrors,
          };
        });
        return result.closed;
      },

      setActiveTab: (tabId) => {
        if (get().activeTabId !== tabId) {
          set({ activeTabId: tabId });
        }
      },

      attachHandle: (tabId, handle) => {
        set((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.id === tabId && tab.handle !== handle
              ? { ...tab, handle }
              : tab,
          ),
        }));
      },

      attachShellName: (tabId, shellName) => {
        set((state) => ({
          tabs: attachShellNamePure(state.tabs, tabId, shellName),
        }));
      },

      markExited: (tabId, exitCode) => {
        set((state) => ({ tabs: markExitedPure(state.tabs, tabId, exitCode) }));
      },

      setConnectionError: (tabId, message) => {
        set((state) => {
          if (state.connectionErrors[tabId] === message) {
            return state;
          }
          const connectionErrors = { ...state.connectionErrors };
          if (message === null) {
            delete connectionErrors[tabId];
          } else {
            connectionErrors[tabId] = message;
          }
          return { connectionErrors };
        });
      },
    };
  });
  const snapshot = () => {
    const { tabs, activeTabId } = store.getState();
    return JSON.stringify({
      projects: tabs.map((tab) => tab.project),
      active: tabs.findIndex((tab) => tab.id === activeTabId),
    });
  };
  let previous = snapshot();
  const stop =
    storage &&
    store.subscribe((state, prior) => {
      if (
        isExiting() ||
        (state.tabs === prior.tabs && state.activeTabId === prior.activeTabId)
      )
        return;
      const value = snapshot();
      if (previous === value) return;
      try {
        storage.setItem(storageKey, value);
        previous = value;
      } catch {
        // 关闭前再次尝试保存。
      }
    });
  return {
    store,
    isActive: () => active,
    async checkpoint(this: void) {
      if (!storage) return;
      const value = snapshot();
      if (storage.setConfigurationItem)
        await storage.setConfigurationItem(storageKey, value);
      else storage.setItem(storageKey, value);
    },
    dispose() {
      active = false;
      stop?.();
      store.setState({ ...createTerminalTabs(), connectionErrors: {} });
    },
  };
}
