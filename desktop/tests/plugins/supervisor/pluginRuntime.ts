/** 把整个插件装起来跑：会话、本机文件和工具通道用替身，其余都是正式实现。 */
import { createElement } from "react";
import { render } from "@testing-library/react";
import type { Context } from "cordis";
import { expect, vi } from "vitest";
import type {
  AgentToolCall,
  AgentToolDefinition,
  AgentToolsHost,
} from "../../../src/plugins/host/types.ts";
import type {
  ProjectConversationViewProps,
  SessionToolProvider,
} from "../../../src/plugins/project/service.ts";
import type { Bot } from "../../../src/plugins/supervisor/bots/model.ts";
import type { Matter } from "../../../src/plugins/supervisor/matters/model.ts";
import type {} from "../../../src/plugins/supervisor/service.ts";
import {
  createMemoryDocs,
  type DocStore,
} from "../../../src/plugins/supervisor/storage/docs.ts";
import type {} from "../../../src/plugins/taskBoard/service.ts";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";
import { fakeProject, home, settle, web, type FakeProject } from "./harness.ts";

let sequence = 0;
export const seeded = (extra: Partial<Matter>): Matter => ({
  id: `m-seed${++sequence}`,
  title: "升级依赖",
  goal: "都升到最新",
  criteria: [
    {
      id: "c1",
      text: "测试全过",
      state: "met",
      note: "",
      evidence: { kind: "command", quote: "3 passed", from: "npm test", at: 1 },
    },
  ],
  decisions: [],
  sources: [],
  unsure: [],
  works: [],
  origin: { kind: "user", text: "升级一下" },
  taskId: null,
  result: "",
  changes: [],
  trace: [],
  next: 2,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
export const approved = { at: 1, basis: "开始吧" };

export interface Test {
  readonly ctx: Context;
  readonly fake: FakeProject;
  /** 存下的内容，按种类读。 */
  readonly docs: DocStore;
  /** 这段对话手上有哪些工具。 */
  readonly toolsOf: (
    threadId: string,
  ) => Promise<readonly AgentToolDefinition[]>;
  /** 在某段对话里用一个工具，返回结果。 */
  readonly tool: (
    threadId: string,
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<string>;
}

export async function withRuntime(
  run: (test: Test) => Promise<void>,
  options: {
    readonly matters?: readonly Matter[];
    readonly bots?: readonly Bot[];
    /** 已经说过话的对话，会话编号是 s- 加对话编号。 */
    readonly talked?: readonly string[];
    readonly prepare?: (ctx: Context, fake: FakeProject) => void;
  } = {},
) {
  let ctx!: Context;
  let receive: (call: AgentToolCall) => void = () => {};
  let tokens = 0;
  const providers: SessionToolProvider[] = [];
  const replies = new Map<string, (text: string, isError: boolean) => void>();
  const fake = fakeProject();
  const docs = createMemoryDocs();
  await docs.put(
    "matter",
    (options.matters ?? []).map((matter) => ({
      id: matter.id,
      at: matter.updatedAt,
      state: matter.approved
        ? matter.waiting
          ? "waiting"
          : "active"
        : "discussing",
      data: matter,
    })),
  );
  await docs.put(
    "bot",
    (options.bots ?? []).map((bot) => ({
      id: bot.id,
      at: bot.createdAt,
      data: bot,
    })),
  );
  await docs.put(
    "thread",
    (options.talked ?? []).map((id) => ({
      id,
      at: 1,
      data: {
        id,
        title: id,
        segments: [
          {
            agentId: "agent",
            agentKey: "agent",
            sessionId: `s-${id}`,
            at: 1,
            reason: "",
            hasTalked: true,
          },
        ],
        updatedAt: 1,
      },
    })),
  );
  const lines: string[] = [];
  const given = new Map<string, readonly AgentToolDefinition[]>();
  const agentTools: AgentToolsHost = {
    bind: ({ name, tools }) => {
      const token = `t-${++tokens}`;
      given.set(token, tools);
      return Promise.resolve({ name, url: "http://127.0.0.1:1", token });
    },
    unbind: () => Promise.resolve(),
    listen: (listener) => {
      const previous = receive;
      receive = (call) => {
        previous(call);
        listener(call);
      };
      return Promise.resolve(() => {});
    },
    reply: (callId, text, isError) => {
      replies.get(callId)?.(text, isError);
      return Promise.resolve();
    },
  };
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: async () => {} },
    undefined,
    (context) => {
      ctx = context;
      Object.assign(context.host, {
        agentTools,
        supervisorDocs: docs,
        supervisorLedger: {
          home: (id?: string) =>
            Promise.resolve(id ? `${home}/threads/${id}` : home),
          append: (line: string) => {
            lines.push(line);
            return Promise.resolve();
          },
          read: () => Promise.resolve({ lines, hasMore: false }),
        },
      });
      // 证据都从打开着的会话里找，本机记录里什么都没有。
      if (context.host.sessionRecords)
        Object.assign(context.host.sessionRecords, {
          findQuote: () => Promise.resolve([]),
          toolCalls: () => Promise.resolve({ calls: [], total: 0 }),
        });
      // 会话视图只放它外面接上的那一屏，消息流有自己的测试。
      context.provide("projectViews", {
        ConversationView: ({ tail }: ProjectConversationViewProps) =>
          createElement("div", null, tail),
      });
      options.prepare?.(context, fake);
      const { sessions, conversation } = context.project;
      const from = fake.service.sessions;
      vi.spyOn(sessions, "registerSessionTools").mockImplementation(
        (provider) => {
          providers.push(provider);
          return () => {};
        },
      );
      vi.spyOn(sessions, "openPluginSession").mockImplementation((request) =>
        from.openPluginSession(request),
      );
      vi.spyOn(sessions, "pluginSessionReady").mockResolvedValue();
      vi.spyOn(sessions, "readLiveSession").mockImplementation((target) =>
        from.readLiveSession!(target),
      );
      vi.spyOn(sessions, "watchTurns").mockImplementation((target, listener) =>
        from.watchTurns(target, listener),
      );
      vi.spyOn(sessions, "watchEvents").mockImplementation(() => () => {});
      vi.spyOn(sessions, "openSessionFromEntry").mockResolvedValue();
      vi.spyOn(conversation, "readDoing").mockReturnValue(undefined);
      vi.spyOn(conversation, "send").mockImplementation((...args) =>
        fake.service.conversation.send(...args),
      );
      vi.spyOn(conversation, "cancel").mockImplementation((target) =>
        fake.service.conversation.cancel(target),
      );
    },
  );
  let calls = 0;
  const bound = new Map<string, string>();
  /** 领到的令牌写在请求头里。 */
  async function tokenOf(threadId: string): Promise<string> {
    const known = bound.get(threadId);
    if (known) return known;
    for (const provider of providers) {
      const [server] = await provider({
        workspacePath: home,
        cwd: `${home}/threads/${threadId}`,
        agentKey: "agent",
        agentId: "agent",
        // 还没打开过的对话，先给它一个会话。
        sessionId: fake.opened.some(({ cwd }) =>
          cwd?.endsWith(`/threads/${threadId}`),
        )
          ? null
          : `s-${threadId}`,
        agent: null,
      });
      const header =
        server && "headers" in server ? server.headers[0]?.value : undefined;
      if (header) bound.set(threadId, header.replace("Bearer ", ""));
    }
    return bound.get(threadId)!;
  }
  const tool: Test["tool"] = async (threadId, name, args = {}) => {
    const token = await tokenOf(threadId);
    const callId = `call-${++calls}`;
    const result = new Promise<string>((resolve, reject) =>
      replies.set(callId, (text, isError) =>
        isError ? reject(new Error(text)) : resolve(text),
      ),
    );
    receive({ callId, token, name, arguments: args });
    return result;
  };
  try {
    await runtime.ready;
    ctx.project.projects.togglePinned(web);
    await vi.waitFor(() =>
      expect(ctx.supervisor.matters.getState().isLoaded).toBe(true),
    );
    await settle();
    const toolsOf = async (threadId: string) =>
      given.get(await tokenOf(threadId)) ?? [];
    await run({ ctx, fake, docs, tool, toolsOf });
  } finally {
    ctx.project.projects.togglePinned(web);
    await runtime.shutdown();
  }
}

export const items = (ctx: Context) => ctx.supervisor.matters.getState().items;
export const entryOf = (ctx: Context, section: string) =>
  ctx.workbench.getSnapshot().sidebar.find(({ id }) => id === section)!;
export const show = (ctx: Context, section: string) =>
  render(createElement(entryOf(ctx, section).WorkArea!, { project: null }));
