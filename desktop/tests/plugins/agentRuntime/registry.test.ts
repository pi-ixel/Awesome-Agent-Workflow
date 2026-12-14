import { afterEach, expect, it, vi } from "vitest";
import "../../helpers/workbenchOwner.ts";
import { createRuntime } from "../../../src/plugins/agentRuntime/core/registry.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";
import { startSdkRuntime as start } from "../../helpers/sdkRuntime.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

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

it("同一 Agent 在两个项目间切换，SDK 接管旧 ACP 会话并保留切回能力", async () => {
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
    ).toEqual([]);
    expect(request).toHaveBeenCalledWith("session.get", {
      directory: first,
      sessionID: "acp-1",
    });
    expect(
      agentRuntime.protocol.acceptsSessionTools?.("codeagent", "acp"),
    ).toBe(false);
    expect(agentRuntime.protocol.historyRuntime?.("codeagent", "acp")).toBe(
      "sdk",
    );
    expect(
      agentRuntime.protocol.historyRuntime?.("native-opencode", "acp"),
    ).toBe("acp");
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
    expect(
      request.mock.calls.filter(([method]) => method === "session.get"),
    ).toHaveLength(1);
    expect(
      await sessions.openSession(first, { sessionId: "acp-1" }),
    ).toMatchObject({ sessionId: "acp-1" });
    expect(
      peers
        .flatMap((peer) => peer.received)
        .filter((message) => message.method === "session/load"),
    ).toMatchObject([{ params: { sessionId: "acp-1" } }]);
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

it("替换 SDK 会话前移除旧监听和审批，重复恢复不会留下额外租约", async () => {
  const { runtime, request, stop, subscribe, close } = start("sdk");
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const protocol = agentRuntime.protocol;
    const adapter = agents.resolve("codeagent")!;
    await protocol.prepare(adapter, "key", {});
    const old = await protocol.open("key", {
      onPermissionRequest: () =>
        Promise.resolve({ outcome: "cancelled" as const }),
    });
    await old.newSession("D:/test");
    const callback = subscribe.mock.calls[0]![2];
    await protocol.recover(old);
    await protocol.recover(old);
    expect(protocol.has(old)).toBe(false);
    expect(stop).toHaveBeenCalledOnce();
    const ask = vi.fn(() =>
      Promise.resolve({
        outcome: "selected" as const,
        optionId: "once",
      }),
    );
    const next = await protocol.openHistory!(
      "acp",
      adapter,
      "key",
      {},
      { onPermissionRequest: ask },
    );
    await next.loadSession("sdk-1", "D:/test");
    const event = {
      type: "permission.asked",
      properties: { sessionID: "sdk-1", id: "a", permission: "read" },
    };
    request.mockResolvedValueOnce(true);
    callback(event);
    subscribe.mock.calls[1]![2](event);
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "permission.reply",
        expect.objectContaining({ reply: "once" }),
      ),
    );
    expect(
      request.mock.calls.filter(([method]) => method === "permission.reply"),
    ).toHaveLength(1);
    await protocol.release(next);
    expect(stop).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.shutdown();
  }
  expect(close).toHaveBeenCalledOnce();
});

it("恢复替换会话不重发结果未知的自动审批，其他会话同名请求仍能回答", async () => {
  const { runtime, request } = start("sdk");
  const replies: string[] = [];
  const answer = vi.fn(() =>
    Promise.resolve({ outcome: "selected" as const, optionId: "once" }),
  );
  const original = request.getMockImplementation()!;
  let sessionID = "sdk-1";
  request.mockImplementation((method, params) => {
    if (method === "permission.list")
      return Promise.resolve([{ id: "r", sessionID, permission: "read" }]);
    if (method === "permission.reply") {
      replies.push(sessionID);
      return Promise.reject(new Error("SDK_UNKNOWN lost"));
    }
    return original(method, params);
  });
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const protocol = agentRuntime.protocol;
    const adapter = agents.resolve("codeagent")!;
    await protocol.prepare(adapter, "key", {});
    for (const id of ["sdk-1", "sdk-1", "sdk-2"]) {
      sessionID = id;
      const port = await protocol.open("key", { onPermissionRequest: answer });
      await port.loadSession(id, "D:/test");
      await protocol.recover(port);
    }
    expect(replies).toEqual(["sdk-1", "sdk-2"]);
    expect(answer).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.shutdown();
  }
});

it("定时任务预备 ACP 期间切换 SDK，释放旧通道后只通过 SDK 派发一次", async () => {
  const { runtime, request } = start("acp");
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  try {
    const { agents, project, agentRuntime } = await runtime.ready;
    const path = "D:/scheduled-switch";
    project.projects.registerProject(path);
    const peer = standardAcpPeer();
    peer.handlers.set("session/new", () => ({ sessionId: "wrong-acp" }));
    vi.spyOn(agents, "openTransport").mockResolvedValue(peer.client);
    const acp = vi.fn();
    const original = agentRuntime.protocol.openBackground!.bind(
      agentRuntime.protocol,
    );
    vi.spyOn(agentRuntime.protocol, "openBackground").mockImplementationOnce(
      async (...args) => {
        const port = await original(...args);
        acp();
        await gate;
        return port;
      },
    );
    const run = project.sessions
      .runBackgroundPrompt(
        {
          workspacePath: path,
          agentId: "codeagent",
          title: "日报",
          text: "今日进度",
        },
        () => Promise.resolve(),
      )
      .catch((e: unknown) => e);
    await vi.waitFor(() => expect(acp).toHaveBeenCalledOnce());
    const switched = project.sessions
      .switchAgent("codeagent", undefined, {
        runtimeId: "sdk",
        commit: () =>
          agents
            .executableConfiguration("codeagent", "sdk")!
            .runtime!.save("sdk"),
      })
      .catch((e: unknown) => e);
    await vi.waitFor(() =>
      expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("sdk"),
    );
    resume();
    expect(await switched).toBeUndefined();
    expect(await run).toBeUndefined();
    expect(
      peer.received.filter(
        (r) => r.method === "session/prompt" || r.method === "session/new",
      ),
    ).toHaveLength(0);
    expect(peer.client.isClosed).toBe(true);
    expect(
      request.mock.calls.filter(([method]) => method === "session.promptAsync"),
    ).toHaveLength(1);
  } finally {
    resume();
    await runtime.shutdown();
  }
});
