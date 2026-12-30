import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { AgentToolDefinition } from "../host/types.ts";
import type { TaskSessionLink } from "./board/state.ts";

/** 待办关联的事项现在怎么样。 */
export interface TaskMatter {
  readonly id: string;
  readonly label: string;
  readonly isOpen: boolean;
}

/** Supervisor 接到看板上的能力：看板只用它显示关联状态、交出待办。 */
export interface TaskSupervisor {
  /** 按待办 ID 索引。 */
  readonly matters: ReadonlySnapshot<Readonly<Record<string, TaskMatter>>>;
  /** 把待办交给它商量；已有没结束的事项就打开那一件。 */
  handOver(taskId: string): Promise<void>;
  openMatter(id: string): void;
  openPage(): void;
  /**
   * 这个会话由 Supervisor 派出，或是它自己的对话（正在新建时 sessionId 为 null）：
   * 提醒由 Supervisor 负责，也不给看板任务工具——做完要核对，不能自己把任务标成完成。
   */
  readonly ownsSession: (
    session: Pick<TaskSessionLink, "workspacePath" | "agentKey"> & {
      readonly sessionId: string | null;
    },
  ) => boolean;
}

/** 看板界面用到的 Supervisor 操作。 */
export type TaskSupervisorActions = Pick<
  TaskSupervisor,
  "handOver" | "openMatter" | "openPage"
>;

/** 整个看板的工具，供 Supervisor 并进它的一组里。 */
export interface BoardTools {
  readonly definitions: readonly AgentToolDefinition[];
  /** 执行一次调用，返回给 Agent 的文字；出错时抛出，文字即原因。改动过的卡片短暂高亮。 */
  run(name: string, args: Readonly<Record<string, unknown>>): Promise<string>;
}
