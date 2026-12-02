import { expect, it, vi } from "vitest";
import {
  columnTasks,
  createBoard,
  parseBoard,
  defaultView,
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
    startDate: null,
    dueDate: null,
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
  expect(parseView(null)).toEqual(defaultView);
  expect(parseView("坏的")).toEqual(defaultView);
  expect(
    parseView(
      JSON.stringify({
        collapsed: ["done", "nope"],
        widths: { todo: 2000, doing: 100, done: "宽", other: 300 },
        view: "timeline",
        calendarMode: "year",
      }),
    ),
  ).toEqual({
    ...defaultView,
    collapsed: ["done"],
    widths: { todo: 1600, doing: 220 },
    view: "timeline",
  });
});

it("日期：读入时丢掉不合法的日期，只有开始日没有截止日时一并清掉", () => {
  const raw = (startDate: unknown, dueDate: unknown) =>
    JSON.stringify({
      version: 1,
      tasks: [{ id: "a", title: "甲", column: "todo", startDate, dueDate }],
    });
  const read = (startDate: unknown, dueDate: unknown) => {
    const [task] = parseBoard(raw(startDate, dueDate));
    return [task!.startDate, task!.dueDate];
  };
  expect(read(undefined, undefined)).toEqual([null, null]);
  expect(read("2026-12-01", "2026-12-05")).toEqual([
    "2026-12-01",
    "2026-12-05",
  ]);
  expect(read("2026-12-01", null)).toEqual([null, null]);
  expect(read("2026-12-05", "2026-02-30")).toEqual([null, null]);
  expect(read("2026-12-09", "2026-12-05")).toEqual([null, "2026-12-05"]);
  expect(read("2026-12-05", "2026-12-05")).toEqual([null, "2026-12-05"]);
});

it("排期：新建可带日期，setDates 规整后保存，清除截止日即清除日期", async () => {
  const { board, write } = setup();
  const id = await board.create({ title: "甲", dueDate: "2026-12-05" });
  const task = () =>
    board.store.getState().tasks.find((item) => item.id === id)!;
  expect([task().startDate, task().dueDate]).toEqual([null, "2026-12-05"]);
  await board.setDates(id, { startDate: "2026-12-01", dueDate: "2026-12-05" });
  expect([task().startDate, task().dueDate]).toEqual([
    "2026-12-01",
    "2026-12-05",
  ]);
  // 改开始日到截止日之后：截止日跟上。
  await board.setDates(
    id,
    { startDate: "2026-12-08", dueDate: "2026-12-05" },
    "start",
  );
  expect([task().startDate, task().dueDate]).toEqual([null, "2026-12-08"]);
  const writes = write.mock.calls.length;
  await board.setDates(id, { startDate: null, dueDate: "2026-12-08" });
  expect(write.mock.calls.length).toBe(writes);
  await board.setDates(id, { startDate: "2026-12-01", dueDate: null });
  expect([task().startDate, task().dueDate]).toEqual([null, null]);
});
