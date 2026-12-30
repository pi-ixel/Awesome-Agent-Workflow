import { expect, it, vi } from "vitest";
import { createRuntime } from "../../../src/plugins/agentRuntime/core/registry.ts";
import {
  sessionDomains,
  type Capabilities,
  type RuntimeCatalog,
  type Declarations,
} from "../../../src/plugins/agentRuntime/service.ts";
import type { RuntimeResources } from "../../../src/plugins/agentRuntime/types.ts";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import { declarations as acp } from "../../../src/plugins/acpRuntime/sessions/operations.ts";
import { declarations as sdk } from "../../../src/plugins/codeagentSdk/sessions/operations.ts";
import { minimalOperations } from "../../helpers/limitedRuntime.ts";
import { createAgentSwitchProgress } from "../../../src/plugins/agents/ui/agentSwitchProgress.ts";

async function openFixture(declarations: Declarations) {
  const service = createRuntime();
  let emit!: (event: SessionEvent) => void;
  let refresh!: () => void;
  const stop = vi.fn();
  const catalogStop = vi.fn();
  const catalogState: RuntimeCatalog = {
    models: "pending",
    commands: "pending",
  };
  const raw = {
    catalogState,
    sessionId: "private-id",
    agentInfo: { agentCapabilities: { loadSession: true } },
    prompt: vi.fn(() => Promise.resolve({ stopReason: "end_turn" as const })),
    cancel: vi.fn(),
    setModel: vi.fn(async () => {}),
    loadSession: vi.fn(() => Promise.resolve({})),
    onEvent: vi.fn((receive: (event: SessionEvent) => void) => {
      emit = receive;
      return stop;
    }),
    onCatalogChanged: (receive: () => void) => {
      refresh = receive;
      return catalogStop;
    },
  };
  const release = vi.fn(() => Promise.resolve());
  const protocol = {
    prepare: async () => {},
    open: () => Promise.resolve(raw),
    release,
    has: () => true,
  } as unknown as RuntimeResources;
  const unregister = service.register({
    id: "third",
    isDefault: true,
    declarations,
    service: { protocol, shutdown: async () => {} },
  });
  await service.protocol.prepare(
    { id: "other" } as Parameters<RuntimeResources["prepare"]>[0],
    "a",
    {},
  );
  const port = await service.protocol.open("a");
  return {
    raw,
    release,
    port,
    api: sessionDomains(port),
    service,
    stop,
    catalogStop,
    unregister,
    emit: (event: SessionEvent) => emit(event),
    refresh: () => refresh(),
  };
}

it("投递前守卫和投递后回执按同一会话传递，不改变普通消息的调用形态", async () => {
  const f = await openFixture(acp);
  const beforeDispatch = vi.fn();
  const afterDispatch = vi.fn();
  const verifyDispatch = vi.fn(() => Promise.resolve());
  const binding = f.api.binding(false);
  await binding.prompt("问题", beforeDispatch, afterDispatch, verifyDispatch);
  await binding.promptBlocks([{ type: "text", text: "附件" }], beforeDispatch, afterDispatch, verifyDispatch);
  await binding.prompt("普通消息");
  expect(f.raw.prompt.mock.calls).toEqual([
    ["问题", { beforeDispatch, afterDispatch, verifyDispatch }],
    [[{ type: "text", text: "附件" }], { beforeDispatch, afterDispatch, verifyDispatch }],
    ["普通消息"],
  ]);
  expect(afterDispatch).not.toHaveBeenCalled();
  await f.service.protocol.release(f.port);
});

it.each([
  ["acp", acp],
  ["sdk", sdk],
  ["third", minimalOperations],
] as const)(
  "%s 不等待目录，只派发一次且不串会话，释放后无事件",
  async (_, definition) => {
    const f = await openFixture(definition);
    const received = vi.fn();
    const stop = f.api.conversation.subscribe(received);
    const off = f.api.conversation.subscribe(() => {});
    const result = f.api.binding(false).prompt("不应出现在诊断中");
    expect(f.raw.prompt).toHaveBeenCalledTimes(1);
    await result;
    expect(f.raw.onEvent).toHaveBeenCalledTimes(1);
    f.emit({
      type: "unknown_notification",
      method: "secret",
      params: { token: "sensitive" },
    });
    f.emit({ type: "turn_started", sessionId: "other" });
    expect(received).not.toHaveBeenCalled();
    f.emit({ type: "turn_started", sessionId: "private-id" });
    expect(received).toHaveBeenCalledOnce();
    expect(f.api.capabilities.snapshot()["conversation.send"].state).toBe(
      "unavailable",
    );
    expect(f.service.diagnostics()).toMatchObject([
      {
        sessions: 1,
        subscriptions: 1,
        dispatched: 1,
        unknownEvents: 1,
        running: 1,
      },
    ]);
    expect(JSON.stringify(f.service.diagnostics())).not.toMatch(
      /private-id|不应出现|secret|sensitive/,
    );
    f.api.conversation.cancel();
    expect(f.raw.cancel).toHaveBeenCalledOnce();
    await f.service.protocol.release(f.port);
    f.emit({
      type: "turn_ended",
      sessionId: "private-id",
      stopReason: "end_turn",
    });
    expect(received).toHaveBeenCalledOnce();
    stop();
    off();
    expect(f.stop).toHaveBeenCalledOnce();
    expect(f.service.diagnostics()).toMatchObject([
      { sessions: 0, subscriptions: 0, running: 0 },
    ]);
    await expect(f.api.conversation.send("重复")).rejects.toMatchObject({
      outcome: "not_sent",
    });
    expect(f.raw.prompt).toHaveBeenCalledTimes(1);
  },
);

it("第三个运行插件无恢复、模型和图片能力，拒绝时不能触碰底层", async () => {
  const f = await openFixture(minimalOperations);
  expect(f.api.session.canLoad).toBe(false);
  expect(() => f.api.session.load("a", "D:/x")).toThrow("不支持");
  expect(() => f.api.model.setModel("m")).toThrow("不支持");
  await expect(
    f.api.conversation.send([
      { type: "image", mimeType: "image/png", data: "AA==" },
    ]),
  ).rejects.toMatchObject({ outcome: "unsupported" });
  expect(f.raw.loadSession).not.toHaveBeenCalled();
  expect(f.raw.setModel).not.toHaveBeenCalled();
  expect(f.raw.prompt).not.toHaveBeenCalled();
  f.unregister();
  await expect(f.api.conversation.send("test")).rejects.toMatchObject({
    outcome: "not_sent",
  });
  expect(f.service.diagnostics()).toEqual([]);
});

it("模型清单未知、失败和就绪分别呈现，快照去重并在退出时销毁", async () => {
  const f = await openFixture(sdk);
  const snapshots: Capabilities[] = [];
  expect(f.api.capabilities.snapshot()["model.list"].state).toBe("unknown");
  f.api.capabilities.subscribe((value) => snapshots.push(value));
  f.raw.catalogState.models = "failed";
  f.refresh();
  f.refresh();
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]?.["model.list"].reason).toContain("失败");
  Object.assign(f.raw, {
    models: { availableModels: [], currentModelId: null },
  });
  f.raw.catalogState.models = "ready";
  f.refresh();
  expect(snapshots.at(-1)?.["model.list"].state).toBe("available");
  expect(snapshots.at(-1)?.["model.setModel"].state).toBe("unavailable");
  await f.service.shutdown();
  expect(f.catalogStop).toHaveBeenCalledOnce();
  expect(snapshots.at(-1)?.["conversation.send"].state).toBe("unavailable");
});

it("方式切换被运行中的工作流阻止，不会隐式停止工作或提交配置", async () => {
  const guard = {
    activeWork: () => Promise.resolve([{ id: "id", title: "work" }]),
    describe: () => "work",
    stopAll: vi.fn(),
  };
  const switchAgent = vi.fn();
  const progress = createAgentSwitchProgress(
    { switchAgent },
    { resolve: () => null, selectedId: "a" },
    () => guard,
  );
  const commit = vi.fn();
  await expect(
    progress.start("a", undefined, { runtimeId: "sdk", commit }),
  ).rejects.toThrow("请等待");
  expect(guard.stopAll).not.toHaveBeenCalled();
  expect(switchAgent).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

it.each([1, 2, 4])(
  "同一提供方直接派发和公共层配对，%i 路并发不增加异步等待",
  async (count) => {
    for (const [name, definition] of [
      ["ACP", acp],
      ["SDK", sdk],
    ] as const) {
      const sessions = await Promise.all(
        Array.from({ length: count }, () => openFixture(definition)),
      );
      try {
        let entered = 0;
        const provider: number[] = [];
        for (const session of sessions) {
          const send = session.raw.prompt.getMockImplementation()!;
          session.raw.prompt.mockImplementation(() => {
            provider.push(performance.now() - entered);
            return send();
          });
        }
        const run = async (direct: boolean) => {
          const start = performance.now();
          const promises = sessions.map(({ port, api }) => {
            entered = performance.now();
            return direct
              ? port.prompt("配对负载")
              : api.conversation.send("配对负载");
          });
          const elapsed = performance.now() - start;
          await Promise.all(promises);
          return elapsed;
        };
        await run(true);
        await run(false);
        const differences: number[] = [];
        const toProvider: number[] = [];
        for (let i = 0; i < 40; i++) {
          provider.length = 0;
          const first = await run(i % 2 === 0);
          const second = await run(i % 2 !== 0);
          differences.push(i % 2 === 0 ? second - first : first - second);
          expect(provider).toHaveLength(2 * count);
          toProvider.push(
            ...(i % 2 === 0 ? provider.slice(count) : provider.slice(0, count)),
          );
        }
        const paired = quantiles(differences);
        console.info(
          name,
          count,
          "路派发，毫秒",
          JSON.stringify({
            paired,
            toProvider: quantiles(toProvider),
          }),
        );
        expect(paired.p95).toBeLessThanOrEqual(2);
        for (const session of sessions)
          expect(session.raw.prompt).toHaveBeenCalledTimes(82);
      } finally {
        await Promise.all(sessions.map((f) => f.service.shutdown()));
      }
    }
  },
);

function quantiles(samples: number[]) {
  const count = samples.length;
  samples.sort((a, b) => a - b);
  return {
    count,
    p50: samples[Math.ceil(count * 0.5) - 1]!,
    p95: samples[Math.ceil(count * 0.95) - 1]!,
  };
}

it("同一会话并发关闭只释放一次，释放开始后不能再次投递", async () => {
  const f = await openFixture(acp);
  const running = f.service.protocol.release(f.port);
  const again = f.service.protocol.release(f.port);
  await expect(f.api.conversation.send("不能发出")).rejects.toMatchObject({
    outcome: "not_sent",
  });
  await Promise.all([running, again]);
  expect(f.service.protocol.has(f.port)).toBe(false);
  expect(f.raw.prompt).not.toHaveBeenCalled();
  expect(f.service.diagnostics()[0]?.sessions).toBe(0);
  expect(f.release).toHaveBeenCalledOnce();
  await f.service.shutdown();
});

it("会话证据区分空清单与未上报，换会话不复用旧结论", async () => {
  const f = await openFixture(acp);
  const snapshots: Capabilities[] = [];
  const off = f.api.capabilities.subscribe((value) => snapshots.push(value));
  expect(f.api.capabilities.snapshot()["tools.catalog"].state).toBe("unknown");
  f.emit({
    type: "agent_runtime",
    sessionId: f.raw.sessionId,
    runtime: { toolNames: [], toolInventoryKnown: true, skillNames: ["test"] },
  });
  expect(snapshots.at(-1)?.["tools.catalog"].state).toBe("available");
  expect(snapshots.at(-1)?.["skills.list"].state).toBe("available");
  expect((await f.api.tools.catalog()).names).toEqual([]);
  f.raw.sessionId = "next";
  expect(f.api.capabilities.snapshot()["skills.list"].state).toBe("unknown");
  await expect(f.api.skills.list()).rejects.toThrow("尚未上报");
  off();
});

it("清单读取失败不会被较早请求的迟到空清单覆盖", async () => {
  const f = await openFixture(sdk);
  let resolve!: (names: string[]) => void;
  const pending = new Promise<string[]>((done) => {
    resolve = done;
  });
  const tools = vi
    .fn(() => Promise.resolve<string[]>([]))
    .mockReturnValueOnce(pending)
    .mockRejectedValueOnce(new Error("failed"));
  Object.assign(f.raw, { runtimeCatalog: { scope: "workspace", tools } });
  const first = f.api.tools.catalog();
  await expect(f.api.tools.catalog()).rejects.toThrow("failed");
  resolve([]);
  await expect(first).rejects.toThrow("请求已切换");
  expect(f.api.capabilities.snapshot()["tools.catalog"].reason).toContain(
    "失败",
  );
  expect((await f.api.tools.catalog()).names).toEqual([]);
  expect(f.api.capabilities.snapshot()["tools.catalog"].state).toBe(
    "available",
  );
  Object.assign(f.raw, { acceptsSessionTools: false });
  expect(f.api.capabilities.snapshot()["tools.bind"].state).toBe("unsupported");
  Object.assign(f.raw, { acceptsSessionTools: true });
  expect(f.api.capabilities.snapshot()["tools.bind"].state).toBe("available");
});

it("已取得的扩展在换会话或释放后不能继续向旧连接派发", async () => {
  const f = await openFixture(sdk);
  const context = vi.fn(() => Promise.resolve({}));
  Object.assign(f.raw, {
    extensions: { context, capabilities: { context: true } },
  });
  const ext = f.api.extensions!;
  await ext.context.inspect();
  f.raw.sessionId = "next";
  await expect(ext.context.inspect()).rejects.toThrow("会话已切换");
  await f.service.protocol.release(f.port);
  await expect(ext.context.inspect()).rejects.toThrow("会话已释放");
  expect(context).toHaveBeenCalledOnce();
});

it.each(["pending", "failed"] as const)(
  "清单 %s 时，旧模型和旧命令不可用于修改，但普通发送不等清单",
  async (state) => {
    const f = await openFixture(sdk);
    const command = vi.fn(() => Promise.resolve({ stopReason: "end_turn" }));
    const summarize = vi.fn(() => Promise.resolve());
    Object.assign(f.raw, {
      extensions: {
        command,
        summarize,
        capabilities: { command: true, summarize: true },
      },
      models: {
        currentModelId: "previous",
        availableModels: [{ modelId: "previous" }],
      },
    });
    f.raw.catalogState.commands = state;
    f.raw.catalogState.models = state;
    expect(() => f.api.model.setModel("previous")).toThrow();
    const ext = f.api.extensions!;
    await expect(
      ext.conversation.command({ name: "previous" }),
    ).rejects.toMatchObject({ outcome: "not_sent" });
    const summary = { providerId: "test", modelId: "previous" };
    await expect(ext.context.summarize(summary)).rejects.toMatchObject({
      outcome: "not_sent",
    });
    expect(f.raw.setModel).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
    await f.api.conversation.send("普通文本");
    expect(f.raw.prompt).toHaveBeenCalledOnce();
    f.raw.catalogState.models = "ready";
    f.raw.catalogState.commands = "ready";
    Object.assign(f.raw, { canSummarize: true });
    await f.api.model.setModel("previous");
    await ext.conversation.command({ name: "previous" });
    await ext.context.summarize(summary);
    expect(f.raw.setModel).toHaveBeenCalledOnce();
    expect(command).toHaveBeenCalledOnce();
    expect(summarize).toHaveBeenCalledOnce();
    await f.service.protocol.release(f.port);
  },
);
