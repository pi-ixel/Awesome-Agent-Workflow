import type {
  AgentTask,
  TaskChange,
} from "../../../../contracts/agent/tasks.ts";
import { asRecord, asString } from "../../../../shared/valueGuards.ts";

function text(value: unknown) {
  return asString(value)?.trim() || undefined;
}

function status(value: unknown): AgentTask["status"] | undefined {
  return value === "pending" ||
    value === "completed" ||
    value === "in_progress" ||
    value === "interrupt"
    ? value
    : undefined;
}

function result(content: unknown) {
  if (!Array.isArray(content)) return null;
  for (const item of content as unknown[]) {
    const block = asRecord(item);
    const nested = asRecord(block?.content);
    if (
      block?.type !== "content" ||
      nested?.type !== "text" ||
      typeof nested.text !== "string"
    )
      continue;
    try {
      const data = asRecord(JSON.parse(nested.text));
      if (data) return data;
    } catch {
      // 普通工具输出可能同时带说明文字。
    }
  }
  return null;
}

function isTaskIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id: unknown) => !!text(id));
}

function taskFrom(raw: unknown): AgentTask | null {
  const entry = asRecord(raw);
  const id = text(entry?.id),
    subject = text(entry?.subject),
    state = status(entry?.status);
  if (!entry || !id || !subject || !state) return null;
  const blockedBy = entry.blockedBy;
  if (blockedBy !== undefined && !isTaskIds(blockedBy)) return null;
  return {
    id,
    subject,
    status: state,
    ...(text(entry.description) && { description: text(entry.description) }),
    ...(blockedBy && { blockedBy }),
  };
}

/** 仅解析已完成的原生任务操作。未知或残缺的结果不能清空已有清单。 */
export function taskChange(
  name: string | null,
  rawInput: unknown,
  content: unknown,
): TaskChange | undefined {
  if (
    !name ||
    !["TaskCreate", "TaskUpdate", "TaskList", "TaskDelete"].includes(name)
  )
    return;
  const output = result(content);
  if (!output || (output.success !== undefined && output.success !== true))
    return;
  if (name === "TaskList") {
    if (
      !Array.isArray(output.tasks) ||
      output.hasMore === true ||
      output.truncated === true ||
      (typeof output.total === "number" && output.total !== output.tasks.length)
    )
      return;
    const tasks: AgentTask[] = [];
    const ids = new Set<string>();
    for (const row of output.tasks as unknown[]) {
      const task = taskFrom(row);
      if (!task || ids.has(task.id)) return;
      ids.add(task.id);
      tasks.push(task);
    }
    return { kind: "list", tasks };
  }
  // #778 的初始入参为空，完成通知只含结果。仅用入参补充结果未返回的字段。
  const input = asRecord(rawInput) ?? {};
  if (name === "TaskCreate") {
    const created = asRecord(output.task);
    if (!created) return;
    const task = taskFrom({
      ...input,
      ...created,
      id: created.id,
      status: created.status ?? "pending",
    });
    if (task) return { kind: "create", task };
    return;
  }
  const id = text(output.taskId ?? input.taskId);
  if (
    !id ||
    output.success !== true ||
    (input.taskId !== undefined && text(input.taskId) !== id)
  )
    return;
  if (name === "TaskDelete") return { kind: "delete", id };
  const updated = output.updatedFields;
  const includes = (field: string) =>
    updated === undefined ||
    (Array.isArray(updated) && updated.includes(field));
  const next = asRecord(output.statusChange)?.to ?? input.status;
  if (includes("status") && next === "deleted") return { kind: "delete", id };
  const state = includes("status") && status(next);
  const subject = includes("subject") && text(input.subject);
  const description = includes("description") && asString(input.description);
  const fields = {
    ...(state && { status: state }),
    ...(subject && { subject }),
    ...(typeof description === "string" && { description }),
    ...(includes("blockedBy") &&
      isTaskIds(input.blockedBy) && { blockedBy: input.blockedBy }),
  };
  if (Object.keys(fields).length) return { kind: "update", id, fields };
}
