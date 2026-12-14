/**
 * 给 Agent 用的任务工具（任务看板 MCP）。
 *
 * - 每个 AAW 会话打开时领一个令牌（Agent 明确不支持 HTTP MCP 的除外），令牌对应这个会话；
 * - Agent 调用工具时，宿主把调用连同令牌转来，这里按会话找到关联的任务执行；
 * - 工具只做人在看板上也能做的事（看任务、改备注、排期、标完成、记待办），结果都在看板上可见、可改。
 */
import type {
  McpServer,
  McpServerHttp,
} from "../../../contracts/acp/protocol.ts";
import type {
  TaskBoardToolCall,
  TaskBoardToolsHost,
} from "../../host/types.ts";
import type { SessionToolProvider } from "../../project/service.ts";
import { sameLink, type Board, type BoardTask } from "../board/state.ts";
import {
  dateRangeText,
  isDateKey,
  normalizeDates,
  toDateKey,
  type DateKey,
  type TaskDates,
} from "../board/dates.ts";
import type { BoardCapabilities } from "../assistant/capabilities.ts";
import type { BoundTools, TaskSupervisor, ToolRunner } from "../types.ts";

interface BoundSession {
  readonly scope: "session";
  readonly workspacePath: string;
  readonly agentKey: string;
  sessionId: string | null;
}

interface BoundBoard {
  readonly scope: "board";
}

/** 工具由别的插件执行，这里只管令牌。 */
interface BoundRunner {
  readonly scope: "followUp";
  readonly run: ToolRunner;
}

type BoundToken = BoundSession | BoundBoard | BoundRunner;

const columnText = { todo: "待办", doing: "进行中", done: "已完成" } as const;

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

/** 读一个日期参数：没给（或给空）为空，格式不对时报错。 */
function dateArgument(value: unknown, name: string): DateKey | null {
  const raw = text(value);
  if (!raw) return null;
  if (!isDateKey(raw))
    throw new Error(`${name} 应为 YYYY-MM-DD 格式的日期：${text(value)}`);
  return raw;
}

/** 读起止日期；开始晚于截止时报错，不替 Agent 猜。 */
function datesArgument(args: Record<string, unknown>): TaskDates {
  const startDate = dateArgument(args.startDate, "startDate");
  const dueDate = dateArgument(args.dueDate, "dueDate");
  if (startDate && !dueDate) throw new Error("设开始日时也要给截止日 dueDate");
  if (startDate && dueDate && startDate > dueDate)
    throw new Error("开始日不能晚于截止日");
  return normalizeDates(startDate, dueDate);
}

const datesText = (dates: TaskDates) =>
  dates.dueDate
    ? dateRangeText(dates, toDateKey(new Date())) +
      (dates.startDate ? "" : " 截止")
    : "未排期";

export function createAgentTools(
  board: Board,
  host: TaskBoardToolsHost,
  capabilities?: BoardCapabilities,
  ownsSession: TaskSupervisor["ownsSession"] = () => false,
) {
  const tokens = new Map<string, BoundToken>();
  const assistantSessionIds = new Set<string>();
  let openingAssistant = 0;

  /** 标记 Supervisor 的对话（打开中或已建立），避免普通 session provider 重复下发单任务 MCP。 */
  const setAssistantScope = (active: boolean, sessionId?: string) => {
    if (sessionId) {
      if (active) assistantSessionIds.add(sessionId);
      else assistantSessionIds.delete(sessionId);
      return;
    }
    openingAssistant = Math.max(0, openingAssistant + (active ? 1 : -1));
  };

  /** 为 Supervisor 的对话领取全局看板 MCP 端点。 */
  async function bindBoardTools(): Promise<{
    readonly server: McpServer;
    readonly release: () => Promise<void>;
  }> {
    const endpoint = await host.bind("board");
    tokens.set(endpoint.token, { scope: "board" });
    const server: McpServer = {
      type: "http",
      name: endpoint.name,
      url: endpoint.url,
      headers: [{ name: "Authorization", value: `Bearer ${endpoint.token}` }],
    };
    return {
      server,
      release: async () => {
        tokens.delete(endpoint.token);
        await host.unbind(endpoint.token);
      },
    };
  }

  async function bindFollowUpTools(run: ToolRunner): Promise<BoundTools> {
    const endpoint = await host.bind("followUp");
    tokens.set(endpoint.token, { scope: "followUp", run });
    return {
      server: {
        type: "http",
        name: endpoint.name,
        url: endpoint.url,
        headers: [{ name: "Authorization", value: `Bearer ${endpoint.token}` }],
      },
      release: async () => {
        tokens.delete(endpoint.token);
        await host.unbind(endpoint.token);
      },
    };
  }

  const provider: SessionToolProvider = async (context) => {
    if (
      openingAssistant > 0 ||
      (context.sessionId && assistantSessionIds.has(context.sessionId)) ||
      ownsSession(context)
    )
      return [];
    // 与内置浏览器工具同一规则：按 HTTP 下发，只有 Agent 明确声明不支持 HTTP MCP 时不给
    // （不少 Agent 支持 HTTP 却不声明，如 OpenCode）。
    const mcp = context.agent?.agentCapabilities.mcpCapabilities;
    if (
      typeof mcp === "object" &&
      mcp !== null &&
      "http" in mcp &&
      mcp.http === false
    )
      return [];
    const endpoint = await host.bind("session");
    const bound: BoundSession = {
      scope: "session",
      workspacePath: context.workspacePath,
      agentKey: context.agentKey,
      sessionId: context.sessionId,
    };
    tokens.set(endpoint.token, bound);
    context.onEstablished?.((sessionId) => {
      bound.sessionId = sessionId;
    });
    context.onDispose?.(async () => {
      tokens.delete(endpoint.token);
      await host.unbind(endpoint.token);
    });
    const server: McpServer = {
      type: "http",
      name: endpoint.name,
      url: endpoint.url,
      headers: [{ name: "Authorization", value: `Bearer ${endpoint.token}` }],
    };
    return [server];
  };

  /** MCP 页面检测用：临时领一个令牌列出工具，查完即释放（不绑会话，调用不会落到任何任务）。 */
  async function probeServer(): Promise<{
    readonly server: McpServerHttp;
    readonly release: () => Promise<void>;
  }> {
    const endpoint = await host.bind("session");
    return {
      server: {
        type: "http",
        name: endpoint.name,
        url: endpoint.url,
        headers: [{ name: "Authorization", value: `Bearer ${endpoint.token}` }],
      },
      release: () => host.unbind(endpoint.token),
    };
  }

  const linkedTask = (session: BoundSession): BoardTask | undefined => {
    const { sessionId } = session;
    if (!sessionId) return undefined;
    const link = { ...session, sessionId };
    return board.store
      .getState()
      .tasks.find((task) => task.sessions.some((item) => sameLink(item, link)));
  };

  /** 执行一次调用，返回给 Agent 的文字；出错时抛出（文字即原因）。 */
  async function run(call: TaskBoardToolCall): Promise<string> {
    const bound = tokens.get(call.token);
    if (!bound) throw new Error("这个会话已关闭");
    if (bound.scope === "board") {
      if (!capabilities) throw new Error("全局看板工具当前不可用");
      return capabilities.run(call.name, call.arguments);
    }
    if (bound.scope === "followUp") return bound.run(call.name, call.arguments);
    const session = bound;
    const args = call.arguments;
    if (call.name === "task_create") {
      const title = text(args.title);
      if (!title) throw new Error("请提供任务标题");
      const dates = datesArgument(args);
      await board.create({
        title,
        notes: text(args.notes),
        project: session.workspacePath,
        ...dates,
      });
      return `已记到任务看板的「待办」：${title}${dates.dueDate ? `（${datesText(dates)}）` : ""}`;
    }
    const task = linkedTask(session);
    if (!task) throw new Error("本会话还没有关联任务");
    switch (call.name) {
      case "task_view":
        return [
          `标题：${task.title}`,
          `状态：${columnText[task.column]}`,
          `项目：${task.project ?? "不挂项目"}`,
          `日期：${datesText(task)}`,
          `备注：${task.notes.trim() || "（无）"}`,
        ].join("\n");
      case "task_update_notes": {
        const content = text(args.text);
        if (!content) throw new Error("请提供要写入备注的内容");
        const notes =
          args.mode === "replace" || !task.notes.trim()
            ? content
            : `${task.notes.trimEnd()}\n\n${content}`;
        await board.change(task.id, { notes });
        return "备注已更新";
      }
      case "task_set_dates": {
        const dates = datesArgument(args);
        await board.setDates(task.id, dates);
        return dates.dueDate ? `日期已设为 ${datesText(dates)}` : "已清除日期";
      }
      case "task_complete": {
        const summary = text(args.summary);
        if (summary)
          await board.change(task.id, {
            notes: task.notes.trim()
              ? `${task.notes.trimEnd()}\n\n完成说明：${summary}`
              : `完成说明：${summary}`,
          });
        await board.move(task.id, "done");
        return "任务已移到「已完成」";
      }
      default:
        throw new Error(`未知工具：${call.name}`);
    }
  }

  /** 接住宿主转来的调用并交回结果。 */
  const listen = () =>
    host.listen((call) => {
      void run(call)
        .then(
          (result) => host.reply(call.callId, result, false),
          (cause: unknown) =>
            host.reply(
              call.callId,
              cause instanceof Error ? cause.message : String(cause),
              true,
            ),
        )
        .catch(() => {});
    });

  return {
    provider,
    listen,
    run,
    bindBoardTools,
    bindFollowUpTools,
    setAssistantScope,
    probeServer,
  };
}
