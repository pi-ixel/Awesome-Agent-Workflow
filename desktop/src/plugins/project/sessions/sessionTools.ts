/**
 * 会话附加工具（ADR 037）：会话新建、打开或重连时，应用问一下各登记方这个
 * 会话要额外装哪些 MCP 工具，追加在会话的工具清单里。
 *
 * 用途举例：工作流的节点会话在运行没结束时要带着交结果工具。无论这个会话
 * 是工作流打开的、用户在侧栏里打开的，还是断线后自动重连的，都经同一处
 * 问到，所以行为一致。登记方按会话 id 判断要不要给；新建会话时 id 为 null。
 */
import type {
  McpServer,
  RequestPermissionOutcome,
} from "../../../contracts/agent/session.ts";
import type {
  SessionPort,
  PermissionOption,
} from "../../agentRuntime/types.ts";
import { isRemoteProjectPath } from "../../../shared/panelPaths.ts";
import type { Logger } from "../../../shared/logging/logger.ts";
import type { ApprovalMode } from "../types.ts";

export interface SessionToolContext {
  readonly runtimeId?: string;
  readonly workspacePath: string;
  readonly cwd?: string;
  readonly agentKey: string;
  readonly agentId: string;
  /** 新建会话时为 null。 */
  readonly sessionId: string | null;
  readonly relatedProjects?: readonly string[];
  readonly onRemoteScopeBound?: () => void;
  /** Agent 握手时声明的信息与能力（按它选择工具的连接方式）。 */
  readonly agent: SessionPort["agentInfo"];
  /** 审批发生时读取最新模式，避免会话创建时的快照失效。 */
  readonly getApprovalMode?: () => ApprovalMode;
  readonly requestExtension?: SessionPort["requestAgentExtension"];
  /** 仅在这一代 ACP 会话建立后通知，使用 Agent 返回或恢复的会话标识。 */
  readonly onEstablished?: (listener: (sessionId: string) => void) => void;
  readonly onDispose?: (listener: (strict?: boolean) => Promise<void>) => void;
  /** 让会话附加工具复用发起会话的审批。会话建立后可用。 */
  readonly requestPermission?: (
    toolCall: Readonly<Record<string, unknown>>,
    options: readonly PermissionOption[],
  ) => Promise<RequestPermissionOutcome>;
}

/** 一次授权是为哪段对话里的哪次调用问的。 */
export interface PermissionOrigin {
  readonly sessionId: string;
  /** 有的 Agent 只说要进哪个目录，是看还是改要看那次调用；对不上时没有。 */
  readonly call?:
    | {
        readonly toolKind: string | null;
        readonly rawInput: unknown;
        readonly locations?: readonly { readonly path: string }[];
      }
    | undefined;
}

export type SessionToolProvider = ((
  context: SessionToolContext,
) => readonly McpServer[] | Promise<readonly McpServer[]>) & {
  readonly connectionForProject?: (path: string) => string | undefined;
  /** 用户已经同意这次调用不用逐次批准，如它给的工具；拿不准时答否。 */
  readonly isTrustedCall?: (
    workspacePath: string,
    toolCall: Readonly<Record<string, unknown>>,
    origin?: PermissionOrigin,
  ) => boolean;
  /** 不用问用户、直接拒绝的调用，如它替用户开的会话在只能看的时候要动手。 */
  readonly mustRefuseCall?: (
    workspacePath: string,
    toolCall: Readonly<Record<string, unknown>>,
    origin?: PermissionOrigin,
  ) => boolean;
  /** 自动放行时也要停下来问用户的调用，如它替用户开的会话要推送。 */
  readonly mustAskCall?: (
    workspacePath: string,
    toolCall: Readonly<Record<string, unknown>>,
    origin?: PermissionOrigin,
  ) => boolean;
};

export interface SessionToolsResolution {
  readonly servers: readonly McpServer[];
  readonly additionalDirectories?: readonly string[];
  readonly establish: (sessionId: string) => void | Promise<void>;
  readonly dispose?: () => Promise<void>;
}

/** 同一个恢复操作只建立一次本地记录。需要提交原生变更的运行时会先调用此步骤。 */
export function restoreSetup(
  sessionId: string,
  tools: SessionToolsResolution,
  current: () => boolean,
) {
  let completion: Promise<void> | undefined;
  const establish = async () => {
    if (!current()) throw new Error("会话恢复已失效");
    completion ??= Promise.resolve(tools.establish(sessionId));
    await completion;
    if (!current()) throw new Error("会话恢复已失效");
  };
  return {
    establish,
    options: tools.additionalDirectories?.length
      ? { beforeRestoreCommit: establish }
      : {},
  };
}

export function createSessionTools(logger: Logger) {
  const providers = new Set<SessionToolProvider>();
  return {
    connectionForProject(path: string) {
      for (const provider of providers) {
        const connection = provider.connectionForProject?.(path);
        if (connection) return connection;
      }
    },
    isTrustedCall(
      workspacePath: string,
      toolCall: Readonly<Record<string, unknown>>,
      origin?: PermissionOrigin,
    ) {
      return [...providers].some((provider) =>
        provider.isTrustedCall?.(workspacePath, toolCall, origin),
      );
    },
    mustRefuseCall(
      workspacePath: string,
      toolCall: Readonly<Record<string, unknown>>,
      origin?: PermissionOrigin,
    ) {
      return [...providers].some((provider) =>
        provider.mustRefuseCall?.(workspacePath, toolCall, origin),
      );
    },
    mustAskCall(
      workspacePath: string,
      toolCall: Readonly<Record<string, unknown>>,
      origin?: PermissionOrigin,
    ) {
      return [...providers].some((provider) =>
        provider.mustAskCall?.(workspacePath, toolCall, origin),
      );
    },
    /** 登记一个提供方；返回的函数撤销登记。 */
    register(provider: SessionToolProvider): () => void {
      providers.add(provider);
      return () => {
        providers.delete(provider);
      };
    },
    /** 汇总各提供方给这个会话的工具；可选工具出错只记日志，远程目录绑定必须完整。 */
    async resolve(
      context: SessionToolContext,
    ): Promise<SessionToolsResolution> {
      const tools: McpServer[] = [];
      const observers: ((sessionId: string) => void)[] = [];
      const disposals: (() => Promise<void>)[] = [];
      const dispose = async (strict = false) => {
        observers.length = 0;
        const releasing = disposals.splice(0);
        const outcomes = await Promise.allSettled(
          releasing.map((release) => release()),
        );
        if (strict) {
          const failed = outcomes.flatMap((outcome, index) => {
            if (outcome.status === "fulfilled") return [];
            disposals.push(releasing[index]!);
            return [outcome.reason as unknown];
          });
          if (failed.length)
            throw new AggregateError(failed, "无法释放旧项目的工具绑定");
        }
      };
      let remoteBound = false;
      for (const provider of [...providers]) {
        const releases: typeof disposals = [];
        try {
          const pending: typeof observers = [];
          let bound = false;
          const servers = await provider({
            ...context,
            onRemoteScopeBound: () => {
              bound = true;
            },
            onEstablished: (listener) => pending.push(listener),
            onDispose: (release) => releases.push(release),
          });
          if (
            bound &&
            servers.length === 1 + (context.relatedProjects?.length ?? 0)
          ) {
            remoteBound = true;
          }
          tools.push(...servers);
          observers.push(...pending);
          disposals.push(...releases);
        } catch (error) {
          await Promise.allSettled(releases.map((release) => release()));
          logger.warn("会话附加工具获取失败", {
            sessionId: context.sessionId,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (isRemoteProjectPath(context.workspacePath) && !remoteBound) {
        await dispose();
        throw new Error("远程项目的本机 MCP 绑定不完整，已停止打开会话");
      }
      if (remoteBound) context.onRemoteScopeBound?.();
      if (disposals.length) context.onDispose?.(dispose);
      return {
        servers: tools,
        dispose,
        establish(sessionId) {
          for (const notify of observers.splice(0)) {
            try {
              notify(sessionId);
            } catch {
              logger.warn("会话附加工具状态发布失败", { sessionId });
            }
          }
        },
      };
    },
  };
}
