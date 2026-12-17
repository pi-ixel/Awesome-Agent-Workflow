import { expect, it, vi } from "vitest";
import {
  createSessionTools,
  restoreSetup,
} from "../../../../src/plugins/project/sessions/sessionTools.ts";

it("多目录在恢复提交前建立一次本地记录，过期恢复不能确认，普通打开无额外回调", async () => {
  let current = true;
  const establish = vi.fn(() => Promise.resolve());
  const plain = restoreSetup("other", { servers: [], establish }, () => true);
  expect(plain.options).toEqual({});
  const staged = restoreSetup(
    "original",
    {
      servers: [],
      additionalDirectories: ["/work/related", "/notes"],
      establish,
    },
    () => current,
  );
  await staged.options.beforeRestoreCommit?.();
  expect(establish).toHaveBeenCalledWith("original");
  await staged.establish();
  expect(establish).toHaveBeenCalledOnce();
  current = false;
  await expect(staged.establish()).rejects.toThrow("恢复已失效");
});

const context = {
  workspacePath: "D:/p",
  agentKey: "a",
  agentId: "chrys",
  sessionId: "s-1",
  agent: null,
};
const tool = (name: string) => ({
  name,
  command: `${name}.exe`,
  args: [],
  env: [],
});

it("collects tools from every provider and stops asking a provider once it is unregistered", async () => {
  const tools = createSessionTools({ warn: vi.fn() } as never);
  const stop = tools.register(() => [tool("a")]);
  tools.register(({ sessionId }) =>
    Promise.resolve(sessionId === "s-1" ? [tool("b")] : []),
  );
  expect((await tools.resolve(context)).servers).toEqual([
    tool("a"),
    tool("b"),
  ]);
  stop();
  expect((await tools.resolve(context)).servers).toEqual([tool("b")]);
  expect(
    (await tools.resolve({ ...context, sessionId: null })).servers,
  ).toEqual([]);
});

it("keeps opening the session when one provider fails, and logs it", async () => {
  const warn = vi.fn();
  const tools = createSessionTools({ warn } as never);
  tools.register(() => {
    throw new Error("broken");
  });
  tools.register(() => [tool("ok")]);
  expect((await tools.resolve(context)).servers).toEqual([tool("ok")]);
  expect(warn).toHaveBeenCalledWith(
    "会话附加工具获取失败",
    expect.objectContaining({ reason: "broken" }),
  );
});

it("publishes only the established attempt using the assigned session ID", async () => {
  const tools = createSessionTools({ warn: vi.fn() } as never);
  const notify = vi.fn();
  tools.register(({ onEstablished }) => {
    onEstablished?.(notify);
    return [];
  });
  await tools.resolve({ ...context, sessionId: null });
  const established = await tools.resolve({ ...context, sessionId: null });
  expect(notify).not.toHaveBeenCalled();
  await established.establish("new-id");
  await established.establish("duplicate");
  expect(notify.mock.calls).toEqual([["new-id"]]);
});

it.each(["missing", "failed", "partial"])(
  "本机远程 MCP 绑定异常时阻断派发并释放已分配工具 %s",
  async (mode) => {
    const tools = createSessionTools({ warn: vi.fn() } as never);
    const workspacePath = "//aaw-remote/my-server/repo";
    const release = vi.fn(() => Promise.resolve());
    const unbind = vi.fn(() => Promise.resolve());
    const notify = vi.fn();
    tools.register(({ onDispose }) => {
      onDispose?.(release);
      return [tool("unrelated")];
    });
    if (mode !== "missing")
      tools.register(({ onDispose, onRemoteScopeBound }) => {
        onDispose?.(unbind);
        onRemoteScopeBound?.();
        if (mode === "failed") throw new Error("连接失败");
        return [tool("primary")];
      });
    await expect(
      tools.resolve({
        ...context,
        workspacePath,
        relatedProjects:
          mode === "partial" ? ["//aaw-remote/another/repo"] : [],
        onRemoteScopeBound: notify,
      }),
    ).rejects.toThrow("本机 MCP");
    expect(notify).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(unbind).toHaveBeenCalledTimes(mode === "missing" ? 0 : 1);
  },
);

it("单根远程项目的本机 MCP 绑定成功后才允许新建会话", async () => {
  const tools = createSessionTools({ warn: vi.fn() } as never);
  const notify = vi.fn();
  const unbind = vi.fn(() => Promise.resolve());
  tools.register(({ onDispose, onRemoteScopeBound }) => {
    onDispose?.(unbind);
    onRemoteScopeBound?.();
    return [tool("remote")];
  });
  const result = await tools.resolve({
    ...context,
    workspacePath: "//aaw-remote/host/repo",
    onRemoteScopeBound: notify,
  });
  expect(notify).toHaveBeenCalledOnce();
  expect(result.servers).toEqual([tool("remote")]);
  await result.dispose?.();
  expect(unbind).toHaveBeenCalledOnce();
});
