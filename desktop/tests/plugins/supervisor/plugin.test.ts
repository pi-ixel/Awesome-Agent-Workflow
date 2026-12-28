/** 插件装起来之后：看板、侧栏、工作流和事项连在一起，只模拟会话和本机文件。 */
import { createElement } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Context } from "cordis";
import { beforeEach, expect, it, vi, type Mock } from "vitest";
import type {
  AgentToolCall,
  AgentToolsHost,
} from "../../../src/plugins/host/types.ts";
import { friendlyWorkflowTool } from "../../../src/plugins/project/conversation/ui/workflowToolLabel.ts";
import type {
  ProjectConversationViewProps,
  SessionToolProvider,
} from "../../../src/plugins/project/service.ts";
import type { Matter } from "../../../src/plugins/supervisor/matters/model.ts";
import type {} from "../../../src/plugins/supervisor/service.ts";
import { createMemoryDocs } from "../../../src/plugins/supervisor/storage/docs.ts";
import type {} from "../../../src/plugins/taskBoard/service.ts";
import type {} from "../../../src/plugins/workflow/service.ts";
import { installWorkbench as installWorkflowWorkbench } from "../../../src/plugins/workflow/index.ts";
import { isSessionInView } from "../../../src/plugins/workflow/ui/workbench.tsx";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";
import { workflowSummary } from "../workflow/helpers.ts";
import {
  fakeProject,
  home,
  replied,
  said,
  settle,
  web,
  type FakeProject,
} from "./harness.ts";

beforeEach(() => {
  for (const key of Object.keys(localStorage))
    if (/task-board|supervisor/.test(key)) localStorage.removeItem(key);
});

let sequence = 0;
const seeded = (extra: Partial<Matter>): Matter => ({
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
const approved = { at: 1, basis: "开始吧" };

interface Test {
  readonly ctx: Context;
  readonly fake: FakeProject;
  /** 在某段对话里用一个工具，返回结果。 */
  readonly tool: (
    threadId: string,
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<string>;
}

async function withRuntime(
  run: (test: Test) => Promise<void>,
  options: {
    readonly matters?: readonly Matter[];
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
  const lines: string[] = [];
  const agentTools: AgentToolsHost = {
    bind: ({ name }) =>
      Promise.resolve({
        name,
        url: "http://127.0.0.1:1",
        token: `t-${++tokens}`,
      }),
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
    },
  );
  let calls = 0;
  const bound = new Map<string, string>();
  const tool: Test["tool"] = async (threadId, name, args = {}) => {
    let token = bound.get(threadId);
    if (!token) {
      for (const provider of providers) {
        const [server] = await provider({
          workspacePath: home,
          cwd: `${home}/threads/${threadId}`,
          agentKey: "agent",
          agentId: "agent",
          sessionId: fake.opened.length ? null : "s-main",
          agent: null,
        });
        if (server) token = `t-${tokens}`;
      }
      bound.set(threadId, token!);
    }
    const callId = `call-${++calls}`;
    const result = new Promise<string>((resolve, reject) =>
      replies.set(callId, (text, isError) =>
        isError ? reject(new Error(text)) : resolve(text),
      ),
    );
    receive({ callId, token: token!, name, arguments: args });
    return result;
  };
  try {
    await runtime.ready;
    ctx.project.projects.togglePinned(web);
    await vi.waitFor(() =>
      expect(ctx.supervisor.matters.getState().isLoaded).toBe(true),
    );
    await settle();
    await run({ ctx, fake, tool });
  } finally {
    ctx.project.projects.togglePinned(web);
    await runtime.shutdown();
  }
}

const taskIn = (ctx: Context, id: string) =>
  ctx.taskBoard.store.getState().tasks.find((task) => task.id === id);
const items = (ctx: Context) => ctx.supervisor.matters.getState().items;
const entryOf = (ctx: Context, section: string) =>
  ctx.workbench.getSnapshot().sidebar.find(({ id }) => id === section)!;
const show = (ctx: Context, section: string) =>
  render(createElement(entryOf(ctx, section).WorkArea!, { project: null }));

it("待办交给 Supervisor：记成事项并在它自己的对话里谈，做完后待办一起完成", async () => {
  await withRuntime(async ({ ctx, fake, tool }) => {
    const taskId = await ctx.taskBoard.create({
      title: "修复登录超时",
      notes: "看 auth 模块",
      project: web,
    });
    const view = show(ctx, "task-board");
    try {
      const todo = screen.getByRole("region", { name: "待办" });
      await userEvent.click(
        within(todo).getByRole("button", { name: "交给 Supervisor" }),
      );
      await screen.findByRole("button", { name: "事项：商量中" });
      const [matter] = items(ctx);
      expect(matter).toMatchObject({
        title: "修复登录超时",
        goal: "看 auth 模块",
        taskId,
        origin: { kind: "task" },
      });
      const { id } = matter!;
      // 只是开始谈，没有派出任何会话。
      await waitFor(() => expect(fake.sent).toHaveLength(1));
      expect(fake.opened.map(({ cwd }) => cwd)).toEqual([
        `${home}/threads/${id}`,
      ]);
      expect(fake.sent[0]!.text).toContain("看 auth 模块");
      expect(taskIn(ctx, taskId)?.column).toBe("todo");

      const sessionId = fake.sent[0]!.sessionId;
      await act(async () => {
        await tool(id, "matter_update", {
          id,
          criteria: [{ text: "登录 30 秒内不超时" }],
          works: [{ title: "修超时", task: "修复登录超时", project: web }],
        });
        fake.reply(sessionId, "要开始吗");
        fake.add(sessionId, said("可以，开始"));
        await tool(id, "matter_start", { id, userSaid: "可以，开始" });
        await settle();
      });
      expect(taskIn(ctx, taskId)?.column).toBe("doing");
      await userEvent.click(screen.getByRole("button", { name: /^事项：/ }));
      expect(ctx.workbench.navigation.getState().sidebarId).toBe("supervisor");
    } finally {
      view.unmount();
    }
  });
});

it("执行会话停下后记下用的 Agent 和模型；设置里能加一类先问他的事", async () => {
  await withRuntime(async ({ ctx, fake, tool }) => {
    const view = show(ctx, "supervisor");
    const sidebar = render(
      createElement(entryOf(ctx, "supervisor").View, { project: null }),
    );
    try {
      await waitFor(() => expect(fake.opened).toHaveLength(1));
      await act(async () => {
        await tool("main", "matter_open", {
          title: "满减",
          goal: "满 300 减 50",
          criteria: ["满 300 减 50"],
          request: "做个满减",
          works: [{ title: "写满减", task: "实现满减", project: web }],
        });
        const { id } = items(ctx)[0]!;
        fake.add("s-1", said("可以，开始"));
        await tool("main", "matter_start", { id, userSaid: "可以，开始" });
        await settle();
        fake.reply(items(ctx)[0]!.works[0]!.session!.sessionId, "做完了");
        await settle();
      });
      await waitFor(
        () => expect(items(ctx)[0]!.works[0]!.environment).toBeDefined(),
        { timeout: 5000 },
      );
      await userEvent.click(
        within(sidebar.container).getByRole("button", { name: "设置" }),
      );
      const block = await within(view.container).findByRole("region", {
        name: "需要你确认的事项",
      });
      await userEvent.type(within(block).getByRole("combobox"), "发版{Enter}");
      expect(
        await within(block).findByRole("group", { name: "发版" }),
      ).toBeDefined();
      expect(await tool("main", "ledger_list")).toContain("、发版。");
    } finally {
      sidebar.unmount();
      view.unmount();
    }
  });
});

it("汇报箱集中显示待处理事项；提示点开看过就灭，那件事仍在等他，标为完成才算做完", async () => {
  const waiting = {
    kind: "review",
    text: "看一下结果",
    result: "都升好了，测试通过",
    at: 1,
  } as const;
  const first = seeded({
    title: "第一步",
    approved,
    waiting,
    isUnseen: true,
  });
  const second = seeded({
    title: "第二步",
    approved,
    waiting: { ...waiting, at: 2 },
    isUnseen: true,
  });
  localStorage.setItem("aaw-desktop/supervisor-view.v1", "");
  await withRuntime(
    async ({ ctx }) => {
      const view = show(ctx, "supervisor");
      const sidebar = render(
        createElement(entryOf(ctx, "supervisor").View, { project: null }),
      );
      const { unread } = entryOf(ctx, "supervisor");
      const openInbox = () =>
        userEvent.click(
          within(sidebar.container).getByRole("button", { name: /^汇报箱/ }),
        );
      const inbox = () =>
        within(view.container).findByRole("region", { name: "汇报箱" });
      try {
        expect(unread?.getCount()).toBe(2);
        // 主对话不再内嵌待办卡片，切到独立汇报箱后两件待验收都在。
        await openInbox();
        const box = await inbox();
        await waitFor(() => expect(box.textContent).toContain("第一步"));
        expect(box.textContent).toContain("第二步");

        const row = within(sidebar.container).getByRole("button", {
          name: /第一步/,
        });
        await userEvent.click(row);
        await waitFor(() => expect(unread?.getCount()).toBe(1));
        expect(items(ctx).find(({ id }) => id === first.id)?.waiting).toEqual(
          waiting,
        );
        await userEvent.click(
          within(view.container).getByRole("button", { name: "更多" }),
        );
        await userEvent.click(
          await screen.findByRole("menuitem", { name: "标为完成" }),
        );
        await waitFor(() =>
          expect(items(ctx).find(({ outcome }) => outcome)).toMatchObject({
            id: first.id,
            outcome: "completed",
            result: "都升好了，测试通过",
          }),
        );
        await openInbox();
        await waitFor(async () => {
          const updated = await inbox();
          expect(updated.textContent).not.toContain("第一步");
          expect(updated.textContent).toContain("第二步");
        });
      } finally {
        sidebar.unmount();
        view.unmount();
      }
    },
    { matters: [first, second] },
  );
});

it("上次看到一半应用就关了，打开后接着看；在等用户的不动", async () => {
  const idle = seeded({ approved });
  const waiting = seeded({
    approved,
    waiting: { kind: "question", text: "用哪个版本", at: 1 },
  });
  await withRuntime(
    async ({ fake }) => {
      await waitFor(() => expect(fake.sent).toHaveLength(1));
      expect(fake.opened[0]!.cwd).toBe(`${home}/threads/${idle.id}`);
      expect(fake.sent[0]!.display).toMatchObject({
        visible: "应用重新打开了，接着看这件事",
        isNotice: true,
      });
    },
    { matters: [idle, waiting] },
  );
});

it("申请许可时显示在汇报箱里，点了之后在同一段对话里接着往下做", async () => {
  await withRuntime(async ({ ctx, fake, tool }) => {
    const view = show(ctx, "supervisor");
    const sidebar = render(
      createElement(entryOf(ctx, "supervisor").View, { project: null }),
    );
    try {
      await waitFor(() => expect(fake.opened).toHaveLength(1));
      const sessionId = "s-1";
      fake.add(sessionId, said("帮我建个分支"), replied("好"));
      await act(async () => {
        await tool("main", "ledger_request_permission", {
          action: "建分支",
          reason: "要在新分支上改",
          project: web,
        });
        await settle();
      });
      expect(entryOf(ctx, "supervisor").unread?.getCount()).toBe(1);
      await userEvent.click(
        within(sidebar.container).getByRole("button", { name: /^汇报箱/ }),
      );
      await userEvent.click(
        (await screen.findAllByRole("button", { name: "允许一次" }))[0]!,
      );
      await waitFor(() => expect(fake.sent).toHaveLength(1));
      expect(fake.sent[0]!.sessionId).toBe(sessionId);
      expect(fake.sent[0]!.text).toContain("允许：建分支");
      expect(fake.sent[0]!.text).toContain("只这一次");
    } finally {
      sidebar.unmount();
      view.unmount();
    }
  });
});

it("工作流比 Supervisor 后装也能用；看着 Supervisor 时工作流不切走界面", async () => {
  await withRuntime(
    async ({ ctx, tool }) => {
      await installWorkflowWorkbench(ctx);
      await vi.waitFor(() =>
        expect(ctx.workflowUi.delegate.options.getState()).toHaveLength(1),
      );
      expect(await tool("main", "workflow_list")).toContain("aaw-dev");
      ctx.workbench.navigation.getState().openSidebar(null);
      expect(isSessionInView(ctx.workbench)).toBe(true);
      ctx.workbench.navigation.getState().openSidebar("supervisor");
      expect(isSessionInView(ctx.workbench)).toBe(false);
    },
    {
      prepare: ({ workflow }) => {
        vi.spyOn(workflow, "workflows").mockResolvedValue([workflowSummary()]);
      },
    },
  );
});

it("Supervisor 自己的目录不当成项目；第一次用时定下用哪个 Agent", async () => {
  let exclude!: Mock;
  await withRuntime(
    async ({ ctx, fake }) => {
      expect(exclude).toHaveBeenCalledWith(home);
      const view = show(ctx, "supervisor");
      try {
        await waitFor(() => expect(fake.opened).toHaveLength(1));
        const read = () =>
          localStorage.getItem("aaw-desktop/supervisor-settings.v1");
        expect(read()).toBeNull();
        await act(async () => {
          fake.emit("s-1", { type: "started" });
          await settle();
        });
        expect(JSON.parse(read()!)).toMatchObject({
          agentId: fake.opened[0]!.agentId,
        });
      } finally {
        view.unmount();
      }
    },
    {
      prepare: ({ project }) => {
        exclude = vi.spyOn(project.projects, "registerPrivateWorkspace");
      },
    },
  );
});

it("会话里它用自己的工具时写中文名，关掉插件就不认了", async () => {
  const label = () =>
    friendlyWorkflowTool({
      title: "mcp__aaw-supervisor__matter_open",
      toolName: undefined,
      rawInput: {},
      resultSummary: "",
    })?.label;
  await withRuntime(() => {
    expect(label()).toBe("记下一件事");
    return Promise.resolve();
  });
  expect(label()).toBeUndefined();
});

it("看板上的 Supervisor 按钮打开 Supervisor 页面", async () => {
  await withRuntime(async ({ ctx }) => {
    const board = show(ctx, "task-board");
    try {
      await userEvent.click(screen.getByRole("button", { name: "Supervisor" }));
      expect(ctx.workbench.navigation.getState().sidebarId).toBe("supervisor");
    } finally {
      board.unmount();
    }
  });
});

it("上次没来得及删的提问副本，启动后仍不出现在会话列表", async () => {
  const copy = { workspacePath: web, agentKey: "agent", sessionId: "copy" };
  localStorage.setItem(
    "aaw-desktop/supervisor-copies.v1",
    JSON.stringify([copy, { sessionId: 1 }]),
  );
  let exclude!: Mock;
  await withRuntime(
    () => {
      expect(exclude).toHaveBeenCalledWith([copy]);
      return Promise.resolve();
    },
    {
      prepare: ({ project }) => {
        exclude = vi.spyOn(project.sessions, "excludeSessionsFromCatalog");
      },
    },
  );
});

it("应用刚打开就到点的定时任务：等工作目录登记好再开始", async () => {
  let finish = () => {};
  const isPrepared = new Promise<void>((resolve) => {
    finish = resolve;
  });
  /** 登记工作目录时已经开了几个会话。 */
  const openedBefore: number[] = [];
  await withRuntime(
    async ({ ctx, fake }) => {
      ctx.account.loginAsDev({ name: "测试用户", employeeId: "100001" });
      const id = await ctx.scheduledTasks.save({
        name: "写周报",
        prompt: "写这周的周报",
        executor: "supervisor",
        project: "",
        agent: "",
        schedule: {
          kind: "weekly",
          time: "18:00",
          timeZone: "local",
          weekdays: [5],
        },
        notifications: "all",
      });
      void ctx.scheduledTasks.runNow(id);
      await settle(50);
      expect(fake.opened).toEqual([]);
      finish();
      await waitFor(() => expect(fake.sent).toHaveLength(1));
      expect(fake.sent[0]!.text).toContain("写这周的周报");
      expect(openedBefore).toEqual([0]);
    },
    {
      prepare: ({ host, project: { projects } }, fake) => {
        const ledger = host.supervisorLedger!;
        const homeOf = ledger.home.bind(ledger);
        let isStarting = true;
        Object.assign(ledger, {
          home: async (id?: string) => {
            // 只拖住启动时的那一次，别处问得到目录也不算准备好。
            const isHeld = isStarting && !id;
            isStarting = false;
            if (isHeld) await isPrepared;
            return homeOf(id);
          },
        });
        const register = projects.registerPrivateWorkspace.bind(projects);
        vi.spyOn(projects, "registerPrivateWorkspace").mockImplementation(
          (path) => {
            openedBefore.push(fake.opened.length);
            return register(path);
          },
        );
      },
    },
  );
});
