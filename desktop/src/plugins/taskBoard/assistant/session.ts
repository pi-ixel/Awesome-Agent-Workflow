/**
 * 事务助理会话与领域规则（Layer 2）：
 *
 * - 复用 ADR 037 ephemeral 插件会话，不污染业务项目侧栏；
 * - 支持用户自定义快捷指令（日报/周报/自定义提示词）与指定任务范围；
 * - 维护单轮批次撤销快照与卡片短暂高亮；
 * - 领域规则独立组织，未来可直接并入应用级「全职管家」。
 */
import { createStore } from "zustand/vanilla";
import {
  pluginMessage,
  type MessageDisplay,
} from "../../../shared/messageDisplay.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type { McpServer } from "../../../contracts/acp/protocol.ts";
import type { ProjectService, SessionTarget } from "../../project/service.ts";
import type { AcpSessionPort } from "../../acpRuntime/types.ts";
import { dateRangeText, toDateKey } from "../board/dates.ts";
import type {
  Board,
  BoardFilter,
  BoardTask,
  TaskColumn,
} from "../board/state.ts";
import {
  DEFAULT_QUICK_ACTIONS,
  parseQuickActions,
  serializeQuickActions,
  type AssistantQuickAction,
} from "./quickActions.ts";

export { DEFAULT_QUICK_ACTIONS, type AssistantQuickAction };

const weekdayNames = [
  "周日",
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六",
] as const;

const columnLabel: Readonly<Record<TaskColumn, string>> = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
};

export interface UndoBatch {
  readonly snapshot: readonly BoardTask[];
  readonly count: number;
}

export interface AssistantState {
  readonly target: (SessionTarget & { readonly sessionId: string }) | null;
  readonly starting: boolean;
  readonly running: boolean;
  readonly error: string;
  readonly undoBatch: UndoBatch | null;
  readonly quickActions: readonly AssistantQuickAction[];
  /** 用户明确勾选的任务 ID；为空表示不限（按当前看板筛选范围）。 */
  readonly selectedTaskIds: readonly string[];
}

function formatSelectedTasksBlock(
  selectedTasks: readonly BoardTask[],
  projectName: (path: string) => string,
  today: string,
): string {
  if (!selectedTasks.length) return "";
  const lines = selectedTasks.map((task) => {
    const projectText = task.project ? projectName(task.project) : "不挂项目";
    const dateText = task.dueDate ? dateRangeText(task, today) : "未排期";
    return `- [${task.id}] ${task.title}（${columnLabel[task.column]} · ${projectText} · ${dateText}）`;
  });
  return [
    `【本次仅针对以下 ${selectedTasks.length} 项指定任务处理，请勿将其余看板任务纳入结果】`,
    ...lines,
  ].join("\n");
}

/** 事务助理的首轮折叠指令（领域规则 + 当前上下文 + 可选指定任务范围）。 */
export function buildAssistantFirstMessage(
  request: string,
  filter: BoardFilter,
  projectName: (path: string) => string,
  selectedTasks: readonly BoardTask[] = [],
  now = new Date(),
): { readonly text: string; readonly display: MessageDisplay } {
  const today = toDateKey(now);
  const weekday = weekdayNames[now.getDay()] ?? "";
  const scopeText =
    filter.kind === "all"
      ? "全部项目"
      : filter.kind === "none"
        ? "不挂项目的任务"
        : `项目「${projectName(filter.path)}」（${filter.path}）`;

  const rules = [
    `你是任务看板内置的「事务助理」（整理辅助型）。今天是 ${today}（${weekday}），用户当前看板筛选范围：${scopeText}。`,
    "",
    "工作原则：",
    "- 直接高效、克制简洁：用户要你查就给清晰清单，要你建/改/排期/移列就直接调用 board_* 工具完成，再简明汇报结果；不要长篇说教。",
    "- 行动前先用 board_list_tasks / board_list_projects / board_list_sessions 查清现状，不要凭空猜测任务 ID、会话 ID 或项目路径。",
    "- 渐进式探索会话内容：需要了解任务真实进展、排查卡点或写日报/周报时，先用 board_sessions_overview 批量读轮廓（含首轮需求与最近几轮），若信息不足或会话较长，再主动用 board_session_outline 看全貌目录、用 board_session_read 按轮次或关键词深挖。",
    "- 若用户指定了任务列表，严格只基于这些指定任务及其关联会话生成汇报、梳理或批量操作（可用 board_get_task 和 board_sessions_overview 读详细备注与会话进展），忽略看板上的其他任务。",
    "- 速记拆解：用户粘贴纪要或想法时，提炼简短标题与必要备注，尽量匹配已有项目（当前在单个项目筛选下时默认归入该项目），无法确定项目时留空（不挂项目）并说明。",
    "- 今日梳理：优先突出 ① 关联会话待处理/出错/已完成未查看（结合会话实际内容说明卡点或产出） ② 逾期与今天到期 ③ 进行中的任务。",
    "- 日期规则：日期一律用 YYYY-MM-DD；开始日必须早于截止日且必须同时提供截止日；批量顺延有开始日的任务时，起止一起平移保持天数不变。",
    "- 安全边界：不要删除任务（看板不提供删除工具，如需删除请建议用户在看板手动确认）；代派单条且已明确项目的任务可直接调用 board_dispatch_task；批量派发（2 条及以上）或任务未挂项目时，先列出待派发清单（任务名 + 目标项目）请用户确认后再执行。",
  ].join("\n");

  const selectionBlock = formatSelectedTasksBlock(
    selectedTasks,
    projectName,
    today,
  );
  const folded = selectionBlock ? `${rules}\n\n${selectionBlock}` : rules;

  return pluginMessage({
    source: "taskBoard",
    foldLabel: selectedTasks.length
      ? `事务助理说明 · 已指定 ${selectedTasks.length} 项任务`
      : "事务助理工作说明",
    folded,
    visible: request.trim(),
  });
}

function buildScopedFollowupMessage(
  request: string,
  selectedTasks: readonly BoardTask[],
  projectName: (path: string) => string,
  now = new Date(),
): { readonly text: string; readonly display: MessageDisplay } {
  const today = toDateKey(now);
  return pluginMessage({
    source: "taskBoard",
    foldLabel: `已指定 ${selectedTasks.length} 项任务`,
    folded: formatSelectedTasksBlock(selectedTasks, projectName, today),
    visible: request.trim(),
  });
}

function resolveAssistantWorkspace(
  project: ProjectService,
  filter: BoardFilter,
): string | null {
  if (filter.kind === "project") return filter.path;
  const workspace = project.projects.workspace.getState();
  return (
    workspace.activePath ??
    workspace.selectedPath ??
    workspace.pinnedPaths[0] ??
    workspace.recentWorkspaces[0]?.path ??
    null
  );
}

export interface AssistantSessionDeps {
  readonly board: Board;
  readonly project: ProjectService;
  readonly bindBoardTools?: (agent: AcpSessionPort["agentInfo"]) => Promise<{
    readonly server: McpServer;
    readonly release: () => Promise<void>;
  } | null>;
  readonly onSessionScope?: (active: boolean, sessionId?: string) => void;
  readonly readQuickActions?: () => string | null;
  readonly writeQuickActions?: (raw: string) => void;
  readonly highlightMs?: number;
}

export function createAssistantController(deps: AssistantSessionDeps) {
  const initialActions = parseQuickActions(deps.readQuickActions?.() ?? null);
  const store = createStore<AssistantState>(() => ({
    target: null,
    starting: false,
    running: false,
    error: "",
    undoBatch: null,
    quickActions: initialActions,
    selectedTaskIds: [],
  }));

  let releaseTools: (() => Promise<void>) | null = null;
  let stopWatch: (() => void) | null = null;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  let turnSnapshot: readonly BoardTask[] | null = null;
  let turnTouched = new Set<string>();
  let disposed = false;

  const projectName = (path: string) =>
    deps.project.projects.workspace.getState().projectFolders?.[pathKey(path)]
      ?.name || basenameOf(path);

  function persistActions(next: readonly AssistantQuickAction[]) {
    store.setState({ quickActions: next });
    deps.writeQuickActions?.(serializeQuickActions(next));
  }

  function saveQuickAction(input: {
    readonly id?: string;
    readonly label: string;
    readonly prompt: string;
    readonly fillOnly?: boolean;
  }) {
    const label = input.label.trim();
    const prompt = input.prompt;
    if (!label || !prompt.trim()) return;
    const current = store.getState().quickActions;
    const id =
      input.id ??
      `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const entry: AssistantQuickAction = {
      id,
      label,
      prompt,
      ...(input.fillOnly ? { fillOnly: true } : {}),
    };
    const exists = current.some((item) => item.id === id);
    persistActions(
      exists
        ? current.map((item) => (item.id === id ? entry : item))
        : [...current, entry],
    );
  }

  function removeQuickAction(id: string) {
    persistActions(
      store.getState().quickActions.filter((item) => item.id !== id),
    );
  }

  function resetQuickActions() {
    persistActions(DEFAULT_QUICK_ACTIONS);
  }

  function setSelectedTaskIds(ids: readonly string[]) {
    const validIds = new Set(
      deps.board.store.getState().tasks.map((t) => t.id),
    );
    const unique = Array.from(new Set(ids.filter((id) => validIds.has(id))));
    store.setState({ selectedTaskIds: unique });
  }

  function toggleSelectedTask(id: string) {
    const current = store.getState().selectedTaskIds;
    setSelectedTaskIds(
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  function clearSelectedTasks() {
    if (store.getState().selectedTaskIds.length > 0)
      store.setState({ selectedTaskIds: [] });
  }

  function resolveSelectedTasks(): readonly BoardTask[] {
    const ids = store.getState().selectedTaskIds;
    if (!ids.length) return [];
    const byId = new Map(
      deps.board.store.getState().tasks.map((task) => [task.id, task]),
    );
    return ids
      .map((id) => byId.get(id))
      .filter((task): task is BoardTask => task !== undefined);
  }

  function flashHighlight(ids: readonly string[]) {
    if (!ids.length) return;
    const merged = Array.from(
      new Set([...deps.board.store.getState().highlightedIds, ...ids]),
    );
    deps.board.store.setState({ highlightedIds: merged });
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      highlightTimer = null;
      deps.board.store.setState({ highlightedIds: [] });
    }, deps.highlightMs ?? 2400);
  }

  /** 由 capabilities 在写操作完成后调用：记录批次撤销与短暂高亮。 */
  function recordMutation(ids: readonly string[]) {
    if (disposed || !ids.length) return;
    flashHighlight(ids);
    if (!turnSnapshot) return;
    for (const id of ids) turnTouched.add(id);
    store.setState({
      undoBatch: { snapshot: turnSnapshot, count: turnTouched.size },
    });
  }

  async function closeCurrent() {
    stopWatch?.();
    stopWatch = null;
    const current = store.getState().target;
    const release = releaseTools;
    releaseTools = null;
    turnSnapshot = null;
    turnTouched.clear();
    store.setState({
      target: null,
      running: false,
      error: "",
      undoBatch: null,
    });
    if (current) {
      deps.onSessionScope?.(false, current.sessionId);
      if (deps.project.sessions.closePluginSession) {
        await deps.project.sessions.closePluginSession(current).catch(() => {});
      } else {
        deps.project.conversation.cancel(current);
      }
    }
    if (release) await release().catch(() => {});
  }

  async function ensureSession(): Promise<
    SessionTarget & { readonly sessionId: string }
  > {
    const existing = store.getState().target;
    if (existing) return existing;
    const workspacePath = resolveAssistantWorkspace(
      deps.project,
      deps.board.store.getState().filter,
    );
    if (!workspacePath) throw new Error("请先打开至少一个项目后再使用事务助理");

    store.setState({ starting: true, error: "" });
    let boundServer: McpServer | null = null;
    let boundRelease: (() => Promise<void>) | null = null;
    deps.onSessionScope?.(true);
    try {
      if (deps.bindBoardTools) {
        const bound = await deps.bindBoardTools(null);
        if (bound) {
          boundServer = bound.server;
          boundRelease = bound.release;
        }
      }
      const opened = await deps.project.sessions.openPluginSession({
        workspacePath,
        cwd: workspacePath,
        title: "事务助理",
        ephemeral: true,
        tools: (agent) => {
          const mcp = agent?.agentCapabilities.mcpCapabilities;
          if (
            typeof mcp === "object" &&
            mcp !== null &&
            "http" in mcp &&
            mcp.http === false
          )
            return [];
          return boundServer ? [boundServer] : [];
        },
      });
      const sessionId = opened.sessionId;
      if (!sessionId) throw new Error("未能建立事务助理会话");
      const target = { ...opened, sessionId };
      releaseTools = boundRelease;
      boundRelease = null;
      deps.onSessionScope?.(true, sessionId);
      stopWatch = deps.project.sessions.watchTurns(target, (event) => {
        if (event.type === "started") {
          turnSnapshot = deps.board.store.getState().tasks;
          turnTouched = new Set();
          store.setState({ running: true, error: "" });
        } else {
          store.setState({ running: false });
          if (turnTouched.size === 0) turnSnapshot = null;
        }
      });
      store.setState({ target, starting: false });
      return target;
    } catch (error) {
      if (boundRelease) await boundRelease().catch(() => {});
      const message = error instanceof Error ? error.message : String(error);
      store.setState({ starting: false, error: message });
      throw error;
    } finally {
      deps.onSessionScope?.(false);
    }
  }

  async function send(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const isFirst = !store.getState().target;
    const selectedTasks = resolveSelectedTasks();
    const target = await ensureSession();
    // 捕获发送前快照，避免首个工具调用早于 started 事件到达。
    turnSnapshot = deps.board.store.getState().tasks;
    turnTouched = new Set();
    if (isFirst) {
      const first = buildAssistantFirstMessage(
        trimmed,
        deps.board.store.getState().filter,
        projectName,
        selectedTasks,
      );
      if (
        !deps.project.conversation.send(target, first.text, undefined, {
          display: first.display,
        })
      )
        throw new Error("消息没有发出，请重试");
    } else if (selectedTasks.length > 0) {
      const scoped = buildScopedFollowupMessage(
        trimmed,
        selectedTasks,
        projectName,
      );
      if (
        !deps.project.conversation.send(target, scoped.text, undefined, {
          display: scoped.display,
        })
      )
        throw new Error("消息没有发出，请重试");
    } else {
      if (!deps.project.conversation.send(target, trimmed))
        throw new Error("消息没有发出，请重试");
    }
  }

  async function undoLastBatch(): Promise<void> {
    const batch = store.getState().undoBatch;
    if (!batch) return;
    await deps.board.restore(batch.snapshot);
    turnSnapshot = null;
    turnTouched.clear();
    store.setState({ undoBatch: null });
  }

  return {
    store,
    send,
    reset: closeCurrent,
    undoLastBatch,
    recordMutation,
    saveQuickAction,
    removeQuickAction,
    resetQuickActions,
    setSelectedTaskIds,
    toggleSelectedTask,
    clearSelectedTasks,
    dispose: () => {
      disposed = true;
      if (highlightTimer) clearTimeout(highlightTimer);
      void closeCurrent();
    },
  };
}

export type AssistantController = ReturnType<typeof createAssistantController>;
