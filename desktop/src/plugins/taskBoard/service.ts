import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { Board, BoardState, BoardTask } from "./board/state.ts";
import type { BoardTools, TaskSupervisor } from "./types.ts";

import type {} from "cordis";

export type { BoardTask };

declare module "cordis" {
  interface Context {
    taskBoard: TaskBoardService;
  }
}

export interface TaskBoardService extends Omit<Board, "dispose" | "store"> {
  /** 只读；要改用下面的操作。 */
  readonly store: ReadonlySnapshot<BoardState>;
  /**
   * 交给 Agent：在任务的项目里（任务没挂项目时用 workspacePath，并归入该项目）
   * 用当前 Agent 新开会话，发出「标题 + 备注」；任务进入「进行中」。
   */
  dispatch(taskId: string, workspacePath?: string): Promise<void>;
  /** 切到看板，打开这条待办。 */
  openTask(id: string): void;
  /** 整个看板的工具，供 Supervisor 的对话使用。 */
  readonly tools: BoardTools;
  /** 接上 Supervisor：看板据此显示事项、交出待办。 */
  attachSupervisor(supervisor: TaskSupervisor): () => void;
}
