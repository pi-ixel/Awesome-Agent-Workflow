/**
 * 会话自带的工作流工具（ADR 042）。
 *
 * - 和任务看板一样：会话新建时领一个令牌、带上工具，用应用共用的本机端点；
 *   在会话里发起工作流时不用再改会话的工具。
 * - Agent 调用时按令牌认出会话，交给引擎执行；会话没有正在执行的步骤时引擎如实说明。
 * - 同一个会话一直用同一个令牌：有的 Agent 在同一进程里重新载入会话时不换工具，
 *   换了令牌它手里的就失效了。
 */
import type { McpServerHttp } from "../../../contracts/agent/session.ts";
import type { Logger } from "../../../shared/logging/logger.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { AgentToolCall, AgentToolsHost } from "../../host/types.ts";
import type {
  SessionTarget,
  SessionToolProvider,
} from "../../project/service.ts";
import { workflowToolSet } from "./toolDefinitions.ts";

type Endpoint = Awaited<ReturnType<AgentToolsHost["bind"]>>;

/** 领了工具的一个会话。 */
export interface ToolSession {
  readonly workspacePath: string;
  readonly agentKey: string;
  readonly agentId: string;
  sessionId: string | null;
}

interface Bound extends ToolSession {
  readonly endpoint: Endpoint;
  /** Agent 会不会在会话建立时就读工具清单：经共享入口转发的运行方式说不准。 */
  isListingObservable: boolean;
  hasListed: boolean;
}

export interface WorkflowToolsDeps {
  readonly host: AgentToolsHost;
  /** 交给引擎执行，返回 MCP 工具结果。 */
  readonly call: (
    session: ToolSession & { readonly sessionId: string },
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
  /** 不会在这里跑工作流的位置（如插件的私有工作区），不给工具。 */
  readonly isExcluded?: (workspacePath: string) => boolean;
  readonly logger: Pick<Logger, "warn">;
}

export function createWorkflowTools({
  host,
  call,
  isExcluded = () => false,
  logger,
}: WorkflowToolsDeps) {
  const tokens = new Map<string, Bound>();
  const sessions = new Map<string, Bound>();
  const keyOf = (target: SessionTarget) =>
    JSON.stringify([
      pathKey(target.workspacePath),
      target.agentKey,
      target.sessionId,
    ]);
  const serverOf = ({ name, url, token }: Endpoint): McpServerHttp => ({
    type: "http",
    name,
    url,
    headers: [{ name: "Authorization", value: `Bearer ${token}` }],
  });

  const provider: SessionToolProvider = async (context) => {
    if (isExcluded(context.workspacePath)) return [];
    // 与其他内置工具同一规则：只有明确声明不支持 HTTP MCP 的才不给。
    const mcp = context.agent?.agentCapabilities.mcpCapabilities;
    if (
      typeof mcp === "object" &&
      mcp !== null &&
      "http" in mcp &&
      mcp.http === false
    )
      return [];
    const isListingObservable = context.runtimeId !== "sdk";
    const { workspacePath, agentKey, agentId, sessionId } = context;
    const known = sessions.get(keyOf({ workspacePath, agentKey, sessionId }));
    if (known) {
      known.isListingObservable = isListingObservable;
      return [serverOf(known.endpoint)];
    }
    const endpoint = await host.bind(workflowToolSet);
    const bound: Bound = {
      workspacePath,
      agentKey,
      agentId,
      sessionId,
      endpoint,
      isListingObservable,
      hasListed: false,
    };
    tokens.set(endpoint.token, bound);
    const register = (id: string) => {
      bound.sessionId = id;
      sessions.set(keyOf({ workspacePath, agentKey, sessionId: id }), bound);
    };
    context.onEstablished?.(register);
    context.onDispose?.(async () => {
      // 会话建成过就留着令牌，重新打开时接着用；没建成的收回。
      if ([...sessions.values()].includes(bound)) return;
      tokens.delete(endpoint.token);
      await host.unbind(endpoint.token);
    });
    return [serverOf(endpoint)];
  };

  async function run(request: AgentToolCall, bound: Bound) {
    const { sessionId } = bound;
    if (!sessionId) throw new Error("会话还没建好，请稍后再试");
    const result = await call(
      { ...bound, sessionId },
      request.name,
      request.arguments,
    );
    const { content, isError } = (result ?? {}) as {
      content?: readonly { readonly text?: unknown }[];
      isError?: boolean;
    };
    const text = (Array.isArray(content) ? content : [])
      .map((item: { readonly text?: unknown }) => item.text)
      .filter((item): item is string => typeof item === "string")
      .join("\n");
    return { text, isError: isError === true };
  }

  /** 接住宿主转来的调用并交回结果；记下哪些会话的 Agent 读过工具清单。 */
  async function listen(): Promise<() => void> {
    const stops = await Promise.all([
      host.listen((request) => {
        // 不认识的令牌是别的插件给的工具，由它回复。
        const bound = tokens.get(request.token);
        if (!bound) return;
        void run(request, bound)
          .catch((cause: unknown) => {
            const reason =
              cause instanceof Error ? cause.message : String(cause);
            logger.warn("工作流工具调用失败", {
              sessionId: bound.sessionId,
              name: request.name,
              reason,
            });
            return { text: `工作流工具暂时不可用：${reason}`, isError: true };
          })
          .then(({ text, isError }) =>
            host.reply(request.callId, text, isError),
          )
          .catch(() => {});
      }),
      host.onListed((token) => {
        const bound = tokens.get(token);
        if (bound) bound.hasListed = true;
      }),
    ]);
    return () => {
      for (const stop of stops) stop();
    };
  }

  /** MCP 页面检测用：临时领一个令牌列出工具，查完即释放。 */
  async function probeServer() {
    const endpoint = await host.bind(workflowToolSet);
    return {
      server: serverOf(endpoint),
      release: () => host.unbind(endpoint.token),
    };
  }

  return {
    provider,
    listen,
    probeServer,
    /** 这个会话带没带工作流工具。 */
    isEquipped: (target: SessionTarget) => sessions.has(keyOf(target)),
    /** Agent 读没读过工具清单；说不准时当作读过，不误判失败。 */
    hasListed: (target: SessionTarget) => {
      const bound = sessions.get(keyOf(target));
      return !bound || !bound.isListingObservable || bound.hasListed;
    },
    /** 插件停用时全部收回。 */
    release() {
      for (const token of tokens.keys())
        void host.unbind(token).catch(() => {});
      tokens.clear();
      sessions.clear();
    },
  };
}
