import { getAllByHint, getByHint, queryByHint } from "../../../helpers/hintQueries.ts";
import { vi } from "vitest";
import { bindTestLayout, useRightPanelStore, useWorkbenchUiStore } from "../../../helpers/layout.ts";
import { useSessionStore } from "../../../helpers/foreground.ts";
import { createTestProjectIndexes } from "../../../helpers/projectIndexes.ts";
import { createTestProjectWorkbench } from "../../../helpers/projectWorkbench.tsx";
import { sessionPinKey } from "../../../../src/plugins/project/sessions/sessionPin.ts";
import { formatRemoteProjectPath, newProjectPath, pathKey } from "../../../../src/shared/panelPaths.ts";
import { webviewStorage } from "../../../../src/plugins/host/storage/storage.ts";
/**
 * 项目树（左栏）测试：冷启动空态（无任何已知项目时给一行添加指引）；
 * 置顶分组（会话和项目共享折叠开关）与置顶菜单；会话子节点分页呈现
 * （默认最近 5 条 + 「加载更多」逐页纳新）。树行交互与徽标见 workbench 级
 * 测试（workbench.test.tsx 经 App 集成渲染）。
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProjectTree } from "../../../../src/plugins/project/ui/ProjectTree.tsx";
import { useProject } from "../../../../src/plugins/project/ui/bindings/projectView.tsx";
import type { ProjectExtension } from "../../../../src/plugins/project/service.ts";
import { createTestWorkspace } from "../../../helpers/workspace.ts";
const useWorkspaceStore = createTestWorkspace();

let indexes: ReturnType<typeof createTestProjectIndexes>;
let fixture: ReturnType<typeof createTestProjectWorkbench>;

const PATH = "D:/dev/pager";

beforeEach(() => {
  window.localStorage.clear();
  indexes = createTestProjectIndexes();
  fixture = createTestProjectWorkbench({ sessions: indexes, projects: { workspace: useWorkspaceStore } });
  fixture.sidebar.setState({ expandedOverrides: { [pathKey(PATH)]: true } });
  bindTestLayout(fixture.workbench);
  useWorkspaceStore.setState({
    selectedPath: null,
    activePath: null,
    recentWorkspaces: [],
    projectFolders: {},
    pinnedPaths: [],
    pinnedSessions: [],
  });
  useSessionStore.setState({ sessionsByPath: {}, agentKey: undefined });
  useWorkbenchUiStore.setState({
    contextPath: null,
    viewId: "project-overview",
  });
  useRightPanelStore.setState({ projects: {} });
});

afterEach(() => {
  bindTestLayout(undefined);
  fixture.dispose();
  indexes.dispose();
});

it("离线远程项目只保存显示名，失败可重试，清空后恢复主目录名", async () => {
  const primary = formatRemoteProjectPath("root", "/workspace/server");
  const path = newProjectPath(primary);
  const related = [formatRemoteProjectPath("child", "/workspace/shared")];
  const name = "远程分组";
  const key = pathKey(path);
  const current = {
    [key]: { name, relatedPaths: related },
    [pathKey(primary)]: { name: "另一个项目", relatedPaths: [] },
  };
  useWorkspaceStore.setState({
    recentWorkspaces: [path, primary].map((path) => ({ path, lastOpenedAt: "now" })),
    projectFolders: current,
  });
  const commit = vi.spyOn(webviewStorage, "setConfigurationItems")
    .mockRejectedValueOnce(new Error("配置写入失败"));
  try {
    const user = userEvent.setup();
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const row = screen.getByRole("button", { name });
    const openRename = async () => {
      fireEvent.contextMenu(row);
      await user.click(screen.getByRole("menuitem", { name: "重命名项目" }));
      return screen.getByRole("dialog", { name: "重命名项目" });
    };
    const dialog = await openRename();
    const input = within(dialog).getByRole("textbox", { name: "项目名称" });
    expect(input).toHaveValue(name);
    await user.clear(input);
    await user.type(input, "  另一个项目  ");
    await user.keyboard("{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("配置写入失败");
    expect(input).toHaveValue("  另一个项目  ");
    expect(useWorkspaceStore.getState().projectFolders).toEqual(current);

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(screen.getAllByRole("button", { name: "另一个项目" })).toHaveLength(2);
    const changes = commit.mock.calls.at(-1)?.[0];
    expect(Object.keys(changes ?? {})).toEqual(["aaw-desktop/workspace/v1"]);
    expect(useWorkspaceStore.getState().projectFolders?.[key])
      .toEqual({ name: "另一个项目", relatedPaths: related });

    const resetDialog = await openRename();
    await user.clear(within(resetDialog).getByRole("textbox", { name: "项目名称" }));
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "server" });
    act(() => useWorkspaceStore.getState().hydrateFromStorage());
    expect(useWorkspaceStore.getState().projectFolders?.[key])
      .toEqual({ name: "server", relatedPaths: related });
    expect(useWorkspaceStore.getState().projectFolders?.[pathKey(primary)])
      .toEqual(current[pathKey(primary)]);
  } finally {
    commit.mockRestore();
  }
});

it("已有本机会话的项目直接显示列表，并请求后台更新", () => {
  useWorkspaceStore.setState({
    recentWorkspaces: [{ path: PATH, lastOpenedAt: "now" }],
  });
  indexes.catalog.setState({
    sessionsByPath: { [PATH]: [{ id: "local", title: "本机会话", updatedAt: null }] },
  });
  const preloadSessionList = vi.fn(() => Promise.resolve());
  const local = createTestProjectWorkbench({
    sessions: { ...indexes, preloadSessionList },
    projects: { workspace: useWorkspaceStore },
  });
  try {
    local.sidebar.setState({ expandedOverrides: { [pathKey(PATH)]: true } });
    render(<ProjectTree />, { wrapper: local.Wrapper });
    expect(screen.getByText("本机会话")).toBeVisible();
    expect(preloadSessionList).toHaveBeenCalledExactlyOnceWith(PATH);
  } finally {
    local.dispose();
  }
});

it("打开另一个置顶项目时保持项目块和原有行实例", () => {
  const other = "D:/dev/second-prj";
  fixture.sidebar.setState({ expandedOverrides: { [pathKey(PATH)]: true, [pathKey(other)]: true } });
  useWorkspaceStore.setState({
    pinnedPaths: [PATH, other],
    recentWorkspaces: [
      { path: PATH, lastOpenedAt: "2026-11-25T10:00:00Z" },
      { path: other, lastOpenedAt: "2026-11-25T09:00:00Z" },
    ],
  });
  const rows = {
    [PATH]: [{ id: "a", title: "第一页", updatedAt: null }],
    [other]: [{ id: "b", title: "第二页", updatedAt: null }],
  };
  indexes.catalog.setState({ sessionsByPath: rows });
  render(<ProjectTree />, { wrapper: fixture.Wrapper });
  const band = screen.getByLabelText("置顶");
  const before = Array.from(band.children);
  act(() => {
    useWorkspaceStore.getState().openWorkspace(other);
    useWorkbenchUiStore.setState({ contextPath: other, viewId: "session" });
  });
  expect(Array.from(band.children)).toEqual(before);
  expect(band.children[0]).toHaveTextContent("第一页");
  expect(band.children[1]).toHaveTextContent("第二页");
});

it("路由变化时保留折叠，定位目标会话时只展开目标项目", () => {
  fixture.sidebar.setState({ expandedOverrides: {} });
  const other = "D:/dev/second-prj";
  useWorkspaceStore.setState({
    activePath: PATH,
    recentWorkspaces: [PATH, other].map((path) => ({ path, lastOpenedAt: "now" })),
  });
  indexes.catalog.setState({
    sessionsByPath: {
      [PATH]: [{ id: "a", title: "第一个会话", updatedAt: null }],
      [other]: [{ id: "b", title: "第二个会话", updatedAt: null }],
    },
  });
  useSessionStore.setState({ activeSessionId: "a", openingSessionId: null });
  useWorkbenchUiStore.setState({ viewId: "session", contextPath: PATH });
  render(<ProjectTree />, { wrapper: fixture.Wrapper });
  const toggle = (path: string) =>
    getByHint(document.body, path).closest("li")!.querySelector<HTMLElement>("[aria-expanded]")!;
  expect(toggle(PATH)).toHaveAttribute("aria-expanded", "false");
  expect(toggle(other)).toHaveAttribute("aria-expanded", "false");
  act(() => useWorkbenchUiStore.setState({ contextPath: other }));
  expect(toggle(other)).toHaveAttribute("aria-expanded", "false");
  act(() => fixture.sidebar.getState().revealProject(other));
  expect(toggle(other)).toHaveAttribute("aria-expanded", "true");
  expect(toggle(PATH)).toHaveAttribute("aria-expanded", "false");
});

it("切换时只有最新点击的会话高亮，加载取消后恢复原会话", () => {
  useWorkspaceStore.setState({
    activePath: PATH,
    recentWorkspaces: [{ path: PATH, lastOpenedAt: "now" }],
  });
  indexes.catalog.setState({
    agentKey: "A",
    sessionsByPath: {
      [PATH]: ["甲", "乙", "丙"].map((id) => ({ id, title: id, updatedAt: null })),
    },
  });
  useSessionStore.setState({ agentKey: "A", activeSessionId: "甲", openingSessionId: null });
  useWorkbenchUiStore.setState({ viewId: "session", contextPath: PATH });
  const { container } = render(<ProjectTree />, { wrapper: fixture.Wrapper });
  const selected = () => Array.from(
    container.querySelectorAll('[data-selection-key] [aria-current="true"]'),
    (button) => button.textContent,
  );
  expect(selected()).toEqual(["甲"]);
  act(() => useSessionStore.getState().beginOpenSession("乙"));
  expect(selected()).toEqual(["乙"]);
  act(() => useSessionStore.getState().beginOpenSession("丙"));
  act(() => useSessionStore.getState().endOpenSession("乙"));
  expect(selected()).toEqual(["丙"]);
  act(() => useSessionStore.getState().endOpenSession("丙"));
  expect(selected()).toEqual(["甲"]);
});

it("按目录 Agent 显示徽标和置顶，不混用同 ID 或旧版未归属记录", () => {
  useWorkspaceStore.setState({
    recentWorkspaces: [{ path: PATH, lastOpenedAt: "now" }],
    pinnedSessions: [
      sessionPinKey(PATH, "same", "A"),
      sessionPinKey(PATH, "legacy"),
    ],
  });
  const list = {
    [PATH]: [{ id: "same", title: "Shared ID", updatedAt: null }],
  };
  indexes.catalog.setState({ agentKey: "B", sessionsByPath: list });
  useSessionStore.setState({
    agentKey: "A",
    activeSessionId: "same",
    sessionsByPath: list,
  });
  useWorkbenchUiStore.setState({ viewId: "session", contextPath: PATH });
  indexes.activity.getState().update({
    agentKey: "A",
    project: PATH,
    sessionId: "same",
    status: "running",
    unread: false,
    pending: 0,
  });
  indexes.activity.getState().update({
    agentKey: "B",
    project: PATH,
    sessionId: "same",
    status: "completed",
    unread: true,
    pending: 0,
  });
  const { container } = render(<ProjectTree />, { wrapper: fixture.Wrapper });
  expect(screen.queryByLabelText("置顶任务")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("运行中")).not.toBeInTheDocument();
  expect(screen.getByLabelText("已完成，未查看")).toBeInTheDocument();
  expect(container.querySelector('[aria-current="true"]')).toBeNull();
  act(() => {
    indexes.catalog.setState({ agentKey: "A" });
  });
  expect(screen.getByLabelText("置顶任务")).toBeInTheDocument();
  expect(within(screen.getByLabelText("置顶任务")).getByRole("img", { name: "运行中" })).toBeInTheDocument();
  expect(screen.queryByLabelText("已完成，未查看")).not.toBeInTheDocument();
  // Restore the default demo store's owner for other component tests.
  act(() => {
    useSessionStore.setState({ agentKey: undefined });
  });
});

it("折叠项目优先显示未读完成，全部查看后回退到运行状态", () => {
  useWorkspaceStore.setState({
    recentWorkspaces: [{ path: PATH, lastOpenedAt: "now" }],
  });
  const sessions = Array.from({ length: 12 }, (_, index) => ({
    id: `session-${index}`,
    title: `会话 ${index}`,
    updatedAt: null,
  }));
  indexes.catalog.setState({ agentKey: "A", sessionsByPath: { [PATH]: sessions } });
  indexes.registerSessionGroups().publish(PATH, [{
    id: "workflow",
    title: "工作流",
    status: "completed",
    members: [{ sessionId: "group-session", title: "工作流会话" }],
  }]);
  const activity = indexes.activity.getState();
  const record = (sessionId: string, status: "completed" | "running", agentKey = "A") =>
    activity.update({
      project: PATH,
      agentKey,
      sessionId,
      status,
      unread: status === "completed",
      pending: 0,
    });
  record("session-0", "running");
  record("session-10", "completed");
  record("group-session", "completed");
  record("session-1", "completed", "B");
  render(<ProjectTree />, { wrapper: fixture.Wrapper });
  const toggle = screen.getByRole("button", { name: "pager" });
  const header = within(toggle.parentElement!);
  const completion = () => header.queryByLabelText("已完成，未查看");
  const running = () => header.queryByRole("img", { name: "运行中" });

  expect(screen.queryByText("会话 10")).not.toBeInTheDocument();
  expect(completion()).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(completion()).toBeInTheDocument();
  expect(running()).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(completion()).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(completion()).toBeInTheDocument();
  act(() => activity.read(PATH, "session-10", "A"));
  expect(completion()).toBeInTheDocument();
  act(() => activity.read(PATH, "group-session", "A"));
  expect(completion()).not.toBeInTheDocument();
  expect(running()).toBeInTheDocument();
  act(() => record("session-0", "completed"));
  expect(completion()).toBeInTheDocument();
  act(() => activity.read(PATH, "session-0", "A"));
  expect(completion()).not.toBeInTheDocument();
  expect(running()).not.toBeInTheDocument();
});

describe("ProjectTree 查看文件快捷入口", () => {
  it("同项目保留会话，重复点击复用文件页签和侧栏尺寸", () => {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      selectedPath: PATH,
      activePath: PATH,
    });
    useWorkbenchUiStore.setState({ contextPath: PATH, viewId: "session" });
    useRightPanelStore.getState().tool(PATH, "files");
    useRightPanelStore.getState().resize(PATH, 0.55);
    useRightPanelStore.getState().tool(PATH, "git");
    useRightPanelStore.getState().collapse(PATH);
    render(<ProjectTree />, { wrapper: fixture.Wrapper });

    const button = screen.getByRole("button", { name: "浏览项目文件" });
    const folder = screen.getByRole("button", { name: "pager" }).querySelector("svg");
    expect(folder).toHaveClass("ui-icon-16", "text-ink-subtle");
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.textContent).toBe("");
    fireEvent.click(button);
    fireEvent.click(button);

    expect(useWorkbenchUiStore.getState()).toMatchObject({
      contextPath: PATH,
      viewId: "session",
    });
    const panel = useRightPanelStore.getState().projects[pathKey(PATH)];
    expect(panel).toMatchObject({ open: true, active: "files", sizeRatio: 0.55 });
    expect(panel?.tabs.map((tab) => tab.kind)).toEqual(["files", "git"]);
  });

  it("跨项目切换上下文并打开文件侧栏，保留原项目面板与连接归属", () => {
    const other = "D:/dev/other";
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      selectedPath: other,
      activePath: other,
    });
    useWorkbenchUiStore.setState({ contextPath: other, viewId: "session" });
    useRightPanelStore.getState().tool(other, "git");
    const originalPanel =
      useRightPanelStore.getState().projects[pathKey(other)];
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    fireEvent.click(screen.getByRole("button", { name: "浏览项目文件" }));

    expect(useWorkspaceStore.getState()).toMatchObject({
      selectedPath: PATH,
      activePath: other,
    });
    expect(useWorkbenchUiStore.getState()).toMatchObject({
      contextPath: PATH,
      viewId: "project-overview",
    });
    expect(useRightPanelStore.getState().projects[pathKey(PATH)]).toMatchObject(
      {
        open: true,
        active: "files",
        tabs: [expect.objectContaining({ kind: "files" })],
      },
    );
    expect(useRightPanelStore.getState().projects[pathKey(other)]).toBe(
      originalPanel,
    );
  });
});

describe("ProjectTree 扩展按钮", () => {
  /** 没有扩展时树上不出现扩展按钮。 */
  it("未装配扩展时没有这个按钮", () => {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      selectedPath: PATH,
      activePath: PATH,
    });
    useWorkbenchUiStore.setState({ contextPath: PATH, viewId: "session" });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(screen.queryByRole("button", { name: "工作流" })).toBeNull();
  });

  it("点击后先切到项目总览，再交给扩展（工作流：打开右栏并落到工作流库）", () => {
    const launches: string[] = [];
    // 最小扩展：组件只用 treeAction（渲染时现取，不订阅）。
    const view = { treeAction: { label: "工作流", hint: "打开工作流", Icon: () => null, run: (project: string) => { launches.push(project); } } } as unknown as ProjectExtension;
    const extension = {
      getState: () => ({ view }),
      getInitialState: () => ({ view: undefined }),
      subscribe: () => () => {},
    };
    fixture.register({
      sessions: indexes,
      projects: { workspace: useWorkspaceStore },
      extension,
    });
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      selectedPath: PATH,
      activePath: PATH,
    });
    useWorkbenchUiStore.setState({ contextPath: PATH, viewId: "session" });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "工作流" }));

    expect(useWorkbenchUiStore.getState()).toMatchObject({
      contextPath: PATH,
      viewId: "project-overview",
    });
    expect(launches).toEqual([PATH]);
  });
});

describe("ProjectTree 冷启动空态", () => {
  it("无任何项目时「项目」分组头恒在（含段头【+】），树体给一行添加指引", () => {
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(
      screen.getByText("还没有项目，点分组标题行的 ＋ 添加"),
    ).toBeInTheDocument();
    const triggers = screen.getAllByRole("button", {
      name: "新建会话或添加项目",
    });
    expect(triggers).toHaveLength(1);
    expect(triggers[0]).toBeEnabled();
    // 「项目」分组头恒在（ZCode WorkspacePurposeSection 结构），空组
    // 只是没有行；「收藏」分组已退役（置顶语义迁移，见 workspaceStore）
    expect(screen.getByLabelText("项目")).toBeInTheDocument();
    expect(screen.queryByLabelText("收藏")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "置顶" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("置顶")).not.toBeInTheDocument();
  });

  it("项目树内容提供顶部新建行", () => {
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(
      screen.getByRole("button", { name: "新建会话" }),
    ).toBeInTheDocument();
  });

  it("分组头 chevron：点击收起/展开本组行（行消失，分组头保留）", async () => {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      pinnedPaths: [],
    });
    indexes.catalog.setState({
      sessionsByPath: {
        [PATH]: [{ id: "s-1", title: "会话 · 甲", updatedAt: null }],
      },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const recent = screen.getByLabelText("项目");
    // 分组头本身承载开合（aria-expanded 随点击翻转）
    const toggle = within(recent).getByRole("button", { name: "项目" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(getByHint(recent, PATH)).toBeInTheDocument();

    // 收起：行消失，分组头保留且 aria-expanded 翻 false
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(
      queryByHint(screen.getByLabelText("项目"), PATH),
    ).not.toBeInTheDocument());

    // 再展开：行回来
    await userEvent.click(toggle);
    expect(
      getByHint(screen.getByLabelText("项目"), PATH),
    ).toBeInTheDocument();
  });
});

describe("ProjectTree 置顶带", () => {
  it("置顶分组的项目列表按置顶顺序排布", () => {
    const pathA = "D:/dev/aaa";
    const pathB = "D:/dev/bbb";
    useWorkspaceStore.setState({
      recentWorkspaces: [
        { path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" },
        { path: pathA, lastOpenedAt: "2026-10-22T10:00:00Z" },
        { path: pathB, lastOpenedAt: "2026-10-21T10:00:00Z" },
      ],
      pinnedPaths: [PATH, pathB],
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const band = screen.getByLabelText("置顶");
    expect(band.tagName).toBe("UL");
    // 置顶顺序独立于最近打开时间。
    const titles = getAllByHint(band, /D:\/dev/)
      .map((el) => el.getAttribute("data-hint"));
    expect(titles).toEqual([PATH, pathB]);
    // 「项目」只剩未置顶项目
    expect(
      getByHint(screen.getByLabelText("项目"), pathA),
    ).toBeInTheDocument();
    expect(
      queryByHint(screen.getByLabelText("项目"), PATH),
    ).not.toBeInTheDocument();
  });

  it("置顶项目悬停文件夹时显示展开箭头；菜单「取消置顶」带 PinOff 图标", () => {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      pinnedPaths: [PATH],
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const row = getByHint(screen.getByLabelText("置顶"), PATH);
    // 行根挂命名组（ZCode ProjectNodeContent 的 group/project-row 同名）
    expect(row.closest("div")?.className).toContain("group/project-row");
    // 仅在文件夹上悬停时替换为箭头。
    const slot = row.querySelector("span[aria-hidden='true']");
    expect(slot).not.toBeNull();
    const folderWrapper = slot!.querySelector("span");
    expect(folderWrapper?.className).toContain(
      "group-hover/glyph:invisible",
    );
    const chevron = slot!.querySelector("svg.invisible");
    expect(chevron?.getAttribute("class")).toContain(
      "group-hover/glyph:visible",
    );
    // 菜单「取消置顶」的图标是 pin-off（4 段 path，含对角删除线）
    fireEvent.contextMenu(row);
    const menu = screen.getByRole("menu", { name: "项目菜单" });
    const unpinItem = within(menu).getByRole("menuitem", { name: "取消置顶" });
    expect(
      unpinItem.querySelector("svg")?.querySelectorAll("path"),
    ).toHaveLength(4);
  });

  it("未置顶行的菜单是「置顶」（pin 图标 2 段 path），点击后行进置顶带", async () => {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      pinnedPaths: [],
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const row = getByHint(screen.getByLabelText("项目"), PATH);
    fireEvent.contextMenu(row);
    const menu = screen.getByRole("menu", { name: "项目菜单" });
    const pinItem = within(menu).getByRole("menuitem", { name: "置顶" });
    expect(pinItem.querySelector("svg")?.querySelectorAll("path")).toHaveLength(
      2,
    );
    await userEvent.click(pinItem);
    expect(
      getByHint(screen.getByLabelText("置顶"), PATH),
    ).toBeInTheDocument();
  });
});

describe("ProjectTree 置顶任务带（会话级置顶，ZCode TID_PROJECT_PINNED_TASKS）", () => {
  function seedSessions() {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      pinnedPaths: [],
      pinnedSessions: [],
    });
    indexes.catalog.setState({
      sessionsByPath: {
        [PATH]: [
          { id: "s-1", title: "会话 · 甲", updatedAt: null },
          { id: "s-2", title: "会话 · 乙", updatedAt: null },
        ],
      },
    });
  }

  it("菜单和行尾置顶只保留一行，新增时打开折叠的分组，取消后回到原项目", async () => {
    seedSessions();
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const first = () => screen.getByRole("button", { name: /会话 · 甲/ });
    fireEvent.contextMenu(first());
    await userEvent.click(screen.getByRole("menuitem", { name: "置顶" }));
    const band = screen.getByLabelText("置顶任务");
    expect(getByHint(band, PATH)).toBeInTheDocument();
    expect(band).toContainElement(first());
    await userEvent.click(screen.getByRole("button", { name: "置顶", expanded: true }));
    const second = screen.getByRole("button", { name: /会话 · 乙/ });
    await userEvent.click(within(second.closest("li")!).getByRole("button", { name: "置顶会话" }));
    expect(screen.getByRole("button", { name: "置顶", expanded: true })).toBeVisible();
    expect(screen.getAllByRole("button", { name: /会话 · 乙/ })).toHaveLength(1);
    fireEvent.contextMenu(first());
    await userEvent.click(screen.getByRole("menuitem", { name: "取消置顶" }));
    expect(screen.getByLabelText("置顶任务")).not.toContainElement(first());
    expect(first()).toBeVisible();
  });

  it("带序 = 置顶先后（最新在前）；带行按钮「取消置顶」即离带", async () => {
    seedSessions();
    useWorkspaceStore.setState({
      pinnedSessions: [
        `${PATH.toLowerCase()}\u0000s-2`,
        `${PATH.toLowerCase()}\u0000s-1`,
      ],
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const band = screen.getByLabelText("置顶任务");
    const titles = within(band)
      .getAllByText(/^会话 · /)
      .map((el) => el.textContent);
    expect(titles).toEqual(["会话 · 乙", "会话 · 甲"]);

    const row = within(band).getByText("会话 · 乙");
    await userEvent.click(
      within(row.closest("li")!).getByRole("button", { name: "取消置顶会话" }),
    );
    expect(
      within(screen.getByLabelText("置顶任务")).queryByText("会话 · 乙"),
    ).not.toBeInTheDocument();
  });

  it("带在项目级置顶带之上（ZCode project-sidebar 的两带同序）；无置顶会话不渲染", () => {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      pinnedPaths: [PATH],
      pinnedSessions: [`${PATH.toLowerCase()}\u0000s-1`],
    });
    indexes.catalog.setState({
      sessionsByPath: {
        [PATH]: [{ id: "s-1", title: "会话 · 甲", updatedAt: null }],
      },
    });
    const { container } = render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const taskBand = screen.getByLabelText("置顶任务");
    const projectBand = screen.getByLabelText("置顶");
    expect(
      taskBand.compareDocumentPosition(projectBand) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    const fold = screen.getByRole("button", { name: "置顶", expanded: true });
    fireEvent.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(taskBand.closest("[data-open]")).toBe(projectBand.closest("[data-open]"));
    expect(taskBand.closest("[data-open]")).toHaveAttribute("data-open", "false");
    fireEvent.click(fold);

    // 无置顶会话：带不渲染（project-sidebar 同款——空带不存在）
    act(() => {
      useWorkspaceStore.setState({ pinnedSessions: [] });
    });
    expect(container.querySelector('[aria-label="置顶任务"]')).toBeNull();
  });
});

describe("ProjectTree 会话子节点分页", () => {
  /** 12 条会话（s-12 … s-01，s-12 更新时间最新）。 */
  const twelve = Array.from({ length: 12 }, (_, index) => {
    const n = 12 - index;
    return {
      id: `s-${String(n).padStart(2, "0")}`,
      title: `会话 ${String(n).padStart(2, "0")}`,
      updatedAt: `2026-10-${String(n).padStart(2, "0")}T10:00:00Z`,
    };
  });

  function seedProject(
    sessions: ReadonlyArray<{
      id: string;
      title: string;
      updatedAt: string;
    }>,
  ) {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      pinnedPaths: [],
    });
    indexes.catalog.setState({ sessionsByPath: { [PATH]: [...sessions] } });
  }

  it("默认只呈现最近 5 条，按钮标注剩余条数；逐页纳新直到全量", async () => {
    seedProject(twelve);
    const user = userEvent.setup();
    render(<ProjectTree />, { wrapper: fixture.Wrapper });

    // 默认 5 条（列表顺序即呈现顺序），第 6 条起不渲染
    expect(screen.getByRole("button", { name: /会话 12/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /会话 08/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /会话 07/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "再显示 5 条 剩余 7" }),
    ).toBeVisible();

    // 第一页：5 → 10
    await user.click(
      screen.getByRole("button", { name: "再显示 5 条 剩余 7" }),
    );
    expect(screen.getByRole("button", { name: /会话 03/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /会话 02/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "再显示 2 条 剩余 2" }),
    ).toBeVisible();

    // 第二页：10 → 12，收起后恢复第一页
    await user.click(
      screen.getByRole("button", { name: "再显示 2 条 剩余 2" }),
    );
    expect(screen.getByRole("button", { name: /会话 01/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "收起至最近 5 条 共 12 条" }));
    expect(screen.queryByRole("button", { name: /会话 07/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再显示 5 条 剩余 7" })).toBeVisible();
    // 模型 a：「＋ 新会话」灰行移除，新建走行尾动作栏图标
    expect(
      screen.queryByRole("button", { name: "新会话（pager）" }),
    ).not.toBeInTheDocument();
  });

  it("不超过一页时全量呈现，无加载更多按钮", () => {
    seedProject(twelve.slice(0, 5));
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(screen.getByRole("button", { name: /会话 12/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /会话 08/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /再显示|收起至最近/ }),
    ).not.toBeInTheDocument();
  });
});

describe("ProjectTree 会话归档（本机覆盖层）", () => {
  function seedTwoSessions(): void {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      pinnedPaths: [],
    });
    indexes.catalog.setState({
      sessionsByPath: {
        [PATH]: [
          {
            id: "s-keep",
            title: "保留会话",
            updatedAt: "2026-10-02T10:00:00Z",
          },
          {
            id: "s-hide",
            title: "归档会话",
            updatedAt: "2026-10-01T10:00:00Z",
          },
        ],
      },
    });
  }

  it("归档的会话从项目树与会话视角隐藏；数据层缓存保持完整（铁律）", () => {
    seedTwoSessions();
    void indexes.archive.getState().archiveSession(PATH, "s-hide");
    fixture.sidebar.setState({ treeViewMode: "projects" });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(screen.getByRole("button", { name: /保留会话/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /归档会话/ }),
    ).not.toBeInTheDocument();

    // 会话视角（跨项目最近列表）同样隐藏
    fixture.sidebar.setState({ treeViewMode: "sessions" });
    expect(
      screen.queryByRole("button", { name: /归档会话/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /保留会话/ })).toBeVisible();

    // 铁律：过滤只在渲染层，sessionsByPath 永远完整
    expect(indexes.catalog.getState().sessionsByPath[PATH]).toHaveLength(2);
  });

  it.each(["projects", "sessions"] as const)(
    "%s 视角图标归档可取消，确认前不写入归档管理",
    async (mode) => {
      const user = userEvent.setup();
      seedTwoSessions();
      fixture.sidebar.setState({ treeViewMode: mode });
      render(<ProjectTree />, { wrapper: fixture.Wrapper });
      const title = screen.getByRole("button", { name: /归档会话/ });
      const row = title.closest("li")!;
      await user.click(within(row).getByRole("button", { name: "归档任务" }));
      expect(indexes.archive.getState().archivedSessions.size).toBe(0);
      expect(
        within(row).getByRole("button", { name: "确认归档" }),
      ).toBeVisible();
      expect(
        within(row).queryByRole("button", { name: "置顶会话" }),
      ).toBeNull();
      expect(
        within(row).queryByRole("button", { name: "取消置顶会话" }),
      ).toBeNull();
      await user.click(document.body);
      expect(screen.queryByRole("button", { name: "确认归档" })).toBeNull();
      within(row).getByRole("button", { name: "归档任务" }).focus();
      await user.keyboard("{Enter}");
      const confirm = within(row).getByRole("button", { name: "确认归档" });
      expect(confirm).toHaveFocus();
      expect(fireEvent.keyDown(confirm, { key: "Enter", repeat: true })).toBe(false);
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("button", { name: "确认归档" })).toBeNull();
      expect(within(row).getByRole("button", { name: "归档任务" })).toHaveFocus();
      expect(indexes.archive.getState().archivedSessions.size).toBe(0);
      await user.click(within(row).getByRole("button", { name: "归档任务" }));
      await user.click(within(row).getByRole("button", { name: "确认归档" }));
      expect(indexes.archive.getState().archivedSessions.size).toBe(1);
      expect(screen.queryByRole("button", { name: /归档会话/ })).toBeNull();
    },
  );

  it("确认期间会话开始运行时重新检查，保留会话", async () => {
    const user = userEvent.setup();
    const busy = new Set<string>();
    function TreeWithRuntime() {
      const project = useProject();
      return <ProjectTree project={project} />;
    }
    fixture.register({
      sessions: { ...indexes, busySessionIds: () => busy },
      projects: { workspace: useWorkspaceStore },
    });
    seedTwoSessions();
    fixture.sidebar.setState({ treeViewMode: "projects" });
    render(<TreeWithRuntime />, { wrapper: fixture.Wrapper });
    const row = screen.getByRole("button", { name: /归档会话/ }).closest("li")!;
    await user.click(within(row).getByRole("button", { name: "归档任务" }));
    busy.add("s-hide");
    await user.click(within(row).getByRole("button", { name: "确认归档" }));
    expect(indexes.archive.getState().archivedSessions.size).toBe(0);
    expect(within(row).getByRole("button", { name: "归档任务（会话回合运行中，暂不可归档）" })).toBeDisabled();
  });

  it("右键归档先显示行内确认，确认后才归档", async () => {
    const user = userEvent.setup();
    seedTwoSessions();
    fixture.sidebar.setState({ treeViewMode: "projects" });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    fireEvent.contextMenu(screen.getByRole("button", { name: /归档会话/ }));
    const menu = screen.getByRole("menu");
    await user.click(within(menu).getByRole("menuitem", { name: "归档" }));
    expect(indexes.archive.getState().archivedSessions.size).toBe(0);
    await user.click(screen.getByRole("button", { name: "确认归档" }));
    expect(indexes.archive.getState().archivedSessions.size).toBe(1);
    expect(
      screen.queryByRole("button", { name: /归档会话/ }),
    ).not.toBeInTheDocument();
  });
});

describe("异步列表状态", () => {
  it("从获取中切换到有会话，再到空列表，不改变 Hook 调用顺序", () => {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "now" }],
    });
    fixture.sidebar.setState({ expandedOverrides: { [pathKey(PATH)]: true } });
    indexes.catalog.setState({
      agentKey: "agent",
      sessionsByPath: {},
      statusByPath: { [pathKey(PATH)]: { state: "loading" } },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(screen.getByText("正在获取会话…")).toBeInTheDocument();
    act(() =>
      indexes.catalog.setState({
        sessionsByPath: {
          [PATH]: [{ id: "loaded", title: "加载完成的会话", updatedAt: null }],
        },
        statusByPath: { [pathKey(PATH)]: { state: "ready" } },
      }),
    );
    expect(screen.getByText("加载完成的会话")).toBeInTheDocument();
    act(() =>
      indexes.catalog.setState({ sessionsByPath: { [PATH]: [] } }),
    );
    expect(screen.getByText("暂无历史会话")).toBeInTheDocument();
  });

  it("查询失败显示原因和重试，不伪装成空列表", () => {
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "now" }],
    });
    fixture.sidebar.setState({ expandedOverrides: { [pathKey(PATH)]: true } });
    indexes.catalog.setState({
      agentKey: "agent",
      sessionsByPath: {},
      statusByPath: {
        [pathKey(PATH)]: { state: "error", message: "连接超时" },
      },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(screen.getByText("获取会话失败：连接超时")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(screen.queryByText("暂无历史会话")).not.toBeInTheDocument();
  });
});

describe("ProjectTree 工具项目归入普通「项目」分区与升级兼容/移除回归", () => {
  const TOOL_ROOT = "C:/users/u/appdata/roaming/tools/projects";
  const TOOL = `${TOOL_ROOT}/owner-1/quick-notes`;
  const TOOL_OTHER = `${TOOL_ROOT}/owner-1/json-formatter`;

  it("工具开发目录直接挂在普通「项目」分组下，不再单独渲染「工具项目」分组", () => {
    useWorkspaceStore.getState().registerProject(PATH, { name: "", relatedPaths: [] });
    useWorkspaceStore.getState().registerProject(TOOL, { name: "", relatedPaths: [] });
    indexes.catalog.setState({
      sessionsByPath: {
        [PATH]: [{ id: "s-1", title: "项目会话", updatedAt: "2026-10-20T10:00:00Z" }],
        [TOOL]: [{ id: "t-1", title: "工具会话", updatedAt: "2026-10-22T10:00:00Z" }],
      },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(screen.queryByLabelText("工具项目")).not.toBeInTheDocument();
    const projectSection = screen.getByLabelText("项目");
    expect(getByHint(projectSection, PATH)).toBeInTheDocument();
    expect(getByHint(projectSection, TOOL)).toBeInTheDocument();
    fireEvent.click(getByHint(projectSection, TOOL));
    expect(within(projectSection).getByRole("button", { name: "工具会话" })).toBeEnabled();
  });

  it("旧版升级静默回填（backfillWorkspaces）：保留全部旧会话、不抢当前选中焦点、超过 8 个项目互不挤占", () => {
    // 先放 8 个普通项目并选中第一个项目
    for (let i = 1; i <= 8; i += 1) {
      useWorkspaceStore.getState().registerProject(`D:/dev/repo-${i}`, {
        name: "",
        relatedPaths: [],
      });
    }
    useWorkspaceStore.getState().selectWorkspace("D:/dev/repo-1");
    useWorkspaceStore.getState().openWorkspace("D:/dev/repo-1");

    indexes.catalog.setState({
      sessionsByPath: {
        [TOOL]: [{ id: "t-1", title: "旧版遗留工具会话", updatedAt: "2026-10-22T10:00:00Z" }],
        [TOOL_OTHER]: [{ id: "t-2", title: "更早工具会话", updatedAt: "2026-10-21T10:00:00Z" }],
      },
    });

    const added = useWorkspaceStore.getState().backfillWorkspaces([
      { path: TOOL_OTHER, lastOpenedAt: "2026-10-21T10:00:00Z" },
      { path: TOOL, lastOpenedAt: "2026-10-22T10:00:00Z" },
    ]);
    expect(added).toEqual([TOOL_OTHER, TOOL]);
    // 不抢占用户当前选中的项目焦点
    expect(useWorkspaceStore.getState().selectedPath).toBe("D:/dev/repo-1");
    expect(useWorkspaceStore.getState().activePath).toBe("D:/dev/repo-1");
    // 8 个普通项目 + 2 个迁移工具项目共 10 个，谁也没被挤掉
    expect(useWorkspaceStore.getState().recentWorkspaces).toHaveLength(10);

    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    expect(screen.queryByLabelText("工具项目")).not.toBeInTheDocument();
    const projectSection = screen.getByLabelText("项目");
    expect(getByHint(projectSection, TOOL)).toBeInTheDocument();
    expect(getByHint(projectSection, TOOL_OTHER)).toBeInTheDocument();
    fireEvent.click(getByHint(projectSection, TOOL));
    expect(within(projectSection).getByRole("button", { name: "旧版遗留工具会话" })).toBeEnabled();
  });

  it("在侧栏对工具项目执行「从列表移除」后立即消失，且即使 sessionsByPath 仍有历史会话也不会复活", async () => {
    const user = userEvent.setup();
    fixture.register({
      sessions: indexes,
      projects: {
        workspace: useWorkspaceStore,
        removeProject: async (path) => {
          await useWorkspaceStore.getState().removeFromRecent(path);
          return true;
        },
      },
    });
    useWorkspaceStore.getState().registerProject(PATH, { name: "", relatedPaths: [] });
    useWorkspaceStore.getState().registerProject(TOOL, { name: "", relatedPaths: [] });
    indexes.catalog.setState({
      sessionsByPath: {
        [PATH]: [{ id: "s-1", title: "项目会话", updatedAt: "2026-10-20T10:00:00Z" }],
        [TOOL]: [{ id: "t-1", title: "工具会话", updatedAt: "2026-10-22T10:00:00Z" }],
      },
    });

    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const projectSection = screen.getByLabelText("项目");
    const toolRow = getByHint(projectSection, TOOL).closest("li")!;
    await user.click(within(toolRow).getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "从列表移除" }));
    await user.click(await screen.findByRole("button", { name: "确认移除" }));

    await waitFor(() => {
      expect(queryByHint(screen.getByLabelText("项目"), TOOL)).not.toBeInTheDocument();
    });
    expect(screen.queryByLabelText("工具项目")).not.toBeInTheDocument();

    // 模拟重启或刷新再次触发 backfillWorkspaces：因为已在 removedProjects 中，绝不会复活
    const reAdded = useWorkspaceStore.getState().backfillWorkspaces([
      { path: TOOL, lastOpenedAt: "2026-10-22T10:00:00Z" },
    ]);
    expect(reAdded).toEqual([]);
    expect(queryByHint(screen.getByLabelText("项目"), TOOL)).not.toBeInTheDocument();
  });
});

vi.mock("../../../../src/plugins/project/ui/bindings/conversationView.ts", async () => {
  const { conversationViewFixture } = await import("../../../helpers/foreground.ts");
  return conversationViewFixture();
});
