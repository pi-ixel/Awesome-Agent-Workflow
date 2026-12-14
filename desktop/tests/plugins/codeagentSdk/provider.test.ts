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

it("同路径探测只关闭诊断句柄，重新应用仍复用原服务并保留既有会话", async () => {
  const { runtime, open } = setup();
  const original = connection();
  const diagnostic = connection();
  open.mockResolvedValueOnce(original).mockResolvedValueOnce(diagnostic);
  try {
    const { agents, agentRuntime } = await runtime.ready;
    const { protocol } = agentRuntime;
    const adapter = agents.resolve()!;
    const key = agents.selectionKey({});
    await protocol.prepare(adapter, key, {});
    const prior = await protocol.open(key);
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
    await prior.listSessions("D:/before");
    await current.listSessions("D:/after");
    expect(original.request).toHaveBeenCalledTimes(2);
    expect(diagnostic.request).not.toHaveBeenCalled();
    expect(open.mock.calls).toEqual([
      ["sdk-stable", null],
      ["sdk-stable", null],
    ]);
    await protocol.release(prior);
    await protocol.release(current);
  } finally {
    await runtime.shutdown();
  }
  expect(original.close).toHaveBeenCalledOnce();
  expect(diagnostic.close).toHaveBeenCalledOnce();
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
