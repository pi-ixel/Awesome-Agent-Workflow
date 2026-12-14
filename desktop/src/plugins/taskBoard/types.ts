import type { McpServerHttp } from "../../contracts/acp/protocol.ts";
import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { AcpSessionEvent } from "../acpRuntime/events.ts";
import type { SessionTarget } from "../project/service.ts";
import type { TaskSessionLink } from "./board/state.ts";

/** 执行一次工具调用，返回给 Agent 的文字；出错时抛出，文字即原因。 */
export type ToolRunner = (
  name: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<string>;

export interface BoundTools {
  readonly server: McpServerHttp;
  readonly release: () => Promise<void>;
}

/** 待办关联的跟进项现在怎么样。 */
export interface TaskFollowUp {
  readonly id: string;
  readonly label: string;
  readonly isOpen: boolean;
}

/** Supervisor 接到看板上的能力：看板只用它显示关联状态、交出待办。 */
export interface TaskSupervisor {
  /** 按待办 ID 索引。 */
  readonly followUps: ReadonlySnapshot<Readonly<Record<string, TaskFollowUp>>>;
  /** 用待办的标题、备注和项目生成等人确认的跟进项；已有没结束的就不重复建。 */
  handOver(taskId: string, project?: string): Promise<void>;
  openFollowUp(id: string): void;
  /**
   * 这个会话由跟进项派发（正在新建时 sessionId 为 null）：提醒由 Supervisor 负责，
   * 也不给看板任务工具——做完要等人验收，不能自己把任务标成完成。
   */
  readonly ownsSession: (
    session: Pick<TaskSessionLink, "workspacePath" | "agentKey"> & {
      readonly sessionId: string | null;
    },
  ) => boolean;
  /** 对话里看板之外的工具：跟进项、会话和工作流。 */
  readonly runTool: ToolRunner;
  /** 给对话记账。 */
  readonly ledger: ConversationLedger;
}

/** 记下 Supervisor 的对话做过什么；target 是当时的对话。 */
export interface ConversationLedger {
  /** 执行一次工具并记下来；记不进去时，会改动东西的不执行。 */
  run(
    call: {
      readonly name: string;
      readonly args: Readonly<Record<string, unknown>>;
    },
    target: SessionTarget,
    execute: () => Promise<string>,
  ): Promise<string>;
  /** 对话里 Agent 自带工具的动作。 */
  observe(event: AcpSessionEvent, target: SessionTarget): void;
  /** 人撤销了它对看板的改动。 */
  noteUndone(count: number, target: SessionTarget): void;
}

/** 看板界面用到的 Supervisor 操作。 */
export type TaskSupervisorActions = Pick<
  TaskSupervisor,
  "handOver" | "openFollowUp"
>;

export interface SupervisorChatProps {
  /** 顶栏标题；页面本身就叫 Supervisor 时用「对话」。 */
  readonly title?: string;
  readonly width: number | undefined;
  readonly onWidthChange: (width: number | undefined) => void;
  readonly onClose: () => void;
}
