import type { Board, TaskSessionLink } from "./board/state.ts";
import type { BoardTools, TaskSupervisor } from "./types.ts";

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
  /** 整个看板的工具，供 Supervisor 的对话使用。 */
  readonly tools: BoardTools;
  /** 接上 Supervisor：看板据此显示事项、交出待办。 */
  attachSupervisor(supervisor: TaskSupervisor): () => void;
}
