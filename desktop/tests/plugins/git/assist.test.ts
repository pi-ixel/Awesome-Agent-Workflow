import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";
import { codeAgentAdapter as adapter } from "../../../src/plugins/agents/enhancements/codeagent/adapter.ts";
import { RuntimeConnections } from "../../../src/plugins/acpRuntime/sessions/connections.ts";
import { DesktopAcpConnection } from "../../../src/plugins/acpConnection/lifecycle/connectionService.ts";
import { createLogger } from "../../../src/shared/logging/logger.ts";
import { it, expect, vi } from "vitest";
import { gitAssistant } from "../../../src/plugins/git/repository/assist.ts";
it("独立调用当前 Agent，拒绝权限，释放会话和临时目录", async () => {
  const dispose = vi.fn(),
    release = vi.fn();
  let emit: (e: unknown) => void = () => {};
  const session = {
    initialize: () => Promise.resolve({}),
    newSession: vi.fn(),
    sessionId: "new",
    onEvent: (cb: typeof emit) => {
      emit = cb;
      return () => {};
    },
    prompt: () => {
      emit({ type: "agent_message_chunk", text: "fix: 修正" });
      return Promise.resolve({ stopReason: "end_turn" });
    },
  };
  const openIsolated = vi
    .fn<
      (
        a: unknown,
        b: unknown,
        c: { onPermissionRequest: () => Promise<unknown> },
      ) => Promise<{ session: typeof session; dispose: typeof dispose }>
    >()
    .mockResolvedValue({ session, dispose });
  const assist = gitAssistant(
    {
      agents: { resolve: () => ({ id: "current" }), buildLaunch: () => ({}) },
      agentRuntime: { openIsolated },
      host: {
        git: {
          action: (_: string, a: { release?: string }) =>
            Promise.resolve(
              a.release ? release(a.release) : { text: "empty", token: "abc" },
            ),
        },
      },
    } as never,
    () => ({}),
  );
  expect(await assist("diff", new AbortController().signal)).toBe("fix: 修正");
  expect(session.newSession.mock.calls[0]?.[0]).toBe("empty");
  expect(await openIsolated.mock.calls[0]![2].onPermissionRequest()).toEqual({
    outcome: "cancelled",
  });
  expect(dispose).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledWith("abc");
});

it("初始化时取消会立即释放独立连接，迟到的成功响应不会继续建会话", async () => {
  const controller = new AbortController();
  const dispose = vi.fn(),
    newSession = vi.fn(),
    release = vi.fn();
  let ready!: () => void;
  const started = new Promise<void>((r) => {
    ready = r;
  });
  let finish!: () => void;
  const pending = new Promise<void>((r) => {
    finish = r;
  });
  const session = {
    initialize: () => {
      ready();
      return pending;
    },
    cancel: vi.fn(),
    newSession,
    onEvent: () => () => {},
  };
  const assist = gitAssistant(
    {
      agents: { resolve: () => ({}), buildLaunch: () => ({}) },
      agentRuntime: {
        openIsolated: () => Promise.resolve({ session, dispose }),
      },
      host: {
        git: {
          action: (_: string, a: { release?: string }) =>
            Promise.resolve(
              a.release ? release(a.release) : { text: "tmp", token: "x" },
            ),
        },
      },
    } as never,
    () => ({}),
  );
  const operation = assist("test", controller.signal);
  await started;
  controller.abort();
  const count = dispose.mock.calls.length;
  finish();
  await expect(operation).rejects.toMatchObject({ name: "AbortError" });
  expect(count).toBe(1);
  expect(newSession).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it.each(["持续生成", "无进度", "手动停止", "普通 Git"])(
  "CodeAgent 独立会话的超时策略：%s",
  async (scenario) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const peer = standardAcpPeer();
    const log = createLogger("acp");
    const base = new DesktopAcpConnection({} as never, { logger: log });
    const agents = {
      resolve: () => adapter,
      buildLaunch: () => adapter.buildLaunch({ workspacePath: null }),
      openTransport: () => Promise.resolve(peer.client),
    };
    const runtime = new RuntimeConnections(base, agents as never, log);
    const action = vi
      .fn()
      .mockResolvedValue({ text: "D:/temp", token: "test" });
    const assist = gitAssistant(
      { agents, agentRuntime: runtime, host: { git: { action } } } as never,
      () => ({}),
    );
    const controller = new AbortController();
    const onProgress = vi.fn();
    const update = (sessionUpdate: string, text: string) =>
      peer.update({ sessionUpdate, content: { type: "text", text } });
    let finish!: (result: { stopReason: string }) => void;
    peer.handlers.set(
      "session/prompt",
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    try {
      const task = assist(
        "diff",
        controller.signal,
        scenario === "普通 Git"
          ? undefined
          : { kind: "inspection", onProgress },
      );
      const outcome = task.catch((cause: unknown) => cause);
      await vi.advanceTimersByTimeAsync(0);
      if (scenario === "普通 Git") {
        await vi.advanceTimersByTimeAsync(90000);
        await expect(task).rejects.toThrow("90000ms 内应答 session/prompt");
        expect(onProgress).not.toHaveBeenCalled();
        return;
      }
      expect(onProgress).toHaveBeenLastCalledWith("waiting");
      if (scenario === "手动停止") {
        controller.abort();
        await vi.advanceTimersByTimeAsync(16000);
        expect(await outcome).toMatchObject({ name: "AbortError" });
      } else {
        await vi.advanceTimersByTimeAsync(250000);
        update("agent_thought_chunk", "分析中");
        await vi.advanceTimersByTimeAsync(250000);
        expect(onProgress).toHaveBeenLastCalledWith("thinking");
        if (scenario === "持续生成") {
          update("agent_message_chunk", "[]");
          await vi.advanceTimersByTimeAsync(250000);
          expect(onProgress).toHaveBeenLastCalledWith("writing");
          finish({ stopReason: "end_turn" });
          await vi.advanceTimersByTimeAsync(0);
          expect(await outcome).toBe("[]");
        } else {
          update("agent_message_chunk", "");
          await vi.advanceTimersByTimeAsync(49999);
          expect(action).toHaveBeenCalledTimes(1);
          await vi.advanceTimersByTimeAsync(16001);
          await expect(task).rejects.toThrow("连续 5 分钟");
        }
      }
      expect(action).toHaveBeenLastCalledWith("", {
        kind: "assistWorkspace",
        release: "test",
      });
    } finally {
      vi.useRealTimers();
      await runtime.close({ force: true });
      await base.shutdown();
    }
  },
);
