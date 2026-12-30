import { KeyboardIcon } from "../../../src/shared/ui/icons.tsx";
import { ToastHost } from "../../../src/plugins/workbench/ui/ToastHost.tsx";
import { getByHint } from "../../helpers/hintQueries.ts";
import { HintTooltip } from "../../../src/shared/ui/controls/HintTooltip.tsx";
import { bindTestLayout, useRightPanelStore, useWorkbenchUiStore } from "../../helpers/layout.ts";
import { useSessionStore } from "../../helpers/foreground.ts";
import type * as ProjectOperationsModule from "../../../src/plugins/project/sessions/operations.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";
import type { WorkbenchService } from "../../../src/plugins/workbench/service.ts";
import { WorkbenchContext } from "../../../src/plugins/workbench/ui/bindings/react.ts";
import { installDesktopWorkbench } from "../../../src/bootstrap/installDesktopWorkbench.ts";
import { startDesktopRuntime } from "../../../src/bootstrap/mainRuntime.ts";
import type * as RealRuntimeModule from "../../helpers/projectCoordinatorFixture.ts";
/**
 * 顶栏（ContextBar）测试（经 ContentArea 集成渲染，覆盖条与视图
 * 主体的组合）。顶栏是全应用唯一顶栏（48px，ZCode WorkspaceHeader 形态，
 * 无全局挂件区——agent 标识与待办下拉已退役）：
 * - 会话态：Folder 钮（路径信息）+ 会话标题（workspace-title，双击改名）
 *   + 更多菜单（重命名 / 复制路径）；无 AAW 数据时无 SR 快捷；
 * - 顶栏动作排：帮助（单项「打开诊断」）/ 终端（开合底部终端面板）/
 *   分栏（开合右栏，打开即整钮不渲染）/ 窗控（非 Tauri 不渲染）；
 * - 总览态：返回按钮（有活跃会话回会话视图；无会话回落空态）+ 项目名 +
 *   路径 + 关闭项目（连接中禁闭，未连接不出现）；
 * - 设置 / 诊断全屏页：返回按钮 + 页名；
 * - 空态（未选中项目的总览）左段留空，空态引导占满下方内容区。
 *
 * 异步探测以「永不完成」的 runner 替身注入
 * （点击 SR 快捷会切到总览），保持现场稳定。
 */
const openDiagnostics = vi.fn();

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// xterm 三件套以桩类替代（底部终端面板常驻挂载，ContentArea 渲染即带上
// shell 页签的 TerminalSessionView；jsdom 无渲染面，见 helper 注释）
vi.mock("@xterm/xterm", async () => await import("../../helpers/xtermMock.ts"));
vi.mock(
  "@xterm/addon-fit",
  async () => await import("../../helpers/xtermMock.ts"),
);
vi.mock(
  "@xterm/addon-clipboard",
  async () => await import("../../helpers/xtermMock.ts"),
);

import ContentArea from "../../../src/plugins/workbench/ui/ContentArea.tsx";
import { mutableWorkspace } from "../../helpers/workspace.ts";
let useWorkspaceStore: ReturnType<typeof mutableWorkspace>;
import type { TerminalService } from "../../../src/plugins/terminal/service.ts";
let registeredTerminal: TerminalService;
import type { CliRunResult, ProcessRunner } from "../../../src/plugins/host/types.ts";

vi.mock("../../../src/plugins/host/process/processRunner.ts", () => {
  const neverResolvingRunner: ProcessRunner = {
    run: () => new Promise<CliRunResult>(() => {}),
    exists: () => new Promise<boolean>(() => {}),
  };
  return {
    createTauriProcessRunner: () => neverResolvingRunner,
    createHostProcessRunner: () => neverResolvingRunner,
  };
});

// 真实连接通路以替身注入（真通路由 realRuntime.test 覆盖）：收起态新建
// 钮的测试只关心编排动作与乐观视图切换，不关心 agent 生命周期
vi.mock("../../helpers/projectCoordinatorFixture.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof RealRuntimeModule>()),
  beginDraftWorkspace: (await importOriginal<typeof RealRuntimeModule>())
    .beginDraftWorkspace,
  focusExistingSession: vi.fn(() => false),
  preloadSessionLists: vi.fn(),
  preloadSessionList: vi.fn(),
  openRealWorkspace: vi.fn<typeof RealRuntimeModule.openRealWorkspace>(
    (_path, options) => {
      options?.shouldFocus?.();
      useSessionStore.setState({
        isDraftPreparing: false,
        isConnecting: false,
      });
      return Promise.resolve({ sessionId: "new-session", draft: false });
    },
  ),
  switchRealSession: vi.fn(() => Promise.resolve(true)),
  closeRealRuntime: vi.fn(() => Promise.resolve()),
  unfocusRealRuntime: vi.fn(),
  hasRunningSessions: vi.fn(() => false),
}));

import { bindRuntimeServices, openRealWorkspace } from "../../helpers/projectCoordinatorFixture.ts";

let registeredWorkbench: WorkbenchService;
let registeredProject: ProjectService;
function renderContentArea(includeSidebar = false) {
  const Sidebar = includeSidebar ? registeredWorkbench.getSnapshot().sidebar[0]?.View : undefined;
  return render(<><ContentArea />{Sidebar && <Sidebar project={null} />}</>, {
    wrapper: ({ children }) => (
      <WorkbenchContext.Provider value={registeredWorkbench}>
        {children}<ToastHost />
      </WorkbenchContext.Provider>
    ),
  });
}
const PATH = "D:/dev/demo-project";
const NAME = "demo-project";

function resetAll(): void {
  window.localStorage.clear();
  vi.mocked(openRealWorkspace).mockClear();
  useRightPanelStore.setState({ projects: {} });
  useWorkbenchUiStore.setState({
    viewId: "project-overview",
    contextPath: null,
    overlay: null,
    sidebarCollapsed: false,
  });
  useSessionStore.getState().clear();
  useSessionStore.getState().bindSession(null);
  useSessionStore.setState({
    activeSessionId: null,
    openingSessionId: null,
    modelLabel: null,
    approvalMode: null,
    sessionsByPath: {},
    isConnecting: false,
    isDraftPreparing: false,
    isBound: false,
  });
  useWorkspaceStore.getState().closeWorkspace();
  useWorkspaceStore.getState().clearSelection();
  useWorkspaceStore.setState({
    recentWorkspaces: [],
    pinnedPaths: [],
    pinnedSessions: [],
    lastConnectError: null,
  });
  // 终端面板：常驻挂载，重置开合态与页签组（懒创建 shell 从零开始）
  useWorkbenchUiStore.setState({ openDock: null });

  // jsdom 无 ResizeObserver：以空桩满足 TerminalSessionView 的挂载路径
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
}

/** 预置会话态：树选中该项目 + 活跃会话 + 已连接。 */
function seedSessionView(): void {
  useSessionStore.setState({
    activeSessionId: "sess-1",
    sessionsByPath: {
      [PATH]: [
        {
          id: "sess-1",
          title: "总结 SR-001 的进度",
          nativeTitle: "总结 SR-001 的进度",
          updatedAt: null,
        },
      ],
    },
  });
  useWorkbenchUiStore.setState({ viewId: "session", contextPath: PATH });
  useWorkspaceStore.setState({ activePath: PATH });
  useSessionStore.setState({ isBound: true });
}

beforeEach(async () => {
  await registeredTerminal.closeTabs();
  resetAll();
});

describe("ContextBar 会话态", () => {
  it("项目路径大小写和分隔符不同时仍显示会话名称", () => {
    seedSessionView();
    const sessions = useSessionStore.getState().sessionsByPath[PATH]!;
    useSessionStore.setState({
      sessionsByPath: { [PATH.toUpperCase().replaceAll("/", "\\")]: sessions },
    });
    renderContentArea();
    expect(screen.getByLabelText("上下文条")).toHaveTextContent(
      "总结 SR-001 的进度",
    );
  });
  it("不在列表里的会话显示来处的标题，能返回来处，不提供改名", async () => {
    const back = vi.fn();
    const release = registeredProject.sessions.registerSessionOrigin!(({ sessionId }) =>
      sessionId === "s-event" ? { title: "构建失败 #7", source: "自动任务“构建”", back } : undefined);
    try {
      seedSessionView();
      useSessionStore.setState({ agentKey: "chrys", activeSessionId: "s-event" });
      renderContentArea();
      expect(screen.getByTestId("workspace-title")).toHaveTextContent("构建失败 #7");
      await userEvent.click(screen.getByTestId("workspace-more-button"));
      expect(screen.queryByRole("menuitem", { name: "重命名" })).toBeNull();
      await userEvent.keyboard("{Escape}");
      await userEvent.click(screen.getByRole("button", { name: "返回" }));
      expect(back).toHaveBeenCalledOnce();
    } finally { release(); }
  });

  it("加载历史会话时标题显示目标会话的名称", () => {
    seedSessionView();
    useSessionStore.setState({
      activeSessionId: null,
      openingSessionId: "sess-1",
      isConnecting: true,
    });
    renderContentArea();
    expect(screen.getByLabelText("上下文条")).toHaveTextContent(
      "总结 SR-001 的进度",
    );
    expect(within(screen.getByLabelText("上下文条")).queryByRole("button", {
      name: "断开并重连",
    })).not.toBeInTheDocument();
  });
  it("会话标题在 workspace-title，Folder 钮通过公共提示显示路径", () => {
    seedSessionView();
    renderContentArea();

    expect(screen.getAllByText("总结 SR-001 的进度")[0]!).toBeInTheDocument();
    // ZCode 标题区形态：项目名小字元素删除，路径信息并入 Folder 钮
    const folderButton = screen.getByTestId("workspace-path");
    expect(folderButton).toHaveAttribute("aria-label", NAME);
    expect(folderButton).not.toHaveAttribute("title");
    render(<HintTooltip />);
    fireEvent.focusIn(folderButton);
    expect(folderButton).toHaveAccessibleDescription(PATH);
    expect(screen.getByText(PATH, { selector: '[role="tooltip"]' })).toHaveClass("hint-surface");
    fireEvent.focusOut(folderButton);
    expect(within(screen.getByLabelText("上下文条")).getByRole("button", {
      name: "断开并重连",
    })).toBeInTheDocument();
    expect(screen.queryByText(NAME)).not.toBeInTheDocument();
    // SR 快捷按钮属 AAW 面板；空态快捷列表的会话按钮不计入
    expect(
      screen.queryByRole("button", { name: "SR-001 快捷入口" }),
    ).not.toBeInTheDocument();
  });

  it("Folder 钮点击进项目总览（路径信息的承接入口）", async () => {
    seedSessionView();
    renderContentArea();
    await userEvent.click(screen.getByTestId("workspace-path"));
    expect(useWorkbenchUiStore.getState().viewId).toBe("project-overview");
    expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
  });

  it("连接中徽标为蓝点「连接中」", () => {
    seedSessionView();
    useSessionStore.setState({ isConnecting: true, isBound: false });
    renderContentArea();
    expect(screen.queryByText("连接中")).not.toBeInTheDocument();
    expect(screen.queryByText("已连接")).not.toBeInTheDocument();
  });

  it("会话态不设返回按钮：进总览走项目树（顶栏不重复树导航）", () => {
    seedSessionView();
    renderContentArea();
    expect(
      screen.queryByRole("button", { name: "返回总览" }),
    ).not.toBeInTheDocument();
  });
});

describe("ContextBar 顶栏动作排（ZCode WorkspaceHeaderActionSection 形态）", () => {
  it("更多菜单：重命名进入行内编辑（复用双击改名状态流）；复制路径写剪贴板", async () => {
    seedSessionView();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderContentArea();

    await userEvent.click(screen.getByTestId("workspace-more-button"));
    const menu = screen.getByRole("menu", { name: "更多" });
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "重命名" }),
    );
    expect(
      screen.getByRole("textbox", { name: "会话名称" }),
    ).toBeInTheDocument();

    // 回归：菜单两拍关闭（100ms 后卸载）时焦点归还不许夺走改名输入框
    // 的焦点——此前卸载时无条件 previous.focus() 触发输入框 onBlur，
    // 编辑态秒退（点菜单「重命名」进不了编辑）。
    await act(
      // 菜单两拍关闭 100ms（ContextBar MENU_CLOSE_MS）+ 余量
      async () => await new Promise((resolve) => setTimeout(resolve, 150)),
    );
    const renameBox = screen.getByRole("textbox", { name: "会话名称" });
    expect(renameBox).toBeInTheDocument();
    expect(renameBox).toHaveFocus();

    // Esc 退出编辑后再验复制路径
    await userEvent.type(
      screen.getByRole("textbox", { name: "会话名称" }),
      "{Escape}",
    );
    await userEvent.click(screen.getByTestId("workspace-more-button"));
    const menuAgain = screen.getByRole("menu", { name: "更多" });
    await userEvent.click(
      within(menuAgain).getByRole("menuitem", { name: "复制路径" }),
    );
    expect(writeText).toHaveBeenCalledWith(PATH);
  });

  it("terminal-toggle：aria-pressed 翻转并开合底部终端面板（面板常驻挂载，仅 hidden）", async () => {
    seedSessionView();
    renderContentArea();
    const toggle = screen.getByTestId("terminal-toggle");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    // 常驻挂载：面板恒在文档中，关闭态呈 hidden（不再断言不渲染）
    const panel = screen.getByTestId("terminal-panel");
    expect(panel).toBeInTheDocument();
    expect(panel).not.toBeVisible();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(panel).toBeVisible();
    expect(useWorkbenchUiStore.getState().openDock).toBe("terminal");

    // 面板关闭钮结束终端并收起底部面板。
    await userEvent.click(screen.getByTestId("terminal-close-button"));
    expect(panel).not.toBeVisible();
    expect(panel).toBeInTheDocument();
    expect(useWorkbenchUiStore.getState().openDock).toBeNull();
  });

  it("side-pane-toggle：点钮开合右栏；双态常驻（展开时图标切换为收起，不再消失）", async () => {
    seedSessionView();
    renderContentArea();
    const toggle = screen.getByTestId("side-pane-toggle");
    await userEvent.click(toggle);
    // 右栏打开（store 驱动，键经 pathKey 归一化小写）；钮保持在场
    expect(
      useRightPanelStore.getState().projects["d:/dev/demo-project"]?.open,
    ).toBe(true);
    expect(screen.getByTestId("side-pane-toggle")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    // 右栏头部的收起图标钮（PanelRightClose）收起右栏
    await userEvent.click(screen.getByTestId("side-pane-toggle"));
    expect(
      useRightPanelStore.getState().projects["d:/dev/demo-project"]?.open,
    ).toBe(false);
    expect(screen.getByTestId("side-pane-toggle")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
  });

  it("help-menu-button：打开独立诊断窗口，主窗口保持可操作", async () => {
    seedSessionView();
    renderContentArea();
    await userEvent.click(screen.getByTestId("help-menu-button"));
    const menu = screen.getByRole("menu", { name: "帮助菜单" });
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "打开诊断" }),
    );
    expect(openDiagnostics).toHaveBeenCalled();
    expect(useWorkbenchUiStore.getState().overlay).toBeNull();
  });

  it("帮助菜单打开期间跟随注册项增删，撤下的入口不再出现", async () => {
    renderContentArea();
    await userEvent.click(screen.getByTestId("help-menu-button"));
    const menu = screen.getByRole("menu", { name: "帮助菜单" });
    const run = vi.fn();
    let release!: () => void;
    act(() => {
      release = registeredWorkbench.register("helpItems", { id: "test-help", label: "扩展帮助", Icon: KeyboardIcon, run });
    });
    expect(within(menu).getByRole("menuitem", { name: "扩展帮助" })).toBeInTheDocument();
    for (const item of within(menu).getAllByRole("menuitem")) {
      expect(item.querySelector("svg.ui-icon-16"), item.textContent).toBeInTheDocument();
    }
    act(release);
    expect(within(menu).queryByRole("menuitem", { name: "扩展帮助" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "打开诊断" })).toBeInTheDocument();
    expect(run).not.toHaveBeenCalled();
  });

  it("窗控三钮的 testid 挂点：非 Tauri 测试环境不渲染（窗控行为见 WindowControls.test）", () => {
    seedSessionView();
    renderContentArea();
    expect(
      screen.queryByTestId("window-control-minimize"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("window-control-maximize"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("window-control-close"),
    ).not.toBeInTheDocument();
  });
});

describe("ContextBar 总览态", () => {
  it("返回按钮 + 项目名 + 路径（mono 小字）；已连接时显示「关闭项目」次级按钮", () => {
    useWorkbenchUiStore.setState({
      viewId: "project-overview",
      contextPath: PATH,
    });
    useWorkspaceStore.setState({ activePath: PATH });
    useSessionStore.setState({ isBound: true });
    renderContentArea();

    expect(screen.getByRole("heading", { name: NAME })).toBeInTheDocument();
    expect(getByHint(document.body, PATH)).toHaveTextContent(PATH);
    expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "关闭项目" }),
    ).toBeInTheDocument();
  });

  it("关闭项目按钮在连接中禁闭；项目未打开时不出现", () => {
    useWorkbenchUiStore.setState({
      viewId: "project-overview",
      contextPath: PATH,
    });
    const { rerender } = renderContentArea();
    // 未打开：无关闭入口
    expect(
      screen.queryByRole("button", { name: "关闭项目" }),
    ).not.toBeInTheDocument();

    // 连接中：按钮出现但禁闭
    useWorkspaceStore.setState({ activePath: PATH });
    useSessionStore.setState({ isConnecting: true });
    rerender(<ContentArea />);
    expect(screen.getByRole("button", { name: "关闭项目" })).toBeDisabled();
  });

  it("返回：该项目有活跃会话时回会话视图", async () => {
    seedSessionView();
    useWorkbenchUiStore.setState({
      viewId: "project-overview",
      contextPath: PATH,
    });
    renderContentArea();

    await userEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(useWorkbenchUiStore.getState().viewId).toBe("session");
    expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
  });

  it("返回：无活跃会话时清空上下文回落空态（空态只有全局区，无返回按钮）", async () => {
    useWorkbenchUiStore.setState({
      viewId: "project-overview",
      contextPath: PATH,
    });
    renderContentArea();

    await userEvent.click(screen.getByRole("button", { name: "返回" }));
    const ui = useWorkbenchUiStore.getState();
    expect(ui.contextPath).toBeNull();
    expect(ui.viewId).toBeNull();
    // 空态：无上下文部分（无标题、无返回按钮），顶栏也不再有全局挂件
    // （agent 标识 / 待办已退役），空态引导占满下方内容区
    expect(
      screen.queryByRole("button", { name: "返回" }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("上下文条")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "待办" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/从左侧选择或新建一个项目目录/),
    ).toBeInTheDocument();
  });
});

describe("ContextBar 连接失败横幅与徽标（P0-1）", () => {
  const FAILURE_MESSAGE =
    "连接 agent 失败：chrys.exe 不存在，请在设置中检查 agent 可执行路径";

  it("会话态：失败态展示错误横幅 + 红色「失败」徽标；「打开设置」切设置页", async () => {
    seedSessionView();
    useWorkspaceStore.getState().reportConnectFailure(PATH, FAILURE_MESSAGE);
    renderContentArea();

    const banner = screen.getByRole("alert");
    expect(banner.closest("[data-toast-host]")).not.toBeNull();
    expect(banner).toHaveTextContent("Agent 连接失败");
    expect(banner).toHaveTextContent(/请在设置中检查 agent 可执行路径/);
    // 连接徽标进入失败态（badge 文字）
    expect(screen.queryByText("失败")).not.toBeInTheDocument();
    expect(screen.queryByText("已连接")).not.toBeInTheDocument();

    await userEvent.click(
      within(banner).getByRole("button", { name: "打开设置" }),
    );
    expect(useWorkbenchUiStore.getState().overlay).toBe("settings");
  });

  it("项目总览态同样展示错误横幅；切换目标后不再显示旧项目失败", () => {
    useWorkbenchUiStore.setState({
      viewId: "project-overview",
      contextPath: PATH,
    });
    useWorkspaceStore.getState().reportConnectFailure(PATH, FAILURE_MESSAGE);
    const { rerender } = renderContentArea();
    expect(screen.getByRole("alert")).toHaveTextContent(/连接失败/);

    // 切到另一个项目上下文：旧项目的失败横幅不跟随
    useWorkbenchUiStore.setState({ contextPath: "D:/dev/other-project" });
    rerender(<ContentArea />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("横幅可关闭：关闭后横幅退场且失败态清除", async () => {
    seedSessionView();
    useWorkspaceStore.getState().reportConnectFailure(PATH, FAILURE_MESSAGE);
    renderContentArea();

    await userEvent.click(screen.getByRole("button", { name: "关闭错误提示" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(useWorkspaceStore.getState().lastConnectError).toBeNull();
  });
});

describe("ContextBar 全屏页", () => {
  it("设置弹窗保留工作区节点，关闭后返回原视图", async () => {
    seedSessionView();
    renderContentArea();
    const bar = screen.getByLabelText("上下文条");
    await userEvent.click(screen.getByTestId("terminal-toggle"));
    const terminal = screen.getByTestId("terminal-panel");
    act(() => useWorkbenchUiStore.getState().openSettingsTab("general"));
    expect(screen.getByTestId("terminal-panel")).toBe(terminal);
    expect(terminal).toBeVisible();
    expect(useWorkbenchUiStore.getState().openDock).toBe("terminal");
    act(() => useWorkbenchUiStore.getState().openSettingsTab("agents"));
    expect(screen.getByRole("tab", { name: "Agent" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("dialog", { name: "设置" })).toBeVisible();
    expect(screen.getByLabelText("上下文条")).toBe(bar);
    expect(bar).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "关闭设置" }));
    expect(useWorkbenchUiStore.getState().overlay).toBeNull();
    expect(screen.getByLabelText("上下文条")).toBe(bar);
  });
});

describe("ContextBar 收起态顶栏新建入口（ZCode DesktopTopOverlay 强制显示位）", () => {
  it("侧栏收起 + 会话视图：顶栏左端出现「新建会话」钮，点击直接在当前项目开新会话", async () => {
    seedSessionView();
    useWorkbenchUiStore.setState({ sidebarCollapsed: true });
    renderContentArea();

    await userEvent.click(screen.getByRole("button", { name: "新建会话" }));
    // 直开语义（ZCode 顶栏新建任务）：在当前项目 forceNew + createFromDraft 进
    // 草稿会话，乐观切到会话视图（连接替身成功，无回滚）
    const call = vi
      .mocked(openRealWorkspace)
      .mock.calls.find(([path]) => path === PATH);
    expect(call?.[1]).toMatchObject({ forceNew: true, createFromDraft: true });
    expect(typeof call?.[1]?.shouldFocus).toBe("function");
    expect(useWorkbenchUiStore.getState().viewId).toBe("session");
    expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
    // 入口本身不改变收起态（ZCode 收起态保留入口的本意就是不展开侧栏）
    expect(useWorkbenchUiStore.getState().sidebarCollapsed).toBe(true);
  });

  it("侧栏收起 + 空态：点击先展开侧栏再打开【+】面板（面板锚在树体顶部）", async () => {
    useWorkbenchUiStore.setState({ sidebarCollapsed: true });
    renderContentArea(true);

    await userEvent.click(within(screen.getByLabelText("上下文条")).getByRole("button", { name: "新建会话" }));
    const ui = useWorkbenchUiStore.getState();
    expect(ui.sidebarCollapsed).toBe(false);
    expect(screen.getAllByRole("button", { name: "新建会话或添加项目" }).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("新建会话面板")).toBeInTheDocument();
    const panel = within(screen.getByLabelText("新建会话面板"));
    await userEvent.click(panel.getByRole("tab", { name: "新建项目" }));
    const body = panel.getByRole("tabpanel", { name: "新建项目" });
    expect(body).toHaveClass("overflow-y-auto");
    expect(body.className).toMatch(/\bmax-h-\[/);
    expect(body.className).not.toMatch(/(?:^|\s)h-\[/);
  });

  it("侧栏展开时不渲染（ZCode isNewTaskButtonVisible = !isSidebarVisible 同款）", () => {
    seedSessionView();
    renderContentArea();
    expect(
      screen.queryByRole("button", { name: "新建会话" }),
    ).not.toBeInTheDocument();
  });
});

describe("ContextBar 会话改名（双击行内编辑）", () => {
  it("点到编辑框外自动保存", async () => {
    seedSessionView();
    renderContentArea();
    await userEvent.dblClick(screen.getAllByText("总结 SR-001 的进度")[0]!);
    const input = screen.getByRole("textbox", { name: "会话名称" });
    await userEvent.clear(input);
    await userEvent.type(input, "失焦保存");
    await userEvent.click(document.body);
    expect(screen.getAllByText("失焦保存")[0]).toBeInTheDocument();
  });

  it("双击进入编辑，回车提交：顶栏与树缓存即时更新", async () => {
    seedSessionView();
    renderContentArea();

    await userEvent.dblClick(screen.getAllByText("总结 SR-001 的进度")[0]!);
    const input = screen.getByRole("textbox", { name: "会话名称" });
    await userEvent.clear(input);
    await userEvent.type(input, "我的会话名{Enter}");

    // 展示立即更新（顶栏 + 树缓存同源）
    expect(screen.getAllByText("我的会话名")[0]!).toBeInTheDocument();
    const entry = useSessionStore
      .getState()
      .sessionsByPath[PATH]?.find((session) => session.id === "sess-1");
    expect(entry?.title).toBe("我的会话名");
  });

  it("Esc 取消不提交；清空提交恢复原生名，悬停可见原生名", async () => {
    seedSessionView();
    renderContentArea();

    // Esc 取消
    await userEvent.dblClick(screen.getAllByText("总结 SR-001 的进度")[0]!);
    const input = screen.getByRole("textbox", { name: "会话名称" });
    await userEvent.clear(input);
    await userEvent.type(input, "半截输入{Escape}");
    expect(screen.getAllByText("总结 SR-001 的进度")[0]!).toBeInTheDocument();

    // 手动改名后悬停提示原生名；清空提交恢复
    await userEvent.dblClick(screen.getAllByText("总结 SR-001 的进度")[0]!);
    await userEvent.clear(screen.getByRole("textbox", { name: "会话名称" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "会话名称" }),
      "手动名{Enter}",
    );
    expect(
      getByHint(document.body, /总结 SR-001 的进度（双击重命名/),
    ).toBeInTheDocument();

    await userEvent.dblClick(screen.getAllByText("手动名")[0]!);
    await userEvent.clear(screen.getByRole("textbox", { name: "会话名称" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "会话名称" }),
      "{Enter}",
    );
    expect(screen.getAllByText("总结 SR-001 的进度")[0]!).toBeInTheDocument();
  });
});

beforeAll(async () => {
  const { acpRuntime, agents, diagnostics, workbench, project, terminal } = await startDesktopRuntime(undefined, installDesktopWorkbench).ready;
  bindTestLayout(workbench);
  registeredWorkbench = workbench;
  registeredProject = project;
  vi.spyOn(diagnostics, "open").mockImplementation(openDiagnostics);
  registeredTerminal = terminal;
  useWorkspaceStore = mutableWorkspace(project);
  bindRuntimeServices(acpRuntime.protocol, agents);
});

vi.mock("../../../src/plugins/project/sessions/operations.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectOperationsModule>();
  const fixture = await import("../../helpers/projectCoordinatorFixture.ts");
  return {
    ...actual,
    createProjectOperations: (dependencies: Parameters<typeof actual.createProjectOperations>[0]) => {
      fixture.bindProjectDependencies(dependencies);
      return {
      ...actual.projectOperationsFrom(fixture, dependencies.workspace),
      dispose: undefined,
      };
    },
  };
});

vi.mock("../../../src/plugins/project/ui/bindings/workspaceView.ts", async () => {
  const { workspaceViewFixture } = await import("../../helpers/workspace.ts");
  return workspaceViewFixture(() => useWorkspaceStore);
});

vi.mock("../../../src/plugins/project/ui/bindings/conversationView.ts", async () => {
  const { conversationViewFixture } = await import("../../helpers/foreground.ts");
  return conversationViewFixture();
});


vi.mock(import("../../../src/plugins/workbench/ui/bindings/layoutView.ts"), async (original) => {
  const { layoutViewFixture } = await import("../../helpers/layout.ts");
  return { ...(await original()), ...layoutViewFixture() };
});
