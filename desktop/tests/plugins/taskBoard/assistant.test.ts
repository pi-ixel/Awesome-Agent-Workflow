import { friendlyWorkflowTool } from "../../../src/plugins/project/conversation/ui/OrdinaryToolCallCard.tsx";
import { expect, it, vi } from "vitest";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import { createBoard } from "../../../src/plugins/taskBoard/board/state.ts";
import { createAgentTools } from "../../../src/plugins/taskBoard/agent/agentTools.ts";
import { createBoardCapabilities } from "../../../src/plugins/taskBoard/assistant/capabilities.ts";
import { createAssistantController } from "../../../src/plugins/taskBoard/assistant/session.ts";
import type {
  ProjectService,
  SessionTurnEvent,
} from "../../../src/plugins/project/service.ts";
import type { TaskBoardToolsHost } from "../../../src/plugins/host/types.ts";

function createMockProject(options?: {
  workspacePath?: string;
  activityEntries?: Record<string, unknown>;
}) {
  const workspacePath = options?.workspacePath ?? "D:/repo";
  const listeners = new Set<(event: SessionTurnEvent) => void>();
  const send = vi.fn(() => true);
  const openPluginSession = vi.fn(() =>
    Promise.resolve({
      workspacePath,
      agentKey: "chrys",
      sessionId: "assistant-s1",
    }),
  );
  const closePluginSession = vi.fn(() => Promise.resolve());
  const project = {
    projects: {
      workspace: {
        getState: () => ({
          activePath: workspacePath,
          selectedPath: workspacePath,
          pinnedPaths: [],
          recentWorkspaces: [{ path: workspacePath }],
          projectFolders: {
            [pathKey(workspacePath)]: { name: "RepoApp" },
          },
        }),
      },
    },
    sessions: {
      activity: {
        getState: () => ({ entries: options?.activityEntries ?? {} }),
      },
      openPluginSession,
      closePluginSession,
      watchTurns: (
        _target: unknown,
        listener: (event: SessionTurnEvent) => void,
      ) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    conversation: {
      send,
      cancel: vi.fn(),
    },
  } as unknown as ProjectService;
  return {
    project,
    send,
    openPluginSession,
    closePluginSession,
    emitTurn: (event: SessionTurnEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
}

it("全局看板工具：查询、新建、更新、移动与交给 Supervisor 均生效并触发变更通知", async () => {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const handOver = vi.fn(async () => {});
  const runFollowUpTool = vi.fn(() => Promise.resolve("共 0 条跟进项。"));
  const mutated: string[] = [];
  const { project } = createMockProject({
    activityEntries: {
      k1: {
        project: "D:/repo",
        sessionId: "s-1",
        agentKey: "chrys",
        status: "waiting",
        unread: false,
      },
    },
  });
  const caps = createBoardCapabilities({
    board,
    project,
    handOver,
    runFollowUpTool,
    now: () => new Date(2026, 11, 2),
    onMutated: (ids) => mutated.push(...ids),
  });

  // 列出已知项目
  expect(await caps.run("board_list_projects", {})).toContain("RepoApp");

  // 新建任务（按项目名归类 + 排期）
  const createdMsg = await caps.run("board_create_task", {
    title: "修复登录超时",
    notes: "先看刷新逻辑",
    project: "RepoApp",
    dueDate: "2026-12-01",
  });
  expect(createdMsg).toContain("修复登录超时");
  const id = board.store.getState().tasks[0]!.id;
  expect(mutated).toContain(id);

  // 关联一个待处理会话，验证 list 与 get 能看到实时状态与逾期
  await board.link(id, {
    workspacePath: "D:/repo",
    agentKey: "chrys",
    sessionId: "s-1",
    title: "修登录",
  });
  const listOut = await caps.run("board_list_tasks", { overdueOnly: true });
  expect(listOut).toContain("逾期 1 天");
  expect(listOut).toContain("会话待处理");

  const detailOut = await caps.run("board_get_task", { taskId: id });
  expect(detailOut).toContain("先看刷新逻辑");
  expect(detailOut).toContain("会话待处理");

  // 更新与移动
  await caps.run("board_update_task", {
    taskId: id,
    notes: "补充复现步骤",
    dueDate: "2026-12-05",
    startDate: "2026-12-03",
  });
  expect(board.store.getState().tasks[0]!.notes).toBe(
    "先看刷新逻辑\n\n补充复现步骤",
  );
  expect(board.store.getState().tasks[0]!.startDate).toBe("2026-12-03");
  await caps.run("board_move_task", { taskId: id, column: "done" });
  expect(board.store.getState().tasks[0]!.column).toBe("done");

  // 交给 Supervisor：只生成等用户确认的跟进项
  expect(await caps.run("board_dispatch_task", { taskId: id })).toContain(
    "等用户点「开始」",
  );
  expect(handOver).toHaveBeenCalledWith(id, undefined);

  // 未挂项目的任务也能整理，项目留给用户选
  const unlinkedId = await board.create({ title: "无项目任务" });
  expect(
    await caps.run("board_dispatch_task", { taskId: unlinkedId }),
  ).toContain("还没有项目");

  // 跟进项工具转给 Supervisor
  expect(await caps.run("follow_up_list", { group: "open" })).toContain("0 条");
  expect(runFollowUpTool).toHaveBeenCalledWith("follow_up_list", {
    group: "open",
  });
});

it("Supervisor 的对话：懒启动、跳过单任务 MCP 重复挂载，并支持单轮批次撤销", async () => {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const initialId = await board.create({
    title: "原有任务",
    project: "D:/repo",
  });
  const { project, send, openPluginSession, closePluginSession, emitTurn } =
    createMockProject();

  let seq = 0;
  const unbind = vi.fn(() => Promise.resolve());
  const host: TaskBoardToolsHost = {
    bind: vi.fn((scope) =>
      Promise.resolve({
        name: "aaw-task-board",
        url: "http://127.0.0.1:1/mcp",
        token: `${scope ?? "session"}-${++seq}`,
      }),
    ),
    unbind,
    listen: vi.fn(() => Promise.resolve(() => {})),
    reply: vi.fn(() => Promise.resolve()),
  };

  const mutationSink: { current?: (ids: readonly string[]) => void } = {};
  const caps = createBoardCapabilities({
    board,
    project,
    handOver: () => Promise.resolve(),
    onMutated: (ids) => mutationSink.current?.(ids),
  });
  const tools = createAgentTools(board, host, caps);
  const assistant = createAssistantController({
    board,
    project,
    bindBoardTools: () => tools.bindBoardTools(),
    onSessionScope: tools.setAssistantScope,
    highlightMs: 50,
  });
  mutationSink.current = assistant.recordMutation;

  await assistant.send("帮我记两条待办");
  expect(openPluginSession).toHaveBeenCalledWith(
    expect.objectContaining({ ephemeral: true, title: "Supervisor" }),
  );
  expect(send).toHaveBeenCalledTimes(1);

  // 助理会话不会被 session provider 重复下发单任务 MCP
  expect(
    await tools.provider({
      workspacePath: "D:/repo",
      agentKey: "chrys",
      agentId: "chrys",
      sessionId: "assistant-s1",
    } as never),
  ).toEqual([]);

  // 模拟该轮助理通过 board token 连续创建 2 条任务
  emitTurn({ type: "started" });
  await tools.run({
    callId: "1",
    token: "board-1",
    name: "board_create_task",
    arguments: { title: "新任务 A" },
  });
  await tools.run({
    callId: "2",
    token: "board-1",
    name: "board_create_task",
    arguments: { title: "新任务 B" },
  });
  emitTurn({
    type: "ended",
    outcome: "completed",
    stopReason: null,
    error: null,
  });

  expect(board.store.getState().tasks).toHaveLength(3);
  expect(assistant.store.getState().undoBatch?.count).toBe(2);

  // 一键撤销整批改动
  await assistant.undoLastBatch();
  expect(board.store.getState().tasks.map((t) => t.id)).toEqual([initialId]);
  expect(assistant.store.getState().undoBatch).toBeNull();

  // 重置对话释放 ephemeral 会话与令牌
  await assistant.reset();
  expect(closePluginSession).toHaveBeenCalledTimes(1);
  expect(unbind).toHaveBeenCalledWith("board-1");
});

it("自定义快捷指令持久化与指定任务范围注入", async () => {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const keepId = await board.create({
    title: "修复登录窗口定位",
    project: "D:/repo",
    column: "doing",
  });
  await board.create({
    title: "买咖啡豆",
    project: null,
    column: "todo",
  });

  let stored: string | null = null;
  const { project, send } = createMockProject();
  const assistant = createAssistantController({
    board,
    project,
    readQuickActions: () => stored,
    writeQuickActions: (raw) => {
      stored = raw;
    },
  });

  // 新增自定义日报快捷指令并持久化
  assistant.saveQuickAction({
    label: "研发日报",
    prompt: "只列出关键研发进展，控制在 5 条以内。",
  });
  expect(stored).toContain("研发日报");
  expect(
    assistant.store.getState().quickActions.some((a) => a.label === "研发日报"),
  ).toBe(true);

  // 指定任务范围：只选「修复登录窗口定位」，排除「买咖啡豆」
  assistant.toggleSelectedTask(keepId);
  expect(assistant.store.getState().selectedTaskIds).toEqual([keepId]);

  await assistant.send("生成今日研发日报");
  const firstCall = send.mock.calls[0] as unknown as [unknown, string];
  expect(firstCall[1]).toContain("仅针对以下 1 项指定任务处理");
  expect(firstCall[1]).toContain("修复登录窗口定位");
  expect(firstCall[1]).not.toContain("买咖啡豆");

  // 追问时依然携带指定任务范围
  await assistant.send("再精简成三句话");
  const secondCall = send.mock.calls[1] as unknown as [
    unknown,
    string,
    unknown,
    { display?: { foldLabel?: string } },
  ];
  expect(secondCall[1]).toContain("仅针对以下 1 项指定任务处理");
  expect(secondCall[1]).toContain(keepId);
  expect(secondCall[3]?.display?.foldLabel).toBe("已指定 1 项任务");

  // 恢复默认快捷指令
  assistant.resetQuickActions();
  expect(
    assistant.store.getState().quickActions.some((a) => a.label === "研发日报"),
  ).toBe(false);
});

it("只读会话感知工具：支持发现会话与三层检视（内存+快照）", async () => {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const taskId = await board.create({
    title: "重构登录刷新",
    project: "D:/repo",
    column: "doing",
  });
  await board.link(taskId, {
    workspacePath: "D:/repo",
    agentKey: "chrys",
    sessionId: "live-s1",
    title: "重构登录刷新",
  });

  const { project } = createMockProject({
    activityEntries: {
      a1: {
        project: "D:/repo",
        sessionId: "live-s1",
        agentKey: "chrys",
        status: "waiting",
        unread: false,
      },
    },
  });
  (project.sessions as unknown as Record<string, unknown>).catalog = {
    getState: () => ({
      agentKey: "chrys",
      sessionsByPath: {
        "D:/repo": [
          {
            id: "live-s1",
            title: "重构登录刷新",
            updatedAt: "2026-12-03T10:00:00Z",
          },
          {
            id: "disk-s2",
            title: "排查缓存穿透",
            updatedAt: "2026-12-03T09:00:00Z",
          },
        ],
      },
    }),
  };
  (project.sessions as unknown as Record<string, unknown>).readLiveSession =
    (target: { sessionId?: string }) => {
      if (target.sessionId !== "live-s1") return undefined;
      return {
        isAgentRunning: false,
        isAwaitingUser: true,
        connectionFailure: null,
        turnError: null,
        agentCrashed: null,
        items: [
          {
            kind: "user",
            id: "u1",
            text: "实现 token 自动刷新并补单测",
            createdAt: "2026-12-03T09:00:00Z",
          },
          {
            kind: "thought",
            id: "th1",
            text: "不应泄露的思考内容",
            isStreaming: false,
            startedAt: null,
            endedAt: null,
          },
          {
            kind: "tool",
            id: "tl1",
            toolCallId: "tc1",
            title: "edit src/auth.ts",
            toolKind: "edit",
            status: "completed",
            rawInput: null,
            rawOutput: null,
            locations: [{ path: "src/auth.ts" }],
          },
          {
            kind: "assistant",
            id: "a1",
            text: "已重构 auth.ts 的刷新队列。",
            isStreaming: false,
            createdAt: "2026-12-03T09:05:00Z",
          },
          {
            kind: "user",
            id: "u2",
            text: "顺便切回 main 分支",
            createdAt: "2026-12-03T09:30:00Z",
          },
          {
            kind: "assistant",
            id: "a2",
            text: "已切回 main，但需要确认是否保留本地缓存改动。",
            isStreaming: false,
            createdAt: "2026-12-03T09:31:00Z",
          },
        ],
      };
    };

  const inspectSessionSnapshot = vi.fn(
    (req: { mode: string; scopes?: readonly string[] }) => {
      if (req.mode === "overview") {
        return Promise.resolve({
          mode: "overview" as const,
          items: (req.scopes ?? []).map((scope) => ({
            scope,
            found: true,
            totalTurns: 6,
            lastActivityAt: "2026-12-03T08:50:00Z",
            firstTurn: {
              turn: 1,
              user: "排查 Redis 缓存穿透原因",
              assistant: "定位到空值未缓存。",
              failedTools: 0,
              toolCount: 2,
            },
            recentTurns: [
              {
                turn: 6,
                user: "补一下回归测试",
                assistant: "测试全部通过。",
                editedFiles: ["tests/cache.test.ts"],
                failedTools: 0,
                toolCount: 1,
              },
            ],
          })),
        });
      }
      return Promise.resolve({
        mode: "outline" as const,
        found: false,
        totalTurns: 0,
        truncated: false,
        turns: [],
      });
    },
  );
  const caps = createBoardCapabilities({
    board,
    project,
    handOver: vi.fn(async () => {}),
    inspectSessionSnapshot,
  });

  // 1. 发现未关联看板任务的会话
  const unlinked = await caps.run("board_list_sessions", {
    unlinkedOnly: true,
  });
  expect(unlinked).toContain("disk-s2");
  expect(unlinked).not.toContain("live-s1");

  // 2. 批量轮廓：live-s1 走内存直读（含卡点提示、不含 thought），disk-s2 走 Rust 快照
  const overview = await caps.run("board_sessions_overview", {
    taskIds: [taskId],
    sessionIds: ["disk-s2"],
    recentTurns: 1,
  });
  expect(overview).toContain("实现 token 自动刷新并补单测");
  expect(overview).toContain("等待用户确认/回答");
  expect(overview).not.toContain("不应泄露的思考内容");
  expect(overview).toContain("排查 Redis 缓存穿透原因");
  expect(overview).toContain("测试全部通过");
  expect(inspectSessionSnapshot).toHaveBeenCalledTimes(1);

  // 3. 单会话目录与关键词检索（L2 / L3）
  const outline = await caps.run("board_session_outline", {
    sessionId: "live-s1",
  });
  expect(outline).toContain("#1 [改:src/auth.ts");
  expect(outline).toContain("#2");

  const search = await caps.run("board_session_read", {
    sessionId: "live-s1",
    query: "auth.ts",
    includeTools: true,
  });
  expect(search).toContain("edit src/auth.ts");
  expect(search).not.toContain("顺便切回 main 分支");
});

it("工具行的摘要被截断时不露出原始 JSON", () => {
  const summaryOf = (resultSummary: string) =>
    friendlyWorkflowTool({
      title: "aaw-task-board_follow_up_get",
      toolName: undefined,
      rawInput: {},
      resultSummary,
    })?.summary;
  expect(summaryOf('{"output":"名称：升级依赖\\nID：follow-1\\n状态：运')).toBe(
    "名称：升级依赖",
  );
  expect(summaryOf('{"output":"共 1 条"}')).toBe("共 1 条");
});
