import { expect, it, vi } from "vitest";
import {
  columnTasks,
  createBoard,
  parseBoard,
  parseView,
  type BoardData,
} from "../../../src/plugins/taskBoard/board/state.ts";
import {
  indexActivity,
  linkStatus,
  taskStatus,
} from "../../../src/plugins/taskBoard/board/sessionStatus.ts";

function setup(
  raw: string | null = null,
  write = vi.fn<(data: BoardData) => Promise<void>>(() => Promise.resolve()),
) {
  let clock = 1_000;
  let id = 0;
  const board = createBoard({
    read: () => raw,
    write,
    now: () => ++clock,
    id: () => `t${++id}`,
  });
  const titles = (column: "todo" | "doing" | "done") =>
    columnTasks(board.store.getState().tasks, column).map((task) => task.title);
  return { board, write, titles };
}

it("新任务放在待办最上面，并整份写盘", async () => {
  const { board, write, titles } = setup();
  await board.create({ title: " 第一件 " });
  await board.create({ title: "第二件", project: "D:/p" });
  expect(titles("todo")).toEqual(["第二件", "第一件"]);
  const saved = write.mock.calls.at(-1)![0];
  expect(saved.version).toBe(1);
  expect(
    parseBoard(JSON.stringify(saved)).map((task) => [task.title, task.project]),
  ).toEqual([
    ["第一件", null],
    ["第二件", "D:/p"],
  ]);
  await expect(board.create({ title: "  " })).rejects.toThrow("请填写任务标题");
});

it("拖到指定卡片之前、最下面，或在列内上下移动", async () => {
  const { board, titles } = setup();
  const a = await board.create({ title: "A" });
  const b = await board.create({ title: "B" });
  const c = await board.create({ title: "C" });
  expect(titles("todo")).toEqual(["C", "B", "A"]);
  await board.move(a, "todo", b);
  expect(titles("todo")).toEqual(["C", "A", "B"]);
  await board.move(c, "todo", null);
  expect(titles("todo")).toEqual(["A", "B", "C"]);
  await board.shift(c, -1);
  expect(titles("todo")).toEqual(["A", "C", "B"]);
  await board.move(b, "done");
  expect(titles("todo")).toEqual(["A", "C"]);
  expect(titles("done")).toEqual(["B"]);
});

it("关联会话时待办进入进行中，并补上项目；重复关联不重复记", async () => {
  const { board } = setup();
  const id = await board.create({ title: "修登录" });
  const link = {
    workspacePath: "D:/repo",
    agentKey: "chrys",
    sessionId: "s1",
    title: "修登录",
  };
  await board.link(id, link, true);
  await board.link(id, link, true);
  const task = board.store.getState().tasks[0]!;
  expect(task.column).toBe("doing");
  expect(task.project).toBe("D:/repo");
  expect(task.sessions).toHaveLength(1);
  await board.unlink(id, {
    workspacePath: "d:\\repo",
    agentKey: "chrys",
    sessionId: "s1",
  });
  expect(board.store.getState().tasks[0]!.sessions).toHaveLength(0);
});

it("写盘失败时撤回这次改动并给出原因", async () => {
  const write = vi.fn<(data: BoardData) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const { board, titles } = setup(null, write);
  const id = await board.create({ title: "A" });
  write.mockRejectedValueOnce(new Error("磁盘已满"));
  await expect(board.move(id, "done")).rejects.toThrow("磁盘已满");
  expect(titles("todo")).toEqual(["A"]);
  expect(board.store.getState().error).toBe("任务没有保存：磁盘已满");
});

it("记录损坏时不覆盖原记录", async () => {
  const { board, write } = setup('{"tasks":[{"id":1}]}');
  expect(board.store.getState().error).toBe("任务看板记录损坏");
  await expect(board.create({ title: "A" })).rejects.toThrow(
    "任务看板记录损坏",
  );
  expect(write).not.toHaveBeenCalled();
});

it("卡片状态取要你处理的会话，其次是运行中的", () => {
  const task = {
    id: "t",
    title: "",
    notes: "",
    column: "doing" as const,
    order: 0,
    project: "D:/p",
    createdAt: 0,
    updatedAt: 0,
    sessions: [
      {
        workspacePath: "D:/p",
        agentKey: "chrys",
        sessionId: "a",
        title: "",
        linkedAt: 1,
      },
      {
        workspacePath: "D:/p",
        agentKey: "chrys",
        sessionId: "b",
        title: "",
        linkedAt: 2,
      },
    ],
  };
  const entry = (
    sessionId: string,
    status: "running" | "completed" | "waiting",
    unread = false,
  ) => ({
    agentKey: "chrys",
    project: "d:\\p",
    sessionId,
    status,
    unread,
    pending: 0,
  });
  const running = indexActivity({
    a: entry("a", "running"),
    b: entry("b", "completed"),
  });
  expect(taskStatus(task, running)).toBe("running");
  const unread = indexActivity({
    a: entry("a", "running"),
    b: entry("b", "completed", true),
  });
  expect(taskStatus(task, unread)).toBe("unread");
  expect(
    linkStatus(indexActivity({ a: entry("a", "waiting") })(task.sessions[0]!)),
  ).toBe("waiting");
  expect(taskStatus(task, indexActivity({}))).toBeNull();
});

it("外观偏好：认不出的值忽略，列宽夹在上下限内", () => {
  expect(parseView(null)).toEqual({ collapsed: [], widths: {} });
  expect(parseView("坏的")).toEqual({ collapsed: [], widths: {} });
  expect(
    parseView(
      JSON.stringify({
        collapsed: ["done", "nope"],
        widths: { todo: 2000, doing: 100, done: "宽", other: 300 },
      }),
    ),
  ).toEqual({ collapsed: ["done"], widths: { todo: 1600, doing: 220 } });
});
