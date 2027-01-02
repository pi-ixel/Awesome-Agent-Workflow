import type { ApprovalMode } from "../types.ts";
import type { McpServer } from "../../../contracts/agent/session.ts";
import type { SessionPort } from "../../agentRuntime/types.ts";
/** 会话操作必须携带项目与 Agent 归属，同 ID 不足以确定目标。 */
export interface SessionTarget {
  workspacePath: string;
  agentKey: string;
  sessionId: string | null;
}

/** The Agent has already created a branch, so confirmation must not send another fork. */
export class SessionForkCreatedError extends Error {}

export class SessionForkPendingError extends Error {}

export type SessionForkStage = "check" | "prepare" | "fork" | "load";

export interface SessionForkProgress {
  readonly onStage: (stage: SessionForkStage) => void;
  readonly beforeOpen: () => Promise<void>;
}

export interface OpenSessionOptions {
  readonly forceNew?: boolean;
  readonly shouldFocus?: () => boolean;
  readonly sessionId?: string;
  readonly background?: boolean;
  readonly listOnly?: boolean;
  readonly draft?: boolean;
  /** Create the session while the editable draft stays in the foreground. */
  readonly createFromDraft?: boolean;
}

/**
 * 插件打开（新建或恢复）会话的选项（ADR 037）。会话由应用持有，和用户自己开
 * 的会话完全一样：出现在侧栏、用户可以直接对话；打开时不抢前台。
 */
export interface PluginSessionOptions {
  /** 会话挂在哪个项目下。 */
  readonly workspacePath: string;
  /** 持久运行启动时绑定的 Agent。 */
  readonly agentId?: string;
  /** Agent 的工作目录；缺省为项目目录。 */
  readonly cwd?: string;
  /** 恢复这个会话；缺省新建。 */
  readonly resumeSessionId?: string;
  /** 侧栏标题。 */
  readonly title?: string;
  /** 新建时使用的模型；Agent 没有这个模型时打开失败。 */
  readonly model?: string;
  /**
   * 新建会话时额外装的 MCP 工具（按 Agent 握手声明的能力给）。之后重新打开或
   * 重连时用 registerSessionTools 登记的提供方给。已经开着的会话不会再换工具：
   * 有的 Agent 重新载入时不理会新清单，要用的工具得在新建时就带上。
   */
  readonly tools?: (agent: SessionPort["agentInfo"]) => readonly McpServer[];
  /**
   * 临时/内置插件会话（如工作流草稿编辑）：不写入业务项目侧栏列表、不启用项目 Git 变更追踪，
   * 用完后由调用方通过 closePluginSession 释放 runtime 与连接池租约。
   */
  readonly ephemeral?: boolean;
}

/** 插件从一个会话分出新会话的选项：不切换前台，Agent 沿用原会话的。 */
export interface PluginForkOptions {
  readonly workspacePath: string;
  readonly agentId: string;
  /** 原会话；正在回复时等它这一轮结束再分。 */
  readonly sessionId: string;
  /** 外部会话的实际工作目录（可选，用于多目录项目归属校验与分支 cwd）。 */
  readonly cwd?: string;
  readonly title: string;
  /** 等待期间不再需要时返回 false，就不会分出来。 */
  readonly isWanted?: () => boolean;
}

/**
 * 向会话的临时副本问一个问题。副本只读：拒绝一切授权，一旦要改文件、运行命令或
 * 调用别的工具就立即停下；不进会话列表，答完关闭，Agent 支持删除时一并删掉。
 */
export interface SessionCopyQuestion {
  readonly workspacePath: string;
  readonly agentId: string;
  readonly sessionId: string;
  /** 外部会话的实际工作目录（可选，用于多目录项目归属校验与只读副本 cwd）。 */
  readonly cwd?: string;
  readonly text: string;
  /** 不再等时停下并关闭副本。 */
  readonly signal: AbortSignal;
  /** 副本已建立：记下来，重启后继续不显示它。 */
  readonly onCopied?: (copy: SessionTarget & { sessionId: string }) => void;
  readonly onDeleted?: (copy: SessionTarget & { sessionId: string }) => void;
}

/** 会话的轮次事件（不管这一轮是谁发起的）。 */
export type SessionTurnEvent =
  | { readonly type: "started" }
  | {
      readonly type: "ended";
      /** 正常结束 / 被打断 / 出错。 */
      readonly outcome: "completed" | "cancelled" | "failed";
      readonly stopReason: string | null;
      readonly error: string | null;
    };

export type OpenSessionResult = {
  readonly sessionId: string | null;
  readonly draft: boolean;
} | null;

export interface BackgroundPrompt {
  readonly workspacePath: string;
  readonly agentId: string;
  readonly title: string;
  readonly text: string;
  readonly model?: string;
  readonly effort?: string;
  /** 有人在等结果：没指定思考强度时用最低的一档，Agent 没有这一项就照旧。 */
  readonly isQuick?: boolean;
  /** 这次运行要授权时怎么办；不填跟随会话设置。 */
  readonly approval?: ApprovalMode;
  /** 中止时停下 Agent，并以给出的原因结束。 */
  readonly signal?: AbortSignal;
}

export interface BackgroundPromptOptions {
  readonly models: readonly { value: string; label: string }[];
  readonly efforts: readonly { value: string; label: string }[];
}
