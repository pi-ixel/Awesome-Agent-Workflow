/** Supervisor 页面借用右侧边栏：看哪个项目、标签跟着对话、离开时还回去。 */
import { createStore } from "zustand/vanilla";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRightPanelStore } from "../../../src/plugins/workbench/layout/rightPanelStore.ts";
import { createNavigationGuard } from "../../../src/plugins/workbench/navigation/navigationGuard.ts";
import { createWorkbenchNavigation } from "../../../src/plugins/workbench/navigation/navigationStore.ts";
import type { Matter } from "../../../src/plugins/supervisor/matters/model.ts";
import {
  createPlace,
  progressPanel,
  runPanel,
} from "../../../src/plugins/supervisor/ui/place.ts";
import { createView } from "../../../src/plugins/supervisor/ui/view.ts";
import {
  formatRemoteProjectPath,
  pathKey,
} from "../../../src/shared/panelPaths.ts";
import { api, home, web } from "./harness.ts";

const docs = "D:/dev/docs";
const remote = formatRemoteProjectPath("box", "/srv/app");
const closing: (() => void)[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => closing.splice(0).forEach((close) => close()));

const matter = (id: string, ...projects: readonly string[]) =>
  ({
    id,
    works: projects.map((project, index) => ({ id: `w${index}`, project })),
  }) as unknown as Matter;

function setup(options: { readonly last?: string | null } = {}) {
  const last = options.last === undefined ? web : options.last;
  const guard = createNavigationGuard();
  const { store: navigation } = createWorkbenchNavigation(localStorage, guard);
  const { store: panels } = createRightPanelStore(localStorage, guard);
  if (last) navigation.getState().openView("project-conversation", last);
  const workspace = createStore(() => ({
    activePath: home,
    selectedPath: last,
    pinnedPaths: [docs],
    recentWorkspaces: [{ path: web }, { path: api }].filter(() => last),
    privatePaths: [home],
  }));
  if (!last) workspace.setState({ pinnedPaths: [] });
  const matters = createStore(() => ({
    items: [matter("m-1", api, web), matter("m-2", docs), matter("m-3")],
  }));
  const threads = createStore(() => ({}));
  const sessionOf: Record<string, string> = { main: "s-1", "m-1": "s-2" };
  const placeForeground = vi.fn();
  const openPath = vi.fn(() => Promise.resolve(true));
  const runs = createStore(() => ({ openedRun: null as string | null }));
  const view = createView(null);
  const place = createPlace({
    workbench: { navigation, panels, openPath },
    project: { projects: { workspace }, sessions: { placeForeground } },
    scheduledTasks: {
      store: runs,
      openRunDetails: (id: string) => {
        runs.setState({ openedRun: id });
        return Promise.resolve();
      },
      closeRunDetails: () => runs.setState({ openedRun: null }),
    },
    matters: { store: matters },
    threads: {
      store: threads,
      targetOf: (id: string) =>
        sessionOf[id]
          ? { workspacePath: home, agentKey: "a", sessionId: sessionOf[id] }
          : undefined,
    },
    view,
    home: () => home,
  } as unknown as Parameters<typeof createPlace>[0]);
  closing.push(() => place.dispose());
  return {
    place,
    navigation,
    panels,
    view,
    workspace,
    threads,
    sessionOf,
    runs,
    openPath,
    placeForeground,
    panelOf: (path: string) => panels.getState().projects[pathKey(path)],
    scopeOf: (path: string) => panels.getState().scopes[pathKey(path)],
  };
}

it("主对话看上次看的项目；离开时原来那页和布局都还在", () => {
  const { place, navigation, panels, scopeOf, panelOf, placeForeground } =
    setup();
  panels.getState().tool(web, "files");
  const leave = place.enter();
  expect(place.store.getState().project).toBe(web);
  expect(navigation.getState()).toMatchObject({
    contextPath: web,
    // 借用期间项目的会话页没有显示。
    viewId: null,
    borrowed: { viewId: "project-conversation", contextPath: web },
  });
  // 浏览器和轨迹要按会话自己的工作区找。
  expect(scopeOf(web)).toMatchObject({ session: "s-1", workspace: home });
  expect(placeForeground).toHaveBeenLastCalledWith({
    project: web,
    draftOwner: "main",
  });
  // 不带着项目页开着的标签。
  expect(panelOf(web)?.tabs).toEqual([]);
  panels.getState().tool(web, "git");
  leave();
  expect(navigation.getState()).toMatchObject({
    contextPath: web,
    viewId: "project-conversation",
    borrowed: null,
  });
  expect(panelOf(web)?.tabs).toMatchObject([{ kind: "files" }]);
});

it("事项看它自己的项目；每段对话记着各自的标签，换了会话也还在", () => {
  const { place, view, panels, panelOf, sessionOf, threads, scopeOf } = setup();
  place.enter();
  view.setState({ threadId: "m-1" });
  expect(place.store.getState()).toMatchObject({
    project: api,
    projects: [api, web],
  });
  panels.getState().tool(api, "git");
  view.setState({ threadId: "main" });
  expect(place.store.getState()).toMatchObject({ project: web, tab: null });
  view.setState({ threadId: "m-1" });
  expect(place.store.getState()).toMatchObject({ project: api, tab: "git" });
  // 上下文满了换一段：标签不动，浏览器跟到新的会话。
  sessionOf["m-1"] = "s-9";
  threads.setState({});
  expect(scopeOf(api)?.session).toBe("s-9");
  expect(panelOf(api)?.active).toBe("git");
});

it("换项目时面板接着开，看的还是同一样；没开面板时，默认的变了就跟着变", () => {
  const { place, panels, navigation, view, panelOf } = setup();
  const leave = place.enter();
  panels.getState().tool(web, "git");
  place.show(docs);
  expect(place.store.getState()).toMatchObject({ project: docs, tab: "git" });
  // 面板开着：回来还是它。
  leave();
  navigation.getState().openView("project-overview", api);
  const again = place.enter();
  expect(place.store.getState().project).toBe(docs);
  panels.getState().collapse(docs);
  view.setState({ threadId: "m-1" });
  view.setState({ threadId: "main" });
  expect(place.store.getState().project).toBe(api);
  expect(panelOf(docs)?.open).toBe(false);
  again();
});

it("从这里去了项目会话：不再改回去，面板让给那边", () => {
  const { place, navigation, panels, scopeOf } = setup();
  const leave = place.enter();
  panels.getState().tool(web, "git");
  navigation.getState().openView("project-conversation", api);
  expect(scopeOf(web)).toBeUndefined();
  leave();
  expect(navigation.getState()).toMatchObject({
    contextPath: api,
    viewId: "project-conversation",
    borrowed: null,
  });
});

it("正看着的项目被移除：换到还在的，离开后也不回到没有的那个", () => {
  const { place, navigation, workspace } = setup();
  const leave = place.enter();
  workspace.setState({
    selectedPath: null,
    recentWorkspaces: [{ path: api }],
  });
  navigation.getState().clearContextIf(web);
  expect(place.store.getState().project).toBe(docs);
  leave();
  expect(navigation.getState()).toMatchObject({
    contextPath: null,
    viewId: null,
  });
});

it("文件按本机和远程找项目；一个项目都没有时看它自己的目录", async () => {
  const { place, workspace, openPath } = setup({ last: remote });
  workspace.setState({ recentWorkspaces: [{ path: api }] });
  place.enter();
  expect(place.store.getState().project).toBe(remote);
  expect(place.projectFor("https://example.com")).toBe(remote);
  expect(place.projectFor(`${remote}/a.ts`)).toBe(remote);
  // 本机文件在远程项目里打不开，换到它所在的项目。
  await place.openPath(`${api}/src/a.py`, 3);
  expect(openPath).toHaveBeenCalledWith(
    api,
    `${api}/src/a.py`,
    3,
    undefined,
    {},
  );
  expect(place.store.getState().project).toBe(api);

  const empty = setup({ last: null });
  empty.place.enter();
  expect(empty.place.store.getState().project).toBe(home);
});

it("挨着看几件事的进展不用重新点开；关掉的不再自己打开", () => {
  const { place, view } = setup();
  view.setState({ threadId: "m-1" });
  place.enter();
  place.toggleProgress();
  expect(place.store.getState().tab).toBe(progressPanel);
  view.setState({ threadId: "m-2" });
  expect(place.store.getState()).toMatchObject({
    project: docs,
    tab: progressPanel,
  });
  place.toggleProgress();
  expect(place.store.getState().tab).toBeNull();
  view.setState({ threadId: "m-1" });
  view.setState({ threadId: "m-2" });
  expect(place.store.getState().tab).toBeNull();
  // 主对话没有进展。
  view.setState({ threadId: "m-1" });
  view.setState({ threadId: "main" });
  expect(place.store.getState().tab).toBeNull();
});

it("从通知打开一份结果：页面打开后展开；换去看别的就算看完了", async () => {
  const { place, panels, runs, view, panelOf } = setup();
  view.setState({ page: "inbox" });
  await place.openRun("run-1");
  place.enter();
  expect(place.store.getState().tab).toBe(runPanel);
  expect(panelOf(web)?.tabs).toMatchObject([
    { kind: runPanel, data: { runId: "run-1" } },
  ]);
  expect(runs.getState().openedRun).toBe("run-1");
  await place.openRun("run-2");
  expect(panelOf(web)?.tabs).toMatchObject([{ data: { runId: "run-2" } }]);
  panels.getState().tool(web, "git");
  expect(runs.getState().openedRun).toBeNull();
});
