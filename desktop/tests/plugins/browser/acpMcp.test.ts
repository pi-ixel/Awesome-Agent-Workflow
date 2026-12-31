import { describe, expect, it, vi } from "vitest";
import { createOwnedSession } from "../../helpers/ownedSession.ts";
import { EchoAgent } from "../../helpers/echo-agent.ts";
import { createTransportPair } from "../../../src/plugins/acpConnection/protocol/transport/inMemoryTransport.ts";
import { createChrysDialect } from "../../../src/plugins/agents/enhancements/icode/chrysDialect.ts";
import { AcpSessionPool } from "../../../src/plugins/acpRuntime/sessions/AcpSessionPool.ts";
import { AcpConnection } from "../../../src/plugins/acpConnection/channels/AcpConnection.ts";
import { AcpConnectionPool } from "../../../src/plugins/acpConnection/pool/AcpConnectionPool.ts";

describe("TD-04-I01 ACP MCP 注册", () => {
  it("session/new 携带每会话 HTTP MCP，并在真实 ID 返回后绑定", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    const onSessionReady = vi.fn();
    const endpoint = {
      type: "http" as const,
      name: "aaw-browser-test",
      url: "http://127.0.0.1:41001/mcp",
      headers: [{ name: "Authorization", value: "Bearer test-token" }],
    };
    const session = createOwnedSession(client, {
      mcpServers: [endpoint],
      onSessionReady,
    });
    await session.initialize();
    const created = await session.newSession("D:/work");
    const request = agent.receivedRequests.find(
      (entry) => entry.method === "session/new",
    );
    expect(request?.params.mcpServers).toEqual([endpoint]);
    expect(onSessionReady).toHaveBeenCalledWith(created.sessionId);
  });
});

describe("TD-04-I05 ACP 会话资源释放", () => {
  it("关闭会话撤销端点且只执行一次", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    const onSessionDisposed = vi.fn();
    const session = createOwnedSession(client, { onSessionDisposed });
    await session.initialize();
    await session.newSession("D:/work");
    await session.closeSession();
    await session.closeSession();
    expect(onSessionDisposed).toHaveBeenCalledTimes(1);
  });

  it("连接失效撤销端点，不等待下一轮工具调用", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    const onSessionDisposed = vi.fn();
    const session = createOwnedSession(client, { onSessionDisposed });
    await session.initialize();
    await session.newSession("D:/work");
    session.invalidateConnection();
    await vi.waitFor(() => expect(onSessionDisposed).toHaveBeenCalledTimes(1));
  });
});

describe("TD-04-I03 轮次浏览器取消", () => {
  it("主动取消与轮次结束分别通知当前会话", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    const onCancel = vi.fn();
    const onPromptSettled = vi.fn();
    const session = createOwnedSession(client, { onCancel, onPromptSettled });
    await session.initialize();
    const created = await session.newSession("D:/work");
    session.cancel();
    expect(onCancel).toHaveBeenCalledWith(created.sessionId);
    await session.prompt("完成一轮");
    await vi.waitFor(() =>
      expect(onPromptSettled).toHaveBeenCalledWith(created.sessionId),
    );
    expect(onPromptSettled).toHaveBeenCalledTimes(1);
  });
});

describe("TD-024-A01 新轮次浏览器生命周期", () => {
  it("浏览器开始通知或上下文读取失败时仍清理轮次", async () => {
    for (const startFails of [true, false]) {
      const { client, peer } = createTransportPair();
      const agent = new EchoAgent();
      agent.attach(peer);
      const onPromptSettled = vi.fn();
      const session = createOwnedSession(client, {
        onPromptStart: () => {
          if (startFails) throw new Error("浏览器预检失败");
        },
        onPromptContext: () => Promise.reject(new Error("浏览器预检失败")),
        onPromptSettled,
      });
      await session.initialize();
      const created = await session.newSession("D:/work");
      await expect(session.prompt("开始新轮次")).rejects.toThrow(
        "浏览器预检失败",
      );
      expect(onPromptSettled).toHaveBeenCalledExactlyOnceWith(
        created.sessionId,
      );
      expect(
        agent.receivedRequests.some(
          (entry) => entry.method === "session/prompt",
        ),
      ).toBe(false);
    }
  });

  it("还没发给 Agent 时停止：这一轮不再发出，按已取消结束", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    let releaseContext!: () => void;
    const contextReady = new Promise<void>((resolve) => {
      releaseContext = resolve;
    });
    const session = createOwnedSession(client, {
      onPromptContext: async () => {
        await contextReady;
        return [];
      },
    });
    await session.initialize();
    await session.newSession("D:/work");
    const turn = session.prompt("写首诗");
    await Promise.resolve();
    session.cancel();
    releaseContext();
    await expect(turn).resolves.toMatchObject({ stopReason: "cancelled" });
    expect(
      agent.receivedRequests.some((entry) => entry.method === "session/prompt"),
    ).toBe(false);
    await expect(session.prompt("下一轮")).resolves.toMatchObject({
      stopReason: "end_turn",
    });
  });

  it("同一会话重叠的准备和请求共用一个浏览器轮次", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    let releaseContext!: () => void;
    const contextReady = new Promise<void>((resolve) => {
      releaseContext = resolve;
    });
    const onPromptContext = vi.fn(() => Promise.resolve([]));
    onPromptContext.mockImplementationOnce(async () => {
      await contextReady;
      return [];
    });
    const onPromptStart = vi.fn();
    const onPromptSettled = vi.fn();
    const session = createOwnedSession(client, {
      onPromptStart,
      onPromptContext,
      onPromptSettled,
    });
    await session.initialize();
    const created = await session.newSession("D:/work");
    const first = session.prompt("先准备");
    await session.prompt("先完成");
    expect(onPromptSettled).not.toHaveBeenCalled();
    releaseContext();
    await first;
    expect(onPromptStart).toHaveBeenCalledExactlyOnceWith(created.sessionId);
    expect(onPromptSettled).toHaveBeenCalledExactlyOnceWith(created.sessionId);
  });

  it("在真实 session/prompt 前通知开始，并在终态通知结束", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    const calls: string[] = [];
    let promptExistedAtStart: boolean | null = null;
    const onPromptStart = vi.fn((sessionId: string) => {
      promptExistedAtStart = agent.receivedRequests.some(
        (entry) => entry.method === "session/prompt",
      );
      calls.push(`start:${sessionId}`);
    });
    const onPromptSettled = vi.fn((sessionId: string) => {
      calls.push(`settled:${sessionId}`);
    });
    const session = createOwnedSession(client, {
      onPromptStart,
      onPromptSettled,
    });
    await session.initialize();
    const created = await session.newSession("D:/work");
    await session.prompt("开始新轮次");
    const prompt = agent.receivedRequests.find(
      (entry) => entry.method === "session/prompt",
    );
    expect(onPromptStart).toHaveBeenCalledExactlyOnceWith(created.sessionId);
    expect(onPromptSettled).toHaveBeenCalledExactlyOnceWith(created.sessionId);
    expect(prompt?.params.sessionId).toBe(created.sessionId);
    expect(promptExistedAtStart).toBe(false);
    expect(calls).toEqual([
      `start:${created.sessionId}`,
      `settled:${created.sessionId}`,
    ]);
  });
});

describe("TD-08-B08 当前页面上下文", () => {
  it("用户正文保持不变，ACP 提示附加上下文块", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    const session = createOwnedSession(client, {
      onPromptContext: () =>
        Promise.resolve([
          { type: "text", text: "当前页面：https://local.test" },
        ]),
    });
    await session.initialize();
    await session.newSession("D:/work");
    await session.prompt("检查这个页面");
    const request = agent.receivedRequests.find(
      (entry) => entry.method === "session/prompt",
    );
    expect(request?.params.prompt).toEqual([
      { type: "text", text: "检查这个页面" },
      { type: "text", text: "当前页面：https://local.test" },
    ]);
  });
});

describe("TD-04-I02 同会话主子不再建立身份登记", () => {
  it("iCode 子 Agent 通知不生成浏览器参与者生命周期事件", async () => {
    const { client, peer } = createTransportPair();
    const agent = new EchoAgent();
    agent.attach(peer);
    const onParticipantEvent = vi.fn();
    const events: { type?: string; status?: string }[] = [];
    const session = createOwnedSession(client, {
      dialect: createChrysDialect(),
      onParticipantEvent,
    });
    session.onEvent((event) => events.push(event));
    await session.initialize();
    const created = await session.newSession("D:/work");
    for (const notification of [
      {
        method: "_chrys/sub_agent_invocation_start",
        params: {
          sessionId: created.sessionId,
          invocationId: "invocation-a",
          parentCallId: "parent-a",
        },
      },
      {
        method: "_chrys/sub_agent_aborted",
        params: { sessionId: created.sessionId, invocationId: "invocation-a" },
      },
      {
        method: "session/update",
        params: {
          sessionId: created.sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "parent-a",
            status: "completed",
          },
        },
      },
    ]) {
      peer.writeLine(JSON.stringify({ jsonrpc: "2.0", ...notification }));
    }
    await vi.waitFor(() =>
      expect(
        events.some(
          (event) =>
            event.type === "tool_call_update" && event.status === "completed",
        ),
      ).toBe(true),
    );
    expect(onParticipantEvent).not.toHaveBeenCalled();
  });
});

describe("Issue #1089 ACP 重连同步释放旧会话浏览器端点", () => {
  it("AcpSessionPool.recover 在返回前必须等待 onSessionDisposed 完成", async () => {
    const events: string[] = [];
    let finishRevoke!: () => void;
    const revokeGate = new Promise<void>((resolve) => {
      finishRevoke = resolve;
    });
    const connectionPool = new AcpConnectionPool(() => {
      const { client, peer } = createTransportPair();
      const agent = new EchoAgent();
      agent.attach(peer);
      return Promise.resolve(new AcpConnection(client, 2));
    }, undefined, undefined, 1);
    await connectionPool.warm();
    const sessionPool = new AcpSessionPool(connectionPool);
    const session = sessionPool.createSession({
      onSessionDisposed: async () => {
        events.push("revoke:start");
        await revokeGate;
        events.push("revoke:end");
      },
    });
    await session.initialize();
    await session.newSession("D:/work");

    let recoverResolved = false;
    const recovering = sessionPool.recover(session).then(() => {
      recoverResolved = true;
      events.push("recover:done");
    });

    await vi.waitFor(() => expect(events).toContain("revoke:start"));
    expect(recoverResolved).toBe(false);

    finishRevoke();
    await recovering;
    expect(events).toEqual(["revoke:start", "revoke:end", "recover:done"]);
    await connectionPool.shutdown({ force: true });
  });
});
