import type { McpServer } from "../../contracts/agent/session.ts";
import type { Board, TaskSessionLink } from "./board/state.ts";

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
   * 领取全局看板 MCP 端点（供看板事务助理或未来的全职管家挂载）。
   * 桌面端外或宿主不支持时返回 undefined。
   */
  bindBoardTools?: () => Promise<{
    readonly server: McpServer;
    readonly release: () => Promise<void>;
  }>;
}
