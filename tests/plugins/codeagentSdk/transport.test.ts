import { afterEach, expect, it, vi } from "vitest";
import { DesktopHost } from "../../../src/plugins/host/lifecycle/runtime.ts";
import type { CodeAgentSdkConnection } from "../../../src/plugins/host/service.ts";
import { openTransport } from "../../../src/plugins/codeagentSdk/sessions/transport.ts";

type Data = Record<string, unknown>;
type Listener = (event: Data) => void;
const hosts: DesktopHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
});

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const ready = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { ready, resolve, reject };
}

async function setup(sessionLeases = false) {
  const host = new DesktopHost();
  hosts.push(host);
  const close = vi
    .fn<CodeAgentSdkConnection["close"]>()
    .mockResolvedValue(undefined);
  const request = vi
    .fn<CodeAgentSdkConnection["request"]>()
    .mockResolvedValue(null);
  const receive: Listener[] = [];
  const stops: ReturnType<typeof vi.fn<() => Promise<void>>>[] = [];
  const ready: Promise<void>[] = [];
  const subscribe = vi.fn<CodeAgentSdkConnection["subscribe"]>(
    async (_directory, _workspace, listener) => {
      const stop = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
      stops.push(stop);
      receive.push(listener);
      await ready.shift();
      return stop;
    },
  );
  const open = vi.fn().mockResolvedValue({
    version: "2.0",
    request,
    subscribe,
    close,
  } satisfies CodeAgentSdkConnection);
  const target = Object.assign(host, { codeagentSdk: { open, sessionLeases } });
  const transport = await openTransport(target, "agent.exe");
  return { transport, open, request, subscribe, close, receive, stops, ready };
}

it.each([
  ["default", null],
  ["", null],
  ["ws_12", "ws_12"],
])(
  "工作区快照 %s 在事件订阅中保留真实身份，项目清单 ID 不覆盖旧会话",
  async (workspaceID, expected) => {
    const { transport, request, subscribe } = await setup(true);
    const directory = "D:/A";
    const session = await transport.forSession!({
      directory,
      project: directory,
      roots: [],
      source: "old",
      operation: "session.get",
      servers: [],
    });
    request.mockResolvedValueOnce({
      id: "old",
      directory,
      projectID: "default",
      workspaceID,
      projectWorkspaceID: "ws_12",
    });
    await session.request("session.get", { directory, sessionID: "old" });
    const off = await session.subscribe(directory, vi.fn());
    expect(subscribe).toHaveBeenCalledWith(
      directory,
      expected,
      expect.any(Function),
    );
    off();
    await session.release!();
    await transport.close();
  },
);

it("非原生环境显式报告 SDK 不可用", async () => {
  const host = new DesktopHost();
  hosts.push(host);
  Object.assign(host, { codeagentSdk: undefined });
  await expect(openTransport(host, "agent")).rejects.toThrow("SDK_UNSUPPORTED");
});

it("只打开一次，直接返回请求结果且不重试结果未知的写入", async () => {
  const { transport, open, request } = await setup();
  expect(open).toHaveBeenCalledWith("agent.exe");
  expect(transport.version).toBe("2.0");
  const params = { directory: "/p", sessionID: "s", messageID: "msg" };
  const error = "SDK_UNKNOWN 断开";
  request.mockRejectedValueOnce(error);
  await expect(transport.request("session.promptAsync", params)).rejects.toBe(
    error,
  );
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "session.promptAsync",
    params,
  );
  await expect(transport.subscribe("", vi.fn())).rejects.toThrow(
    "SDK_NOT_SENT",
  );
  await transport.close();
});

it("并发监听同一目录共用握手，早到事件不丢，最后一位离开时才退订", async () => {
  const { transport, ready, subscribe, receive, stops } = await setup();
  const handshake = deferred();
  ready.push(handshake.ready);
  const listener = vi.fn();
  const first = transport.subscribe("D:/p", listener);
  const second = transport.subscribe("d:\\P\\", listener);
  await Promise.resolve();
  expect(subscribe).toHaveBeenCalledOnce();
  const early = { type: "session.status", properties: { sessionID: "s" } };
  receive[0]!(early);
  expect(listener.mock.calls).toEqual([[early], [early]]);
  handshake.resolve();
  const [offA, offB] = await Promise.all([first, second]);
  offA();
  offA();
  expect(stops[0]).not.toHaveBeenCalled();
  receive[0]!(early);
  expect(listener).toHaveBeenCalledTimes(3);
  offB();
  offB();
  expect(stops[0]).toHaveBeenCalledOnce();
  receive[0]!(early);
  expect(listener).toHaveBeenCalledTimes(3);
  await transport.close();
});

it("监听器异常和不同工作目录互相隔离，关闭同时释放所有订阅", async () => {
  const { transport, subscribe, close, receive, stops } = await setup();
  const here = vi.fn();
  const there = vi.fn();
  await transport.subscribe("/a", () => {
    throw new Error("bad listener");
  });
  await transport.subscribe("/a", here);
  await transport.subscribe("/A", there);
  expect(subscribe).toHaveBeenCalledTimes(2);
  receive[0]!({ type: "session.idle", directory: "/A" });
  expect(here).not.toHaveBeenCalled();
  receive[0]!({ type: "session.idle", directory: "/a" });
  expect(here).toHaveBeenCalledOnce();
  expect(there).not.toHaveBeenCalled();
  await Promise.all([transport.close(), transport.close()]);
  expect(close).toHaveBeenCalledOnce();
  for (const stop of stops) expect(stop).toHaveBeenCalledOnce();
  receive[1]!({ type: "session.idle" });
  expect(there).not.toHaveBeenCalled();
  await expect(transport.request("session.status", {})).rejects.toThrow(
    "SDK_NOT_SENT",
  );
  await expect(transport.subscribe("/a", here)).rejects.toThrow("SDK_NOT_SENT");
});

it.each([
  "transport.disconnected",
  "server.disconnected",
  "server.instance.disposed",
])(
  "%s 在回调同步重连之前摘除旧流，迟到事件与退订都不能影响新流",
  async (type) => {
    const { transport, subscribe, receive, stops } = await setup();
    const current = vi.fn();
    const reconnects: Promise<() => void>[] = [];
    const previous = (event: Data) => {
      if (event.type === type)
        reconnects.push(transport.subscribe("/p", current));
    };
    const offA = await transport.subscribe("/p", previous);
    const offB = await transport.subscribe("/p", previous);
    receive[0]!({ type });
    expect(reconnects).toHaveLength(2);
    await Promise.all(reconnects);
    offA();
    offB();
    receive[0]!({ type });
    receive[0]!({ type: "session.idle" });
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(current).not.toHaveBeenCalled();
    expect(stops[0]).toHaveBeenCalledOnce();
    expect(stops[1]).not.toHaveBeenCalled();
    receive[1]!({ type: "message.updated" });
    expect(current).toHaveBeenCalledTimes(2);
    await transport.close();
  },
);

it("共用的握手失败会通知所有等待者，下一次可以重新建立订阅", async () => {
  const { transport, ready, receive, subscribe } = await setup();
  const handshake = deferred();
  ready.push(handshake.ready);
  const listener = vi.fn();
  const failed = Promise.allSettled([
    transport.subscribe("/p", listener),
    transport.subscribe("/p", listener),
  ]);
  const reason = new Error("SDK_REJECTED 401");
  handshake.reject(reason);
  expect(await failed).toEqual([
    { status: "rejected", reason },
    { status: "rejected", reason },
  ]);
  await transport.subscribe("/p", listener);
  expect(subscribe).toHaveBeenCalledTimes(2);
  receive[0]!({ type: "session.idle" });
  expect(listener).not.toHaveBeenCalled();
  await transport.close();
});

it("排队期间关闭，迟到的握手只释放一次", async () => {
  const { transport, ready, stops, receive } = await setup();
  const handshake = deferred();
  ready.push(handshake.ready);
  const listener = vi.fn();
  const opening = expect(transport.subscribe("/p", listener)).rejects.toThrow(
    "SDK_NOT_SENT",
  );
  await Promise.resolve();
  await transport.close();
  receive[0]!({ type: "session.idle" });
  handshake.resolve();
  await opening;
  expect(listener).not.toHaveBeenCalled();
  expect(stops[0]).toHaveBeenCalledOnce();
});

it("关闭前等待已经发起的退订，一条退订失败仍能关闭连接", async () => {
  const { transport, stops, close } = await setup();
  const leave = await transport.subscribe("/a", vi.fn());
  await transport.subscribe("/b", vi.fn());
  const pending = deferred();
  stops[0]!.mockReturnValueOnce(pending.ready);
  stops[1]!.mockRejectedValueOnce(new Error("退订失败"));
  leave();
  const closing = transport.close();
  expect(close).not.toHaveBeenCalled();
  pending.resolve();
  await closing;
  expect(close).toHaveBeenCalledOnce();
});

it("服务退出后并发读与重新订阅只重建一次，旧目录收到断流，旧回调无效", async () => {
  const f = await setup();
  const listener = vi.fn();
  await f.transport.subscribe("/a", listener);
  const dead = new Error(
    "SDK_NOT_SENT SDK_DISCONNECTED 本机 CodeAgent 服务已退出或监听端口与发现记录不符",
  );
  f.request.mockRejectedValue(dead);
  f.subscribe.mockRejectedValueOnce(dead);
  const request = vi.fn().mockResolvedValue([]);
  const close = vi.fn().mockResolvedValue(undefined);
  const subscribe = vi.fn().mockResolvedValue(async () => {});
  f.open.mockResolvedValueOnce({ version: "2.1", request, close, subscribe });
  const [list] = await Promise.all([
    f.transport.request("session.list", {}),
    f.transport.request("session.get", {}),
    f.transport.subscribe("/b", vi.fn()),
  ]);
  expect(list).toEqual([]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(f.open).toHaveBeenCalledTimes(2);
  expect(f.open).toHaveBeenNthCalledWith(2, "agent.exe");
  expect(subscribe).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
  f.receive[0]!({ type: "permission.asked" });
  expect(listener).toHaveBeenCalledExactlyOnceWith({
    type: "transport.disconnected",
  });
  await f.transport.close();
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  "session.promptAsync",
  "session.command",
  "session.create",
  "session.fork",
  "permission.reply",
  "question.reply",
  "question.reject",
])("明确未发送的 %s 可以重建连接，但不得自动重发", async (method) => {
  const f = await setup();
  f.request.mockRejectedValueOnce(
    "SDK_NOT_SENT SDK_DISCONNECTED 无法连接本机 CodeAgent 服务",
  );
  await expect(f.transport.request(method, {})).rejects.toContain(
    "SDK_NOT_SENT",
  );
  expect(f.request).toHaveBeenCalledOnce();
  expect(f.open).toHaveBeenCalledTimes(2);
  await f.transport.close();
});
