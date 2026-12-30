import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createProjectSidebarState } from "../../../../src/plugins/project/ui/sidebarState.ts";
import { projectSidebarExpansionKey, projectSidebarViewKey } from "../../../../src/plugins/project/config.ts";
import { webviewStorage } from "../../../../src/plugins/host/storage/storage.ts";

let sidebar: ReturnType<typeof createProjectSidebarState>;
beforeEach(() => {
  localStorage.removeItem(projectSidebarViewKey);
  localStorage.removeItem(projectSidebarExpansionKey);
  sidebar = createProjectSidebarState(webviewStorage);
});
afterEach(() => sidebar.dispose());

it("保留项目展开默认值，用户覆盖与分页按项目隔离", () => {
  const state = sidebar.snapshot.getState();
  state.toggleExpanded("D:/demo");
  expect(sidebar.snapshot.getState().expandedOverrides["d:/demo"]).toBe(true);
  state.toggleExpanded("d:\\demo");
  expect(sidebar.snapshot.getState().expandedOverrides["d:/demo"]).toBe(false);
  state.toggleExpanded("D:/other", false);
  expect(sidebar.snapshot.getState().expandedOverrides["d:/other"]).toBe(true);
  state.expandSessionList("D:/demo");
  expect(sidebar.snapshot.getState().sessionListLimits).toEqual({
    "D:/demo": 10,
  });
  state.expandSessionList("D:/other");
  state.collapseSessionList("D:/demo");
  expect(sidebar.snapshot.getState().sessionListLimits).toEqual({
    "D:/demo": 5,
    "D:/other": 10,
  });
});

it("新建面板支持切换与幂等关闭，从最近会话返回项目视角", () => {
  const state = sidebar.snapshot.getState();
  state.setTreeViewMode("sessions");
  state.toggleAddPanel();
  expect(sidebar.snapshot.getState()).toMatchObject({
    treeViewMode: "projects",
    isAddPanelOpen: true,
  });
  state.toggleAddPanel();
  expect(sidebar.snapshot.getState().isAddPanelOpen).toBe(false);
  state.toggleAddPanel();
  state.closeAddPanel();
  state.closeAddPanel();
  expect(sidebar.snapshot.getState().isAddPanelOpen).toBe(false);
});

it("重启恢复视角和手动展开状态，临时定位与分页不保存", () => {
  const state = sidebar.snapshot.getState();
  state.toggleAddPanel();
  state.setTreeViewMode("sessions");
  state.toggleExpanded("D:/demo");
  state.expandSessionList("D:/demo");
  state.toggleExpanded("D:/other", true);
  state.revealProject("D:/other");
  expect(sidebar.snapshot.getState().revealedPath).toBe("d:/other");
  expect(localStorage.getItem(projectSidebarViewKey)).toBe("sessions");
  expect(sidebar.snapshot).not.toHaveProperty("setState");
  const observer = vi.fn();
  sidebar.snapshot.subscribe(observer);
  sidebar.dispose();
  state.setTreeViewMode("projects");
  expect(observer).not.toHaveBeenCalled();
  expect(localStorage.getItem(projectSidebarViewKey)).toBe("sessions");

  sidebar = createProjectSidebarState(webviewStorage);
  expect(sidebar.snapshot.getState()).toMatchObject({
    treeViewMode: "sessions",
    isAddPanelOpen: false,
    sessionListLimits: {},
    expandedOverrides: { "d:/demo": true, "d:/other": false },
    revealedPath: null,
  });
  sidebar.snapshot.getState().setTreeViewMode("projects");
  expect(localStorage.getItem(projectSidebarViewKey)).toBe("projects");
});

it("非法持久化视角回落到项目列表", () => {
  localStorage.setItem(projectSidebarViewKey, "bogus");
  sidebar.dispose();
  sidebar = createProjectSidebarState(webviewStorage);
  expect(sidebar.snapshot.getState().treeViewMode).toBe("projects");
});
