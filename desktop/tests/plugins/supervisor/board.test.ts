/** 看板可有可无：没装、装上、中途停用，Supervisor 这边都照常。 */
import { createStore } from "zustand/vanilla";
import { expect, it, vi } from "vitest";
import { createBoardSource } from "../../../src/plugins/supervisor/board/source.ts";
import type {
  BoardTask,
  TaskBoardService,
} from "../../../src/plugins/taskBoard/service.ts";
import type { TaskSupervisor } from "../../../src/plugins/taskBoard/types.ts";

const task = {
  id: "t-1",
  title: "升级依赖",
  notes: "",
  column: "todo",
  project: "D:/web",
  sessions: [
    {
      workspacePath: "D:\\web",
      agentKey: "a",
      sessionId: "s-1",
      title: "旧会话",
    },
  ],
} as unknown as BoardTask;

function fakeBoard() {
  const store = createStore(() => ({ tasks: [task] as readonly BoardTask[] }));
  const detach = vi.fn();
  const board = {
    store,
    tools: {
      definitions: [{ name: "board_list_tasks" }],
      run: vi.fn(() => Promise.resolve("一条")),
    },
    openTask: vi.fn(),
    link: vi.fn(() => Promise.resolve()),
    move: vi.fn(() => Promise.resolve()),
    attachSupervisor: vi.fn(() => detach),
  };
  return {
    store,
    detach,
    board,
    service: board as unknown as TaskBoardService,
  };
}
const self = {} as TaskSupervisor;

it("没装看板时一条待办都没有，请它做事也不出错，用它的工具会说明原因", async () => {
  const source = createBoardSource();
  expect(source.tasks.getState()).toEqual([]);
  expect(source.find("t-1")).toBeUndefined();
  expect(source.tools()).toEqual([]);
  source.openTask("t-1");
  await source.move("t-1", "doing");
  await expect(source.runTool("board_list_tasks", {})).rejects.toThrow(
    "没有打开",
  );
});

it("装上后读得到待办和工具，跟着看板变；停用后回到没装的样子", async () => {
  const source = createBoardSource();
  const { board, detach, service, store } = fakeBoard();
  const release = source.attach(service, self);
  expect(source.find("t-1")?.title).toBe("升级依赖");
  expect(
    source.titlesOf({ workspacePath: "D:/web", sessionId: "s-1" }),
  ).toEqual(["升级依赖"]);
  expect(source.tools()).toHaveLength(1);
  await expect(source.runTool("board_list_tasks", {})).resolves.toBe("一条");
  await source.move("t-1", "doing");
  expect(board.move).toHaveBeenCalledWith("t-1", "doing");

  store.setState({ tasks: [{ ...task, title: "改了名" }] });
  expect(source.find("t-1")?.title).toBe("改了名");

  release();
  expect(detach).toHaveBeenCalledOnce();
  expect(source.tasks.getState()).toEqual([]);
  store.setState({ tasks: [task] });
  expect(source.tasks.getState()).toEqual([]);
});
