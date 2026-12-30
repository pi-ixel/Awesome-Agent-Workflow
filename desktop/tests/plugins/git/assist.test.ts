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
