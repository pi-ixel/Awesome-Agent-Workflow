import { afterEach, expect, it, vi } from "vitest";
import { createRuntime } from "../../../src/plugins/agentRuntime/core/registry.ts";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import type { CodeAgentSdkConnection } from "../../../src/plugins/host/service.ts";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";

afterEach(() => {
  localStorage.removeItem(desktopSettingsKey);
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
    if (method === "command.list" || method === "session.list")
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
  const runtime = createTestDesktopRuntime(
    {
      attachPreloading: () => () => {},
      close: async () => {},
    },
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

it("配置修改只影响下次启动，插件卸载后不能提交旧切换或走已注销入口", async () => {
  const { runtime, open } = start("acp");
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const adapter = agents.resolve("codeagent")!;
    agents.executableConfiguration(adapter.id)?.runtime?.save("sdk");
    expect(agentRuntime.protocol.selectedRuntime?.(adapter.id)).toBe("acp");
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
