/**
 * 会话自带的工作流工具（ADR 042）：每个会话新建时就带上，和任务看板等工具走
 * 同一个本机端点；Agent 调用时按令牌认出会话，交给引擎执行。
 */
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import type {
  AgentToolCall,
  AgentToolsHost,
} from "../../../src/plugins/host/types.ts";
import type { SessionToolContext } from "../../../src/plugins/project/service.ts";
import { workflowToolSet } from "../../../src/plugins/workflow/sessionHost/toolDefinitions.ts";
import {
  createWorkflowTools,
  type WorkflowToolsDeps,
} from "../../../src/plugins/workflow/sessionHost/sessionTools.ts";

const text = (value: string, isError = false) => ({
  content: [{ type: "text", text: value }],
  ...(isError ? { isError } : {}),
});
const target = (sessionId: string) => ({
  workspacePath: "D:/repo",
  agentKey: "chrys",
  sessionId,
});

function setup(
  options: Partial<Pick<WorkflowToolsDeps, "call" | "isExcluded">> = {},
) {
  let count = 0;
  let receive: (call: AgentToolCall) => void = () => {};
  let listed: (token: string) => void = () => {};
  const replies: [string, string, boolean][] = [];
  const unbind = vi.fn<AgentToolsHost["unbind"]>(() => Promise.resolve());
  const call = vi.fn<WorkflowToolsDeps["call"]>(
    options.call ?? (() => Promise.resolve(text("好了"))),
  );
  const host: AgentToolsHost = {
    bind: ({ name }) =>
      Promise.resolve({
        name,
        url: "http://127.0.0.1:1/mcp",
        token: `t-${++count}`,
      }),
    unbind,
    listen: (listener) => {
      receive = listener;
      return Promise.resolve(() => {});
    },
    onListed: (listener) => {
      listed = listener;
      return Promise.resolve(() => {});
    },
    reply: (callId, value, isError) => {
      replies.push([callId, value, isError]);
      return Promise.resolve();
    },
  };
  const tools = createWorkflowTools({
    host,
    call,
    ...(options.isExcluded ? { isExcluded: options.isExcluded } : {}),
    logger: { warn: () => {} },
  });
  /** 像会话层那样要一次工具；返回会话建好、关闭时要做的事。 */
  const open = async (context: Record<string, unknown> = {}) => {
    let established: ((id: string) => void) | undefined;
    let dispose: (() => Promise<void>) | undefined;
    const servers = await tools.provider({
      workspacePath: "D:/repo",
      agentKey: "chrys",
      agentId: "chrys",
      sessionId: null,
      agent: null,
      onEstablished: (listener: (id: string) => void) => {
        established = listener;
      },
      onDispose: (listener: () => Promise<void>) => {
        dispose = listener;
      },
      ...context,
    } as unknown as SessionToolContext);
    return {
      servers,
      establish: (id: string) => established?.(id),
      dispose: () => dispose?.(),
    };
  };
  return {
    tools,
    call,
    unbind,
    replies,
    open,
    receive: (request: AgentToolCall) => receive(request),
    list: (token: string) => listed(token),
  };
}

it("新建会话就带上工具；Agent 明确不支持 HTTP、或在插件私有工作区时不给", async () => {
  const h = setup({ isExcluded: (path) => path === "D:/private" });
  const { servers, establish } = await h.open();
  expect(servers).toEqual([
    {
      type: "http",
      name: "aaw-workflow-result",
      url: "http://127.0.0.1:1/mcp",
      headers: [{ name: "Authorization", value: "Bearer t-1" }],
    },
  ]);
  expect(h.tools.isEquipped(target("s-1"))).toBe(false);
  establish("s-1");
  expect(h.tools.isEquipped(target("s-1"))).toBe(true);
  expect(
    (
      await h.open({
        agent: { agentCapabilities: { mcpCapabilities: { http: false } } },
      })
    ).servers,
  ).toEqual([]);
  expect((await h.open({ workspacePath: "D:/private" })).servers).toEqual([]);
});

it("同一个会话重新打开时沿用原来的令牌：不换工具的 Agent 手里的仍然有效", async () => {
  const h = setup();
  const first = await h.open();
  first.establish("s-1");
  await first.dispose();
  const again = await h.open({ sessionId: "s-1" });
  expect(again.servers).toEqual(first.servers);
  expect(h.unbind).not.toHaveBeenCalled();
  // 没建成的会话收回令牌。
  const failed = await h.open();
  await failed.dispose();
  expect(h.unbind).toHaveBeenCalledWith("t-2");
});

it("调用按令牌认出会话并交给引擎，原样带回结果；别的插件的令牌不理", async () => {
  const h = setup();
  await h.tools.listen();
  (await h.open()).establish("s-1");
  const request = {
    callId: "c-1",
    token: "t-1",
    name: "submit_workflow_result",
    arguments: { result: { status: "ready" } },
  };
  h.receive({ ...request, callId: "c-0", token: "别人的" });
  h.receive(request);
  await vi.waitFor(() => expect(h.replies).toEqual([["c-1", "好了", false]]));
  expect(h.call).toHaveBeenCalledTimes(1);
  expect(h.call.mock.calls[0]?.[0]).toMatchObject(target("s-1"));
  expect(h.call.mock.calls[0]?.slice(1)).toEqual([
    "submit_workflow_result",
    { result: { status: "ready" } },
  ]);
});

it("引擎说结果不对、或引擎不可用时，Agent 收到原因", async () => {
  const h = setup();
  await h.tools.listen();
  (await h.open()).establish("s-1");
  h.call.mockResolvedValueOnce(text("缺少 evidence", true));
  h.receive({
    callId: "c-1",
    token: "t-1",
    name: "submit_workflow_result",
    arguments: {},
  });
  await vi.waitFor(() => expect(h.replies).toHaveLength(1));
  h.call.mockRejectedValueOnce(new Error("工作流服务请求超时"));
  h.receive({
    callId: "c-2",
    token: "t-1",
    name: "get_workflow_step",
    arguments: {},
  });
  await vi.waitFor(() => expect(h.replies).toHaveLength(2));
  expect(h.replies).toEqual([
    ["c-1", "缺少 evidence", true],
    ["c-2", "工作流工具暂时不可用：工作流服务请求超时", true],
  ]);
});

it("记下 Agent 读没读过工具清单；SDK 模式看不出来，当作读过", async () => {
  const h = setup();
  await h.tools.listen();
  (await h.open()).establish("s-1");
  expect(h.tools.hasListed(target("s-1"))).toBe(false);
  h.list("t-1");
  expect(h.tools.hasListed(target("s-1"))).toBe(true);
  (await h.open({ runtimeId: "sdk" })).establish("s-2");
  expect(h.tools.hasListed(target("s-2"))).toBe(true);
});

it("插件停用时收回全部令牌", async () => {
  const h = setup();
  (await h.open()).establish("s-1");
  await h.open();
  h.tools.release();
  expect(h.unbind.mock.calls.map(([token]) => token)).toEqual(["t-1", "t-2"]);
  expect(h.tools.isEquipped(target("s-1"))).toBe(false);
});

it("给会话的工具名单与引擎能执行的一致，SDK 模式也放行这组工具", () => {
  const engine = readFileSync(
    "workflow-engine-rs/src/result_channel.rs",
    "utf8",
  );
  const list = engine.slice(
    engine.indexOf("\nfn tools("),
    engine.indexOf("\nfn artifact_call("),
  );
  const names = [...list.matchAll(/\{"name":"(\w+)"/g)].map(([, name]) => name);
  const pool = readFileSync("workflow-engine-rs/src/question_pool.rs", "utf8");
  const allowed =
    /const \w+: \[&str; \d+\] = \[([^\]]+)\]|for name in \[([^\]]+)\]|\[\s*"add_questions",([^\]]+)\]/.exec(
      pool,
    );
  const poolNames = [...(allowed?.[0] ?? "").matchAll(/"(\w+)"/g)].map(
    ([, name]) => `aaw_pool_${name}`,
  );
  expect(poolNames).toHaveLength(4);
  expect(workflowToolSet.tools.map(({ name }) => name).sort()).toEqual(
    [...names, ...poolNames].sort(),
  );
  const sdk = readFileSync("src-tauri/src/codeagent_sdk/mod.rs", "utf8");
  expect(sdk.slice(sdk.indexOf("fn shared_tools("))).toContain(
    `"${workflowToolSet.name}"`,
  );
});
