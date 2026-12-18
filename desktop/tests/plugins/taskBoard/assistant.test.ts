import { friendlyWorkflowTool } from "../../../src/plugins/project/conversation/ui/OrdinaryToolCallCard.tsx";
import { expect, it, vi } from "vitest";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import { createBoard } from "../../../src/plugins/taskBoard/board/state.ts";
import { createAgentTools } from "../../../src/plugins/taskBoard/agent/agentTools.ts";
import { createBoardCapabilities } from "../../../src/plugins/taskBoard/assistant/capabilities.ts";
import { createAssistantController } from "../../../src/plugins/taskBoard/assistant/session.ts";
import { parseQuickActions } from "../../../src/plugins/supervisor/ui/quickActions.ts";
import type {
  ProjectService,
  SessionPreambleProvider,
  SessionTurnEvent,
} from "../../../src/plugins/project/service.ts";
import type { TaskBoardToolsHost } from "../../../src/plugins/host/types.ts";

function createMockProject(options?: {
  workspacePath?: string;
  activityEntries?: Record<string, unknown>;
  reply?: string;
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
  const preambles: SessionPreambleProvider[] = [];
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
      pluginSessionReady: () => Promise.resolve(),
      readLiveSession: () => ({
        items: options?.reply
          ? [{ kind: "assistant", text: options.reply }]
          : [],
      }),
      registerPreamble: (provider: SessionPreambleProvider) => {
        preambles.push(provider);
        return () => preambles.splice(preambles.indexOf(provider), 1);
      },
      watchTurns: (
        _target: unknown,
        listener: (event: SessionTurnEvent) => void,
      ) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      watchEvents: () => () => {},
    },
    conversation: {
      send,
      cancel: vi.fn(),
      foreground: { session: { getState: () => ({}) } },
    },
  } as unknown as ProjectService;
  return {
    project,
    send,
    openPluginSession,
    closePluginSession,
    preambles,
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
    runSupervisorTool: runFollowUpTool,
    now: () => new Date(2026, 11, 2),
  });

  // 列出已知项目
  expect(await caps.run("board_list_projects", {})).toContain("RepoApp");

  // 新建任务（按项目名归类 + 排期）
  const createdMsg = await caps.run(
    "board_create_task",
    {
      title: "修复登录超时",
      notes: "先看刷新逻辑",
      project: "RepoApp",
      dueDate: "2026-12-01",
    },
    (ids) => mutated.push(...ids),
  );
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

it("Supervisor 目录里的会话拿整个看板的工具，调用记到发起它的会话上", async () => {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const { project, send, emitTurn, preambles } = createMockProject();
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
  const caps = createBoardCapabilities({
    board,
    project,
    handOver: () => Promise.resolve(),
  });
  const callers: (string | undefined)[] = [];
  const tools = createAgentTools(board, host, (session) =>
    assistant.isSupervisorSession(session),
  );
  const assistant = createAssistantController({
    board,
    project,
    bindBoardTools: tools.bindBoardTools,
    runTool: (name, args, target, onMutated) => {
      callers.push(target?.sessionId ?? undefined);
      return caps.run(name, args, onMutated);
    },
    highlightMs: 50,
  });
  const detach = assistant.attach("D:/home");

  const context = (workspacePath: string, sessionId: string) =>
    ({
      workspacePath,
      agentKey: "chrys",
      agentId: "chrys",
      sessionId,
      agent: undefined,
    }) as never;
  // 自己目录里的会话：拿整个看板的工具，不拿单任务工具
  expect(await assistant.provider(context("D:/home", "h1"))).toEqual([
    expect.objectContaining({ name: "aaw-task-board" }),
  ]);
  expect(await tools.provider(context("D:/home", "h1"))).toEqual([]);
  // 项目里的会话照旧
  expect(await assistant.provider(context("D:/repo", "p1"))).toEqual([]);
  expect(await tools.provider(context("D:/repo", "p1"))).toHaveLength(1);

  // 第一句话带工作说明，只给自己目录里的会话
  const [preamble] = preambles;
  expect(preamble?.({ workspacePath: "D:/home", agentKey: "chrys", sessionId: "h1" })).toEqual(
    expect.objectContaining({ foldLabel: "Supervisor 工作说明" }),
  );
  expect(
    preamble?.({ workspacePath: "D:/repo", agentKey: "chrys", sessionId: "p1" }),
  ).toBeUndefined();

  emitTurn({ type: "started" });
  await tools.run({
    callId: "1",
    token: "board-1",
    name: "board_create_task",
    arguments: { title: "新任务 A" },
  });
  expect(callers).toEqual(["h1"]);
  const [created] = board.store.getState().tasks;
  expect(board.store.getState().highlightedIds).toEqual([created!.id]);

  // 替人说一句：只发给开着的那段
  expect(await assistant.tell("允许：删除临时文件", "h1")).toBe(true);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "h1" }),
    "允许：删除临时文件",
  );
  expect(await assistant.tell("允许", "gone")).toBe(false);

  detach();
  expect(preambles).toHaveLength(0);
  assistant.dispose();
  await vi.waitFor(() => expect(unbind).toHaveBeenCalledWith("board-1"));
});

it("自动运行在 Supervisor 的目录里另开会话，带着来历记账，返回最后的回复", async () => {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const { project, send, openPluginSession, emitTurn } = createMockProject({
    workspacePath: "D:/home",
    reply: "今天做完了登录修复。",
  });
  const observed: unknown[] = [];
  const assistant = createAssistantController({
    board,
    project,
    onEvent: (_event, target) => observed.push(target.origin?.id),
  });
  assistant.attach("D:/home");
  const onOpened = vi.fn(() => Promise.resolve());
  const result = assistant.run({
    origin: { id: "run-1", title: "日报" },
    agentId: "chrys",
    text: "写今天的日报",
    note: "只写有依据的",
    onOpened,
  });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(openPluginSession).toHaveBeenCalledWith(
    expect.objectContaining({ workspacePath: "D:/home", title: "日报" }),
  );
  expect(openPluginSession.mock.calls[0]).not.toContainEqual(
    expect.objectContaining({ ephemeral: true }),
  );
  expect(onOpened).toHaveBeenCalled();
  const [, text, , options] = send.mock.calls[0] as unknown as [
    unknown,
    string,
    unknown,
    { display?: { foldLabel?: string } },
  ];
  expect(text).toContain("只写有依据的");
  expect(options.display?.foldLabel).toBe("Supervisor 工作说明");
  emitTurn({
    type: "ended",
    outcome: "completed",
    stopReason: null,
    error: null,
  });
  await expect(result).resolves.toBe("今天做完了登录修复。");
  expect(observed).toEqual([]);
});

it("看板之外的工具交给 Supervisor，看板自己的不转", async () => {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const runSupervisorTool = vi.fn((name: string) => Promise.resolve(name));
  const caps = createBoardCapabilities({
    board,
    project: createMockProject().project,
    handOver: vi.fn(async () => {}),
    runSupervisorTool,
  });
  for (const name of ["session_find", "session_read", "follow_up_list"])
    expect(await caps.run(name, {})).toBe(name);
  await expect(caps.run("board_other", {})).rejects.toThrow("未知工具");
  expect(runSupervisorTool).toHaveBeenCalledTimes(3);
});

it("用户改过的快捷指令里，旧的会话工具名换成现在的", () => {
  const [action] = parseQuickActions(
    JSON.stringify({
      actions: [
        {
          id: "mine",
          label: "我的日报",
          prompt: "用 board_list_sessions 找，再用 board_sessions_overview 看",
        },
      ],
    }),
  );
  expect(action?.prompt).toBe("用 session_find 找，再用 session_read 看");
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
