import type { Board, TaskSessionLink } from "./board/state.ts";
import type {
  BoundTools,
  ConversationRequest,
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
  /** 借用本机工具服务，给派发出去的会话下发汇报工具；桌面端外没有。 */
  bindFollowUpTools?: (run: ToolRunner) => Promise<BoundTools>;
  /**
   * 替人在 Supervisor 的一段对话里说一句，不指定时是 Supervisor 页面上正看着的那段；
   * 没有开着时不发，返回 false。
   */
  tellSupervisor(text: string, sessionId?: string): Promise<boolean>;
  /** 在 Supervisor 的目录里另开一段对话做一件事，返回它最后的回复。 */
  runConversation(request: ConversationRequest): Promise<string>;
  /** 接上 Supervisor：看板据此显示跟进项、交出待办，对话得到跟进项工具。 */
  attachSupervisor(supervisor: TaskSupervisor): () => void;
}
