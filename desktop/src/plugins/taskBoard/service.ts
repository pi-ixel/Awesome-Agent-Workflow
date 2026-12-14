import type { ComponentType } from "react";
import type { Board, TaskSessionLink } from "./board/state.ts";
import type {
  BoundTools,
  ConversationRequest,
  SavedConversation,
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
  /** 借用本机工具服务，给派发出去的会话下发汇报工具；桌面端外没有。 */
  bindFollowUpTools?: (run: ToolRunner) => Promise<BoundTools>;
  /** Supervisor 的对话。看板抽屉和 Supervisor 页面显示的是同一段。 */
  readonly SupervisorChat: ComponentType<SupervisorChatProps>;
  /** 替人在 Supervisor 的对话里说一句，不指定时是人平时用的那段；没有打开时不发，返回 false。 */
  tellSupervisor(text: string, sessionId?: string): Promise<boolean>;
  /** 另开一段对话做一件事，返回它最后的回复；不影响人正在用的那段。 */
  runConversation(request: ConversationRequest): Promise<string>;
  /** 在对话区打开一次自动运行的对话，可以接着说。 */
  openConversation(saved: SavedConversation): Promise<void>;
  /** 接上 Supervisor：看板据此显示跟进项、交出待办，对话得到跟进项工具。 */
  attachSupervisor(supervisor: TaskSupervisor): () => void;
}
