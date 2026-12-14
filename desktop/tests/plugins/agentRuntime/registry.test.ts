import { afterEach, expect, it, vi } from "vitest";
import "../../helpers/workbenchOwner.ts";
import { createDesktopRuntime } from "../../../src/bootstrap/bootstrap.ts";
import { createRuntime } from "../../../src/plugins/agentRuntime/core/registry.ts";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import type { CodeAgentSdkConnection } from "../../../src/plugins/host/service.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

function start(mode: "sdk" | "acp") {
  localStorage.setItem(
    desktopSettingsKey,
    JSON.stringify({
      activeAgentId: "codeagent",
      codeagentRuntime: mode,
    }),
  );
  let serial = 0;
  let emit: ((event: Record<string, unknown>) => void) | undefined;
  const stop = vi.fn(async () => {});
  const request = vi.fn<CodeAgentSdkConnection["request"]>((method, params) => {
    if (method === "session.create")
      return Promise.resolve({
        id: "sdk-" + ++serial,
        directory: params.directory,
      });
    if (method === "session.get")
      return Promise.resolve({
        id: params.sessionID,
        directory: params.directory,
      });
    if (method === "session.status")
      return Promise.resolve({ "sdk-1": { type: "idle" } });
    if (method === "session.promptAsync") {
      for (const type of ["busy", "idle"]) {
        emit?.({
          type: "session.status",
          properties: { sessionID: params.sessionID, status: { type } },
        });
      }
      return Promise.resolve(undefined);
    }
    if (method === "provider.list")
      return Promise.resolve({ all: [], connected: [], default: {} });
    if (
      [
        "command.list",
        "session.list",
        "session.messages",
        "question.list",
        "permission.list",
      ].includes(method)
    )
      return Promise.resolve([]);
    throw new Error("未预期的请求 " + method);
  });
  const close = vi.fn(async () => {});
  const subscribe = vi.fn<CodeAgentSdkConnection["subscribe"]>(
    (_directory, _workspace, receive) => {
      emit = receive;
      return Promise.resolve(stop);
    },
  );
  const open = vi.fn((): Promise<CodeAgentSdkConnection> =>
    Promise.resolve({
      request,
      close,
      subscribe,
      version: "1.0",
    }),
  );
  const runtime = createDesktopRuntime(
    undefined,
    undefined,
    undefined,
    (ctx) => {
      Object.assign(ctx.host, { codeagentSdk: { open } });
    },
  );
  return { runtime, request, close, open, stop, subscribe };
}

it("按启动偏好路由，同一目录两条会话共用 SDK 服务与事件流，切换 Agent 后仍归原服务释放", async () => {
  const { runtime, request, close, open, subscribe, stop } = start("sdk");
  try {
    const { agents, agentRuntime, acpConnection } = await runtime.ready;
    const protocol = agentRuntime.protocol;
    const acp = vi
      .spyOn(acpConnection, "createTransport")
      .mockImplementation(() => Promise.resolve(standardAcpPeer().client));
    const adapter = agents.resolve("codeagent")!;
    const other = agents.resolve("native-opencode")!;
    expect(protocol.selectedRuntime?.(adapter.id)).toBe("sdk");
    expect(protocol.selectedRuntime?.(other.id)).toBe("acp");
    expect(protocol.preloadsSessions?.(adapter.id)).toBe(false);
    await Promise.all([
      protocol.prepare(adapter, "key", {}),
      protocol.prepare(adapter, "key", {}),
    ]);
    expect(open).toHaveBeenCalledOnce();
    expect(acp).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    const a = await protocol.open("key");
    const b = await protocol.openBackground!(adapter, {}, { background: true });
    await Promise.all([a.newSession("D:/example"), b.newSession("D:/example")]);
    expect(subscribe).toHaveBeenCalledOnce();
    await expect(a.prompt("一")).resolves.toMatchObject({
      stopReason: "end_turn",
    });
    const revision = await protocol.prepareSwitch(other, {});
    await protocol.commitSwitch(revision);
    protocol.setSelection("second", other.id);
    expect(protocol.selection?.agentId).toBe(other.id);
    expect(acp).toHaveBeenCalled();
    await protocol.release(a);
    expect(stop).not.toHaveBeenCalled();
    expect(protocol.has(b)).toBe(true);
    await expect(b.prompt("二")).resolves.toMatchObject({
      stopReason: "end_turn",
    });
    await protocol.release(b);
    expect(stop).toHaveBeenCalledOnce();
    expect(
      request.mock.calls
        .filter(([m]) => m === "session.promptAsync")
        .map(([, p]) => p.sessionID),
    ).toEqual(["sdk-1", "sdk-2"]);
    const back = await protocol.prepareSwitch(adapter, {});
    await protocol.commitSwitch(back);
    protocol.setSelection("key", adapter.id);
    expect((await protocol.open("key")).runtimeId).toBe("sdk");
    expect(open).toHaveBeenCalledOnce();
  } finally {
    await runtime.shutdown();
  }
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  ["", "codeagent"],
  ["D:/Code Agent/codeagent.bat", "D:/Code Agent/codeagent.bat"],
  ["D:/Code Agent/codeagent.exe", "D:/Code Agent/codeagent.exe"],
  ["D:/Code Agent", "D:/Code Agent"],
])(
  "SDK 检测和热切换都由宿主解析路径「%s」，不启动 ACP 或预建会话",
  async (input, program) => {
    const { runtime, open, close, request } = start("acp");
    try {
      const { agents, project, agentRuntime, acpConnection } =
        await runtime.ready;
      const acp = vi.spyOn(acpConnection, "createTransport");
      const config = () => agents.executableConfiguration("codeagent", "sdk")!;
      if (input) config().setValue(input);
      const adapter = agents.resolve("codeagent", "sdk")!;
      await expect(agents.probeRuntime!(adapter, {}, "sdk")).resolves.toBe(
        "1.0",
      );
      expect(open).toHaveBeenCalledExactlyOnceWith(program, null);
      expect(close).toHaveBeenCalledOnce();
      expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("acp");
      expect(config().appliedValue).toBe("");
      await project.sessions.switchAgent("codeagent", undefined, {
        runtimeId: "sdk",
        commit: () => config().runtime!.save("sdk"),
      });
      expect(open).toHaveBeenNthCalledWith(2, program, null);
      expect(config().appliedValue).toBe(input);
      expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("sdk");
      expect(agents.executableConfiguration("codeagent", "acp")?.value).toBe(
        "",
      );
      expect(acp).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    } finally {
      await runtime.shutdown();
    }
  },
);

it("同一 Agent 在两个项目间即时往返切换，恢复历史仍走各自的原运行方式", async () => {
  const { runtime, request, open } = start("acp");
  try {
    const { agents, project, agentRuntime, acpRuntime } = await runtime.ready;
    const { sessions } = project;
    const peers: ReturnType<typeof standardAcpPeer>[] = [];
    let serial = 0;
    const acp = vi.spyOn(agents, "openTransport").mockImplementation(() => {
      const peer = standardAcpPeer();
      peer.handlers.set("session/new", () => ({
        sessionId: "acp-" + ++serial,
      }));
      peers.push(peer);
      return Promise.resolve(peer.client);
    });
    const create = (path: string) =>
      sessions.openSession(path, { forceNew: true });
    const select = (runtimeId: "acp" | "sdk") => {
      const setting = agents.executableConfiguration(
        "codeagent",
        runtimeId,
      )!.runtime!;
      return sessions.switchAgent("codeagent", undefined, {
        runtimeId,
        commit: () => setting.save(runtimeId),
      });
    };
    const paths = ["D:/switch-a", "D:/switch-b"];
    for (const path of paths) project.projects.registerProject(path);
    for (const [index, path] of paths.entries())
      expect(await create(path)).toMatchObject({
        sessionId: "acp-" + (index + 1),
      });
    const key = sessions.catalog.getState().agentKey!;
    expect(sessions.runtimeDebugSnapshot()).toHaveLength(2);

    agents.executableConfiguration("codeagent", "sdk")!.setValue("sdk-binary");
    request.mockImplementationOnce((_method, params) =>
      Promise.resolve([{ id: "listed-sdk", directory: params.directory }]),
    );
    await select("sdk");
    expect(open).toHaveBeenCalledWith("sdk-binary", null);
    expect(sessions.catalog.getState().agentKey).toBe(key);
    expect(sessions.runtimeDebugSnapshot()).toHaveLength(0);
    expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("sdk");
    await Promise.all(paths.map((path) => sessions.preloadSessionList(path)));
    expect(
      request.mock.calls.filter(([method]) => method === "session.list"),
    ).toHaveLength(2);
    expect(request.mock.calls.map(([method]) => method)).not.toContain(
      "session.create",
    );
    for (const [index, path] of paths.entries())
      expect(await create(path)).toMatchObject({
        sessionId: "sdk-" + (index + 1),
      });
    const first = paths[0]!;
    expect(
      await sessions.openSession(first, { sessionId: "acp-1" }),
    ).toMatchObject({ sessionId: "acp-1" });
    expect(
      peers
        .flatMap((peer) => peer.received)
        .filter((message) => message.method === "session/load"),
    ).toMatchObject([{ params: { sessionId: "acp-1" } }]);
    expect(request.mock.calls.map(([method]) => method)).not.toContain(
      "session.get",
    );
    // 新列表失败时历史入口仍应保留，但不能用旧来源的列表预热。
    const list = vi
      .spyOn(acpRuntime.protocol, "readProjectHistory")
      .mockRejectedValue(new Error("列表不可用"));
    await select("acp");
    expect(sessions.catalog.getState().agentKey).toBe(key);
    expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("acp");
    await Promise.all(paths.map((path) => sessions.preloadSessionList(path)));
    expect(list).toHaveBeenCalledTimes(2);
    expect(await create(first)).toMatchObject({ sessionId: "acp-3" });
    expect(request.mock.calls.map(([method]) => method)).not.toContain(
      "session.get",
    );
    expect(
      Object.values(sessions.catalog.getState().sessionsByPath).flat(),
    ).toContainEqual(expect.objectContaining({ id: "listed-sdk" }));
    expect(
      await sessions.openSession(first, { sessionId: "sdk-1" }),
    ).toMatchObject({ sessionId: "sdk-1" });
    expect(request).toHaveBeenCalledWith("session.get", {
      directory: first,
      sessionID: "sdk-1",
    });
    expect(
      request.mock.calls.filter(([method]) => method === "session.create"),
    ).toHaveLength(2);
    expect(
      acp.mock.calls.every(([, launch]) => launch.command[0] !== "sdk-binary"),
    ).toBe(true);
  } finally {
    await runtime.shutdown();
  }
});

it("同一身份切换方式后，迟到的插件连接不能再创建会话", async () => {
  const { runtime } = start("acp");
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  try {
    const { agents, project, agentRuntime } = await runtime.ready;
    const peers: ReturnType<typeof standardAcpPeer>[] = [];
    vi.spyOn(agents, "openTransport").mockImplementation(() => {
      const peer = standardAcpPeer();
      peers.push(peer);
      return Promise.resolve(peer.client);
    });
    const protocol = agentRuntime.protocol;
    const open = protocol.open.bind(protocol);
    const delayed = vi
      .spyOn(protocol, "open")
      .mockImplementationOnce(async (...args) => {
        const session = await open(...args);
        await gate;
        return session;
      });
    const { sessions } = project;
    const opening = sessions.openPluginSession({
      workspacePath: "D:/old-plugin",
    });
    await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce());
    const setting = agents.executableConfiguration(
      "codeagent",
      "sdk",
    )!.runtime!;
    await sessions.switchAgent("codeagent", undefined, {
      runtimeId: "sdk",
      commit: () => setting.save("sdk"),
    });
    resume();
    await expect(opening).rejects.toThrow("会话管理当前不可用");
    expect(
      peers.flatMap((peer) => peer.received.map((message) => message.method)),
    ).not.toContain("session/new");
    expect(sessions.runtimeDebugSnapshot()).toHaveLength(0);
  } finally {
    resume();
    await runtime.shutdown();
  }
});

it("目标准备失败保留当前连接，重新应用同一方式时使用刚确认的程序路径", async () => {
  const { runtime, open } = start("acp");
  try {
    const { agents, project, agentRuntime } = await runtime.ready;
    const { sessions } = project;
    const acp = vi
      .spyOn(agents, "openTransport")
      .mockImplementation(() => Promise.resolve(standardAcpPeer().client));
    const path = "D:/switch-retry";
    expect(await sessions.openSession(path, { forceNew: true })).toMatchObject({
      sessionId: "same-session",
    });
    const oldSelection = agentRuntime.protocol.selection;
    const commit = vi.fn();
    open.mockRejectedValueOnce(new Error("离线"));
    await expect(
      sessions.switchAgent("codeagent", undefined, {
        runtimeId: "sdk",
        commit,
      }),
    ).rejects.toThrow("离线");
    expect(commit).not.toHaveBeenCalled();
    expect(agentRuntime.protocol.selection).toBe(oldSelection);
    expect(sessions.runtimeDebugSnapshot()).toMatchObject([
      { sessionId: "same-session" },
    ]);
    expect(agents.configuration.getState().codeagentRuntime).toBe("acp");

    const config = () => agents.executableConfiguration("codeagent", "acp")!;
    config().setValue("new-acp-binary");
    const next = config().runtime!;
    await sessions.switchAgent("codeagent", undefined, {
      runtimeId: "acp",
      commit: () => next.save("acp"),
    });
    expect(acp.mock.calls.at(-1)?.[1].command).toEqual([
      "new-acp-binary",
      "acp",
    ]);
    expect(agentRuntime.protocol.selection?.agentKey).toBe(
      agents.selectionKey({}),
    );
  } finally {
    await runtime.shutdown();
  }
});

it("ACP 准备期间改动路径会撤销候选，重试也不能套用旧确认", async () => {
  const { runtime } = start("sdk");
  try {
    const { agents, project, agentRuntime } = await runtime.ready;
    const { sessions } = project;
    const { protocol } = agentRuntime;
    const path = "D:/switch-changed";
    expect(await sessions.openSession(path, { forceNew: true })).toMatchObject({
      sessionId: "sdk-1",
    });
    const current = protocol.selection;
    const config = () => agents.executableConfiguration("codeagent", "acp")!;
    config().setValue("confirmed-acp");
    const confirmed = config().value;
    const commit = vi.fn();
    const switchAgent = () =>
      sessions.switchAgent("codeagent", undefined, {
        runtimeId: "acp",
        isCurrent: () => config().value === confirmed,
        commit,
      });
    const acp = vi.spyOn(agents, "openTransport").mockImplementation(() => {
      config().setValue("unconfirmed-acp");
      return Promise.resolve(standardAcpPeer().client);
    });
    const abort = vi.spyOn(protocol, "abortSwitch");
    const prepare = vi.spyOn(protocol, "prepareSwitch");
    await expect(switchAgent()).rejects.toThrow("路径已变更");
    expect(acp.mock.calls[0]?.[1].command).toEqual([confirmed, "acp"]);
    expect(abort).toHaveBeenCalledOnce();
    await expect(switchAgent()).rejects.toThrow("路径已变更");
    expect(prepare).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(protocol.selection).toBe(current);
    expect(sessions.runtimeDebugSnapshot()).toMatchObject([
      { sessionId: "sdk-1" },
    ]);
    expect(protocol.selectedRuntime?.("codeagent")).toBe("sdk");
  } finally {
    await runtime.shutdown();
  }
});

it("旧连接清理报错时，已提交的目标仍完成 Agent 选择和项目绑定", async () => {
  const { runtime } = start("acp");
  try {
    const { agents, project, agentRuntime } = await runtime.ready;
    agents.select("native-opencode");
    vi.spyOn(agents, "openTransport").mockImplementation(() =>
      Promise.resolve(standardAcpPeer().client),
    );
    const { sessions } = project;
    const { protocol } = agentRuntime;
    const path = "D:/switch-cleanup";
    expect(await sessions.openSession(path, { forceNew: true })).toMatchObject({
      sessionId: "same-session",
    });
    const release = protocol.release.bind(protocol);
    vi.spyOn(protocol, "release").mockImplementationOnce(async (session) => {
      await release(session);
      throw new Error("旧租约清理失败");
    });
    const sdk = agents.executableConfiguration("codeagent", "sdk")!.runtime!;
    await expect(
      sessions.switchAgent("codeagent", undefined, {
        runtimeId: "sdk",
        commit: () => sdk.save("sdk"),
      }),
    ).rejects.toThrow("Agent 已切换，部分旧会话清理失败");
    expect(agents.selectedId).toBe("codeagent");
    const agentKey = agents.selectionKey({});
    expect(protocol.selection).toEqual({ agentId: "codeagent", agentKey });
    expect(sessions.catalog.getState().agentKey).toBe(agentKey);
    expect(await sessions.openSession(path, { forceNew: true })).toMatchObject({
      sessionId: "sdk-1",
    });
  } finally {
    await runtime.shutdown();
  }
});

it("未初始化的旧 Agent 不可用时，显式切换只连接目标", async () => {
  const { runtime, open } = start("acp");
  try {
    const { agents, project, agentRuntime } = await runtime.ready;
    agents.select("native-opencode");
    const acp = vi
      .spyOn(agents, "openTransport")
      .mockRejectedValue(new Error("原 Agent 离线"));
    const sdk = agents.executableConfiguration("codeagent", "sdk")!.runtime!;
    await project.sessions.switchAgent("codeagent", undefined, {
      runtimeId: "sdk",
      commit: () => sdk.save("sdk"),
    });
    expect(acp).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
    expect(agents.selectedId).toBe("codeagent");
    expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("sdk");
  } finally {
    await runtime.shutdown();
  }
});

it("运行方式更新无需重启，插件卸载后不能提交旧切换或走已注销入口", async () => {
  const { runtime, open } = start("acp");
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const adapter = agents.resolve("codeagent")!;
    agents.executableConfiguration(adapter.id)?.runtime?.save("sdk");
    expect(agentRuntime.protocol.selectedRuntime?.(adapter.id)).toBe("sdk");
    expect(open).not.toHaveBeenCalled();
    const registry = createRuntime();
    const { protocol } = registry;
    const provider = {
      id: "test",
      selected: () => true,
      service: agentRuntime,
    };
    const unregister = registry.register(provider);
    expect(() => registry.register(provider)).toThrow("重复注册");
    const releaseOther = registry.register({ ...provider, id: "other" });
    expect(() => protocol.selectedRuntime?.(adapter.id)).toThrow("多个");
    releaseOther();
    expect(protocol.selectedRuntime?.(adapter.id)).toBe("test");
    vi.spyOn(agentRuntime.protocol, "prepareSwitch").mockResolvedValueOnce(1);
    const revision = await protocol.prepareSwitch(adapter, {});
    unregister();
    expect(protocol.selectedRuntime?.(adapter.id)).toBeUndefined();
    await expect(protocol.commitSwitch(revision)).rejects.toThrow("失效");
    await expect(
      protocol.openHistory!("test", adapter, "key", {}, {}),
    ).rejects.toThrow("原会话");
    await registry.shutdown();
  } finally {
    await runtime.shutdown();
  }
});

it("SDK 故障不会重试 ACP，也不影响用户显式切换到可用的 Agent", async () => {
  const { runtime, open } = start("sdk");
  try {
    const { agents, agentRuntime, acpConnection } = await runtime.ready;
    const protocol = agentRuntime.protocol;
    const acp = vi
      .spyOn(acpConnection, "createTransport")
      .mockImplementation(() => Promise.resolve(standardAcpPeer().client));
    open.mockRejectedValueOnce(new Error("SDK offline"));
    await expect(
      protocol.prepare(agents.resolve("codeagent")!, "key", {}),
    ).rejects.toThrow("offline");
    expect(acp).not.toHaveBeenCalled();
    const other = agents.resolve("native-opencode")!;
    const revision = await protocol.prepareSwitch(other, {});
    await protocol.commitSwitch(revision);
    protocol.setSelection("other", other.id);
    expect(protocol.selection?.agentId).toBe(other.id);
    expect(open).toHaveBeenCalledOnce();
  } finally {
    await runtime.shutdown();
  }
});
