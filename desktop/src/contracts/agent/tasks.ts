/** 原生任务的标识在同一会话内稳定，顺序由列表保留。 */
export interface AgentTask {
  readonly id: string;
  readonly subject: string;
  readonly description?: string;
  readonly blockedBy?: readonly string[];
  readonly status: "pending" | "in_progress" | "completed" | "interrupt";
}

export type TaskChange =
  | { kind: "create"; task: AgentTask }
  | { kind: "update"; id: string; fields: Partial<Omit<AgentTask, "id">> }
  | { kind: "delete"; id: string }
  | { kind: "list"; tasks: readonly AgentTask[] };
