import { getAllByHint, getByHint, queryByHint } from "../helpers/hintQueries.ts";
import { mutableProjectCatalog } from "../helpers/projectIndexes.ts";
import { bindTestLayout, useRightPanelStore, useWorkbenchUiStore } from "../helpers/layout.ts";
import { useApprovalStore, useSessionStore } from "../helpers/foreground.ts";
import type * as ProjectOperationsModule from "../../src/plugins/project/sessions/operations.ts";
import { createDesktopRuntime } from "../../src/bootstrap/bootstrap.ts";
import { bindWorkbenchResume } from "../../src/bootstrap/workbenchResume.ts";
import type * as RealRuntimeModule from "../helpers/projectCoordinatorFixture.ts";
import type { ReactNode } from "react";
/**
 * 树状视图 + 内容区交互测试（App 级）：
 * - 点项目节点进总览（含自动健康检查）；
 * - 点会话子节点：内容区**立即**切到会话视图（乐观，连接中即加载态），
 *   连接与切换在后台完成（mock realRuntime），失败回滚点击前视图；
 * - 连接徽标三态（树行尾为纯点形态，语义在 aria-label）与健康徽标；
 * - 树展开 / 折叠（默认收起项目）；
 * - 「+ 新会话」直接开一条空会话（不强制走 AAW 入口向导）；
 * - 会话内 AAW 面板：SR 快捷 / AAW 按钮开合，启动分段可发首条 prompt；
 * - 【+】面板两个 tab：新建会话开空会话、添加项目走目录对话框；
 * - 侧边栏收起 / 展开（树列整体隐藏、图标窄栏常驻、保留向右拖出的热区、
 *   持久化）；
 * - 会话视角：跨项目拍平按 updatedAt 降序、点会话自动重连、空态、
 *   视角持久化。
 *
 * realRuntime 以 vi.fn 替身注入（真实通路由 realRuntime.test 覆盖）；
 * Host 目录选择打桩；健康检查 runner 永不完成，保持现场稳定。
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";
import { NativePanelService } from "../../src/plugins/host/filesystem/panelService.ts";
import type { BrowserHost } from "../../src/plugins/host/browser/types.ts";
import { pathKey, projectFolderPath } from "../../src/shared/panelPaths.ts";
import { MarkdownView } from "../../src/shared/ui/MarkdownView.tsx";

import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { renderDesktopApp } from "../helpers/renderDesktopApp.tsx";

import { mutableWorkspace } from "../helpers/workspace.ts";
let useWorkspaceStore: ReturnType<typeof mutableWorkspace>;
import {
  bindRuntimeServices,
  closeProjectRuntime,
  openRealWorkspace,
  switchRealSession,
} from "../helpers/projectCoordinatorFixture.ts";
import type { CliRunResult, ProcessRunner } from "../../src/plugins/host/types.ts";

// Startup timing has its own tests; these exercise the interactive workspace.
vi.mock("../../src/plugins/workbench/ui/StartupGate.tsx", () => ({
  StartupGate: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../../src/plugins/host/window/dialogs.ts", () => ({
  dialogHost: { pickDirectory: vi.fn() },
}));

vi.mock("../helpers/projectCoordinatorFixture.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof RealRuntimeModule>()),
  beginDraftWorkspace: (await importOriginal<typeof RealRuntimeModule>())
    .beginDraftWorkspace,
  findSessionRuntime: vi.fn(
    (_path: string, owner: string, id: string | null) => {
      const state = useSessionStore.getState();
      if (owner !== state.agentKey || id !== state.activeSessionId)
        return undefined;
      return { disposed: false, store: useSessionStore };
    },
  ),
  focusExistingSession: vi.fn(() => false),
  liveRuntimeSessionIds: vi.fn(() => new Set()),
  busyRuntimeSessionIds: vi.fn(() => new Set()),
  attachSessionPreloading: vi.fn(() => () => {}),
  preloadSessionLists: vi.fn(),
  preloadSessionList: vi.fn(),
  openRealWorkspace: vi.fn(),
  switchRealSession: vi.fn(),
  closeRealRuntime: vi.fn(),
  closeProjectRuntime: vi.fn(),
  unfocusRealRuntime: vi.fn(),
  hasRunningSessions: vi.fn(() => false),
}));

vi.mock("../../src/plugins/host/process/processRunner.ts", () => {
  const neverResolvingRunner: ProcessRunner = {
    run: () => new Promise<CliRunResult>(() => {}),
    exists: () => new Promise<boolean>(() => {}),
  };
  return {
    createTauriProcessRunner: () => neverResolvingRunner,
    createHostProcessRunner: () => neverResolvingRunner,
  };
});

const PATH = "D:/dev/demo-project";
const NAME = "demo-project";
const PATH_B = "D:/dev/other-project";
const NAME_B = "other-project";

let services: Awaited<ReturnType<typeof createDesktopRuntime>["ready"]>;
let browserHost: BrowserHost;
let resumeContext: Parameters<typeof bindWorkbenchResume>[0];

function resetAll(): void {
  // 登录门槛：App 渲染用例一律以已登录（开发者降级）身份出发
  services.account.loginAsDev({ name: "测试用户", employeeId: "100001" });
  useRightPanelStore.setState({ projects: {} });
  vi.mocked(openRealWorkspace).mockReset();
  vi.mocked(closeProjectRuntime).mockReset().mockResolvedValue(undefined);
  vi.mocked(switchRealSession).mockReset();
  vi.mocked(dialogHost.pickDirectory).mockReset().mockResolvedValue(null);
  useApprovalStore.getState().clear();
  mutableProjectCatalog(services.project.sessions).setState({ agentKey: null, sessionsByPath: {}, statusByPath: {} });
  const session = useSessionStore.getState();
  void session.setSessionLogTarget(null);
  session.clear();
  session.bindSession(null);
  session.setSessions([]);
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
  const workspace = useWorkspaceStore.getState();
  workspace.closeWorkspace();
  workspace.clearSelection();
  useWorkspaceStore.setState({
    recentWorkspaces: [],
    pinnedPaths: [],
    pinnedSessions: [],
    starredSessions: [],
    projectFolders: {},
  });
  useWorkbenchUiStore.setState({
    viewId: "project-overview",
    contextPath: null,
    overlay: null,
    sidebarCollapsed: false,

  });
}

/** 预置两个最近项目：demo-project 两条历史会话、other-project 一条
 *  （updatedAt 更新），供会话视角的拍平排序与跨项目切换用。 */
function seedProjectWithSessions(): void {
  const sessions = [
    { id: "sess-1", title: "会话 · 旧任务", updatedAt: null },
    { id: "sess-2", title: "会话 · 更早任务", updatedAt: null },
  ];
  useWorkspaceStore.setState({
    recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
  });
  const sessionsByPath = { [PATH]: sessions };
  mutableProjectCatalog(services.project.sessions).setState({ agentKey: "test-agent", sessionsByPath });
  useSessionStore.setState({ agentKey: "test-agent", sessions, sessionsByPath });
}

function renderProjectWithExpandedSessions(): void {
  seedProjectWithSessions();
  renderDesktopApp(services.workbench);
  fireEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));
}

/** 预置一个没有任何历史会话的项目（新加项目 / 冷启动的树的形态）。 */
function seedProjectNoSessions(): void {
  useWorkspaceStore.setState({
    recentWorkspaces: [{ path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" }],
  });
  useSessionStore.setState({ sessions: [], sessionsByPath: {} });
}

/**
 * 模拟一次成功的真实连接：openRealWorkspace 落定会话 id、建立下行绑定，
 * 并回填该项目会话列表（startNewSession 以 isBound 判定连接成败）。
 */
function mockConnect(path: string, sessionId = "sess-1"): void {
  vi.mocked(openRealWorkspace).mockImplementation((target, options) => {
    if (target !== path) {
      return Promise.resolve(null);
    }
    options?.shouldFocus?.();
    useSessionStore.setState({ isDraftPreparing: false, isConnecting: false });
    useSessionStore.getState().bindSession({
      prompt: () => Promise.resolve({ stopReason: "end_turn" as const }),
      cancel: () => {},
    });
    useSessionStore
      .getState()
      .setSessions(useSessionStore.getState().sessionsByPath[path] ?? [], path);
    return Promise.resolve({ sessionId, draft: false });
  });
}

function seedSecondProjectWithSession(): void {
  useWorkspaceStore.setState({
    recentWorkspaces: [
      { path: PATH, lastOpenedAt: "2026-10-20T10:00:00Z" },
      { path: PATH_B, lastOpenedAt: "2026-10-20T09:00:00Z" },
    ],
  });
  const sessionsByPath = {
    ...services.project.sessions.catalog.getState().sessionsByPath,
    [PATH_B]: [
      { id: "sess-b1", title: "会话 · 他项目任务", updatedAt: "2026-10-21T08:30:00Z" },
    ],
  };
  mutableProjectCatalog(services.project.sessions).setState({ agentKey: "test-agent", sessionsByPath });
  useSessionStore.setState({ sessionsByPath });
}

/** 打开【+】弹出面板并切到指定 tab（默认 tab 无需切换）。
 *  【+】现住各分组标题行尾（ZCode PurposeSections 段头动作位），两个分组
 *  各有一枚，点第一枚（收藏组）。 */
async function openAddPanel(tab?: "新建项目"): Promise<void> {
  await userEvent.click(
    screen.getAllByRole("button", { name: "新建会话或添加项目" })[0]!,
  );
  const panel = screen.getByLabelText("新建会话面板");
  expect(panel).toBeInTheDocument();
  if (tab !== undefined) {
    await userEvent.click(within(panel).getByRole("tab", { name: tab }));
  }
}

/** 切到会话视角：列表头「切换视角」下拉的 radio 项（ViewModeSegmented
 *  分段控件已退役，切换入口收敛为 ZCode ProjectSidebarListHeader 形态）。 */
async function switchToSessionsView(): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: "切换视角" }));
  const viewMenu = screen.getByRole("menu", { name: "切换视角" });
  await userEvent.click(
    within(viewMenu).getByRole("menuitemradio", { name: "最近会话" }),
  );
}

beforeEach(async ({ onTestFinished }) => {
  window.localStorage.clear();
  const runtime = createDesktopRuntime(undefined, undefined, undefined, async (context) => {
    await installDesktopWorkbench(context);
    browserHost = context.host.browser;
    resumeContext = context;
  });
  onTestFinished(() => runtime.shutdown());
  services = await runtime.ready;
  bindTestLayout(services.workbench);
  useWorkspaceStore = mutableWorkspace(services.project);
  bindRuntimeServices(services.acpRuntime.protocol, services.agents);
  resetAll();
});

/** 树内会话行定位：内容空态的项目会话快捷列表与树同名，须收敛到树内。 */
function treeSession(name: RegExp | string): HTMLElement {
  return within(screen.getByLabelText("项目树")).getByRole("button", {
    name,
  });
}
describe("项目树 → 项目总览", () => {
  it("恢复空白会话时也在首发前准备模型", async () => {
    seedProjectWithSessions();
    const panels = services.workbench.panels.getState();
    panels.tool(PATH, "files");
    panels.selectScope(PATH, {
      agent: resumeContext.agents.selectedId,
      session: null,
    });
    panels.tool(PATH, "git");
    panels.selectScope(PATH);
    services.workbench.navigation
      .getState()
      .restoreContextView({ contextPath: null, viewId: null });
    localStorage.setItem(
      "aaw-desktop/layout/workbench-resume.v1",
      JSON.stringify({
        contextPath: PATH,
        viewId: "session",
        draft: true,
      }),
    );
    vi.mocked(openRealWorkspace).mockResolvedValue({
      sessionId: "new",
      draft: false,
    });
    const dispose = bindWorkbenchResume(resumeContext);
    try {
      expect(
        services.workbench.panels.getState().projects[pathKey(PATH)]?.active,
      ).toBe("git");
      await waitFor(() =>
        expect(openRealWorkspace).toHaveBeenCalledWith(
          PATH,
          expect.objectContaining({ forceNew: true, createFromDraft: true }),
        ),
      );
    } finally {
      dispose();
    }
  });
  it("使用另一份 W3 账号留下的本机工作台记录恢复项目", () => {
    seedProjectWithSessions();
    const navigation = services.workbench.navigation.getState();
    navigation.restoreContextView({ contextPath: null, viewId: null });
    localStorage.setItem("aaw-desktop/layout/workbench-resume.v1", JSON.stringify({
      user: "legacy-w3-account",
      contextPath: PATH,
      viewId: "project-overview",
    }));
    const dispose = bindWorkbenchResume(resumeContext);
    try {
      expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
      expect(useWorkbenchUiStore.getState().viewId).toBe("project-overview");
    } finally {
      dispose();
    }
  });

  it("已安装的 Project 在打开视图和重选同一视图时收起新建面板", async () => {
    renderProjectWithExpandedSessions();
    const navigation = services.workbench.navigation.getState();
    for (let repeat = 0; repeat < 2; repeat += 1) {
      await openAddPanel();
      act(() => navigation.openView("project-overview", PATH));
      expect(screen.queryByLabelText("新建会话面板")).not.toBeInTheDocument();
    }
  });
  it("点项目节点：内容区切到该项目总览", async () => {
    renderProjectWithExpandedSessions();
    // 名字按钮带 title=路径，与收藏 / 移除按钮区分
    await userEvent.click(within(screen.getByLabelText("项目树")).getByRole("button", { name: "更多操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "工作流" }));

    expect(screen.getByRole("heading", { name: NAME })).toBeInTheDocument();
    // 批次一注：旧 workflowUi.Overview 的「工作流状态」卡不再提供
    // （ADR 024 批次二收敛总览集成）
    expect(
      screen.queryByRole("region", { name: "工作流状态" }),
    ).not.toBeInTheDocument();
    expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
  });

  it("项目空态取消目录选择时静默返回，可重试并进入项目", async () => {
    vi.mocked(dialogHost.pickDirectory).mockResolvedValueOnce(null).mockResolvedValueOnce(PATH);
    renderDesktopApp(services.workbench);
    const add = within(screen.getByText(/从左侧选择或新建一个项目目录/).closest('[role="status"]') as HTMLElement)
      .getByRole("button", { name: "添加项目" });
    await userEvent.click(add);
    const pickButton = await screen.findByRole("button", {
      name: "添加文件夹",
    });
    await userEvent.click(pickButton);
    await waitFor(() => expect(pickButton).toBeEnabled());
    expect(
      within(screen.getByRole("dialog", { name: "创建项目" })).queryByRole("alert"),
    ).not.toBeInTheDocument();
    await userEvent.click(pickButton);
    await screen.findByText(PATH);
    await userEvent.click(screen.getByRole("button", { name: "创建项目" }));
    await waitFor(() => expect(projectFolderPath(useWorkspaceStore.getState().selectedPath ?? "")).toBe(PATH));
  });

  it("新建项目页可搜索并加回已移除的项目，弹窗保持打开", async () => {
    const path = services.project.projects.registerProject(PATH, {
      name: "恢复测试项目",
      relatedPaths: [],
    });
    await useWorkspaceStore.getState().removeFromRecent(path);
    renderDesktopApp(services.workbench);
    await openAddPanel("新建项目");
    const history = screen.getByRole("region", { name: "最近移除的项目" });
    const search = within(history).getByRole("searchbox");
    await userEvent.type(search, "找不到");
    expect(within(history).queryByRole("button", { name: "加回 恢复测试项目" })).toBeNull();
    await userEvent.clear(search);
    await userEvent.click(within(history).getByRole("button", { name: "加回 恢复测试项目" }));
    await waitFor(() => expect(history).not.toBeInTheDocument());
    expect(screen.getByLabelText("新建会话面板")).toBeInTheDocument();
    expect(useWorkspaceStore.getState().recentWorkspaces.map((entry) => entry.path)).toContain(path);
    expect(useWorkspaceStore.getState().activePath).toBeNull();
  });

  it("单条恢复记录可直接移除，清空记录需要确认", async () => {
    for (const [path, name] of [[PATH, "项目甲"], [PATH_B, "项目乙"]] as const) {
      services.project.projects.registerProject(path, { name, relatedPaths: [] });
      await useWorkspaceStore.getState().removeFromRecent(path);
    }
    renderDesktopApp(services.workbench);
    await openAddPanel("新建项目");
    const history = screen.getByRole("region", { name: "最近移除的项目" });
    await userEvent.click(within(history).getByRole("button", { name: "移除 项目甲 的恢复记录" }));
    await waitFor(() => expect(within(history).queryByText("项目甲")).toBeNull());
    const clear = within(history).getByRole("button", { name: "清空记录" });
    await userEvent.click(clear);
    const confirmation = screen.getByRole("dialog", { name: "清空恢复记录" });
    await userEvent.click(within(confirmation).getByRole("button", { name: "取消" }));
    expect(within(history).getByText("项目乙")).toBeInTheDocument();
    await userEvent.click(clear);
    await userEvent.click(within(screen.getByRole("dialog", { name: "清空恢复记录" })).getByRole("button", { name: "清空记录" }));
    await waitFor(() => expect(history).not.toBeInTheDocument());
    expect(useWorkspaceStore.getState().projectFolders?.[pathKey(PATH_B)]?.name).toBe("项目乙");
  });

  it("创建多目录项目后只新增一条项目，悬浮可见目录并可编辑", async () => {
    const primary = "D:/dev/new-project";
    const library = "D:/dev/shared-library";
    const docs = "D:/dev/docs";
    const single = services.project.projects.registerProject("D:/dev/separate", {
      name: "独立项目",
      relatedPaths: [],
    });
    vi.mocked(dialogHost.pickDirectory)
      .mockResolvedValueOnce(primary)
      .mockResolvedValueOnce(library)
      .mockResolvedValueOnce(docs);
    renderDesktopApp(services.workbench);
    await openAddPanel("新建项目");

    await userEvent.click(screen.getByRole("button", { name: "添加文件夹" }));
    await screen.findByText(primary);
    await userEvent.click(screen.getByRole("button", { name: "添加文件夹" }));
    await screen.findByText(library);
    await userEvent.click(screen.getByRole("button", { name: "创建项目" }));
    expect(
      await screen.findByRole("heading", { name: "new-project" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("新建会话面板")).not.toBeInTheDocument();

    const tree = screen.getByLabelText("项目树");
    const row = within(tree).getByRole("button", { name: "new-project" });
    expect(queryByHint(tree, library)).not.toBeInTheDocument();
    const project = useWorkspaceStore.getState().selectedPath!;
    expect(projectFolderPath(project)).toBe(primary);
    expect(project).not.toBe(single);
    expect(within(tree).getByRole("button", { name: "独立项目" }))
      .not.toHaveAttribute("aria-current");
    expect(row).toHaveAttribute("aria-current", "true");

    await userEvent.hover(row);
    const card = await screen.findByRole("group", { name: "项目详情" });
    expect(
      within(card)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([primary, library]);
    await userEvent.click(
      within(card).getByRole("button", { name: "编辑项目" }),
    );
    const editor = screen.getByRole("dialog", { name: "编辑项目" });
    expect(
      within(editor).queryByRole("button", { name: "移除 new-project" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      within(editor).getByRole("button", { name: "移除 shared-library" }),
    );
    await userEvent.click(
      within(editor).getByRole("button", { name: "添加文件夹" }),
    );
    await within(editor).findByText(docs);
    await userEvent.click(within(editor).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(editor).not.toBeInTheDocument());
    expect(
      useWorkspaceStore.getState().projectFolders?.[project]
        ?.relatedPaths,
    ).toEqual([docs]);
  });

  it("置顶交互：右键菜单「置顶」后项目节点进置顶带（无分组头），「取消置顶」移回", async () => {
    renderProjectWithExpandedSessions();
    const recentSection = screen.getByLabelText("项目");
    expect(getByHint(recentSection, PATH)).toBeInTheDocument();

    // 行尾常驻星按钮已收进右键菜单（ZCode TaskActionMenu 形态）：
    // 右键项目行 → 菜单「置顶」
    fireEvent.contextMenu(getByHint(recentSection, PATH));
    const pinMenu = screen.getByRole("menu", { name: "项目菜单" });
    await userEvent.click(
      within(pinMenu).getByRole("menuitem", { name: "置顶" }),
    );
    // 置顶后「最近打开」组内不再有该项目：分组头恒在（ZCode 分区结构
    // 不随内容消失），空组只是没有行；置顶行带无分组头（ZCode
    // SortableProjects 形态），按 aria-label「置顶」定位
    const recentSectionAfter = screen.getByLabelText("项目");
    expect(
      queryByHint(recentSectionAfter, PATH),
    ).not.toBeInTheDocument();
    const pinnedBand = screen.getByLabelText("置顶");
    expect(getByHint(pinnedBand, PATH)).toBeInTheDocument();

    // 再经右键菜单「取消置顶」移回（置顶带随之消失——无分组头）
    fireEvent.contextMenu(getByHint(pinnedBand, PATH));
    const unpinMenu = screen.getByRole("menu", { name: "项目菜单" });
    await userEvent.click(
      within(unpinMenu).getByRole("menuitem", { name: "取消置顶" }),
    );
    expect(screen.queryByLabelText("置顶")).not.toBeInTheDocument();
    expect(
      getByHint(screen.getByLabelText("项目"), PATH),
    ).toBeInTheDocument();
  });

  it("「从列表移除」确认后释放资源，失败保留树节点，成功后当前视图回落空态", async () => {
    seedProjectWithSessions();
    seedSecondProjectWithSession();
    renderDesktopApp(services.workbench);
    const tree = screen.getByLabelText("项目树");
    const row = getByHint(tree, PATH).parentElement!;
    await userEvent.click(within(row).getByRole("button", { name: "更多操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "工作流" }));
    expect(screen.getByRole("heading", { name: NAME })).toBeInTheDocument();

    const openConfirmation = async () => {
      await waitFor(() => expect(screen.queryByRole("menu", { name: "项目菜单" })).toBeNull());
      fireEvent.contextMenu(getByHint(tree, PATH));
      const menu = screen.getByRole("menu", { name: "项目菜单" });
      await userEvent.click(within(menu).getByRole("menuitem", { name: "从列表移除" }));
      return screen.getByRole("dialog", { name: "确认移除项目" });
    };

    const cancelled = await openConfirmation();
    expect(cancelled).toHaveTextContent(PATH);
    expect(closeProjectRuntime).not.toHaveBeenCalled();
    await userEvent.click(within(cancelled).getByRole("button", { name: "取消" }));
    expect(getByHint(tree, PATH)).toBeInTheDocument();
    expect(closeProjectRuntime).not.toHaveBeenCalled();

    vi.mocked(closeProjectRuntime).mockRejectedValueOnce(new Error("关闭超时"));
    const failed = await openConfirmation();
    await userEvent.click(within(failed).getByRole("button", { name: "确认移除" }));
    expect(await screen.findByText(/移除项目失败.*关闭超时/)).toBeInTheDocument();
    expect(getByHint(tree, PATH)).toBeInTheDocument();
    expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
    expect(useWorkspaceStore.getState().removedProjects).toEqual([]);

    const accepted = await openConfirmation();
    await userEvent.click(within(accepted).getByRole("button", { name: "确认移除" }));
    await waitFor(() => expect(queryByHint(tree, PATH)).not.toBeInTheDocument());
    expect(getByHint(tree, PATH_B)).toBeInTheDocument();
    expect(vi.mocked(closeProjectRuntime).mock.calls).toEqual([[PATH], [PATH]]);
    expect(
      screen.getByText(/从左侧选择或新建一个项目目录/),
    ).toBeInTheDocument();
    expect(useWorkbenchUiStore.getState().contextPath).toBeNull();
    expect(useWorkspaceStore.getState().removedProjects.map((entry) => entry.path)).toEqual([PATH]);
  });
});

describe("项目树 → 会话子节点", () => {
  it("项目未连接：冷连接直接载入目标会话，内容区切到会话视图", async () => {
    seedProjectWithSessions();
    vi.mocked(openRealWorkspace).mockResolvedValue({
      sessionId: "sess-1",
      draft: false,
    });
    vi.mocked(switchRealSession).mockResolvedValue(true);
    renderDesktopApp(services.workbench);
    fireEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));

    await userEvent.click(treeSession(/会话 · 旧任务/));

    // 未连接 → 冷连接并点名载入目标会话（单次回放，别的会话不涌进
    // 视图）；activePath 落地后 RealSessionRuntime 的装配 effect 会对
    // 同路径补一次幂等调用
    expect(openRealWorkspace).toHaveBeenCalledWith(
      PATH,
      expect.objectContaining({ sessionId: "sess-1" }),
    );
    expect(openRealWorkspace).not.toHaveBeenCalledWith(PATH, {
      listOnly: true,
    });
    expect(switchRealSession).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().activePath).toBe(PATH);
    expect(useSessionStore.getState().activeSessionId).toBe("sess-1");
    expect(screen.getByLabelText("会话视图")).toBeInTheDocument();

    // 已连接同一项目：再点另一会话不再重连，只切换会话
    await userEvent.click(treeSession(/会话 · 更早任务/));
    expect(openRealWorkspace).toHaveBeenCalledTimes(2);
    expect(openRealWorkspace).toHaveBeenLastCalledWith(
      PATH,
      expect.objectContaining({ sessionId: "sess-2" }),
    );
    expect(useSessionStore.getState().activeSessionId).toBe("sess-2");
  });

  it("切换失败（会话过期等）：乐观切到的会话视图回滚，聚焦保持原样", async () => {
    seedProjectWithSessions();
    vi.mocked(openRealWorkspace).mockResolvedValue(null);
    renderDesktopApp(services.workbench);
    fireEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));

    await userEvent.click(treeSession(/会话 · 旧任务/));

    expect(switchRealSession).not.toHaveBeenCalled();
    // 失败即回滚：乐观切进来的会话视图退场，回到点击前的总览
    await waitFor(() => {
      expect(screen.queryByLabelText("会话视图")).not.toBeInTheDocument();
    });
    expect(useSessionStore.getState().activeSessionId).toBeNull();
  });

  it("点击会话立即有反馈：连接还没完成，会话视图与目标行高亮已就位", async () => {
    seedProjectWithSessions();
    let finishConnection!: (value: null) => void;
    vi.mocked(openRealWorkspace).mockImplementation(() => {
      useSessionStore.getState().setConnecting(true);
      return new Promise((resolve) => { finishConnection = resolve; });
    });
    renderDesktopApp(services.workbench);
    fireEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));

    await userEvent.click(treeSession(/会话 · 旧任务/));

    expect(screen.getByLabelText("会话视图")).toBeInTheDocument();
    // 欢迎语改版后连接文案 caption 退役：连接中反馈 = 会话内出现启动页
    expect(
      screen.getByRole("heading", { name: "Awesome Agent Workspace" }),
    ).toBeInTheDocument();
    // 乐观高亮：activeSessionId 还没落，目标行已呈选中态
    expect(
      screen.getByRole("button", { name: /会话 · 旧任务/ }),
    ).toHaveAttribute("aria-current", "true");
    await act(() => {
      finishConnection(null);
      return Promise.resolve();
    });
  });

  it("先会话后项目：回总览后会话行退光，项目行是唯一选中（双焦点锁定）", async () => {
    seedProjectWithSessions();
    vi.mocked(openRealWorkspace).mockResolvedValue({
      sessionId: "sess-1",
      draft: false,
    });
    vi.mocked(switchRealSession).mockResolvedValue(true);
    renderDesktopApp(services.workbench);
    fireEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));
    const SELECTED_CLASS = "bg-(--color-selected)";

    // 先进会话视图（会话行亮）
    await userEvent.click(treeSession(/会话 · 旧任务/));
    expect(treeSession(/会话 · 旧任务/).closest("li")!.className).toContain(
      SELECTED_CLASS,
    );

    // 再点项目回总览：会话行必须退光——activeSessionId 未清，
    // 但高亮由「内容区正在显示谁」门控，全树只允许一个答案
    await userEvent.click(within(screen.getByLabelText("项目树")).getByRole("button", { name: "更多操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "工作流" }));
    expect(screen.queryByLabelText("会话视图")).not.toBeInTheDocument();
    expect(treeSession(/会话 · 旧任务/)).not.toHaveAttribute("aria-current");
    expect(
      (getAllByHint(document.body, PATH)[0] as HTMLElement).closest("div")?.className,
    ).toContain(SELECTED_CLASS);
  });

  it("当前打开的会话子节点高亮（aria-current）", () => {
    seedProjectWithSessions();
    useSessionStore.setState({
      agentKey: "test-agent",
      activeSessionId: "sess-1",
    });
    // 高亮门控：内容区正在显示该会话（会话视图）才亮
    useWorkbenchUiStore.setState({ viewId: "session", contextPath: PATH });
    renderDesktopApp(services.workbench);
    fireEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));
    const activeNode = screen.getByRole("button", {
      name: /会话 · 旧任务/,
    });
    expect(activeNode).toHaveAttribute("aria-current", "true");
    expect(
      screen.getByRole("button", { name: /会话 · 更早任务/ }),
    ).not.toHaveAttribute("aria-current");
  });

  it("会话视图下只有会话行呈选中态：项目行不再同时亮（父节点不算选中）", async () => {
    seedProjectWithSessions();
    vi.mocked(openRealWorkspace).mockResolvedValue({
      sessionId: "sess-1",
      draft: false,
    });
    vi.mocked(switchRealSession).mockResolvedValue(true);
    renderDesktopApp(services.workbench);
    fireEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));
    const SELECTED_CLASS = "bg-(--color-selected)";

    // 先选中该项目（总览态 → 项目行是唯一选中项）
    await userEvent.click(within(screen.getByLabelText("项目树")).getByRole("button", { name: "更多操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "工作流" }));
    expect(
      (getAllByHint(document.body, PATH)[0] as HTMLElement).closest("div")?.className,
    ).toContain(SELECTED_CLASS);

    // 进会话视图：选中落点转到会话行，项目行退回普通行
    await userEvent.click(treeSession(/会话 · 旧任务/));
    expect(screen.getByLabelText("会话视图")).toBeInTheDocument();
    expect(treeSession(/会话 · 旧任务/).closest("li")!.className).toContain(
      SELECTED_CLASS,
    );
    expect(
      getAllByHint(document.body, PATH)[0]?.closest("div")?.className,
    ).not.toContain(SELECTED_CLASS);
  });
});

describe("项目树徽标与展开", () => {
  it("连接徽标（树行尾点形态）：未连接不渲染徽标（行尾无状态点）", () => {
    renderProjectWithExpandedSessions();
    // 「未连接」是列表里绝大多数项目的常态：不渲染灰点，避免逐行噪声
    expect(screen.queryByLabelText("未连接")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("已连接")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("连接中")).not.toBeInTheDocument();
  });

  it("连接状态点已移除：项目行任何连接态都不呈现（模型 a）", () => {
    seedProjectWithSessions();
    useWorkspaceStore.setState({ activePath: PATH });
    useSessionStore.setState({ isBound: true, isConnecting: true });
    renderDesktopApp(services.workbench);
    expect(screen.queryByLabelText("已连接")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("连接中")).not.toBeInTheDocument();
  });
  it("主动打开会话会临时展开项目", async () => {
    seedProjectWithSessions();
    vi.mocked(openRealWorkspace).mockResolvedValue({ sessionId: "sess-1", draft: false });
    renderDesktopApp(services.workbench);
    const row = getByHint(screen.getByLabelText("项目树"), PATH);
    expect(row).toHaveAttribute("aria-expanded", "false");
    await act(async () => services.project.sessions.openSessionFromEntry(PATH, "sess-1"));
    expect(row).toHaveAttribute("aria-expanded", "true");
  });

  it("加载历史会话后项目保持收起；可手动展开", async () => {
    seedProjectWithSessions();
    renderDesktopApp(services.workbench);
    expect(screen.queryByRole("button", { name: /会话 · 旧任务/ })).not.toBeInTheDocument();
    await userEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));
    expect(screen.getByRole("button", { name: /会话 · 旧任务/ })).toBeInTheDocument();
  });

  it("单击项目标题：收起 / 展开目录（折叠入口收敛到标题，行尾让位动作栏）", async () => {
    renderProjectWithExpandedSessions();
    expect(
      screen.getByRole("button", { name: /会话 · 旧任务/ }),
    ).toBeInTheDocument();

    const title = getByHint(screen.getByLabelText("项目树"), PATH);
    await userEvent.click(title);
    expect(
      screen.queryByRole("button", { name: /会话 · 旧任务/ }),
    ).not.toBeInTheDocument();

    await userEvent.click(title);
    expect(
      screen.getByRole("button", { name: /会话 · 旧任务/ }),
    ).toBeInTheDocument();
  });
});

describe("项目树 → 新会话（普通会话）", () => {
  /** 项目行内的「新建会话」钮（行尾动作栏）：顶部新建行（NewTaskButtonGroup）
   *  与行尾动作栏同名，须收敛到项目行 li 内定位。 */
  function rowNewSessionButton(): HTMLElement {
    const row = getByHint(screen.getByLabelText("项目"), PATH);
    const li = row.closest("li");
    if (li === null) {
      throw new Error("项目行 li 不存在");
    }
    return within(li as HTMLElement).getByRole("button", {
      name: "新建会话",
    });
  }

  it("点「+ 新会话」：等待首条消息创建会话，不显示侧栏草稿条目", async () => {
    seedProjectWithSessions();
    mockConnect(PATH);
    renderDesktopApp(services.workbench);
    await userEvent.click(rowNewSessionButton());

    // 主动新建跳过历史恢复，在可编辑草稿后方立即创建会话。
    await waitFor(() => {
      const call = vi
        .mocked(openRealWorkspace)
        .mock.calls.find(([path]) => path === PATH);
      expect(call?.[1]).toMatchObject({ forceNew: true, createFromDraft: true });
      expect(typeof call?.[1]?.shouldFocus).toBe("function");
    });
    expect(await screen.findByLabelText("会话视图")).toBeInTheDocument();
    expect(screen.queryByLabelText("新对话（草稿）")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("放弃草稿")).not.toBeInTheDocument();
    // 未连接先连接：activePath 落地
    expect(useWorkspaceStore.getState().activePath).toBe(PATH);
    expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
    // 向导不是入口（批次一注：旧 AawPanel 的入口启动向导已随引擎线移植
    // 删除，启动器并入 workflow 面板——这里断言其不在文档中）
    expect(screen.queryByLabelText("入口启动向导")).not.toBeInTheDocument();
  });

  it("没有历史会话的项目也可以展开并新建（空项目在树上不是死路）", async () => {
    seedProjectNoSessions();
    mockConnect(PATH);
    renderDesktopApp(services.workbench);

    // 无历史：默认收起；展开后行尾动作栏即有「新建会话」——空项目不是死路
    await userEvent.click(
      getByHint(screen.getByLabelText("项目树"), PATH),
    );
    expect(rowNewSessionButton()).toBeInTheDocument();
  });

  it("连接失败保留可编辑草稿并显示重试入口", async () => {
    seedProjectWithSessions();
    vi.mocked(openRealWorkspace).mockImplementation((path) => {
      useWorkspaceStore
        .getState()
        .reportConnectFailure(path, "chrys.exe 不存在");
      return Promise.resolve(null);
    });
    renderDesktopApp(services.workbench);
    await userEvent.click(rowNewSessionButton());

    expect(await screen.findByLabelText("会话视图")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "重试连接" }),
    ).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "消息输入框" });
    expect(input).toBeEnabled();
    await userEvent.type(input, "保留我的草稿");
    expect(input).toHaveValue("保留我的草稿");
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    expect(screen.getAllByText(/chrys.exe 不存在/).length).toBeGreaterThan(0);
  });
});

describe("会话内 AAW 面板", () => {
  /** 落到会话视图（项目已连接 + 有绑定）。 */
  function seedSessionView(): void {
    seedProjectWithSessions();
    useWorkbenchUiStore.setState({ viewId: "session", contextPath: PATH });
    useWorkspaceStore.setState({ activePath: PATH, selectedPath: PATH });
    useSessionStore.setState({
      agentKey: "test-agent",
      activeSessionId: "sess-1",
    });
    useSessionStore.getState().bindSession({
      prompt: () => Promise.resolve({ stopReason: "end_turn" as const }),
      cancel: () => {},
    });
  }

  it("从信息流在当前项目的右栏预览绝对路径，按路径复用标签并提示无效文件", async () => {
    const first = "D:/outside/demo.html";
    const second = "D:/other/demo.html";
    const folder = "D:/outside/folder";
    const missing = "D:/outside/missing.html";
    let disappeared = false;
    const stat = vi.spyOn(NativePanelService.prototype, "stat").mockImplementation((path) => {
      if (path === missing && disappeared) return Promise.reject(new Error("文件已不存在"));
      return Promise.resolve({ path, name: path.split("/").at(-1)!, directory: path === folder, symlink: false });
    });
    const preview = vi.spyOn(NativePanelService.prototype, "preview").mockResolvedValue({
      kind: "text",
      content: "<h1>预览源码</h1>",
      mime: "text/html",
      bytes: 21,
    });
    try {
      seedSessionView();
      useSessionStore.setState({
        workingDirectory: PATH,
        items: [{
          kind: "assistant",
          id: "absolute-file-message",
          text: "看 `D:\\outside\\demo.html:2` 和 `D:/outside/missing.html`。\n\n~~~text\nD:/other/demo.html#L7\nD:/outside/folder\n~~~",
          isStreaming: false,
          createdAt: "",
        }],
      });
      renderDesktopApp(services.workbench);
      const message = within(document.querySelector('[data-item-id="absolute-file-message"]') as HTMLElement);
      const firstLink = await message.findByRole("button", { name: /^demo\.html$/ });
      const secondLink = await message.findByRole("button", { name: "D:/other/demo.html#L7" });
      expect(stat.mock.calls.flat()).toContain(first);

      const panel = () => useRightPanelStore.getState().projects[pathKey(PATH)];
      await userEvent.click(firstLink);
      await waitFor(() => expect(panel()?.active).toBe("file:" + pathKey(first)));
      expect(panel()?.open).toBe(true);
      expect(panel()?.tabs[0]?.data).toEqual({ path: first, line: 2 });
      await waitFor(() => expect(preview).toHaveBeenCalledWith(first));

      await userEvent.click(secondLink);
      await waitFor(() => expect(panel()?.active).toBe("file:" + pathKey(second)));
      expect(panel()?.tabs[1]?.data).toEqual({ path: second, line: 7 });
      await userEvent.click(firstLink);
      await waitFor(() => expect(panel()?.active).toBe("file:" + pathKey(first)));
      expect(panel()?.tabs.map((tab) => tab.data?.path)).toEqual([first, second]);

      await userEvent.click(message.getByRole("button", { name: "D:/outside/folder" }));
      await waitFor(() => expect(panel()?.active).toBe("directory:" + pathKey(folder)));
      disappeared = true;
      await userEvent.click(await message.findByRole("button", { name: "missing.html" }));
      expect(await message.findByText("文件已不存在")).toHaveAttribute("role", "alert");
      expect(panel()?.tabs.map((tab) => tab.data?.path)).toEqual([first, second, folder]);
    } finally {
      stat.mockRestore();
      preview.mockRestore();
    }
  });

  it("项目内目录的 Markdown 链接和代码路径定位到同一个文件树，缺失路径保持原文", async () => {
    seedSessionView();
    const folder = PATH + "/reports.xlsx";
    const directories = vi.spyOn(NativePanelService.prototype, "directory").mockImplementation((path) =>
      Promise.resolve({ entries: path === PATH ? [{ path: folder, name: "reports.xlsx", directory: true, symlink: false }] : [], truncated: false }));
    const stat = vi.spyOn(NativePanelService.prototype, "stat").mockImplementation((path) => {
      if (path !== PATH && path !== folder) return Promise.reject(new Error("找不到目标"));
      return Promise.resolve({ path, name: path.split("/").at(-1)!, directory: true, symlink: false });
    });
    try {
      useSessionStore.setState({ workingDirectory: PATH, items: [{
        kind: "assistant", id: "folder-message", text: `[目录](${folder}) 和 \`reports.xlsx\`，以及 [缺失](missing.txt)`, isStreaming: false, createdAt: "",
      }] });
      renderDesktopApp(services.workbench);
      const message = within(document.querySelector('[data-item-id="folder-message"]') as HTMLElement);
      for (const name of ["目录", "reports.xlsx"]) {
        await userEvent.click(await message.findByRole("button", { name }));
        await waitFor(() => expect(useRightPanelStore.getState().projects[pathKey(PATH)]).toMatchObject({
          active: "files", tabs: [expect.objectContaining({ id: "files", data: { root: PATH, directory: folder } })],
        }));
      }
      const row = await screen.findByRole("treeitem", { name: "reports.xlsx" });
      expect(row).toHaveAttribute("aria-selected", "true");
      expect(row).toHaveAttribute("aria-expanded", "true");
      expect(message.queryByRole("button", { name: "缺失" })).toBeNull();
    } finally { stat.mockRestore(); directories.mockRestore(); }
  });

  it("独立页面的正文和嵌入回复标明系统浏览器，保留页面限制且不唤起后台项目", async () => {
    seedSessionView();
    const system = vi.spyOn(window, "open").mockReturnValue(null);
    const project = vi.fn().mockResolvedValue(undefined);
    const url = "https://example.test/report?q=1#summary";
    const local = "http://localhost:8123/";
    services.workbench.register("sidebar", {
      id: "independent",
      label: "独立页面",
      Icon: () => null,
      View: () => null,
      WorkArea: () => (
        <>
          <MarkdownView text={`[报告](${url}) 和 [本地文件](./plan.md)`} />
          <MarkdownView
            text={local}
            replyFiles={{ root: PATH, canOpenUrl: () => false }}
            onOpenExternal={project}
          />
          <MarkdownView text={`[受限链接](${local})`} canOpenUrl={() => false} />
        </>
      ),
    });
    useWorkbenchUiStore.setState({ sidebarId: "independent" });
    try {
      renderDesktopApp(services.workbench);
      for (const [name, href] of [["报告", url], [local, local]] as const) {
        const link = await screen.findByRole("button", { name });
        expect(link).toHaveTextContent("系统浏览器");
        expect(link).toHaveAccessibleDescription("用系统浏览器打开");
        await userEvent.click(link);
        expect(system).toHaveBeenLastCalledWith(href, "_blank", "noopener,noreferrer");
      }
      for (const name of ["受限链接", "本地文件"]) {
        expect(screen.queryByRole("button", { name })).toBeNull();
        expect(screen.getByText(name)).not.toHaveClass("text-accent-ink");
      }
      expect(system).toHaveBeenCalledTimes(2);
      expect(project).not.toHaveBeenCalled();
      expect(useRightPanelStore.getState().projects[pathKey(PATH)]?.open).toBeFalsy();
    } finally {
      system.mockRestore();
    }
  });

  const signedUrl = "http://localhost:5173/preview?sig=abc_&a[]=A+B&amp;z=2&price=$5-$10&last=abc_";

  it.each([
    { mode: "历史消息先于项目恢复", initialPath: null, isFullView: false },
    { mode: "从另一项目恢复历史消息", initialPath: PATH_B, isFullView: false },
    { mode: "完整视图停在对话页", initialPath: PATH, isFullView: true },
  ])("$mode，点击回复中的网址在当前会话浏览器打开一次", async ({ initialPath, isFullView }) => {
    seedSessionView();
    const url = initialPath === null ? signedUrl : "http://localhost:5173/preview?tab=report#summary";
    const name = initialPath === null ? url : "预览报告";
    const text = initialPath === null ? `预览 ${url}` : `[预览报告](${url})`;
    useSessionStore.setState({
      workingDirectory: PATH,
      items: [{
        kind: "assistant", id: "url-message", text, isStreaming: false, createdAt: "",
      }],
    });
    useWorkspaceStore.setState({ activePath: initialPath });
    if (isFullView) {
      const panel = useRightPanelStore.getState();
      panel.tool(PATH, "browser");
      panel.fullViewOpen(PATH, "conversation");
    }
    const space = vi.spyOn(browserHost, "createSpace").mockResolvedValue({
      browserId: "browser", windowId: "main", workspaceId: PATH, sessionId: "sess-1",
      generation: 1, agentActive: false, manualTakeover: false, tabs: [],
    });
    const restore = vi.spyOn(browserHost, "readRestore").mockResolvedValue({
      epoch: "", revision: null, urls: [],
    });
    const createTab = vi.spyOn(browserHost, "createTab").mockResolvedValue({
      tabId: "preview", sessionId: "sess-1", generation: 1, lifecycle: "ready", committedUrl: url,
      control: { controller: "user", generation: 1, ownerSessionId: "sess-1" },
    });
    try {
      renderDesktopApp(services.workbench);
      if (initialPath !== PATH) {
        // 冷启动时，历史正文可能在 openWorkspace 发布当前项目之前挂载。
        expect(await screen.findByRole("button", { name })).toBeVisible();
        act(() => useWorkspaceStore.getState().openWorkspace(PATH));
      }
      const link = await screen.findByRole("button", { name });
      expect(link).not.toHaveTextContent("系统浏览器");
      await userEvent.click(link);
      await waitFor(() =>
        expect(createTab).toHaveBeenCalledExactlyOnceWith("sess-1", url, expect.anything()),
      );
      expect(space).toHaveBeenCalledWith("main", PATH, "sess-1");
      const panel = useRightPanelStore.getState().projects[pathKey(PATH)];
      expect(panel).toMatchObject({ open: true, active: "browser" });
      expect(panel?.fullView?.surface).toBe(isFullView ? "side-pane" : undefined);
    } finally {
      createTab.mockRestore();
      restore.mockRestore();
      space.mockRestore();
    }
  });

  it("信息流带标题的 Markdown 网址按原文匹配插件，选定后只把原始网址交给该插件", async () => {
    seedSessionView();
    const resolve = vi.fn(() => Promise.resolve());
    const unregister = services.workbench.register("pathResolvers", {
      id: "signed-preview",
      label: "签名预览",
      supports: (target) => target.kind === "url" && target.path === signedUrl,
      resolve,
    });
    try {
      useSessionStore.setState({
        workingDirectory: PATH,
        items: [{
          kind: "assistant", id: "signed-link", text: `[预览报告](${signedUrl})`,
          isStreaming: false, createdAt: "",
        }],
      });
      renderDesktopApp(services.workbench);
      await userEvent.click(await screen.findByRole("button", { name: "预览报告" }));
      const menu = within(await screen.findByRole("menu", { name: "打开方式" }));
      expect(menu.getByRole("menuitem", { name: "在内嵌浏览器打开" })).toBeVisible();
      expect(resolve).not.toHaveBeenCalled();
      await userEvent.click(menu.getByRole("menuitem", { name: "签名预览" }));
      await waitFor(() => expect(resolve).toHaveBeenCalledExactlyOnceWith(
        { kind: "url", path: signedUrl }, PATH, undefined,
      ));
      expect(useRightPanelStore.getState().projects[pathKey(PATH)]?.active).not.toBe("browser");
    } finally {
      act(unregister);
    }
  });

  it("网页引用进入会话浏览器；远程路径保留主机身份，切换会话后丢弃迟到的检查", async () => {
    seedSessionView();
    const project = "//aaw-remote/demo/worktree";
    const file = "//aaw-remote/demo/worktree/README.md";
    const stat = vi.spyOn(services.documents, "stat").mockResolvedValue({
      path: file, name: "README.md", directory: false, symlink: false,
    });
    try {
      const workbench = services.workbench;
      await expect(workbench.openPath(PATH, "https://example.test/report")).resolves.toBe(true);
      expect(useRightPanelStore.getState().projects[pathKey(PATH)]?.active).toBe("browser");
      expect(stat).not.toHaveBeenCalled();
      workbench.navigation.getState().openView("session", project);
      let current = true;
      const pending = workbench.openPath(project, "/worktree/README.md", 8, () => current);
      current = false;
      await expect(pending).resolves.toBe(false);
      expect(stat).toHaveBeenCalledWith(file);
      expect(useRightPanelStore.getState().projects[pathKey(project)]?.active).toBeUndefined();
      await expect(workbench.openPath(project, "//aaw-remote/other/file")).rejects.toThrow("远程主机");
    } finally { stat.mockRestore(); }
  });

  it("信息流按插件声明选择打开方式，卸载后恢复直接打开", async () => {
    seedSessionView();
    const path = PATH + "/report.xlsx";
    const openSystem = vi.spyOn(services.documents, "openInFileManager").mockResolvedValue(undefined);
    const hostStat = vi.spyOn(NativePanelService.prototype, "stat").mockImplementation((target) =>
      Promise.resolve({ path: target, name: target.split("/").at(-1)!, directory: target === PATH, symlink: false }));
    const register = (id: string) => services.workbench.register("pathResolvers", {
      id, label: id,
      supports: (target) => target.kind === "file" && target.path.endsWith(".xlsx"),
      resolve: () => ({ id, kind: id }),
    });
    const first = register("表格预览");
    const second = register("电子表格");
    try {
      useSessionStore.setState({ workingDirectory: PATH, items: [{
        kind: "assistant", id: "spreadsheet", text: "打开 [报表](report.xlsx) 或 `report.xlsx`", isStreaming: false, createdAt: "",
      }] });
      renderDesktopApp(services.workbench);
      await userEvent.click(await screen.findByRole("button", { name: "报表" }));
      const menu = await screen.findByRole("menu", { name: "打开方式" });
      expect(within(menu).getByRole("menuitem", { name: "表格预览" })).toBeVisible();
      expect(within(menu).getByRole("menuitem", { name: "使用系统默认应用打开" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("menu", { name: "打开方式" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "报表" }));
      await userEvent.click(await screen.findByRole("menuitem", { name: "电子表格" }));
      const active = () => useRightPanelStore.getState().projects[pathKey(PATH)]?.active;
      await waitFor(() => expect(active()).toBe("电子表格"));
      act(second);
      act(first);
      await userEvent.click(await screen.findByRole("button", { name: "report.xlsx" }));
      await waitFor(() => expect(openSystem).toHaveBeenCalledWith(path, "open-document"));
      expect(active()).toBe("电子表格");
      expect(screen.queryByRole("menu", { name: "打开方式" })).toBeNull();
      expect(hostStat).toHaveBeenCalledWith(path);
    } finally {
      act(first); act(second); hostStat.mockRestore(); openSystem.mockRestore();
    }
  });

  it("信息流点击本机 HTML 时可选择源码或内嵌浏览器", async () => {
    seedSessionView();
    const path = PATH + "/index.html";
    const available = vi.spyOn(browserHost, "isLocalHtmlAvailable").mockReturnValue(true);
    const stat = vi.spyOn(NativePanelService.prototype, "stat").mockImplementation((target) =>
      Promise.resolve({
        path: target,
        name: target.split("/").at(-1)!,
        directory: target === PATH,
        symlink: false,
      }),
    );
    try {
      useSessionStore.setState({ workingDirectory: PATH, items: [{
        kind: "assistant", id: "html-link", text: "打开 [生成的网页](index.html)", isStreaming: false, createdAt: "",
      }] });
      renderDesktopApp(services.workbench);
      const link = await screen.findByRole("button", { name: "生成的网页" });
      const active = () => useRightPanelStore.getState().projects[pathKey(PATH)]?.active;
      vi.spyOn(link, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 90, 100, 24));
      await userEvent.click(link);
      const chooser = () => screen.findByRole("menu", { name: "打开方式" });
      const menu = await chooser();
      expect(menu).toHaveStyle({ left: "120px", top: "118px" });
      expect(screen.queryByRole("dialog", { name: "打开方式" })).toBeNull();
      await userEvent.click(within(menu).getByRole("menuitem", { name: "查看源码" }));
      await waitFor(() => expect(active()).toBe("file:" + pathKey(path)));
      await userEvent.click(link);
      await userEvent.click(within(await chooser()).getByRole("menuitem", { name: "在内嵌浏览器打开" }));
      await waitFor(() => expect(active()).toBe("browser"));
    } finally {
      available.mockRestore();
      stat.mockRestore();
    }
  });

  it("默认收起：AAW 是增强不是前置，对话先占主区；顶栏分栏钮展开", async () => {
    seedSessionView();
    // 分栏钮重开右栏时回到记忆的上次分段：预置 AAW 为上次分段（PanelButtons
    // 逐工具按钮已退役，右栏入口收敛为顶栏 side-pane-toggle）。新标签模型下
    // AAW 是单例 tab，渲染矩阵按 tabs 查找——预置须带 {id:"aaw",kind:"aaw"}。
    useRightPanelStore.setState({
      projects: {
        "d:/dev/demo-project": {
          open: false,
          active: "aaw",
          tabs: [{ id: "aaw", kind: "aaw", openedAt: 1 }],
        },
      },
    });
    renderDesktopApp(services.workbench);

    expect(screen.queryByLabelText("AAW 面板")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("side-pane-toggle"));
    expect(screen.getByLabelText("AAW 面板")).toBeInTheDocument();
    // 对话仍在：面板是右侧并列栏，不是替换
    expect(screen.getByLabelText("会话视图")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("side-pane-toggle"));
    expect(screen.queryByLabelText("AAW 面板")).not.toBeInTheDocument();
  });

  // 「启动」分段：向导生成首条 prompt 的用例随旧 AawPanel 的入口启动向导
  // 删除（ADR 024 §5：launch/entryWizard 由面板内启动器替代，批次二对账）。
});

describe("【+】弹出面板", () => {
  it("默认「新建会话」tab 列出已知项目（含连接徽标）；点项目关面板并开新会话", async () => {
    seedProjectWithSessions();
    mockConnect(PATH);
    renderDesktopApp(services.workbench);
    await openAddPanel();

    // 已知项目（收藏 + 最近）出现在面板里；未连接的项目不带状态徽标
    //（「未连接」不逐行重复，只在有连接状态时才出现）
    const panel = screen.getByLabelText("新建会话面板");
    expect(getByHint(panel, PATH)).toBeInTheDocument();
    expect(within(panel).queryByLabelText("未连接")).not.toBeInTheDocument();
    // 触发按钮呈展开态（【+】在分组标题行尾，两个分组各一枚，取第一枚）
    expect(
      screen.getAllByRole("button", { name: "新建会话或添加项目" })[0]!,
    ).toHaveAttribute("aria-expanded", "true");

    // 点项目行：关面板，内容区切到该项目上下文的入口向导
    await userEvent.click(getByHint(panel, PATH));
    expect(screen.queryByLabelText("新建会话面板")).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "新建会话或添加项目" })[0]!,
    ).toHaveAttribute("aria-expanded", "false");
    expect(await screen.findByLabelText("会话视图")).toBeInTheDocument();
    expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
    const greeting = within(await screen.findByTestId("draft-greeting-hero")).getByRole("heading");
    const oldUser = services.account.state.getState().currentUser;
    expect(greeting).toHaveTextContent(`，${oldUser?.name}，今天想推进什么？`);
    act(() => { services.account.loginAsDev({ name: "新显示名", employeeId: "100002" }); });
    expect(greeting).toHaveTextContent("，新显示名，今天想推进什么？");
    expect(useWorkbenchUiStore.getState().contextPath).toBe(PATH);
  });

  it("点遮罩外部与按 Esc 关闭；无已知项目时新建会话 tab 呈空态提示", async () => {
    renderDesktopApp(services.workbench);
    const trigger = screen.getAllByRole("button", {
      name: "新建会话或添加项目",
    })[0]!;
    await userEvent.click(trigger);
    const panel = screen.getByLabelText("新建会话面板");
    expect(within(panel).getByText(/暂无已有项目/)).toBeInTheDocument();

    // ModalShell 点击遮罩关闭
    fireEvent.click(panel.parentElement!);
    expect(screen.queryByLabelText("新建会话面板")).not.toBeInTheDocument();

    // 再开一次，按 Esc 关闭
    await userEvent.click(trigger);
    expect(screen.getByLabelText("新建会话面板")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText("新建会话面板")).not.toBeInTheDocument();
  });

  it("「新建项目」tab：对话框取消时静默保留面板和选目录入口", async () => {
    vi.mocked(dialogHost.pickDirectory).mockResolvedValue(null);
    renderDesktopApp(services.workbench);
    await openAddPanel("新建项目");

    const panel = screen.getByLabelText("新建会话面板");
    const pickButton = within(panel).getByRole("button", { name: "添加文件夹" });
    await userEvent.click(pickButton);
    await waitFor(() => expect(pickButton).toBeEnabled());
    expect(panel).toBeInTheDocument();
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("侧边栏收起与展开", () => {
  it("点树带开关收起：树列整体隐藏（保留向右拖出的热区），开关移入顶栏左端；再点展开并持久化", async () => {
    renderProjectWithExpandedSessions();
    const tree = screen.getByLabelText("项目树");

    // 收起的入口在树列顶部拖拽带（ZCode project-sidebar 的 h-12 拖拽带同位）
    await userEvent.click(
      within(tree).getByRole("button", { name: "展开/收起侧边栏" }),
    );
    // 收起态：隐藏项目树，保留拖动热区；开关移到顶栏左端
    // （ZCode DesktopTopOverlay 同位）
    expect(screen.getByLabelText("项目树")).not.toBeVisible();
    expect(
      screen.getByRole("separator", { name: "调整左栏宽度" }),
    ).toBeVisible();
    expect(screen.getByTestId("workspace-header")).toBeInTheDocument();
    const headerToggle = screen
      .getByTestId("workspace-header")
      .querySelector("button[aria-label='展开/收起侧边栏']");
    expect(headerToggle).not.toBeNull();
    // 收起态持久化（aaw-desktop/layout/sidebar-collapsed = "1"）
    expect(
      window.localStorage.getItem("aaw-desktop/layout/sidebar-collapsed"),
    ).toBe("1");
    expect(useWorkbenchUiStore.getState().sidebarCollapsed).toBe(true);

    // 再点顶栏左端的开关展开：树重新显示，持久化翻转
    await userEvent.click(headerToggle!);
    expect(screen.getByLabelText("项目树")).toBeInTheDocument();
    expect(
      screen.getByRole("separator", { name: "调整左栏宽度" }),
    ).toBeInTheDocument();
    expect(
      window.localStorage.getItem("aaw-desktop/layout/sidebar-collapsed"),
    ).toBe("0");
  });

  it("收起态下内容区仍在（空态可见），store 状态驱动重渲染", async () => {
    renderDesktopApp(services.workbench);
    await userEvent.click(
      within(screen.getByLabelText("项目树")).getByRole("button", {
        name: "展开/收起侧边栏",
      }),
    );
    expect(
      screen.getByText(/从左侧选择或新建一个项目目录/),
    ).toBeInTheDocument();
  });
});

describe("侧边栏会话视角", () => {
  it("切到「会话」视角：跨项目拍平按 updatedAt 降序，副行显示项目目录名并持久化", async () => {
    seedProjectWithSessions();
    seedSecondProjectWithSession();
    renderDesktopApp(services.workbench);

    await switchToSessionsView();
    // 视角持久化
    expect(window.localStorage.getItem("aaw-desktop/sidebar/view")).toBe(
      "sessions",
    );

    const list = screen.getByLabelText("最近活跃会话");
    const rowTexts = within(list)
      .getAllByRole("listitem")
      .map((row) => row.textContent ?? "");
    // other-project 的会话（updatedAt 2026-10-21）排在无时间的旧会话前；
    // 同项目内 sess-1（null）在 sess-2（null）之前（稳定排序）
    expect(rowTexts).toHaveLength(3);
    expect(rowTexts[0]).toContain("会话 · 他项目任务");
    expect(rowTexts[0]).toContain(NAME_B);
    expect(rowTexts[1]).toContain("会话 · 旧任务");
    expect(rowTexts[1]).toContain(NAME);
    expect(rowTexts[2]).toContain("会话 · 更早任务");

    // 项目视角的置顶带不再出现（分组结构已随视角退出）
    expect(screen.queryByLabelText("置顶")).not.toBeInTheDocument();
  });

  it("会话视角点他项目会话：先自动连接该项目再切换（复用自动重连逻辑）", async () => {
    seedProjectWithSessions();
    seedSecondProjectWithSession();
    // 模拟真实重连：openRealWorkspace 完成后回填该项目会话列表
    vi.mocked(openRealWorkspace).mockImplementation((path) => {
      if (path === PATH_B) {
        const sessions =
          useSessionStore.getState().sessionsByPath[PATH_B] ?? [];
        useSessionStore.getState().setSessions(sessions, PATH_B);
      }
      return Promise.resolve({ sessionId: "sess-b1", draft: false });
    });
    vi.mocked(switchRealSession).mockResolvedValue(true);
    renderDesktopApp(services.workbench);

    await switchToSessionsView();
    await userEvent.click(
      screen.getByRole("button", { name: /会话 · 他项目任务/ }),
    );

    await waitFor(() => {
      expect(openRealWorkspace).toHaveBeenCalledWith(
        PATH_B,
        expect.objectContaining({ sessionId: "sess-b1" }),
      );
    });
    expect(switchRealSession).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().activePath).toBe(PATH_B);
    expect(useSessionStore.getState().activeSessionId).toBe("sess-b1");
    expect(screen.getByLabelText("会话视图")).toBeInTheDocument();
  });

  it("当前打开的会话在会话视角高亮（aria-current）", async () => {
    seedProjectWithSessions();
    useSessionStore.setState({ activeSessionId: "sess-2" });
    // 高亮门控：内容区正在显示该会话（会话视图）才亮
    useWorkbenchUiStore.setState({ viewId: "session", contextPath: PATH });
    renderDesktopApp(services.workbench);

    await switchToSessionsView();
    const list = screen.getByLabelText("最近活跃会话");
    expect(
      within(list).getByRole("button", { name: /会话 · 更早任务/ }),
    ).toHaveAttribute("aria-current", "true");
    expect(
      within(list).getByRole("button", { name: /会话 · 旧任务/ }),
    ).not.toHaveAttribute("aria-current", "true");
  });

  it("无会话缓存时会话视角呈空态并给出「去项目列表」出口", async () => {
    renderDesktopApp(services.workbench);
    await switchToSessionsView();
    expect(screen.getByText(/暂无会话记录/)).toBeInTheDocument();
    expect(screen.queryByLabelText("最近活跃会话")).not.toBeInTheDocument();

    // 空态不是死胡同：按钮切回项目视角
    await userEvent.click(screen.getByRole("button", { name: "去项目列表" }));
    expect(screen.queryByText(/暂无会话记录/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("项目树")).toBeInTheDocument();
  });
});

describe("侧栏会话重命名", () => {
  it.each(["projects", "sessions", "pinned"] as const)(
    "%s 视角：菜单关闭不抢编辑焦点，点到外面保存、Esc 取消",
    async (view) => {
      seedProjectWithSessions();
      if (view === "pinned") {
        useWorkspaceStore
          .getState()
          .toggleSessionPinned(
            PATH,
            "sess-1",
            useSessionStore.getState().agentKey,
          );
      }
      renderDesktopApp(services.workbench);
      if (view === "sessions") await switchToSessionsView();
      if (view === "projects") fireEvent.click(getByHint(screen.getByLabelText("项目树"), PATH));
      const sidebar = screen.getByLabelText(
        view === "pinned" ? "置顶任务" : "项目树",
      );
      const row = within(sidebar).getByRole("button", {
        name: /会话 · 旧任务/,
      });
      fireEvent.contextMenu(row);
      await userEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
      const input = screen.getByRole("textbox", { name: "重命名会话" });
      await waitFor(() =>
        expect(screen.queryByRole("menu")).not.toBeInTheDocument(),
      );
      expect(input).toHaveFocus();
      await userEvent.clear(input);
      await userEvent.type(input, "改名后的会话");
      if (view === "sessions") expect(within(input.closest("li")!).getByText(/demo/i)).toBeVisible();
      await userEvent.click(sidebar);
      expect(useSessionStore.getState().sessionsByPath[PATH]?.[0]?.title).toBe(
        "改名后的会话",
      );
      fireEvent.contextMenu(
        within(sidebar).getByRole("button", { name: /改名后的会话/ }),
      );
      await userEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
      await userEvent.type(
        screen.getByRole("textbox", { name: "重命名会话" }),
        "取消内容{Escape}",
      );
      expect(useSessionStore.getState().sessionsByPath[PATH]?.[0]?.title).toBe(
        "改名后的会话",
      );
      expect(openRealWorkspace).not.toHaveBeenCalled();
    },
  );
});

it("星标在项目内提升会话并保留独立置顶，通过行尾和菜单均可操作", async () => {
  seedProjectWithSessions();
  useWorkspaceStore.getState().toggleSessionPinned(PATH, "sess-1", useSessionStore.getState().agentKey);
  renderDesktopApp(services.workbench);
  fireEvent.click(getAllByHint(screen.getByLabelText("项目树"), PATH)
    .find((row) => row.hasAttribute("aria-expanded"))!);
  const tree = screen.getByLabelText("项目树");
  const earlier = () => within(tree).getByRole("button", { name: /会话 · 更早任务/ });
  const projectSessions = earlier().closest("ul")!;
  const old = () => within(projectSessions).getByRole("button", { name: /会话 · 旧任务/ });
  const row = earlier().closest("li")!;
  await userEvent.click(within(row).getByRole("button", { name: "星标会话" }));
  expect(within(row).getByRole("img", { name: "已星标" })).toBeVisible();
  expect(within(projectSessions).queryByRole("button", { name: /旧任务/ })).toBeNull();
  const pinned = screen.getByLabelText("置顶任务");
  expect(within(pinned).getByRole("button", { name: /旧任务/ })).toBeVisible();
  await userEvent.click(within(pinned).getByRole("button", { name: "取消置顶会话" }));
  expect(earlier().compareDocumentPosition(old()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.contextMenu(earlier());
  await userEvent.click(screen.getByRole("menuitem", { name: "取消星标" }));
  expect(within(tree).queryByRole("img", { name: "已星标" })).not.toBeInTheDocument();
  expect(old().compareDocumentPosition(earlier()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

vi.mock("../../src/plugins/project/conversation/ui/useSessionCommands.ts", () => ({
  useSessionCommands: () => useSessionStore((state) => state),
}));

vi.mock("../../src/plugins/project/sessions/operations.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectOperationsModule>();
  const fixture = await import("../helpers/projectCoordinatorFixture.ts");
  return {
    ...actual,
    createProjectOperations: (dependencies: Parameters<typeof actual.createProjectOperations>[0]) => {
      fixture.bindProjectDependencies(dependencies);
      return {
      ...actual.projectOperationsFrom(fixture, dependencies.workspace),
      renameSession: (agentKey: string, sessionId: string, title: string) => {
        void dependencies.indexes.catalog.renameCatalogEntry(agentKey, sessionId, title, () => {
          void useSessionStore.getState().renameSession(sessionId, title);
        });
      },
      dispose: undefined,
      };
    },
  };
});
