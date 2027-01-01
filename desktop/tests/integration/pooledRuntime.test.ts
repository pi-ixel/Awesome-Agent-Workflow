import type * as ProjectOperationsModule from "../../src/plugins/project/sessions/operations.ts";
import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { standardAcpPeer } from "../helpers/standardAcpPeer.ts";
import { createTestDesktopRuntime as createDesktopRuntime } from "../helpers/desktopRuntime.ts";
import {
  bindRuntimeServices,
  openRealWorkspace,
  runBackgroundPrompt,
  backgroundPromptOptions,
  refreshModels,
  projectIndexes,
  closeRealRuntime,
  closeSessionRuntime,
  projectFactory,
  attachSessionPreloading,
  switchRuntimeAgent,
  preloadSessionList,
  openPluginSessionRuntime,
  forkPluginSession,
  askSessionCopy,
  setSessionReadOnly,
} from "../helpers/projectCoordinatorFixture.ts";
import { SessionFactory } from "../../src/plugins/project/conversation/SessionFactory.ts";
import type { AgentsService } from "../../src/plugins/agents/service.ts";
import { mutableWorkspace } from "../helpers/workspace.ts";
let useWorkspaceStore: ReturnType<typeof mutableWorkspace>;
import { createAgentTransport } from "../../src/plugins/agents/launch/agentTransport.ts";
import { createProjectSessionIndexes } from "../../src/plugins/project/sessions/sessionIndexes.ts";
import { createDemoHost } from "../../src/plugins/host/adapters/host.ts";
import { webviewStorage } from "../../src/plugins/host/storage/storage.ts";

vi.mock("../../src/plugins/agents/launch/agentTransport.ts", () => ({
  createAgentTransport: vi.fn(),
}));
vi.mock("../../src/plugins/agents/enhancements/icode/chrysArchive.ts", () => ({
  readChrysArchive: vi.fn(() => Promise.resolve([])),
}));

const peers: ReturnType<typeof standardAcpPeer>[] = [];
const host = createDemoHost();
const desktop = createDesktopRuntime(
  {
    attachPreloading: () => () => {},
    close: (options) => closeRealRuntime(options),
  },
  undefined,
  undefined,
  host,
);
let sequence = 0;
let detach: (() => void) | undefined;
let agentService: AgentsService;
let protocolResources: Awaited<typeof desktop.ready>["acpRuntime"]["protocol"];
beforeAll(async () => {
  const { acpRuntime, agents } = await desktop.ready;
  agentService = agents;
  protocolResources = acpRuntime.protocol;
  bindRuntimeServices(acpRuntime.protocol, agents);
  useWorkspaceStore = mutableWorkspace(
    (await startDesktopRuntime().ready).project,
  );
});
beforeEach(() => {
  peers.length = 0;
  sequence = 0;
  agentService.select("chrys");
  useWorkspaceStore.setState({
    selectedPath: null,
    activePath: null,
    pinnedPaths: [],
    recentWorkspaces: [],
  });
  vi.mocked(createAgentTransport).mockImplementation(() => {
    const peer = standardAcpPeer();
    peer.handlers.set("session/new", () => ({
      sessionId: `new-${++sequence}`,
    }));
    peers.push(peer);
    return Promise.resolve(peer.client);
  });
});
afterEach(async () => {
  detach?.();
  detach = undefined;
  await closeRealRuntime();
});
afterAll(async () => desktop.shutdown());

describe("main runtime with the ACP pool", () => {
  it("runs a scheduled prompt with its bound agent without replacing the foreground pool", async () => {
    await openRealWorkspace("/foreground", { forceNew: true });
    const selection = protocolResources.selection;
    const foreground = [...projectFactory.sessions()][0]!;
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: "/scheduled", lastOpenedAt: "2026-11-17" }],
    });
    const observe = vi.fn<Parameters<typeof runBackgroundPrompt>[1]>(() =>
      Promise.resolve(),
    );
    const count = peers.length;
    await runBackgroundPrompt(
      {
        workspacePath: "/scheduled",
        agentId: "codeagent",
        title: "日报",
        text: "整理今日进度",
      },
      observe,
    );
    expect(observe).toHaveBeenCalledOnce();
    expect(observe.mock.calls[0]?.[0].workspacePath).toBe("/scheduled");
    expect(observe.mock.calls[0]?.[0].sessionId).toMatch(/^new-/);
    expect(observe.mock.calls[0]?.[1]).toBe(false);
    expect(peers).toHaveLength(count + 1);
    await vi.waitFor(() =>
      expect(peers.filter(({ client }) => !client.isClosed)).toHaveLength(2),
    );
    expect(
      peers
        .slice(count)
        .flatMap(({ received }) => received)
        .filter(({ method }) => method === "session/prompt"),
    ).toHaveLength(1);
    expect(protocolResources.selection).toBe(selection);
    expect(agentService.selectedId).toBe("chrys");
    expect([...projectFactory.sessions()]).toEqual([foreground]);
  });

  it.each([
    { name: "用最低的一档", efforts: ["high", "low"], fails: false, sent: ["low"] },
    { name: "没有低的就照旧", efforts: ["high", "max"], fails: false, sent: [] },
    { name: "没调成也照样问", efforts: ["high", "low"], fails: true, sent: ["low"] },
  ])("有人在等的后台提问少想一点：$name", async ({ efforts, fails, sent }) => {
    await openRealWorkspace("/foreground", { forceNew: true });
    const configOptions = [
      {
        id: "effort",
        name: "思考强度",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: efforts.map((value) => ({ value, name: value })),
      },
    ];
    const count = peers.length;
    vi.mocked(createAgentTransport).mockImplementation(() => {
      const peer = standardAcpPeer();
      peer.handlers.set("session/new", () => ({
        sessionId: `new-${++sequence}`,
        configOptions,
      }));
      peer.handlers.set("session/set_config_option", () => {
        if (fails) throw new Error("不支持");
        return { configOptions };
      });
      peers.push(peer);
      return Promise.resolve(peer.client);
    });
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: "/quick", lastOpenedAt: "2026-12-29" }],
    });
    await runBackgroundPrompt(
      {
        workspacePath: "/quick",
        agentId: "codeagent",
        title: "起草",
        text: "写一份",
        isQuick: true,
      },
      () => Promise.resolve(),
    );
    const received = peers.slice(count).flatMap((peer) => peer.received);
    expect(
      received
        .filter(({ method }) => method === "session/set_config_option")
        .map(({ params }) => params?.value),
    ).toEqual(sent);
    expect(
      received.filter(({ method }) => method === "session/prompt"),
    ).toHaveLength(1);
  });

  it("后台任务超时中止时停下 Agent 并归还连接", async () => {
    await openRealWorkspace("/abort", { forceNew: true });
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: "/abort", lastOpenedAt: "2026-11-17" }],
    });
    const { selectedId } = agentService;
    const request = { workspacePath: "/abort", agentId: selectedId, title: "日报", text: "整理" };
    const aborted = new AbortController();
    aborted.abort(new Error("已停止"));
    await expect(
      runBackgroundPrompt({ ...request, signal: aborted.signal }, () => Promise.resolve()),
    ).rejects.toThrow("已停止");
    const controller = new AbortController();
    const before = [...projectFactory.sessions()].length;
    await expect(
      runBackgroundPrompt({ ...request, signal: controller.signal }, () => {
        controller.abort(new Error("运行超过 5 分钟"));
        return Promise.resolve();
      }),
    ).rejects.toThrow("运行超过 5 分钟");
    expect([...projectFactory.sessions()]).toHaveLength(before);
  });

  it("并发读取任务模型只创建一个临时会话，和当前 Agent 共用两条预热连接", async () => {
    await openRealWorkspace("/models", { forceNew: true });
    useWorkspaceStore.setState({
      recentWorkspaces: [{ path: "/models", lastOpenedAt: "2026-11-18" }],
    });
    const count = peers.length;
    const before = peers
      .flatMap(({ received }) => received)
      .filter(({ method }) => method === "session/new").length;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        backgroundPromptOptions("/models", "chrys"),
      ),
    );
    expect(peers).toHaveLength(count);
    expect(peers.filter(({ client }) => !client.isClosed)).toHaveLength(2);
    expect(
      peers
        .flatMap(({ received }) => received)
        .filter(({ method }) => method === "session/new"),
    ).toHaveLength(before + 1);
  });

  it.each([false, true])(
    "刷新复用正在回复的 ACP 连接，临时会话关闭失败=%s",
    async (closeFails) => {
      const workspacePath = "/models-refresh";
      await openRealWorkspace(workspacePath, { forceNew: true });
      const [runtime] = [...projectFactory.sessions()];
      const session = runtime!.session;
      const target = {
        workspacePath,
        agentKey: runtime!.agentKey,
        sessionId: session.sessionId,
      };
      const foreground = peers.find((peer) =>
        peer.received.some((message) => message.method === "session/new"),
      )!;
      const models = [{ modelId: "fresh", name: "Fresh model" }];
      const probeId = closeFails
        ? "hidden-close-failure"
        : "hidden-model-probe";
      foreground.handlers.set("session/new", () => ({
        sessionId: probeId,
        models: { currentModelId: "fresh", availableModels: models },
      }));
      let finishClose!: () => void;
      const close = new Promise<void>((resolve) => {
        finishClose = resolve;
      });
      foreground.handlers.set("session/close", async ({ params }) => {
        if (params?.sessionId === probeId) {
          await close;
          if (closeFails) throw new Error("探测会话关闭失败");
        }
        return {};
      });
      let finishTurn!: () => void;
      const turn = new Promise((resolve) => {
        finishTurn = () => resolve({ stopReason: "end_turn" });
      });
      foreground.handlers.set("session/prompt", () => turn);
      const processCount = vi.mocked(createAgentTransport).mock.calls.length;
      try {
        expect(runtime!.store.getState().sendPrompt("当前回合")).toBe(true);
        await vi.waitFor(() =>
          expect(
            foreground.received.some(
              ({ method }) => method === "session/prompt",
            ),
          ).toBe(true),
        );
        const before = foreground.received.length;
        await Promise.all([refreshModels(target), refreshModels(target)]);

        expect(runtime!.session).toBe(session);
        expect(runtime!.store.getState()).toMatchObject({
          activeSessionId: target.sessionId,
          isAgentRunning: true,
          currentModelId: null,
          refreshedModels: models,
        });
        await vi.waitFor(() =>
          expect(foreground.received.slice(before)).toMatchObject([
            {
              method: "session/new",
              params: { cwd: workspacePath, mcpServers: [] },
            },
            { method: "session/close", params: { sessionId: probeId } },
          ]),
        );
        expect(vi.mocked(createAgentTransport)).toHaveBeenCalledTimes(
          processCount,
        );
        expect(foreground.client.isClosed).toBe(false);
        const hidden = { ...target, sessionId: probeId };
        expect(projectIndexes.isModelProbe(hidden)).toBe(true);
        const reopened = createProjectSessionIndexes(webviewStorage);
        try {
          reopened.catalog.selectCatalog(target.agentKey, () => {});
          reopened.catalog.updateCatalog(target.agentKey, target, [
            { id: hidden.sessionId, title: "探测", updatedAt: null },
            { id: "regular", title: "普通会话", updatedAt: null },
          ]);
          expect(
            reopened.catalog.store.getState().sessionsByPath[workspacePath],
          ).toEqual([{ id: "regular", title: "普通会话", updatedAt: null }]);
        } finally {
          reopened.dispose();
        }
        finishClose();
        // 关闭失败后仍能接收当前回复，并在原连接、原会话上继续发送。
        foreground.update(
          {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "原会话回复继续" },
          },
          target.sessionId!,
        );
        finishTurn();
        await vi.waitFor(() => {
          expect(runtime!.store.getState().isAgentRunning).toBe(false);
          expect(runtime!.store.getState().items).toContainEqual(
            expect.objectContaining({
              kind: "assistant",
              text: "原会话回复继续",
            }),
          );
        });
        expect(runtime!.store.getState().sendPrompt("下一条消息")).toBe(true);
        await vi.waitFor(() =>
          expect(
            foreground.received.filter(
              ({ method }) => method === "session/prompt",
            ),
          ).toMatchObject([
            { params: { sessionId: target.sessionId } },
            { params: { sessionId: target.sessionId } },
          ]),
        );
        expect(foreground.client.isClosed).toBe(false);
        expect(vi.mocked(createAgentTransport)).toHaveBeenCalledTimes(
          processCount,
        );
      } finally {
        finishClose();
        finishTurn();
      }
    },
  );

  it("queries project history without constructing a SessionRuntime", async () => {
    const create = vi.spyOn(SessionFactory.prototype, "create");
    try {
      await preloadSessionList("/catalog-only");
      expect(create).not.toHaveBeenCalled();
      expect([...projectFactory.sessions()]).toHaveLength(0);
      expect(projectFactory.open("/catalog-only").history("chrys")).toEqual([]);
      expect(peers).toHaveLength(2);
      expect(peers.every((peer) => !peer.client.isClosed)).toBe(true);
    } finally {
      create.mockRestore();
    }
  });

  it("writes the background ACP listing with a normalized timestamp and skips external sessions", async () => {
    const path = "/catalog-persistence";
    const agentKey = agentService.selectionKey(useWorkspaceStore.getState().toolPaths);
    const owner = { agentKey, workspacePath: path };
    const save = vi.spyOn(projectIndexes, "saveListings");
    projectIndexes.catalog.excludeSessions([{ ...owner, sessionId: "scheduled" }]);
    vi.mocked(createAgentTransport).mockImplementation(() => {
      const peer = standardAcpPeer();
      peer.handlers.set("session/list", () => ({
        sessions: [
          { sessionId: "history", cwd: path, title: "ACP 标题", updatedAt: "2026-11-28T19:00:00+08:00" },
          { sessionId: "scheduled", cwd: path, title: "定时任务" },
          { sessionId: "empty", cwd: path },
        ],
      }));
      peers.push(peer);
      return Promise.resolve(peer.client);
    });
    try {
      await preloadSessionList(path);
      expect(save).toHaveBeenCalledExactlyOnceWith(path, agentKey, [
        { sessionId: "history", title: "ACP 标题", updatedAt: "2026-11-28T11:00:00.000Z" },
      ], "acp");
    } finally {
      save.mockRestore();
    }
  });

  it("still releases other sessions and all connections after one cleanup fails", async () => {
    await openRealWorkspace("/a", { forceNew: true });
    await openRealWorkspace("/b", { forceNew: true });
    const [first, second] = [...projectFactory.sessions()];
    const secondDetach = vi.spyOn(second!, "detachViews");
    const disposeActivity = first!.disposeActivity;
    first!.disposeActivity = () => {
      disposeActivity();
      throw new Error("activity cleanup failed");
    };
    await expect(closeRealRuntime()).rejects.toThrow("Runtime cleanup failed");
    expect(secondDetach).toHaveBeenCalledTimes(1);
    expect(peers.every((peer) => peer.client.isClosed)).toBe(true);
    expect([...projectFactory.sessions()]).toHaveLength(0);
  });
  it("recovers all sessions on a failed connection without replaying prompts", async () => {
    for (let index = 0; index < 5; index++)
      await openRealWorkspace(`/project-${index}`, { forceNew: true });
    const affectedIds = peers[0]!.received.filter(
      (wire) => wire.method === "session/new",
    ).length;
    expect(affectedIds).toBe(3);
    const runtimes = [...projectFactory.sessions()];
    const originals = runtimes.map((runtime) => runtime.session);
    peers[0]!.peer.exit(1);
    await vi.waitFor(
      () => {
        expect(
          runtimes.filter(
            (runtime, index) => runtime.session !== originals[index],
          ),
        ).toHaveLength(affectedIds);
        expect(runtimes.every((runtime) => !runtime.recovering)).toBe(true);
      },
      { timeout: 4000 },
    );
    expect(peers).toHaveLength(3);
    expect(
      peers
        .flatMap((peer) => peer.received)
        .filter((wire) => wire.method === "session/prompt"),
    ).toHaveLength(0);
    expect(
      runtimes
        .filter((runtime, index) => runtime.session !== originals[index])
        .every((runtime) => runtime.store.getState().queuePaused),
    ).toBe(true);
  });
  it("用着的时候扫描本机 Agent，不影响再开会话", async () => {
    agentService.select("native-opencode");
    await openRealWorkspace("/project", { forceNew: true });
    const selection = protocolResources.selection;
    const opened = peers.length;
    const before = agentService.configuration.getState().discoveredAgents;
    host.scriptCommand("where", ["opencode"], {
      code: 0,
      stdout: "C:/npm/opencode.exe",
      stderr: "",
    });
    await agentService.scan();
    const found = agentService.configuration.getState().discoveredAgents;
    expect(found).not.toBe(before);
    expect(found[0]?.exePath).toMatch(/opencode\.exe$/);
    expect(await openRealWorkspace("/project", { forceNew: true })).toMatchObject(
      { sessionId: "new-2" },
    );
    expect(protocolResources.selection).toBe(selection);
    expect(peers).toHaveLength(opened);
  });
  it("reuses a historical load when foreground opening overtakes preloading", async () => {
    const create = vi.mocked(createAgentTransport).getMockImplementation()!;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.mocked(createAgentTransport).mockImplementation(async (...args) => {
      const transport = await create(...args);
      const peer = peers.find((item) => item.client === transport)!;
      peer.handlers.set("session/list", () => ({
        sessions: [{ sessionId: "history", cwd: "/project" }],
      }));
      peer.handlers.set("session/load", async () => {
        await gate;
        return {};
      });
      return transport;
    });
    useWorkspaceStore.setState({
      recentWorkspaces: [
        { path: "/project", lastOpenedAt: "2026-11-09T00:00:00Z" },
      ],
    });
    detach = attachSessionPreloading();
    await vi.waitFor(() =>
      expect(
        peers
          .flatMap((peer) => peer.received)
          .filter((wire) => wire.method === "session/load"),
      ).toHaveLength(1),
    );
    const opened = openRealWorkspace("/project", { sessionId: "history" });
    finish();
    expect(await opened).toMatchObject({ sessionId: "history" });
    expect(
      peers
        .flatMap((peer) => peer.received)
        .filter((wire) => wire.method === "session/load"),
    ).toHaveLength(1);
    expect([...projectFactory.sessions()]).toHaveLength(1);
  });

  it("limits background project discovery to ten projects and lists every page", async () => {
    const create = vi.mocked(createAgentTransport).getMockImplementation()!;
    vi.mocked(createAgentTransport).mockImplementation(async (...args) => {
      const transport = await create(...args);
      peers
        .find((peer) => peer.client === transport)!
        .handlers.set("session/list", (wire) => ({
          sessions: [],
          ...(wire.params?.cursor ? {} : { nextCursor: "page-2" }),
        }));
      return transport;
    });
    useWorkspaceStore.setState({
      recentWorkspaces: Array.from({ length: 12 }, (_, index) => ({
        path: `/project-${index}`,
        lastOpenedAt: "2026-11-09T00:00:00Z",
      })),
    });
    detach = attachSessionPreloading();
    await vi.waitFor(() =>
      expect(
        peers
          .flatMap((peer) => peer.received)
          .filter((wire) => wire.method === "session/list"),
      ).toHaveLength(20),
    );
    expect(
      new Set(
        peers
          .flatMap((peer) => peer.received)
          .filter((wire) => wire.method === "session/list")
          .map((wire) => wire.params?.cwd),
      ).size,
    ).toBe(10);
    expect([...projectFactory.sessions()]).toHaveLength(0);
  });

  it("preserves the active Agent and session when target preparation fails", async () => {
    await openRealWorkspace("/project", { forceNew: true });
    const current = [...projectFactory.sessions()][0]!;
    vi.mocked(createAgentTransport).mockRejectedValueOnce(
      new Error("target launch failed"),
    );
    await expect(switchRuntimeAgent("codeagent")).rejects.toThrow(
      "warmup failed",
    );
    expect(agentService.selectedId).toBe("chrys");
    expect(current.disposed).toBe(false);
    expect(current.store.getState().isConnecting).toBe(false);
    expect(current.store.getState().queuePaused).toBe(true);
    expect(peers.filter((peer) => !peer.client.isClosed)).toHaveLength(2);
  });
  it("opens five sessions over two neutral connections with balanced allocation", async () => {
    const opened = [];
    for (let i = 0; i < 5; i++)
      opened.push(await openRealWorkspace(`/project-${i}`, { forceNew: true }));
    expect(opened.every(Boolean)).toBe(true);
    expect(peers).toHaveLength(2);
    expect(
      peers
        .map(
          (peer) =>
            peer.received.filter((wire) => wire.method === "session/new")
              .length,
        )
        .sort(),
    ).toEqual([2, 3]);
    for (const [launch] of vi.mocked(createAgentTransport).mock.calls)
      expect(launch.cwd).toBeNull();
    const first = [...projectFactory.sessions()][0]!;
    await closeSessionRuntime(
      first.workspacePath,
      first.agentKey,
      first.session.sessionId,
    );
    expect(peers.every((peer) => !peer.client.isClosed)).toBe(true);
    expect([...projectFactory.sessions()]).toHaveLength(4);
  });

  it("warms two connections even without any projects", async () => {
    detach = attachSessionPreloading();
    await vi.waitFor(() => expect(peers).toHaveLength(2));
    expect(
      peers
        .flatMap((peer) => peer.received)
        .some((wire) => wire.method === "session/new"),
    ).toBe(false);
  });

  it("replaces unused startup connections after executable discovery changes the launch path", async () => {
    const executable = agentService.executableConfiguration("chrys")!;
    const original = executable.value;
    detach = attachSessionPreloading();
    await vi.waitFor(() => expect(peers).toHaveLength(2));
    const initial = [...peers];
    try {
      executable.setValue("D:/discovered/icode.exe");
      await vi.waitFor(() =>
        expect(initial.every((peer) => peer.client.isClosed)).toBe(true),
      );
      expect(peers).toHaveLength(4);
      await vi.waitFor(async () => {
        expect(
          await openRealWorkspace("/after-discovery", { forceNew: true }),
        ).not.toBeNull();
      });
      expect(peers.filter((peer) => !peer.client.isClosed)).toHaveLength(2);
    } finally {
      detach?.();
      detach = undefined;
      executable.setValue(original);
    }
  });

  it("loads at most two historical sessions per project without creating empty sessions", async () => {
    const create = vi.mocked(createAgentTransport).getMockImplementation()!;
    vi.mocked(createAgentTransport).mockImplementation(async (...args) => {
      const transport = await create(...args);
      peers
        .find((peer) => peer.client === transport)!
        .handlers.set("session/list", (wire) => ({
          sessions: [1, 2, 3].map((id) => ({
            sessionId: `${String(wire.params?.cwd)}-${id}`,
            cwd: wire.params?.cwd,
            updatedAt: `2026-11-0${id}T00:00:00Z`,
          })),
        }));
      return transport;
    });
    useWorkspaceStore.setState({
      recentWorkspaces: [
        { path: "/history", lastOpenedAt: "2026-11-09T00:00:00Z" },
      ],
    });
    detach = attachSessionPreloading();
    await vi.waitFor(() =>
      expect(
        [...projectFactory.sessions()].filter(
          (runtime) => runtime.session.sessionId,
        ),
      ).toHaveLength(2),
    );
    expect(
      peers
        .flatMap((peer) => peer.received)
        .filter((wire) => wire.method === "session/load")
        .map((wire) => wire.params?.sessionId)
        .sort(),
    ).toEqual(["/history-2", "/history-3"]);
    expect(
      peers
        .flatMap((peer) => peer.received)
        .some((wire) => wire.method === "session/new"),
    ).toBe(false);
  });

  it("switches Agent only after target preparation, closes old sessions and retains two connections", async () => {
    await openRealWorkspace("/project", { forceNew: true });
    const old = [...peers];
    await switchRuntimeAgent("codeagent");
    expect(agentService.selectedId).toBe("codeagent");
    expect(old.every((peer) => peer.client.isClosed)).toBe(true);
    expect(peers.filter((peer) => !peer.client.isClosed)).toHaveLength(2);
    expect([...projectFactory.sessions()]).toHaveLength(0);
    expect(
      await openRealWorkspace("/project", { forceNew: true }),
    ).not.toBeNull();
    expect(peers).toHaveLength(4);
  });
});

it("opens a real session when one of the two initial launches fails", async () => {
  vi.mocked(createAgentTransport).mockRejectedValueOnce(
    new Error("one slot unavailable"),
  );
  const opened = await openRealWorkspace("/partial", { forceNew: true });
  expect(opened?.sessionId).toBeTruthy();
  expect(peers.length).toBeGreaterThanOrEqual(1);
  expect(
    peers.filter(({ client }) => !client.isClosed).length,
  ).toBeLessThanOrEqual(4);
  expect([...projectFactory.sessions()]).toHaveLength(1);
});

it("supersedes a prepared Agent and keeps the old task frozen until the latest preparation fails", async () => {
  await openRealWorkspace("/project", { forceNew: true });
  const original = [...projectFactory.sessions()][0]!;
  const create = vi.mocked(createAgentTransport).getMockImplementation()!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  expect(agentService.addCustomAgent("Next", "next acp")).toBeNull();
  vi.mocked(createAgentTransport).mockImplementationOnce(async (...args) => {
    await gate;
    return create(...args);
  });
  const first = switchRuntimeAgent("codeagent");
  const firstResult = expect(first).rejects.toThrow("后续确认替代");
  await vi.waitFor(() => expect(createAgentTransport).toHaveBeenCalledTimes(3));
  vi.mocked(createAgentTransport).mockRejectedValue(
    new Error("latest unavailable"),
  );
  const latest = switchRuntimeAgent("custom-next");
  const latestResult = expect(latest).rejects.toThrow("latest unavailable");
  expect(original.store.getState().operationsBlocked).toBe(true);
  release();
  await firstResult;
  await latestResult;
  expect(agentService.selectedId).toBe("chrys");
  expect(original.disposed).toBe(false);
  expect(original.store.getState().operationsBlocked).toBe(false);
  expect(original.store.getState().queuePaused).toBe(true);
  expect(
    peers.filter((peer) => !peer.client.isClosed).length,
  ).toBeLessThanOrEqual(4);
  expect(peers[0]!.client.isClosed).toBe(false);
});

it("queues the latest confirmation behind an atomic commit without leaking connections", async () => {
  await openRealWorkspace("/project", { forceNew: true });
  const transport = peers[0]!.client;
  const originalKill = transport.close.bind(transport);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const kill = vi.spyOn(transport, "close").mockImplementation(async () => {
    await gate;
    return originalKill();
  });
  const first = switchRuntimeAgent("codeagent");
  await vi.waitFor(() => expect(kill).toHaveBeenCalledTimes(1));
  const latest = switchRuntimeAgent("chrys");
  expect(await openRealWorkspace("/blocked", { forceNew: true })).toBeNull();
  expect(peers).toHaveLength(3);
  release();
  await Promise.all([first, latest]);
  expect(agentService.selectedId).toBe("chrys");
  expect(peers.filter((peer) => !peer.client.isClosed)).toHaveLength(2);
  expect(peers).toHaveLength(6);
  expect(await openRealWorkspace("/latest", { forceNew: true })).not.toBeNull();
  kill.mockRestore();
});

it.each([false, true])(
  "exit invalidates queued switches and cleans late prepared connections (force=%s)",
  async (force) => {
    await openRealWorkspace("/project", { forceNew: true });
    const create = vi.mocked(createAgentTransport).getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(createAgentTransport).mockImplementationOnce(async (...args) => {
      await gate;
      return create(...args);
    });
    const first = switchRuntimeAgent("codeagent");
    const firstResult = expect(first).rejects.toThrow(
      /退出|superseded|stopping/,
    );
    await vi.waitFor(() =>
      expect(createAgentTransport).toHaveBeenCalledTimes(3),
    );
    const latest = switchRuntimeAgent("chrys");
    const latestResult = expect(latest).rejects.toThrow("退出");
    const closing = closeRealRuntime({ force });
    release();
    await Promise.all([firstResult, latestResult, closing]);
    expect(peers).toHaveLength(3);
    expect(peers.every((peer) => peer.client.isClosed)).toBe(true);
  },
);

it("Service commands address the background owner and never act on the foreground session", async () => {
  const { project } = await startDesktopRuntime().ready;
  await openRealWorkspace("/background", { forceNew: true });
  const background = [...projectFactory.sessions()][0]!;
  await openRealWorkspace("/foreground", { forceNew: true });
  const foreground = [...projectFactory.sessions()].find(
    (item) => item !== background,
  )!;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  for (const peer of peers)
    peer.handlers.set("session/prompt", async () => {
      await gate;
      return { stopReason: "end_turn" };
    });
  const owner = {
    workspacePath: background.workspacePath,
    agentKey: background.agentKey,
    sessionId: background.session.sessionId,
  };
  expect(project.conversation.send(owner, "background work")).toBe(true);
  expect(project.conversation.enqueue(owner, "later")).toBe(true);
  expect(background.store.getState().isAgentRunning).toBe(true);
  expect(foreground.store.getState().isAgentRunning).toBe(false);
  await vi.waitFor(() =>
    expect(
      peers
        .flatMap((peer) => peer.received)
        .some((wire) => wire.method === "session/prompt"),
    ).toBe(true),
  );
  project.conversation.cancel(owner);
  await vi.waitFor(() =>
    expect(
      peers
        .flatMap((peer) => peer.received)
        .filter((wire) => wire.method === "session/cancel")
        .some((wire) => wire.params?.sessionId === owner.sessionId),
    ).toBe(true),
  );
  project.conversation.clearQueue(owner);
  finish();
  await vi.waitFor(() =>
    expect(background.store.getState().isAgentRunning).toBe(false),
  );
  expect(
    peers
      .flatMap((peer) => peer.received)
      .filter((wire) => wire.method === "session/prompt"),
  ).toHaveLength(1);
  expect(() =>
    project.conversation.send({ ...owner, agentKey: "wrong-agent" }, "wrong"),
  ).toThrow("not open");
});

it.each([
  ["chrys", false],
  ["chrys", true],
  ["codeagent", false],
  ["codeagent", true],
] as const)(
  "%s ACP selects a model before first input (reuse draft: %s)",
  async (agent, reuse) => {
    const { project } = await startDesktopRuntime().ready;
    agentService.select(agent);
    if (reuse) await openRealWorkspace("/new", { forceNew: true, draft: true });
    else await preloadSessionList("/new");
    const models = {
      currentModelId: "default",
      availableModels: [
        { modelId: "default", name: "Default model" },
        { modelId: "alternate", name: "Alternate model" },
      ],
    };
    const configOptions = (currentValue: string) => [
      {
        id: "model",
        type: "select",
        currentValue,
        options: models.availableModels.map(({ modelId, name }) => ({
          value: modelId,
          name,
        })),
      },
    ];
    for (const peer of peers) {
      peer.handlers.set("session/new", () => ({
        sessionId: "new",
        ...(agent === "codeagent"
          ? { configOptions: configOptions("default") }
          : { models }),
      }));
      peer.handlers.set("session/set_config_option", (wire) => ({
        configOptions: configOptions(String(wire.params?.value)),
      }));
      peer.handlers.set("session/set_model", () => ({}));
    }
    expect(
      await openRealWorkspace("/new", {
        forceNew: true,
        createFromDraft: true,
        shouldFocus: () => true,
      }),
    ).toEqual({ sessionId: "new", draft: false });

    const [runtime] = projectFactory.sessions();
    expect(runtime!.adapter.id).toBe(agent);
    expect(runtime!.store.getState()).toMatchObject({
      activeSessionId: "new",
      currentModelId: "default",
      availableModels: models.availableModels,
    });
    const owner = {
      workspacePath: "/new",
      agentKey: runtime!.agentKey,
      sessionId: "new",
    };
    project.conversation.switchModel(owner, "alternate");
    expect(runtime!.store.getState().pendingModelId).toBe("alternate");
    const requests = () =>
      peers
        .flatMap((peer) => peer.received)
        .filter((request) =>
          [
            "session/new",
            "session/set_model",
            "session/set_config_option",
            "session/prompt",
          ].includes(request.method ?? ""),
        );
    expect(requests()).toMatchObject([{ method: "session/new" }]);
    expect(project.conversation.send(owner, "first")).toBe(true);
    await vi.waitFor(() =>
      expect(requests()).toMatchObject([
        { method: "session/new" },
        agent === "codeagent"
          ? {
              method: "session/set_config_option",
              params: {
                sessionId: "new",
                configId: "model",
                value: "alternate",
              },
            }
          : {
              method: "session/set_model",
              params: { sessionId: "new", modelId: "alternate" },
            },
        { method: "session/prompt", params: { sessionId: "new" } },
      ]),
    );
  },
);
it("Service sends the first draft message once and rejects its stale null-session identity afterward", async () => {
  const { project } = await startDesktopRuntime().ready;
  await openRealWorkspace("/draft", { forceNew: true, draft: true });
  const runtime = [...projectFactory.sessions()][0]!;
  const owner = {
    workspacePath: "/draft",
    agentKey: runtime.agentKey,
    sessionId: null,
  };
  expect(project.conversation.send(owner, "first draft message")).toBe(true);
  await vi.waitFor(() => expect(runtime.session.sessionId).not.toBeNull());
  await vi.waitFor(() =>
    expect(runtime.store.getState().isAgentRunning).toBe(false),
  );
  expect(() => project.conversation.send(owner, "stale draft")).toThrow(
    "not open",
  );
  const wire = peers.flatMap((peer) => peer.received);
  expect(wire.filter((item) => item.method === "session/new")).toHaveLength(1);
  expect(wire.filter((item) => item.method === "session/prompt")).toHaveLength(
    1,
  );
});

it("Service approval decisions isolate identical request IDs across sessions", async () => {
  const { project } = await startDesktopRuntime().ready;
  await openRealWorkspace("/one", { forceNew: true });
  await openRealWorkspace("/two", { forceNew: true });
  const [one, two] = [...projectFactory.sessions()];
  const request = (runtime: NonNullable<typeof one>) =>
    runtime.approval.getState().offerPermission({
      sessionId: runtime.session.sessionId!,
      toolCall: { toolCallId: "same", title: "action" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
  const first = request(one!),
    second = request(two!);
  const owner = {
    workspacePath: one!.workspacePath,
    agentKey: one!.agentKey,
    sessionId: one!.session.sessionId,
  };
  project.interactions.decidePermission(owner, "permission:same", "allow");
  await expect(first).resolves.toEqual({
    outcome: "selected",
    optionId: "allow",
  });
  expect(two!.approval.getState().pending).toHaveLength(1);
  project.interactions.cancelPermission(
    {
      workspacePath: two!.workspacePath,
      agentKey: two!.agentKey,
      sessionId: two!.session.sessionId,
    },
    "permission:same",
  );
  await expect(second).resolves.toEqual({ outcome: "cancelled" });
});

vi.mock(
  "../../src/plugins/project/sessions/operations.ts",
  async (importOriginal) => {
    const actual = await importOriginal<typeof ProjectOperationsModule>();
    const fixture = await import("../helpers/projectCoordinatorFixture.ts");
    return {
      ...actual,
      createProjectOperations: (
        dependencies: Parameters<typeof actual.createProjectOperations>[0],
      ) => {
        fixture.bindProjectDependencies(dependencies);
        return {
          ...actual.projectOperationsFrom(fixture, dependencies.workspace),
          dispose: undefined,
        };
      },
    };
  },
);

it("插件打开一个已经作为普通会话开着的会话：沿用这条连接，不再载入第二次", async () => {
  useWorkspaceStore.setState({
    recentWorkspaces: [
      { path: "/project", lastOpenedAt: "2026-11-09T00:00:00Z" },
    ],
  });
  // 重载后普通流程先把节点会话当作历史会话恢复。
  expect(
    await openRealWorkspace("/project", { sessionId: "node-session" }),
  ).toMatchObject({
    sessionId: "node-session",
  });
  const ordinary = [...projectFactory.sessions()];
  expect(ordinary).toHaveLength(1);
  // 工作流随后按原会话 id 打开：就是这个会话，不另开连接、不接管。
  const target = await openPluginSessionRuntime({ workspacePath: "/project", resumeSessionId: "node-session" });
  expect(target.sessionId).toBe("node-session");
  expect(ordinary[0]?.disposed).toBe(false);
  expect([...projectFactory.sessions()]).toEqual(ordinary);
  const loads = peers.flatMap((peer) => peer.received).filter((wire) => wire.method === "session/load");
  expect(loads).toHaveLength(1);
});

describe("插件从会话分出新会话", () => {
  const forkRequest = {
    workspacePath: "/project",
    agentId: "chrys",
    sessionId: "source",
    title: "换个写法试试",
  };
  const forks = () =>
    peers
      .flatMap((peer) => peer.received)
      .filter((wire) => wire.method === "session/fork");
  function supportFork(load?: () => unknown, childId = "child") {
    useWorkspaceStore.setState({
      recentWorkspaces: [
        { path: "/project", lastOpenedAt: "2026-11-09T00:00:00Z" },
      ],
    });
    vi.mocked(createAgentTransport).mockImplementation(() => {
      const peer = standardAcpPeer();
      peer.handlers.set("initialize", () => ({
        protocolVersion: 1,
        agentInfo: { name: "fork-peer" },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { fork: {}, close: {} },
        },
      }));
      peer.handlers.set("session/fork", () => ({
        sessionId: childId,
        modes: {
          currentModeId: "build",
          availableModes: [
            { id: "build", name: "Build" },
            { id: "plan", name: "Plan" },
          ],
        },
      }));
      peer.handlers.set("session/set_mode", () => ({}));
      if (load)
        peer.handlers.set("session/load", ({ params }) =>
          params?.sessionId === childId ? load() : {},
        );
      peers.push(peer);
      return Promise.resolve(peer.client);
    });
  }

  it("等原会话这一轮结束再分，不切换前台，原会话照常可用", async () => {
    supportFork();
    await openRealWorkspace("/project", { sessionId: "source" });
    const source = [...projectFactory.sessions()][0]!;
    source.store.setState({ isAgentRunning: true });
    const pending = forkPluginSession(forkRequest);
    await Promise.resolve();
    expect(forks()).toHaveLength(0);
    source.store.setState({ isAgentRunning: false });
    expect(await pending).toMatchObject({ sessionId: "child" });
    expect(forks()[0]?.params).toMatchObject({ sessionId: "source" });
    expect(source.disposed).toBe(false);
    expect(source.session.sessionId).toBe("source");
    const child = [...projectFactory.sessions()].find(
      (item) => item.session.sessionId === "child",
    );
    expect(child?.pluginOpened).toBe(true);
  });

  it("等待期间不再需要时不分", async () => {
    supportFork();
    await expect(
      forkPluginSession({ ...forkRequest, isWanted: () => false }),
    ).rejects.toThrow("已取消");
    expect(forks()).toHaveLength(0);
  });

  it("在项目目录以外（如工作树）工作的会话也能分支，分支沿用原目录", async () => {
    supportFork(undefined, "worktree-child");
    const source = await openPluginSessionRuntime({
      workspacePath: "/project",
      agentId: forkRequest.agentId,
      cwd: "/project-worktree",
    });
    expect(
      await forkPluginSession({
        ...forkRequest,
        sessionId: source.sessionId!,
      }),
    ).toMatchObject({ sessionId: "worktree-child" });
    expect(forks()[0]?.params).toMatchObject({ cwd: "/project-worktree" });
  });

  it("已经分出、没能载入时仍返回新会话，不会再分一次", async () => {
    // 前面的用例已把 child 登记到本项目，这里换一个新会话。
    supportFork(() => {
      throw new Error("载入失败");
    }, "unloaded-child");
    expect(await forkPluginSession(forkRequest)).toMatchObject({
      sessionId: "unloaded-child",
    });
    expect(forks()).toHaveLength(1);
  });

  describe("向副本提问", () => {
    const ask = (signal = new AbortController().signal) => {
      const copies: string[] = [];
      return {
        copies,
        answer: askSessionCopy({
          ...forkRequest,
          text: "当时为什么这么设计？",
          signal,
          onCopied: ({ sessionId }) => copies.push(sessionId),
        }),
      };
    };
    type Peer = ReturnType<typeof standardAcpPeer>;
    const update = (peer: Peer, body: Record<string, unknown>) =>
      peer.update(body, "child");
    const say = (peer: Peer, text: string) =>
      update(peer, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      });
    const onPrompt = (handle: (peer: Peer) => unknown) => {
      supportFork();
      const create = vi.mocked(createAgentTransport).getMockImplementation()!;
      vi.mocked(createAgentTransport).mockImplementation(async (...args) => {
        const client = await create(...args);
        const peer = peers.find((item) => item.client === client)!;
        peer.handlers.set("session/prompt", () => handle(peer));
        return client;
      });
    };
    const methods = (id: string) =>
      peers
        .flatMap((peer) => peer.received)
        .filter((wire) => wire.params?.sessionId === id)
        .map((wire) => wire.method);

    it("取最后说的作为回答，答完关闭，副本不落盘也不留下会话", async () => {
      let wasSeenRunning = true;
      onPrompt((peer) => {
        wasSeenRunning = Object.values(
          projectIndexes.activity.getState().entries,
        ).some((entry) => entry.status === "running" && !entry.isEphemeral);
        say(peer, "我先看一眼");
        update(peer, {
          sessionUpdate: "tool_call",
          toolCallId: "t",
          title: "读文件",
          kind: "read",
          status: "completed",
        });
        say(peer, "因为要兼容旧令牌");
        return { stopReason: "end_turn" };
      });
      const { answer, copies } = ask();
      expect(await answer).toBe("因为要兼容旧令牌");
      expect(copies).toEqual(["child"]);
      expect(methods("child")).toContain("session/close");
      expect(methods("source")).not.toContain("session/prompt");
      // 副本用完即弃：请 Agent 不要落盘。
      expect(forks()[0]?.params).toMatchObject({ _meta: { "aaw/ephemeral": true } });
      // 不算未读，也不算项目里有会话在跑。
      const { entries, unreadReplies } = projectIndexes.activity.getState();
      expect(
        [...Object.values(entries), ...Object.values(unreadReplies)].filter(
          ({ sessionId }) => sessionId === "child",
        ),
      ).toEqual([]);
      expect(wasSeenRunning).toBe(false);
      expect([...projectFactory.sessions()]).toEqual([]);
      // 先切到只读模式再问。
      const sent = methods("child");
      const switched = sent.findIndex((method) =>
        /mode|config/.test(method ?? ""),
      );
      expect(switched).toBeGreaterThanOrEqual(0);
      expect(switched).toBeLessThan(sent.indexOf("session/prompt"));
    });

    it("Agent 没有只读模式时不问，副本照样关掉", async () => {
      onPrompt(() => ({ stopReason: "end_turn" }));
      const create = vi.mocked(createAgentTransport).getMockImplementation()!;
      vi.mocked(createAgentTransport).mockImplementation(async (...args) => {
        const client = await create(...args);
        const peer = peers.find((item) => item.client === client)!;
        peer.handlers.set("session/fork", () => ({ sessionId: "child" }));
        return client;
      });
      await expect(ask().answer).rejects.toThrow("没有只读模式");
      expect(methods("child")).not.toContain("session/prompt");
      expect(methods("child")).toContain("session/close");
    });

    it.each(["execute", "edit", "other"])(
      "副本要用 %s 类工具时立即停下",
      async (kind) => {
        onPrompt((peer) => {
          update(peer, {
            sessionUpdate: "tool_call",
            toolCallId: "t",
            title: "动手",
            kind,
            status: "pending",
          });
          return new Promise((resolve) => {
            const timer = setInterval(() => {
              if (!methods("child").includes("session/cancel")) return;
              clearInterval(timer);
              resolve({ stopReason: "cancelled" });
            }, 5);
          });
        });
        await expect(ask().answer).rejects.toThrow("想要改动或运行命令");
        expect(methods("child")).toContain("session/close");
      },
    );

    it("不再等时停下并关闭副本", async () => {
      const controller = new AbortController();
      onPrompt(
        () =>
          new Promise((resolve) => {
            const timer = setInterval(() => {
              if (!methods("child").includes("session/cancel")) return;
              clearInterval(timer);
              resolve({ stopReason: "cancelled" });
            }, 5);
          }),
      );
      const { answer } = ask(controller.signal);
      const settled = expect(answer).rejects.toThrow("已停止提问");
      await vi.waitFor(() =>
        expect(methods("child")).toContain("session/prompt"),
      );
      controller.abort();
      await settled;
      await vi.waitFor(() =>
        expect(methods("child")).toContain("session/close"),
      );
    });

    it("原会话正在运行时不分副本", async () => {
      supportFork();
      await openRealWorkspace("/project", { sessionId: "source" });
      [...projectFactory.sessions()][0]!.store.setState({
        isAgentRunning: true,
      });
      await expect(ask().answer).rejects.toThrow("原会话正在运行");
      expect(forks()).toHaveLength(0);
    });
  });
});

it("切换 Agent 时插件打开的会话随主池一并收口（确认闸负责先停运行）", async () => {
  await openRealWorkspace("/project", { forceNew: true });
  const target = await openPluginSessionRuntime({ workspacePath: "/project" });
  const workflowSession = [...projectFactory.sessions()].find(
    (item) => item.session.sessionId === target.sessionId,
  )!;
  expect(workflowSession.pluginOpened).toBe(true);
  // Agent 设置页的确认闸保证切换前运行已停；这里直接切换等价于停完
  // 之后的提交——会话随主池收口（目录条目保留，不随运行时消失）。
  await switchRuntimeAgent("codeagent");
  expect(agentService.selectedId).toBe("codeagent");
  expect(workflowSession.disposed).toBe(true);
});

/** 插件打开一个节点会话（单 Agent 原则：主池、当前选中 Agent）。cwd 兼作
 * 测试定位宿主连接的标记（session/new 请求参数带 cwd，不带 sessionId）。 */
async function openNodeSession(cwd = "/project"): Promise<string> {
  const target = await openPluginSessionRuntime({ workspacePath: "/project", cwd });
  return target.sessionId!;
}

it("插件让会话只能看：开上 Agent 自己的只读模式，之后换回原来的；没有这种模式时如实说", async () => {
  await openRealWorkspace("/project", { forceNew: true });
  const create = vi.mocked(createAgentTransport).getMockImplementation()!;
  const agent: { modes?: object } = {};
  const prepare = (peer: (typeof peers)[number]) => {
    peer.handlers.set("session/new", () => ({ sessionId: `m-${++sequence}`, ...agent }));
    peer.handlers.set("session/set_mode", () => ({}));
  };
  vi.mocked(createAgentTransport).mockImplementation(async (...args) => {
    const client = await create(...args);
    prepare(peers.find((item) => item.client === client)!);
    return client;
  });
  peers.forEach(prepare);
  const plain = await openPluginSessionRuntime({ workspacePath: "/project" });
  expect(await setSessionReadOnly(plain, true)).toBe(false);

  agent.modes = {
    currentModeId: "build",
    availableModes: ["ask", "build", "plan"].map((id) => ({ id, name: id })),
  };
  const target = await openPluginSessionRuntime({ workspacePath: "/project" });
  expect(await setSessionReadOnly(target, true)).toBe(true);
  expect(await setSessionReadOnly(target, true)).toBe(true);
  expect(await setSessionReadOnly(target, false)).toBe(true);
  expect(
    peers
      .flatMap((peer) => peer.received)
      .filter(({ method }) => method === "session/set_mode")
      .map(({ params }) => params),
  ).toMatchObject([
    { sessionId: target.sessionId, modeId: "plan" },
    { sessionId: target.sessionId, modeId: "build" },
  ]);
});

it("插件打开的几个会话落在同一条连接上时同时跑，不会一个等一个", async () => {
  await openRealWorkspace("/project", { forceNew: true });
  const ids = [];
  for (let index = 0; index < 4; index++) ids.push(await openNodeSession());
  const never = new Promise<never>(() => {});
  for (const peer of peers) peer.handlers.set("session/prompt", () => never);
  for (const id of ids)
    [...projectFactory.sessions()]
      .find(({ session }) => session.sessionId === id)!
      .store.getState()
      .sendPrompt(`交代 ${id}`);
  // 前一个还没结束，后面的也已经真正发给了 Agent。
  await vi.waitFor(() =>
    expect(
      peers
        .flatMap(({ received }) => received)
        .filter(({ method }) => method === "session/prompt"),
    ).toHaveLength(4),
  );
  expect(peers).toHaveLength(2);
});

it("A1 聊天与节点会话混住同一支队伍：复用两条预热连接", async () => {
  await openRealWorkspace("/project", { forceNew: true });
  await openNodeSession();
  await openNodeSession();
  await openRealWorkspace("/other", { forceNew: true });
  // 会话再多也不扩池：主池固定 4 个进程，混住会话共用。
  expect(peers).toHaveLength(2);
  expect(peers.every((peer) => !peer.client.isClosed)).toBe(true);
  const sessions = [...projectFactory.sessions()];
  expect(sessions.filter((runtime) => runtime.pluginOpened === true)).toHaveLength(2);
  expect(sessions).toHaveLength(4);
});

it("CodeAgent ACP 通过会话池回放任务，重开时保留本地进度并继续处理实时更新", async () => {
  agentService.select("codeagent");
  const sessionId = "tasks-773";
  const workspace = "/task-history";
  const sendTask = (
    peer: ReturnType<typeof standardAcpPeer>,
    toolCallId: string,
    toolName: string,
    rawInput: object,
    output: object,
  ) => {
    peer.update(
      {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        rawInput,
        _meta: { codeAgentCLI: { toolName } },
        content: [
          {
            type: "content",
            content: { type: "text", text: JSON.stringify(output) },
          },
        ],
      },
      sessionId,
    );
  };
  vi.mocked(createAgentTransport).mockImplementation(() => {
    const peer = standardAcpPeer();
    peer.handlers.set("session/load", () => {
      sendTask(
        peer,
        "first",
        "TaskList",
        {},
        { tasks: [{ id: "1", status: "pending", subject: "编写测试" }] },
      );
      return {};
    });
    peers.push(peer);
    return Promise.resolve(peer.client);
  });
  const open = async () => {
    await openRealWorkspace(workspace, { sessionId });
    const runtime = [...projectFactory.sessions()].find(
      (entry) => entry.session.sessionId === sessionId,
    )!;
    const peer = peers.find(
      (item) =>
        !item.client.isClosed &&
        item.received.some((wire) => wire.method === "session/load"),
    )!;
    return { store: runtime.store, peer };
  };
  const first = await open();
  expect(first.store.getState().taskSnapshot?.tasks[0]?.subject).toBe(
    "编写测试",
  );
  sendTask(
    first.peer,
    "finish",
    "TaskUpdate",
    { taskId: "1", status: "completed" },
    { success: true },
  );
  await vi.waitFor(() =>
    expect(first.store.getState().taskSnapshot?.tasks[0]?.status).toBe(
      "completed",
    ),
  );
  await first.store.getState().flushSessionLog();
  await closeRealRuntime();
  agentService.select("codeagent");
  const second = await open();
  expect(second.store.getState().taskSnapshot?.tasks[0]?.status).toBe(
    "completed",
  );
  sendTask(second.peer, "clear", "TaskList", {}, { tasks: [] });
  await vi.waitFor(() =>
    expect(second.store.getState().taskSnapshot?.tasks).toEqual([]),
  );
  expect(
    second.store.getState().items.some((item) => item.kind === "plan"),
  ).toBe(false);
});
