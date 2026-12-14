/**
 * 任务看板全局事务能力（Layer 1）：供 Supervisor 的对话调用。
 *
 * - 只做人在看板上能做的事（查任务、查项目、建/改/排期/移动任务、交给 Supervisor）；
 * - 不提供删除能力；所有写操作实时同步到看板并触发 onMutated 供高亮与批次撤销使用。
 */
import { pathKey } from "../../../shared/panelPaths.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type {
  SessionSnapshotInspectRequest,
  SessionSnapshotInspectResponse,
  SessionSnapshotOverviewItem,
} from "../../host/types.ts";
import type { ProjectService } from "../../project/service.ts";
import type { TaskSupervisor, ToolRunner } from "../types.ts";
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
import {
  extractLiveOutline,
  extractLiveOverview,
  extractLiveRead,
  formatSessionOutline,
  formatSessionOverview,
  formatSessionRead,
  indexKnownSessions,
  snapshotScopeOf,
  type KnownSession,
} from "./sessionPerception.ts";

export interface BoardCapabilitiesDeps {
  readonly board: Board;
  readonly project: ProjectService;
  /** 生成等人确认的跟进项；派发只能由人点「开始」。 */
  readonly handOver: (taskId: string, workspacePath?: string) => Promise<void>;
  /** 跟进项工具（follow_up_*，以及查会话、问会话和查工作流）。 */
  readonly runFollowUpTool?: ToolRunner;
  /** 看板和目录缓存里没有的会话，按 ID 再找一次。 */
  readonly findSession?: TaskSupervisor["findSession"];
  readonly inspectSessionSnapshot?: (
    request: SessionSnapshotInspectRequest,
  ) => Promise<SessionSnapshotInspectResponse>;
  readonly now?: () => Date;
  readonly onMutated?: (taskIds: readonly string[]) => void;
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
  ): Promise<string> {
    const tasks = deps.board.store.getState().tasks;
    const today = todayKey();
    const projects = knownProjects(deps.project, tasks);
    /** 先认看板和目录里的；没有时按 ID 在全部本机记录里找。 */
    const knownSession = async (
      sessionId: string,
    ): Promise<KnownSession | undefined> => {
      const listed = indexKnownSessions(tasks, deps.project).find(
        (session) => session.sessionId === sessionId,
      );
      if (listed) return listed;
      const found = await deps.findSession?.(sessionId);
      return (
        found && {
          sessionId: found.sessionId,
          workspacePath: found.workspacePath,
          agentKey: found.agentKey,
          title: found.title,
          updatedAt: found.updatedAt
            ? new Date(found.updatedAt).toISOString()
            : null,
          status: null,
          linkedTaskIds: [],
        }
      );
    };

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

      case "board_list_sessions": {
        const projectArg = text(args.project);
        const projectFilter = projectArg
          ? resolveProject(projectArg, projects.list)
          : undefined;
        const unlinkedOnly = args.unlinkedOnly === true;
        const activeOnly = args.activeOnly === true;
        const rawLimit =
          typeof args.limit === "number" && Number.isFinite(args.limit)
            ? Math.trunc(args.limit)
            : 20;
        const limit = Math.max(1, Math.min(50, rawLimit));

        const allSessions = indexKnownSessions(tasks, deps.project);
        const filtered = allSessions.filter((s) => {
          if (
            projectFilter &&
            pathKey(s.workspacePath) !== pathKey(projectFilter)
          )
            return false;
          if (unlinkedOnly && s.linkedTaskIds.length > 0) return false;
          if (activeOnly && !s.status) return false;
          return true;
        });
        if (!filtered.length) return "共 0 个匹配的会话。";
        const shown = filtered.slice(0, limit);
        const lines = shown.map((s) => {
          const proj = s.workspacePath
            ? projects.nameOf(s.workspacePath)
            : "未知项目";
          const st = s.status ? statusLabel[s.status] : "空闲/未打开";
          const linked = s.linkedTaskIds.length
            ? `已关联任务 ${s.linkedTaskIds.join(", ")}`
            : "未关联看板任务";
          const updated = s.updatedAt
            ? ` | 更新：${s.updatedAt.slice(0, 16).replace("T", " ")}`
            : "";
          return `- [${s.sessionId}] ${s.title}\n  项目：${proj} | 状态：${st} | ${linked}${updated}`;
        });
        return `共 ${filtered.length} 个会话${filtered.length > shown.length ? `（展示前 ${shown.length} 个）` : ""}：\n${lines.join("\n")}`;
      }

      case "board_sessions_overview": {
        const rawSessionIds = Array.isArray(args.sessionIds)
          ? args.sessionIds
              .filter(
                (v): v is string =>
                  typeof v === "string" && v.trim().length > 0,
              )
              .map((v) => v.trim())
          : [];
        const rawTaskIds = Array.isArray(args.taskIds)
          ? args.taskIds
              .filter(
                (v): v is string =>
                  typeof v === "string" && v.trim().length > 0,
              )
              .map((v) => v.trim())
          : [];
        const targetIds: string[] = [];
        const seen = new Set<string>();
        const pushId = (id: string) => {
          if (!seen.has(id)) {
            seen.add(id);
            targetIds.push(id);
          }
        };
        for (const id of rawSessionIds) pushId(id);
        for (const tid of rawTaskIds) {
          const task = tasks.find((t) => t.id === tid);
          if (task) {
            for (const link of task.sessions) pushId(link.sessionId);
          }
        }
        if (!targetIds.length)
          throw new Error("请提供 sessionIds 或包含关联会话的 taskIds");

        const recentTurns =
          typeof args.recentTurns === "number" &&
          Number.isFinite(args.recentTurns)
            ? Math.max(1, Math.min(10, Math.trunc(args.recentTurns)))
            : 4;
        const cappedIds = targetIds.slice(0, 12);
        const knownMap = new Map(
          (await Promise.all(cappedIds.map(knownSession))).flatMap((s) =>
            s ? [[s.sessionId, s] as const] : [],
          ),
        );

        const resolved: {
          readonly id: string;
          readonly session?: KnownSession;
          readonly scope?: string;
          readonly live?: ReturnType<
            NonNullable<ProjectService["sessions"]["readLiveSession"]>
          >;
        }[] = cappedIds.map((id) => {
          const session = knownMap.get(id);
          if (!session) return { id };
          const live = deps.project.sessions.readLiveSession?.({
            workspacePath: session.workspacePath,
            agentKey: session.agentKey,
            sessionId: session.sessionId,
          });
          return { id, session, scope: snapshotScopeOf(session), live };
        });

        const diskScopes = resolved
          .filter((r) => r.session && !r.live && r.scope)
          .map((r) => r.scope!);
        const diskByScope = new Map<string, SessionSnapshotOverviewItem>();
        if (diskScopes.length > 0 && deps.inspectSessionSnapshot) {
          const resp = await deps.inspectSessionSnapshot({
            mode: "overview",
            scopes: diskScopes,
            recentTurns,
          });
          if (resp.mode === "overview") {
            for (const item of resp.items) diskByScope.set(item.scope, item);
          }
        }

        const sections = resolved.map((entry) => {
          if (!entry.session) {
            return `### [${entry.id}]\n未在已知会话或看板关联中找到该会话。`;
          }
          const proj = entry.session.workspacePath
            ? projects.nameOf(entry.session.workspacePath)
            : "未知项目";
          const overview: SessionSnapshotOverviewItem = entry.live
            ? extractLiveOverview(entry.scope!, entry.live, recentTurns, 420)
            : (diskByScope.get(entry.scope!) ?? {
                scope: entry.scope!,
                found: false,
                totalTurns: 0,
                recentTurns: [],
              });
          return formatSessionOverview(
            entry.session,
            overview,
            proj,
            entry.live,
          );
        });
        return sections.join("\n\n");
      }

      case "board_session_outline": {
        const sessionId = text(args.sessionId);
        if (!sessionId) throw new Error("请提供 sessionId");
        const session = await knownSession(sessionId);
        if (!session) throw new Error(`未找到会话：${sessionId}`);
        const proj = session.workspacePath
          ? projects.nameOf(session.workspacePath)
          : "未知项目";
        const live = deps.project.sessions.readLiveSession?.({
          workspacePath: session.workspacePath,
          agentKey: session.agentKey,
          sessionId: session.sessionId,
        });
        if (live) {
          return formatSessionOutline(
            session,
            extractLiveOutline(live),
            proj,
            live,
          );
        }
        if (!deps.inspectSessionSnapshot) {
          return formatSessionOutline(
            session,
            { found: false, totalTurns: 0, truncated: false, turns: [] },
            proj,
          );
        }
        const resp = await deps.inspectSessionSnapshot({
          mode: "outline",
          scope: snapshotScopeOf(session),
        });
        if (resp.mode !== "outline")
          throw new Error("会话目录读取返回格式异常");
        return formatSessionOutline(session, resp, proj);
      }

      case "board_session_read": {
        const sessionId = text(args.sessionId);
        if (!sessionId) throw new Error("请提供 sessionId");
        const session = await knownSession(sessionId);
        if (!session) throw new Error(`未找到会话：${sessionId}`);
        const proj = session.workspacePath
          ? projects.nameOf(session.workspacePath)
          : "未知项目";
        const fromTurn =
          typeof args.fromTurn === "number" && Number.isFinite(args.fromTurn)
            ? Math.max(1, Math.trunc(args.fromTurn))
            : undefined;
        const toTurn =
          typeof args.toTurn === "number" && Number.isFinite(args.toTurn)
            ? Math.max(1, Math.trunc(args.toTurn))
            : undefined;
        const query = text(args.query) || undefined;
        const includeTools = args.includeTools === true;
        const maxChars =
          typeof args.maxCharsPerTurn === "number" &&
          Number.isFinite(args.maxCharsPerTurn)
            ? Math.max(200, Math.min(6000, Math.trunc(args.maxCharsPerTurn)))
            : 2000;

        const live = deps.project.sessions.readLiveSession?.({
          workspacePath: session.workspacePath,
          agentKey: session.agentKey,
          sessionId: session.sessionId,
        });
        if (live) {
          return formatSessionRead(
            session,
            extractLiveRead(live, {
              fromTurn,
              toTurn,
              query,
              includeTools,
              maxChars,
            }),
            proj,
            live,
          );
        }
        if (!deps.inspectSessionSnapshot) {
          return formatSessionRead(
            session,
            { found: false, totalTurns: 0, truncated: false, turns: [] },
            proj,
          );
        }
        const resp = await deps.inspectSessionSnapshot({
          mode: "read",
          scope: snapshotScopeOf(session),
          ...(fromTurn !== undefined ? { fromTurn } : {}),
          ...(toTurn !== undefined ? { toTurn } : {}),
          ...(query ? { query } : {}),
          includeTools,
          maxChars,
        });
        if (resp.mode !== "read") throw new Error("会话详情读取返回格式异常");
        return formatSessionRead(session, resp, proj);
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
        deps.onMutated?.([id]);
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
        deps.onMutated?.([taskId]);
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
        deps.onMutated?.([taskId]);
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
        if (
          (name.startsWith("follow_up_") ||
            name === "session_find" ||
            name === "workflow_list" ||
            name.startsWith("session_ask")) &&
          deps.runFollowUpTool
        )
          return deps.runFollowUpTool(name, args);
        throw new Error(`未知工具：${name}`);
    }
  }

  return { run };
}

export type BoardCapabilities = ReturnType<typeof createBoardCapabilities>;
