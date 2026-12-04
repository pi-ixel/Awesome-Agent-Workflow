import type { ToolAgentHost, ToolAgentRequest } from "../../host/service.ts";
import type { ProjectService, SessionTarget } from "../../project/service.ts";
import type { ConfigurationScope } from "../../configuration/types.ts";
import { pathKey } from "../../../shared/panelPaths.ts";

interface SavedSession {
  readonly owner: string;
  readonly toolId: string;
  readonly agentId: string;
  readonly nativeSessionId: string;
}

interface ToolEvent {
  readonly cursor: number;
  readonly turnId: string;
  readonly type: string;
  readonly [key: string]: unknown;
}

interface ActiveSession {
  readonly request: ToolAgentRequest;
  readonly target: SessionTarget;
  readonly stop: (() => void)[];
  readonly events: ToolEvent[];
  cursor: number;
  turnId: string | null;
  sent: boolean;
}

type AgentProject = {
  sessions: Pick<
    ProjectService["sessions"],
    | "openPluginSession"
    | "closePluginSession"
    | "pluginSessionReady"
    | "watchTurns"
    | "watchEvents"
    | "activity"
    | "openSessionFromEntry"
  >;
  conversation: Pick<ProjectService["conversation"], "send" | "cancel">;
};

const maxEvents = 512;
const pageSize = 100;
const textChunkSize = 4096;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${label}不能为空。`);
  return value;
}

function belongsTo(
  session: { owner: string; toolId: string },
  request: ToolAgentRequest,
): boolean {
  return session.owner === request.owner && session.toolId === request.toolId;
}

function savedSession(value: unknown, request: ToolAgentRequest): SavedSession {
  const saved = record(value);
  if (
    saved.owner !== request.owner ||
    saved.toolId !== request.toolId ||
    typeof saved.agentId !== "string" ||
    typeof saved.nativeSessionId !== "string"
  )
    throw new Error("找不到这个工具的 Agent 会话。");
  return {
    owner: request.owner,
    toolId: request.toolId,
    agentId: saved.agentId,
    nativeSessionId: saved.nativeSessionId,
  };
}

/** 工具只持有公开的会话编号。底层会话地址与恢复记录由宿主管理。 */
export function createToolAgentSessions(
  project: AgentProject,
  storage: Pick<ConfigurationScope, "read" | "update">,
  currentOwner: () => string | undefined,
) {
  const active = new Map<string, ActiveSession>();
  const opening = new Map<
    string,
    { request: ToolAgentRequest; detached: boolean }
  >();
  const closing = new Set<string>();
  let disposed = false;

  const assertOwner = (request: ToolAgentRequest) => {
    if (disposed || !request.owner || currentOwner()?.trim() !== request.owner)
      throw new Error("当前账号无法使用该工具会话。");
  };

  const close = async (id: string, session: ActiveSession) => {
    if (active.get(id) !== session) return;
    closing.add(id);
    active.delete(id);
    try {
      for (const stop of session.stop) stop();
      await project.sessions.closePluginSession?.(session.target);
    } finally {
      closing.delete(id);
    }
  };

  const open = async (
    request: ToolAgentRequest,
    id: string,
    resume: boolean,
  ) => {
    const workspace = requiredText(request.workspace, "Agent 工作目录");
    const stored = resume
      ? savedSession(storage.read()?.[id], request)
      : undefined;
    if (closing.has(id)) throw new Error("此 Agent 会话正在关闭。");
    const running = active.get(id);
    if (running) {
      if (
        running.request.instance !== request.instance ||
        !belongsTo(running.request, request)
      )
        throw new Error("会话已在另一个工具窗口或进程中打开。");
      return { sessionId: id, cursor: running.cursor };
    }
    if (opening.has(id)) throw new Error("此 Agent 会话正在打开。");
    if (!project.sessions.closePluginSession)
      throw new Error("当前 AAW 会话服务不可用。");

    const task = { request, detached: false };
    opening.set(id, task);
    let target: SessionTarget | undefined;
    let session: ActiveSession | undefined;
    try {
      target = await project.sessions.openPluginSession({
        workspacePath: workspace,
        cwd: workspace,
        ephemeral: true,
        ...(stored
          ? { agentId: stored.agentId, resumeSessionId: stored.nativeSessionId }
          : {}),
      });
      assertOwner(request);
      if (task.detached) throw new Error("工具运行已结束。");
      const nativeSessionId = requiredText(target.sessionId, "底层会话 ID");
      const identity: unknown = JSON.parse(target.agentKey);
      const agentId = requiredText(
        Array.isArray(identity) ? identity[0] : undefined,
        "Agent ID",
      );

      session = {
        request,
        target,
        stop: [],
        events: [],
        cursor: 0,
        turnId: null,
        sent: false,
      };
      const state = session;
      const append = (type: string, fields: Record<string, unknown> = {}) => {
        if (!state.turnId) return;
        state.events.push({
          ...fields,
          cursor: ++state.cursor,
          turnId: state.turnId,
          type,
        });
        if (state.events.length > maxEvents) state.events.shift();
      };
      state.stop.push(
        project.sessions.watchTurns(target, (event) => {
          if (event.type === "started") append("turn-started");
          else {
            append("turn-ended", {
              outcome: event.outcome,
              stopReason: event.stopReason,
              error: event.error?.slice(0, textChunkSize) ?? null,
            });
            state.turnId = null;
            state.sent = false;
          }
        }),
      );
      state.stop.push(
        project.sessions.watchEvents(target, (event) => {
          switch (event.type) {
            case "agent_message_chunk":
              for (let at = 0; at < event.text.length; at += textChunkSize)
                append("text", {
                  text: event.text.slice(at, at + textChunkSize),
                });
              break;
            case "tool_call":
            case "tool_call_update":
              append("tool-progress", {
                id: event.toolCallId.slice(0, textChunkSize),
                title: event.title?.slice(0, textChunkSize),
                status: event.status,
              });
              break;
            case "agent_error":
            case "agent_warning":
              append(event.type === "agent_error" ? "error" : "warning", {
                message: event.message.slice(0, textChunkSize),
              });
              break;
          }
        }),
      );
      if (!stored)
        storage.update({
          [id]: {
            owner: request.owner,
            toolId: request.toolId,
            nativeSessionId,
            agentId,
          } satisfies SavedSession,
        });
      active.set(id, state);
      return { sessionId: id, cursor: 0 };
    } catch (error) {
      for (const stop of session?.stop ?? []) stop();
      if (target)
        await project.sessions
          .closePluginSession(target)
          .catch(() => undefined);
      throw error;
    } finally {
      opening.delete(id);
    }
  };

  const execute = async (request: ToolAgentRequest): Promise<unknown> => {
    assertOwner(request);
    const args = record(request.args);
    if (request.operation === "create")
      return open(request, crypto.randomUUID(), false);
    const id = requiredText(args.sessionId, "会话 ID");
    if (request.operation === "resume") return open(request, id, true);
    const session = active.get(id);
    if (
      !session ||
      session.request.instance !== request.instance ||
      !belongsTo(session.request, request)
    )
      throw new Error("当前工具运行未打开这个 Agent 会话。");
    const { target } = session;
    switch (request.operation) {
      case "send": {
        const text = requiredText(args.text, "消息");
        if (session.turnId) throw new Error("当前轮次仍在进行。");
        const turnId = crypto.randomUUID();
        session.turnId = turnId;
        session.sent = false;
        try {
          await project.sessions.pluginSessionReady(target);
          assertOwner(request);
          if (active.get(id) !== session) throw new Error("Agent 会话已关闭。");
          if (session.turnId !== turnId) throw new Error("消息发送已取消。");
          session.sent = true;
          if (!project.conversation.send(target, text))
            throw new Error("Agent 消息未能发出。");
          return { turnId };
        } catch (error) {
          if (session.turnId === turnId) {
            session.turnId = null;
            session.sent = false;
          }
          throw error;
        }
      }
      case "events": {
        const cursor = args.cursor ?? 0;
        if (
          typeof cursor !== "number" ||
          !Number.isSafeInteger(cursor) ||
          cursor < 0 ||
          cursor > session.cursor
        )
          throw new Error("无效的 Agent 事件游标。");
        const events = session.events
          .filter((event) => event.cursor > cursor)
          .slice(0, pageSize);
        const waitingForUser = Object.values(
          project.sessions.activity.getState().entries,
        ).some(
          (entry) =>
            entry.sessionId === target.sessionId &&
            entry.agentKey === target.agentKey &&
            pathKey(entry.project) === pathKey(target.workspacePath) &&
            entry.status === "waiting",
        );
        return {
          events,
          cursor: events.at(-1)?.cursor ?? cursor,
          dropped: cursor + 1 < (session.events[0]?.cursor ?? 0),
          activeTurnId: session.turnId,
          waitingForUser,
        };
      }
      case "cancel":
        if (!session.turnId) return false;
        if (session.sent) project.conversation.cancel(target);
        else session.turnId = null;
        return true;
      case "close":
        await close(id, session);
        return true;
      case "show":
        await project.sessions.openSessionFromEntry(
          target.workspacePath,
          idOf(target),
          target.agentKey,
        );
        return true;
      default:
        throw new Error("未知的 Agent 操作。");
    }
  };

  const releaseMatching = (matches: (request: ToolAgentRequest) => boolean) => {
    for (const task of opening.values())
      if (matches(task.request)) task.detached = true;
    for (const [id, session] of active)
      if (matches(session.request))
        void close(id, session).catch(() => undefined);
  };

  return {
    async receive(
      host: ToolAgentHost,
      request: ToolAgentRequest,
    ): Promise<void> {
      let value: unknown;
      try {
        value = await execute(request);
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : String(cause);
        await host.reply(request.requestId, null, error).catch(() => false);
        return;
      }
      const delivered = await host
        .reply(request.requestId, value, null)
        .catch(() => false);
      if (
        !delivered &&
        (request.operation === "create" || request.operation === "resume")
      ) {
        const id = record(value).sessionId;
        const session = typeof id === "string" ? active.get(id) : undefined;
        if (typeof id === "string" && session?.request === request)
          await close(id, session).catch(() => undefined);
      }
    },
    detach(instance: string) {
      releaseMatching((request) => request.instance === instance);
    },
    accountChanged() {
      releaseMatching((request) => request.owner !== currentOwner()?.trim());
    },
    dispose() {
      disposed = true;
      releaseMatching(() => true);
    },
  };
}

function idOf(target: SessionTarget): string {
  return requiredText(target.sessionId, "底层会话 ID");
}
