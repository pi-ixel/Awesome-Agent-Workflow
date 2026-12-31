import { beforeEach, expect, it } from "vitest";
import { createRightPanelStore } from "../../../src/plugins/workbench/layout/rightPanelStore.ts";
import { createNavigationGuard } from "../../../src/plugins/workbench/navigation/navigationGuard.ts";

const project = "d:/sample";
const a = { agent: "codex", session: "a" };
const b = { agent: "codex", session: "b" };
const create = () =>
  createRightPanelStore(localStorage, createNavigationGuard());
beforeEach(() => localStorage.clear());

it("在同一项目切换会话并重启后，分别恢复标签和布局，旧布局仅在项目页", () => {
  const initial = create();
  const panels = initial.store.getState();
  panels.tool(project, "files");
  panels.selectScope(project, a);
  panels.tool(project, "files");
  panels.tool(project, "git");
  panels.moveTab(project, "git", 0);
  panels.fullViewOpen(project, "side-pane");
  panels.resize(project, 0.61);
  panels.selectScope(project, b);
  panels.tool(project, "browser");
  panels.collapse(project);
  initial.dispose();

  const restarted = create();
  const current = () => restarted.store.getState().projects[project];
  expect(current()?.active).toBe("files");
  restarted.store.getState().selectScope(project, b);
  expect(current()).toMatchObject({ open: false, tabs: [{ kind: "browser" }] });
  restarted.store.getState().selectScope(project, a);
  expect(current()).toMatchObject({
    open: true,
    sizeRatio: 0.61,
    active: "git",
    fullView: { surface: "side-pane" },
    tabs: [{ kind: "git" }, { kind: "files" }],
  });
  restarted.store.getState().selectScope(project, { ...a, agent: "other" });
  expect(current()).toMatchObject({ open: false, tabs: [] });
  restarted.store.getState().selectScope("d:/other", a);
  expect(restarted.store.getState().projects["d:/other"]).toMatchObject({
    open: false,
    tabs: [],
  });
  restarted.store.getState().selectScope(project);
  restarted.store.getState().closeAll(project);
  restarted.dispose();
  const secondRestart = create();
  expect(secondRestart.store.getState().projects[project]?.tabs).toEqual([]);
  secondRestart.dispose();
});

it("关闭后重开文件树不会复活已关闭的预览，其他工具位置不变", () => {
  const instance = create();
  const { store } = instance;
  const panels = store.getState();
  panels.selectScope(project, { ...a, session: "close" });
  panels.tool(project, "files");
  panels.tool(project, "git");
  const tree = "tab/" + JSON.stringify(["files", "preview/" + project]);
  const git = "tab/" + JSON.stringify(["git", "history/hash"]);
  panels.setToolView(project, tree, project + "/temp.ts");
  panels.setToolView(project, git, "abcde");
  panels.closeTab(project, "files");
  panels.tool(project, "files");
  const views = store.getState().projects[project]?.toolViews;
  expect([views?.[tree], views?.[git]]).toEqual([undefined, "abcde"]);
  instance.dispose();
});

it("重启后关闭最后一个可见文件，也计入尚未再次进入的会话", () => {
  const first = create();
  const before = first.store.getState();
  for (const scope of [a, b]) {
    before.selectScope(project, scope);
    before.openTab(project, {
      id: "file:d:/sample/f.ts",
      kind: "file",
      data: { path: "d:/sample/f.ts" },
    });
  }
  first.dispose();
  const second = create();
  const after = second.store.getState();
  after.selectScope(project, b);
  expect(
    after
      .closingSession(project, b)
      .remaining.some((tab) => tab.id === "file:d:/sample/f.ts"),
  ).toBe(true);
  second.dispose();
});
