import { afterEach, expect, it, vi } from "vitest";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import type {
  CodeAgentSdkConnection,
  CodeAgentSdkHost,
} from "../../../src/plugins/host/service.ts";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";

afterEach(() => {
  localStorage.removeItem(desktopSettingsKey);
  vi.restoreAllMocks();
});

function connection() {
  return {
    version: "1.0",
    close: vi.fn(async () => {}),
    request: vi.fn<CodeAgentSdkConnection["request"]>().mockResolvedValue([]),
    subscribe: vi.fn<CodeAgentSdkConnection["subscribe"]>(),
  } satisfies CodeAgentSdkConnection;
}

function setup() {
  localStorage.setItem(
    desktopSettingsKey,
    JSON.stringify({
      activeAgentId: "codeagent",
      codeagentRuntime: "sdk",
      agentSettings: {
        codeagent: {
          executablePath: "acp-stable",
          sdkExecutablePath: "sdk-stable",
        },
      },
    }),
  );
  const open = vi
    .fn<CodeAgentSdkHost["open"]>()
    .mockImplementation(() => Promise.resolve(connection()));
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: async () => {} },
    undefined,
    (ctx) => {
      Object.assign(ctx.host, { codeagentSdk: { open } });
    },
  );
  return { open, runtime };
}

it("检测和显式切换才使用草稿，两行的输入均不触发预热或改变历史目录", async () => {
  const { runtime, open } = setup();
  try {
    const { agents, agentRuntime, acpConnection } = await runtime.ready;
    const { protocol } = agentRuntime;
    const adapter = agents.resolve()!;
    const key = agents.selectionKey({});
    const changed = vi.fn();
    const off = agents.subscribeLaunchConfiguration(changed);
    const sdk = () => agents.executableConfiguration(adapter.id, "sdk")!;
    const acp = agents.executableConfiguration(adapter.id, "acp")!;
    acp.setValue("acp-new");
    sdk().setValue("sdk-new");
    expect(agents.buildLaunch(adapter, {}, null).command).toEqual([
      "acp-stable",
      "acp",
    ]);
    const diagnosticAcp = vi
      .spyOn(acpConnection, "createTransport")
      .mockResolvedValueOnce(standardAcpPeer().client);
    await expect(agents.testConnection(adapter.id, {})).resolves.toMatchObject({
      ok: true,
    });
    expect(diagnosticAcp).toHaveBeenCalledWith(
      expect.objectContaining({ command: ["acp-new", "acp"], isolated: true }),
      "diagnostic",
    );
    await protocol.prepare(adapter, key, {});
    const background = await protocol.openBackground!(adapter, {}, {});
    await protocol.release(background);
    expect(open).toHaveBeenCalledExactlyOnceWith("sdk-stable", null);
    const diagnostic = connection();
    open.mockResolvedValueOnce(diagnostic);
    await expect(agentRuntime.probe(adapter, {}, "sdk")).resolves.toBe("1.0");
    expect(open).toHaveBeenLastCalledWith("sdk-new", null);
    expect(diagnostic.close).toHaveBeenCalledOnce();
    const implicit = await protocol.prepareSwitch(adapter, {});
    await protocol.abortSwitch(implicit);
    expect(open).toHaveBeenCalledTimes(2);
    const explicit = await protocol.prepareSwitch(
      adapter,
      {},
      undefined,
      "sdk",
    );
    expect(open).toHaveBeenNthCalledWith(3, "sdk-new", null);
    await protocol.commitSwitch(explicit, () => sdk().runtime!.save("sdk"));
    protocol.setSelection(key, adapter.id);
    expect(sdk().appliedValue).toBe("sdk-new");
    expect(agents.selectionKey({})).toBe(key);
    expect(changed).not.toHaveBeenCalled();
    acp.runtime!.save("acp");
    expect(agents.selectionKey({})).not.toBe(key);
    expect(changed).toHaveBeenCalledOnce();
    off();
  } finally {
    await runtime.shutdown();
  }
});

it("同路径重新应用从宿主获取新连接，旧连接在原会话全部释放后关闭", async () => {
  const { runtime, open } = setup();
  const original = connection();
  const diagnostic = connection();
  const replacement = connection();
  open
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(diagnostic)
    .mockResolvedValueOnce(replacement);
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const { protocol } = agentRuntime;
    const adapter = agents.resolve()!;
    const key = agents.selectionKey({});
    await protocol.prepare(adapter, key, {});
    const prior = await protocol.open(key);
    const priorBackground = await protocol.openBackground!(adapter, {}, {});
    await agentRuntime.probe(adapter, {}, "sdk");
    expect(diagnostic.close).toHaveBeenCalledOnce();
    expect(original.close).not.toHaveBeenCalled();
    const revision = await protocol.prepareSwitch(
      adapter,
      {},
      undefined,
      "sdk",
    );
    await protocol.commitSwitch(revision);
    protocol.setSelection(key, adapter.id);
    const current = await protocol.open(key);
    const background = await protocol.openBackground!(adapter, {}, {});
    await prior.listSessions("D:/before");
    await current.listSessions("D:/after");
    await background.listSessions("D:/background");
    expect(original.request).toHaveBeenCalledOnce();
    expect(replacement.request).toHaveBeenCalledTimes(2);
    expect(diagnostic.request).not.toHaveBeenCalled();
    expect(open.mock.calls).toEqual([
      ["sdk-stable", null],
      ["sdk-stable", null],
      ["sdk-stable", null],
    ]);
    await protocol.release(prior);
    expect(original.close).not.toHaveBeenCalled();
    await priorBackground.listSessions("D:/before");
    expect(original.request).toHaveBeenCalledTimes(2);
    await protocol.release(priorBackground);
    expect(original.close).toHaveBeenCalledOnce();
    await protocol.release(current);
    await protocol.release(background);
    expect(replacement.close).not.toHaveBeenCalled();
  } finally {
    await runtime.shutdown();
  }
  expect(original.close).toHaveBeenCalledOnce();
  expect(diagnostic.close).toHaveBeenCalledOnce();
  expect(replacement.close).toHaveBeenCalledOnce();
});

it("取消、失败或被取代的 SDK 切换不替换当前句柄，空闲候选及时关闭", async () => {
  const { runtime, open } = setup();
  const original = connection();
  const first = connection();
  const second = connection();
  open
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second)
    .mockRejectedValueOnce(new Error("服务重启中"));
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const { protocol } = agentRuntime;
    const adapter = agents.resolve()!;
    const key = agents.selectionKey({});
    const prepare = () => protocol.prepareSwitch(adapter, {}, undefined, "sdk");
    await protocol.prepare(adapter, key, {});
    const revision = await prepare();
    const newer = await prepare();
    await expect(protocol.commitSwitch(revision)).rejects.toThrow("已失效");
    await protocol.abortSwitch(revision);
    await protocol.abortSwitch(newer);
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
    await expect(prepare()).rejects.toThrow("服务重启中");
    const session = await protocol.open(key);
    await session.listSessions("D:/original");
    expect(original.request).toHaveBeenCalledOnce();
    expect(original.close).not.toHaveBeenCalled();
    await protocol.release(session);
  } finally {
    await runtime.shutdown();
  }
  expect(original.close).toHaveBeenCalledOnce();
  expect(first.close).toHaveBeenCalledOnce();
  expect(second.close).toHaveBeenCalledOnce();
});

it("多次热切换和切回旧路径只复用最新已提交连接，空闲的旧句柄不留到退出", async () => {
  const { runtime, open } = setup();
  const connections = Array.from({ length: 6 }, connection);
  for (const item of connections) open.mockResolvedValueOnce(item);
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const { protocol } = agentRuntime;
    const adapter = agents.resolve()!;
    const key = agents.selectionKey({});
    const sdk = () => agents.executableConfiguration(adapter.id, "sdk")!;
    for (const [index, item] of connections.entries()) {
      sdk().setValue(index % 2 === 0 ? "D:/first" : "D:/second");
      const rev = await protocol.prepareSwitch(adapter, {}, undefined, "sdk");
      await protocol.commitSwitch(rev, () => sdk().runtime!.save("sdk"));
      protocol.setSelection(key, adapter.id);
      await protocol.prepare(adapter, key, {});
      expect(open).toHaveBeenCalledTimes(index + 1);
      expect(item.close).not.toHaveBeenCalled();
      if (index) expect(connections[index - 1]!.close).toHaveBeenCalledOnce();
    }
  } finally {
    await runtime.shutdown();
  }
  for (const item of connections) expect(item.close).toHaveBeenCalledOnce();
});

it("提交与保存偏好之间到达的后台请求不能用旧路径替换新连接", async () => {
  const { runtime, open } = setup();
  const replacement = connection();
  open.mockResolvedValueOnce(connection()).mockResolvedValueOnce(replacement);
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const { protocol } = agentRuntime;
    const adapter = agents.resolve()!;
    const key = agents.selectionKey({});
    await protocol.prepare(adapter, key, {});
    const sdk = agents.executableConfiguration(adapter.id, "sdk")!;
    sdk.setValue("sdk-new");
    const rev = await protocol.prepareSwitch(adapter, {}, undefined, "sdk");
    const commit = protocol.commitSwitch(rev, () => sdk.runtime!.save("sdk"));
    await expect(protocol.openBackground!(adapter, {}, {})).rejects.toThrow(
      "已切换",
    );
    await commit;
    protocol.setSelection(key, adapter.id);
    const session = await protocol.openBackground!(adapter, {}, {});
    await session.listSessions("D:/new");
    expect(replacement.request).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledTimes(2);
    await protocol.release(session);
  } finally {
    await runtime.shutdown();
  }
});

it("同一个历史目录切换 SDK 路径，旧预热结果晚到不能替换已提交的连接", async () => {
  const { runtime, open } = setup();
  let finish!: (value: CodeAgentSdkConnection) => void;
  const old = connection();
  const next = connection();
  open.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  open.mockResolvedValueOnce(next);
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const { protocol } = agentRuntime;
    const adapter = agents.resolve()!;
    const key = agents.selectionKey({});
    const pending = protocol.prepare(adapter, key, {});
    const sdk = agents.executableConfiguration(adapter.id, "sdk")!;
    sdk.setValue("sdk-new");
    const rev = await protocol.prepareSwitch(adapter, {}, undefined, "sdk");
    await protocol.commitSwitch(rev, () => sdk.runtime!.save("sdk"));
    protocol.setSelection(key, adapter.id);
    finish(old);
    await expect(pending).rejects.toThrow("已切换");
    const session = await protocol.open(key);
    await session.listSessions("D:/workspace");
    expect(next.request).toHaveBeenCalledOnce();
    expect(old.request).not.toHaveBeenCalled();
    await protocol.release(session);
  } finally {
    finish(old);
    await runtime.shutdown();
  }
  expect(next.close).toHaveBeenCalledOnce();
  expect(old.close).toHaveBeenCalledOnce();
});
