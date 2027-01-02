import { Channel } from "@tauri-apps/api/core";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Context } from "cordis";
import { afterEach, expect, it, vi } from "vitest";
import * as hostPlugin from "../../../src/plugins/host/index.ts";
import { openTransport } from "../../../src/plugins/codeagentSdk/sessions/transport.ts";
import { asRecord } from "../../../src/shared/valueGuards.ts";

const contexts: Context[] = [];
afterEach(async () => {
  await Promise.all(contexts.splice(0).map((ctx) => ctx.fiber.dispose()));
  clearMocks();
  vi.unstubAllGlobals();
});

async function setup(
  open: () => unknown = () => ({ handle: "id", version: "1.0.0" }),
) {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", {});
  const invoke = vi.fn<(command: string, args: unknown) => unknown>(
    (command) => {
      if (command === "codeagent_sdk_open") return open();
      if (command === "codeagent_sdk_request") return null;
    },
  );
  mockIPC((cmd, args) => invoke(cmd, args));
  const ctx = new Context();
  contexts.push(ctx);
  const fiber = await ctx.plugin(hostPlugin);
  const sdk = ctx.host.codeagentSdk;
  if (!sdk) throw new Error("原生宿主未装配 SDK");
  return { fiber, sdk, invoke, host: ctx.host };
}

it("原生宿主只公开版本和受限操作，Rust 错误原样交给会话适配器", async () => {
  const { fiber, sdk, invoke } = await setup(() => ({
    handle: "id",
    version: "1.0.0",
    token: "unexpected",
    baseUrl: "unexpected",
    launchArgs: ["unexpected"],
  }));
  const link = await sdk.open("D:/agent.exe");
  expect(invoke).toHaveBeenCalledWith("codeagent_sdk_open", {
    binaryPath: "D:/agent.exe",
  });
  expect(link.version).toBe("1.0.0");
  expect(Object.keys(link).sort()).toEqual([
    "close",
    "leaseForSwitch",
    "plugins",
    "request",
    "subscribe",
    "version",
  ]);
  expect(link).not.toHaveProperty("handle");
  const params = {
    directory: "D:/test",
    sessionID: "s",
    parts: [{ type: "text", text: "内容" }],
  };
  await expect(link.request("session.promptAsync", params)).resolves.toBeNull();
  expect(invoke).toHaveBeenCalledWith("codeagent_sdk_request", {
    handle: "id",
    method: "session.promptAsync",
    params,
  });
  for (const prefix of [
    "SDK_REJECTED",
    "SDK_UNKNOWN",
    "SDK_UNSUPPORTED",
    "SDK_NOT_SENT",
  ]) {
    const cause = prefix + " 失败";
    invoke.mockRejectedValueOnce(cause);
    await expect(link.request("session.promptAsync", params)).rejects.toBe(
      cause,
    );
  }
  await Promise.all([link.close(), link.close()]);
  await expect(link.request("session.status", {})).rejects.toThrow(
    "SDK_NOT_SENT",
  );
  await fiber.dispose();
  expect(
    invoke.mock.calls.filter(([cmd]) => cmd === "codeagent_sdk_close"),
  ).toEqual([["codeagent_sdk_close", { handle: "id" }]]);
});

it("按工作区安装独立 Tauri 通道，退订或宿主卸载后丢弃已排队事件", async () => {
  const { fiber, sdk, invoke } = await setup();
  const link = await sdk.open("agent");
  const receive = vi.fn();
  const stop = await link.subscribe("/p", "w", receive);
  const args = asRecord(invoke.mock.calls.at(-1)?.[1]);
  const channel = args?.channel;
  if (!(channel instanceof Channel)) throw new Error("缺少 Tauri Channel");
  expect(invoke).toHaveBeenLastCalledWith("codeagent_sdk_subscribe", {
    handle: "id",
    subscription: expect.any(String) as unknown,
    directory: "/p",
    workspace: "w",
    channel,
  });
  const queued: (event: unknown) => void = channel.onmessage;
  queued(null);
  queued({ type: 1 });
  queued({ type: "session.idle" });
  await Promise.all([stop(), stop()]);
  queued({ type: "session.error" });
  expect(receive.mock.calls).toEqual([[{ type: "session.idle" }]]);
  expect(invoke).toHaveBeenLastCalledWith("codeagent_sdk_unsubscribe", {
    handle: "id",
    subscription: args?.subscription,
  });
  await link.subscribe("/p", "w", receive);
  const late = asRecord(invoke.mock.calls.at(-1)?.[1])?.channel;
  if (!(late instanceof Channel)) throw new Error("缺少 Tauri Channel");
  const delayed: (event: unknown) => void = late.onmessage;
  await fiber.dispose();
  delayed({ type: "session.error" });
  expect(receive).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenLastCalledWith("codeagent_sdk_close", {
    handle: "id",
  });
});

it("卸载与打开交错，迟到的原生句柄依旧回收", async () => {
  let respond!: () => void;
  const pending = new Promise((resolve) => {
    respond = () => resolve({ handle: "late", version: "1" });
  });
  const { fiber, sdk, invoke } = await setup(() => pending);
  const opening = expect(sdk.open("agent")).rejects.toThrow("卸载");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  const disposal = fiber.dispose();
  respond();
  await Promise.all([disposal, opening]);
  expect(invoke).toHaveBeenLastCalledWith("codeagent_sdk_close", {
    handle: "late",
  });
});

it("原生打开结果缺少版本时立即归还已申请的句柄", async () => {
  const { sdk, invoke } = await setup(() => ({ handle: "bad" }));
  await expect(sdk.open("agent")).rejects.toThrow("SDK_NOT_SENT");
  expect(invoke).toHaveBeenLastCalledWith("codeagent_sdk_close", {
    handle: "bad",
  });
});

it("共用同一原生订阅，断线自动摘除后只向新通道分发后续事件", async () => {
  const { host, invoke } = await setup();
  const link = await openTransport(host, "agent");
  const listener = vi.fn();
  const [leaveA, leaveB] = await Promise.all([
    link.subscribe("/p", listener),
    link.subscribe("/p", listener),
  ]);
  const previous = asRecord(invoke.mock.calls.at(-1)?.[1]);
  const old = previous?.channel;
  if (!(old instanceof Channel)) throw new Error("缺少原生订阅");
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
    "codeagent_sdk_open",
    "codeagent_sdk_subscribe",
  ]);
  const queued: (event: unknown) => void = old.onmessage;
  queued({ type: "transport.disconnected" });
  expect(listener).toHaveBeenCalledTimes(2);
  await link.subscribe("/p", listener);
  const next = asRecord(invoke.mock.calls.at(-1)?.[1]);
  const current = next?.channel;
  if (!(current instanceof Channel)) throw new Error("缺少重连订阅");
  expect(next?.subscription).not.toBe(previous?.subscription);
  leaveA();
  leaveB();
  queued({ type: "session.idle" });
  current.onmessage({ type: "session.status" });
  expect(listener).toHaveBeenCalledTimes(3);
  expect(listener).toHaveBeenLastCalledWith({ type: "session.status" });
  await link.close();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
    "codeagent_sdk_open",
    "codeagent_sdk_subscribe",
    "codeagent_sdk_unsubscribe",
    "codeagent_sdk_subscribe",
    "codeagent_sdk_unsubscribe",
    "codeagent_sdk_close",
  ]);
});

it("切换恢复借用刚握手的服务，项目和会话使用独立句柄，已关闭的连接不能再派生", async () => {
  let index = 0;
  const { sdk, invoke } = await setup(() => ({
    handle: "handle-" + ++index,
    version: "1.0.0",
  }));
  const scope = {
    project: "D:/project",
    directory: "D:/project",
    roots: [],
    operation: "session.get",
    source: "original",
    servers: [],
  };
  const catalog = await sdk.open("agent");
  const session = await catalog.leaseForSwitch!(scope);
  expect(invoke).toHaveBeenLastCalledWith("codeagent_sdk_open", {
    binaryPath: "agent",
    scope,
    preparedHandle: "handle-1",
  });
  expect(session).not.toHaveProperty("leaseForSwitch");
  await catalog.close();
  await expect(catalog.leaseForSwitch!(scope)).rejects.toThrow("已关闭");
  await session.close();
  expect(invoke).toHaveBeenLastCalledWith("codeagent_sdk_close", {
    handle: "handle-2",
  });
});

it("握手被拒绝仍回收原生订阅，保留原始错误前缀", async () => {
  const { sdk, invoke } = await setup();
  const link = await sdk.open("agent");
  const cause = "SDK_REJECTED CodeAgent HTTP 401";
  invoke.mockRejectedValueOnce(cause);
  await expect(link.subscribe("/p", null, vi.fn())).rejects.toBe(cause);
  const args = asRecord(invoke.mock.calls.at(-2)?.[1]);
  expect(invoke).toHaveBeenLastCalledWith("codeagent_sdk_unsubscribe", {
    handle: "id",
    subscription: args?.subscription,
  });
  await link.close();
});

it("关闭期间返回的写入响应不能作为本轮成功回执", async () => {
  const { sdk, invoke } = await setup();
  const link = await sdk.open("agent");
  let respond!: () => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        respond = resolve;
      }),
  );
  const request = expect(
    link.request("session.promptAsync", {}),
  ).rejects.toThrow("SDK_UNKNOWN");
  await link.close();
  respond();
  await request;
});
