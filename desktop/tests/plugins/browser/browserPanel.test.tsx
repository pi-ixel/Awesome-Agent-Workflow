import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BrowserPanel } from "../../../src/plugins/browser/ui/BrowserPanel.tsx";
import type {
  BrowserHost,
  BrowserRestoreSnapshot,
} from "../../../src/plugins/host/browser/types.ts";
import type { BrowserPageEvent, BrowserSpace } from "../../../src/contracts/browser/types.ts";
import { browserElement } from "../../helpers/browserElement.ts";

function host(): BrowserHost {
  return {
    readRestore: vi.fn().mockResolvedValue({ epoch: "", revision: null, urls: [] }),
    saveRestore: vi.fn(),
    forgetRestore: vi.fn().mockResolvedValue(undefined),
    migrateLegacyRestores: () => () => {},
    isAvailable: () => true,
    isLocalHtmlAvailable: () => true,
    agentControlEnabled: vi.fn().mockResolvedValue(true),
    setAgentControl: vi
      .fn()
      .mockImplementation((enabled) => Promise.resolve(enabled)),
    onAgentControl: vi.fn().mockResolvedValue(() => {}),
    beginWork: vi.fn().mockRejectedValue(new Error("NOT_IMPLEMENTED")),
    resumeAgent: vi.fn(),
    cancelRequests: vi.fn().mockResolvedValue([]),
    cancelWork: vi.fn().mockResolvedValue([]),
    closeSession: vi.fn().mockResolvedValue([]),
    createSpace: vi.fn(),
    createTab: vi.fn(),
    openHtmlPreview: vi.fn(),
    recoverTab: vi.fn(),
    navigate: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    reload: vi.fn(),
    stop: vi.fn(),
    closeTab: vi.fn(),
    setBounds: vi.fn().mockResolvedValue(undefined),
    setVisible: vi.fn().mockResolvedValue(undefined),
    setZoom: vi.fn(),
    snapshot: vi.fn().mockImplementation(() => Promise.resolve(spaceWithTab())),
    createMcpEndpoint: vi.fn(),
    mcpStatus: vi.fn().mockResolvedValue("not_bound"),
    mcpRegistration: vi.fn().mockResolvedValue(null),
    bindMcpEndpoint: vi.fn(),
    revokeMcpEndpoint: vi.fn(),
    setMcpCapabilities: vi.fn(),
    approvalSnapshot: vi.fn().mockResolvedValue([]),
    decideApproval: vi.fn(),
    onApproval: vi.fn().mockResolvedValue(() => {}),
    dialogSnapshot: vi.fn().mockResolvedValue([]),
    decideDialog: vi.fn(),
    onDialog: vi.fn().mockResolvedValue(() => {}),
    downloadSnapshot: vi.fn().mockResolvedValue([]),
    decideDownload: vi.fn(),
    onDownload: vi.fn().mockResolvedValue(() => {}),
    screenshot: vi.fn(),
    readEvidence: vi.fn(),
    deleteEvidence: vi.fn(),
    dataCatalog: vi.fn().mockResolvedValue([]),
    cleanupPreview: vi.fn().mockResolvedValue({
      sessionId: "session-a",
      affected: ["site-data", "evidence"],
    }),
    clearCache: vi.fn(),
    clearSessionData: vi.fn(),
    clearSiteData: vi.fn(),
    clearWorkspaceData: vi.fn(),
    clearAllData: vi.fn(),
    cancelCleanup: vi.fn(),
    setViewport: vi.fn(),
    clearViewport: vi.fn(),
    pickStart: vi.fn().mockResolvedValue(undefined),
    pickCancel: vi.fn().mockResolvedValue(undefined),
    onElement: vi.fn().mockResolvedValue(() => {}),
    onPickCancel: vi.fn().mockResolvedValue(() => {}),
    onActivity: vi.fn().mockResolvedValue(() => {}),
    onUserTakeover: vi.fn().mockResolvedValue(() => {}),
    onVisibility: vi.fn().mockResolvedValue(() => {}),
    onSelect: vi.fn().mockResolvedValue(() => {}),
    onPopup: vi.fn().mockResolvedValue(() => {}),
    permissionSnapshot: vi.fn().mockResolvedValue([]),
    decidePermission: vi.fn(),
    revokePermission: vi.fn().mockResolvedValue(undefined),
    onPermission: vi.fn().mockResolvedValue(() => {}),
    onPage: vi.fn().mockResolvedValue(() => {}),
    onZoom: vi.fn().mockResolvedValue(() => {}),
  };
}

function spaceWithTab(): BrowserSpace {
  return {
    browserId: "browser-a",
    windowId: "main",
    workspaceId: "workspace",
    sessionId: "session-a",
    generation: 1,
    agentActive: false,
    manualTakeover: false,
    tabs: [
      {
        tabId: "tab-1",
        sessionId: "session-a",
        generation: 1,
        lifecycle: "ready",
        committedUrl: "https://local.test",
        control: {
          controller: "agent",
          generation: 1,
          ownerSessionId: "session-a",
        },
      },
    ],
  };
}

describe("浏览器标签恢复存储", () => {
  it("切回会话时保留尚未加载的网页，复用当前页且不重复打开", async () => {
    const fake = host();
    const live = spaceWithTab();
    const urls = [
      "https://first.test/",
      "https://second.test/",
      "https://third.test/",
    ];
    const current = { ...live.tabs[0]!, committedUrl: urls[1]! };
    fake.createSpace = vi.fn().mockResolvedValue({
      ...live,
      activeTabId: current.tabId,
      tabs: [current],
    });
    fake.readRestore = vi.fn().mockResolvedValue({
      epoch: "",
      revision: "saved",
      urls,
      activeIndex: 1,
    });
    const createTab = vi.fn<BrowserHost["createTab"]>();
    fake.createTab = createTab;
    render(
      <BrowserPanel
        host={fake}
        workspaceId="workspace"
        sessionId="session-a"
        visible
      />,
    );
    const first = await screen.findByRole("button", { name: "first.test" });
    const selected = screen.getByRole("button", { current: "page" });
    const third = screen.getByRole("button", { name: "third.test" });
    expect(selected).toHaveAccessibleName("second.test");
    expect(
      first.compareDocumentPosition(selected) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      selected.compareDocumentPosition(third) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(createTab).not.toHaveBeenCalled();
  });

  it("WebView 配额已满且恢复存储不可用时，浏览器仍可操作", async () => {
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError", "QuotaExceededError");
    });
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    fake.readRestore = vi.fn().mockRejectedValue(new Error("磁盘不可访问"));
    try {
      render(<BrowserPanel host={fake} workspaceId="workspace" sessionId="session-a" visible />);
      expect(await screen.findByText(/无法读取浏览器标签恢复数据/)).toBeVisible();
      expect(screen.getByRole("textbox", { name: "地址栏" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "新建标签页" })).toBeEnabled();
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it("恢复期间的空浏览器状态不会覆盖原快照", async () => {
    const fake = host();
    const live = spaceWithTab();
    const tab = live.tabs[0]!;
    fake.createSpace = vi.fn().mockResolvedValue({ ...live, tabs: [] });
    fake.readRestore = vi.fn().mockResolvedValue({ epoch: "", revision: "old", urls: [tab.committedUrl] });
    let resolveTab!: (value: typeof tab) => void;
    const createTab = vi.fn().mockImplementation(() => new Promise<typeof tab>((resolve) => { resolveTab = resolve; }));
    const saveRestore = vi.fn().mockResolvedValue({ epoch: "", revision: "new", urls: [tab.committedUrl] });
    fake.createTab = createTab;
    fake.saveRestore = saveRestore;
    render(<BrowserPanel host={fake} workspaceId="workspace" sessionId="session-a" visible />);
    await waitFor(() => expect(createTab).toHaveBeenCalledOnce());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(saveRestore).not.toHaveBeenCalled();
    resolveTab({ ...tab, committedUrl: "about:blank" });
    await screen.findByRole("button", { name: "关闭标签 tab-1" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(saveRestore).not.toHaveBeenCalled();
  });

  it("读取旧标签期间新建的标签仍选中，保存时保留旧标签且按需加载", async () => {
    const live = spaceWithTab();
    const urls = ["https://first.test/", "https://second.test/"];
    let finishRead!: (snapshot: BrowserRestoreSnapshot) => void;
    const reading = new Promise<BrowserRestoreSnapshot>((resolve) => {
      finishRead = resolve;
    });
    const createTab = vi.fn<BrowserHost["createTab"]>((_, url) =>
      Promise.resolve({
        ...live.tabs[0]!,
        tabId: url === "about:blank" ? "new-tab" : "restored-tab",
        committedUrl: url,
      }),
    );
    const saveRestore = vi.fn<BrowserHost["saveRestore"]>((_, update) =>
      Promise.resolve({ ...update, revision: "updated" }),
    );
    const readRestore = vi.fn(() => reading);
    const fake = {
      ...host(),
      createSpace: vi.fn().mockResolvedValue({ ...live, tabs: [] }),
      createTab,
      readRestore,
      saveRestore,
    };
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    await waitFor(() => expect(readRestore).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "新建标签页" }));
    await screen.findByRole("button", { name: "关闭标签 new-tab" });
    expect(saveRestore).not.toHaveBeenCalled();

    await act(async () => {
      finishRead({ epoch: "", revision: "saved", urls, activeIndex: 1 });
      await reading;
    });
    await waitFor(() => expect(saveRestore).toHaveBeenCalledOnce());
    expect(saveRestore).toHaveBeenCalledWith(
      { sessionId: "session-a", workspaceId: "session-a" },
      expect.objectContaining({
        urls: [...urls, "about:blank"],
        activeIndex: 2,
      }),
    );
    expect(
      screen.getByRole("button", { current: "page" }),
    ).toHaveAccessibleName("新标签页");
    expect(screen.getByRole("button", { name: "second.test" })).toBeVisible();
    expect(createTab).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "first.test" }));
    await waitFor(() => expect(createTab).toHaveBeenCalledTimes(2));
    expect(createTab).toHaveBeenNthCalledWith(
      2,
      "session-a",
      urls[0],
      expect.any(Object),
    );
  });

  it("按原顺序显示页签，先加载上次选中的网页，再按点击加载其他网页", async () => {
    const fake = host();
    const live = spaceWithTab();
    const urls = ["https://first.test/", "https://second.test/", "https://third.test/"];
    fake.createSpace = vi.fn().mockResolvedValue({ ...live, tabs: [] });
    fake.readRestore = vi.fn().mockResolvedValue({
      epoch: "", revision: "saved", urls, activeIndex: 1,
    });
    const createTab = vi.fn<BrowserHost["createTab"]>((_, url) => Promise.resolve({
      ...live.tabs[0]!, committedUrl: url, tabId: "tab-" + urls.indexOf(url),
    }));
    const saveRestore = vi.fn().mockResolvedValue({ epoch: "", revision: "updated", urls, activeIndex: 2 });
    fake.createTab = createTab;
    fake.saveRestore = saveRestore;
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    const first = await screen.findByRole("button", { name: "first.test" });
    const second = screen.getByRole("button", { name: "second.test" });
    const third = screen.getByRole("button", { name: "third.test" });
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(second.compareDocumentPosition(third) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(second).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(createTab).toHaveBeenCalledTimes(1));
    expect(createTab).toHaveBeenNthCalledWith(1, "session-a", urls[1], expect.any(Object));
    fireEvent.click(third);
    await waitFor(() => expect(createTab).toHaveBeenCalledTimes(2));
    expect(createTab).toHaveBeenNthCalledWith(2, "session-a", urls[2], expect.any(Object));
    await waitFor(() => expect(saveRestore).toHaveBeenCalledWith(
      { sessionId: "session-a", workspaceId: "session-a" },
      expect.objectContaining({ urls, activeIndex: 2 }),
    ));
  });
});

describe("TD-024-U02 活动驱动浏览器控件", () => {
  it("无活动时用户直接操作且不存在静态接管开关", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    expect(
      await screen.findByRole("textbox", { name: "地址栏" }),
    ).toBeEnabled();
    expect(screen.getByRole("button", { name: "新建标签页" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "拾取元素" })).toBeEnabled();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("用户可控制")).not.toBeInTheDocument();
    expect(screen.queryByText("就绪")).not.toBeInTheDocument();
  });

  it("重新挂载时选中宿主已打开的弹窗标签", async () => {
    const fake = host();
    const current = spaceWithTab();
    fake.createSpace = vi.fn().mockResolvedValue({
      ...current,
      activeTabId: "tab-2",
      tabs: [
        ...current.tabs,
        {
          ...current.tabs[0],
          tabId: "tab-2",
          committedUrl: "https://example.test/detail",
        },
      ],
    });
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "地址栏" })).toHaveValue(
        "https://example.test/detail",
      ),
    );
  });

  it("拦截弹窗可查看原因并单次接管打开", async () => {
    const fake = host();
    const current = spaceWithTab();
    fake.createSpace = vi
      .fn()
      .mockResolvedValue({
        ...current,
        agentActive: true,
        blockedPopups: [
          {
            popupId: "p-1",
            sourceTabId: "tab-1",
            target: "https://example.test",
            reason: "POPUP_LIMIT_EXCEEDED",
            timestampMs: 1700000000000,
            canOpen: true,
          },
        ],
      });
    const openBlockedPopup = vi.fn().mockResolvedValue(current.tabs[0]);
    fake.openBlockedPopup = openBlockedPopup;
    fake.snapshot = vi.fn().mockResolvedValue(current);
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    fireEvent.click(
      await screen.findByRole("button", { name: "已拦截 1 个弹窗" }),
    );
    expect(screen.getByText(/每次操作最多打开一个标签页/)).toBeVisible();
    expect(screen.getByText(/https:\/\/example.test/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "接管并打开" }));
    await waitFor(() =>
      expect(openBlockedPopup).toHaveBeenCalledWith("session-a", "p-1"),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "已拦截 1 个弹窗" }),
      ).toBeNull(),
    );
  });

  it("AI 活动时禁用用户页面控件", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue({
      ...spaceWithTab(),
      agentActive: true,
    });
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    expect(
      await screen.findByRole("textbox", { name: "地址栏" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "新建标签页" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "拾取元素" })).toBeDisabled();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByRole("button", { name: "刷新" })).toHaveAttribute(
      "data-hint", expect.stringContaining("我来接管"),
    );
  });

  it("用户接管后活动结束并恢复用户控件", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue({
      ...spaceWithTab(),
      agentActive: false,
      manualTakeover: true,
    });
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    expect(
      await screen.findByRole("textbox", { name: "地址栏" }),
    ).toBeEnabled();
    expect(screen.getByRole("button", { name: "新建标签页" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "拾取元素" })).toBeEnabled();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("Agent 主动交还后用户可操作，点击按钮交还给 Agent", async () => {
    const fake = host();
    const handedOff = {
      ...spaceWithTab(),
      manualTakeover: true,
      agentHandoff: true,
    };
    vi.spyOn(fake, "createSpace").mockResolvedValue(handedOff);
    vi.spyOn(fake, "snapshot").mockResolvedValue(handedOff);
    const resumeAgent = vi.spyOn(fake, "resumeAgent").mockResolvedValue({
      ...spaceWithTab(),
      generation: 2,
      agentActive: true,
    });
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    const resume = await screen.findByRole("button", { name: "交还给 Agent" });
    expect(screen.getByRole("textbox", { name: "地址栏" })).toBeEnabled();
    fireEvent.click(resume);
    await waitFor(() => expect(resume).not.toBeInTheDocument());
    expect(resumeAgent).toHaveBeenCalledWith("session-a", 1);
    expect(screen.getByRole("textbox", { name: "地址栏" })).toBeDisabled();
  });
});

it("在地址栏切换简化显示与完整地址，提交时保留原始协议", async () => {
  const space = spaceWithTab();
  const tab = space.tabs[0]!;
  tab.committedUrl = "file:///D:/site/demo%20page.html#section";
  const openHtmlPreview = vi.fn().mockResolvedValue(tab);
  render(<BrowserPanel host={{ ...host(), createSpace: vi.fn().mockResolvedValue(space), openHtmlPreview }} sessionId="session-a" visible />);
  const address = screen.getByRole("textbox", { name: "地址栏" });
  expect(await screen.findByText("D:\\site\\demo page.html#section")).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "本地文件" })).toBeVisible();
  fireEvent.focus(address);
  expect(address).toHaveValue(tab.committedUrl);
  const edit = "file:///D:/site/demo%20page.html#changed";
  fireEvent.change(address, { target: { value: edit } });
  fireEvent.blur(address);
  expect(screen.getByText("D:\\site\\demo page.html#changed")).toBeInTheDocument();
  fireEvent.focus(address);
  expect(address).toHaveValue(edit);
  fireEvent.submit(address.closest("form")!);
  expect(openHtmlPreview).toHaveBeenCalledWith("session-a", edit, expect.anything());
});

it("输入裸域名后直接打开对应的 HTTPS 页面", async () => {
  const space = spaceWithTab();
  const navigate = vi.fn().mockResolvedValue(space.tabs[0]);
  render(<BrowserPanel host={{ ...host(), createSpace: vi.fn().mockResolvedValue(space), navigate }} sessionId="session-a" visible />);
  const address = screen.getByRole("textbox", { name: "地址栏" });
  await waitFor(() => expect(address).toHaveValue("https://local.test"));
  fireEvent.change(address, { target: { value: "www.baidu.com" } });
  fireEvent.submit(address.closest("form")!);
  await waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith("session-a", "tab-1", "https://www.baidu.com/"));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("标签使用宿主标题和图标，崩溃时保留恢复提示", async () => {
  const space = spaceWithTab();
  const favicon = "data:image/png;base64,iVBORw0KGgo=";
  space.tabs[0] = { ...space.tabs[0]!, title: "网页标题", favicon, lifecycle: "crashed" };
  render(<BrowserPanel host={{ ...host(), createSpace: vi.fn().mockResolvedValue(space) }} sessionId="session-a" visible />);
  const tab = await screen.findByRole("button", { name: "网页标题" });
  expect(tab).toHaveAttribute("data-hint", "网页标题");
  expect(tab.querySelector("img")).toHaveAttribute("src", favicon);
  expect(await screen.findByRole("alert")).toHaveTextContent("页面进程已退出");
  expect(screen.getByRole("button", { name: "恢复页面" })).toBeEnabled();
});

describe("TD-025-U01 单行工具栏", () => {
  it("全部按钮保持在同一容器，地址栏保留最小可用宽度且图标不被压缩", () => {
    render(<BrowserPanel host={host()} sessionId="session-a" visible />);
    const form = screen.getByRole("textbox", { name: "地址栏" }).parentElement;
    const toolbar = form?.parentElement;
    expect(toolbar).toHaveClass("flex-nowrap", "gap-0.5", "px-1");
    expect(form).toHaveClass("min-w-16", "flex-1");
    expect(screen.queryByText("100%")).not.toBeInTheDocument();
    for (const name of [
      "后退",
      "前进",
      "刷新",
      "拾取元素",
      "保存证据",
      "停止 Agent 浏览器操作",
      "新建标签页",
    ]) {
      const button = screen.getByRole("button", { name });
      expect(button.parentElement).toBe(toolbar);
      expect(button).toHaveClass("shrink-0", "p-1");
    }
  });
});

describe("TD-011 停止结果反馈", () => {
  it("显示真实取消数量和无未决动作状态", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    const cancelRequests = vi.fn().mockResolvedValue(["request-1"]);
    fake.cancelRequests = cancelRequests;
    const { rerender } = render(
      <BrowserPanel host={fake} sessionId="session-a" visible />,
    );
    const stopButton = await screen.findByRole("button", {
      name: "停止 Agent 浏览器操作",
    });
    await waitFor(() => expect(stopButton).toBeEnabled());
    fireEvent.click(stopButton);
    await waitFor(() =>
      expect(cancelRequests).toHaveBeenCalledWith("session-a"),
    );
    expect(
      await screen.findByText("已停止 1 个 Agent 动作"),
    ).toBeInTheDocument();

    fake.cancelRequests = vi.fn().mockResolvedValue([]);
    rerender(<BrowserPanel host={fake} sessionId="session-a" visible />);
    fireEvent.click(
      screen.getByRole("button", { name: "停止 Agent 浏览器操作" }),
    );
    expect(
      await screen.findByText("当前没有执行中的 Agent 动作"),
    ).toBeInTheDocument();
  });
});

describe("TD-008 图标按钮与交互动效", () => {
  it("浏览器工具按钮使用统一 SVG 图标和公共悬停能力", () => {
    render(<BrowserPanel host={host()} sessionId="session-a" visible />);
    for (const name of [
      "拾取元素",
      "保存证据",
      "停止 Agent 浏览器操作",
    ]) {
      const button = screen.getByRole("button", { name });
      expect(button.querySelector("svg")).not.toBeNull();
      expect(button).toHaveAttribute("data-icon-hover-button");
      expect(button).toHaveAttribute("data-hint");
    }
  });
});

describe("原生导航和标签状态投影", () => {
  it("右栏平移时持续同步原生页面的位置", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    const setBounds = vi.spyOn(fake, "setBounds");
    const { container } = render(
      <div data-edge-drawer>
        <BrowserPanel host={fake} sessionId="session-a" visible />
      </div>,
    );
    await screen.findByRole("button", { name: "local.test" });
    const drawer = container.querySelector("[data-edge-drawer]");
    const viewport = container.querySelector("[data-browser-viewport]");
    if (!drawer || !viewport) throw new Error("Browser drawer is missing");
    let left = 100;
    vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(left, 40, 400, 300),
    );
    const signalTransition = (type: string) => {
      const event = new Event(type);
      Object.defineProperty(event, "propertyName", { value: "translate" });
      fireEvent(drawer, event);
    };
    signalTransition("transitionrun");
    await waitFor(() =>
      expect(setBounds).toHaveBeenLastCalledWith("session-a", "tab-1", {
        x: 100,
        y: 40,
        width: 400,
        height: 300,
      }),
    );
    left = 240;
    await waitFor(() =>
      expect(setBounds).toHaveBeenLastCalledWith("session-a", "tab-1", {
        x: 240,
        y: 40,
        width: 400,
        height: 300,
      }),
    );
    signalTransition("transitionend");
  });

  it("隔离地址草稿和加载状态，前进后退只使用原生历史", async () => {
    const fake = host();
    const first = {
      ...spaceWithTab().tabs[0]!,
      navigation: {
        canGoBack: false,
        canGoForward: false,
        isLoading: false,
      },
    };
    const second = {
      ...first,
      tabId: "tab-2",
      committedUrl: "https://other.test",
    };
    let snapshot = { ...spaceWithTab(), tabs: [first, second] };
    fake.createSpace = vi.fn().mockResolvedValue(snapshot);
    fake.snapshot = vi.fn().mockImplementation(() => Promise.resolve(snapshot));
    fake.back = vi.fn().mockRejectedValue(new Error("HISTORY_FAILED"));
    const stop = vi.fn().mockResolvedValue(undefined);
    fake.stop = stop;
    let onPage: ((event: BrowserPageEvent) => void) | undefined;
    fake.onPage = vi.fn((receive: (event: BrowserPageEvent) => void) => {
      onPage = receive;
      return Promise.resolve(() => {});
    });
    const emit = async (tabId: string, event: string) => {
      await act(() => {
        onPage?.({ sessionId: "session-a", tabId, tabGeneration: 1, event });
        return Promise.resolve();
      });
    };
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    const input = await screen.findByRole("textbox", { name: "地址栏" });
    await waitFor(() => expect(input).toHaveValue("https://local.test"));
    const back = screen.getByRole("button", { name: "后退" });
    expect(back).toBeDisabled();

    snapshot = {
      ...snapshot,
      tabs: [
        {
          ...first,
          committedUrl: "https://local.test/redirected",
          navigation: {
            canGoBack: true,
            canGoForward: false,
            isLoading: true,
          },
        },
        second,
      ],
    };
    await emit("tab-1", "HistoryChanged");
    expect(input).toHaveValue("https://local.test/redirected");
    expect(back).toBeEnabled();
    expect(screen.getByRole("button", { name: "停止加载" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "停止加载" }));
    expect(stop).toHaveBeenCalledWith("session-a", "tab-1");
    fireEvent.click(back);
    await screen.findByText(/HISTORY_FAILED/);
    expect(back).toBeEnabled();

    fireEvent.change(input, { target: { value: "https://typed.test" } });
    await emit("tab-2", "Finished");
    expect(input).toHaveValue("https://typed.test");
    expect(screen.getByRole("button", { name: "停止加载" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "other.test" }));
    expect(input).toHaveValue("https://other.test");
    expect(back).toBeDisabled();
    expect(screen.queryByRole("button", { name: "停止加载" })).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "local.test" }),
    );
    expect(input).toHaveValue("https://typed.test");
    expect(screen.getByRole("button", { name: "停止加载" })).toBeInTheDocument();
  });
});

describe("TD-08-M05 证据展示", () => {
  it("保存截图后通过公开证据读取显示真实图片", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    fake.screenshot = vi.fn().mockResolvedValue({
      artifactId: "artifact-1",
      sessionId: "session-a",
      tabId: "tab-1",
      path: "evidence.png",
      status: "available",
      byteLength: 3,
    });
    const readEvidence = vi.fn().mockResolvedValue([137, 80, 78]);
    fake.readEvidence = readEvidence;
    URL.createObjectURL = vi.fn().mockReturnValue("blob:evidence");
    URL.revokeObjectURL = vi.fn();
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "保存证据" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存证据" }));
    await waitFor(() =>
      expect(readEvidence).toHaveBeenCalledWith("session-a", "artifact-1"),
    );
    expect(
      await screen.findByRole("img", { name: "浏览器截图证据" }),
    ).toBeInTheDocument();
    expect(readEvidence).toHaveBeenCalledWith("session-a", "artifact-1");
  });
});

describe("TD-010 活动标签生命周期", () => {
  it("关闭活动标签后地址、拾取和证据回退到存活标签", async () => {
    const fake = host();
    const readyTab = spaceWithTab().tabs[0]!;
    const closedCandidate = {
      ...readyTab,
      tabId: "tab-2",
      committedUrl: "about:blank",
    };
    let current: BrowserSpace = {
      ...spaceWithTab(),
      manualTakeover: true,
      tabs: [readyTab, closedCandidate],
    };
    fake.createSpace = vi
      .fn()
      .mockImplementation(() => Promise.resolve(current));
    fake.snapshot = vi.fn().mockImplementation(() => Promise.resolve(current));
    fake.closeTab = vi.fn().mockImplementation(() => {
      current = {
        ...current,
        tabs: [readyTab, { ...closedCandidate, lifecycle: "closed" }],
      };
      return Promise.resolve([]);
    });
    const pickStart = vi.fn().mockResolvedValue(undefined);
    fake.pickStart = pickStart;
    const screenshot = vi.fn().mockResolvedValue({
      artifactId: "artifact-1",
      sessionId: "session-a",
      tabId: "tab-1",
      path: "evidence.png",
      status: "available",
      byteLength: 3,
    });
    fake.screenshot = screenshot;
    fake.readEvidence = vi.fn().mockResolvedValue([137, 80, 78]);

    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    fireEvent.click(await screen.findByRole("button", { name: "新标签页" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭标签 tab-2" }));

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "地址栏" })).toHaveValue(
        "https://local.test",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "拾取元素" }));
    await waitFor(() =>
      expect(pickStart).toHaveBeenCalledWith("session-a", "tab-1"),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存证据" }));
    await waitFor(() =>
      expect(screenshot).toHaveBeenCalledWith("session-a", "tab-1"),
    );
  });
});

describe("TD-08-M04 元素拾取", () => {
  it("用户显式启动拾取并绑定当前标签", async () => {
    const fake = host();
    const pickStart = vi.fn().mockResolvedValue(undefined);
    fake.pickStart = pickStart;
    fake.createSpace = vi.fn().mockResolvedValue({
      ...spaceWithTab(),
      manualTakeover: true,
    });
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "拾取元素" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "拾取元素" }));
    await waitFor(() =>
      expect(pickStart).toHaveBeenCalledWith("session-a", "tab-1"),
    );
  });

  it("TD-039-U03 元素引用进入会话后仍保持连续拾取", async () => {
    const fake = host();
    fake.pickStart = vi.fn().mockResolvedValue(undefined);
    fake.createSpace = vi.fn().mockResolvedValue({
      ...spaceWithTab(),
      manualTakeover: true,
    });
    const listeners: ((element: typeof browserElement) => void)[] = [];
    fake.onElement = vi.fn(
      (listener: (element: typeof browserElement) => void) => {
        listeners.push(listener);
        return Promise.resolve(() => {});
      },
    );
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "拾取元素" })).toBeEnabled(),
    );
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "拾取元素" }));
      return Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "取消拾取" })).toBeInTheDocument();

    await act(async () => {
      for (const listener of listeners) listener(browserElement);
      await Promise.resolve();
    });

    expect(
      screen.getByRole("button", { name: "取消拾取" }),
    ).toBeInTheDocument();
  });
});

describe("TD-006 会话状态隔离", () => {
  it("元素事件不显示重复调试摘要，切换会话清除旧错误", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    const listeners: ((element: typeof browserElement) => void)[] = [];
    fake.onElement = vi.fn(
      (listener: (element: typeof browserElement) => void) => {
        listeners.push(listener);
        return Promise.resolve(() => {});
      },
    );
    fake.screenshot = vi.fn().mockRejectedValue(new Error("TAB_NOT_FOUND"));

    const { rerender } = render(
      <BrowserPanel host={fake} sessionId="session-a" visible />,
    );
    await screen.findByRole("button", { name: "拾取元素" });
    await act(async () => {
      listeners.at(-1)?.(browserElement);
      await Promise.resolve();
    });
    expect(screen.queryByText(/已选择：/)).not.toBeInTheDocument();
    expect(screen.queryByText("#target")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存证据" }));
    expect(await screen.findByRole("alert", { name: "" })).toHaveTextContent(
      /TAB_NOT_FOUND/,
    );

    rerender(<BrowserPanel host={fake} sessionId="session-b" visible />);

    expect(screen.queryByText("#target")).not.toBeInTheDocument();
    expect(screen.queryByText("TAB_NOT_FOUND")).not.toBeInTheDocument();
  });
});

describe("TD-003 原生视口与交互区", () => {
  it("证据预览不使用绝对定位覆盖原生视口，工具栏无数据管理入口", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    fake.screenshot = vi.fn().mockResolvedValue({
      artifactId: "artifact-1",
      sessionId: "session-a",
      tabId: "tab-1",
      path: "evidence.png",
      status: "available",
      byteLength: 3,
    });
    fake.readEvidence = vi.fn().mockResolvedValue([137, 80, 78]);
    URL.createObjectURL = vi.fn().mockReturnValue("blob:evidence");

    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "保存证据" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存证据" }));
    const evidence = await screen.findByRole("img", {
      name: "浏览器截图证据",
    });
    expect(evidence.closest("div.absolute")).toBeNull();

    expect(screen.queryByRole("button", { name: "浏览器数据管理" })).toBeNull();
  });
});

describe("TD-022 原生前台页面唯一性", () => {
  it("同会话切换标签时显示新标签并隐藏旧标签", async () => {
    const fake = host();
    const first = spaceWithTab().tabs[0]!;
    const second = {
      ...first,
      tabId: "tab-2",
      committedUrl: "https://www.baidu.com/",
    };
    const space = { ...spaceWithTab(), tabs: [first, second] };
    const setVisible = vi.fn().mockResolvedValue(undefined);
    fake.setVisible = setVisible;
    fake.createSpace = vi.fn().mockResolvedValue(space);
    fake.snapshot = vi.fn().mockResolvedValue(space);
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);

    const secondTab = await screen.findByRole("button", {
      name: "www.baidu.com",
    });
    await waitFor(() =>
      expect(setVisible).toHaveBeenCalledWith("session-a", "tab-1", true),
    );
    fireEvent.click(secondTab);
    await waitFor(() =>
      expect(setVisible).toHaveBeenCalledWith("session-a", "tab-2", true),
    );
    expect(setVisible).toHaveBeenCalledWith("session-a", "tab-1", false);
  });

  it("切换会话时显示当前会话并隐藏上一会话页面", async () => {
    const fake = host();
    const setVisible = vi.fn().mockResolvedValue(undefined);
    fake.setVisible = setVisible;
    fake.createSpace = vi
      .fn()
      .mockImplementation((_windowId, _workspaceId, sessionId: string) =>
        Promise.resolve({
          ...spaceWithTab(),
          sessionId,
          tabs: spaceWithTab().tabs.map((tab) => ({
            ...tab,
            sessionId,
            control: { ...tab.control, ownerSessionId: sessionId },
          })),
        }),
      );
    fake.snapshot = vi.fn().mockImplementation((sessionId: string) =>
      Promise.resolve({
        ...spaceWithTab(),
        sessionId,
        tabs: spaceWithTab().tabs.map((tab) => ({
          ...tab,
          sessionId,
          control: { ...tab.control, ownerSessionId: sessionId },
        })),
      }),
    );
    const { rerender } = render(
      <BrowserPanel host={fake} sessionId="session-a" visible />,
    );
    await waitFor(() =>
      expect(setVisible).toHaveBeenCalledWith("session-a", "tab-1", true),
    );

    rerender(<BrowserPanel host={fake} sessionId="session-b" visible />);
    await waitFor(() =>
      expect(setVisible).toHaveBeenCalledWith("session-b", "tab-1", true),
    );
    expect(setVisible).toHaveBeenCalledWith("session-a", "tab-1", false);
  });
});

describe("TD-021 全局浮层与原生页面遮挡", () => {
  it("全屏浮窗过渡时只更新相交区域，移开后恢复整页且未隐藏 WebView", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    const setOcclusion = vi.fn().mockResolvedValue(undefined);
    fake.setOcclusion = setOcclusion;
    const visible = vi.fn().mockResolvedValue(undefined);
    fake.setVisible = visible;
    const view = render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    const viewport = view.container.querySelector<HTMLElement>("[data-browser-viewport]")!;
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 40, 400, 300));
    await waitFor(() => expect(visible).toHaveBeenCalledWith("session-a", "tab-1", true));
    const chat = document.createElement("div");
    chat.dataset.sidePaneFullViewHost = "floating";
    chat.style.cssText = "position: fixed; z-index: 40; opacity: 1";
    const chatBounds = vi.spyOn(chat, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(315, 275, 220, 120));
    Object.assign(chat, { getAnimations: () => [{ playState: "running" }] });
    document.body.append(chat);
    try {
      const dpr = window.devicePixelRatio || 1;
      const x = Math.floor(295 * dpr);
      const y = Math.floor(235 * dpr);
      await waitFor(() => expect(setOcclusion).toHaveBeenLastCalledWith("session-a", "tab-1", [
        { x, y, width: Math.ceil(400 * dpr) - x, height: Math.ceil(300 * dpr) - y },
      ]));
      chatBounds.mockReturnValue(new DOMRect(315, 250, 220, 145));
      const animatedY = Math.floor(210 * dpr);
      await waitFor(() => expect(setOcclusion).toHaveBeenLastCalledWith("session-a", "tab-1", [
        { x, y: animatedY, width: Math.ceil(400 * dpr) - x, height: Math.ceil(300 * dpr) - animatedY },
      ]));
      chat.remove();
      await waitFor(() => expect(setOcclusion).toHaveBeenLastCalledWith("session-a", "tab-1", []));
      expect(visible).not.toHaveBeenCalledWith("session-a", "tab-1", false);
    } finally {
      chat.remove();
    }
  });

  it("普通分栏下打开模型选择等非模态浮层时仅裁剪相交区域，不隐藏浏览器白屏", async () => {
    const fake = host();
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    const setOcclusion = vi.fn().mockResolvedValue(undefined);
    fake.setOcclusion = setOcclusion;
    const visible = vi.fn().mockResolvedValue(undefined);
    fake.setVisible = visible;
    const view = render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    const viewport = view.container.querySelector<HTMLElement>("[data-browser-viewport]")!;
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(400, 40, 600, 500));
    await waitFor(() => expect(visible).toHaveBeenCalledWith("session-a", "tab-1", true));

    const menu = document.createElement("div");
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "模型选择");
    menu.style.cssText = "position: fixed; z-index: 60; opacity: 1";
    vi.spyOn(menu, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 200, 260, 220));
    document.body.append(menu);
    try {
      const dpr = window.devicePixelRatio || 1;
      await waitFor(() =>
        expect(setOcclusion).toHaveBeenLastCalledWith("session-a", "tab-1", [
          {
            x: 0,
            y: Math.floor(160 * dpr),
            width: Math.ceil(160 * dpr),
            height: Math.ceil(380 * dpr) - Math.floor(160 * dpr),
          },
        ]),
      );
      expect(visible).not.toHaveBeenCalledWith("session-a", "tab-1", false);
      menu.remove();
      await waitFor(() => expect(setOcclusion).toHaveBeenLastCalledWith("session-a", "tab-1", []));
    } finally {
      menu.remove();
    }
  });

  it("全局模态出现时先截取当前页帧铺底再隐藏原生页面，删除后恢复", async () => {
    const fake = host();
    const setVisible = vi.fn().mockResolvedValue(undefined);
    let resolvePreview!: (value: string) => void;
    const capturePreview = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolvePreview = resolve;
        }),
    );
    fake.setVisible = setVisible;
    fake.capturePreview = capturePreview;
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    fake.snapshot = vi.fn().mockResolvedValue(spaceWithTab());
    const view = render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    await waitFor(() =>
      expect(setVisible).toHaveBeenCalledWith("session-a", "tab-1", true),
    );
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    try {
      await waitFor(() =>
        expect(capturePreview).toHaveBeenCalledWith("session-a", "tab-1"),
      );
      // 截图帧未返回前不提前隐藏原生页面，避免先闪白屏
      expect(setVisible).not.toHaveBeenCalledWith("session-a", "tab-1", false);
      resolvePreview("data:image/jpeg;base64,AAAA");
      await waitFor(() =>
        expect(setVisible).toHaveBeenCalledWith("session-a", "tab-1", false),
      );
      const occluded = view.container.querySelector(
        '[data-browser-occluded="true"]',
      );
      expect(occluded).toBeInTheDocument();
      expect(occluded?.getAttribute("data-browser-occluded-snapshot")).toBe("true");
      expect(occluded?.querySelector("img")?.getAttribute("src")).toBe(
        "data:image/jpeg;base64,AAAA",
      );
      modal.remove();
      await waitFor(() =>
        expect(setVisible).toHaveBeenLastCalledWith("session-a", "tab-1", true),
      );
      expect(
        view.container.querySelector('[data-browser-occluded="true"]'),
      ).not.toBeInTheDocument();
    } finally {
      modal.remove();
    }
  });

  it("嵌套模态只有最后一个关闭后才恢复原生页面", async () => {
    const fake = host();
    const setVisible = vi.fn().mockResolvedValue(undefined);
    fake.setVisible = setVisible;
    fake.createSpace = vi.fn().mockResolvedValue(spaceWithTab());
    fake.snapshot = vi.fn().mockResolvedValue(spaceWithTab());
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);
    await waitFor(() =>
      expect(setVisible).toHaveBeenCalledWith("session-a", "tab-1", true),
    );
    const first = document.createElement("div");
    const second = document.createElement("div");
    first.setAttribute("aria-modal", "true");
    second.setAttribute("aria-modal", "true");
    document.body.append(first, second);
    try {
      await waitFor(() =>
        expect(setVisible).toHaveBeenCalledWith("session-a", "tab-1", false),
      );
      first.remove();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(
        setVisible.mock.calls.filter((call) => call[2] === true),
      ).toHaveLength(1);
      second.remove();
      await waitFor(() => {
        expect(
          setVisible.mock.calls.filter((call) => call[2] === true),
        ).toHaveLength(2);
      });
    } finally {
      first.remove();
      second.remove();
    }
  });
});

describe("TD-034 关闭活动标签清理错误隔离", () => {
  function fixtureWithTwoTabs() {
    const fake = host();
    const first = spaceWithTab().tabs[0]!;
    const second = {
      ...first,
      tabId: "tab-2",
      committedUrl: "about:blank",
    };
    let current: BrowserSpace = {
      ...spaceWithTab(),
      manualTakeover: true,
      tabs: [first, second],
    };
    fake.createSpace = vi
      .fn()
      .mockImplementation(() => Promise.resolve(current));
    fake.snapshot = vi.fn().mockImplementation(() => Promise.resolve(current));
    fake.closeTab = vi.fn().mockImplementation((_sessionId, tabId: string) => {
      current = {
        ...current,
        tabs: current.tabs.map((tab) =>
          tab.tabId === tabId ? { ...tab, lifecycle: "closed" as const } : tab,
        ),
      };
      return Promise.resolve();
    });
    return { fake };
  }

  it("隐藏已关闭的活动标签返回 TAB_NOT_FOUND 时不显示错误条", async () => {
    const { fake } = fixtureWithTwoTabs();
    const setVisible = vi.fn(
      (_sessionId: string, tabId: string, visible: boolean) =>
        tabId === "tab-2" && !visible
          ? Promise.reject(new Error("TAB_NOT_FOUND"))
          : Promise.resolve(),
    );
    fake.setVisible = setVisible;
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);

    fireEvent.click(await screen.findByRole("button", { name: "新标签页" }));
    await waitFor(() =>
      expect(setVisible).toHaveBeenCalledWith("session-a", "tab-2", true),
    );
    fireEvent.click(screen.getByRole("button", { name: "关闭标签 tab-2" }));

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "地址栏" })).toHaveValue(
        "https://local.test",
      ),
    );
    await waitFor(() =>
      expect(setVisible).toHaveBeenCalledWith("session-a", "tab-2", false),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("隐藏已关闭标签返回其他错误时仍显示真实错误", async () => {
    const { fake } = fixtureWithTwoTabs();
    fake.setVisible = vi.fn(
      (_sessionId: string, tabId: string, visible: boolean) =>
        tabId === "tab-2" && !visible
          ? Promise.reject(new Error("NATIVE_PAGE_NOT_FOUND"))
          : Promise.resolve(),
    );
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);

    fireEvent.click(await screen.findByRole("button", { name: "新标签页" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭标签 tab-2" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "NATIVE_PAGE_NOT_FOUND",
    );
  });

  it("关闭非活动标签时不隐藏其他活动标签或显示错误", async () => {
    const { fake } = fixtureWithTwoTabs();
    const setVisible = vi.fn().mockResolvedValue(undefined);
    fake.setVisible = setVisible;
    render(<BrowserPanel host={fake} sessionId="session-a" visible />);

    await screen.findByRole("textbox", { name: "地址栏" });
    fireEvent.click(screen.getByRole("button", { name: "关闭标签 tab-2" }));

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "新标签页" }),
      ).not.toBeInTheDocument(),
    );
    expect(
      setVisible.mock.calls.filter((call) => call[1] === "tab-2"),
    ).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

it("会话链接只在浏览器面板可见且恢复完毕后打开一次", async () => {
  const space = spaceWithTab();
  const createTab = vi.fn().mockResolvedValue(space.tabs[0]!);
  const readRestore = vi.fn().mockResolvedValue({ epoch: "", revision: null, urls: [] });
  const fake = { ...host(), createSpace: vi.fn().mockResolvedValue(space), createTab, readRestore };
  const takeTarget = vi.fn().mockReturnValueOnce({ kind: "url", path: "https://example.test/report" });
  const props = { host: fake, sessionId: "session-a", requestId: "request-1", takeTarget };
  const view = render(<BrowserPanel {...props} visible={false} />);
  expect(readRestore).not.toHaveBeenCalled();
  expect(createTab).not.toHaveBeenCalled();
  view.rerender(<BrowserPanel {...props} visible />);
  await waitFor(() => expect(readRestore).toHaveBeenCalled());
  await waitFor(() => expect(createTab).toHaveBeenCalledWith("session-a", "https://example.test/report", expect.anything()));
  view.rerender(<BrowserPanel {...props} visible />);
  expect(createTab).toHaveBeenCalledTimes(1);
});

it("HTML 打开请求选中宿主返回的已有标签", async () => {
  const space = spaceWithTab();
  const preview = {
    ...space.tabs[0]!,
    tabId: "tab-preview",
    committedUrl: "file:///D:/site/index.html",
  };
  space.tabs.push(preview);
  const openHtmlPreview = vi.fn().mockResolvedValue(preview);
  const createTab = vi.fn();
  const fake = {
    ...host(),
    createSpace: vi.fn().mockResolvedValue(space),
    createTab,
    openHtmlPreview,
  };
  const takeTarget = vi.fn().mockReturnValueOnce({ kind: "html", path: "D:/site/index.html" });
  render(<BrowserPanel host={fake} sessionId="session-a" visible requestId="preview" takeTarget={takeTarget} />);
  await waitFor(() => expect(openHtmlPreview).toHaveBeenCalledExactlyOnceWith(
    "session-a", "D:/site/index.html", expect.anything(),
  ));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "地址栏" })).toHaveValue(preview.committedUrl));
  expect(screen.getAllByRole("button", { name: /^关闭标签 / })).toHaveLength(2);
  expect(createTab).not.toHaveBeenCalled();
});

it("地址栏的 file:// 交给本地 HTML 入口，并保留宿主拒绝原因", async () => {
  const openHtmlPreview = vi.fn().mockRejectedValue(new Error("无法打开 HTML 文件"));
  const fake = {
    ...host(),
    createSpace: vi.fn().mockResolvedValue(spaceWithTab()),
    openHtmlPreview,
  };
  render(<BrowserPanel host={fake} sessionId="session-a" visible />);
  const address = screen.getByRole("textbox", { name: "地址栏" });
  await waitFor(() => expect(address).toHaveValue("https://local.test"));
  const url = "file:///D:/site/index.html";
  fireEvent.change(address, { target: { value: url } });
  fireEvent.submit(address.closest("form")!);
  await waitFor(() => expect(openHtmlPreview).toHaveBeenCalledExactlyOnceWith(
    "session-a", url, expect.anything(),
  ));
  expect(await screen.findByRole("alert")).toHaveTextContent("无法打开 HTML 文件");
});

it("在本地预览输入网址时新开网页标签并保留原标签", async () => {
  const space = spaceWithTab();
  const local = space.tabs[0]!;
  local.committedUrl = "file:///D:/site/index.html";
  const url = "https://example.test/";
  const createTab = vi.fn().mockResolvedValue({ ...local, tabId: "tab-2", committedUrl: url });
  const navigate = vi.fn();
  render(
    <BrowserPanel
      host={{ ...host(), createSpace: vi.fn().mockResolvedValue(space), createTab, navigate }}
      sessionId="session-a"
      visible
    />,
  );
  const address = screen.getByRole("textbox", { name: "地址栏" });
  await waitFor(() => expect(address).toHaveValue(local.committedUrl));
  fireEvent.change(address, { target: { value: url } });
  fireEvent.submit(address.closest("form")!);
  expect(await screen.findByRole("button", { name: "关闭标签 tab-2" })).toBeVisible();
  expect(address).toHaveValue(url);
  expect(createTab).toHaveBeenCalledExactlyOnceWith("session-a", url, expect.anything());
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "关闭标签 tab-1" })).toBeVisible();
});

/**
 * 窄栏：工具条必须自己吞掉横向溢出。
 *
 * 2026-11-24 实机（暗夜 300 CSS px）：7 个图标按钮 + 64 px 地址栏的下限宽度
 * 超过容器，溢出冒到右栏那个 `overflow-hidden` 的共同祖先上；键盘 Tab 到
 * 「新建标签页」时浏览器为了让焦点可见，把祖先的 scrollLeft 推到 43.2——
 * 工具中心的管理内容左侧整块被裁掉。管理页自己 clientWidth == scrollWidth
 * == 289，只量它看不出来，所以这里从结构上钉住两件事：溢出归工具条自己，
 * 以及默认缩放时让出空间。
 */
describe("TD-025-U02 窄栏工具条", () => {
  it("工具条自己吞掉横向溢出并隐藏默认缩放", () => {
    render(<BrowserPanel host={host()} sessionId="session-a" visible />);
    const form = screen.getByRole("textbox", { name: "地址栏" }).parentElement;
    const toolbar = form?.parentElement;
    expect(toolbar).toHaveClass("overflow-x-auto", "overscroll-x-contain");
    expect(screen.getByTestId("browser-panel")).toHaveClass("@container/browser");
    expect(screen.queryByText("100%")).not.toBeInTheDocument();
  });
});
