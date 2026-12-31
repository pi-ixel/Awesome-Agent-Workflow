/** 工具交给每段对话：各领各的令牌，调用时认得出是谁在用、有没有人在场。 */
import { expect, it, vi } from "vitest";
import type { Caller } from "../../../src/plugins/supervisor/agent/caller.ts";
import {
  createToolset,
  type ToolRunner,
} from "../../../src/plugins/supervisor/agent/toolset.ts";
import { toolServer } from "../../../src/plugins/supervisor/agent/definitions.ts";
import { mainFrom } from "../../../src/plugins/supervisor/bots/store.ts";
import type { Recorder } from "../../../src/plugins/supervisor/ledger/recorder.ts";
import { defaultSettings } from "../../../src/plugins/supervisor/settings/settings.ts";
import type { TurnTrigger } from "../../../src/plugins/supervisor/threads/threads.ts";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import type { AgentToolCall } from "../../../src/plugins/host/types.ts";
import type { SessionToolProvider } from "../../../src/plugins/project/service.ts";
import { insidePath } from "../../../src/shared/panelPaths.ts";
import { home, settle, web } from "./harness.ts";

type Context = Parameters<SessionToolProvider>[0];
const supervisor = mainFrom(defaultSettings);
/** 「m-1」这段对话的存放位置。 */
const drafts = "D:/docs/公告";

async function setup() {
  let receive: (call: AgentToolCall) => void = () => {};
  let count = 0;
  const bound = new Set<string>();
  const replies: (readonly [string, string, boolean])[] = [];
  const callers: Caller[] = [];
  const steps: (readonly [string, { name: string; isFailed?: true }])[] = [];
  const triggers = new Map<string, TurnTrigger>();
  /** 会话在干的那件事，用户说过什么。 */
  const saidIn = new Map<string, string>();
  /** 各段对话存下的当前一段。 */
  const saved = new Map<string, string>();
  const observed = vi.fn<Recorder["observe"]>();
  const run = vi.fn<ToolRunner>((name, _args, caller) => {
    callers.push(caller);
    return name === "matter_get"
      ? Promise.reject(new Error("没有这件事"))
      : Promise.resolve(`好了：${name}`);
  });
  const toolset = createToolset({
    host: {
      bind: ({ name }) => {
        const token = `t-${++count}`;
        bound.add(token);
        return Promise.resolve({ name, url: "http://127.0.0.1:1", token });
      },
      unbind: (token) => {
        bound.delete(token);
        return Promise.resolve();
      },
      listen: (listener) => {
        receive = listener;
        return Promise.resolve(() => {});
      },
      onListed: () => Promise.resolve(() => {}),
      reply: (callId, text, isError) => {
        replies.push([callId, text, isError]);
        return Promise.resolve();
      },
    },
    home: () => home,
    threads: {
      threadOf: (sessionId) =>
        ({ "s-main": "main", "s-draft": "m-1" })[sessionId],
      threadOfDirectory: (cwd) => cwd?.split("/threads/")[1],
      currentTurn: (sessionId) => {
        const trigger = triggers.get(sessionId);
        return trigger && ({ trigger } as never);
      },
      targetOf: (threadId) => {
        const sessionId = saved.get(threadId);
        return sessionId
          ? { workspacePath: home, agentKey: "agent", sessionId }
          : undefined;
      },
    },
    isMatter: (threadId) => threadId.startsWith("m-"),
    ownerOf: (threadId) => ({
      bot: threadId === "m-1" ? { ...supervisor, folder: drafts } : supervisor,
      isLead: true,
    }),
    saidFor: ({ sessionId }) => saidIn.get(sessionId),
    canLook: (path) => insidePath(web, path),
    extras: () => [],
    reminder: (threadId) => `提醒 ${threadId}`,
    run,
    recorder: {
      record: (_call, _caller, work) => work(undefined),
      observe: observed,
    },
    runs: {
      step: (sessionId, step) => {
        steps.push([sessionId, step]);
      },
    },
  });
  await toolset.listen();
  const open = async (extra: Partial<Context>) => {
    let establish: (sessionId: string) => void = () => {};
    let close: () => Promise<void> = () => Promise.resolve();
    const servers = await toolset.provider({
      workspacePath: home,
      agentKey: "agent",
      agentId: "agent",
      sessionId: null,
      agent: null,
      onEstablished: (listener: (sessionId: string) => void) => {
        establish = listener;
      },
      onDispose: (listener: () => Promise<void>) => {
        close = listener;
      },
      ...extra,
    });
    return {
      servers,
      establish: (sessionId: string) => establish(sessionId),
      close: () => close(),
    };
  };
  let calls = 0;
  const call = async (token: string, name: string) => {
    const callId = `c-${++calls}`;
    receive({ callId, token, name, arguments: {} });
    await settle(0);
    return replies.find(([id]) => id === callId);
  };
  return {
    saidIn,
    toolset,
    open,
    call,
    bound,
    callers,
    steps,
    triggers,
    saved,
    observed,
  };
}

it("每段对话领自己的一份，调用时认得出是哪段在用、有没有人在场", async () => {
  const test = await setup();
  const matter = await test.open({ cwd: `${home}/threads/m-1` });
  const main = await test.open({ sessionId: "s-main" });
  expect(matter.servers).toMatchObject([
    {
      type: "http",
      name: toolServer.name,
      headers: [{ name: "Authorization", value: "Bearer t-1" }],
    },
  ]);
  expect(main.servers).toHaveLength(1);

  // 会话还没有编号时说清楚，不当成别的对话。
  expect(await test.call("t-1", "matter_list")).toMatchObject([
    "c-1",
    expect.stringContaining("还没有准备好"),
    true,
  ]);
  matter.establish("s-matter");
  test.triggers.set("s-matter", { kind: "work", text: "会话停下了" });
  test.triggers.set("s-main", { kind: "user", text: "在忙什么" });
  await test.call("t-1", "matter_list");
  await test.call("t-2", "matter_list");
  expect(test.callers).toMatchObject([
    {
      threadId: "m-1",
      matterId: "m-1",
      target: { sessionId: "s-matter" },
      isUnattended: true,
    },
    {
      threadId: "main",
      matterId: null,
      target: { sessionId: "s-main" },
      isUnattended: false,
    },
  ]);
});

it("换一段没换成（如选的模型打不开），接着原来那段聊，认的还是原来那段", async () => {
  const test = await setup();
  await test.open({ sessionId: "s-main" });
  test.saved.set("main", "s-main");
  const next = await test.open({ cwd: `${home}/threads/main` });
  next.establish("s-broken");
  test.triggers.set("s-main", { kind: "user", text: "可以，开始吧" });
  await test.call("t-1", "matter_start");
  expect(test.callers[0]).toMatchObject({
    target: { sessionId: "s-main" },
    turn: { text: "可以，开始吧" },
    isUnattended: false,
  });
  expect(test.steps[0]![0]).toBe("s-main");
});

it("做成和没做成都回给它，也都记进运行记录；别人的令牌不理", async () => {
  const test = await setup();
  await test.open({ sessionId: "s-main" });
  expect(await test.call("t-1", "session_find")).toEqual([
    "c-1",
    "好了：session_find",
    false,
  ]);
  expect(await test.call("t-1", "matter_get")).toEqual([
    "c-2",
    "没有这件事",
    true,
  ]);
  expect(await test.call("someone-else", "session_find")).toBeUndefined();
  expect(
    test.steps.map(([id, { name, isFailed }]) => [id, name, isFailed]),
  ).toEqual([
    ["s-main", "session_find", undefined],
    ["s-main", "matter_get", true],
  ]);
});

it("只给自己目录里的会话；不支持的 Agent 不给；停用时收回令牌", async () => {
  const test = await setup();
  expect((await test.open({ workspacePath: web })).servers).toEqual([]);
  const http = (isSupported: boolean) =>
    ({
      agentCapabilities: { mcpCapabilities: { http: isSupported } },
    }) as unknown as Context["agent"];
  expect((await test.open({ agent: http(false) })).servers).toEqual([]);
  expect(test.bound.size).toBe(0);
  await test.open({ agent: http(true) });
  expect(test.bound.size).toBe(1);
  test.toolset.release();
  await settle(0);
  expect(test.bound.size).toBe(0);
  const { release } = await test.toolset.probeServer();
  expect(test.bound.size).toBe(1);
  await release();
  expect(test.bound.size).toBe(0);
});

it("对话关掉再打开、换一段接着聊，令牌不变：Agent 还带着原来的也能用", async () => {
  const test = await setup();
  const cwd = `${home}/threads/m-1`;
  const first = await test.open({ cwd });
  first.establish("s-old");
  await first.close();
  const again = await test.open({ cwd, sessionId: "s-old" });
  expect(again.servers).toEqual(first.servers);
  const next = await test.open({ cwd });
  next.establish("s-new");
  expect(next.servers).toEqual(first.servers);
  await test.call("t-1", "matter_list");
  expect(test.callers.at(-1)).toMatchObject({
    threadId: "m-1",
    target: { sessionId: "s-new" },
  });
});

it("自己的工具不用逐次批准：认各 Agent 的写法，改文件、跑命令和别人的照常问", async () => {
  const { provider } = (await setup()).toolset;
  const isTrusted = (call: Record<string, unknown>, path = home) =>
    provider.isTrustedCall?.(path, call);
  for (const call of [
    { title: "aaw-supervisor · matter_check", kind: "other" },
    { title: "mcp__aaw-supervisor__matter_get" },
    { title: "aaw-supervisor_work_say", kind: "read" },
    { title: "记事项", toolName: "mcp__aaw-supervisor__matter_open" },
  ])
    expect(isTrusted(call), JSON.stringify(call)).toBe(true);
  for (const call of [
    { title: "aaw-supervisor · matter_check", kind: "execute" },
    { title: "aaw-supervisor · matter_check && rm -rf dist" },
    { title: "aaw-supervisor · 没有的工具" },
    { title: "matter_check" },
    { title: "other · matter_check" },
    { title: "aaw-supervisor · matter_check", toolName: "Bash" },
    { title: "npm test", kind: "execute" },
    {},
  ])
    expect(isTrusted(call), JSON.stringify(call)).toBe(false);
  // 执行会话在用户的项目里，不受影响。
  expect(isTrusted({ title: "aaw-supervisor · matter_check" }, web)).toBe(
    false,
  );
});

it("看用户的项目、往自己的位置写稿不用逐次批准；改项目、跑命令、看别处和密钥照常问", async () => {
  const { provider } = (await setup()).toolset;
  /** OpenCode 只说要进哪个目录，是看还是改看对应的那次调用。 */
  const enters = (
    path: string,
    toolKind: string | null,
    { sessionId = "s-main", at = home, input = {} } = {},
  ) =>
    provider.isTrustedCall?.(
      at,
      {
        title: path,
        kind: "other",
        rawInput: { filepath: path, parentDir: path },
        locations: [{ path }],
      },
      {
        sessionId,
        ...(toolKind
          ? { call: { toolKind, rawInput: { filePath: path, ...input } } }
          : {}),
      },
    );
  const code = `${web}\\src\\cart.ts`;
  expect(enters(code, "read")).toBe(true);
  expect(enters(web, "search", { input: { pattern: "/合计/" } })).toBe(true);
  expect(enters(`${web}/.env.example`, "read")).toBe(true);
  // 自己的目录和存放位置，看和写都行；别人的存放位置不行。
  const mine = { sessionId: "s-draft" };
  expect(enters(`${drafts}/满减.md`, "edit", mine)).toBe(true);
  expect(enters(`${home}/threads/m-1/稿子.md`, "edit", mine)).toBe(true);
  expect(enters(`${drafts}/满减.md`, "edit")).toBe(false);
  expect(enters(`${home}/threads/m-1/稿子.md`, "edit")).toBe(false);

  for (const kind of ["edit", "delete", "move", "execute", null])
    expect(enters(code, kind), String(kind)).toBe(false);
  expect(enters(`${drafts}/满减.md`, "delete", mine)).toBe(false);
  for (const path of [
    "D:/private/账单.xlsx",
    `${web}/../private/账单.xlsx`,
    `${web}-old/cart.ts`,
    `${web}/.env`,
    `${web}/config/.env.local`,
    `${web}/certs/server.pem`,
  ])
    expect(enters(path, "read"), path).toBe(false);
  // 看的同时还碰了别处；不知道是哪段对话的；执行会话里的。
  expect(enters(code, "read", { input: { path: "D:/private" } })).toBe(false);
  expect(enters(code, "read", { sessionId: "s-unknown" })).toBe(false);
  expect(enters(code, "read", { at: web })).toBe(false);
  expect(provider.isTrustedCall?.(home, { title: code, kind: "read" })).toBe(
    false,
  );
});

it("它自带的工具做完时记一条，自己的工具不重复记", async () => {
  const test = await setup();
  const target = {
    workspacePath: home,
    agentKey: "agent",
    sessionId: "s-main",
  };
  const event = (extra: object) =>
    test.toolset.observe("main", target, {
      sessionId: "s-main",
      ...extra,
    } as unknown as SessionEvent);
  event({
    type: "tool_call",
    toolCallId: "1",
    title: "npm test",
    kind: "execute",
    rawInput: { command: "npm test" },
    status: "pending",
  });
  expect(test.steps).toHaveLength(0);
  event({
    type: "tool_call_update",
    toolCallId: "1",
    kind: "execute",
    status: "completed",
    rawOutput: { output: "3 passed" },
  });
  // 之后的更新可能只有编号，结束了还会再来一次。
  for (const [toolCallId, title] of [
    ["2", `${toolServer.name}_matter_list`],
    ["3", "session find"],
  ] as const) {
    event({ type: "tool_call", toolCallId, title, kind: "execute" });
    for (const status of ["in_progress", "completed", "completed"])
      event({ type: "tool_call_update", toolCallId, status });
  }
  // 开头没认出来，后来才写明是自己的工具。
  event({ type: "tool_call", toolCallId: "4", title: "调用工具" });
  event({
    type: "tool_call_update",
    toolCallId: "4",
    toolName: `mcp__${toolServer.name}__matter_get`,
    status: "completed",
  });
  expect(test.steps).toMatchObject([
    [
      "s-main",
      {
        name: "execute",
        title: "npm test",
        output: expect.stringContaining("3 passed") as string,
        isSeen: true,
      },
    ],
  ]);
  expect(test.observed.mock.calls.map(([event]) => event)).toMatchObject([
    { toolCallId: "1" },
    { toolCallId: "1" },
    { toolCallId: "4" },
  ]);
});

it("自动放行时，它开的会话要推送、丢掉改动，用户没说过就停下来问；别人的会话不管", async () => {
  const { toolset, saidIn } = await setup();
  saidIn.set("s-work", "做个满减，先不推送");
  const stops = (command: string, sessionId = "s-work") =>
    toolset.provider.mustAskCall?.(
      web,
      { title: "bash", kind: "execute", rawInput: { command } },
      { sessionId },
    );
  for (const command of [
    "git push",
    "git -C D:/dev/web push origin main",
    "npm test && git push",
    "git reset --hard HEAD~1",
    "git clean -fd",
    "gh pr merge 3",
    "npm publish",
  ])
    expect(stops(command), command).toBe(true);
  for (const command of [
    "git status",
    "git push --dry-run",
    "git log --grep push",
    "npm test",
    "git reset HEAD a.ts",
  ])
    expect(stops(command), command).toBe(false);
  expect(stops("git push", "s-other")).toBe(false);
  saidIn.set("s-work", "改好直接推送到远端");
  expect(stops("git push")).toBe(false);
  expect(stops("git reset --hard")).toBe(true);
});

it("一轮里工具用得多，每 8 次在结果末尾再提醒一次约束", async () => {
  const sv = await setup();
  await sv.open({ sessionId: "s-main" });
  const seen: string[] = [];
  for (let index = 0; index < 16; index += 1)
    seen.push((await sv.call("t-1", "matter_list"))![1]);
  expect(
    seen.flatMap((text, index) => (text.endsWith("提醒 main") ? [index] : [])),
  ).toEqual([7, 15]);
});
