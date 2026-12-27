import { afterEach, expect, it, vi } from "vitest";
import { declarations } from "../../../src/plugins/acpRuntime/sessions/operations.ts";
import { antigravityAgentAdapter } from "../../../src/plugins/agents/enhancements/antigravity/adapter.ts";
import { codeAgentAdapter } from "../../../src/plugins/agents/enhancements/codeagent/adapter.ts";
import { codexAgentAdapter } from "../../../src/plugins/agents/enhancements/codex/adapter.ts";
import { chrysAgentAdapter } from "../../../src/plugins/agents/enhancements/icode/adapter.ts";
import { createRuntime } from "../../../src/plugins/agentRuntime/core/registry.ts";
import type {
  InlineChannel,
  InlineProvider,
  InlineQualification,
} from "../../../src/plugins/agentRuntime/service.ts";
import type { RuntimeResources } from "../../../src/plugins/agentRuntime/types.ts";

const documentRef = {
  key: "tree/file",
  path: "A.java",
  version: 7,
  current: () => true,
};
const target = {
  adapter: codeAgentAdapter,
  binding: "tree-account-v1",
  runtimeId: "acp",
  model: "model",
};
const source = { start: 3, before: "a\n ", text: "b\n", after: "c" };
function fakeRuntime(inlineEdit?: InlineProvider, runtimeId = "acp") {
  const runtime = createRuntime();
  const openBackground = vi.fn();
  const unregister = runtime.register({
    id: runtimeId,
    isDefault: true,
    declarations,
    inlineEdit,
    service: {
      protocol: { openBackground, close: async () => {} } as unknown as RuntimeResources,
      shutdown: async () => {},
    },
  });
  return { runtime, unregister, openBackground, port: runtime.inlineEdit };
}

// 合成端口只验证运行时的失败关闭和生命周期，不作为任何真实渠道的资格证据。
function fixture() {
  const proof: InlineQualification = {
    revision: "v1",
    tools: "disabled",
    mcp: "disabled",
    writes: "denied",
    context: "ephemeral",
    output: "verbatim",
    cancellation: "isolated-connection",
    background: "reserved",
    prewarm: "connection-only",
    efforts: ["low"],
  };
  const request = vi.fn<InlineChannel["request"]>().mockResolvedValue("  x\n");
  const dispose = vi.fn(async () => {});
  const prepare = vi
    .fn<InlineProvider["prepare"]>()
    .mockResolvedValue({ request, dispose });
  const qualify = vi.fn<InlineProvider["qualify"]>().mockReturnValue(proof);
  const control = new AbortController();
  return {
    ...fakeRuntime({ prepare, qualify }),
    proof,
    qualify,
    control,
    request,
    dispose,
    prepare,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  [codeAgentAdapter, "acp", true],
  [codeAgentAdapter, "sdk", false],
  [chrysAgentAdapter, "acp", false],
  [codexAgentAdapter, "acp", true],
] as const)(
  "普通通道元数据不能证明行内资格 %#",
  async (adapter, runtimeId, requiresIsolatedConnection) => {
    const { port, openBackground } = fakeRuntime(undefined, runtimeId);
    const selected = { ...target, adapter, runtimeId };
    const status = port.capabilities({ adapter });
    expect(status).toMatchObject({
      agentId: adapter.id,
      runtimeId,
      available: false,
      requiresIsolatedConnection,
      reason: "unverified",
      message: adapter.inlineEditRequirements?.[runtimeId]?.unverified,
    });
    expect(port.capabilities(selected)).toEqual(status);
    await expect(
      port.prepare(selected, documentRef, new AbortController().signal),
    ).rejects.toMatchObject({ reason: "unqualified" });
    expect(openBackground).not.toHaveBeenCalled();
  },
);

it("查能力不触发启动，未声明行内限制的 Agent 不继承其他通道的证明", () => {
  const { port, qualify, prepare, openBackground, unregister } = fixture();
  expect(port.capabilities({ adapter: codeAgentAdapter }).reason).toBe(
    "target",
  );
  for (const adapter of [
    antigravityAgentAdapter,
    { ...codeAgentAdapter, id: "custom", inlineEditRequirements: undefined },
  ]) {
    expect(port.capabilities({ ...target, adapter }).reason).toBe("unsupported");
  }
  expect(qualify).not.toHaveBeenCalled();
  const status = port.capabilities({ ...target, adapter: codexAgentAdapter });
  expect(status).toMatchObject({ available: true, efforts: ["low"] });
  expect(port.capabilities({ ...target, effort: "low" }).reason).toBe("effort");
  unregister();
  expect(port.capabilities(target).reason).toBe("runtime");
  expect(prepare).not.toHaveBeenCalled();
  expect(openBackground).not.toHaveBeenCalled();
});

it("未知权限、运行方式不匹配及超时杀共享连接均拒绝预热", async () => {
  const { prepare, port, qualify, proof, control } = fixture();
  expect(port.capabilities(target).efforts).toEqual([]);
  for (const selected of [
    { ...target, effort: "low" },
    { ...target, runtimeId: "sdk" },
  ]) {
    await expect(
      port.prepare(selected, documentRef, control.signal),
    ).rejects.toMatchObject({ reason: "unqualified" });
  }
  for (const missing of [
    "writes",
    "tools",
    "mcp",
    "context",
    "cancellation",
    "output",
    "background",
    "prewarm",
  ]) {
    qualify.mockReturnValue({ ...proof, [missing]: undefined });
    expect(port.capabilities(target).available).toBe(false);
  }
  qualify.mockReturnValue({ ...proof, cancellation: "request-only" });
  await expect(
    port.prepare(target, documentRef, control.signal),
  ).rejects.toMatchObject({ reason: "unqualified" });
  qualify.mockImplementation(() => {
    throw new Error("private");
  });
  expect(port.capabilities(target).message).not.toContain("private");
  await expect(
    port.prepare(target, documentRef, control.signal),
  ).rejects.toMatchObject({ reason: "unqualified" });
  expect(prepare).not.toHaveBeenCalled();
});

it("完整传递超过旧参考值的选区、上下文和替换内容", async () => {
  const { port, request, control } = fixture();
  const job = await port.prepare(target, documentRef, control.signal);
  const text = "界".repeat(32_769);
  const before = "a".repeat(131_073);
  const selection = { ...source, start: before.length, before, text };
  const replacement = text + "  \n";
  request.mockResolvedValueOnce(replacement);
  await expect(job.generate(selection, "改写")).resolves.toBe(replacement);
  expect(request.mock.calls[0]?.[0]).toMatchObject(selection);
  await job.dispose();
});

it("预热不传源码，调整固定原选区，保留缩进和空替换，释放幂等", async () => {
  const { port, prepare, request, control, dispose, qualify } = fixture();
  const extended = { ...target, text: "不可预热" };
  port.capabilities(extended);
  const job = await port.prepare(extended, documentRef, control.signal);
  const identity = {
    runtimeId: target.runtimeId,
    agentId: target.adapter.id,
    binding: target.binding,
    model: target.model,
    effort: undefined,
  };
  for (const [input] of [...prepare.mock.calls, ...qualify.mock.calls])
    expect(input).toStrictEqual(identity);
  expect(request).not.toHaveBeenCalled();
  for (const text of ["", " \n"]) {
    await expect(
      job.generate({ ...source, text }, "改写"),
    ).rejects.toMatchObject({ reason: "invalid" });
  }
  await expect(job.refine("先调整")).rejects.toMatchObject({
    reason: "invalid",
  });
  const mutable = { ...source };
  await expect(job.generate(mutable, "改写")).resolves.toBe("  x\n");
  mutable.text = "已变化";
  request.mockResolvedValueOnce("");
  await expect(job.refine("删除")).resolves.toBe("");
  const sent = request.mock.calls.map(([payload]) => payload);
  expect(sent[1]).toMatchObject({
    ...source,
    kind: "refine",
    version: 7,
    path: "A.java",
  });
  expect(sent[1]?.id).not.toBe(sent[0]?.id);
  job.cancel();
  await job.dispose();
  expect(dispose).toHaveBeenCalledOnce();
});

it("生成完成后闲置会释放临时会话，不保留原选区供下一次调用", async () => {
  vi.useFakeTimers();
  const { port, dispose, control, request } = fixture();
  const job = await port.prepare(target, documentRef, control.signal);
  await job.generate(source, "改写");
  await vi.advanceTimersByTimeAsync(30_000);
  await expect(job.refine("调整")).rejects.toMatchObject({ reason: "timeout" });
  expect(dispose).toHaveBeenCalledOnce();
  const next = await port.prepare(target, documentRef, control.signal);
  await expect(next.refine("调整")).rejects.toMatchObject({ reason: "invalid" });
  expect(request).toHaveBeenCalledOnce();
  await next.dispose();
});

it("撤权、文档移动、版本失效和核验异常均阻止派发", async () => {
  const { port, control, request } = fixture();
  for (const mutation of [
    { path: "B.java" },
    { key: "tree/other" },
    { version: 8 },
    { current: () => false },
    {
      current: () => {
        throw new Error("private");
      },
    },
  ]) {
    const doc = { ...documentRef };
    const job = await port.prepare(target, doc, control.signal);
    const pending = job.generate(source, "改写");
    Object.assign(doc, mutation);
    await expect(pending).rejects.toMatchObject({ reason: "stale" });
    await job.dispose();
  }
  expect(request).not.toHaveBeenCalled();
});

it("取消后迟到的预热只回收，不派发也不调用普通会话", async () => {
  const { port, prepare, request, control, dispose, openBackground, runtime } =
    fixture();
  let resolve!: (channel: InlineChannel) => void;
  prepare.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const opening = port.prepare(target, documentRef, control.signal);
  await Promise.resolve();
  control.abort();
  await expect(opening).rejects.toMatchObject({ reason: "cancelled" });
  expect(prepare.mock.calls[0]?.[2].aborted).toBe(true);
  resolve({ request, dispose });
  await runtime.shutdown();
  expect(dispose).toHaveBeenCalledOnce();
  expect(openBackground).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it.each(["close", "shutdown"] as const)("悬挂预热不阻塞普通会话 %s", async (action) => {
  const { port, prepare, runtime, control } = fixture();
  prepare.mockReturnValueOnce(new Promise(() => {}));
  const opening = port.prepare(target, documentRef, control.signal);
  await Promise.resolve();
  expect(prepare).toHaveBeenCalledOnce();
  const cancelled = expect(opening).rejects.toMatchObject({ reason: "cancelled" });
  if (action === "close") await runtime.protocol.close();
  else await runtime.shutdown();
  await cancelled;
});

it.each(["hang", "reject"])("行内销毁异常不阻塞普通退出 %s", async (mode) => {
  const { port, dispose, runtime, control } = fixture();
  await port.prepare(target, documentRef, control.signal);
  if (mode === "hang") dispose.mockReturnValueOnce(new Promise(() => {}));
  else dispose.mockRejectedValueOnce(new Error("fixture"));
  await runtime.shutdown();
  expect(dispose).toHaveBeenCalledOnce();
});

it.each([
  "timeout",
  "idle",
  "stale",
  "unregister",
  "cancel",
  "shutdown",
] as const)("失效只取消专用请求并释放一次 %s", async (scenario) => {
  vi.useFakeTimers();
  const { port, runtime, request, dispose, control, unregister } = fixture();
  let valid = true;
  const job = await port.prepare(
    target,
    { ...documentRef, current: () => valid },
    control.signal,
  );
  let finish!: (value: string) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  if (scenario === "idle") vi.advanceTimersByTime(30_000);
  const pending = job.generate(source, "改写");
  await Promise.resolve();
  if (scenario === "timeout") vi.advanceTimersByTime(30_000);
  if (scenario === "stale") valid = false;
  if (scenario === "cancel") job.cancel();
  if (scenario === "shutdown") void runtime.shutdown();
  if (scenario === "unregister") unregister();
  finish?.("过期");
  await expect(pending).rejects.toMatchObject({
    reason:
      scenario === "stale"
        ? "stale"
        : ["timeout", "idle"].includes(scenario)
          ? "timeout"
          : "cancelled",
  });
  await job.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  if (scenario !== "idle")
    expect(request.mock.calls[0]?.[1].aborted).toBe(true);
});

it("重新校验资格和文档版本，缺失结果不能当成删除", async () => {
  const { port, qualify, proof, request, control, dispose } = fixture();
  const job = await port.prepare(target, documentRef, control.signal);
  qualify.mockReturnValue({ ...proof, revision: "v2" });
  await expect(job.generate(source, "改写")).rejects.toMatchObject({
    reason: "stale",
  });
  expect(request).not.toHaveBeenCalled();
  await job.dispose();
  const next = await port.prepare(target, documentRef, control.signal);
  request.mockResolvedValueOnce(undefined);
  await expect(next.generate(source, "改写")).rejects.toMatchObject({
    reason: "empty-response",
  });
  await next.dispose();
  expect(dispose).toHaveBeenCalledTimes(2);
});

it("同文件互斥，跨文件最多两个，运行时可回收全部", async () => {
  const { port, control, runtime, prepare } = fixture();
  const open = (key: string) =>
    port.prepare(target, { ...documentRef, key }, control.signal);
  await open("a");
  await expect(open("a")).rejects.toMatchObject({ reason: "busy" });
  await open("b");
  await expect(open("c")).rejects.toMatchObject({ reason: "busy" });
  expect(prepare).toHaveBeenCalledTimes(2);
  await runtime.shutdown();
});
