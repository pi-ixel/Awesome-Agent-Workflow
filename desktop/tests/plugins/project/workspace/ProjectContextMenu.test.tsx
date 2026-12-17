import { getByHint } from "../../../helpers/hintQueries.ts";
import {
  createEvent,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectTree } from "../../../../src/plugins/project/ui/ProjectTree.tsx";
import { createTestProjectIndexes } from "../../../helpers/projectIndexes.ts";
import { createTestProjectWorkbench } from "../../../helpers/projectWorkbench.tsx";
import { createTestWorkspace } from "../../../helpers/workspace.ts";
import { getFileManagerOpenLabel } from "../../../../src/shared/fileManager.ts";
import {
  newProjectPath,
  formatRemoteProjectPath,
  pathKey,
} from "../../../../src/shared/panelPaths.ts";
import { Feedback } from "../../../../src/shared/ui/feedback.ts";
import userEvent from "@testing-library/user-event";
const useWorkspaceStore = createTestWorkspace();

describe("ContextMenu × ProjectTree 行键控", () => {
  const PATH = "D:/dev/pager";
  const openInFileManager = vi.fn<(path: string) => Promise<void>>();
  let indexes: ReturnType<typeof createTestProjectIndexes>;
  let fixture: ReturnType<typeof createTestProjectWorkbench>;

  beforeEach(() => {
    window.localStorage.clear();
    openInFileManager.mockReset().mockResolvedValue(undefined);
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
      pinnedPaths: [],
      pinnedSessions: [],
      projectFolders: {},
    });
    indexes = createTestProjectIndexes();
    fixture = createTestProjectWorkbench(
      {
        sessions: indexes,
        projects: { workspace: useWorkspaceStore },
      },
      { openInFileManager },
    );
    fixture.sidebar.setState({ expandedOverrides: { [PATH.toLowerCase()]: true } });
  });

  afterEach(() => {
    fixture.dispose();
    indexes.dispose();
  });

  it("项目行 ContextMenu 键：preventDefault 并从行矩形开启项目菜单", () => {
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const row = getByHint(document.body, PATH);
    const event = createEvent.keyDown(row, { key: "ContextMenu" });
    fireEvent(row, event);
    expect(event.defaultPrevented).toBe(true);

    const menu = screen.getByRole("menu", { name: "项目菜单" });
    // jsdom 行矩形全 0：x=rect.right=0 夹取到 8px 边距，y=rect.bottom+4 同
    expect(menu.style.left).toBe("8px");
    expect(menu.style.top).toBe("8px");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "新建会话",
      "编辑项目",
      "重命名项目",
      getFileManagerOpenLabel(),
      "复制路径",
      "置顶",
      "从列表移除",
    ]);
  });

  it("多目录项目通过右键复制主目录，保持当前项目", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const primary = "D:/中文 项目/main";
    const path = newProjectPath(primary);
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path, lastOpenedAt: "2026-11-26" }],
      selectedPath: PATH,
      projectFolders: {
        [pathKey(path)]: {
          name: "多目录项目",
          relatedPaths: ["D:/关联目录/shared"],
        },
      },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    fireEvent.contextMenu(getByHint(document.body, primary));
    const item = screen.getByRole("menuitem", { name: "复制路径" });
    expect(item).not.toHaveAttribute("aria-haspopup");
    await user.click(item);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(primary);
    expect(openInFileManager).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().selectedPath).toBe(PATH);
  });

  it("单目录入口没有箭头，直接打开实际目录，不切换当前项目", async () => {
    const path = newProjectPath("D:/中文 项目/main");
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path, lastOpenedAt: "2026-11-26" }],
      selectedPath: PATH,
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    fireEvent.contextMenu(getByHint(document.body, "D:/中文 项目/main"));
    const item = screen.getByRole("menuitem", {
      name: getFileManagerOpenLabel(),
    });
    expect(item).not.toHaveAttribute("aria-haspopup");
    fireEvent.click(item);
    await waitFor(() =>
      expect(openInFileManager).toHaveBeenCalledExactlyOnceWith(
        "D:/中文 项目/main",
      ),
    );
    expect(useWorkspaceStore.getState().selectedPath).toBe(PATH);
  });

  it.each([false, true])(
    "多目录仅列本项目，主目录不标注，选择后打开对应路径（置顶=%s）",
    async (isPinned) => {
      const user = userEvent.setup();
      useWorkspaceStore.setState({
        pinnedPaths: isPinned ? [PATH] : [],
        projectFolders: {
          [pathKey(PATH)]: {
            name: "Pager",
            relatedPaths: ["D:/关联目录/shared", "D:/DEV/pager"],
          },
        },
        recentWorkspaces: [
          { path: PATH, lastOpenedAt: "2026-11-26" },
          { path: "D:/其他项目", lastOpenedAt: "2026-11-25" },
        ],
      });
      render(<ProjectTree />, { wrapper: fixture.Wrapper });
      fireEvent.contextMenu(getByHint(document.body, PATH));
      await user.click(
        screen.getByRole("menuitem", { name: getFileManagerOpenLabel() }),
      );
      expect(openInFileManager).not.toHaveBeenCalled();
      const submenu = screen.getByRole("menu", {
        name: getFileManagerOpenLabel(),
      });
      expect(
        within(submenu)
          .getAllByRole("menuitem")
          .map((el) => el.getAttribute("aria-label")),
      ).toEqual(["pager", "shared"]);
      expect(
        within(submenu).queryByText(/主目录|其他项目/),
      ).not.toBeInTheDocument();
      expect(within(submenu).getByText(PATH)).toBeInTheDocument();
      await user.click(
        within(submenu).getByRole("menuitem", { name: "shared" }),
      );
      await waitFor(() =>
        expect(openInFileManager).toHaveBeenCalledExactlyOnceWith(
          "D:/关联目录/shared",
        ),
      );
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    },
  );

  it("远程项目通过更多操作复制远端主目录，无需连接", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const path = newProjectPath(
      formatRemoteProjectPath("rp_1", "/home/dev/repo"),
    );
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path, lastOpenedAt: "2026-11-26" }],
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(screen.getByRole("menu", { name: "项目菜单" })).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: getFileManagerOpenLabel() }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "复制路径" }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith("/home/dev/repo");
  });

  it("剪贴板写入失败时提示复制失败", async () => {
    userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(
      new Error("denied"),
    );
    const notify = vi.fn();
    render(
      <Feedback.Provider value={notify}>
        <ProjectTree />
      </Feedback.Provider>,
      { wrapper: fixture.Wrapper },
    );
    fireEvent.contextMenu(getByHint(document.body, PATH));
    fireEvent.click(screen.getByRole("menuitem", { name: "复制路径" }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith({
        variant: "danger",
        message: "复制路径失败",
      }),
    );
  });

  it("目录打开失败通过现有 danger 反馈提示", async () => {
    const notify = vi.fn();
    openInFileManager.mockRejectedValue(new Error("目录不存在"));
    render(
      <Feedback.Provider value={notify}>
        <ProjectTree />
      </Feedback.Provider>,
      { wrapper: fixture.Wrapper },
    );
    fireEvent.contextMenu(getByHint(document.body, PATH));
    fireEvent.click(
      screen.getByRole("menuitem", { name: getFileManagerOpenLabel() }),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith({
        variant: "danger",
        message: "打开目录失败：Error: 目录不存在",
      }),
    );
  });

  it("项目行 Shift+F10 同样开启菜单；会话右键包含星标，侧栏置顶由行尾按钮操作", () => {
    indexes.catalog.setState({
      sessionsByPath: {
        [PATH]: [{ id: "s-1", title: "会话 · 甲", updatedAt: null }],
      },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    fireEvent.keyDown(getByHint(document.body, PATH), {
      key: "F10",
      shiftKey: true,
    });
    expect(screen.getByRole("menu", { name: "项目菜单" })).toBeInTheDocument();

    // 项目默认展开（有会话）：右键会话子行
    fireEvent.contextMenu(screen.getByRole("button", { name: /会话 · 甲/ }));
    const sessionMenu = screen.getByRole("menu", { name: "会话菜单" });
    // 条目 = 打开会话 / 重命名 / 星标 / 归档（分隔线隔开；重命名触发行内编辑，
    // 归档是本机覆盖层，设置页「归档管理」可恢复）
    expect(
      within(sessionMenu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["打开会话", "重命名", "星标", "归档"]);
    expect(within(sessionMenu).getAllByRole("separator")).toHaveLength(1);
  });

  it("V19–20 待核对入口展开同名候选，按 ID 打开且不重发", async () => {
    const forkSession = vi.fn();
    const openSessionFromEntry = vi.fn().mockResolvedValue(undefined);
    const reviewFork = vi.fn().mockResolvedValue(undefined);
    indexes.catalog.setState({
      agentKey: "codeagent",
      supportsFork: true,
      sessionsByPath: {
        [PATH]: [{
          id: "source", title: "会话 · 甲", updatedAt: null,
          pendingFork: {},
          children: ["task", "branch"].map((id) => ({ id, title: "相同标题", updatedAt: null })),
        }],
      },
    });
    fixture.register({
      sessions: { ...indexes, forkSession, openSessionFromEntry, reviewFork },
      projects: { workspace: useWorkspaceStore },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const review = screen.getByRole("button", { name: /分支待核对/ });
    expect(review).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(review);
    expect(screen.getAllByText("相同标题")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /打开.*branch/ }));
    await waitFor(() => expect(openSessionFromEntry).toHaveBeenCalledWith(PATH, "branch"));
    expect(forkSession).not.toHaveBeenCalled();
    expect(reviewFork).not.toHaveBeenCalled();
  });

  it("会话右键确认后才分支整段历史", async () => {
    const forkSession = vi.fn().mockResolvedValue(undefined);
    indexes.catalog.setState({
      agentKey: "chrys",
      supportsFork: true,
      sessionsByPath: {
        [PATH]: [{ id: "source", title: "会话 · 甲", updatedAt: null }],
      },
    });
    fixture.register({
      sessions: { ...indexes, forkSession },
      projects: { workspace: useWorkspaceStore },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    fireEvent.contextMenu(screen.getByRole("button", { name: /会话 · 甲/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "分支到新聊天" }));
    expect(
      screen.getByText("新聊天将继承原聊天的全部历史。"),
    ).toBeInTheDocument();
    expect(forkSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认分支" }));
    await waitFor(() =>
      expect(forkSession).toHaveBeenCalledExactlyOnceWith(
        { workspacePath: PATH, agentKey: "chrys", sessionId: "source" },
        "会话 · 甲",
        undefined,
        expect.any(Object),
      ),
    );
  });

  it("会话菜单显示其他插件登记的动作，撤销后不再出现", () => {
    const run = vi.fn();
    indexes.catalog.setState({
      agentKey: "chrys",
      sessionsByPath: {
        [PATH]: [{ id: "s", title: "会话 · 甲", updatedAt: null }],
      },
    });
    const stop = indexes.registerSessionAction({
      id: "hand",
      label: "交给 Supervisor",
      Icon: () => null,
      run,
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    const row = screen.getByRole("button", { name: /会话 · 甲/ });
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "交给 Supervisor" }));
    expect(run).toHaveBeenCalledExactlyOnceWith({
      workspacePath: PATH,
      sessionId: "s",
      title: "会话 · 甲",
    });
    stop();
    fireEvent.contextMenu(row);
    expect(
      screen.queryByRole("menuitem", { name: "交给 Supervisor" }),
    ).toBeNull();
  });

  it("会话菜单根据握手能力显示分支入口", () => {
    const forkSession = vi.fn();
    indexes.catalog.setState({
      agentKey: "chrys",
      supportsFork: false,
      sessionsByPath: {
        [PATH]: [{ id: "no-fork", title: "会话 · 甲", updatedAt: null }],
      },
    });
    fixture.register({
      sessions: { ...indexes, forkSession },
      projects: { workspace: useWorkspaceStore },
    });
    render(<ProjectTree />, { wrapper: fixture.Wrapper });
    fireEvent.contextMenu(screen.getByRole("button", { name: /会话 · 甲/ }));
    expect(screen.getByRole("menuitem", { name: "打开会话" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "分支到新聊天" })).toBeNull();
    expect(forkSession).not.toHaveBeenCalled();
  });
});

vi.mock(
  import("../../../../src/plugins/workbench/ui/bindings/layoutView.ts"),
  async (original) => {
    const { layoutViewFixture } = await import("../../../helpers/layout.ts");
    return { ...(await original()), ...layoutViewFixture() };
  },
);
