import type { AgentTask, TaskChange } from "../../../contracts/agent/tasks.ts";
import type { PlanEntry } from "../../../contracts/agent/session.ts";
import { asRecord } from "../../../shared/valueGuards.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";

type TaskRest = "paused" | "waiting" | "interrupted";
export interface TaskSummary {
  readonly action: "create" | "update";
  readonly subject: string;
  readonly status?: AgentTask["status"];
}

export function readTaskSummary(value: unknown): TaskSummary | undefined {
  const row = asRecord(value);
  if (!row) return;
  const { action, subject, status } = row;
  if (
    (action === "create" || action === "update") &&
    typeof subject === "string" &&
    subject.trim() &&
    (status === undefined ||
      status === "pending" ||
      status === "in_progress" ||
      status === "completed" ||
      status === "interrupt")
  )
    return { action, subject, status };
}

/** 只消费方言已校验的结果；不能从工具名或当前进度卡反推旧操作。 */
export function summarizeTaskChange(
  change: TaskChange,
  snapshot?: TaskSnapshot,
): TaskSummary | undefined {
  if (change.kind === "create")
    return { action: "create", subject: change.task.subject };
  if (change.kind !== "update") return;
  const { subject, status } = change.fields;
  if (!subject && !status) return;
  return {
    action: "update",
    subject:
      subject ??
      snapshot?.tasks.find((task) => task.id === change.id)?.subject ??
      `#${change.id}`,
    status,
  };
}

export interface SessionTask extends AgentTask {
  readonly rest?: TaskRest;
}

export interface TaskSnapshot {
  readonly version: 1;
  readonly sessionId: string;
  readonly tasks: readonly SessionTask[];
  readonly lastCallId: string;
  readonly standard?: readonly PlanEntry[];
}

function strings(list: unknown): list is string[] {
  return (
    Array.isArray(list) &&
    list.every((s: unknown) => typeof s === "string" && !!s.trim())
  );
}

/** 丢弃损坏的任务字段，不影响同一快照中的消息。 */
export function readTasks(raw: unknown): TaskSnapshot | undefined {
  const value = asRecord(raw);
  if (
    !value ||
    value.version !== 1 ||
    typeof value.sessionId !== "string" ||
    typeof value.lastCallId !== "string" ||
    !Array.isArray(value.tasks)
  )
    return;
  const tasks: SessionTask[] = [];
  const ids = new Set<string>();
  for (const item of value.tasks as unknown[]) {
    const row = asRecord(item);
    if (!row) return;
    const { id, subject, description, status, blockedBy, rest } = row;
    if (
      typeof id !== "string" ||
      !id.trim() ||
      ids.has(id) ||
      typeof subject !== "string" ||
      !subject.trim() ||
      (status !== "pending" &&
        status !== "in_progress" &&
        status !== "completed" &&
        status !== "interrupt") ||
      (description !== undefined && typeof description !== "string") ||
      (blockedBy !== undefined && !strings(blockedBy)) ||
      (rest !== undefined &&
        rest !== "paused" &&
        rest !== "waiting" &&
        rest !== "interrupted")
    )
      return;
    ids.add(id);
    tasks.push({
      id,
      subject,
      description,
      status,
      blockedBy,
      rest: status === "in_progress" ? (rest ?? "interrupted") : undefined,
    });
  }
  const standard: PlanEntry[] = [];
  if (Array.isArray(value.standard)) {
    for (const item of value.standard as unknown[]) {
      const row = asRecord(item);
      if (
        !row ||
        typeof row.content !== "string" ||
        (row.status !== "pending" &&
          row.status !== "completed" &&
          row.status !== "in_progress")
      )
        return;
      standard.push({
        content: row.content,
        status: row.status,
        priority:
          row.priority === "low" || row.priority === "high"
            ? row.priority
            : "medium",
      });
    }
  }
  return {
    version: 1,
    sessionId: value.sessionId,
    tasks,
    lastCallId: value.lastCallId,
    standard: standard.length ? standard : undefined,
  };
}

type TaskEvent = Extract<
  SessionEvent,
  { type: "task_change" | "plan" | "tool_call" | "tool_call_update" }
>;
export function isTaskEvent(event: SessionEvent): event is TaskEvent {
  return (
    event.type === "task_change" ||
    (event.type === "plan" && event.source === "standard") ||
    ((event.type === "tool_call" || event.type === "tool_call_update") &&
      (!!event.taskChange || !!event.absorbedToolCallIds?.length))
  );
}

type Operation =
  | Extract<SessionEvent, { type: "task_change" }>
  | { type: "rest"; rest: TaskRest };
function applyChange(
  tasks: readonly SessionTask[],
  change: TaskChange,
): readonly SessionTask[] {
  if (change.kind === "list") {
    // 全量列表可能省略描述。保留已有的创建顺序和未变更任务的暂停状态。
    const pending = new Map(change.tasks.map((task) => [task.id, task]));
    const next: SessionTask[] = [];
    for (const before of tasks) {
      const row = pending.get(before.id);
      if (!row) continue;
      pending.delete(before.id);
      next.push({
        ...before,
        ...row,
        rest: before.status === row.status ? before.rest : undefined,
      });
    }
    return [...next, ...pending.values()];
  }
  if (change.kind === "create")
    return tasks.some((task) => task.id === change.task.id)
      ? tasks
      : [...tasks, change.task];
  const index = tasks.findIndex((task) => task.id === change.id);
  if (index < 0) return tasks;
  if (change.kind === "delete")
    return tasks.filter((task) => task.id !== change.id);
  return tasks.map((task, i) =>
    i === index
      ? {
          ...task,
          ...change.fields,
          rest: change.fields.status ? undefined : task.rest,
        }
      : task,
  );
}

function reduce(
  snapshot: TaskSnapshot | undefined,
  op: Operation,
): TaskSnapshot | undefined {
  if (op.type === "rest") {
    if (
      !snapshot?.tasks.some(
        (task) => task.status === "in_progress" && !task.rest,
      )
    )
      return snapshot;
    return {
      ...snapshot,
      tasks: snapshot.tasks.map((task) =>
        task.status === "in_progress" && !task.rest
          ? { ...task, rest: op.rest }
          : task,
      ),
    };
  }
  const previous = snapshot?.tasks ?? [];
  const tasks = applyChange(previous, op.change);
  if (tasks === previous) return snapshot;
  return {
    ...snapshot,
    version: 1,
    sessionId: op.sessionId,
    tasks,
    lastCallId: op.toolCallId,
  };
}

/** 每个会话独立保留最近操作，子工具迟到认领时可撤销该次操作并重算。 */
export function createTaskHistory() {
  let base: TaskSnapshot | undefined;
  let current: TaskSnapshot | undefined;
  let operations: Operation[] = [];
  let anchor: string | undefined;
  let preserveStandard = false;
  const seen = new Set<string>();
  function reset(snapshot?: TaskSnapshot, replay = false) {
    current = base = snapshot;
    preserveStandard = !!snapshot?.standard;
    operations = [];
    seen.clear();
    anchor = replay ? snapshot?.lastCallId || undefined : undefined;
    if (snapshot?.lastCallId) seen.add(snapshot.lastCallId);
  }
  function append(op: Operation) {
    const next = reduce(current, op);
    if (next === current && op.type === "rest") return current;
    operations.push(op);
    if (operations.length > 1024) {
      const oldest = operations.shift()!;
      base = reduce(base, oldest);
      if (oldest.type === "task_change") seen.delete(oldest.toolCallId);
    }
    return (current = next);
  }
  return {
    reset,
    beginReplay() {
      anchor = current?.lastCallId || undefined;
      preserveStandard = !!current?.standard;
    },
    finish(rest: TaskRest) {
      return append({ type: "rest", rest });
    },
    receive(event: TaskEvent, replay: boolean) {
      if (
        event.type === "plan" &&
        event.source === "standard" &&
        event.entries.length
      ) {
        if (!replay || !preserveStandard) {
          current = {
            version: 1,
            sessionId: event.sessionId,
            tasks: [],
            lastCallId: "",
            standard: event.entries,
          };
        }
        return current;
      }
      if (current?.standard) return current;
      if (
        (event.type === "tool_call" || event.type === "tool_call_update") &&
        event.taskChange
      ) {
        event = {
          type: "task_change",
          change: event.taskChange,
          sessionId: event.sessionId,
          toolCallId: event.toolCallId,
        };
      }
      if (event.type === "task_change") {
        // 回放只有越过上次已知调用后才可写入。找不到锚点时保持本地结果。
        if (replay && anchor) {
          if (event.toolCallId === anchor) anchor = undefined;
          return current;
        }
        if (seen.has(event.toolCallId)) return current;
        seen.add(event.toolCallId);
        return append(event);
      }
      if (
        (event.type === "tool_call" || event.type === "tool_call_update") &&
        event.absorbedToolCallIds?.some((id) => seen.has(id))
      ) {
        const ids = new Set(event.absorbedToolCallIds);
        for (const id of ids) seen.delete(id);
        operations = operations.filter(
          (op) => op.type !== "task_change" || !ids.has(op.toolCallId),
        );
        current = operations.reduce(reduce, base);
      }
      return current;
    },
  };
}
