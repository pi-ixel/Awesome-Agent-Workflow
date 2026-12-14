import type { McpServer } from "../../contracts/acp/protocol.ts";
import type { ComponentType } from "react";
import type { Board, TaskSessionLink } from "./board/state.ts";
import type {
  BoundTools,
  SupervisorChatProps,
  TaskSupervisor,
  ToolRunner,
} from "./types.ts";

import type {} from "cordis";

declare module "cordis" {
  interface Context {
    taskBoard: TaskBoardService;
  }
}

export interface TaskBoardService extends Omit<Board, "dispose"> {
  /**
   * 交给 Agent：在任务的项目里（任务没挂项目时用 workspacePath，并归入该项目）
   * 用当前 Agent 新开会话，发出「标题 + 备注」；任务进入「进行中」。
   */
  dispatch(taskId: string, workspacePath?: string): Promise<void>;
  /** 打开关联的会话（切到会话视图）。 */
  openSession(
    link: Pick<TaskSessionLink, "workspacePath" | "agentKey" | "sessionId">,
  ): Promise<void>;
  /**
   * 领取全局看板 MCP 端点（供 Supervisor 的对话挂载）。
   * 桌面端外或宿主不支持时返回 undefined。
   */
  bindBoardTools?: () => Promise<{
    readonly server: McpServer;
    readonly release: () => Promise<void>;
  }>;
  /** 借用本机工具服务，给派发出去的会话下发汇报工具；桌面端外没有。 */
  bindFollowUpTools?: (run: ToolRunner) => Promise<BoundTools>;
  /** Supervisor 的对话。看板抽屉和 Supervisor 页面显示的是同一段。 */
  readonly SupervisorChat: ComponentType<SupervisorChatProps>;
  /** 替人在 Supervisor 的对话里说一句；没有打开的对话时不发，返回 false。 */
  tellSupervisor(text: string): Promise<boolean>;
  /** 接上 Supervisor：看板据此显示跟进项、交出待办，对话得到跟进项工具。 */
  attachSupervisor(supervisor: TaskSupervisor): () => void;
}
