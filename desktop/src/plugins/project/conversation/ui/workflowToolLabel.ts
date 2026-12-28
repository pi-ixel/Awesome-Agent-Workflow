import type { ToolCallItem } from "../types.ts";
const WORKFLOW_MCP_TOOLS: readonly {
  readonly pattern: RegExp;
  readonly label: string;
  readonly runningLabel: string;
}[] = [
  {
    pattern: /read_workflow_knowledge/i,
    label: "读取关联知识",
    runningLabel: "正在读取关联知识",
  },
  {
    pattern: /submit_workflow_result/i,
    label: "提交步骤结果",
    runningLabel: "正在提交步骤结果",
  },
  {
    pattern: /list_workflow_results/i,
    label: "查看前序步骤",
    runningLabel: "正在查看前序步骤",
  },
  {
    pattern: /(?:read|get)_workflow_(?:var|result)/i,
    label: "读取步骤数据",
    runningLabel: "正在读取步骤数据",
  },
  {
    pattern: /check_workflow/i,
    label: "编译检查工作流",
    runningLabel: "正在检查工作流",
  },
  {
    pattern: /board_list_tasks/i,
    label: "查看看板任务",
    runningLabel: "正在查看看板任务",
  },
  {
    pattern: /board_get_task/i,
    label: "查看任务详情",
    runningLabel: "正在查看任务详情",
  },
  {
    pattern: /board_list_projects/i,
    label: "查看项目列表",
    runningLabel: "正在查看项目列表",
  },
  {
    pattern: /board_create_task/i,
    label: "新建任务",
    runningLabel: "正在新建任务",
  },
  {
    pattern: /board_update_task/i,
    label: "更新任务",
    runningLabel: "正在更新任务",
  },
  {
    pattern: /board_move_task/i,
    label: "移动任务",
    runningLabel: "正在移动任务",
  },
  {
    pattern: /board_dispatch_task/i,
    label: "整理成事项",
    runningLabel: "正在整理成事项",
  },
];

/** 别的插件给自己的工具起的名字；认不出的返回空。 */
export type ToolLabel = (name: string) => string | undefined;
const pluginLabels = new Set<ToolLabel>();
export function registerToolLabel(label: ToolLabel): () => void {
  pluginLabels.add(label);
  return () => {
    pluginLabels.delete(label);
  };
}
function pluginLabelOf({
  toolName,
  title,
}: Pick<ToolCallItem, "title" | "toolName">): string | undefined {
  for (const name of [toolName, title])
    for (const labelOf of pluginLabels) {
      const label = name && labelOf(name);
      if (label) return label;
    }
  return undefined;
}

/** 工具原来的名字。有的 Agent 不给名字，只把下划线换成空格当标题，如 “board list tasks”。 */
export function toolNameOf({
  toolName,
  title,
}: Pick<ToolCallItem, "title" | "toolName">): string {
  if (toolName) return toolName;
  return title && /^[a-z]+(?: [a-z]+)+$/.test(title)
    ? title.replaceAll(" ", "_")
    : "";
}

/** 摘要截断后 JSON 不完整：取出 output 已有的部分，不露出原始 JSON。 */
function partialMcpOutput(text: string): string | null {
  const body = /^\{\s*"output"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text)?.[1];
  if (body === undefined) return null;
  try {
    const output: unknown = JSON.parse(`"${body}"`);
    return typeof output === "string" ? output : null;
  } catch {
    return null;
  }
}

function unwrapMcpOutputSummary(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return text;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === "object" && "output" in parsed) {
      const output = (parsed as { output?: unknown }).output;
      if (typeof output === "string") {
        const inner = output.trim();
        if (inner.startsWith("[")) {
          try {
            const arr: unknown = JSON.parse(inner);
            if (Array.isArray(arr)) return `共 ${arr.length} 项记录`;
          } catch {
            // fall through
          }
        }
        if (inner.startsWith("{")) {
          try {
            const obj: unknown = JSON.parse(inner);
            if (obj !== null && typeof obj === "object") {
              const keys = Object.keys(obj);
              if (keys.length > 0)
                return `返回字段：${keys.slice(0, 4).join("、")}${keys.length > 4 ? "…" : ""}`;
            }
          } catch {
            // fall through
          }
        }
        const firstLine = inner.split(/\r?\n/, 1)[0] ?? "";
        return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine;
      }
    }
  } catch {
    const firstLine = partialMcpOutput(trimmed)?.trim().split(/\r?\n/, 1)[0];
    if (firstLine) return firstLine;
  }
  return text;
}

export function friendlyWorkflowTool(
  item: Pick<ToolCallItem, "title" | "toolName" | "rawInput" | "resultSummary">,
  isRunning = false,
): { readonly label: string; readonly summary?: string } | null {
  const probe = `${toolNameOf(item)} ${item.title ?? ""}`;
  const matched = WORKFLOW_MCP_TOOLS.find((entry) => entry.pattern.test(probe));
  if (!matched) {
    // 结果是说给 Agent 听的，只写做了什么。
    const label = pluginLabelOf(item);
    return label ? { label: isRunning ? `正在${label}` : label } : null;
  }
  const input =
    item.rawInput !== null && typeof item.rawInput === "object"
      ? (item.rawInput as Record<string, unknown>)
      : null;
  let summary: string | undefined;
  if (/read_workflow_knowledge/i.test(probe)) {
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    summary = name || "知识目录";
  } else if (item.resultSummary) {
    summary = unwrapMcpOutputSummary(item.resultSummary);
  }
  return {
    label: isRunning ? matched.runningLabel : matched.label,
    summary: summary || undefined,
  };
}
