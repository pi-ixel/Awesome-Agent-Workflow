/**
 * 任务看板的数据与操作：应用级保存（跨项目），三列固定。
 *
 * - 先改内存再写盘，写失败回滚到写之前的样子并给出错误，拖拽不等磁盘；
 * - 写盘串行，后一次写的总是最新的整份数据；
 * - 会话的实时状态不存这里，由会话活动现算（见 sessionStatus.ts）。
 */
import { createStore } from "zustand/vanilla";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { TaskFollowUp } from "../types.ts";
import {
  isDateKey,
  normalizeDates,
  type DateKey,
  type TaskDates,
} from "./dates.ts";

export type TaskColumn = "todo" | "doing" | "done";

export const taskColumns: readonly TaskColumn[] = ["todo", "doing", "done"];

export interface TaskSessionLink {
  readonly workspacePath: string;
  readonly agentKey: string;
  readonly sessionId: string;
  /** 关联时的会话标题；会话列表里有更新的标题时以列表为准。 */
  readonly title: string;
  readonly linkedAt: number;
}

export interface BoardTask {
  readonly id: string;
  readonly title: string;
  readonly notes: string;
  readonly column: TaskColumn;
  /** 列内顺序，小的在上。 */
  readonly order: number;
  /** 所属项目；为空表示不挂项目。 */
  readonly project: string | null;
  readonly sessions: readonly TaskSessionLink[];
  /** 开始日：只有设了截止日才有，且早于截止日。 */
  readonly startDate: DateKey | null;
  /** 截止日；为空表示未排期。 */
  readonly dueDate: DateKey | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BoardData {
  readonly version: 1;
  readonly tasks: readonly BoardTask[];
}

/** 看板筛选：全部 / 不挂项目 / 某个项目路径。 */
export type BoardFilter =
  | { readonly kind: "all" }
  | { readonly kind: "none" }
  | { readonly kind: "project"; readonly path: string };

export interface BoardState {
  readonly tasks: readonly BoardTask[];
  readonly error: string;
  readonly filter: BoardFilter;
  /** 详情弹窗：看某条任务，或新建（还没有标题时不落盘）。 */
  readonly detail: string | TaskDraft | null;
  /** 正在交给 Agent 的任务。 */
  readonly sending: readonly string[];
  /** 收起的列（看板外观偏好，单独保存）。 */
  readonly collapsed: readonly TaskColumn[];
  /** 手动调过的列宽（像素）；没调过的用默认宽度。 */
  readonly widths: Readonly<Partial<Record<TaskColumn, number>>>;
  /** 工作区视图：看板、日历、时间线。 */
  readonly view: BoardViewMode;
  readonly calendarMode: CalendarMode;
  readonly timelineScale: TimelineScale;
  /** Supervisor 对话抽屉是否展开及宽度（像素）。 */
  readonly assistantOpen: boolean;
  readonly assistantWidth?: number;
  /** Supervisor 最近修改的任务 ID（短暂高亮提示，不落盘）。 */
  readonly highlightedIds: readonly string[];
  /** 待办关联的跟进项（由 Supervisor 提供，不落盘）。 */
  readonly followUps: Readonly<Record<string, TaskFollowUp>>;
  /** Supervisor 接上了没有；没接上时它的对话和入口都不显示（不落盘）。 */
  readonly hasSupervisor: boolean;
}

export type BoardViewMode = "board" | "calendar" | "timeline";
export type CalendarMode = "month" | "week";
export type TimelineScale = "day" | "week";

/** 看板外观偏好：收起的列、列宽、视图与对话抽屉状态。 */
export type BoardView = Pick<
  BoardState,
  | "collapsed"
  | "widths"
  | "view"
  | "calendarMode"
  | "timelineScale"
  | "assistantOpen"
  | "assistantWidth"
>;

export const assistantWidthBounds = {
  default: 380,
  min: 300,
  max: 640,
} as const;

export const defaultView: BoardView = {
  collapsed: [],
  widths: {},
  view: "board",
  calendarMode: "month",
  timelineScale: "day",
  assistantOpen: false,
  assistantWidth: undefined,
};

/** 列宽范围；卡片宽度另有上限，列拉宽时多排几张卡片而不是把卡片拉宽。 */
export const columnWidth = { default: 300, min: 220, max: 1600 } as const;

/** 新建任务的初始列与项目（project 缺省时用当前打开的项目）。 */
export interface TaskDraft {
  readonly column: TaskColumn;
  readonly project?: string | null;
  /** 预填的截止日（日历上双击某天新建）。 */
  readonly dueDate?: DateKey;
}

/** 按当前筛选给新建任务定项目：项目筛选用该项目，「不挂项目」为空，「全部」缺省。 */
export const draftProject = (filter: BoardFilter): string | null | undefined =>
  filter.kind === "project"
    ? filter.path
    : filter.kind === "none"
      ? null
      : undefined;

export interface BoardDeps {
  readonly read: () => string | null;
  readonly write: (data: BoardData) => Promise<void>;
  readonly now?: () => number;
  readonly id?: () => string;
}

export interface TaskPatch {
  readonly title?: string;
  readonly notes?: string;
  readonly project?: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 读出保存的外观偏好；认不出的值忽略。 */
export function parseView(raw: string | null): BoardView {
  const empty = defaultView;
  if (!raw) return empty;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return empty;
    const collapsed = Array.isArray(value.collapsed) ? value.collapsed : [];
    const widths = isRecord(value.widths) ? value.widths : {};
    const pick = <T extends string>(
      candidate: unknown,
      options: readonly T[],
      fallback: T,
    ): T => options.find((option) => option === candidate) ?? fallback;
    return {
      view: pick(
        value.view,
        ["board", "calendar", "timeline"] as const,
        empty.view,
      ),
      calendarMode: pick(
        value.calendarMode,
        ["month", "week"] as const,
        empty.calendarMode,
      ),
      timelineScale: pick(
        value.timelineScale,
        ["day", "week"] as const,
        empty.timelineScale,
      ),
      collapsed: taskColumns.filter((column) => collapsed.includes(column)),
      widths: Object.fromEntries(
        taskColumns.flatMap((column) => {
          const width = widths[column];
          return typeof width === "number" && Number.isFinite(width)
            ? [
                [
                  column,
                  Math.min(
                    columnWidth.max,
                    Math.max(columnWidth.min, Math.round(width)),
                  ),
                ],
              ]
            : [];
        }),
      ),
      assistantOpen: value.assistantOpen === true,
      assistantWidth:
        typeof value.assistantWidth === "number" &&
        Number.isFinite(value.assistantWidth)
          ? Math.min(
              assistantWidthBounds.max,
              Math.max(
                assistantWidthBounds.min,
                Math.round(value.assistantWidth),
              ),
            )
          : undefined,
    };
  } catch {
    return empty;
  }
}

function parseLink(value: unknown): TaskSessionLink | null {
  if (!isRecord(value)) return null;
  const { workspacePath, agentKey, sessionId, title, linkedAt } = value;
  if (
    typeof workspacePath !== "string" ||
    !workspacePath ||
    typeof agentKey !== "string" ||
    !agentKey ||
    typeof sessionId !== "string" ||
    !sessionId
  )
    return null;
  return {
    workspacePath,
    agentKey,
    sessionId,
    title: typeof title === "string" ? title : "",
    linkedAt:
      typeof linkedAt === "number" && Number.isFinite(linkedAt) ? linkedAt : 0,
  };
}

function parseTask(value: unknown): BoardTask | null {
  if (!isRecord(value)) return null;
  const {
    id,
    title,
    notes,
    column,
    order,
    project,
    sessions,
    startDate,
    dueDate,
    createdAt,
    updatedAt,
  } = value;
  if (typeof id !== "string" || !id || typeof title !== "string") return null;
  if (column !== "todo" && column !== "doing" && column !== "done") return null;
  return {
    id,
    title,
    column,
    notes: typeof notes === "string" ? notes : "",
    order: typeof order === "number" && Number.isFinite(order) ? order : 0,
    project: typeof project === "string" && project ? project : null,
    sessions: Array.isArray(sessions)
      ? sessions
          .map(parseLink)
          .filter((link): link is TaskSessionLink => link !== null)
      : [],
    ...normalizeDates(
      isDateKey(startDate) ? startDate : null,
      isDateKey(dueDate) ? dueDate : null,
    ),
    createdAt:
      typeof createdAt === "number" && Number.isFinite(createdAt)
        ? createdAt
        : 0,
    updatedAt:
      typeof updatedAt === "number" && Number.isFinite(updatedAt)
        ? updatedAt
        : 0,
  };
}

/** 读出保存的看板；记录损坏时抛错（不覆盖原记录）。 */
export function parseBoard(raw: string | null): readonly BoardTask[] {
  if (!raw) return [];
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data) || !Array.isArray(data.tasks))
    throw new Error("任务看板记录损坏");
  const tasks = data.tasks.map(parseTask);
  if (tasks.some((task) => task === null)) throw new Error("任务看板记录损坏");
  const valid = tasks as BoardTask[];
  if (new Set(valid.map((task) => task.id)).size !== valid.length)
    throw new Error("任务看板记录损坏");
  return valid;
}

export const sameLink = (
  a: Pick<TaskSessionLink, "workspacePath" | "agentKey" | "sessionId">,
  b: Pick<TaskSessionLink, "workspacePath" | "agentKey" | "sessionId">,
) =>
  a.sessionId === b.sessionId &&
  a.agentKey === b.agentKey &&
  pathKey(a.workspacePath) === pathKey(b.workspacePath);

/** 列内按顺序排好的任务。 */
export function columnTasks(
  tasks: readonly BoardTask[],
  column: TaskColumn,
): BoardTask[] {
  return tasks
    .filter((task) => task.column === column)
    .sort((a, b) => a.order - b.order || b.createdAt - a.createdAt);
}

export function matchesFilter(task: BoardTask, filter: BoardFilter): boolean {
  if (filter.kind === "all") return true;
  if (filter.kind === "none") return task.project === null;
  return (
    task.project !== null && pathKey(task.project) === pathKey(filter.path)
  );
}

export function createBoard(deps: BoardDeps) {
  const now = deps.now ?? Date.now;
  const nextId =
    deps.id ??
    (() =>
      `task-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  let initial: readonly BoardTask[] = [];
  let loadError = "";
  try {
    initial = parseBoard(deps.read());
  } catch (error) {
    loadError = error instanceof Error ? error.message : String(error);
  }
  const store = createStore<BoardState>(() => ({
    tasks: initial,
    error: loadError,
    filter: { kind: "all" },
    detail: null,
    sending: [],
    highlightedIds: [],
    followUps: {},
    hasSupervisor: false,
    ...defaultView,
  }));
  let writing: Promise<unknown> = Promise.resolve();
  let disposed = false;

  function assertAvailable() {
    if (disposed) throw new Error("任务看板已关闭");
    if (loadError) throw new Error(loadError);
  }

  /** 先改内存再写盘；写失败时回滚这一次改动。 */
  function commit(
    change: (tasks: readonly BoardTask[]) => readonly BoardTask[],
  ): Promise<void> {
    assertAvailable();
    const before = store.getState().tasks;
    const after = change(before);
    if (after === before) return Promise.resolve();
    store.setState({ tasks: after, error: "" });
    const operation = writing.then(() =>
      deps.write({ version: 1, tasks: store.getState().tasks }),
    );
    writing = operation.catch(() => undefined);
    return operation.catch((error: unknown) => {
      if (disposed) return;
      const message = error instanceof Error ? error.message : String(error);
      // 只撤回本次改动涉及的任务，保留之后成功的其他改动。
      const current = store.getState().tasks;
      const beforeById = new Map(before.map((task) => [task.id, task]));
      const afterById = new Map(after.map((task) => [task.id, task]));
      const touched = new Set(
        [...beforeById.keys(), ...afterById.keys()].filter(
          (id) => beforeById.get(id) !== afterById.get(id),
        ),
      );
      const restored = [
        ...current.filter((task) => !touched.has(task.id)),
        ...before.filter((task) => touched.has(task.id)),
      ];
      store.setState({ tasks: restored, error: `任务没有保存：${message}` });
      throw new Error(message);
    });
  }

  const update = (id: string, change: (task: BoardTask) => BoardTask) =>
    commit((tasks) => {
      const index = tasks.findIndex((task) => task.id === id);
      if (index < 0) return tasks;
      const next = change(tasks[index]!);
      if (next === tasks[index]) return tasks;
      return tasks.map((task, position) =>
        position === index ? { ...next, updatedAt: now() } : task,
      );
    });

  /** 放到某列 before 之前（缺省放最上面）时的顺序值。 */
  function orderAt(
    tasks: readonly BoardTask[],
    column: TaskColumn,
    movingId: string,
    beforeId?: string | null,
  ): number {
    const list = columnTasks(tasks, column).filter(
      (task) => task.id !== movingId,
    );
    if (!list.length) return 0;
    if (beforeId === null) return list[list.length - 1]!.order + 1;
    const index =
      beforeId === undefined
        ? 0
        : list.findIndex((task) => task.id === beforeId);
    if (index <= 0) return list[0]!.order - 1;
    return (list[index - 1]!.order + list[index]!.order) / 2;
  }

  function move(
    id: string,
    column: TaskColumn,
    beforeId?: string | null,
  ): Promise<void> {
    return commit((tasks) => {
      const task = tasks.find((item) => item.id === id);
      if (!task || beforeId === id) return tasks;
      const order = orderAt(tasks, column, id, beforeId);
      if (task.column === column && task.order === order) return tasks;
      return tasks.map((item) =>
        item.id === id ? { ...item, column, order, updatedAt: now() } : item,
      );
    });
  }

  return {
    store,
    /** 新建一条任务（放在该列最上面），返回它的 ID。 */
    async create(input: {
      title: string;
      notes?: string;
      project?: string | null;
      column?: TaskColumn;
      startDate?: DateKey | null;
      dueDate?: DateKey | null;
    }): Promise<string> {
      const title = input.title.trim();
      if (!title) throw new Error("请填写任务标题");
      const id = nextId();
      const column = input.column ?? "todo";
      await commit((tasks) => [
        ...tasks,
        {
          id,
          title,
          column,
          notes: input.notes?.trim() ?? "",
          order: orderAt(tasks, column, id),
          project: input.project ?? null,
          sessions: [],
          ...normalizeDates(input.startDate ?? null, input.dueDate ?? null),
          createdAt: now(),
          updatedAt: now(),
        },
      ]);
      return id;
    },
    change(id: string, patch: TaskPatch): Promise<void> {
      return update(id, (task) => {
        const title =
          patch.title === undefined
            ? task.title
            : patch.title.trim() || task.title;
        const notes = patch.notes === undefined ? task.notes : patch.notes;
        const project =
          patch.project === undefined ? task.project : patch.project;
        if (
          title === task.title &&
          notes === task.notes &&
          project === task.project
        )
          return task;
        return { ...task, title, notes, project };
      });
    },
    /**
     * 排期：截止日为空即清除日期。开始晚于截止时，keep 指明以哪个为准（见 normalizeDates）。
     */
    setDates(
      id: string,
      dates: TaskDates,
      keep: "start" | "due" = "due",
    ): Promise<void> {
      return update(id, (task) => {
        const next = normalizeDates(dates.startDate, dates.dueDate, keep);
        return next.startDate === task.startDate &&
          next.dueDate === task.dueDate
          ? task
          : { ...task, ...next };
      });
    },
    /** 移到某列：beforeId 为放在哪张卡片之前（undefined 放最上面，null 放最下面）。 */
    move,
    /** 在本列里上移或下移一位（键盘操作）。 */
    shift(id: string, offset: -1 | 1): Promise<void> {
      const tasks = store.getState().tasks;
      const task = tasks.find((item) => item.id === id);
      if (!task) return Promise.resolve();
      const list = columnTasks(tasks, task.column);
      const index = list.findIndex((item) => item.id === id);
      const target = index + offset;
      if (target < 0 || target >= list.length) return Promise.resolve();
      const before =
        offset < 0 ? list[target]!.id : (list[target + 1]?.id ?? null);
      return move(id, task.column, before);
    },
    remove(id: string): Promise<void> {
      if (store.getState().detail === id) store.setState({ detail: null });
      return commit((tasks) =>
        tasks.some((task) => task.id === id)
          ? tasks.filter((task) => task.id !== id)
          : tasks,
      );
    },
    /** 关联会话；startWork 为真时待办任务顺带进入「进行中」。 */
    link(
      id: string,
      link: Omit<TaskSessionLink, "linkedAt">,
      startWork = false,
    ): Promise<void> {
      return update(id, (task) => {
        const exists = task.sessions.some((item) => sameLink(item, link));
        const column =
          startWork && task.column === "todo" ? "doing" : task.column;
        if (exists && column === task.column) return task;
        const order =
          column === task.column
            ? task.order
            : orderAt(store.getState().tasks, column, id);
        return {
          ...task,
          column,
          order,
          project: task.project ?? link.workspacePath,
          sessions: exists
            ? task.sessions
            : [...task.sessions, { ...link, linkedAt: now() }],
        };
      });
    },
    unlink(
      id: string,
      link: Pick<TaskSessionLink, "workspacePath" | "agentKey" | "sessionId">,
    ): Promise<void> {
      return update(id, (task) =>
        task.sessions.some((item) => sameLink(item, link))
          ? {
              ...task,
              sessions: task.sessions.filter((item) => !sameLink(item, link)),
            }
          : task,
      );
    },
    /** 整批恢复任务列表（Supervisor 批次撤销用）。 */
    restore(tasks: readonly BoardTask[]): Promise<void> {
      return commit(() => tasks);
    },
    dispose: () => {
      disposed = true;
    },
  };
}

export type Board = ReturnType<typeof createBoard>;
