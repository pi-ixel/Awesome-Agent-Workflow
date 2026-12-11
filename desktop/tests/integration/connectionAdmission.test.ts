import { afterEach, expect, it, vi } from "vitest";
import { DesktopAcpConnection } from "../../src/plugins/acpConnection/lifecycle/connectionService.ts";
import type { HostService } from "../../src/plugins/host/service.ts";
import type { AcpTransport } from "../../src/plugins/host/types.ts";
import { standardAcpPeer } from "../helpers/standardAcpPeer.ts";

const owners: DesktopAcpConnection[] = [];
function fixture() {
  const peers: ReturnType<typeof standardAcpPeer>[] = [];
  const open = vi.fn(() => {
    const peer = standardAcpPeer();
    peers.push(peer);
    expect(
      peers.filter(({ client }) => !client.isClosed).length,
    ).toBeLessThanOrEqual(4);
    return Promise.resolve(peer.client);
  });
  const base = new DesktopAcpConnection(
    {
      isNative: () => false,
      openDevelopmentAcpTransport: open,
    } as unknown as HostService,
    {},
  );
  owners.push(base);
  const connect = async () => {
    const transport = await base.createTransport({ command: ["agent"] });
    if (!transport) throw new Error("没有传输");
    const connection = base.createConnection(transport, 1);
    const channel = connection.openChannel();
    await channel.port.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    channel.close();
    return connection;
  };
  return { base, peers, open, connect };
}
afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.shutdown();
});

it("单请求连接在当前轮结束后才执行模型探测，探测关闭超时仍可继续对话", async () => {
  const { connect, peers } = fixture();
  const connection = await connect();
  const peer = peers[0]!;
  const foreground = connection.openChannel();
  const { sessionId } = (await foreground.port.request("session/new", {
    cwd: "/workspace",
  })) as { sessionId: string };
  let finishTurn!: () => void;
  const turn = new Promise((resolve) => {
    finishTurn = () => resolve({ stopReason: "end_turn" });
  });
  peer.handlers.set("session/prompt", () => turn);
  peer.handlers.set("session/new", () => ({ sessionId: "model-probe" }));
  peer.handlers.set("session/close", () => new Promise(() => {}));
  const running = foreground.port.request("session/prompt", { sessionId });
  const probe = foreground.openModelProbe!({});
  const reading = probe.port.request("session/new", { cwd: "/workspace" });
  try {
    await vi.waitFor(() =>
      expect(peer.received.at(-1)?.method).toBe("session/prompt"),
    );
    expect(
      peer.received.filter(({ method }) => method === "session/new"),
    ).toHaveLength(1);
    finishTurn();
    await running;
    await expect(reading).resolves.toEqual({ sessionId: "model-probe" });
    await expect(
      probe.port.request(
        "session/close",
        { sessionId: "model-probe" },
        {
          timeoutMs: 25,
        },
      ),
    ).rejects.toMatchObject({ method: "session/close", timeoutMs: 25 });
    expect(connection.available).toBe(true);
    await expect(
      foreground.port.request("session/prompt", { sessionId }),
    ).resolves.toEqual({ stopReason: "end_turn" });
  } finally {
    finishTurn();
    probe.close();
    foreground.close();
  }
});

it("启动中和已返回但尚未绑定连接的传输都计入总额度", async () => {
  const { base, open, peers } = fixture();
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const create = open.getMockImplementation()!;
  open.mockImplementation(async () => {
    await gate;
    return create();
  });
  const pending = Array.from({ length: 4 }, () =>
    base.createTransport({ command: ["agent"] }),
  );
  await expect(base.createTransport({ command: ["fifth"] })).rejects.toThrow(
    "额度已满",
  );
  finish();
  const transports = await Promise.all(pending);
  expect(peers).toHaveLength(4);
  await expect(base.createTransport({ command: ["sixth"] })).rejects.toThrow(
    "额度已满",
  );
  await transports[0]!.close();
  const replacement = await base.createTransport({ command: ["replacement"] });
  expect(replacement).not.toBeNull();
  expect(peers.filter(({ client }) => !client.isClosed)).toHaveLength(4);
});

it("临时诊断使用同一个物理额度，池满时拒绝启动", async () => {
  const { base, peers, connect } = fixture();
  const pool = base.createPool(connect);
  await pool.warm();
  const third = await base.createTransport({ command: ["session"] });
  const fourth = await base.createTransport({ command: ["session"] });
  await expect(
    base.createTransport({ command: ["probe"], isolated: true }, "diagnostic"),
  ).rejects.toThrow("额度已满");
  await fourth!.close();
  const probe = await base.createTransport(
    { command: ["probe"], isolated: true },
    "diagnostic",
  );
  expect(probe).not.toBeNull();
  expect(peers.filter(({ client }) => !client.isClosed)).toHaveLength(4);
  await expect(base.createTransport({ command: ["session"] })).rejects.toThrow(
    "额度已满",
  );
  await probe!.close();
  await third!.close();
  expect(pool.size).toBe(2);
});

it.each([false, true])(
  "诊断占最后一个物理名额时可以切换配置（旧连接都有租约=%s）",
  async (allLeased) => {
    const { base, peers, open, connect } = fixture();
    const pool = base.createPool(connect);
    await pool.warm();
    const keep = [pool.openChannel()];
    if (allLeased) keep.push(pool.openChannel());
    const third = pool.scope("background", connect);
    keep.push(await third.acquireChannel!());
    const diagnostic = await base.createTransport(
      { command: ["probe"] },
      "diagnostic",
    );
    expect(diagnostic).not.toBeNull();
    expect(peers).toHaveLength(4);
    const revision = await pool.prepareConfiguration("target", connect);
    if (allLeased) expect(open).toHaveBeenCalledTimes(4);
    else expect(peers[1]!.client.isClosed).toBe(true);
    const switching = pool.commitSwitch(revision);
    try {
      if (allLeased) await diagnostic!.close();
      await switching;
      const active = await pool.acquireChannel();
      await active.release(() => Promise.resolve());
      expect(peers[0]!.client.isClosed).toBe(false);
      expect(peers[2]!.client.isClosed).toBe(false);
    } finally {
      await diagnostic!.close();
      await Promise.all(
        keep.map((lease) => lease.release(() => Promise.resolve())),
      );
    }
  },
);

it("准备启动期间诊断先占最后一个名额时，切换等待额度后继续", async () => {
  const { base, peers, connect } = fixture();
  const pool = base.createPool(connect);
  await pool.warm();
  const first = pool.openChannel();
  const second = pool.openChannel();
  const background = await pool.scope("background", connect).acquireChannel!();
  let entered!: () => void;
  let proceed!: () => void;
  const preparing = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const pending = pool.prepareConfiguration("target", async () => {
    entered();
    await gate;
    return connect();
  });
  await preparing;
  const diagnostic = await base.createTransport(
    { command: ["probe"] },
    "diagnostic",
  );
  proceed();
  const switching = pool.commitSwitch(await pending);
  try {
    expect(peers).toHaveLength(4);
    await diagnostic!.close();
    await switching;
    expect(peers).toHaveLength(5);
    expect(peers.filter(({ client }) => !client.isClosed)).toHaveLength(4);
  } finally {
    await diagnostic!.close();
    await Promise.all(
      [first, second, background].map((lease) =>
        lease.release(() => Promise.resolve()),
      ),
    );
  }
});

it("诊断启动中与退出未确认时仍占用诊断名额", async () => {
  const { base, open, peers } = fixture();
  let finish!: (transport: AcpTransport) => void;
  open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = base.createTransport({ command: ["probe"] }, "diagnostic");
  await expect(
    base.createTransport({ command: ["probe"] }, "diagnostic"),
  ).rejects.toThrow("ACP 诊断连接正在使用");
  const normal = await base.createTransport({ command: ["agent"] });
  expect(normal).not.toBeNull();
  const peer = standardAcpPeer();
  peers.push(peer);
  finish(peer.client);
  const transport = (await pending)!;
  const kill = vi
    .spyOn(peer.client, "kill")
    .mockRejectedValue(new Error("退出未确认"));
  await expect(transport.kill()).rejects.toThrow("退出未确认");
  await expect(
    base.createTransport({ command: ["probe"] }, "diagnostic"),
  ).rejects.toThrow("尚未退出");
  kill.mockRestore();
  await transport.kill();
  await expect(
    base.createTransport({ command: ["probe"] }, "diagnostic"),
  ).resolves.not.toBeNull();
});

it("未确认退出的裸传输仍占额度，不能因未创建协议连接而绕过", async () => {
  const { base, peers } = fixture();
  const transports = await Promise.all(
    Array.from({ length: 4 }, () =>
      base.createTransport({ command: ["agent"] }),
    ),
  );
  const kill = vi
    .spyOn(peers[0]!.client, "kill")
    .mockRejectedValue(new Error("退出未确认"));
  await expect(transports[0]!.kill()).rejects.toThrow("退出未确认");
  await expect(base.createTransport({ command: ["fifth"] })).rejects.toThrow(
    "额度已满",
  );
  kill.mockRestore();
});

it("退出等待迟到的启动结果并回收进程", async () => {
  const { base, peers, open } = fixture();
  let finish!: (transport: AcpTransport) => void;
  open.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = base
    .createTransport({ command: ["late"] })
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(finish).toBeDefined());
  const closing = base.shutdown();
  const peer = standardAcpPeer();
  peers.push(peer);
  finish(peer.client);
  expect(await pending).toBeInstanceOf(Error);
  await closing;
  expect(peer.client.isClosed).toBe(true);
});
