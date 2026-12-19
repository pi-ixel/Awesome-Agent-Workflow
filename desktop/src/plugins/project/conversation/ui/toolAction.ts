import { createContext } from "react";
import { buildDiffRows } from "./editDiff.ts";
import { friendlyWorkflowTool } from "./workflowToolLabel.ts";
import type { SessionItem, ToolCallItem } from "../types.ts";
import { asRecord } from "../../../../shared/valueGuards.ts";

function text(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/[\r\n]+/g, " ") : "";
}
export function leaf(path: string) {
  return path.split(/[\\/]/).pop() || path;
}
function positive(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

// Only count complete unified hunks, never scan unbounded output.
function changes(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 128000 || !raw.startsWith("@@ "))
    return;
  let plus = 0,
    minus = 0,
    line = 0,
    first = 0,
    left = 0,
    right = 0;
  for (const row of raw.replace(/\r?\n$/, "").split(/\r?\n/)) {
    const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (h) {
      if (left || right) return;
      left = Number(h[1] ?? 1);
      right = Number(h[3] ?? 1);
      line = Number(h[2]);
      continue;
    }
    if (row.startsWith("\\ No newline")) continue;
    if (row.startsWith(" ")) {
      left--;
      right--;
      line++;
    } else if (row.startsWith("-")) {
      first ||= line;
      minus++;
      left--;
    } else if (row.startsWith("+")) {
      first ||= line;
      plus++;
      right--;
      line++;
    } else return;
  }
  if (!left && !right && line) return { plus, minus, first };
}
const cache = new WeakMap<ToolCallItem, ReturnType<typeof describe>>();
export function action(item: ToolCallItem) {
  let value = cache.get(item);
  if (!value) {
    value = describe(item);
    cache.set(item, value);
  }
  return value;
}
function countChanges(
  parts: readonly { oldString: string; newString: string }[],
) {
  let budget = 64000,
    lines = 2400,
    plus = 0,
    minus = 0,
    first = 0;
  for (const { oldString, newString } of parts) {
    budget -= oldString.length + newString.length;
    if (budget < 0 || oldString.includes("\0") || newString.includes("\0"))
      return;
    lines -= oldString.split("\n").length + newString.split("\n").length;
    if (lines < 0) return;
    const counts = buildDiffRows(oldString, newString, 1);
    const changed = counts.rows.find(
      (r) => r.type === "add" || r.type === "del",
    );
    if (!plus && !minus) first = changed?.newNo ?? changed?.oldNo ?? 0;
    plus += counts.added;
    minus += counts.removed;
  }
  return { plus, minus, first };
}
function describe(item: ToolCallItem) {
  const input = asRecord(item.rawInput),
    output = asRecord(item.rawOutput),
    file = asRecord(output?.file);
  const name = item.toolName,
    read = item.toolKind === "read",
    write = name?.toLowerCase() === "write" || item.edit?.kind === "write";
  const blocks = Array.isArray(item.content)
    ? item.content
        .map(asRecord)
        .filter(
          (b) =>
            b?.type === "diff" &&
            typeof b.path === "string" &&
            typeof b.newText === "string" &&
            (typeof b.oldText === "string" || b.oldText === null),
        )
    : [];
  const block = blocks.length === 1 ? blocks[0] : undefined;
  const editing = item.toolKind === "edit" || !!item.edit || blocks.length > 0;
  const path =
    read || editing
      ? text(blocks[0]?.path) ||
        item.edit?.path ||
        text(
          input?.file_path ?? input?.filePath ?? input?.path ?? input?.filename,
        ) ||
        item.locations?.[0]?.path
      : "";
  const paths = new Set([
    ...(path ? [path] : []),
    ...blocks.map((b) => text(b?.path)),
    ...(item.locations ?? []).map((l) => l.path),
  ]);
  let diff;
  if (item.status === "completed" && editing && !item.cancelled) {
    if (blocks.length && paths.size === blocks.length) {
      diff = countChanges(
        blocks.map((b) => ({
          oldString: typeof b?.oldText === "string" ? b.oldText : "",
          newString: typeof b?.newText === "string" ? b.newText : "",
        })),
      );
    } else if (paths.size <= 1 && !blocks.length) {
      diff = changes(item.rawOutput);
      if (item.rawOutput == null && item.edit?.kind === "edit") {
        const counts = countChanges([item.edit]);
        if (counts) diff = { ...counts, first: 0 };
      }
    }
  }
  const start = file?.startLine,
    count = file?.numLines;
  const line =
    read && positive(start)
      ? start
      : write
        ? 1
        : diff?.first || item.locations?.find((l) => l.path === path)?.line;
  const range =
    read && item.status === "completed" && positive(start) && positive(count)
      ? "第 " + start + (count > 1 ? "–" + (start + count - 1) : "") + " 行"
      : "";
  const verb = (v: string, o = "", space = false) => {
    const prefix = item.cancelled
      ? "已取消" + v
      : item.status === "completed"
        ? v + "了"
        : item.status === "in_progress"
          ? "正在" + v
          : item.status === "pending"
            ? "等待" + v
            : v;
    return (
      prefix +
      (space && o ? " " : "") +
      o +
      (item.status === "failed" ? "失败" : "")
    );
  };
  const task = item.taskSummary;
  const description = text(input?.description),
    pattern = text(input?.pattern ?? input?.query),
    scope = text(input?.path);
  const workflow = friendlyWorkflowTool(item, item.status === "in_progress");
  const rawName =
    name || (item.title !== item.toolCallId ? text(item.title) : "");
  const mcp = /^mcp__(.+?)__(.+)$/.exec(rawName);
  const service =
    name === "mcp__plugin_aaw_session__call" &&
    text(input?.server) &&
    text(input?.tool)
      ? [text(input?.server), text(input?.tool)]
      : mcp?.slice(1);
  const plain = (value: string) =>
    item.cancelled
      ? "已取消 · " + value
      : item.status === "failed"
        ? "执行失败 · " + value
        : value;
  function label() {
    if (task)
      return (
        (task.action === "create" ? "创建了任务" : "更新了任务") +
        "「" +
        task.subject +
        "」"
      );
    if (workflow)
      return plain(
        [workflow.label, workflow.summary].filter(Boolean).join(" · "),
      );
    if (name === "TaskCreate") return verb("创建", "任务");
    if (name === "TaskUpdate") return verb("更新", "任务");
    if (name === "TaskList") return verb("查看", "任务列表");
    if (name === "TaskGet") {
      const result = asRecord(output?.task);
      const id = text(input?.taskId);
      const subject = text(result?.subject);
      if (
        item.status === "completed" &&
        output?.success === true &&
        id &&
        id === result?.id &&
        subject
      )
        return "查看了任务「" + subject + "」";
      return verb("查看", "任务");
    }
    if (name === "TodoWrite") return verb("更新", "待办列表");
    if (read || editing) {
      const op = read
        ? "读取"
        : block?.oldText === null
          ? "创建"
          : write
            ? block
              ? "重写"
              : "写入"
            : name?.toLowerCase() === "multiedit"
              ? "批量编辑"
              : "编辑";
      if (path && item.status === "failed" && !item.cancelled) return op;
      return verb(op, path ? "" : "文件");
    }
    if (name?.toLowerCase() === "glob")
      return (
        verb("查找", pattern || "文件", !!pattern) +
        (item.status === "completed" &&
        output?.truncated === false &&
        Number.isSafeInteger(output.numFiles)
          ? " · " + String(output.numFiles) + " 个文件"
          : "")
      );
    if (name === "Grep" || item.toolKind === "search")
      return (
        (scope ? "在 " + leaf(scope) + " 中" : "") +
        verb("搜索", pattern || "内容", !!pattern)
      );
    if (description) return plain(description);
    if (item.toolKind === "execute" || name === "Bash" || name === "PowerShell")
      return verb("运行", "命令");
    if (item.toolKind === "fetch")
      return verb("获取", text(input?.url) || "网页", !!input?.url);
    if (service) return plain(service.join(" · "));
    return rawName ? plain(rawName) : verb("调用", "工具");
  }
  const title = label();
  return {
    path,
    title,
    failure: path && item.status === "failed" && !item.cancelled ? "失败" : "",
    line,
    range,
    diff,
    paths: [...paths],
  };
}
export function fileLabels(items: readonly SessionItem[]) {
  const paths = new Set<string>();
  for (const item of items)
    if (item.kind === "tool")
      for (const path of action(item).paths) paths.add(path);
  const counts = new Map<string, number>();
  const parts = [...paths].map((path) => ({
    path,
    segments: path.replaceAll("\\", "/").split("/"),
  }));
  for (const { segments } of parts) {
    for (let i = segments.length - 1; i >= 0; i--) {
      const suffix = segments.slice(i).join("/");
      counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
      if (i <= segments.length - 12) break;
    }
  }
  return new Map(
    parts.map(({ path, segments }) => {
      for (
        let i = segments.length - 1;
        i >= 0 && i >= segments.length - 12;
        i--
      ) {
        const suffix = segments.slice(i).join("/");
        if (counts.get(suffix) === 1) return [path, suffix];
      }
      return [path, path];
    }),
  );
}
export function detailLocations(item: ToolCallItem) {
  const info = action(item);
  const result = new Map<string, { path: string; line?: number }>();
  function add(path: unknown, line?: unknown) {
    if (typeof path !== "string" || !path.trim() || /[\r\n\0]/.test(path))
      return;
    const n = positive(line) ? line : undefined;
    result.set(JSON.stringify([path, n]), { path, line: n });
  }
  for (const location of item.locations ?? [])
    add(location.path, location.line);
  const known = new Set([...result.values()].map((l) => l.path));
  for (const path of info.paths)
    if (!known.has(path)) add(path, path === info.path ? info.line : undefined);
  if (item.toolKind === "search") {
    const output = asRecord(item.rawOutput);
    if (Array.isArray(output?.matches))
      for (const hit of output.matches) {
        const row = asRecord(hit);
        add(row?.path, row?.line);
      }
    if (Array.isArray(output?.filenames))
      for (const file of output.filenames) add(file);
  }
  return [...result.values()];
}
export const FileLabels = createContext<ReadonlyMap<string, string>>(new Map());

export function formatPayload(value: unknown): string {
  if (value === undefined || value === null) {
    return "（无）";
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    const text = JSON.stringify(value, null, 2);
    if (typeof text === "string") {
      return text;
    }
  } catch {
    // 循环引用等：落入类型名兜底
  }
  return typeof value;
}
