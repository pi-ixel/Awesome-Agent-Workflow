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
  {
    pattern: /guide_read/i,
    label: "查看做事方法",
    runningLabel: "正在查看做事方法",
  },
  { pattern: /session_find/i, label: "查找会话", runningLabel: "正在查找会话" },
  { pattern: /session_read/i, label: "阅读会话", runningLabel: "正在阅读会话" },
  {
    pattern: /session_ask_result/i,
    label: "取回答",
    runningLabel: "正在等回答",
  },
  {
    pattern: /session_ask/i,
    label: "询问旧会话",
    runningLabel: "正在询问旧会话",
  },
  {
    pattern: /workflow_list/i,
    label: "查看工作流",
    runningLabel: "正在查看工作流",
  },
  {
    pattern: /follow_up_list/i,
    label: "查看事项",
    runningLabel: "正在查看事项",
  },
  {
    pattern: /follow_up_get/i,
    label: "查看事项详情",
    runningLabel: "正在查看事项详情",
  },
  {
    pattern: /follow_up_propose/i,
    label: "整理成事项",
    runningLabel: "正在整理成事项",
  },
  {
    pattern: /follow_up_update/i,
    label: "修改事项",
    runningLabel: "正在修改事项",
  },
  {
    pattern: /follow_up_decide/i,
    label: "决定下一步",
    runningLabel: "正在决定下一步",
  },
  {
    pattern: /schedule_list/i,
    label: "查看定时任务",
    runningLabel: "正在查看定时任务",
  },
  {
    pattern: /schedule_save/i,
    label: "设定时任务",
    runningLabel: "正在设定时任务",
  },
  {
    pattern: /matter_list/i,
    label: "查看事项",
    runningLabel: "正在查看事项",
  },
  {
    pattern: /matter_get/i,
    label: "查看事项",
    runningLabel: "正在查看事项",
  },
  {
    pattern: /matter_open/i,
    label: "记下事项",
    runningLabel: "正在记下事项",
  },
  {
    pattern: /matter_update/i,
    label: "更新事项",
    runningLabel: "正在更新事项",
  },
  {
    pattern: /matter_ask/i,
    label: "请你定",
    runningLabel: "正在请你定",
  },
  {
    pattern: /matter_start/i,
    label: "开始推进",
    runningLabel: "正在开始推进",
  },
  {
    pattern: /matter_check/i,
    label: "核对完成标准",
    runningLabel: "正在核对完成标准",
  },
  {
    pattern: /matter_end/i,
    label: "结束事项",
    runningLabel: "正在结束事项",
  },
  {
    pattern: /work_add/i,
    label: "安排会话去做",
    runningLabel: "正在安排会话去做",
  },
  {
    pattern: /work_say/i,
    label: "给会话发消息",
    runningLabel: "正在给会话发消息",
  },
  {
    pattern: /work_evidence/i,
    label: "核对会话做的结果",
    runningLabel: "正在核对会话做的结果",
  },
  {
    pattern: /work_stop/i,
    label: "让会话停下",
    runningLabel: "正在让会话停下",
  },
  {
    pattern: /work_done/i,
    label: "收下结果",
    runningLabel: "正在收下结果",
  },
  { pattern: /ledger_list/i, label: "查账本", runningLabel: "正在查账本" },
  {
    pattern: /ledger_request_permission/i,
    label: "申请许可",
    runningLabel: "正在申请许可",
  },
  {
    pattern: /ledger_review/i,
    label: "复查账本",
    runningLabel: "正在复查账本",
  },
  { pattern: /ledger_record/i, label: "记账", runningLabel: "正在记账" },
];

/** 工具原来的名字。有的 Agent 不给名字，只把下划线换成空格当标题，如 “session find”。 */
export function toolNameOf({
  toolName,
  title,
}: Pick<ToolCallItem, "title" | "toolName">): string {
  if (toolName) return toolName;
  return title && /^[a-z]+(?: [a-z]+)+$/.test(title)
    ? title.replaceAll(" ", "_")
    : "";
}

/** 这几个工具的输入比输出更能说明做了什么。 */
const INPUT_SUMMARIES: readonly {
  readonly pattern: RegExp;
  readonly read: (input: Readonly<Record<string, unknown>>) => unknown;
}[] = [
  { pattern: /guide_read|matter_get/i, read: () => "" },
  {
    pattern: /session_find/i,
    read: ({ queries, query }) =>
      Array.isArray(queries) ? queries.join("、") : query,
  },
  { pattern: /session_ask\b/i, read: ({ question }) => question },
  { pattern: /matter_open/i, read: ({ title }) => title },
  { pattern: /matter_update/i, read: ({ userSaid }) => userSaid },
  { pattern: /matter_ask|work_say/i, read: ({ text }) => text },
  { pattern: /matter_end/i, read: ({ result }) => result },
  { pattern: /work_done/i, read: ({ summary }) => summary },
  { pattern: /work_stop/i, read: ({ reason }) => reason },
  {
    pattern: /work_add/i,
    read: ({ works }) =>
      Array.isArray(works)
        ? works
            .flatMap((work: unknown) =>
              typeof work === "object" && work !== null && "title" in work
                ? [String(work.title)]
                : [],
            )
            .join("、")
        : "",
  },
];
const SUPERVISOR_TOOL =
  /guide_read|(?:session|matter|work|ledger|schedule)_[a-z]+/i;

/** Supervisor 的工具结果是写给它看的：去掉编号和排版记号，只留第一项。 */
const withoutIds = (text: string): string =>
  text
    .replace(
      /\[(?:[0-9a-f]{8}-[0-9a-f-]{27,}|[a-z]{1,2}-?[a-z0-9]+)\]\s*/gi,
      "",
    )
    .replace(/^[\s#>-]+/, "")
    .replace(/\s+项目 .*$/s, "")
    .trim();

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
  if (!matched) return null;
  const input =
    item.rawInput !== null && typeof item.rawInput === "object"
      ? (item.rawInput as Record<string, unknown>)
      : null;
  let summary: string | undefined;
  if (/read_workflow_knowledge/i.test(probe)) {
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    summary = name || "知识目录";
  } else {
    const isSupervisor = SUPERVISOR_TOOL.test(probe);
    const said = INPUT_SUMMARIES.find(({ pattern }) => pattern.test(probe));
    if (isSupervisor && said) {
      const value = said.read(input ?? {});
      summary =
        typeof value === "string" ? value.split(/\r?\n/, 1)[0] : undefined;
    } else if (item.resultSummary) {
      const text = unwrapMcpOutputSummary(item.resultSummary);
      summary = isSupervisor ? withoutIds(text) : text;
    }
  }
  return {
    label: isRunning ? matched.runningLabel : matched.label,
    summary: summary || undefined,
  };
}
