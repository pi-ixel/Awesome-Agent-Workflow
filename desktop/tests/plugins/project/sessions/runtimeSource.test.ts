import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { sdkMessagePage } from "../../../helpers/sdkMessagePage.ts";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { prepareSessionRecovery } from "../../../../src/plugins/host/service.ts";
import { createProjectForeground } from "../../../../src/plugins/project/conversation/foreground.ts";
import { bindForeground } from "../../../helpers/foreground.ts";
import type { RuntimeResources } from "../../../../src/plugins/agentRuntime/types.ts";
import { SessionError } from "../../../../src/plugins/agentRuntime/service.ts";
import { createRuntime } from "../../../../src/plugins/agentRuntime/core/registry.ts";
import { createSdkProvider } from "../../../../src/plugins/codeagentSdk/sessions/provider.ts";
import { DesktopHost } from "../../../../src/plugins/host/lifecycle/runtime.ts";
import type { CodeAgentSdkConnection } from "../../../../src/plugins/host/service.ts";
import type { AgentsService } from "../../../../src/plugins/agents/service.ts";
import {
  desktopManagedStorage,
  webviewStorage,
} from "../../../../src/plugins/host/storage/storage.ts";
import { createProjectSessionIndexes } from "../../../../src/plugins/project/sessions/sessionIndexes.ts";
import {
  bindNativeSessionTitles,
  manualTitleOf,
} from "../../../../src/plugins/project/sessions/sessionTitles.ts";
import {
  draftScopeKey,
  readDraft,
  writeDraft,
} from "../../../../src/plugins/project/composer/draftStore.ts";
import { createOwnedSession } from "../../../helpers/ownedSession.ts";
import { standardAcpPeer } from "../../../helpers/standardAcpPeer.ts";
import {
  FakeAcpSession,
  fakeSessionControl,
  resetFakeSessionControl,
} from "../../../fixtures/fakeAcpSession.ts";
import {
  bindRuntimeServices,
  browser,
  closeRealRuntime,
  deleteArchivedSession,
  findSessionRuntime,
  forkSession,
  openPluginSessionRuntime,
  openRealWorkspace,
  preloadSessionList,
  projectFactory,
  projectIndexes,
  recoverSessionRuntime,
  switchRealSession,
} from "../../../helpers/projectCoordinatorFixture.ts";

const workspacePath = "d:/runtime-source";
const agentKey = JSON.stringify(["codeagent", "stable"]);
const nativeDelete = vi.fn();
const readArchive = vi.fn(() => Promise.resolve([]));
const readHistoryEvidence = vi.fn(() => Promise.resolve(null));
type HistorySession =
  ReturnType<typeof port> | ReturnType<typeof createOwnedSession>;
const openHistory = vi.fn((source: string): Promise<HistorySession> =>
  Promise.resolve(port(source)),
);
const foreground = createProjectForeground();
bindForeground(foreground);
afterAll(() => foreground.dispose());

function port(runtimeId: string) {
  return Object.assign(new FakeAcpSession(null), {
    runtimeId,
    acceptsSessionTools: runtimeId === "acp",
  });
}

beforeEach(() => {
  localStorage.clear();
  resetFakeSessionControl();
  vi.clearAllMocks();
  openHistory.mockReset();
  bindRuntimeServices(
    {
      prepare: async () => {},
      selectedRuntime: () => "sdk",
      open: () => Promise.resolve(port("sdk")),
      openHistory,
      acceptsSessionTools: (_agent: string, source = "sdk") => source === "acp",
      readProjectHistory: () => Promise.resolve(fakeSessionControl.listed),
      has: () => true,
      promote: () => {},
      release: async () => {},
      close: async () => {},
    } as unknown as RuntimeResources,
    {
      canDeleteSession: () => true,
      selectedId: "codeagent",
      deleteSession: nativeDelete,
      selectionKey: () => agentKey,
      resolve: () => ({
        id: "codeagent",
        displayName: "CodeAgent",
        readHistoryEvidence,
      }),
      buildLaunch: () => ({ command: ["codeagent", "acp"] }),
      readArchive,
      readHistoryEvidence,
    } as unknown as AgentsService,
  );
});

afterEach(async () => {
  await closeRealRuntime();
  clearMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("原生登记、标题和列表更新均带来源，旧数据禁止认领或覆盖", async () => {
  const request = vi
    .spyOn(desktopManagedStorage, "request")
    .mockResolvedValue(undefined);
  const base = {
    agentId: "codeagent",
    project: workspacePath,
    title: "手动标题",
  };
  const metadata = { archive: null, unread: true, cwd: null };
  const indexes = createProjectSessionIndexes(webviewStorage, undefined, {
    records: [
      { ...base, sessionId: "legacy", metadata },
      {
        ...base,
        sessionId: "existing",
        metadata: { ...metadata, runtimeId: "sdk" },
      },
    ],
    conflicts: [],
    crossProjectAgentIds: ["codeagent"],
  });
  try {
    const claim = (id: string, source: string) =>
      indexes.claimSessionProject(
        workspacePath,
        agentKey,
        id,
        undefined,
        source,
      );
    expect(indexes.runtimeOf(workspacePath, agentKey, "legacy")).toBe("acp");
    await expect(claim("legacy", "sdk")).rejects.toThrow("来源");
    await expect(claim("existing", "acp")).rejects.toThrow("来源");
    await indexes.saveListings(workspacePath, agentKey, [
      { sessionId: "existing", title: "错配" },
    ]);
    expect(request).not.toHaveBeenCalled();
    request.mockRejectedValueOnce(new Error("写入失败"));
    await expect(claim("new", "sdk")).rejects.toThrow("写入失败");
    expect(indexes.runtimeOf(workspacePath, agentKey, "new")).toBeUndefined();
    await claim("new", "sdk");
    expect(request).toHaveBeenLastCalledWith(
      "session_metadata_update",
      expect.objectContaining({ runtimeId: "sdk" }),
    );
    await indexes.archive
      .getState()
      .archiveSession(workspacePath, "new", agentKey);
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
      runtimeId: "sdk",
      change: { kind: "archive" },
    });
    request.mockResolvedValueOnce([{ sessionId: "listed" }]);
    await indexes.saveListings(
      workspacePath,
      agentKey,
      [{ sessionId: "legacy" }, { sessionId: "listed" }],
      "sdk",
    );
    expect(request).toHaveBeenLastCalledWith("session_metadata_save_listings", {
      project: { agentId: "codeagent", project: workspacePath },
      sessions: [{ sessionId: "listed" }],
      runtimeId: "sdk",
    });
    expect(indexes.runtimeOf(workspacePath, agentKey, "listed")).toBe("sdk");
    indexes.catalog.selectCatalog(agentKey, () => {});
    expect(
      indexes.catalog.store.getState().sessionsByPath[workspacePath],
    ).toContainEqual(
      expect.objectContaining({ id: "legacy", title: "手动标题" }),
    );
  } finally {
    indexes.dispose();
    bindNativeSessionTitles(undefined);
  }
});

it("同 ID 只保留已登记来源，不把冲突的工作目录或标题写入项目缓存", async () => {
  const id = "already-acp";
  await projectIndexes.claimSessionProject(workspacePath, agentKey, id);
  projectIndexes.catalog.selectCatalog(agentKey, () => {});
  projectIndexes.catalog.updateCatalog(agentKey, { agentKey, workspacePath }, [
    { id, title: "原记录", updatedAt: null },
  ]);
  fakeSessionControl.listed = [
    { sessionId: id, cwd: "D:/wrong", title: "冲突标题" },
    { sessionId: "only-sdk", cwd: workspacePath, title: "SDK 会话" },
  ];
  await preloadSessionList(workspacePath);
  expect(
    projectFactory
      .open(workspacePath)
      .history(agentKey)
      .map(({ sessionId }) => sessionId),
  ).toEqual(["only-sdk"]);
  expect(
    projectIndexes.catalog.store.getState().sessionsByPath[workspacePath],
  ).toContainEqual(expect.objectContaining({ id, title: "原记录" }));
  const reopened = createProjectSessionIndexes(webviewStorage);
  try {
    expect(reopened.runtimeOf(workspacePath, agentKey, id)).toBe("acp");
    expect(reopened.runtimeOf(workspacePath, agentKey, "only-sdk")).toBe("sdk");
  } finally {
    reopened.dispose();
  }
  expect(
    await openRealWorkspace(workspacePath, { sessionId: id }),
  ).toMatchObject({ sessionId: id });
  expect(openHistory.mock.calls[0]?.[0]).toBe("acp");
  expect(fakeSessionControl.loadCalls).toEqual([id]);
});

async function retainedAcpSession(sessionId: string) {
  const owner = { agentId: "codeagent", project: workspacePath, sessionId };
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", {});
  const updates: unknown[] = [];
  mockIPC((command, args) => {
    if (command === "session_recovery_update") updates.push(args);
  });
  await prepareSessionRecovery(
    {
      completed: [],
      moved: 0,
      recovery: [{ owner, phase: "retained", uniqueSessionId: true }],
    },
    async () => {},
  );
  const catalog = projectIndexes.catalog;
  catalog.selectCatalog(agentKey, () => {});
  catalog.updateCatalog(agentKey, { agentKey, workspacePath }, []);
  const entry = () =>
    catalog.store
      .getState()
      .sessionsByPath[workspacePath]?.find((item) => item.id === sessionId);
  expect(entry()?.id).toBe(sessionId);
  expect(projectIndexes.runtimeOf(workspacePath, agentKey, sessionId)).toBe(
    "acp",
  );
  return { owner, updates, entry };
}

it.each(["未声明恢复能力", "明确不支持恢复", "Method not found"])(
  "按来源恢复时，旧 ACP 会话遇到「%s」仍保留入口、标题和草稿，原 ID 可重试",
  async (failure) => {
    const id = "retained-" + failure;
    const { owner, updates, entry } = await retainedAcpSession(id);
    const draft = draftScopeKey(workspacePath, id, agentKey);
    await projectIndexes.catalog.renameCatalogEntry(
      agentKey,
      id,
      "保留的标题",
      () => {},
      workspacePath,
    );
    expect(writeDraft(draft, "尚未发送的草稿")).toBe(true);
    const first = standardAcpPeer();
    if (failure === "Method not found") {
      first.handlers.delete("session/load");
    } else {
      first.handlers.set("initialize", () => ({
        protocolVersion: 1,
        agentInfo: { name: "standard-local-peer" },
        agentCapabilities:
          failure === "未声明恢复能力" ? {} : { loadSession: false },
      }));
    }
    const retry = standardAcpPeer();
    const original = createOwnedSession(first.client);
    openHistory
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(createOwnedSession(retry.client));

    expect(await switchRealSession(id, workspacePath)).toBe(false);
    expect(original.isInitialized).toBe(true);
    expect(updates).toEqual([]);
    expect(projectIndexes.retainedSessions(agentKey)).toContainEqual(owner);
    projectIndexes.catalog.updateCatalog(
      agentKey,
      { agentKey, workspacePath },
      [],
    );
    expect(entry()).toMatchObject({ id, title: "保留的标题" });
    expect(manualTitleOf(id, agentKey, workspacePath)).toBe("保留的标题");
    expect(readDraft(draft)).toBe("尚未发送的草稿");
    expect(
      first.received
        .filter((msg) => msg.method === "session/load")
        .map((msg) => msg.params?.sessionId),
    ).toEqual(failure === "Method not found" ? [id] : []);

    if (failure === "Method not found") {
      await recoverSessionRuntime({ agentKey, workspacePath, sessionId: id });
    } else {
      expect(await switchRealSession(id, workspacePath)).toBe(true);
    }
    expect(
      findSessionRuntime(workspacePath, agentKey, id)?.session.sessionId,
    ).toBe(id);
    expect(openHistory.mock.calls.map(([source]) => source)).toEqual([
      "acp",
      "acp",
    ]);
    expect(
      retry.received
        .filter((msg) => msg.method === "session/load")
        .map((msg) => msg.params?.sessionId),
    ).toEqual([id]);
    expect(
      [...first.received, ...retry.received].some(
        (msg) => msg.method === "session/new",
      ),
    ).toBe(false);
    expect(updates).toEqual([{ owner, action: "restored" }]);
    expect(projectIndexes.retainedSessions(agentKey)).not.toContainEqual(owner);
    expect(entry()?.title).toBe("保留的标题");
    expect(manualTitleOf(id, agentKey, workspacePath)).toBe("保留的标题");
    expect(readDraft(draft)).toBe("尚未发送的草稿");
  },
);

it("连续重连失败后仍可在侧栏用同一 ID 重新加载", async () => {
  const id = "retained-after-retry";
  const { owner, updates, entry } = await retainedAcpSession(id);
  for (const supported of [false, false, true]) {
    const peer = standardAcpPeer();
    if (!supported) peer.handlers.delete("session/load");
    openHistory.mockResolvedValueOnce(createOwnedSession(peer.client));
  }
  expect(await switchRealSession(id, workspacePath)).toBe(false);
  await recoverSessionRuntime({ agentKey, workspacePath, sessionId: id });
  expect(entry()?.id).toBe(id);
  expect(updates).toEqual([]);
  expect(
    findSessionRuntime(workspacePath, agentKey, id)?.store.getState().recovery
      .state,
  ).toBe("failed");
  expect(await switchRealSession(id, workspacePath)).toBe(true);
  expect(
    findSessionRuntime(workspacePath, agentKey, id)?.session.sessionId,
  ).toBe(id);
  expect(updates).toEqual([{ owner, action: "restored" }]);
});

it("按来源恢复时，原 ACP 服务明确确认会话不存在才清理恢复条目", async () => {
  const id = "retained-absent";
  const { owner, updates, entry } = await retainedAcpSession(id);
  const peer = standardAcpPeer();
  peer.handlers.set("session/load", () =>
    Promise.reject(new Error("Session not found")),
  );
  openHistory.mockResolvedValueOnce(createOwnedSession(peer.client));
  expect(await switchRealSession(id, workspacePath)).toBe(false);
  expect(updates).toEqual([{ owner, action: "absent" }]);
  expect(entry()).toBeUndefined();
});

it("SDK 新建与恢复保留来源，不读取 ACP 专属文件或建立浏览器端点", async () => {
  const id = "sdk-created";
  fakeSessionControl.newSessionId = id;
  const createEndpoint = vi.spyOn(browser, "createMcpEndpoint");
  expect(
    await openRealWorkspace(workspacePath, { forceNew: true }),
  ).toMatchObject({ sessionId: id });
  expect(projectIndexes.runtimeOf(workspacePath, agentKey, id)).toBe("sdk");
  await closeRealRuntime();
  expect(
    await openPluginSessionRuntime({ workspacePath, resumeSessionId: id }),
  ).toMatchObject({ sessionId: id });
  expect(openHistory.mock.calls[0]?.[0]).toBe("sdk");
  expect(fakeSessionControl.loadCalls).toEqual([id]);
  expect(readArchive).not.toHaveBeenCalled();
  expect(readHistoryEvidence).not.toHaveBeenCalled();
  expect(createEndpoint).not.toHaveBeenCalled();
});

it("错误来源的会话租约不能恢复、分支或触发删除清理", async () => {
  const sessionId = "protected";
  const target = { workspacePath, sessionId, agentKey };
  await projectIndexes.claimSessionProject(
    workspacePath,
    agentKey,
    sessionId,
    undefined,
    "sdk",
  );
  openHistory.mockImplementation(() => Promise.resolve(port("acp")));
  fakeSessionControl.supportsFork = true;
  const fork = vi.spyOn(FakeAcpSession.prototype, "forkSession");
  const create = vi.spyOn(FakeAcpSession.prototype, "newSession");
  expect(await openRealWorkspace(workspacePath, { sessionId })).toBeNull();
  await expect(
    openPluginSessionRuntime({ workspacePath, resumeSessionId: sessionId }),
  ).rejects.toThrow("来源");
  await expect(forkSession(target, "受保护的会话")).rejects.toThrow();
  expect(fakeSessionControl.loadCalls).toEqual([]);
  expect(fork).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  const cleanup = vi.fn(async () => {});
  await projectIndexes.archive
    .getState()
    .archiveSession(workspacePath, sessionId, agentKey);
  await expect(deleteArchivedSession(target, cleanup)).rejects.toThrow(
    "保留归档",
  );
  expect(nativeDelete).not.toHaveBeenCalled();
  expect(cleanup).not.toHaveBeenCalled();
  expect(projectIndexes.deletions.blocked(target)).toBe(false);
});

it("新建和分叉返回已有 ACP 的 ID 时，原入口和活动状态不被覆盖", async () => {
  const id = "legacy-collision";
  const source = "sdk-fork-source";
  await projectIndexes.claimSessionProject(workspacePath, agentKey, id);
  await projectIndexes.claimSessionProject(
    workspacePath,
    agentKey,
    source,
    undefined,
    "sdk",
  );
  projectIndexes.catalog.selectCatalog(agentKey, () => {});
  const row = { id, title: "原始记录", updatedAt: null };
  projectIndexes.catalog.updateCatalog(agentKey, { workspacePath, agentKey }, [
    row,
  ]);
  fakeSessionControl.newSessionId = id;
  expect(await openRealWorkspace(workspacePath, { forceNew: true })).toBeNull();
  fakeSessionControl.supportsFork = true;
  const fork = vi
    .spyOn(FakeAcpSession.prototype, "forkSession")
    .mockImplementation((_id, _cwd, options) => {
      options?.beforeDispatch?.();
      return Promise.resolve({ sessionId: id, models: null, modes: null });
    });
  await expect(
    forkSession({ workspacePath, agentKey, sessionId: source }, "分叉"),
  ).rejects.toThrow();
  expect(fork).toHaveBeenCalledOnce();
  expect(fakeSessionControl.loadCalls).toEqual([]);
  expect(projectIndexes.runtimeOf(workspacePath, agentKey, id)).toBe("acp");
  expect(
    projectIndexes.catalog.store.getState().sessionsByPath[workspacePath],
  ).toContainEqual(expect.objectContaining(row));
  expect(
    Object.values(projectIndexes.activity.getState().entries).some(
      (activity) => activity.sessionId === id,
    ),
  ).toBe(false);
});

it.each([
  ["unsupported", true],
  ["not_sent", true],
  ["rejected", true],
  ["unknown", false],
  ["response", false],
] as const)(
  "分叉错误 %s 在结果不确定时禁止再次派发",
  async (kind, canRetry) => {
    const sessionId = "fork-" + kind;
    const target = { workspacePath, sessionId, agentKey };
    await projectIndexes.claimSessionProject(
      workspacePath,
      agentKey,
      sessionId,
      undefined,
      "sdk",
    );
    fakeSessionControl.supportsFork = true;
    const error = new SessionError("分叉请求失败", { kind });
    const fork = vi
      .spyOn(FakeAcpSession.prototype, "forkSession")
      .mockImplementation((_id, _cwd, options) => {
        options?.beforeDispatch?.();
        return Promise.reject(error);
      });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = forkSession(target, "分叉");
      if (canRetry) await expect(result).rejects.toBe(error);
      else await expect(result).rejects.toThrow("分支结果未知");
    }
    expect(fork).toHaveBeenCalledTimes(canRetry ? 2 : 1);
    expect(fakeSessionControl.loadCalls).toEqual([]);
  },
);

it("选择 SDK 时由 SDK 插件恢复已登记的历史，不重复新建", async () => {
  const sessionId = "sdk-history";
  await projectIndexes.claimSessionProject(
    workspacePath,
    agentKey,
    sessionId,
    undefined,
    "sdk",
  );
  const host = new DesktopHost();
  const request = vi.fn<CodeAgentSdkConnection["request"]>((method) => {
    if (method === "session.get")
      return Promise.resolve({ id: sessionId, directory: workspacePath });
    if (method === "session.messages") return Promise.resolve(sdkMessagePage());
    if (method === "session.status")
      return Promise.resolve({ [sessionId]: { type: "idle" } });
    return Promise.resolve([]);
  });
  const stop = vi.fn(() => Promise.resolve());
  const close = vi.fn(() => Promise.resolve());
  const connection: CodeAgentSdkConnection = {
    request,
    subscribe: () => Promise.resolve(stop),
    close,
    version: "1.0",
  };
  Object.assign(host, {
    codeagentSdk: { open: () => Promise.resolve(connection) },
  });
  const agents = {
    selectedId: "codeagent",
    configuration: { getState: () => ({ codeagentRuntime: "sdk" }) },
    executableConfiguration: () => ({ value: "codeagent" }),
    selectionKey: () => agentKey,
    resolve: () => ({
      id: "codeagent",
      displayName: "CodeAgent",
      readHistoryEvidence,
    }),
    buildLaunch: () => ({ command: ["codeagent", "acp"] }),
    readArchive,
    readHistoryEvidence,
  } as unknown as AgentsService;
  const runtime = createRuntime();
  runtime.register(createSdkProvider(host, agents));
  bindRuntimeServices(runtime.protocol, agents);
  try {
    const result = await openRealWorkspace(workspacePath, { sessionId });
    expect(result).toMatchObject({ sessionId });
    expect(request).toHaveBeenCalledWith("session.get", {
      sessionID: sessionId,
      directory: workspacePath,
    });
    expect(request.mock.calls.map(([method]) => method)).not.toContain(
      "session.create",
    );
    expect(readArchive).not.toHaveBeenCalled();
    expect(readHistoryEvidence).not.toHaveBeenCalled();
    await closeRealRuntime();
    expect(stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await runtime.shutdown();
    await host.dispose();
  }
});

it("SDK 独占恢复旧 ACP 会话，404 保留标题与草稿，再次打开沿用原 ID", async () => {
  const sessionId = "legacy-retry";
  const { updates, entry } = await retainedAcpSession(sessionId);
  const draft = draftScopeKey(workspacePath, sessionId, agentKey);
  await projectIndexes.catalog.renameCatalogEntry(
    agentKey,
    sessionId,
    "手工标题",
    () => {},
    workspacePath,
  );
  writeDraft(draft, "草稿");
  let missing = true;
  const host = new DesktopHost();
  const request = vi.fn<CodeAgentSdkConnection["request"]>((method) => {
    if (method === "session.get" && missing)
      return Promise.reject(new Error("SDK_REJECTED CodeAgent HTTP 404"));
    if (method === "session.get")
      return Promise.resolve({ id: sessionId, directory: workspacePath });
    if (method === "session.messages") return Promise.resolve(sdkMessagePage());
    if (method === "session.status")
      return Promise.resolve({ [sessionId]: { type: "idle" } });
    return Promise.resolve([]);
  });
  const stop = vi.fn(() => Promise.resolve());
  const close = vi.fn(() => Promise.resolve());
  const connection: CodeAgentSdkConnection = {
    request,
    subscribe: () => Promise.resolve(stop),
    close,
    version: "1.0",
  };
  Object.assign(host, {
    codeagentSdk: { open: () => Promise.resolve(connection) },
  });
  const agents = {
    selectedId: "codeagent",
    configuration: { getState: () => ({ codeagentRuntime: "sdk" }) },
    executableConfiguration: () => ({ value: "codeagent" }),
    selectionKey: () => agentKey,
    resolve: () => ({
      id: "codeagent",
      displayName: "CodeAgent",
      readHistoryEvidence,
    }),
    buildLaunch: () => ({ command: ["codeagent", "acp"] }),
    readArchive,
    readHistoryEvidence,
  } as unknown as AgentsService;
  const runtime = createRuntime();
  runtime.register(createSdkProvider(host, agents));
  bindRuntimeServices(runtime.protocol, agents);
  try {
    expect(await switchRealSession(sessionId, workspacePath)).toBe(false);
    expect(updates).toEqual([]);
    expect(entry()?.title).toBe("手工标题");
    expect(readDraft(draft)).toBe("草稿");
    missing = false;
    const result = await openRealWorkspace(workspacePath, { sessionId });
    expect(result).toMatchObject({ sessionId });
    expect(
      request.mock.calls.filter(([method]) => method === "session.get"),
    ).toHaveLength(2);
    expect(projectIndexes.runtimeOf(workspacePath, agentKey, sessionId)).toBe(
      "acp",
    );
    expect(readDraft(draft)).toBe("草稿");
    expect(request).toHaveBeenCalledWith("session.get", {
      sessionID: sessionId,
      directory: workspacePath,
    });
    expect(request.mock.calls.map(([method]) => method)).not.toContain(
      "session.create",
    );
    expect(readArchive).not.toHaveBeenCalled();
    expect(readHistoryEvidence).not.toHaveBeenCalled();
    await closeRealRuntime();
    expect(stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await runtime.shutdown();
    await host.dispose();
  }
});
