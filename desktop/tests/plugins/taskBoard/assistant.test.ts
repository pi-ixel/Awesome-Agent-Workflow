import { friendlyWorkflowTool } from "../../../src/plugins/project/conversation/ui/workflowToolLabel.ts";
import { expect, it } from "vitest";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import { createBoard } from "../../../src/plugins/taskBoard/board/state.ts";
import { createBoardCapabilities } from "../../../src/plugins/taskBoard/agent/boardTools.ts";
import { parseQuickActions } from "../../../src/plugins/supervisor/ui/quickActions.ts";
import type { ProjectService } from "../../../src/plugins/project/service.ts";

const project = {
  projects: {
    workspace: {
      getState: () => ({
        activePath: "D:/repo",
        selectedPath: "D:/repo",
        pinnedPaths: [],
        recentWorkspaces: [{ path: "D:/repo" }],
        projectFolders: { [pathKey("D:/repo")]: { name: "RepoApp" } },
      }),
    },
  },
  sessions: {
    activity: {
      getState: () => ({
        entries: {
          k1: {
            project: "D:/repo",
            sessionId: "s-1",
            agentKey: "chrys",
            status: "waiting",
            unread: false,
          },
        },
      }),
    },
  },
} as unknown as ProjectService;

it("全局看板工具：查询、新建、更新、移动均生效，改动过的卡片会亮一下", async () => {
  const board = createBoard({
    read: () => null,
    write: () => Promise.resolve(),
  });
  const mutated: string[] = [];
  const caps = createBoardCapabilities({
    board,
    project,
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
  await expect(caps.run("board_other", {})).rejects.toThrow("未知工具");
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
      title: "aaw-supervisor_matter_list",
      toolName: undefined,
      rawInput: {},
      resultSummary,
    })?.summary;
  expect(summaryOf('{"output":"- [m-1ab2cd] 升级依赖\\n状态：运')).toBe(
    "升级依赖",
  );
  expect(summaryOf('{"output":"共 1 条"}')).toBe("共 1 条");
});
