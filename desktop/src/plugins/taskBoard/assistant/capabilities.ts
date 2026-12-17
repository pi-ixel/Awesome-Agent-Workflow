/**
 * 任务看板全局事务能力（Layer 1）：供 Supervisor 的对话调用。
 *
 * - 只做人在看板上能做的事（查任务、查项目、建/改/排期/移动任务、交给 Supervisor）；
 * - 不提供删除能力；所有写操作实时同步到看板并触发 onMutated 供高亮与批次撤销使用。
 */
import { pathKey } from "../../../shared/panelPaths.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type { ProjectService } from "../../project/service.ts";
import type { ToolRunner } from "../types.ts";
import {
  dateRangeText,
  dueMark,
  dueMarkText,
  isDateKey,
  normalizeDates,
  toDateKey,
  type DateKey,
  type TaskDates,
} from "../board/dates.ts";
import {
  indexActivity,
  linkStatus,
  taskStatus,
  type LinkStatus,
} from "../board/sessionStatus.ts";
import {
  columnTasks,
  taskColumns,
  type Board,
  type BoardTask,
  type TaskColumn,
} from "../board/state.ts";
export interface BoardCapabilitiesDeps {
  readonly board: Board;
  readonly project: ProjectService;
  /** 生成等人确认的跟进项；派发只能由人点「开始」。 */
  readonly handOver: (taskId: string, workspacePath?: string) => Promise<void>;
  /** 看板之外的工具：跟进项、会话和工作流，由 Supervisor 提供。 */
  readonly runSupervisorTool?: ToolRunner;
  readonly now?: () => Date;
}

const columnLabel: Readonly<Record<TaskColumn, string>> = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
};

const statusLabel: Readonly<Record<LinkStatus, string>> = {
  waiting: "会话待处理",
  failed: "会话出错",
  unread: "会话已完成未查看",
  running: "会话运行中",
  cancelled: "会话已停止",
};

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

function parseDateArg(value: unknown, name: string): DateKey | null {
  const raw = text(value);
  if (!raw) return null;
  if (!isDateKey(raw))
    throw new Error(`${name} 应为 YYYY-MM-DD 格式的日期：${text(value)}`);
  return raw;
}

function parseDatesArg(args: Record<string, unknown>): TaskDates {
  const startDate = parseDateArg(args.startDate, "startDate");
  const dueDate = parseDateArg(args.dueDate, "dueDate");
  if (startDate && !dueDate) throw new Error("设开始日时也要给截止日 dueDate");
  if (startDate && dueDate && startDate > dueDate)
    throw new Error("开始日不能晚于截止日");
  return normalizeDates(startDate, dueDate);
}

function parseColumn(value: unknown): TaskColumn | null {
  const raw = text(value);
  if (!raw) return null;
  if (raw === "todo" || raw === "doing" || raw === "done") return raw;
  throw new Error(`无效列：${raw}（应为 todo / doing / done）`);
}

function knownProjects(project: ProjectService, tasks: readonly BoardTask[]) {
  const workspace = project.projects.workspace.getState();
  const byKey = new Map<string, string>();
  const add = (path: string | null | undefined) => {
    if (!path) return;
    const key = pathKey(path);
    if (!byKey.has(key)) byKey.set(key, path);
  };
  add(workspace.activePath);
  add(workspace.selectedPath);
  for (const path of workspace.pinnedPaths) add(path);
  for (const entry of workspace.recentWorkspaces) add(entry.path);
  for (const task of tasks) add(task.project);
  const nameOf = (path: string) =>
    workspace.projectFolders?.[pathKey(path)]?.name || basenameOf(path);
  return {
    list: [...byKey.values()].map((path) => ({ path, name: nameOf(path) })),
    nameOf,
  };
}

function resolveProject(
  input: string,
  known: readonly { readonly path: string; readonly name: string }[],
): string {
  const normalized = pathKey(input);
  const byPath = known.find((item) => pathKey(item.path) === normalized);
  if (byPath) return byPath.path;
  const lower = input.toLowerCase();
  const byName = known.filter((item) => item.name.toLowerCase() === lower);
  if (byName.length === 1) return byName[0]!.path;
  if (byName.length > 1)
    throw new Error(
      `项目名「${input}」匹配多个项目，请传完整路径：${byName.map((i) => i.path).join("、")}`,
    );
  if (/[\\/]/.test(input)) return input;
  throw new Error(
    `未找到项目「${input}」。已知项目：${known.map((i) => `${i.name}(${i.path})`).join("、") || "（无）"}`,
  );
}

const datesText = (dates: TaskDates, today: DateKey) =>
  dates.dueDate
    ? dateRangeText(dates, today) + (dates.startDate ? "" : " 截止")
    : "未排期";

export function createBoardCapabilities(deps: BoardCapabilitiesDeps) {
  const todayKey = () => toDateKey(deps.now?.() ?? new Date());
  const lookup = () =>
    indexActivity(deps.project.sessions.activity.getState().entries);

  async function run(
    name: string,
    args: Record<string, unknown>,
    /** 改了哪些任务，供高亮与批次撤销使用。 */
    onMutated?: (taskIds: readonly string[]) => void,
  ): Promise<string> {
    const tasks = deps.board.store.getState().tasks;
    const today = todayKey();
    const projects = knownProjects(deps.project, tasks);
    switch (name) {
      case "board_list_tasks": {
        const col = text(args.column);
        const projectArg = text(args.project);
        const overdueOnly = args.overdueOnly === true;
        const dueFrom = parseDateArg(args.dueFrom, "dueFrom");
        const dueTo = parseDateArg(args.dueTo, "dueTo");
        const query = text(args.query).toLowerCase();
        const projectFilter = !projectArg
          ? undefined
          : projectArg.toLowerCase() === "none"
            ? null
            : resolveProject(projectArg, projects.list);

        const ordered = taskColumns.flatMap((c) => columnTasks(tasks, c));
        const filtered = ordered.filter((task) => {
          if (col === "open") {
            if (task.column === "done") return false;
          } else if (col && task.column !== col) {
            return false;
          }
          if (projectFilter === null) {
            if (task.project !== null) return false;
          } else if (projectFilter !== undefined) {
            if (
              !task.project ||
              pathKey(task.project) !== pathKey(projectFilter)
            )
              return false;
          }
          if (overdueOnly) {
            if (dueMark(task, today)?.kind !== "overdue") return false;
          }
          if (dueFrom && (!task.dueDate || task.dueDate < dueFrom))
            return false;
          if (dueTo && (!task.dueDate || task.dueDate > dueTo)) return false;
          if (
            query &&
            !task.title.toLowerCase().includes(query) &&
            !task.notes.toLowerCase().includes(query)
          )
            return false;
          return true;
        });

        if (!filtered.length) return `共 0 条任务（今天 ${today}）。`;
        const activity = lookup();
        const lines = filtered.map((task) => {
          const mark = dueMark(task, today);
          const datePart = task.dueDate
            ? `${datesText(task, today)}${mark ? ` · ${dueMarkText(mark)}` : ""}`
            : "未排期";
          const status = taskStatus(task, activity);
          const sessionPart = status
            ? statusLabel[status]
            : task.sessions.length
              ? `已关联 ${task.sessions.length} 个会话`
              : "";
          const projectPart = task.project
            ? projects.nameOf(task.project)
            : "不挂项目";
          const notePreview = task.notes.trim().split(/\r?\n/)[0]?.slice(0, 60);
          return [
            `- [${task.id}] ${task.title}`,
            `  状态：${columnLabel[task.column]} | 项目：${projectPart} | 日期：${datePart}${sessionPart ? ` | ${sessionPart}` : ""}`,
            ...(notePreview ? [`  备注：${notePreview}`] : []),
          ].join("\n");
        });
        return `今天 ${today}，共 ${filtered.length} 条任务：\n${lines.join("\n")}`;
      }

      case "board_get_task": {
        const taskId = text(args.taskId);
        const task = tasks.find((item) => item.id === taskId);
        if (!task) throw new Error(`未找到任务：${taskId}`);
        const activity = lookup();
        const mark = dueMark(task, today);
        const sessions = task.sessions.length
          ? task.sessions
              .map((link) => {
                const status = linkStatus(activity(link));
                return `  - [${link.sessionId}] ${link.title || link.sessionId}（${status ? statusLabel[status] : "空闲/未打开"}）`;
              })
              .join("\n")
          : "  （无）";
        return [
          `ID：${task.id}`,
          `标题：${task.title}`,
          `状态：${columnLabel[task.column]}`,
          `项目：${task.project ? `${projects.nameOf(task.project)} (${task.project})` : "不挂项目"}`,
          `日期：${datesText(task, today)}${mark ? `（${dueMarkText(mark)}）` : ""}`,
          `备注：\n${task.notes.trim() || "（无）"}`,
          `关联会话：\n${sessions}`,
        ].join("\n");
      }

      case "board_list_projects": {
        if (!projects.list.length) return "当前没有已知项目。";
        const lines = projects.list.map((item) => {
          const open = tasks.filter(
            (task) =>
              task.column !== "done" &&
              task.project !== null &&
              pathKey(task.project) === pathKey(item.path),
          ).length;
          return `- ${item.name} | 路径：${item.path} | 未完成任务：${open}`;
        });
        return `已知项目（${projects.list.length} 个）：\n${lines.join("\n")}`;
      }

      case "board_create_task": {
        const title = text(args.title);
        if (!title) throw new Error("请提供任务标题");
        const column = parseColumn(args.column) ?? "todo";
        const projectArg = text(args.project);
        const projectPath =
          !projectArg || projectArg.toLowerCase() === "none"
            ? null
            : resolveProject(projectArg, projects.list);
        const dates = parseDatesArg(args);
        const id = await deps.board.create({
          title,
          notes: text(args.notes),
          project: projectPath,
          column,
          ...dates,
        });
        onMutated?.([id]);
        return `已新建任务 [${id}]「${title}」（${columnLabel[column]}，${projectPath ? projects.nameOf(projectPath) : "不挂项目"}${dates.dueDate ? `，${datesText(dates, today)}` : ""}）`;
      }

      case "board_update_task": {
        const taskId = text(args.taskId);
        const task = tasks.find((item) => item.id === taskId);
        if (!task) throw new Error(`未找到任务：${taskId}`);
        const patch: {
          title?: string;
          notes?: string;
          project?: string | null;
        } = {};
        if ("title" in args && args.title !== undefined) {
          const title = text(args.title);
          if (!title) throw new Error("任务标题不能为空");
          patch.title = title;
        }
        if ("notes" in args && args.notes !== undefined) {
          const content = text(args.notes);
          patch.notes =
            args.notesMode === "replace" || !task.notes.trim()
              ? content
              : content
                ? `${task.notes.trimEnd()}\n\n${content}`
                : task.notes;
        }
        if ("project" in args && args.project !== undefined) {
          const raw = text(args.project);
          patch.project =
            !raw || raw.toLowerCase() === "none"
              ? null
              : resolveProject(raw, projects.list);
        }
        if (Object.keys(patch).length > 0)
          await deps.board.change(taskId, patch);

        if (args.clearDates === true) {
          await deps.board.setDates(taskId, { startDate: null, dueDate: null });
        } else if (
          ("dueDate" in args && args.dueDate !== undefined) ||
          ("startDate" in args && args.startDate !== undefined)
        ) {
          const dueDate =
            "dueDate" in args
              ? parseDateArg(args.dueDate, "dueDate")
              : task.dueDate;
          const startDate =
            "startDate" in args
              ? parseDateArg(args.startDate, "startDate")
              : task.startDate;
          if (startDate && !dueDate)
            throw new Error("设开始日时也要给截止日 dueDate");
          if (startDate && dueDate && startDate > dueDate)
            throw new Error("开始日不能晚于截止日");
          await deps.board.setDates(taskId, normalizeDates(startDate, dueDate));
        }
        onMutated?.([taskId]);
        return `已更新任务 [${taskId}]「${patch.title ?? task.title}」`;
      }

      case "board_move_task": {
        const taskId = text(args.taskId);
        const task = tasks.find((item) => item.id === taskId);
        if (!task) throw new Error(`未找到任务：${taskId}`);
        const targetColumn = parseColumn(args.column) ?? task.column;
        const beforeIdArg = text(args.beforeId);
        const position = text(args.position);
        const beforeId = beforeIdArg
          ? beforeIdArg
          : position === "bottom"
            ? null
            : undefined;
        await deps.board.move(taskId, targetColumn, beforeId);
        onMutated?.([taskId]);
        return `已将任务 [${taskId}]「${task.title}」移至「${columnLabel[targetColumn]}」`;
      }

      case "board_dispatch_task": {
        const taskId = text(args.taskId);
        const task = tasks.find((item) => item.id === taskId);
        if (!task) throw new Error(`未找到任务：${taskId}`);
        const projectArg = text(args.project);
        const workspacePath = projectArg
          ? resolveProject(projectArg, projects.list)
          : undefined;
        await deps.handOver(taskId, workspacePath);
        return `已为任务「${task.title}」整理好跟进项，等用户点「开始」后执行${task.project || workspacePath ? "" : "；还没有项目，请问用户放在哪个项目"}`;
      }

      default:
        if (!name.startsWith("board_") && deps.runSupervisorTool)
          return deps.runSupervisorTool(name, args);
        throw new Error(`未知工具：${name}`);
    }
  }

  return { run };
}

export type BoardCapabilities = ReturnType<typeof createBoardCapabilities>;
