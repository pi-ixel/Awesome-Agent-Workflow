import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopAcpConnection } from "../../src/plugins/acpConnection/lifecycle/connectionService.ts";
import { RuntimeConnections } from "../../src/plugins/acpRuntime/sessions/connections.ts";
import type { McpManagementHost } from "../../src/contracts/mcp/management.ts";
import type { AgentAdapter } from "../../src/plugins/agents/types.ts";
import type { HostService } from "../../src/plugins/host/service.ts";
import { Logger } from "../../src/shared/logging/logger.ts";
import { standardAcpPeer } from "../helpers/standardAcpPeer.ts";

const fixtures: { runtime: RuntimeConnections; base: DesktopAcpConnection }[] =
  [];
function fixture() {
  const peers: { agent: string; peer: ReturnType<typeof standardAcpPeer> }[] =
    [];
  const base = new DesktopAcpConnection({} as HostService, {});
  let peak = 0;
  let sequence = 0;
  const agents = {
    selectedId: "a",
    buildLaunch: (agent: AgentAdapter, tools: object) => ({
      ...agent.buildLaunch({ workspacePath: null }),
      extraEnv: { configuration: JSON.stringify(tools) },
    }),
    openTransport: vi.fn((agent: AgentAdapter) => {
      const peer = standardAcpPeer();
      peer.handlers.set("session/new", () => ({
        sessionId: `s-${++sequence}`,
      }));
      peers.push({ agent: agent.id, peer });
      peak = Math.max(
        peak,
        peers.filter(({ peer }) => !peer.client.isClosed).length,
      );
      expect(peak).toBeLessThanOrEqual(4);
      return Promise.resolve(peer.client);
    }),
  };
  const runtime = new RuntimeConnections(
    base,
    agents,
    new Logger({ log: () => undefined }, "test"),
  );
  const result = { peers, base, runtime, agents, peak: () => peak };
  fixtures.push(result);
  return result;
}
const adapter = (id: string): AgentAdapter => ({
  id,
  displayName: id,
  notes: [],
  clientInfo: { name: "budget-test" },
  maxConcurrentRequests: 1,
  buildLaunch: () => ({ command: [id], cwd: null, extraEnv: {} }),
});
afterEach(async () => {
  for (const { runtime, base } of fixtures.splice(0)) {
    await runtime.dispose({ force: true });
    await base.shutdown();
  }
});

describe("Desktop 共享 ACP 总额度", () => {
  it("原生配置更新后草稿借用新进程，已建立会话继续使用原进程", async () => {
    const { runtime, peers } = fixture();
    let revision = 0;
    const agent = {
      ...adapter("a"),
      mcpManagement: {
        native: {
          defaultProfile: "用户配置",
          editableTransports: ["http" as const],
          nativeHost: (host: McpManagementHost) => host.native("a"),
          processConfig: {
            revision: () => revision,
            changed: () => {
              revision += 1;
            },
          },
        },
      },
    } satisfies AgentAdapter;
    await runtime.prepare(agent, "a", {});
    const active = await runtime.open("a");
    const draft = await runtime.open("a");
    await active.initialize();
    await draft.initialize();
    await active.newSession("/project");
    const original = peers.find(({ peer }) =>
      peer.received.some(({ method }) => method === "session/new"),
    )!.peer;
    await expect(draft.refreshForNewSession?.()).resolves.toBe(false);
    revision += 1;
    await expect(draft.refreshForNewSession?.()).resolves.toBe(true);
    await draft.newSession("/project");
    expect(peers).toHaveLength(3);
    expect(original.client.isClosed).toBe(false);
    expect(
      peers
        .at(-1)
        ?.peer.received.some(({ method }) => method === "session/new"),
    ).toBe(true);
    await active.prompt("继续原会话");
    expect(
      original.received.some(({ method }) => method === "session/prompt"),
    ).toBe(true);
    await runtime.release(draft);
    await runtime.release(active);
  });

  it("其他配置慢启动时，健康配置仍可准备及分配后台会话", async () => {
    const { runtime, agents } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    const create = agents.openTransport.getMockImplementation()!;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    agents.openTransport.mockImplementation(async (agent) => {
      if (agent.id === "b") await gate;
      return create(agent);
    });
    const slow = runtime.openBackground(adapter("b"), {}, { background: true });
    let prepared = false;
    let acquired = false;
    await vi.waitFor(() =>
      expect(agents.openTransport).toHaveBeenCalledTimes(3),
    );
    const prepare = runtime.prepare(adapter("a"), "a", {}).then(() => {
      prepared = true;
    });
    const fast = runtime
      .openBackground(adapter("a"), {}, { background: true })
      .then((session) => {
        acquired = true;
        return session;
      });
    try {
      await vi.waitFor(
        () => {
          expect(prepared).toBe(true);
          expect(acquired).toBe(true);
        },
        { timeout: 500 },
      );
    } finally {
      finish();
      await prepare;
      await Promise.all(
        [slow, fast].map(async (pending) => runtime.release(await pending)),
      );
    }
  });

  it("两条预热连接忙时按需扩到四条，空闲 60 秒后回到两条", async () => {
    const { runtime, peers, base, peak } = fixture();
    const agent = adapter("a");
    await runtime.prepare(agent, "a", {});
    expect(peers).toHaveLength(2);
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const sessions = [];
    const prompts: Promise<unknown>[] = [];
    try {
      for (let i = 0; i < 4; i++) {
        const session =
          i % 2 === 0
            ? await runtime.open("a")
            : await runtime.openBackground(agent, {}, { background: true });
        sessions.push(session);
        await session.initialize();
        await session.newSession("/project");
        for (const { peer } of peers) {
          peer.handlers.set("session/prompt", async () => {
            await gate;
            return { stopReason: "end_turn" };
          });
        }
        prompts.push(session.prompt("并发任务"));
        await vi.waitFor(() =>
          expect(
            peers
              .flatMap(({ peer }) => peer.received)
              .filter(({ method }) => method === "session/prompt"),
          ).toHaveLength(i + 1),
        );
        expect(peers).toHaveLength(Math.max(2, i + 1));
      }
      // 四条都在跑长回复：新会话等到有连接空出再分配，不排在某一轮回复之后。
      let assigned = false;
      const waiting = runtime.open("a").then((session) => {
        assigned = true;
        return session;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(assigned).toBe(false);
      expect(peak()).toBe(4);
      finish();
      const queued = await waiting;
      sessions.push(queued);
      await queued.initialize();
      prompts.push(queued.newSession("/project"));
    } finally {
      finish();
      await Promise.all(prompts);
    }
    vi.useFakeTimers();
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(base.diagnostics()).toHaveLength(4);
      await Promise.all(sessions.map((session) => runtime.release(session)));
      await vi.advanceTimersByTimeAsync(59_999);
      expect(base.diagnostics()).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(base.diagnostics()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("已打开会话排队不多开连接，常驻连接都在跑对话时新会话才用临时连接", async () => {
    const { runtime, peers } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    const sessions = [];
    for (let index = 0; index < 3; index++) {
      const session = await runtime.open("a");
      await session.initialize();
      await session.newSession("/project");
      sessions.push(session);
    }
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    for (const { peer } of peers)
      peer.handlers.set("session/prompt", async () => {
        await gate;
        return { stopReason: "end_turn" };
      });
    const prompts = sessions.map((session) => session.prompt("已打开会话"));
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(peers).toHaveLength(2);
      const spare = await runtime.open("a");
      await spare.initialize();
      await spare.newSession("/spare");
      expect(peers).toHaveLength(3);
      expect(
        peers[2]!.peer.received.some(({ method }) => method === "session/new"),
      ).toBe(true);
      await runtime.release(spare);
    } finally {
      finish();
      await Promise.all(prompts);
    }
    await Promise.all(sessions.map((session) => runtime.release(session)));
  });

  it("启动时后台预载占满常驻连接，不多开第三条，用户新建会话排在其余预载之前", async () => {
    const { runtime, peers } = fixture();
    const agent = adapter("a");
    await runtime.prepare(agent, "a", {});
    const gates: (() => void)[] = [];
    const order: string[] = [];
    for (const { peer } of peers) {
      peer.handlers.set("session/load", (request) => {
        order.push((request.params as { sessionId: string }).sessionId);
        return new Promise((resolve) => gates.push(() => resolve({})));
      });
      peer.handlers.set("session/new", () => {
        order.push("用户新建");
        return { sessionId: "user" };
      });
    }
    const sessions: Awaited<ReturnType<typeof runtime.open>>[] = [];
    const loads: Promise<unknown>[] = [];
    // 前四个预载各自排上，后两个在两条连接都忙时才申请。
    for (let index = 0; index < 6; index++) {
      const session = await runtime.open("a", { background: true });
      await session.initialize();
      sessions.push(session);
      loads.push(session.loadSession(`history-${index}`, "/project"));
      if (index === 3) await vi.waitFor(() => expect(gates).toHaveLength(2));
    }
    const user = await runtime.open("a");
    await user.initialize();
    const created = user.newSession("/project");
    gates.shift()!();
    gates.shift()!();
    await created;
    expect(order.indexOf("用户新建")).toBeLessThanOrEqual(3);
    await vi.waitFor(() => {
      gates.splice(0).forEach((finish) => finish());
      expect(order).toHaveLength(7);
    });
    gates.splice(0).forEach((finish) => finish());
    await Promise.all(loads);
    expect(peers).toHaveLength(2);
    await Promise.all([...sessions, user].map((item) => runtime.release(item)));
  });

  it("临时连接还留着会话时，收回已经没有会话的常驻连接", async () => {
    const { runtime, peers, base } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const sessions = [];
    const prompts: Promise<unknown>[] = [];
    for (let index = 0; index < 3; index++) {
      const session = await runtime.open("a");
      await session.initialize();
      await session.newSession("/project");
      for (const { peer } of peers)
        peer.handlers.set("session/prompt", async () => {
          await gate;
          return { stopReason: "end_turn" };
        });
      sessions.push(session);
      prompts.push(session.prompt("任务"));
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(peers).toHaveLength(3);
    finish();
    await Promise.all(prompts);
    vi.useFakeTimers();
    try {
      await runtime.release(sessions[0]!);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(base.diagnostics()).toHaveLength(2);
      expect(peers[2]!.peer.client.isClosed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    await Promise.all(sessions.slice(1).map((item) => runtime.release(item)));
  });

  it("连接全忙时新会话分到先空出的连接，不等另一条连接上的长回复", async () => {
    const { runtime, peers } = fixture();
    const agent = adapter("a");
    await runtime.prepare(agent, "a", {});
    const gates = new Map<string, () => void>();
    const sessions = [];
    const prompts: Promise<unknown>[] = [];
    for (let index = 0; index < 4; index++) {
      const session = await runtime.open("a");
      await session.initialize();
      await session.newSession(`/project-${index}`);
      for (const { peer } of peers)
        peer.handlers.set("session/prompt", (request) => {
          const { sessionId } = request.params as { sessionId: string };
          return new Promise((resolve) =>
            gates.set(sessionId, () => resolve({ stopReason: "end_turn" })),
          );
        });
      sessions.push(session);
      prompts.push(session.prompt("任务"));
      await vi.waitFor(() => expect(gates.size).toBe(index + 1));
    }
    expect(peers).toHaveLength(4);
    const [long, ...short] = sessions.map((session) => session.sessionId!);
    let opened = false;
    const next = runtime.open("a").then(async (session) => {
      await session.initialize();
      await session.newSession("/next");
      opened = true;
      return session;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opened).toBe(false);
    for (const id of short) gates.get(id)!();
    const session = await next;
    expect(opened).toBe(true);
    gates.get(long!)!();
    await Promise.all(prompts);
    await Promise.all([...sessions, session].map((item) => runtime.release(item)));
  });

  it("每条连接能并发多个请求时，全忙后任一连接腾出一个位置就分配，不等它整条空闲", async () => {
    const { runtime, peers } = fixture();
    const agent = { ...adapter("a"), maxConcurrentRequests: 2 };
    await runtime.prepare(agent, "a", {});
    const gates = new Map<string, () => void>();
    const sessions = [];
    const prompts: Promise<unknown>[] = [];
    for (let index = 0; index < 8; index++) {
      const session = await runtime.open("a");
      await session.initialize();
      await session.newSession(`/project-${index}`);
      for (const { peer } of peers)
        peer.handlers.set("session/prompt", (request) => {
          const { sessionId } = request.params as { sessionId: string };
          return new Promise((resolve) =>
            gates.set(sessionId, () => resolve({ stopReason: "end_turn" })),
          );
        });
      sessions.push(session);
      prompts.push(session.prompt("任务"));
      await vi.waitFor(() => expect(gates.size).toBe(index + 1));
    }
    expect(peers).toHaveLength(4);
    let opened = false;
    const next = runtime.open("a").then(async (session) => {
      await session.initialize();
      await session.newSession("/next");
      opened = true;
      return session;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opened).toBe(false);
    // 只结束一轮：那条连接上另一轮还在跑，但已腾出一个位置。
    gates.get(sessions[0]!.sessionId!)!();
    const session = await next;
    expect(opened).toBe(true);
    for (const item of sessions.slice(1)) gates.get(item.sessionId!)!();
    await Promise.all(prompts);
    await Promise.all([...sessions, session].map((item) => runtime.release(item)));
  });

  it("位置恰好在判定全忙之后空出来时，新会话也能拿到，不会一直等下去", async () => {
    const { runtime, peers } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    const gates = new Map<string, () => void>();
    const sessions: Awaited<ReturnType<typeof runtime.open>>[] = [];
    const prompts: Promise<unknown>[] = [];
    const occupy = async (session: (typeof sessions)[number]) => {
      const id = session.sessionId!;
      gates.delete(id);
      prompts.push(session.prompt("任务"));
      await vi.waitFor(() => expect(gates.has(id)).toBe(true));
    };
    for (let index = 0; index < 4; index++) {
      const session = await runtime.open("a");
      await session.initialize();
      await session.newSession(`/project-${index}`);
      for (const { peer } of peers)
        peer.handlers.set("session/prompt", (request) => {
          const { sessionId } = request.params as { sessionId: string };
          return new Promise((resolve) =>
            gates.set(sessionId, () => resolve({ stopReason: "end_turn" })),
          );
        });
      sessions.push(session);
      await occupy(session);
    }
    // 逐个错开微任务，覆盖「判定全忙」到「开始等待」之间的每个时刻。
    for (let delay = 0; delay < 40; delay++) {
      let opened = false;
      gates.get(sessions[0]!.sessionId!)!();
      for (let tick = 0; tick < delay; tick++) await Promise.resolve();
      const next = runtime.open("a").then((session) => {
        opened = true;
        return session;
      });
      await vi.waitFor(() => expect(opened, `错开 ${delay}`).toBe(true));
      await runtime.release(await next);
      await occupy(sessions[0]!);
    }
    for (const session of sessions) gates.get(session.sessionId!)!();
    await Promise.all(prompts);
    await Promise.all(sessions.map((item) => runtime.release(item)));
  });

  it("取消切换后马上切到另一个又取消，两次准备的连接都收回", async () => {
    const { runtime, peers, agents } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    const openTransport = agents.openTransport.getMockImplementation()!;
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    agents.openTransport.mockImplementation(async (agent) => {
      if (agent.id === "b") await started;
      return openTransport(agent);
    });
    // 第一次切换取消时还没准备完，准备好以后才中止；这时第二次切换已经开始。
    const first = runtime
      .prepareSwitch(adapter("b"), {})
      .then((revision) => runtime.abortSwitch(revision));
    const second = runtime.prepareSwitch(adapter("c"), {});
    start();
    await first;
    await runtime.abortSwitch(await second);
    const alive = () =>
      peers.filter(({ peer }) => !peer.client.isClosed).map(({ agent }) => agent);
    await vi.waitFor(() => expect(new Set(alive())).toEqual(new Set(["a"])));
  });

  it("满额时不同配置等待归还租约，不启动第五个进程", async () => {
    const { runtime, peers, base } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    const occupied = [
      await runtime.open("a"),
      await runtime.open("a"),
      await runtime.openBackground(adapter("b"), {}, { background: true }),
      await runtime.openBackground(adapter("c"), {}, { background: true }),
    ];
    let started = false;
    const next = runtime
      .openBackground(adapter("d"), {}, { background: true })
      .then((session) => {
        started = true;
        return session;
      });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toBe(false);
    expect(peers).toHaveLength(4);
    await runtime.release(occupied[0]!);
    const background = await next;
    expect(base.diagnostics()).toHaveLength(4);
    expect(peers.filter(({ peer }) => !peer.client.isClosed)).toHaveLength(4);
    await runtime.release(background);
    await vi.waitFor(() =>
      expect(
        peers.find(({ agent }) => agent === "d")!.peer.client.isClosed,
      ).toBe(true),
    );
    await Promise.all(
      occupied.slice(1).map((session) => runtime.release(session)),
    );
  });

  it("切换只归还普通租约，保留正在执行的任务并在任务结束后回收旧 Agent", async () => {
    const { runtime, peers, base } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    const task = await runtime.openBackground(
      adapter("a"),
      {},
      { background: true },
    );
    await task.initialize();
    await task.newSession("/scheduled");
    const taskPeer = peers.find(({ peer }) =>
      peer.received.some(({ method }) => method === "session/new"),
    )!.peer;
    for (let i = 0; i < 4; i++) {
      const ordinary = await runtime.open("a");
      await ordinary.initialize();
      await ordinary.newSession("/ordinary");
    }
    taskPeer.handlers.set("session/close", () => {
      throw new Error("关闭普通会话也不能中断任务");
    });
    let finish!: (value: unknown) => void;
    taskPeer.handlers.set(
      "session/prompt",
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const prompt = task.prompt("保留本次任务");
    await vi.waitFor(() => expect(finish).toBeDefined());
    const revision = await runtime.prepareSwitch(adapter("b"), {});
    expect(peers).toHaveLength(3);
    await runtime.commitSwitch(revision);
    runtime.setSelection("b", "b");
    expect(taskPeer.client.isClosed).toBe(false);
    expect(
      taskPeer.received.filter(({ method }) => method === "session/close"),
    ).toHaveLength(0);
    expect(
      taskPeer.received.filter(({ method }) => method === "session/cancel"),
    ).toHaveLength(0);
    expect(base.diagnostics()).toHaveLength(3);
    const foreground = await runtime.open("b");
    await foreground.initialize();
    finish({ stopReason: "end_turn" });
    await prompt;
    taskPeer.handlers.set("session/close", () => ({}));
    await runtime.release(task);
    await vi.waitFor(() => expect(taskPeer.client.isClosed).toBe(true));
    await runtime.release(foreground);
  });

  it("同 Agent 启动参数不同不混用连接，退出时取消正在等待的准入", async () => {
    const { runtime, peers } = fixture();
    await runtime.prepare(adapter("a"), "a", { executable: "first" });
    const all = [];
    for (const executable of ["first", "first", "third", "fourth"])
      all.push(
        await runtime.openBackground(
          adapter("a"),
          { executable },
          { background: true },
        ),
      );
    const waiting = runtime
      .openBackground(
        adapter("a"),
        { executable: "second" },
        { background: true },
      )
      .catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(peers).toHaveLength(4);
    await runtime.close({ force: true });
    expect(await waiting).toBeInstanceOf(Error);
    expect(peers.every(({ peer }) => peer.client.isClosed)).toBe(true);
    await Promise.all(all.map((session) => runtime.release(session)));
  });

  it("回收失败时不归还物理额度，重试也不额外启动进程", async () => {
    const { runtime, peers, agents } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    for (const id of ["c", "d"])
      await runtime.openBackground(adapter(id), {}, { background: true });
    const close = vi
      .spyOn(peers[0]!.peer.client, "close")
      .mockRejectedValue(new Error("旧进程未退出"));
    for (let i = 0; i < 2; i++)
      await expect(
        runtime.openBackground(adapter("b"), {}, { background: true }),
      ).rejects.toThrow("shutdown failed");
    expect(agents.openTransport).toHaveBeenCalledTimes(4);
    close.mockRestore();
  });

  it("握手失败且杀进程失败时仍占原槽，不让重试创建第五条连接", async () => {
    const { runtime, peers, agents, base } = fixture();
    const create = agents.openTransport.getMockImplementation()!;
    let restoreKill: (() => void) | undefined;
    agents.openTransport.mockImplementationOnce(async (agent) => {
      const transport = await create(agent);
      peers[0]!.peer.handlers.set("initialize", () => {
        throw new Error("握手失败");
      });
      const kill = vi
        .spyOn(transport, "kill")
        .mockRejectedValue(new Error("无法确认退出"));
      restoreKill = () => kill.mockRestore();
      return transport;
    });
    await runtime.prepare(adapter("a"), "a", {});
    for (const id of ["c", "d"])
      await runtime.openBackground(adapter(id), {}, { background: true });
    expect(base.diagnostics()).toHaveLength(4);
    for (let i = 0; i < 2; i++)
      await expect(
        runtime.openBackground(adapter("b"), {}, { background: true }),
      ).rejects.toThrow("无法确认退出");
    expect(agents.openTransport).toHaveBeenCalledTimes(4);
    restoreKill?.();
    await runtime.dispose({ force: true });
    expect(peers.every(({ peer }) => peer.client.isClosed)).toBe(true);
  });

  it("连接服务拒绝重复建池，不能通过第二个池获得额外额度", async () => {
    const { runtime, base } = fixture();
    await runtime.prepare(adapter("a"), "a", {});
    await expect(
      Promise.resolve().then(() =>
        base.createPool(() => Promise.reject(new Error("不能到达"))),
      ),
    ).rejects.toThrow("只能拥有一个");
  });
});
