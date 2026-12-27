import { mergedReply, sdkMessagePage } from "../../helpers/sdkMessagePage.ts";
import { mutableProjectForeground } from "../../helpers/foreground.ts";
import {
  draftScopeKey,
  readDraft,
  writeDraft,
} from "../../../src/plugins/project/composer/draftStore.ts";
import { minimalOperations } from "../../helpers/limitedRuntime.ts";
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
    expect(agentRuntime.inlineEdit.capabilities({ adapter })).toMatchObject({
      available: false,
      runtimeId: "sdk",
      reason: "unverified",
      message: adapter.inlineEditRequirements?.sdk?.unverified,
    });
    expect(
      agentRuntime.inlineEdit.capabilities({
        adapter,
        runtimeId: "acp",
        model: "model",
        binding: "bound",
      }).reason,
    ).toBe("runtime");
    expect(open).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(acp).not.toHaveBeenCalled();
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
      expect(open).toHaveBeenCalledExactlyOnceWith(program);
      expect(close).toHaveBeenCalledOnce();
      expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("acp");
      expect(config().appliedValue).toBe("");
      await project.sessions.switchAgent("codeagent", undefined, {
        runtimeId: "sdk",
        commit: () => config().runtime!.save("sdk"),
      });
      expect(open).toHaveBeenNthCalledWith(2, program);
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

it("ACP 和 SDK 双向切换只恢复当前项目，其他项目在用户打开时加载", async () => {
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
    await select("sdk");
    expect(
      request.mock.calls
        .filter(([method]) => method === "session.get")
        .map(([, params]) => params.sessionID),
    ).toEqual(["acp-2"]);
    expect(
      request.mock.calls
        .filter(([method]) => method === "session.messages")
        .map(([, params]) => [params.directory, params.sessionID]),
    ).toEqual([[paths[1], "acp-2"]]);
    request.mockImplementationOnce((_method, params) =>
      Promise.resolve([{ id: "listed-sdk", directory: params.directory }]),
    );
    expect(open).toHaveBeenCalledWith("sdk-binary");
    expect(sessions.catalog.getState().agentKey).toBe(key);
    expect(sessions.runtimeDebugSnapshot()).toMatchObject([
      { sessionId: "acp-2" },
    ]);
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
    const beforeReopen = peers.flatMap((peer) => peer.received).length;
    await select("acp");
    expect(
      peers
        .flatMap((peer) => peer.received)
        .slice(beforeReopen)
        .filter((message) => message.method === "session/load")
        .map((message) => message.params?.sessionId),
    ).toEqual(["acp-1"]);
    expect(sessions.runtimeDebugSnapshot()).toMatchObject([
      { sessionId: "acp-1" },
    ]);
    expect(sessions.catalog.getState().agentKey).toBe(key);
    expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("acp");
    await Promise.all(paths.map((path) => sessions.preloadSessionList(path)));
    expect(list).toHaveBeenCalledTimes(2);
    expect(await create(first)).toMatchObject({ sessionId: "acp-3" });
    expect(
      request.mock.calls.filter(([method]) => method === "session.get"),
    ).toHaveLength(2);
    expect(
      await sessions.openSession(first, { sessionId: "acp-1" }),
    ).toMatchObject({ sessionId: "acp-1" });
    expect(
      peers
        .flatMap((peer) => peer.received)
        .slice(beforeReopen)
        .filter(
          (message) =>
            message.method === "session/load" &&
            (message.params as { sessionId: string }).sessionId === "acp-1",
        ),
    ).toHaveLength(1); // 候选租约直接成为前台会话，重复打开也不再加载。
    expect(
      Object.values(sessions.catalog.getState().sessionsByPath).flat(),
    ).toContainEqual(expect.objectContaining({ id: "listed-sdk" }));
    expect(
      await sessions.openSession(first, { sessionId: "sdk-1" }),
    ).toMatchObject({ sessionId: "sdk-1" });
    expect(agentRuntime.protocol.historyRuntime?.("codeagent", "sdk")).toBe(
      "acp",
    );
    expect(request).not.toHaveBeenCalledWith("session.get", {
      directory: first,
      sessionID: "sdk-1",
    });
    expect(
      peers
        .flatMap((peer) => peer.received)
        .filter((m) => m.method === "session/load"),
    ).toContainEqual(
      expect.objectContaining({
        params: expect.objectContaining({ sessionId: "sdk-1" }) as unknown,
      }),
    );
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
      declarations: minimalOperations,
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
    expect(await run).toBe("");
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

it.each([
  "身份错误",
  "目录错误",
  "会话不存在",
  "消息串线",
  "旧数组",
  "游标缺失",
])("切换前核验当前会话失败保留原连接和选择 · %s", async (fault) => {
  const { runtime, request } = start("acp");
  try {
    const { agents, project, agentRuntime } = await runtime.ready;
    const peer = standardAcpPeer();
    vi.spyOn(agents, "openTransport").mockImplementation(() =>
      Promise.resolve(peer.client),
    );
    const path = "D:/before-switch";
    const { sessions } = project;
    await sessions.openSession(path, { forceNew: true });
    const selection = agentRuntime.protocol.selection;
    const commit = vi.fn();
    const draft = draftScopeKey(
      path,
      "same-session",
      sessions.catalog.getState().agentKey!,
    );
    writeDraft(draft, "待发送");
    request.mockImplementation((method, params) => {
      if (fault === "会话不存在") return Promise.reject(new Error("404"));
      if (method === "session.get")
        return Promise.resolve({
          id: fault === "身份错误" ? "foreign-session" : params.sessionID,
          directory: fault === "目录错误" ? "D:/wrong" : path,
        });
      if (fault === "旧数组") return Promise.resolve([]);
      if (fault === "游标缺失") return Promise.resolve({ data: [] });
      return Promise.resolve(
        sdkMessagePage([
          {
            info: { id: "other", sessionID: "other-session", role: "user" },
            parts: [],
          },
        ]),
      );
    });
    await expect(
      sessions.switchAgent("codeagent", undefined, {
        runtimeId: "sdk",
        commit,
      }),
    ).rejects.toThrow(
      fault === "消息串线"
        ? /消息不属于当前会话/
        : fault === "旧数组" || fault === "游标缺失"
          ? /消息接口格式不兼容/
          : /当前会话/,
    );
    expect(commit).not.toHaveBeenCalled();
    expect(readDraft(draft)).toBe("待发送");
    expect(agentRuntime.protocol.selection).toBe(selection);
    expect(sessions.runtimeDebugSnapshot()).toMatchObject([
      { sessionId: "same-session", isAgentRunning: false },
    ]);
    expect(request.mock.calls.map(([m]) => m)).not.toContain("session.create");
  } finally {
    await runtime.shutdown();
  }
});

it("切换按当前项目范围续聊，不把旧缓存、待应用或历史目录授权给 SDK", async () => {
  const { runtime } = start("acp");
  try {
    const { agents, project } = await runtime.ready;
    const { sessions } = project;
    const path = "D:/original-directories";
    const peer = standardAcpPeer();
    vi.spyOn(agents, "openTransport").mockResolvedValue(peer.client);
    await sessions.openSession(path, { forceNew: true });
    const owner = sessions.catalog.getState().agentKey!;
    const { saveRelatedProjects } =
      await import("../../../src/plugins/project/sessions/relatedProjects.ts");
    const saved = {
      paths: ["D:/B"],
      pending: ["D:/pending"],
      historyPaths: ["D:/C"],
    };
    await saveRelatedProjects(path, owner, "same-session", saved);
    const commit = vi.fn();
    await sessions.switchAgent("codeagent", undefined, {
      runtimeId: "sdk",
      commit,
    });
    expect(commit).toHaveBeenCalledOnce();
    expect(mutableProjectForeground(project).session.getState()).toMatchObject({
      activeSessionId: "same-session",
      relatedProjects: { paths: [], historyPaths: ["D:/C", "D:/B"] },
    });
  } finally {
    await runtime.shutdown();
  }
});

it("没有会话目录缓存仍要求宿主支持完整项目范围，不能降级到单目录", async () => {
  const { runtime, request } = start("acp");
  try {
    const { agents, project } = await runtime.ready;
    const { sessions } = project;
    const path = project.projects.registerProject("D:/missing-session-scope", {
      name: "主目录",
      relatedPaths: ["D:/B"],
    });
    const peer = standardAcpPeer();
    vi.spyOn(agents, "openTransport").mockResolvedValue(peer.client);
    peer.handlers.set("initialize", () => ({
      protocolVersion: 1,
      agentInfo: { name: "fixture", version: "1" },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { additionalDirectories: {} },
      },
    }));
    expect(await sessions.openSession(path, { forceNew: true })).toMatchObject({
      sessionId: "same-session",
    });
    const { readRelatedProjects } =
      await import("../../../src/plugins/project/sessions/relatedProjects.ts");
    const owner = sessions.catalog.getState().agentKey!;
    expect(readRelatedProjects(path, owner, "same-session")?.paths).toEqual([
      "D:/B",
    ]);
    for (const key of Object.keys(localStorage))
      if (key.includes("session-projects/")) localStorage.removeItem(key);
    expect(readRelatedProjects(path, owner, "same-session")).toBeUndefined();
    const commit = vi.fn();
    await expect(
      sessions.switchAgent("codeagent", undefined, {
        runtimeId: "sdk",
        commit,
      }),
    ).rejects.toThrow("当前宿主无法核验关联的工作区目录");
    expect(commit).not.toHaveBeenCalled();
    expect(peer.client.isClosed).toBe(false);
    expect(request.mock.calls.some(([op]) => op === "session.create")).toBe(
      false,
    );
  } finally {
    await runtime.shutdown();
  }
});

it("SDK 切回 ACP 不支持恢复时不清空当前 SDK 会话", async () => {
  const { runtime, close } = start("sdk");
  try {
    const { agents, project, agentRuntime } = await runtime.ready;
    vi.spyOn(agents, "openTransport").mockImplementation(() => {
      const peer = standardAcpPeer();
      peer.handlers.set("initialize", () => ({
        protocolVersion: 1,
        agentInfo: { name: "no-load" },
        agentCapabilities: { loadSession: false },
      }));
      return Promise.resolve(peer.client);
    });
    const { sessions } = project;
    await sessions.openSession("D:/no-load", { forceNew: true });
    const commit = vi.fn();
    await expect(
      sessions.switchAgent("codeagent", undefined, {
        runtimeId: "acp",
        commit,
      }),
    ).rejects.toThrow("当前会话");
    expect(commit).not.toHaveBeenCalled();
    expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe("sdk");
    expect(sessions.runtimeDebugSnapshot()).toMatchObject([
      { sessionId: "sdk-1" },
    ]);
    expect(close).not.toHaveBeenCalled();
  } finally {
    await runtime.shutdown();
  }
});

it.each(["acp", "sdk"] as const)(
  "从 %s 切换时偏好写入失败，保留原连接与草稿，重试后仍打开同一 ID",
  async (source) => {
    const target = source === "sdk" ? "acp" : "sdk";
    const { runtime, request } = start(source);
    try {
      const { project, agents, agentRuntime } = await runtime.ready;
      const peers: ReturnType<typeof standardAcpPeer>[] = [];
      vi.spyOn(agents, "openTransport").mockImplementation(() => {
        const peer = standardAcpPeer();
        peers.push(peer);
        return Promise.resolve(peer.client);
      });
      const path = "D:/save-failure";
      project.projects.registerProject(path);
      const { sessions } = project;
      const sessionId = (await sessions.openSession(path, { forceNew: true }))
        ?.sessionId;
      expect(sessionId).toBeTruthy();
      const key = sessions.catalog.getState().agentKey!;
      const scope = draftScopeKey(path, sessionId!, key);
      expect(writeDraft(scope, "尚未发出")).toBe(true);
      const previous = agentRuntime.protocol.selection;
      const attempt = (commit: () => void) =>
        sessions.switchAgent("codeagent", undefined, {
          runtimeId: target,
          commit,
        });
      await expect(
        attempt(() => {
          throw new Error("保存失败");
        }),
      ).rejects.toThrow("保存失败");
      expect(agentRuntime.protocol.selection).toBe(previous);
      expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe(source);
      expect(sessions.runtimeDebugSnapshot()).toMatchObject([{ sessionId }]);
      expect(readDraft(scope)).toBe("尚未发出");
      const setting = agents.executableConfiguration(
        "codeagent",
        target,
      )!.runtime!;
      await attempt(() => setting.save(target));
      expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe(target);
      expect(sessions.runtimeDebugSnapshot()).toMatchObject([{ sessionId }]);
      expect(readDraft(scope)).toBe("尚未发出");
      const acp = peers.flatMap((p) => p.received.map((frame) => frame.method));
      expect(acp.filter((name) => name === "session/new")).toHaveLength(
        source === "acp" ? 1 : 0,
      );
      expect(
        request.mock.calls.filter(([method]) => method === "session.create"),
      ).toHaveLength(source === "sdk" ? 1 : 0);
      expect(acp).not.toContain("session/prompt");
      expect(request.mock.calls.map(([m]) => m)).not.toContain(
        "session.promptAsync",
      );
    } finally {
      await runtime.shutdown();
    }
  },
);

it.each([
  "早页串线",
  "游标循环",
  "订阅失败",
  "待审批",
  "待提问",
  "busy",
  "running",
  "requires_action",
  "retry",
])("#737 末页正确也要等当前会话完整可用再提交 · %s", async (fault) => {
  const { runtime, request, subscribe } = start("acp");
  try {
    const { project, agents, agentRuntime } = await runtime.ready;
    const peer = standardAcpPeer();
    vi.spyOn(agents, "openTransport").mockResolvedValue(peer.client);
    const path = "D:/restore";
    const { sessions } = project;
    const id = (await sessions.openSession(path, { forceNew: true }))!
      .sessionId!;
    const scope = draftScopeKey(
      path,
      id,
      sessions.catalog.getState().agentKey!,
    );
    writeDraft(scope, "不要丢失");
    const original = request.getMockImplementation()!;
    request.mockImplementation((method, params) => {
      if (method === "session.messages") {
        const last = mergedReply(id, "ans", "正文");
        if (!params.before)
          return Promise.resolve(sdkMessagePage([last], "ans"));
        if (fault === "游标循环")
          return Promise.resolve(sdkMessagePage([last], "ans", "ans"));
        const older = mergedReply(id, "prior", "之前");
        if (fault === "早页串线") older.parts[0]!.sessionID = "foreign";
        return Promise.resolve(sdkMessagePage([older], null, "prior"));
      }
      if (
        (fault === "待审批" && method === "permission.list") ||
        (fault === "待提问" && method === "question.list")
      )
        return Promise.resolve([{ sessionID: id, id: "ask" }]);
      if (
        ["busy", "running", "requires_action", "retry"].includes(fault) &&
        method === "session.status"
      )
        return Promise.resolve({ [id]: { type: fault } });
      return original(method, params);
    });
    if (fault === "订阅失败")
      subscribe.mockRejectedValueOnce(new Error("订阅失败"));
    const selection = agentRuntime.protocol.selection;
    const commit = vi.fn();
    const progress = vi.fn();
    await expect(
      sessions.switchAgent("codeagent", progress, {
        runtimeId: "sdk",
        commit,
      }),
    ).rejects.toThrow("当前会话");
    expect(progress).toHaveBeenCalledWith({
      type: "stage",
      stage: "history",
      localContext: "ACP → SDK · 项目 restore（单目录） · 会话 …-session",
    });
    expect(commit).not.toHaveBeenCalled();
    expect(agentRuntime.protocol.selection).toBe(selection);
    expect(peer.client.isClosed).toBe(false);
    expect(readDraft(scope)).toBe("不要丢失");
    expect(mutableProjectForeground(project).session.getState()).toMatchObject({
      activeSessionId: id,
      operationsBlocked: false,
      isConnecting: false,
    });
    expect(request.mock.calls.map(([m]) => m)).not.toContainEqual(
      expect.stringMatching(/reply|reject|abort|promptAsync|create/),
    );
  } finally {
    await runtime.shutdown();
  }
});

it.each([
  "技能引用仅存在于本地",
  "消息编号和正文表示不同",
  "工具和回复条数不同",
])(
  "同一会话以目标端回放为准，双向切换保留草稿且不重发 · %s",
  async (difference) => {
    const { runtime, request } = start("acp");
    const path = "D:/round-trip";
    let empty = true;
    const id = "same-session";
    const question = "/remember 记住这个编号 ABC";
    const answer = "编号已记录 ABC";
    const sdkAnswer =
      difference === "消息编号和正文表示不同" ? "编号已记录 **ABC**" : answer;
    const withTools = difference === "工具和回复条数不同";
    const original = request.getMockImplementation()!;
    request.mockImplementation((method, params) => {
      if (method === "session.messages" && empty)
        return Promise.resolve(sdkMessagePage());
      if (method === "session.messages")
        return Promise.resolve(
          sdkMessagePage([
            {
              info: { id: "usr", sessionID: id, role: "user" },
              parts: [{ id: "p1", type: "text", text: question }],
            },
            mergedReply(id, "ans", sdkAnswer),
          ]),
        );
      return original(method, params);
    });
    try {
      const { project, agents, agentRuntime } = await runtime.ready;
      const { sessions } = project;
      const sent = vi.fn();
      vi.spyOn(agents, "openTransport").mockImplementation(() => {
        const peer = standardAcpPeer();
        const emit = (text: string, sessionUpdate = "agent_message_chunk") =>
          peer.update({ sessionUpdate, content: { type: "text", text } }, id);
        peer.handlers.set("session/prompt", () => {
          sent();
          if (withTools)
            peer.update(
              {
                sessionUpdate: "tool_call",
                toolCallId: "t",
                title: "读取",
                status: "completed",
                rawInput: { path: "a" },
                rawOutput: "ok",
              },
              id,
            );
          emit(answer);
          return { stopReason: "end_turn" };
        });
        peer.handlers.set("session/load", () => {
          if (empty) return {};
          peer.update(
            {
              sessionUpdate: "user_message_chunk",
              messageId: "acp-user",
              content: { type: "text", text: question },
            },
            id,
          );
          emit(answer.slice(0, 3));
          emit(answer.slice(3));
          return {};
        });
        return Promise.resolve(peer.client);
      });
      project.projects.registerProject(path);
      await sessions.openSession(path, { forceNew: true });
      const view = () => mutableProjectForeground(project).session.getState();
      const draft = draftScopeKey(
        path,
        id,
        sessions.catalog.getState().agentKey!,
      );
      const skillReferences =
        difference === "技能引用仅存在于本地"
          ? [{ command: "remember", name: "remember", offset: 0 }]
          : undefined;
      expect(view().sendPrompt(question, [], { skillReferences })).toBe(true);
      const hasReply = (reply = answer) =>
        view().items.some(
          (item) => item.kind === "assistant" && item.text === reply,
        );
      await vi.waitFor(() =>
        expect(!view().isAgentRunning && hasReply()).toBe(true),
      );
      if (withTools)
        expect(view().items.some((item) => item.kind === "tool")).toBe(true);
      if (skillReferences)
        expect(view().items[0]).toMatchObject({ skillReferences });
      expect(writeDraft(draft, "未发送草稿")).toBe(true);
      for (const mode of ["sdk", "acp"] as const) {
        const setting = agents.executableConfiguration(
          "codeagent",
          mode,
        )!.runtime!;
        const commit = vi.fn(() => setting.save(mode));
        const select = () =>
          sessions.switchAgent("codeagent", undefined, {
            runtimeId: mode,
            commit,
          });
        empty = true;
        await expect(select()).rejects.toThrow("原会话有消息");
        expect(commit).not.toHaveBeenCalled();
        expect(hasReply(mode === "sdk" ? answer : sdkAnswer)).toBe(true);
        expect(readDraft(draft)).toBe("未发送草稿");
        empty = false;
        await select();
        expect(commit).toHaveBeenCalledOnce();
        expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe(mode);
        expect(view().activeSessionId).toBe(id);
        expect(readDraft(draft)).toBe("未发送草稿");
        expect(hasReply(mode === "sdk" ? sdkAnswer : answer)).toBe(true);
      }
      expect(sent).toHaveBeenCalledOnce();
      expect(request.mock.calls.map(([m]) => m)).not.toContain(
        "session.promptAsync",
      );
    } finally {
      await runtime.shutdown();
    }
  },
);

it("SDK 已选中时 MCP 扩展不能启动旁路 ACP 连接", async () => {
  const { runtime } = start("sdk");
  try {
    const { agents } = await runtime.ready;
    const transport = vi.spyOn(agents, "openTransport");
    const run = vi.fn(() => Promise.resolve("forbidden"));
    await expect(agents.runMcpExtension("codeagent", {}, run)).rejects.toThrow(
      "未启动其他连接",
    );
    expect(transport).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  } finally {
    await runtime.shutdown();
  }
});
